import { WebContentsView, shell } from 'electron'
import type { BrowserWindow, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { questionChatBounds } from '../shared/deepseek-question'
import { focusInterceptorPage } from '../shared/focus-chat'
import {
  GROUP_AGENT_ASSISTANT_MAX_INPUT,
  buildAgentAssistantFollowUpPrompt,
  buildAgentAssistantInitialPrompt,
  parseAgentDraftFromReply
} from '../shared/group-agent-assistant'
import type {
  GroupAgentAssistantMessage,
  GroupAgentAssistantSendRequest,
  GroupAgentAssistantSendResult,
  GroupAgentAssistantStartRequest,
  GroupAgentAssistantState,
  GroupAgentAssistantStatus
} from '../shared/group-agent-assistant'
import { DEFAULT_PLATFORM_ACCOUNT_ID, supportsPlatformAccounts } from '../shared/platform-accounts'
import { platformById } from '../shared/platforms'
import type { ChatPlatform } from '../shared/platforms'
import type { AppTheme } from '../shared/types'
import { prepareChatBrowserIdentity } from './embed'
import { blockPlatformWebNotifications } from './embed-permissions'
import { listPlatformAccounts, platformForAccount } from './platform-accounts'
import type { PlatformAccountReadStore } from './platform-accounts'
import { questionPageCall } from './question-chat-page'
import interceptorSource from './injected/send-interceptor.js?raw'
import themeSource from './injected/theme.js?raw'

interface AssistantSnapshotReply {
  sourceMessageId?: string
  answer?: string
}

interface AssistantPageSnapshot {
  path?: string
  ready?: boolean
  generating?: 'active' | 'idle' | 'unknown'
  waiting?: boolean
  reply?: AssistantSnapshotReply | null
  sendFailure?: { message?: string } | null
  replyError?: { message?: string } | null
}

const READINESS_POLL_MS = 600
const LOGIN_POLL_MS = 1_000
const GENERATION_POLL_MS = 500
const LOGIN_HINT_DELAY_MS = 12_000
const SETTLE_IDLE_MS = 1_400
const SETTLE_UNKNOWN_MS = 3_000
const GENERATION_TIMEOUT_MS = 180_000
const SEND_CALL_TIMEOUT_MS = 15_000
const MAX_ASSISTANT_MESSAGES = 80

function mapSendFailureMessage(outcome: string, label: string): string {
  switch (outcome) {
    case 'no-composer':
      return `未检测到 ${label} 输入框，请点「打开网页」确认登录状态或页面是否加载完成。`
    case 'busy':
      return `${label} 当前正忙或输入框里已有未发送草稿，请点「打开网页」检查后再试。`
    case 'insert-failed':
      return `未能将内容填入 ${label} 输入框，请点「打开网页」手动检查。`
    case 'stuck':
      return `已尝试提交给 ${label}，但未收到确认。为避免重复发送，请点「打开网页」查看实际状态。`
    case 'invalid':
      return '输入内容为空或超过平台长度限制，请精简后再试。'
    case 'cancelled':
      return '本次发送已取消。'
    default:
      return `发送给 ${label} 失败（${outcome}），请点「打开网页」查看。`
  }
}

class AssistantSession {
  readonly id = randomUUID()
  private readonly view: WebContentsView
  private readonly expectedOrigin: string
  private readonly createdAt = Date.now()
  private configuredUrl = ''
  private timer: NodeJS.Timeout | null = null
  private polling = false
  private disposed = false
  private viewportVisible = false
  private hasLastBounds = false
  private status: GroupAgentAssistantStatus = 'loading'
  private statusText: string
  private error = ''
  private messages: GroupAgentAssistantMessage[] = []
  private hasSentPrompt = false
  private pendingTurn: {
    startedAt: number
    prevReplyId: string
    lastAnswer: string
    lastAnswerChangedAt: number
    sawActive: boolean
  } | null = null
  private readonly parentClosed = (): void => this.close()
  private readonly ownerDestroyed = (): void => this.close()

  constructor(
    private readonly parent: BrowserWindow,
    private readonly ownerWebContents: WebContents,
    private readonly platform: ChatPlatform,
    readonly accountId: string,
    private readonly accountLabel: string,
    private theme: AppTheme,
    private readonly onState: (state: GroupAgentAssistantState) => void,
    private readonly onClosed: (id: string) => void
  ) {
    this.expectedOrigin = new URL(platform.homeUrl).origin
    this.statusText = `正在打开 ${platform.label} 独立会话…`

    blockPlatformWebNotifications(platform)
    const userAgent = prepareChatBrowserIdentity(platform.partition)
    this.view = new WebContentsView({
      webPreferences: {
        partition: platform.partition,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: false
      }
    })
    this.view.setBackgroundColor(this.theme === 'dark' ? '#141a25' : '#ffffff')
    // Keep a nonzero viewport while hidden so virtualized chat rows still mount.
    const [width, height] = parent.getContentSize()
    this.view.setBounds({
      x: 0,
      y: 0,
      width: Math.max(1, Math.min(1080, width)),
      height: Math.max(1, Math.min(720, height))
    })
    this.view.setVisible(false)
    this.parent.contentView.addChildView(this.view)
    this.parent.once('closed', this.parentClosed)
    this.ownerWebContents.once('destroyed', this.ownerDestroyed)

    const contents = this.view.webContents
    contents.setUserAgent(userAgent)
    contents.setWindowOpenHandler(({ url }) => {
      try {
        if (['https:', 'http:'].includes(new URL(url).protocol)) {
          void shell.openExternal(url).catch(() => {})
        }
      } catch { /* Ignore malformed URLs. */ }
      return { action: 'deny' }
    })
    contents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) this.configuredUrl = ''
    })
    contents.on('dom-ready', () => {
      this.keepRenderingWhileHidden()
      void this.installTheme()
    })
    contents.on('did-finish-load', () => this.keepRenderingWhileHidden())
    contents.on('did-fail-load', (_event, code, _description, _url, isMain) => {
      if (isMain && code !== -3 && !this.disposed) {
        this.configuredUrl = ''
        this.pendingTurn = null
        this.stopPolling()
        this.setStatus('error', '页面加载失败', `${platform.label} 加载失败（${code}），请检查网络或切换其他平台。`)
      }
    })
    contents.on('render-process-gone', () => {
      if (this.disposed) return
      this.configuredUrl = ''
      this.pendingTurn = null
      this.stopPolling()
      this.setStatus('error', '页面进程已退出', `${platform.label} 页面进程已退出，请点击「新开对话」或切换平台。`)
    })

    void contents.loadURL(platform.homeUrl).catch(() => {
      if (!this.disposed) {
        this.stopPolling()
        this.setStatus('error', '无法打开页面', `${platform.label} 未能打开，请检查网络或切换其他平台。`)
      }
    })
    this.startPolling(READINESS_POLL_MS)
    this.emit()
  }

  getState(): GroupAgentAssistantState {
    const contents = this.view.webContents
    const pageUrl = !this.disposed && !contents.isDestroyed() ? contents.getURL() : ''
    return {
      id: this.id,
      platformId: this.platform.id,
      accountId: this.accountId,
      accountLabel: this.accountLabel,
      status: this.status,
      statusText: this.statusText,
      error: this.error,
      messages: this.messages,
      pageUrl
    }
  }

  ownsOwner(sender: WebContents): boolean {
    return !this.disposed && this.ownerWebContents === sender
  }

  setTheme(theme: AppTheme): void {
    this.theme = theme
    if (this.disposed) return
    this.view.setBackgroundColor(theme === 'dark' ? '#141a25' : '#ffffff')
    this.configuredUrl = ''
    void this.installTheme()
  }

  setViewport(raw: unknown, visible: boolean): void {
    if (this.disposed || this.parent.isDestroyed()) return
    const [width, height] = this.parent.getContentSize()
    const bounds = questionChatBounds(raw, width, height)
    this.viewportVisible = Boolean(bounds && visible && bounds.width > 0 && bounds.height > 0)
    if (bounds && bounds.width > 0 && bounds.height > 0) {
      this.view.setBounds(bounds)
      this.hasLastBounds = true
    } else if (!this.hasLastBounds) {
      this.view.setBounds({
        x: 0,
        y: 0,
        width: Math.max(1, Math.min(1080, width)),
        height: Math.max(1, Math.min(720, height))
      })
    }
    this.view.setVisible(this.viewportVisible)
    if (!this.viewportVisible) this.keepRenderingWhileHidden()
  }

  stopWaiting(): void {
    if (this.disposed) return
    if (this.status !== 'generating' && this.status !== 'sending') return
    this.pendingTurn = null
    this.stopPolling()
    this.setStatus('ready', '已停止等待，可点「打开网页」查看或继续提问。', '')
  }

  async send(request: GroupAgentAssistantSendRequest): Promise<GroupAgentAssistantSendResult> {
    if (this.disposed) return { ok: false, error: 'AI 助手会话已关闭。' }
    if (this.status === 'sending' || this.status === 'generating') {
      return { ok: false, error: '正在等待上一轮回复，请稍候或先点「停止等待」。' }
    }
    const userText = String(request.text ?? '').trim()
    if (!userText) return { ok: false, error: '请输入要讨论的需求。' }
    if (userText.length > GROUP_AGENT_ASSISTANT_MAX_INPUT) {
      return { ok: false, error: `输入内容过长，请控制在 ${GROUP_AGENT_ASSISTANT_MAX_INPUT} 字以内。` }
    }

    const contents = this.view.webContents
    if (contents.isDestroyed()) return { ok: false, error: '辅助页面已关闭，请新开对话。' }
    const url = contents.getURL()
    let parsedUrl: URL
    try {
      parsedUrl = new URL(url)
    } catch {
      return { ok: false, error: `${this.platform.label} 页面尚未就绪，请稍候。` }
    }
    if (parsedUrl.origin !== this.expectedOrigin) {
      this.setStatus('needs-login', `请先完成 ${this.platform.label} 登录或验证（点「打开网页」处理）。`, '')
      this.startPolling(LOGIN_POLL_MS)
      return { ok: false, error: `请先完成 ${this.platform.label} 登录或验证。` }
    }

    const promptToSend = this.hasSentPrompt
      ? buildAgentAssistantFollowUpPrompt(userText)
      : buildAgentAssistantInitialPrompt(userText, request.context)

    let prevReplyId = ''
    try {
      await this.ensureConfigured(url)
      const before = await this.readSnapshot()
      if (this.disposed) return { ok: false, error: 'AI 助手会话已关闭。' }
      if (!before?.ready) {
        this.setStatus('needs-login', `尚未检测到 ${this.platform.label} 输入框，请点「打开网页」检查登录状态。`, '')
        this.startPolling(LOGIN_POLL_MS)
        return { ok: false, error: `尚未检测到 ${this.platform.label} 输入框，请先登录或等待页面加载完成。` }
      }
      if (before.generating === 'active') {
        return { ok: false, error: `${this.platform.label} 仍在生成上一条回复，请稍候。` }
      }
      prevReplyId = String(before.reply?.sourceMessageId ?? '')
    } catch {
      return { ok: false, error: `暂时无法读取 ${this.platform.label} 页面，请点「打开网页」检查或重试。` }
    }

    this.stopPolling()
    this.setStatus('sending', `正在向 ${this.platform.label} 发送…`, '')
    const token = randomUUID()
    let outcome = 'stuck'
    try {
      const currentPath = new URL(contents.getURL()).pathname
      outcome = String(await questionPageCall<unknown>(
        contents,
        `window.__cmdTerminalInterceptor?.sendScopedUser(${JSON.stringify(promptToSend)}, ${JSON.stringify(currentPath)}, ${JSON.stringify(token)}, true, true) ?? 'no-composer'`,
        SEND_CALL_TIMEOUT_MS
      ))
    } catch {
      outcome = 'stuck'
    }

    if (this.disposed) return { ok: false, error: 'AI 助手会话已关闭。' }
    if (outcome !== 'ok') {
      const message = mapSendFailureMessage(outcome, this.platform.label)
      this.setStatus(outcome === 'no-composer' ? 'needs-login' : 'error', '发送未完成', message)
      if (outcome === 'no-composer') this.startPolling(LOGIN_POLL_MS)
      return { ok: false, error: message }
    }

    this.hasSentPrompt = true
    this.pushMessage({
      id: randomUUID(),
      role: 'user',
      text: promptToSend,
      displayText: userText,
      draft: null,
      createdAt: Date.now()
    })
    this.pendingTurn = {
      startedAt: Date.now(),
      prevReplyId,
      lastAnswer: '',
      lastAnswerChangedAt: 0,
      sawActive: false
    }
    this.setStatus('generating', `正在等待 ${this.platform.label} 回复…`, '')
    this.startPolling(GENERATION_POLL_MS)
    return { ok: true }
  }

  close(): void {
    if (this.disposed) return
    this.disposed = true
    this.pendingTurn = null
    this.stopPolling()
    this.parent.removeListener('closed', this.parentClosed)
    if (!this.ownerWebContents.isDestroyed()) {
      this.ownerWebContents.removeListener('destroyed', this.ownerDestroyed)
    }
    const contents = this.view.webContents
    if (!this.parent.isDestroyed()) this.parent.contentView.removeChildView(this.view)
    if (!contents.isDestroyed()) contents.close()
    this.onClosed(this.id)
  }

  private pushMessage(message: GroupAgentAssistantMessage): void {
    this.messages = [...this.messages, message].slice(-MAX_ASSISTANT_MESSAGES)
  }

  private setStatus(status: GroupAgentAssistantStatus, statusText: string, error: string): void {
    if (this.status === status && this.statusText === statusText && this.error === error) return
    this.status = status
    this.statusText = statusText
    this.error = error
    this.emit()
  }

  private emit(): void {
    if (!this.disposed) this.onState(this.getState())
  }

  private keepRenderingWhileHidden(): void {
    if (this.disposed || this.view.webContents.isDestroyed()) return
    try {
      this.view.webContents.setBackgroundThrottling(false)
    } catch { /* Closing. */ }
  }

  private startPolling(intervalMs: number): void {
    this.stopPolling()
    this.timer = setInterval(() => {
      void this.poll()
    }, intervalMs)
  }

  private stopPolling(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async installTheme(): Promise<void> {
    if (this.disposed) return
    const contents = this.view.webContents
    if (contents.isDestroyed()) return
    try {
      if (new URL(contents.getURL()).origin !== this.expectedOrigin) return
    } catch { return }
    const rules = this.platform.page.theme
    await questionPageCall(
      contents,
      `${themeSource};window.__cmdTerminalTheme.configure(${JSON.stringify({
        theme: this.theme,
        dark: rules?.dark ?? [],
        light: rules?.light ?? [],
        storage: rules?.storage ?? []
      })});true`
    ).catch(() => {})
  }

  private async ensureConfigured(url: string): Promise<void> {
    if (this.configuredUrl === url) return
    const contents = this.view.webContents
    const rules = this.platform.page.theme
    // Configure the interceptor with every automation/command/injection flag disabled.
    // No console listener is attached to this WebContentsView, so nothing can execute.
    await questionPageCall(
      contents,
      `${interceptorSource}\n;window.__cmdTerminalInterceptor.configure(${JSON.stringify({
        enabled: false,
        computerUseEnabled: false,
        promptInjectionEnabled: false,
        prefix: '',
        armBaseline: true,
        compactionWorker: true,
        page: focusInterceptorPage(this.platform.id, this.platform.page)
      })});${themeSource}\n;window.__cmdTerminalTheme.configure(${JSON.stringify({
        theme: this.theme,
        dark: rules?.dark ?? [],
        light: rules?.light ?? [],
        storage: rules?.storage ?? []
      })});true`
    )
    this.configuredUrl = url
  }

  private async readSnapshot(): Promise<AssistantPageSnapshot | null> {
    const contents = this.view.webContents
    if (this.disposed || contents.isDestroyed()) return null
    return await questionPageCall<AssistantPageSnapshot | null>(
      contents,
      'window.__cmdTerminalInterceptor?.focusSnapshot(undefined, false) ?? null'
    )
  }

  private async poll(): Promise<void> {
    if (this.disposed || this.polling) return
    const contents = this.view.webContents
    if (contents.isDestroyed()) return
    this.polling = true
    try {
      const url = contents.getURL()
      let parsedUrl: URL | null = null
      try {
        if (url && url !== 'about:blank') parsedUrl = new URL(url)
      } catch {
        parsedUrl = null
      }

      if (this.status === 'loading' || this.status === 'needs-login') {
        if (!parsedUrl) return
        if (parsedUrl.origin !== this.expectedOrigin) {
          this.setStatus('needs-login', `请先完成 ${this.platform.label} 登录或验证（点「打开网页」处理）。`, '')
          this.startPolling(LOGIN_POLL_MS)
          return
        }
        await this.ensureConfigured(url)
        const snapshot = await this.readSnapshot()
        if (this.disposed) return
        if (snapshot?.ready) {
          this.stopPolling()
          this.setStatus('ready', `已就绪（${this.platform.label} · ${this.accountLabel}）`, '')
          return
        }
        if (Date.now() - this.createdAt >= LOGIN_HINT_DELAY_MS) {
          this.setStatus('needs-login', `尚未检测到 ${this.platform.label} 输入框，可能需要登录或通过验证（点「打开网页」查看）。`, '')
          this.startPolling(LOGIN_POLL_MS)
        }
        return
      }

      if (this.status === 'generating' && this.pendingTurn) {
        const pending = this.pendingTurn
        if (Date.now() - pending.startedAt >= GENERATION_TIMEOUT_MS) {
          this.pendingTurn = null
          this.stopPolling()
          this.setStatus('error', '等待回复超时', `等待 ${this.platform.label} 回复超时，可点「打开网页」查看实际状态。`)
          return
        }
        if (!parsedUrl || parsedUrl.origin !== this.expectedOrigin) return
        await this.ensureConfigured(url)
        const snapshot = await this.readSnapshot()
        if (this.disposed || !snapshot || this.pendingTurn !== pending) return

        if (snapshot.sendFailure) {
          this.pendingTurn = null
          this.stopPolling()
          const msg = snapshot.sendFailure.message?.trim() || `${this.platform.label} 提示发送失败，请点「打开网页」查看。`
          this.setStatus('error', '发送失败', msg)
          return
        }

        if (snapshot.generating === 'active') {
          pending.sawActive = true
          if (pending.lastAnswer) pending.lastAnswerChangedAt = Date.now()
        }

        const reply = snapshot.reply
        const replyId = String(reply?.sourceMessageId ?? '')
        const isDistinctReply = !pending.prevReplyId || !replyId || replyId !== pending.prevReplyId
        const answer = isDistinctReply ? String(reply?.answer ?? '').trim() : ''

        if (answer) {
          if (answer !== pending.lastAnswer) {
            pending.lastAnswer = answer
            pending.lastAnswerChangedAt = Date.now()
            this.setStatus('generating', `正在接收 ${this.platform.label} 回复…`, '')
          }
          const settleMs = snapshot.generating === 'idle' ? SETTLE_IDLE_MS : SETTLE_UNKNOWN_MS
          if (snapshot.generating !== 'active' && Date.now() - pending.lastAnswerChangedAt >= settleMs) {
            const parsed = parseAgentDraftFromReply(pending.lastAnswer)
            this.pendingTurn = null
            this.stopPolling()
            this.pushMessage({
              id: randomUUID(),
              role: 'assistant',
              text: pending.lastAnswer,
              displayText: parsed.displayText,
              draft: parsed.draft,
              createdAt: Date.now()
            })
            this.setStatus('ready', `已就绪（${this.platform.label} · ${this.accountLabel}）`, '')
          }
          return
        }

        if (snapshot.replyError && snapshot.generating !== 'active') {
          this.pendingTurn = null
          this.stopPolling()
          const msg = snapshot.replyError.message?.trim() || `${this.platform.label} 返回错误，请点「打开网页」查看。`
          this.setStatus('error', '生成失败', msg)
          return
        }

        if (pending.sawActive && snapshot.generating === 'idle') {
          this.setStatus('generating', `正在整理 ${this.platform.label} 回复…`, '')
        }
      }
    } catch {
      // Transient DOM transitions during navigation are retried on the next tick.
    } finally {
      this.polling = false
    }
  }
}

export class GroupAgentAssistantService {
  private readonly sessions = new Map<string, AssistantSession>()
  private theme: AppTheme

  constructor(
    private readonly store: PlatformAccountReadStore,
    initialTheme: AppTheme,
    private readonly emitState: (state: GroupAgentAssistantState) => void
  ) {
    this.theme = initialTheme
  }

  start(parent: BrowserWindow, owner: WebContents, request: GroupAgentAssistantStartRequest): GroupAgentAssistantState {
    if (parent.isDestroyed() || owner.isDestroyed()) throw new Error('应用窗口不可用。')
    const basePlatform = platformById(request.platformId)
    if (!basePlatform) throw new Error('不支持的辅助平台。')

    let resolvedPlatform: ChatPlatform = basePlatform
    let accountId = DEFAULT_PLATFORM_ACCOUNT_ID
    let accountLabel = '默认账号'

    if (supportsPlatformAccounts(basePlatform.id)) {
      const requestedId = String(request.accountId || DEFAULT_PLATFORM_ACCOUNT_ID)
      const validAccounts = listPlatformAccounts(this.store, basePlatform.id).filter(item => !item.cleanupPending)
      const matched = validAccounts.find(item => item.id === requestedId)
      if (!matched) throw new Error('所选辅助账号不可用，请重新选择。')
      accountId = matched.id
      accountLabel = matched.label
      resolvedPlatform = platformForAccount(basePlatform.id, accountId)
    }

    // One isolated assistant view per owner renderer at a time to avoid orphaned pages.
    this.closeByOwner(owner)

    const session = new AssistantSession(
      parent,
      owner,
      resolvedPlatform,
      accountId,
      accountLabel,
      this.theme,
      this.emitState,
      id => {
        if (this.sessions.get(id) === session) this.sessions.delete(id)
      }
    )
    this.sessions.set(session.id, session)
    return session.getState()
  }

  send(owner: WebContents, request: GroupAgentAssistantSendRequest): Promise<GroupAgentAssistantSendResult> {
    const session = this.sessions.get(String(request?.sessionId ?? ''))
    if (!session || !session.ownsOwner(owner)) {
      return Promise.resolve({ ok: false, error: 'AI 助手会话不存在或已关闭。' })
    }
    return session.send(request)
  }

  setViewport(owner: WebContents, sessionId: string, bounds: unknown, visible: boolean): void {
    const session = this.sessions.get(sessionId)
    if (!session || !session.ownsOwner(owner)) return
    session.setViewport(bounds, visible)
  }

  stopWaiting(owner: WebContents, sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || !session.ownsOwner(owner)) return
    session.stopWaiting()
  }

  close(owner: WebContents, sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || !session.ownsOwner(owner)) return
    session.close()
  }

  setTheme(theme: AppTheme): void {
    this.theme = theme
    for (const session of this.sessions.values()) session.setTheme(theme)
  }

  closeByOwner(owner: WebContents): void {
    for (const session of [...this.sessions.values()]) {
      if (session.ownsOwner(owner)) session.close()
    }
  }

  dispose(): void {
    for (const session of [...this.sessions.values()]) session.close()
    this.sessions.clear()
  }
}
