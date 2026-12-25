import { WebContentsView, shell } from 'electron'
import type { BrowserWindow, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { questionChatBounds } from '../shared/deepseek-question'
import { focusInterceptorPage } from '../shared/focus-chat'
import {
  GROUP_AGENT_ASSISTANT_MAX_INPUT,
  buildAgentAssistantFollowUpPrompt,
  buildAgentAssistantInitialPrompt,
  buildRoleSyncAssistantFollowUpPrompt,
  buildRoleSyncAssistantInitialPrompt,
  buildTeamDesignAssistantFollowUpPrompt,
  buildTeamDesignAssistantInitialPrompt,
  parseAgentDraftFromReply,
  parseRoleUpdatesFromReply,
  parseTeamDraftFromReply
} from '../shared/group-agent-assistant'
import type {
  GroupAgentAssistantContextMember,
  GroupAgentAssistantMessage,
  GroupAgentAssistantMode,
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

interface AssistantPageSnapshot {
  path: string
  ready: boolean
  nativeDraft?: boolean
  generating: 'active' | 'idle' | 'unknown'
  userMarker: string
  hasHistory: boolean
  answer?: string
  sendFailure?: { message?: string } | null
  replyError?: { message?: string } | null
}

interface AssistantRoute {
  url: URL
  isHome: boolean
  conversationPath: string | null
}

interface AssistantSubmission {
  token: string
  marker: string
  message: GroupAgentAssistantMessage
}

const READINESS_POLL_MS = 600
const LOGIN_POLL_MS = 1_000
const GENERATION_POLL_MS = 500
const LOGIN_HINT_DELAY_MS = 12_000
const SETTLE_IDLE_MS = 1_400
const SETTLE_UNKNOWN_MS = 3_000
const GENERATION_TIMEOUT_MS = 180_000
const SEND_CALL_TIMEOUT_MS = 15_000
const MAX_DRAFT_CLEAR_ATTEMPTS = 3
const DRAFT_CLEAR_RETRY_MS = 120
const MAX_ASSISTANT_MESSAGES = 80
const CONVERSATION_CHANGED = '网页已切换到其他对话，请返回助手原对话，或点「新开对话」。'

function mapSendFailureMessage(outcome: string, label: string): string {
  switch (outcome) {
    case 'no-composer':
      return `未检测到 ${label} 输入框，请点「打开网页」确认登录状态或页面是否加载完成。`
    case 'busy':
      return `${label} 当前正忙或输入框里有未发送附件，请点「打开网页」检查后再试。`
    case 'clear-failed':
      return `未能清空 ${label} 输入框中的已有内容，请点「打开网页」检查后再试。`
    case 'insert-failed':
      return `未能将内容填入 ${label} 输入框，请点「打开网页」手动检查。`
    case 'stuck':
      return `已尝试提交给 ${label}，但未收到确认。为避免重复发送，请点「打开网页」查看实际状态。`
    case 'invalid':
      return '输入内容为空或超过平台长度限制，请精简后再试。'
    case 'cancelled':
      return '本次发送已取消。'
    case 'conversation-changed':
      return CONVERSATION_CHANGED
    case 'unavailable':
      return `暂时无法读取 ${label} 页面，请点「打开网页」检查或重试。`
    default:
      return `发送给 ${label} 失败（${outcome}），请点「打开网页」查看。`
  }
}

class AssistantSession {
  readonly id = randomUUID()
  private readonly view: WebContentsView
  private readonly expectedOrigin: string
  private readonly homePath: RegExp
  private readonly createdAt = Date.now()
  private configuredUrl = ''
  private navigationRevision = 0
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
  private conversationPath: string | null = null
  private lastSubmission: AssistantSubmission | null = null
  private confirmedMarker = ''
  private sendingToken: string | null = null
  private pendingTurn: {
    submission: AssistantSubmission
    startedAt: number
    lastAnswer: string
    lastAnswerChangedAt: number
    mode: GroupAgentAssistantMode
    roleMembers: GroupAgentAssistantContextMember[]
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
    const home = new URL(platform.homeUrl)
    this.expectedOrigin = home.origin
    this.homePath = new RegExp(platform.page.newChatPathPattern ?? '^/$')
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
      if (!details.isMainFrame) return
      this.navigationRevision++
      if (!details.isSameDocument) this.configuredUrl = ''
    })
    contents.on('dom-ready', () => {
      this.keepRenderingWhileHidden()
      void this.installTheme()
    })
    contents.on('did-finish-load', () => this.keepRenderingWhileHidden())
    contents.on('did-fail-load', (_event, code, _description, _url, isMain) => {
      if (isMain && code !== -3 && !this.disposed) {
        this.configuredUrl = ''
        this.cancelSend()
        this.pendingTurn = null
        this.stopPolling()
        this.setStatus('error', '页面加载失败', `${platform.label} 加载失败（${code}），请检查网络或切换其他平台。`)
      }
    })
    contents.on('render-process-gone', () => {
      if (this.disposed) return
      this.configuredUrl = ''
      this.cancelSend()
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
    this.cancelSend()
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
    const route = this.readRoute()
    if (!route || route.url.href === 'about:blank') {
      return { ok: false, error: `${this.platform.label} 页面尚未就绪，请稍候。` }
    }
    if (route.url.origin !== this.expectedOrigin) {
      this.setStatus('needs-login', `请先完成 ${this.platform.label} 登录或验证（点「打开网页」处理）。`, '')
      this.startPolling(LOGIN_POLL_MS)
      return { ok: false, error: `请先完成 ${this.platform.label} 登录或验证。` }
    }
    if (!this.canReadRoute(route)) return { ok: false, error: CONVERSATION_CHANGED }

    const token = randomUUID()
    this.sendingToken = token
    this.stopPolling()
    this.setStatus('sending', `正在向 ${this.platform.label} 发送…`, '')
    const revision = this.navigationRevision
    let before = await this.readSnapshot(route, this.lastSubmission?.marker).catch(() => null)
    if (this.sendingToken !== token) return { ok: false, cancelled: true }
    if (!this.isCurrentRoute(route, revision)) return this.failSend(token, 'conversation-changed')
    if (!before) return this.failSend(token, 'unavailable')

    // Recover the receipt when the site accepted a previous send after its IPC was cancelled.
    if (this.lastSubmission && before.userMarker === this.lastSubmission.marker) {
      this.confirmSubmission(route, this.lastSubmission)
    }
    const homeMarker = this.conversationPath === null ? this.confirmedMarker : null
    if (homeMarker !== null && (!route.isHome || (homeMarker ? before.userMarker !== homeMarker : before.hasHistory))) {
      return this.failSend(token, 'conversation-changed')
    }
    if (!before.ready) return this.failSend(token, 'no-composer')
    if (before.generating === 'active') return this.failSend(token, 'busy')

    let clearAttempts = 0
    const clearComposerDraft = async (): Promise<string | null> => {
      while (clearAttempts < MAX_DRAFT_CLEAR_ATTEMPTS) {
        clearAttempts++
        const cleared = await this.clearDraft(route, homeMarker)
        if (this.sendingToken !== token) return 'cancelled'
        if (!this.isCurrentRoute(route, revision)) return 'conversation-changed'
        if (cleared !== 'ok' && cleared !== 'clear-failed') return cleared
        await new Promise(resolve => setTimeout(resolve, DRAFT_CLEAR_RETRY_MS))
        if (this.sendingToken !== token) return 'cancelled'
        if (!this.isCurrentRoute(route, revision)) return 'conversation-changed'
        before = await this.readSnapshot(route, this.lastSubmission?.marker).catch(() => null)
        if (this.sendingToken !== token) return 'cancelled'
        if (!this.isCurrentRoute(route, revision)) return 'conversation-changed'
        if (!before) return 'unavailable'
        if (homeMarker !== null && (!route.isHome || (homeMarker ? before.userMarker !== homeMarker : before.hasHistory))) {
          return 'conversation-changed'
        }
        if (!before.ready) return 'no-composer'
        if (before.generating === 'active') return 'busy'
        if (!before.nativeDraft) return null
      }
      return 'clear-failed'
    }

    if (before.nativeDraft) {
      const failure = await clearComposerDraft()
      if (failure === 'cancelled') return { ok: false, cancelled: true }
      if (failure) return this.failSend(token, failure)
    }

    const mode = request.context.mode
    const prompt = this.hasSentPrompt
      ? (mode === 'sync_roles'
        ? buildRoleSyncAssistantFollowUpPrompt(userText)
        : mode === 'team_design'
          ? buildTeamDesignAssistantFollowUpPrompt(userText, request.context.teamDesign?.expectedCount)
          : buildAgentAssistantFollowUpPrompt(userText))
      : (mode === 'sync_roles'
        ? buildRoleSyncAssistantInitialPrompt(userText, request.context)
        : mode === 'team_design'
          ? buildTeamDesignAssistantInitialPrompt(userText, request.context)
          : buildAgentAssistantInitialPrompt(userText, request.context))
    const roleMembers = mode === 'sync_roles'
      ? request.context.existingAgents.map(agent => ({
          id: agent.id,
          name: agent.name,
          platformId: agent.platformId,
          rolePrompt: agent.rolePrompt
        }))
      : []
    const submission: AssistantSubmission = {
      token,
      marker: `W2T_AGENT_${token.replace(/-/g, '')}`,
      message: { id: token, role: 'user', text: prompt, displayText: userText, draft: null, createdAt: Date.now() }
    }
    const previousSubmission = this.lastSubmission
    const args = [`【${submission.marker}】\n\n${prompt}`, this.expectedOrigin, route.url.pathname, token, route.isHome, homeMarker]
    let outcome: string
    for (;;) {
      this.lastSubmission = submission
      outcome = await questionPageCall<string>(
        contents,
        `window.__cmdTerminalInterceptor?.sendAgentAssistant(...${JSON.stringify(args)}) ?? 'no-composer'`,
        SEND_CALL_TIMEOUT_MS
      ).catch(() => 'stuck')
      if (this.sendingToken !== token) return { ok: false, cancelled: true }
      if (outcome !== 'busy' || clearAttempts >= MAX_DRAFT_CLEAR_ATTEMPTS || !this.isCurrentRoute(route, revision)) break
      const block = await questionPageCall<string | null>(
        contents,
        'window.__cmdTerminalInterceptor?.userSendBlock?.() ?? null',
        SEND_CALL_TIMEOUT_MS
      ).catch(() => null)
      if (this.sendingToken !== token) return { ok: false, cancelled: true }
      if (!this.isCurrentRoute(route, revision)) {
        this.lastSubmission = previousSubmission
        return this.failSend(token, 'conversation-changed')
      }
      if (block !== 'text-draft') break
      this.lastSubmission = previousSubmission
      const failure = await clearComposerDraft()
      if (failure === 'cancelled') return { ok: false, cancelled: true }
      if (failure) return this.failSend(token, failure)
    }
    // A full navigation after the press can destroy the page-side confirmation promise.
    // In that case the new document must show this exact submission before we adopt it.
    const awaitingReceipt = outcome === 'stuck' && !this.isCurrentRoute(route, revision)
    if (outcome !== 'ok' && !awaitingReceipt) {
      if (outcome !== 'stuck') this.lastSubmission = previousSubmission
      return this.failSend(token, outcome)
    }
    this.sendingToken = null
    if (outcome === 'ok') this.noteDispatched(submission)
    this.pendingTurn = {
      submission,
      startedAt: Date.now(),
      lastAnswer: '',
      lastAnswerChangedAt: 0,
      mode,
      roleMembers
    }
    this.setStatus('generating', `正在等待 ${this.platform.label} 回复…`, '')
    this.startPolling(GENERATION_POLL_MS)
    return { ok: true, ...(awaitingReceipt && { keepInput: true }) }
  }

  close(): void {
    if (this.disposed) return
    this.cancelSend()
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

  private noteDispatched(submission: AssistantSubmission): boolean {
    this.hasSentPrompt = true
    if (this.messages.some(message => message.id === submission.token)) return false
    this.pushMessage(submission.message)
    return true
  }

  private confirmSubmission(route: AssistantRoute, submission: AssistantSubmission): void {
    this.confirmedMarker = submission.marker
    this.conversationPath ??= route.conversationPath
    if (this.noteDispatched(submission)) this.emit()
  }

  private failSend(token: string, outcome: string): GroupAgentAssistantSendResult {
    if (this.sendingToken !== token) return { ok: false, cancelled: true }
    this.sendingToken = null
    const message = mapSendFailureMessage(outcome, this.platform.label)
    this.setStatus(outcome === 'no-composer' ? 'needs-login' : 'error', '发送未完成', message)
    if (outcome === 'no-composer') this.startPolling(LOGIN_POLL_MS)
    return { ok: false, error: message }
  }

  private cancelSend(): void {
    const token = this.sendingToken
    this.sendingToken = null
    if (!token || this.lastSubmission?.token !== token) return
    const contents = this.view.webContents
    if (!contents.isDestroyed()) {
      void questionPageCall(contents,
        `window.__cmdTerminalInterceptor?.cancelScopedUser(${JSON.stringify(token)})`).catch(() => {})
    }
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

  private readRoute(): AssistantRoute | null {
    try {
      const url = new URL(this.view.webContents.getURL())
      const sameOrigin = url.origin === this.expectedOrigin
      return {
        url,
        isHome: sameOrigin && this.homePath.test(url.pathname),
        conversationPath: sameOrigin && this.platform.conversationIdFromPath(url.pathname)
          ? url.pathname.replace(/\/$/, '') : null
      }
    } catch { return null }
  }

  private canReadRoute(route: AssistantRoute): boolean {
    if (this.conversationPath) return route.conversationPath === this.conversationPath
    return route.isHome || !!(this.lastSubmission && route.conversationPath)
  }

  private isCurrentRoute(route: AssistantRoute, revision: number): boolean {
    return !this.disposed && !this.view.webContents.isDestroyed() &&
      revision === this.navigationRevision && route.url.href === this.view.webContents.getURL()
  }

  private async ensureConfigured(route: AssistantRoute, revision: number): Promise<boolean> {
    if (this.configuredUrl === route.url.href) return true
    const contents = this.view.webContents
    // Configure the interceptor with every automation/command/injection flag disabled.
    // No console listener is attached to this WebContentsView, so nothing can execute.
    const installed = await questionPageCall<boolean>(
      contents,
      `(() => {
        if (location.origin !== ${JSON.stringify(this.expectedOrigin)} ||
            location.pathname !== ${JSON.stringify(route.url.pathname)}) return false;
        ${interceptorSource}\n;window.__cmdTerminalInterceptor.configure(${JSON.stringify({
        enabled: false,
        computerUseEnabled: false,
        promptInjectionEnabled: false,
        prefix: '',
        compactionWorker: true,
        page: focusInterceptorPage(this.platform.id, this.platform.page)
      })});
        return true;
      })()`
    )
    if (!installed || !this.isCurrentRoute(route, revision)) return false
    this.configuredUrl = route.url.href
    return true
  }

  private async clearDraft(route: AssistantRoute, homeMarker: string | null): Promise<string> {
    const args = [this.expectedOrigin, route.url.pathname, homeMarker]
    return await questionPageCall<string>(
      this.view.webContents,
      `window.__cmdTerminalInterceptor?.clearAgentAssistantDraft(...${JSON.stringify(args)}) ?? 'no-composer'`,
      SEND_CALL_TIMEOUT_MS
    ).catch(() => 'unavailable')
  }

  private async readSnapshot(route: AssistantRoute, marker?: string): Promise<AssistantPageSnapshot | null> {
    const revision = this.navigationRevision
    const contents = this.view.webContents
    if (!this.isCurrentRoute(route, revision) || !await this.ensureConfigured(route, revision) ||
        !this.isCurrentRoute(route, revision)) return null
    const args = [this.expectedOrigin, route.url.pathname, marker ?? '']
    const snapshot = await questionPageCall<AssistantPageSnapshot | null>(
      contents,
      `window.__cmdTerminalInterceptor?.agentAssistantSnapshot(...${JSON.stringify(args)}) ?? null`
    )
    return this.isCurrentRoute(route, revision) && snapshot?.path === route.url.pathname ? snapshot : null
  }

  private async poll(): Promise<void> {
    if (this.disposed || this.polling) return
    const contents = this.view.webContents
    if (contents.isDestroyed()) return
    this.polling = true
    try {
      const route = this.readRoute()
      if (this.status === 'loading' || this.status === 'needs-login') {
        if (!route || route.url.href === 'about:blank') return
        if (route.url.origin !== this.expectedOrigin) {
          this.setStatus('needs-login', `请先完成 ${this.platform.label} 登录或验证（点「打开网页」处理）。`, '')
          this.startPolling(LOGIN_POLL_MS)
          return
        }
        if (!this.canReadRoute(route)) {
          this.stopPolling()
          this.setStatus('error', '网页已切换对话', CONVERSATION_CHANGED)
          return
        }
        const snapshot = await this.readSnapshot(route)
        if (this.disposed || (this.status !== 'loading' && this.status !== 'needs-login')) return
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
        if (!route || route.url.href === 'about:blank') return
        if (!this.canReadRoute(route)) {
          this.pendingTurn = null
          this.stopPolling()
          this.setStatus('error', '网页已切换对话', CONVERSATION_CHANGED)
          return
        }
        if (this.confirmedMarker !== pending.submission.marker && Date.now() - pending.startedAt >= SEND_CALL_TIMEOUT_MS) {
          this.pendingTurn = null
          this.stopPolling()
          this.setStatus('error', '未确认发送', mapSendFailureMessage('stuck', this.platform.label))
          return
        }
        const snapshot = await this.readSnapshot(route, pending.submission.marker)
        if (this.disposed || !snapshot || this.pendingTurn !== pending) return
        if (snapshot.userMarker !== pending.submission.marker) return
        this.confirmSubmission(route, pending.submission)

        if (snapshot.sendFailure) {
          this.pendingTurn = null
          this.stopPolling()
          const msg = snapshot.sendFailure.message?.trim() || `${this.platform.label} 提示发送失败，请点「打开网页」查看。`
          this.setStatus('error', '发送失败', msg)
          return
        }

        if (snapshot.generating === 'active') pending.lastAnswerChangedAt = Date.now()
        const answer = String(snapshot.answer ?? '').trim()

        if (answer) {
          if (answer !== pending.lastAnswer) {
            pending.lastAnswer = answer
            pending.lastAnswerChangedAt = Date.now()
            this.setStatus('generating', `正在接收 ${this.platform.label} 回复…`, '')
          }
          const settleMs = snapshot.generating === 'idle' ? SETTLE_IDLE_MS : SETTLE_UNKNOWN_MS
          if (snapshot.generating !== 'active' && Date.now() - pending.lastAnswerChangedAt >= settleMs) {
            this.pendingTurn = null
            this.stopPolling()
            if (pending.mode === 'sync_roles') {
              const parsed = parseRoleUpdatesFromReply(pending.lastAnswer, pending.roleMembers)
              this.pushMessage({
                id: randomUUID(),
                role: 'assistant',
                text: pending.lastAnswer,
                displayText: parsed.displayText,
                draft: null,
                roleUpdates: parsed.roleUpdates,
                createdAt: Date.now()
              })
            } else if (pending.mode === 'team_design') {
              const parsed = parseTeamDraftFromReply(pending.lastAnswer)
              this.pushMessage({
                id: randomUUID(),
                role: 'assistant',
                text: pending.lastAnswer,
                displayText: parsed.displayText,
                draft: null,
                teamDraft: parsed.teamDraft,
                ...(parsed.truncated ? { teamDraftTruncated: true } : {}),
                createdAt: Date.now()
              })
            } else {
              const parsed = parseAgentDraftFromReply(pending.lastAnswer)
              this.pushMessage({
                id: randomUUID(),
                role: 'assistant',
                text: pending.lastAnswer,
                displayText: parsed.displayText,
                draft: parsed.draft,
                createdAt: Date.now()
              })
            }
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
