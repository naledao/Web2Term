import AppPopover from './components/AppPopover'
import { useUpdateDraft } from './update-drafts'
import { editNote, noteDrafts, restoreNoteDraft } from './note-drafts'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import WorkspaceIcon from './components/WorkspaceIcon'
import { executionStatus } from './execution-status'
import { subscribeWithSnapshot } from './subscribe-with-snapshot'
import { useCollapseMotion } from './use-collapse-motion'
import { sessionLayoutKey, type WorkspaceLayout } from './workspace-layout'
import GitDialog from './components/GitDialog'
import { ToolSurfaceContext } from './components/ToolSurfaceContext'
import OperationBlockNotice from './components/OperationBlockNotice'
import type { OperationNotice, OperationNoticeContent } from './components/OperationBlockNotice'
import { operationBlock } from '@shared/operation-block'
import type { OperationBlock, OperationBlockReason } from '@shared/operation-block'
import type { EmbedActionResult, EmbedCommand } from '@shared/types'
import { Filemanager, Willow } from '@svar-ui/react-filemanager'
import MDEditor from '@uiw/react-md-editor'
import { Menu } from '@base-ui/react/menu'
import { Dialog } from '@base-ui/react/dialog'
import SshTerminalLocation from './components/SshTerminalLocation'
import SshPasswordField from './components/SshPasswordField'
import { canEditSshTextFile } from '@shared/ssh-file-edit'
import type { SshTextFileTarget } from '@shared/ssh-file-edit'
import RemoteRipgrepDialog from './components/RemoteRipgrepDialog'
import type { RemoteRipgrepState } from '@shared/remote-ripgrep'
import PdfPreviewDialog from './components/PdfPreviewDialog'
import ImagePreviewDialog from './components/ImagePreviewDialog'
import { useToolWindows, ToolWindowDock } from './components/ToolWindows'
import type { PdfPreviewTarget } from './components/PdfPreviewDialog'
import ToolPromptsDialog from './components/ToolPromptsDialog'
import type { FocusToolSkill } from '@shared/focus-skills'
import type { AutonomousTaskState } from '@shared/autonomous-task'
import TerminalActionsMenu from './components/TerminalActionsMenu'
import TerminalCommandInput from './components/TerminalCommandInput'
import ToolboxPanel from './components/ToolboxPanel'
import TerminalNotesPanel from './components/TerminalNotesPanel'
import AccountTerminalNotesDialog from './components/AccountTerminalNotesDialog'
import type { AccountTerminalNoteImport, AccountTerminalNotesResult } from '@shared/account-terminal-notes'
import ExtraTerminalPane from './components/ExtraTerminalPane'
import MountedTerminalPane, { MOUNTED_STATUS_LABELS } from './components/MountedTerminalPane'
import Web2termDeviceDialog from './components/Web2termDeviceDialog'
import { PRIMARY_TERMINAL_ID } from '@shared/mounted-terminals'
import type { MountedTerminalsState } from '@shared/mounted-terminals'
import type { Web2termDevice } from '@shared/types'
import TerminalTranscript from './components/TerminalTranscript'
import ExtraSshTerminalPane from './components/ExtraSshTerminalPane'
import SshTaskManager from './components/SshTaskManager'
import BackgroundTasksPane from './components/BackgroundTasksPane'
import ScheduledTasksPane from './components/ScheduledTasksPane'
import type { ScheduledTasksState } from '@shared/scheduled-tasks'
import GithubRepositoriesPane from './components/GithubRepositoriesPane'
import type { BackgroundTasksState } from '@shared/background-tasks'
import { countActiveBackgroundTasks } from '@shared/background-tasks'
import PanelAddMenu from './components/PanelAddMenu'
import PanelTabs, { formatPanelBadgeCount } from './components/PanelTabs'
import type { PanelTabItem } from './components/PanelTabs'
import type { TerminalActionId } from './components/TerminalActionsMenu'
import type { ToolKind } from './tool-window-state'
import ConversationTranscript from './components/ConversationTranscript'
import FocusChatView from './components/FocusChatView'
import type { ChatView } from '@shared/focus-chat'
import { DEFAULT_CHAT_VIEW, FOCUS_TOOL_LABELS, focusPlatformLabels, supportsFocusView } from '@shared/focus-chat'
import { ACCOUNT_PLATFORM_IDS, accountHasQuota, DEFAULT_PLATFORM_ACCOUNT, DEFAULT_PLATFORM_ACCOUNT_ID, supportsPlatformAccounts } from '@shared/platform-accounts'
import type { AccountPlatformId, PlatformAccount } from '@shared/platform-accounts'
import QuestionChatPanel from './components/QuestionChatPanel'
import {
  PRIMARY_SHORTCUT_MODIFIER,
  QuestionModal,
  QuestionShortcutButton,
  buildQuestionSubmission,
  resolveQuestionAnswer
} from './components/QuestionModal'
import type { QuestionChatState } from '@shared/deepseek-question'
import { supportsSelectionQuestion } from '@shared/deepseek-question'
import type { CommandLanguage } from './components/CommandViewer'
import { conversationScrollKey } from './conversation-scroll'
import { terminalCommandHistory } from './terminal-command-history'
import brandIcon from './assets/brand-icon.png'
import type { IApi as FilemanagerApi, IEntity as FilemanagerEntity } from '@svar-ui/react-filemanager'
import type { CSSProperties, FormEvent, JSX, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { CHATGPT_DOT_HOME, CHATGPT_ORIGIN, formatHumanVerificationSummary, formatUsageLimitSummary, isChatgptDotUrl, isQuestionPayload, canEditTerminalNotes, terminalNotesOwnerKey } from '@shared/types'
import { sshWorkingDirectory } from '@shared/ssh-directory'
import { isPdfPath } from '@shared/pdf-preview'
import './components/CommandViewer.css'
import { CHAT_PLATFORMS } from '@shared/platforms'
import type {
  AppTheme,
  AppSettings,
  AutomationState,
  BackendAuthState,
  Conversation,
  ConversationAttachment,
  ConversationMessage,
  EmbedState,
  ExecutionMode,
  ExecutionRecord,
  RecentCommandJson,
  ExecutionStatus,
  InterceptorStatus,
  ManagedSessionSummary,
  SshHost,
  SshHostDraft,
  SshFileEntry,
  SshState,
  TerminalNotes,
  TerminalState,
  ExtraTerminal,
  WorkspaceProject
} from '@shared/types'

const CommandViewer = lazy(() => import('./components/CommandViewer'))
const SshFileEditor = lazy(() => import('./components/SshFileEditor'))

const INITIAL_EMBED_STATE: EmbedState = {
  url: '',
  title: '',
  isLoading: true,
  canGoBack: false,
  canGoForward: false,
  conversationId: null,
  botCheckSince: null,
  usageLimit: null,
  humanVerification: null,
  loginRequired: null
}

function isGoogleSignInRejected(url: string): boolean {
  const page = URL.parse(url)
  return page?.origin === 'https://accounts.google.com' && /^\/(?:v\d+\/)?signin\/rejected\/?$/.test(page.pathname)
}

// A stable empty transcript keeps the memoized focus view from re-rendering while loading.
const EMPTY_MESSAGES: ConversationMessage[] = []
const PANEL_MIN_WIDTH = 320

/** `extra:<id>` is a manual-only terminal; all AI-controlled terminals share the `terminal` (AI终端) tab. */
type PanelTab = 'control' | 'terminal' | 'toolbox' | 'question' | 'background' | 'scheduled' | 'github' | 'monitor' | `extra:${string}`

interface ScopedOperationNotice extends OperationNotice {
  scope: object
  runtimeReason?: OperationBlockReason
  navigation?: EmbedCommand | 'switch-platform'
}

const embedOperations: Record<EmbedCommand, string> = {
  back: '后退',
  forward: '前进',
  reload: '刷新页面',
  stop: '停止加载',
  home: '回到首页'
}

function adjacentPanelTab(ids: PanelTab[], removed: PanelTab, remaining = ids.filter(id => id !== removed)): PanelTab {
  const index = ids.indexOf(removed)
  if (index < 0) return 'terminal'
  return ids.slice(index + 1).find(id => remaining.includes(id))
    ?? ids.slice(0, index).reverse().find(id => remaining.includes(id))
    ?? 'terminal'
}

/* Layout sizes live in localStorage so they survive the App remount that happens
 * when the workspace switches to another session (WorkspaceApp keys App by session id).
 * Each session keeps its own copy under `<key>.<sessionId>`. Width may inherit the
 * legacy global size; collapse state is session-only so new chats start expanded. */
const STORAGE_PANEL_WIDTH = 'layout.panelWidth'
const STORAGE_PANEL_COLLAPSED = 'layout.panelCollapsed'
const STORAGE_PANEL_TAB = 'layout.panelTab'
const STORAGE_BACKGROUND_TASKS_OPEN = 'layout.backgroundTasksOpen'
const STORAGE_SCHEDULED_TASKS_OPEN = 'layout.scheduledTasksOpen'
const STORAGE_GITHUB_REPOSITORIES_OPEN = 'layout.githubRepositoriesOpen'
const STORAGE_BACKGROUND_TASK_LATEST = 'layout.backgroundTaskLatest'

function readChatView(sessionId: string, platformId: string, fallback: ChatView = DEFAULT_CHAT_VIEW): ChatView {
  try {
    const view = localStorage.getItem('chat.view.' + sessionId + '.' + platformId)
    if (view === 'local' || view === 'original') return view
    if (view === 'focus') return supportsFocusView(platformId) ? 'focus' : 'original'
  } catch { /* Storage may be unavailable; the default view still applies. */ }
  return fallback === 'focus' && !supportsFocusView(platformId) ? 'original' : fallback
}

function readStoredNumber(key: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return fallback
    const value = Number(raw)
    return Number.isFinite(value) ? value : fallback
  } catch {
    return fallback
  }
}

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return fallback
    return raw === '1'
  } catch {
    return fallback
  }
}

function toFilemanagerEntities(entries: SshFileEntry[]): FilemanagerEntity[] {
  return entries.map((entry) => ({
    id: entry.id,
    type: entry.type,
    size: entry.size,
    date: new Date(entry.modifiedAt),
    lazy: entry.type === 'folder'
  }))
}

function toSshFilemanagerData(entries: SshFileEntry[], directory: string): FilemanagerEntity[] {
  const ancestors: FilemanagerEntity[] = []
  let path = ''
  for (const part of directory.split('/').filter(Boolean)) {
    path += `/${part}`
    // Keep absolute entry IDs connected to the root; navigation loads each ancestor.
    ancestors.push({ id: path, type: 'folder', lazy: false })
  }
  return [...ancestors, ...toFilemanagerEntities(entries)]
}

function normalizeSshDirectory(value: string): string | null {
  const directory = value.trim()
  if (!directory.startsWith('/')) return null
  const parts: string[] = []
  for (const part of directory.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

function sshDirectoryBreadcrumbs(directory: string): Array<{ name: string; path: string }> {
  let path = ''
  return directory.split('/').filter(Boolean).map((name) => {
    path += `/${name}`
    return { name, path }
  })
}

const STATUS_LABEL: Record<ExecutionStatus, string> = {
  pending: '待执行',
  blocked: '需确认',
  running: '执行中',
  interrupted: '已中断',
  done: '完成',
  failed: '失败',
  timeout: '超时',
  skipped: '已跳过'
}

/** Statuses where a click can still start the command. */
const RUNNABLE: ReadonlySet<ExecutionStatus> = new Set<ExecutionStatus>(['pending', 'blocked'])

function canRetryFiles(record: ExecutionRecord): boolean {
  return record.kind === 'read_files' && (record.status === 'done' || record.status === 'failed') && (record.deliveryStatus === 'pending' || record.deliveryStatus === 'failed')
}

function executionLabel(record: ExecutionRecord): string {
  if (record.kind !== 'read_files') return STATUS_LABEL[record.status]
  if (record.status === 'running') return '读取中'
  const delivery = record.deliveryStatus
  if (delivery === 'uploading') return '发送中'
  if (delivery === 'sent') return record.status === 'failed' ? '部分读取失败，已回传' : '已发送'
  if (delivery === 'unknown') return '提交待确认'
  if (delivery === 'cancelled') return '已取消回传'
  if (canRetryFiles(record)) return delivery === 'failed' ? '回传失败' : '等待回传'
  return STATUS_LABEL[record.status]
}

/**
 * Colour a status badge by what it means rather than by which status it is.
 *
 * `blocked` is amber like a warning because that is all it is in auto mode — the
 * audit list warns, it does not stop anything.
 */
function statusTone(status: ExecutionStatus): string {
  if (status === 'running') return 'badge badge--running'
  if (status === 'done') return 'badge badge--ok'
  if (status === 'failed' || status === 'timeout') return 'badge badge--bad'
  if (status === 'interrupted') return 'badge badge--warn'
  if (status === 'blocked') return 'badge badge--warn'
  return 'badge'
}

function recentCommandCategory(payloadJson: string): 'question' | 'background' | 'command' {
  try {
    const payload = JSON.parse(payloadJson)
    if (isQuestionPayload(payload)) return 'question'
    if (typeof payload?.command === 'string' && payload.background === true) return 'background'
  } catch { /* An invalid older payload still renders as a command for inspection. */ }
  return 'command'
}

function formatTime(epochMs: number): string {
  const date = new Date(epochMs)
  const today = new Date()
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()

  return sameDay
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}

function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function conversationMessagesEqual(left: ConversationMessage[], right: ConversationMessage[]): boolean {
  if (left.length !== right.length) return false
  return left.every((message, index) => {
    const other = right[index]
    if (
      message.id !== other.id ||
      message.conversationId !== other.conversationId ||
      message.role !== other.role ||
      message.sourceMessageId !== other.sourceMessageId ||
      message.content !== other.content ||
      message.createdAt !== other.createdAt ||
      message.archived !== other.archived ||
      message.attachments.length !== other.attachments.length
    ) {
      return false
    }
    return message.attachments.every((attachment, attachmentIndex) => {
      const otherAttachment = other.attachments[attachmentIndex]
      return (
        attachment.id === otherAttachment.id &&
        attachment.messageId === otherAttachment.messageId &&
        attachment.mimeType === otherAttachment.mimeType &&
        attachment.fileName === otherAttachment.fileName &&
        attachment.sha256 === otherAttachment.sha256 &&
        attachment.width === otherAttachment.width &&
        attachment.height === otherAttachment.height &&
        attachment.sizeBytes === otherAttachment.sizeBytes &&
        attachment.ordinal === otherAttachment.ordinal
      )
    })
  })
}


interface AppProps {
  sessionId: string
  windowVisible: boolean
  sessionKind?: ManagedSessionSummary['kind']
  project?: WorkspaceProject
  initialSshDialogOpen?: boolean
  /** Which chat platform this session is showing, from the main process's session list. */
  platformId?: string
  /** Theme owned by the workspace shell, used by third-party markdown widgets too. */
  theme: AppTheme
  layout: WorkspaceLayout
  transferControls: ReactNode
  onLayout(layout: WorkspaceLayout): void
  /** Transient nonce requesting this session to expand and select its background tasks tab. */
  backgroundTasksFocusNonce?: number
  shouldHandleBackgroundTasksFocus?: (nonce: number) => boolean
  onBackgroundTasksFocusHandled?: (nonce: number) => void
  /** True while a workspace-level modal must cover the native embedded view. */
  globalModalOpen?: boolean
  /** Opens the existing device picker and restores focus to this trigger on cancel. */
  onOpenWeb2termConnection: (trigger: HTMLButtonElement | null) => void
  settings: AppSettings | null
  accountStatus: BackendAuthState['status'] | null
  onOpenLogin(trigger: HTMLElement | null): void
}

function ConversationAttachmentImage({ attachment, onPreview }: { attachment: ConversationAttachment; onPreview(source: string, name: string): void }): JSX.Element | null {
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void window.api.readConversationAttachment(attachment.id).then((value) => {
      if (!cancelled) setSrc(value)
    })
    return () => {
      cancelled = true
    }
  }, [attachment.id])

  if (!src) return null
  return (
    <>
      <button
        type="button"
        className="conversation-message__attachment-trigger"
        onClick={() => onPreview(src, attachment.fileName)}
        aria-label="预览图片"
        title="点击查看大图"
      >
        <img
          className="conversation-message__attachment"
          src={src}
          alt={attachment.fileName || 'Image attachment'}
          loading="lazy"
        />
      </button>
    </>
  )
}
export default function App({ sessionId, windowVisible, sessionKind, project, initialSshDialogOpen = false, platformId = '', theme, layout, transferControls, onLayout, backgroundTasksFocusNonce = 0, shouldHandleBackgroundTasksFocus, onBackgroundTasksFocusHandled, globalModalOpen = false, onOpenWeb2termConnection, settings, accountStatus, onOpenLogin }: AppProps): JSX.Element {
  const [chatView, setChatView] = useState<ChatView>(() => readChatView(sessionId, platformId))
  const isFocusView = chatView === 'focus' && supportsFocusView(platformId)
  const placeholderToggle = chatView === 'local'
  const chatGptSidebarShortcut = `${PRIMARY_SHORTCUT_MODIFIER} + Shift + S`
  const chatGptSidebarHint = platformId === 'chatgpt' && chatView === 'original'
    ? `先点击 ChatGPT 网页，再按 ${chatGptSidebarShortcut} 展开或收起侧栏`
    : undefined
  // The app-drawn view fading out after a switch (see selectChatView); null when none is.
  const [leavingView, setLeavingView] = useState<ChatView | null>(null)
  const leavingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (leavingTimer.current) clearTimeout(leavingTimer.current) }, [])
  const showFocusView = isFocusView || (leavingView === 'focus' && supportsFocusView(platformId))
  const showLocalView = placeholderToggle || leavingView === 'local'
  const [embed, setEmbed] = useState<EmbedState>(INITIAL_EMBED_STATE)
  const onDot = platformId === 'chatgpt' && isChatgptDotUrl(embed.url)
  const [platformAccounts, setPlatformAccounts] = useState<Record<AccountPlatformId, PlatformAccount[]>>(() =>
    Object.fromEntries(ACCOUNT_PLATFORM_IDS.map(id => [id, [{ ...DEFAULT_PLATFORM_ACCOUNT }]])) as Record<AccountPlatformId, PlatformAccount[]>)
  useEffect(() => {
    let cancelled = false
    const off = window.api.onPlatformAccountsChanged((targetPlatform, accounts) => {
      if (!cancelled && accounts.length) setPlatformAccounts(current => ({ ...current, [targetPlatform]: accounts }))
    })
    for (const id of ACCOUNT_PLATFORM_IDS) {
      void window.api.listPlatformAccounts(id).then(accounts => {
        if (!cancelled && accounts.length) setPlatformAccounts(current => ({ ...current, [id]: accounts }))
      }).catch(() => {})
    }
    return () => { cancelled = true; off() }
  }, [])
  /*
   * The site this session is actually showing.
   *
   * Derived once here because several pieces of chrome named ChatGPT outright — the home
   * button's tooltip, the address placeholder, the loading hint, the 结束任务 tooltip. With one
   * platform that was merely redundant; with three it is wrong on screen, and the loading hint
   * is the worst of them because it names the wrong site at exactly the moment the user is
   * wondering why nothing has appeared.
   */
  const activePlatform = CHAT_PLATFORMS.find((platform) => platform.id === platformId) ?? null
  const activePlatformLabel = activePlatform?.label ?? ''
  const chatTargetLabel = onDot ? 'Dot' : activePlatformLabel || '模型'
  const activePlatformHost = activePlatform
    ? activePlatform.homeUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '')
    : ''
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [interceptor, setInterceptor] = useState<InterceptorStatus | null>(null)
  const [savingPromptInjection, setSavingPromptInjection] = useState(false)
  const [promptInjectionError, setPromptInjectionError] = useState('')
  const [automation, setAutomation] = useState<AutomationState | null>(null)
  const [executions, setExecutions] = useState<ExecutionRecord[]>([])
  const [recentCommandOpen, setRecentCommandOpen] = useState(false)
  const recentCommandTriggerRef = useRef<HTMLButtonElement>(null)
  const [recentCommands, setRecentCommands] = useState<RecentCommandJson[]>([])
  const [recentCommandLoading, setRecentCommandLoading] = useState(false)
  const [recentCommandRunning, setRecentCommandRunning] = useState<string | null>(null)
  const [recentCommandCopied, setRecentCommandCopied] = useState<string | null>(null)
  const [recentCommandError, setRecentCommandError] = useState('')
  const [conversationTranscript, setConversationTranscript] = useState<{ ownerKey: string | null; messages: ConversationMessage[] }>({ ownerKey: null, messages: [] })
  const conversationRequestRef = useRef(0)
  const executionRequestRef = useRef(0)
  const [terminal, setTerminal] = useState<TerminalState | null>(null)
  const [durationNow, setDurationNow] = useState(() => Date.now())
  const [address, setAddress] = useState('')
  const [editing, setEditing] = useState(false)
  const [panelWidth, setPanelWidth] = useState(() => Math.max(
    PANEL_MIN_WIDTH,
    // A session without its own saved width starts at the minimum, not a legacy shared width.
    readStoredNumber(sessionLayoutKey(STORAGE_PANEL_WIDTH, sessionId), PANEL_MIN_WIDTH)
  ))
  // All chat views share the same sidebar layout within this session.
  const panelKey = (key: string, preset: WorkspaceLayout): string =>
    sessionLayoutKey(key, sessionId, preset)
  const readCollapsed = (preset: WorkspaceLayout): boolean =>
    readStoredBool(panelKey(STORAGE_PANEL_COLLAPSED, preset), preset === 'review')
  const [panelCollapsed, setPanelCollapsed] = useState(() => readCollapsed(layout))
  const [backgroundTasksOpen, setBackgroundTasksOpen] = useState(() => readStoredBool(sessionLayoutKey(STORAGE_BACKGROUND_TASKS_OPEN, sessionId), false))
  const [activeBackgroundTaskCount, setActiveBackgroundTaskCount] = useState(0)
  const [scheduledTasksOpen, setScheduledTasksOpen] = useState(() => readStoredBool(sessionLayoutKey(STORAGE_SCHEDULED_TASKS_OPEN, sessionId), false))
  const [githubRepositoriesOpen, setGithubRepositoriesOpen] = useState(() => readStoredBool(sessionLayoutKey(STORAGE_GITHUB_REPOSITORIES_OPEN, sessionId), false))
  const readPanelTab = (preset: WorkspaceLayout): PanelTab => {
    const fallback = preset === 'split' ? 'control' : 'terminal'
    try {
      const stored = window.localStorage.getItem(panelKey(STORAGE_PANEL_TAB, preset))
      // An added terminal outlives a session switch but not a restart; checked once the list loads.
      return stored === 'control' || stored === 'terminal' || stored === 'toolbox' || (stored === 'background' && backgroundTasksOpen)
        || (stored === 'scheduled' && scheduledTasksOpen)
        || (stored === 'github' && githubRepositoriesOpen) || stored?.startsWith('extra:') ? stored as PanelTab : fallback
    } catch { return fallback }
  }
  const [panelTab, setPanelTab] = useState<PanelTab>(() => readPanelTab(layout))
  const [extraTerminals, setExtraTerminals] = useState<ExtraTerminal[] | null>(null)
  const [creatingExtra, setCreatingExtra] = useState(false)
  const [extraError, setExtraError] = useState('')
  const [mountedTerminals, setMountedTerminals] = useState<MountedTerminalsState>({ terminals: [], multiTerminal: false })
  const [activeAiTerminalId, setActiveAiTerminalId] = useState<string>(PRIMARY_TERMINAL_ID)
  const [mountWeb2termOpen, setMountWeb2termOpen] = useState(false)
  const [mountWeb2termAuth, setMountWeb2termAuth] = useState<BackendAuthState | null>(null)
  const [mountWeb2termAuthError, setMountWeb2termAuthError] = useState('')
  const [sshDialogMode, setSshDialogMode] = useState<'replace' | 'mount'>('replace')
  const docked = layout !== 'split'
  const dual = layout === 'dual'
  const [dockHeight, setDockHeight] = useState(() => readStoredNumber(panelKey('layout.height', layout), 0))
  const [reviewWidth, setReviewWidth] = useState(() => readStoredNumber(sessionLayoutKey('layout.reviewChatWidth', sessionId), 0))
  const [pairWidth, setPairWidth] = useState(() => readStoredNumber(sessionLayoutKey('layout.pairWidth', sessionId), 50))
  const pairing = dual && (panelTab === 'terminal' || panelTab.startsWith('extra:'))
  const paired = pairing ? extraTerminals?.find(item => panelTab === `extra:${item.id}`) ?? extraTerminals?.[0] : undefined
  const terminalVisible = (panelTab === 'terminal' || pairing) && !panelCollapsed
  const panelLabel = docked ? '工具面板' : '右侧栏'
  // App stays mounted across presets. Keep existing tab and collapse preferences for each one.
  const [panelLayout, setPanelLayout] = useState(layout)
  if (panelLayout !== layout) {
    setPanelLayout(layout)
    setPanelTab(readPanelTab(layout))
    setPanelCollapsed(readCollapsed(layout))
    setDockHeight(readStoredNumber(panelKey('layout.height', layout), 0))
  }
  const [panelAddMenuOpen, setPanelAddMenuOpen] = useState(false)
  const [panelTabListOpen, setPanelTabListOpen] = useState(false)
  const [questionChat, setQuestionChat] = useState<QuestionChatState | null>(null)
  const [questionChatOpen, setQuestionChatOpen] = useState(false)
  const [questionChatCreating, setQuestionChatCreating] = useState(false)
  const [questionChatCreateError, setQuestionChatCreateError] = useState('')
  const questionChatKnownId = useRef('')
  const questionChatDismissedId = useRef('')
  const questionChatRequest = useRef(0)
  const questionChatCreatingRef = useRef(false)

  useEffect(() => {
    let alive = true
    let revision = 0
    const request = ++questionChatRequest.current
    questionChatKnownId.current = ''
    questionChatDismissedId.current = ''
    questionChatCreatingRef.current = false
    setQuestionChat(null)
    setQuestionChatOpen(false)
    setQuestionChatCreating(false)
    setQuestionChatCreateError('')
    setPanelTab(current => current === 'question' ? 'control' : current)
    const accept = (state: QuestionChatState | null, openNewChat = false): void => {
      if (!alive || !supportsSelectionQuestion(platformId) || (state && state.platformId !== platformId)) return
      if (state && state.id === questionChatDismissedId.current) return
      setQuestionChat(state)
      if (!state) {
        if (questionChatKnownId.current && !questionChatCreatingRef.current) {
          setQuestionChatOpen(false)
          setPanelTab(current => current === 'question' ? 'control' : current)
        }
        questionChatKnownId.current = ''
        return
      }
      setQuestionChatCreateError('')
      if (state.id === questionChatKnownId.current) return
      questionChatKnownId.current = state.id
      // New chats open their tab; restored snapshots do not steal the active tab.
      if (!openNewChat) return
      setQuestionChatOpen(true)
      setPanelTab('question')
      setPanelCollapsed(false)
    }
    const unsubscribe = window.api.onQuestionChatState((state, ownerId) => {
      if (ownerId !== sessionId || (state && state.platformId !== platformId)) return
      revision++
      accept(state, true)
    })
    void window.api.getQuestionChatState(sessionId).then(state => {
      if (revision === 0 && questionChatRequest.current === request) accept(state)
    }).catch(() => {})
    return () => { alive = false; questionChatRequest.current += 1; unsubscribe() }
  }, [sessionId, platformId])
  const [switchingPlatform, setSwitchingPlatform] = useState(false)
  useEffect(() => {
    setChatView(readChatView(sessionId, platformId, settings?.defaultChatView ?? DEFAULT_CHAT_VIEW))
  }, [sessionId, platformId, settings?.defaultChatView])
  // Keep the opened instruction stable while the runner moves on to another command.
  const [commandPreview, setCommandPreview] = useState<{ command: string; description: string; language: CommandLanguage } | null>(null)
  const commandPreviewOpen = commandPreview !== null
  const [questionDrafts, setQuestionDrafts] = useState<string[]>([])
  const [questionChoices, setQuestionChoices] = useState<number[]>([])
  const [questionPage, setQuestionPage] = useState(0)
  const [questionError, setQuestionError] = useState('')
  const [answeringQuestion, setAnsweringQuestion] = useState(false)
  const [cancelingQuestion, setCancelingQuestion] = useState(false)
  const [questionMinimized, setQuestionMinimized] = useState(false)
  /** Non-null while the working directory is being edited inline. */
  const [cwdDraft, setCwdDraft] = useState<string | null>(null)
  const [ssh, setSsh] = useState<SshState | null>(null)
  const [remoteRipgrep, setRemoteRipgrep] = useState<RemoteRipgrepState | null>(null)
  const [remoteRipgrepDeferred, setRemoteRipgrepDeferred] = useState<string | null>(null)
  const [sshHosts, setSshHosts] = useState<SshHost[]>([])
  /** Notes for the current machine and working directory. */
  const [notes, setNotes] = useState<TerminalNotes | null>(null)
  const [notesDraft, setNotesDraft] = useState('')
  const activeDraft = notes ? noteDrafts.get(terminalNotesOwnerKey(notes)) : undefined
  const [notesSaving, setNotesSaving] = useState(false)
  useUpdateDraft(notesSaving || (!!notes && notesDraft !== notes.text) || questionDrafts.some(Boolean))
  const [notesRetrying, setNotesRetrying] = useState<string | null>(null)
  const [notesError, setNotesError] = useState('')
  const [notesNotice, setNotesNotice] = useState('')
  const [notesImport, setNotesImport] = useState<{ expectedText: string; from: AccountTerminalNoteImport } | null>(null)
  const notesAccountTrigger = useRef<HTMLButtonElement>(null)
  const [notesAccountDialog, setNotesAccountDialog] = useState<{
    mode: 'upload' | 'import' | 'refresh'; source: TerminalNotes; draft: string
  } | null>(null)
  const tools = useToolWindows()
  const toolWindowOpen = tools.windows.some((item) => item.sessionId === sessionId && !item.minimized)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [toolsSkill, setToolsSkill] = useState<FocusToolSkill | null>(null)
  const skillSettingsTriggerRef = useRef<HTMLButtonElement>(null)
  const toolsTriggerRef = useRef<HTMLButtonElement>(null)
  const [promptView, setPromptView] = useState<'base' | null>(null)
  const promptOpen = promptView !== null
  const promptTitle = '系统提示词'
  const promptSource = interceptor?.basePrompt?.trim() ?? ''
  const promptEmptyText = interceptor === null
    ? '正在加载提示词…'
    : '（暂无提示词内容）'
  const [promptSearchOpen, setPromptSearchOpen] = useState(false)
  const [promptSearch, setPromptSearch] = useState('')
  const [promptCopied, setPromptCopied] = useState(false)
  const [sshDialogOpen, setSshDialogOpen] = useState(initialSshDialogOpen)
  const [sshAdvancedOpen, setSshAdvancedOpen] = useState(true)
  /** The quick host list, shown inside the terminal pane. */
  const [sshBusy, setSshBusy] = useState(false)
  const [terminalActionError, setTerminalActionError] = useState('')
  const [sshUploading, setSshUploading] = useState(false)
  const [sshFilesOpen, setSshFilesOpen] = useState(false)
  const [monitorHostId, setMonitorHostId] = useState<string | null>(null)
  const [sshTextEditor, setSshTextEditor] = useState<SshTextFileTarget | null>(null)
  const [pdfPreview, setPdfPreview] = useState<PdfPreviewTarget | null>(null)
  const [imagePreview, setImagePreview] = useState<{ source: string; name: string } | null>(null)
  const openImagePreview = useCallback((source: string, name: string): void => setImagePreview({ source, name }), [])
  const sshFilesModalRef = useRef<HTMLDivElement>(null)
  const sshFilesCloseButtonRef = useRef<HTMLButtonElement>(null)
  const sshHostIdRef = useRef('')
  sshHostIdRef.current = ssh?.hostId ?? ''
  const [sshFileData, setSshFileData] = useState<FilemanagerEntity[]>([])
  const [sshCurrentFiles, setSshCurrentFiles] = useState<SshFileEntry[]>([])
  const [sshFilesLoading, setSshFilesLoading] = useState(false)
  const [sshDirectoryLoading, setSshDirectoryLoading] = useState(false)
  const [sshFilesError, setSshFilesError] = useState('')
  const sshFilemanagerApiRef = useRef<FilemanagerApi | null>(null)
  const [sshCwdEditing, setSshCwdEditing] = useState(false)
  const [sshFilePath, setSshFilePath] = useState('/')
  const [sshFilePathDraft, setSshFilePathDraft] = useState<string | null>(null)
  const sshFileBreadcrumbs = useMemo(() => sshDirectoryBreadcrumbs(sshFilePath), [sshFilePath])
  const [sshFilesLocation, setSshFilesLocation] = useState({ hostId: '', path: '/' })
  const sshCwd = sshWorkingDirectory(ssh)
  const sshFilesStartPath = sshFilesLocation.hostId === ssh?.hostId
    ? sshFilesLocation.path
    : (sshCwd || '/').replace(/\/+$/, '') || '/'
  const sshFilePanels = useMemo(() => [{ path: sshFilesStartPath }, { path: sshFilesStartPath }], [sshFilesStartPath])
  const [sshFileSearch, setSshFileSearch] = useState('')
  const [sshFileMode, setSshFileMode] = useState<'table' | 'cards' | 'panels'>('table')
  const sshFileModeRef = useRef(sshFileMode)
  sshFileModeRef.current = sshFileMode
  const [sshDraft, setSshDraft] = useState<SshHostDraft>({
    id: null,
    name: '',
    host: '',
    port: 22,
    username: 'root',
    password: '',
    proxy: ''
  })
  const sshPasswordHostId = sshHosts.find((host) => host.id === sshDraft.id && host.hasPassword)?.id ?? null
  /** While an SSH transcript is on screen it replaces the local terminal. */
  const sshActive = ssh !== null && ssh.attached
  const monitorOpen = sshActive && monitorHostId === ssh.hostId
  useEffect(() => {
    if (!monitorOpen) setMonitorHostId(null)
  }, [monitorOpen])
  const web2termActive = sessionKind === 'web2term' || terminal?.transport?.kind === 'web2term'
  const terminalTargetReady = ssh !== null || web2termActive
  const remoteTerminal = sshActive || web2termActive
  const execution = executionStatus(terminal, ssh, web2termActive, automation, interceptor)
  const extraBlocked = !web2termActive && (!ssh || (ssh.attached && (!ssh.hostId || ssh.status !== 'connected')))
    ? !ssh ? '正在读取执行目标' : 'SSH 未连接，请先连接或退出 SSH' : ''
  const commandHistoryTarget = sshActive
    ? `ssh:${ssh.hostId || ssh.target}`
    : web2termActive ? `web2term:${terminal?.transport?.deviceId ?? ''}` : 'local'
  const commandHistory = useMemo(() => terminalCommandHistory(sessionId, commandHistoryTarget), [sessionId, commandHistoryTarget])
  const commandHistoryLines = sshActive ? ssh.lines : terminal?.lines
  const posixTerminal = remoteTerminal || terminal?.shellKind === 'posix'
  /**
   * True while a host is actually in charge — as opposed to the pane merely still
   * showing a transcript after a disconnect or a failure. Deciding this in one
   * place keeps the switcher's "you are here" mark honest.
   */
  const sshLive = sshActive && (ssh?.status === 'connected' || ssh?.status === 'connecting')
  const slotRef = useRef<HTMLDivElement>(null)
  const [appContainer, setAppContainer] = useState<HTMLDivElement | null>(null)
  const [modelHost, setModelHost] = useState<HTMLDivElement | null>(null)
  /** Keep terminal popovers inside the sidebar, away from the native chat view. */
  const toolboxPaneRef = useRef<HTMLElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const terminalSwitchRef = useRef<HTMLButtonElement>(null)
  const promptBodyRef = useRef<HTMLDivElement>(null)
  const promptTriggerRef = useRef<HTMLButtonElement | null>(null)
  const promptCloseButtonRef = useRef<HTMLButtonElement>(null)
  const promptMatchIndexRef = useRef(-1)
  const promptCopyTimerRef = useRef<number | null>(null)
  const promptCopyGenerationRef = useRef(0)
  const notesSnapshotRef = useRef<TerminalNotes | null>(null)

  // Persist the layout per session: switching sessions remounts App (WorkspaceApp keys it
  // by session id), so without this the sidebar would snap back to default, and
  // with a shared key one session's collapse or resize would leak into every other one.
  useEffect(() => {
    try {
      window.localStorage.setItem(sessionLayoutKey(STORAGE_PANEL_WIDTH, sessionId), String(panelWidth))
      window.localStorage.setItem(panelKey(STORAGE_PANEL_COLLAPSED, layout), panelCollapsed ? '1' : '0')
      window.localStorage.setItem(panelKey(STORAGE_PANEL_TAB, layout), panelTab === 'monitor' || panelTab === 'question' ? 'terminal' : panelTab)
      if (dockHeight) window.localStorage.setItem(panelKey('layout.height', layout), String(dockHeight))
      if (reviewWidth) window.localStorage.setItem(sessionLayoutKey('layout.reviewChatWidth', sessionId), String(reviewWidth))
      window.localStorage.setItem(sessionLayoutKey('layout.pairWidth', sessionId), String(pairWidth))
      window.localStorage.setItem(sessionLayoutKey(STORAGE_BACKGROUND_TASKS_OPEN, sessionId), backgroundTasksOpen ? '1' : '0')
      window.localStorage.setItem(sessionLayoutKey(STORAGE_SCHEDULED_TASKS_OPEN, sessionId), scheduledTasksOpen ? '1' : '0')
      window.localStorage.setItem(sessionLayoutKey(STORAGE_GITHUB_REPOSITORIES_OPEN, sessionId), githubRepositoriesOpen ? '1' : '0')
    } catch {
      /* storage unavailable; the sizes just will not persist */
    }
  }, [sessionId, layout, panelWidth, dockHeight, reviewWidth, pairWidth, panelCollapsed, panelTab, backgroundTasksOpen, scheduledTasksOpen, githubRepositoriesOpen])

  const conversationId = embed.conversationId
  const localOnlyConversationId = embed.localOnlyConversationId
  useEffect(() => {
    if (localOnlyConversationId) setChatView('local')
  }, [localOnlyConversationId, sessionId])
  const [autonomousTaskState, setAutonomousTaskState] = useState<AutonomousTaskState | null>(null)
  const visibleAutonomousTask = autonomousTaskState?.sessionId === sessionId && autonomousTaskState.platformId === platformId &&
    autonomousTaskState.conversationId === conversationId ? autonomousTaskState : null
  useEffect(() => {
    let cancelled = false
    let pushed = false
    const matches = (state: AutonomousTaskState | null): state is AutonomousTaskState => !!state &&
      state.sessionId === sessionId && state.platformId === platformId && state.conversationId === conversationId
    const off = window.api.onAutonomousTaskChanged(state => {
      if (!cancelled && matches(state)) { pushed = true; setAutonomousTaskState(state) }
    })
    void window.api.getAutonomousTask().then(state => {
      if (!cancelled && !pushed) setAutonomousTaskState(matches(state) ? state : null)
    }).catch(() => {
      if (!cancelled && !pushed) setAutonomousTaskState({ sessionId, platformId, conversationId, task: null, error: '读取自主任务失败，请重新打开当前会话。' })
    })
    return () => { cancelled = true; off() }
  }, [sessionId, platformId, conversationId])
  const transcriptConversationId = (showLocalView ? localOnlyConversationId : undefined) ?? conversationId
  const transcriptScrollKey = conversationScrollKey(sessionId, platformId, transcriptConversationId)
  const accountIds = useMemo<Record<AccountPlatformId, string>>(() => ({
    claude: embed.accountIds?.claude ?? embed.claudeAccountId ?? DEFAULT_PLATFORM_ACCOUNT_ID,
    gemini: embed.accountIds?.gemini ?? DEFAULT_PLATFORM_ACCOUNT_ID,
    deepseek: embed.accountIds?.deepseek ?? DEFAULT_PLATFORM_ACCOUNT_ID,
    chatgpt: embed.accountIds?.chatgpt ?? DEFAULT_PLATFORM_ACCOUNT_ID,
    aistudio: embed.accountIds?.aistudio ?? DEFAULT_PLATFORM_ACCOUNT_ID
  }), [embed.accountIds, embed.claudeAccountId])
  const accountId = supportsPlatformAccounts(platformId) ? accountIds[platformId] : DEFAULT_PLATFORM_ACCOUNT_ID
  const accountScope = supportsPlatformAccounts(platformId) && accountId !== DEFAULT_PLATFORM_ACCOUNT_ID ? accountId : undefined
  const currentPlatformAccount = supportsPlatformAccounts(platformId)
    ? platformAccounts[platformId]?.find(account => account.id === accountId)
    : undefined
  const usageLimit = embed.usageLimit ?? null
  const usageLimitKey = usageLimit ? `${platformId}:${accountId}:${usageLimit.path}:${usageLimit.message}:${usageLimit.resetLabel ?? ''}` : ''
  const [dismissedUsageLimitKey, setDismissedUsageLimitKey] = useState('')
  useEffect(() => {
    if (!usageLimitKey && dismissedUsageLimitKey) setDismissedUsageLimitKey('')
  }, [usageLimitKey, dismissedUsageLimitKey])
  const humanVerification = embed.humanVerification ?? null
  const humanVerificationKey = humanVerification ? `${platformId}:${accountId}:${humanVerification.path}:${humanVerification.message}` : ''
  const [dismissedHumanVerificationKey, setDismissedHumanVerificationKey] = useState('')
  useEffect(() => {
    if (!humanVerificationKey && dismissedHumanVerificationKey) setDismissedHumanVerificationKey('')
  }, [humanVerificationKey, dismissedHumanVerificationKey])
  const conversationMessagesReady = conversationTranscript.ownerKey === transcriptScrollKey
  const conversationMessages = conversationMessagesReady ? conversationTranscript.messages : EMPTY_MESSAGES
  const isAuto = automation?.mode === 'auto'
  const taskRunning = interceptor?.taskStartedAt != null && interceptor.taskFinishedAt == null
  const pendingQuestion = interceptor?.pendingQuestion ?? null
  const runtimeBlocks = useMemo(() => ({
    question: taskRunning && !!pendingQuestion,
    paused: taskRunning && automation?.paused === true,
    task: taskRunning
  }), [taskRunning, pendingQuestion, automation?.paused])
  const canSwitchDuringTask = visibleAutonomousTask?.task?.status === 'recorded'
  const operationScope = useMemo(() => ({}), [sessionId, platformId, accountId, conversationId])
  const operationContext = useRef({ scope: operationScope, runtimeBlocks, canSwitchDuringTask })
  operationContext.current = { scope: operationScope, runtimeBlocks, canSwitchDuringTask }
  const [stageOperationNotice, setStageOperationNotice] = useState<ScopedOperationNotice | null>(null)
  const [controlOperationNotice, setControlOperationNotice] = useState<ScopedOperationNotice | null>(null)
  const showOperationBlock = useCallback((content: OperationNoticeContent, runtimeReason?: OperationBlockReason, navigation?: ScopedOperationNotice['navigation']) => {
    setStageOperationNotice({ content, scope: operationContext.current.scope, runtimeReason, navigation })
  }, [])
  const dismissStageOperation = useCallback((notice: OperationNotice) => {
    setStageOperationNotice(current => current === notice ? null : current)
  }, [])
  const clearFocusOperationBlock = useCallback((content: OperationBlock) => {
    setStageOperationNotice(current => current?.content === content ? null : current)
  }, [])
  const showControlOperation = useCallback((block: OperationBlock) => {
    setControlOperationNotice({ content: block, scope: operationContext.current.scope, runtimeReason: block.reason })
  }, [])
  const dismissControlOperation = useCallback((notice: OperationNotice) => {
    setControlOperationNotice(current => current === notice ? null : current)
  }, [])
  const runtimeReason = operationBlock(runtimeBlocks, '')?.reason
  const scopedNotice = useCallback((notice: ScopedOperationNotice | null): ScopedOperationNotice | null => {
    if (notice?.scope !== operationScope || (notice.runtimeReason && notice.runtimeReason !== runtimeReason)) return null
    if (notice.navigation === 'switch-platform' && canSwitchDuringTask ||
      notice.navigation === 'reload' && embed.isLoading ||
      notice.navigation === 'back' && !embed.canGoBack ||
      notice.navigation === 'forward' && !embed.canGoForward) return null
    return notice
  }, [operationScope, runtimeReason, canSwitchDuringTask, embed.isLoading, embed.canGoBack, embed.canGoForward])
  useEffect(() => {
    setStageOperationNotice(current => scopedNotice(current))
    setControlOperationNotice(current => scopedNotice(current))
  }, [scopedNotice])

  const pageAction = useCallback(async (operation: string, run: () => Promise<EmbedActionResult>, command?: EmbedCommand) => {
    const context = operationContext.current
    const block = command === 'stop' ? null : operationBlock(context.runtimeBlocks, operation)
    if (block) {
      showOperationBlock(block, block.reason, command)
      return
    }
    let result: EmbedActionResult
    try {
      result = await run()
    } catch {
      result = 'unavailable'
    }
    const latest = operationContext.current
    if (latest.scope !== context.scope || result === 'ok') return
    if (result === 'busy') {
      const currentBlock = operationBlock(latest.runtimeBlocks, operation)
      if (currentBlock) showOperationBlock(currentBlock, currentBlock.reason, command)
      else showOperationBlock({ message: '当前有操作正在进行，请稍后再试。', action: null })
    } else {
      showOperationBlock({ message: '当前网页暂不可用，请稍后再试。', action: null })
    }
  }, [showOperationBlock])
  const runEmbedCommand = useCallback((command: EmbedCommand, operation = embedOperations[command]) =>
    pageAction(operation, () => window.api.sendEmbedCommand(command), command), [pageAction])
  const openPlatformHome = useCallback((operation = '回到首页') => runEmbedCommand('home', operation), [runEmbedCommand])
  const startFocusConversation = useCallback(() => {
    void pageAction('新建对话', () => window.api.startFocusNewChat(), 'home')
  }, [pageAction])
  const backBlock = embed.canGoBack ? operationBlock(runtimeBlocks, '后退') : null
  const forwardBlock = embed.canGoForward ? operationBlock(runtimeBlocks, '前进') : null
  const reloadBlock = embed.isLoading ? null : operationBlock(runtimeBlocks, '刷新页面')
  const homeBlock = operationBlock(runtimeBlocks, '回到首页')
  const retryLoginBlock = operationBlock(runtimeBlocks, '重新登录')
  const platformBlock = switchingPlatform || !platformId || canSwitchDuringTask ? null : operationBlock(runtimeBlocks, '切换模型平台')
  const dotSwitchLabel = onDot ? '切换到 ChatGPT' : '切换到 Dot'
  const dotSwitchBlock = platformId === 'chatgpt' ? operationBlock(runtimeBlocks, dotSwitchLabel) : null
  const recentCommandBlock = !conversationId || recentCommandRunning !== null ? null : operationBlock(runtimeBlocks, '重新执行指令')
  const canEndTask = taskRunning || canSwitchDuringTask
  const questionBusy = answeringQuestion || cancelingQuestion
  const questionCount = pendingQuestion?.questions.length ?? 0
  const currentQuestion = pendingQuestion?.questions[questionPage] ?? null
  const currentQuestionAnswered = resolveQuestionAnswer(pendingQuestion, questionDrafts, questionChoices, questionPage) !== ''
  // Always render the pending-question dialog centered over the workspace without opening the side panel.
  // While open, it hides the native chat view (see chatSurfaceVisible) so it can sit above the page.
  const questionModalVisible = Boolean(pendingQuestion && currentQuestion && !questionMinimized)
  const showQuestionShortcut = Boolean(pendingQuestion && currentQuestion && questionMinimized)
  const focusQuestion = useCallback(() => {
    setQuestionMinimized(false)
  }, [])
  const operationNoticeAction = useCallback((action: NonNullable<OperationBlock['action']>) => {
    if (action === 'question') focusQuestion()
    else {
      setPanelTab('control')
      setPanelCollapsed(false)
    }
  }, [focusQuestion])

  const waiting = useMemo(
    () => executions.filter((record) => RUNNABLE.has(record.status) || canRetryFiles(record)),
    [executions]
  )

  /**
   * The step the loop is on, for the call-out above the output.
   *
   * Running wins, because that is literally "the currently executing command".
   * Otherwise it is the newest command still waiting — that is the one the next
   * 运行 click would start — and only when there is nothing outstanding does it
   * fall back to the last completed one, so the block does not go blank the moment
   * a command finishes.
   */
  const currentExecution = useMemo(() => {
    const running = executions.find((record) => record.status === 'running')
    if (running) return running
    if (waiting.length > 0) return waiting[waiting.length - 1]
    return executions.length > 0 ? executions[executions.length - 1] : null
  }, [executions, waiting])

  /**
   * What the USER asked for in this conversation.
   *
   * Not `currentExecution.description`: that is the model's one-liner about a single
   * command, which is a different thing and reads as a non-sequitur under a label that
   * says "goal". The goal is captured on send and stored on the conversation itself, so
   * it also survives a reload — where `description` is only as good as the last command
   * that happened to run.
   */
  const currentGoal = useMemo(() => {
    if (!conversationId) return ''
    return conversations.find((conversation) => conversation.id === conversationId)?.goal?.trim() ?? ''
  }, [conversations, conversationId])

  useEffect(() => {
    if (interceptor?.taskStartedAt == null || interceptor.taskFinishedAt != null) return
    setDurationNow(Date.now())
    const timer = window.setInterval(() => setDurationNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [interceptor?.taskStartedAt, interceptor?.taskFinishedAt])

  /*
   * Its own ticker, not the task one above: a bot check happens before any task exists, on a
   * page that has not sent anything yet. Reusing that timer would leave the elapsed counter
   * frozen at 0 for exactly the case it is there to explain.
   */
  const botCheckElapsed =
    embed.botCheckSince === null ? 0 : Math.max(0, Math.round((durationNow - embed.botCheckSince) / 1000))

  useEffect(() => {
    if (embed.botCheckSince === null) return
    setDurationNow(Date.now())
    const timer = window.setInterval(() => setDurationNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [embed.botCheckSince])

  useEffect(() => subscribeWithSnapshot(window.api.getEmbedState, window.api.onEmbedState, setEmbed), [])
  useEffect(() => subscribeWithSnapshot(window.api.listConversations, window.api.onConversationsChanged, setConversations), [])
  useEffect(() => subscribeWithSnapshot(window.api.getInterceptorStatus, window.api.onInterceptorEvent, setInterceptor), [])
  useEffect(() => subscribeWithSnapshot(window.api.getAutomationState, window.api.onAutomationChanged, setAutomation), [])
  useEffect(() => subscribeWithSnapshot(window.api.getTerminalState, window.api.onTerminalChanged, setTerminal), [])
  useEffect(() => subscribeWithSnapshot(window.api.getExtraTerminals, window.api.onExtraTerminalsChanged, state => {
    setExtraTerminals(state.terminals)
    setExtraError('')
  }, error => setExtraError(error instanceof Error ? error.message : '读取附加终端失败。')), [])
  useEffect(() => subscribeWithSnapshot(window.api.getMountedTerminals, window.api.onMountedTerminalsChanged, state => {
    setMountedTerminals(state)
  }, error => setTerminalActionError(error instanceof Error ? error.message : '读取挂载终端失败。')), [])
  const mountedExtras = useMemo(() => mountedTerminals.terminals.filter(item => !item.isPrimary), [mountedTerminals.terminals])
  const primaryMounted = useMemo(() => mountedTerminals.terminals.find(item => item.isPrimary) ?? null, [mountedTerminals.terminals])
  const mountedMulti = mountedTerminals.multiTerminal
  const effectiveAiTerminalId = useMemo(() => {
    if (!mountedMulti || activeAiTerminalId === PRIMARY_TERMINAL_ID) return PRIMARY_TERMINAL_ID
    return mountedExtras.some(item => item.id === activeAiTerminalId) ? activeAiTerminalId : PRIMARY_TERMINAL_ID
  }, [mountedMulti, activeAiTerminalId, mountedExtras])
  useEffect(() => {
    if (activeAiTerminalId === PRIMARY_TERMINAL_ID) return
    if (!mountedExtras.some(item => item.id === activeAiTerminalId)) {
      setActiveAiTerminalId(PRIMARY_TERMINAL_ID)
    }
  }, [activeAiTerminalId, mountedExtras])
  const waitingCountByTerminal = useMemo(() => {
    const counts = new Map<string, number>()
    for (const record of waiting) {
      const key = record.terminalId || PRIMARY_TERMINAL_ID
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }, [waiting])
  const primaryExecutions = useMemo(
    () => (mountedMulti ? executions.filter(record => !record.terminalId || record.terminalId === PRIMARY_TERMINAL_ID) : executions),
    [executions, mountedMulti]
  )
  const waitingForPrimary = useMemo(
    () => (mountedMulti ? primaryExecutions.filter(record => RUNNABLE.has(record.status) || canRetryFiles(record)) : waiting),
    [mountedMulti, primaryExecutions, waiting]
  )
  const primaryCurrentExecution = useMemo(() => {
    if (!mountedMulti) return currentExecution
    const running = primaryExecutions.find(record => record.status === 'running')
    if (running) return running
    if (waitingForPrimary.length > 0) return waitingForPrimary[waitingForPrimary.length - 1]
    return primaryExecutions.length > 0 ? primaryExecutions[primaryExecutions.length - 1] : null
  }, [mountedMulti, currentExecution, primaryExecutions, waitingForPrimary])

  // Observe registrations even while the background pane is closed. Open the tab
  // without expanding or switching to it, and remember the latest task so log/status
  // pushes and session remounts do not reopen a tab the user closed.
  useEffect(() => {
    let cancelled = false
    let receivedPush = false
    setActiveBackgroundTaskCount(0)
    const key = sessionLayoutKey(STORAGE_BACKGROUND_TASK_LATEST, sessionId)
    let latestSeen = ''
    try { latestSeen = window.localStorage.getItem(key) ?? '' } catch { /* Optional layout storage. */ }
    const apply = (state: BackgroundTasksState): void => {
      if (cancelled) return
      setActiveBackgroundTaskCount(countActiveBackgroundTasks(state.tasks))
      const latest = state.tasks.at(-1)?.id
      if (!latest || latest === latestSeen) return
      latestSeen = latest
      try { window.localStorage.setItem(key, latest) } catch { /* Keep the in-memory guard. */ }
      setBackgroundTasksOpen(true)
    }
    const off = window.api.onBackgroundTasksChanged((state, ownerId) => {
      if (ownerId !== sessionId || cancelled) return
      receivedPush = true
      apply(state)
    })
    void window.api.getBackgroundTasks(sessionId).then(state => {
      if (!receivedPush) apply(state)
    }).catch(() => { /* The task pane provides its own read-error state. */ })
    return () => { cancelled = true; off() }
  }, [sessionId])

  useEffect(() => {
    if (!backgroundTasksFocusNonce) return
    if (shouldHandleBackgroundTasksFocus && !shouldHandleBackgroundTasksFocus(backgroundTasksFocusNonce)) return
    onBackgroundTasksFocusHandled?.(backgroundTasksFocusNonce)
    setBackgroundTasksOpen(true)
    setPanelCollapsed(false)
    setPanelTab('background')
  }, [sessionId, backgroundTasksFocusNonce, shouldHandleBackgroundTasksFocus, onBackgroundTasksFocusHandled])

  useEffect(() => {
    let cancelled = false
    let known: Set<string> | null = null
    let pushed = false
    const mountedAt = Date.now()
    const apply = (state: ScheduledTasksState): void => {
      if (cancelled) return
      const added = state.tasks.some(task => known ? !known.has(task.id) : task.createdAt >= mountedAt)
      known = new Set(state.tasks.map(task => task.id))
      if (added) { setScheduledTasksOpen(true); setPanelCollapsed(false); setPanelTab('scheduled') }
    }
    const off = window.api.onScheduledTasksChanged((state, ownerId) => {
      if (ownerId === sessionId) { pushed = true; apply(state) }
    })
    void window.api.getScheduledTasks(sessionId).then(state => { if (!pushed) apply(state) }).catch(() => {})
    return () => { cancelled = true; off() }
  }, [sessionId])

  const panelTabs = useMemo<PanelTabItem<PanelTab>[]>(() => {
    const items: PanelTabItem<PanelTab>[] = [
      { id: 'control', title: '执行控制' },
      { id: 'terminal', title: 'AI终端' },
      { id: 'toolbox', title: '工具箱' }
    ]
    if (questionChatOpen) items.push({ id: 'question', title: '侧边聊天', closable: true, closeDisabled: questionChatCreating })
    if (monitorOpen) items.push({ id: 'monitor', title: '任务管理器', closable: true })
    if (backgroundTasksOpen) items.push({
      id: 'background',
      title: '后台任务',
      closable: true,
      closeTitle: '关闭后台任务页签（任务继续运行）',
      badgeCount: activeBackgroundTaskCount,
      badgeLabel: `${activeBackgroundTaskCount} 个后台任务运行中`
    })
    if (scheduledTasksOpen) items.push({ id: 'scheduled', title: '定时任务', closable: true, closeTitle: '关闭定时任务页签（计划继续运行）' })
    if (githubRepositoriesOpen) items.push({ id: 'github', title: 'GitHub 仓库管理', closable: true })
    for (const item of extraTerminals ?? []) items.push({ id: `extra:${item.id}`, title: item.title, closable: true })
    return items
  }, [questionChatOpen, questionChatCreating, monitorOpen, backgroundTasksOpen, activeBackgroundTaskCount, scheduledTasksOpen, githubRepositoriesOpen, extraTerminals])
  const panelTabIds = useMemo(() => panelTabs.map(item => item.id), [panelTabs])
  const panelTabIdsRef = useRef(panelTabIds)
  panelTabIdsRef.current = panelTabIds
  const previousPanelTabIdsRef = useRef(panelTabIds)

  // Also handle terminals closed elsewhere, keeping the closest remaining view selected.
  useEffect(() => {
    const previous = previousPanelTabIdsRef.current
    previousPanelTabIdsRef.current = panelTabIds
    if (panelTabIds.includes(panelTab) || (extraTerminals === null && panelTab.startsWith('extra:'))) return
    const next = panelTab.startsWith('extra:') && dual ? 'terminal' : adjacentPanelTab(previous, panelTab, panelTabIds)
    setPanelTab(current => current === panelTab ? next : current)
  }, [extraTerminals, panelTab, panelTabIds, dual])

  const addExtraTerminal = useCallback(async (): Promise<void> => {
    if (creatingExtra || extraBlocked) return
    setCreatingExtra(true)
    setExtraError('')
    try {
      const created = await window.api.createExtraTerminal(sessionId, sshActive ? ssh.hostId : null)
      if (!created) {
        setExtraError('会话或执行目标已变化，请确认后重新创建附加终端。')
        return
      }
      setExtraTerminals(created.state.terminals)
      setPanelTab(`extra:${created.id}`)
    } catch (error) {
      setExtraError(error instanceof Error ? error.message : '创建附加终端失败。')
    } finally {
      setCreatingExtra(false)
    }
  }, [creatingExtra, extraBlocked, sessionId, sshActive, ssh?.hostId])

  const createSideChat = useCallback(async (): Promise<void> => {
    if (questionChatCreatingRef.current || !supportsSelectionQuestion(platformId)) return
    questionChatCreatingRef.current = true
    const request = ++questionChatRequest.current
    questionChatDismissedId.current = questionChatKnownId.current
    questionChatKnownId.current = ''
    setQuestionChat(null)
    setQuestionChatCreating(true)
    setQuestionChatCreateError('')
    setQuestionChatOpen(true)
    setPanelTab('question')
    try {
      const state = await window.api.createQuestionChat(sessionId, platformId)
      if (request !== questionChatRequest.current) return
      if (!state || state.platformId !== platformId) throw new Error('当前平台页面尚未就绪，请稍后重试。')
      // A newer selection request may have already replaced this blank chat.
      if (questionChatKnownId.current && questionChatKnownId.current !== state.id) return
      questionChatKnownId.current = state.id
      setQuestionChat(previous => previous?.id === state.id ? previous : state)
    } catch (error) {
      if (request === questionChatRequest.current) setQuestionChatCreateError(error instanceof Error ? error.message : '侧边聊天新建失败，请重试。')
    } finally {
      if (request === questionChatRequest.current) {
        questionChatCreatingRef.current = false
        setQuestionChatCreating(false)
      }
    }
  }, [sessionId, platformId])

  const closeExtraTerminal = useCallback(async (id: string): Promise<void> => {
    const tabId: PanelTab = `extra:${id}`
    const ids = panelTabIdsRef.current
    const state = await window.api.closeExtraTerminal(id)
    const remaining = panelTabIdsRef.current.filter(tab => tab !== tabId
      && (!tab.startsWith('extra:') || state.terminals.some(item => `extra:${item.id}` === tab)))
    const next = adjacentPanelTab(ids, tabId, remaining)
    setExtraTerminals(state.terminals)
    setPanelTab(current => current === tabId ? next : current)
  }, [])

  const closePanelTab = (id: PanelTab): void => {
    if (id.startsWith('extra:')) {
      void closeExtraTerminal(id.slice('extra:'.length))
      return
    }
    if (id === 'question') {
      if (questionChatCreating) return
      questionChatDismissedId.current = questionChat?.id ?? questionChatKnownId.current
      questionChatKnownId.current = ''
      questionChatRequest.current += 1
      if (questionChat) window.api.questionChatAction(sessionId, questionChat.id, 'close')
      setQuestionChat(null)
      setQuestionChatOpen(false)
    } else if (id === 'background') setBackgroundTasksOpen(false)
    else if (id === 'monitor') setMonitorHostId(null)
    else if (id === 'scheduled') setScheduledTasksOpen(false)
    else if (id === 'github') setGithubRepositoriesOpen(false)
    else return
    const next = adjacentPanelTab(panelTabIdsRef.current, id)
    setPanelTab(current => current === id ? next : current)
  }

  const refreshConversationMessages = useCallback(async (): Promise<void> => {
    const request = ++conversationRequestRef.current
    if (!transcriptConversationId) {
      setConversationTranscript({ ownerKey: transcriptScrollKey, messages: [] })
      return
    }
    try {
      const next = await window.api.listConversationMessages(transcriptConversationId)
      if (request !== conversationRequestRef.current) return
      setConversationTranscript((current) => (current.ownerKey === transcriptScrollKey && conversationMessagesEqual(current.messages, next)
        ? current : { ownerKey: transcriptScrollKey, messages: next }))
    } catch {
      /* leave the previous transcript in place */
    }
  }, [transcriptConversationId, transcriptScrollKey])

  useEffect(() => {
    const off = window.api.onInterceptorEvent(() => void refreshConversationMessages())
    void refreshConversationMessages()
    // A late response must not render another conversation or restore against its heights.
    return () => { conversationRequestRef.current++; off() }
  }, [refreshConversationMessages])
  // Executions belong to whichever conversation is on screen.
  const refreshExecutions = useCallback(async (): Promise<void> => {
    const request = ++executionRequestRef.current
    if (!conversationId) {
      setExecutions([])
      return
    }
    try {
      const records = await window.api.listExecutions(conversationId)
      if (request === executionRequestRef.current) setExecutions(records)
    } catch {
      /* leave the previous list in place */
    }
  }, [conversationId])

  useEffect(() => {
    const off = window.api.onExecutionChanged(records => {
      // The event already contains this snapshot; do not query and transfer it a second time.
      if (!conversationId) return
      if (records.length === 0) { void refreshExecutions(); return }
      if (records.every(record => record.conversationId === conversationId)) {
        executionRequestRef.current++
        setExecutions(records)
      }
    })
    void refreshExecutions()
    return () => { executionRequestRef.current++; off() }
  }, [conversationId, refreshExecutions])

  // Mirror the real URL into the address bar, but never while it is being typed.
  useEffect(() => {
    if (!editing) setAddress(embed.url)
  }, [embed.url, editing])

  /**
   * The embedded page is a NATIVE view, not a DOM node, so it cannot be
   * positioned by CSS. Measure the placeholder and hand the rectangle to the
   * main process, which moves the view on top of it.
   *
   * getBoundingClientRect() is in CSS pixels relative to the viewport, which is
   * exactly the coordinate space `WebContentsView.setBounds()` expects (DIPs),
   * so no devicePixelRatio scaling is needed here.
   */
  useLayoutEffect(() => {
    window.api.reportEmbedVisibilityDiag?.({ event: 'renderer-app-mount', sessionId, platformId, layout })
    return () => {
      window.api.reportEmbedVisibilityDiag?.({ event: 'renderer-app-unmount', sessionId, platformId })
    }
  }, [sessionId])

  useLayoutEffect(() => {
    const element = slotRef.current
    if (!element) {
      window.api.reportEmbedVisibilityDiag?.({ event: 'renderer-bounds-report', sessionId, platformId, layout, hasSlot: false })
      return
    }
    let lastBoundsSig = ''

    const report = (): void => {
      const rect = element.getBoundingClientRect()
      const next = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      }
      const sig = `${next.x},${next.y},${next.width},${next.height}`
      if (sig !== lastBoundsSig || next.width < 1 || next.height < 1) {
        lastBoundsSig = sig
        window.api.reportEmbedVisibilityDiag?.({ event: 'renderer-bounds-report', sessionId, platformId, layout, hasSlot: true, ...next })
      }
      window.api.setEmbedBounds(next, sessionId)
    }

    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    // A fixed-width review column can move without resizing when the navigation rail changes.
    const workspace = element.closest('.app')
    if (workspace) observer.observe(workspace)
    window.addEventListener('resize', report)

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [layout, sessionId])
  useLayoutEffect(() => () => {
    window.api.reportEmbedVisibilityDiag?.({ event: 'renderer-bounds-cleanup', sessionId, platformId, x: 0, y: 0, width: 0, height: 0 })
    window.api.setEmbedBounds({ x: 0, y: 0, width: 0, height: 0 }, sessionId)
  }, [sessionId])

  const submitAddress = useCallback(
    (event: FormEvent<HTMLFormElement>): void => {
      event.preventDefault()
      void pageAction('刷新页面', () => window.api.navigateEmbed(address))
      setEditing(false)
    },
    [address, pageAction]
  )

  const toggleInterceptor = useCallback(async (): Promise<void> => {
    if (!interceptor) return
    try {
      const status = await window.api.setInterceptorEnabled(!interceptor.enabled)
      setInterceptor(status)
      if (status.enabled) setRecentCommandError('')
    } catch {
      /* leave the previous state in place */
    }
  }, [interceptor])

  const togglePromptInjection = useCallback(async (): Promise<void> => {
    if (!interceptor || savingPromptInjection) return
    setSavingPromptInjection(true)
    setPromptInjectionError('')
    try {
      setInterceptor(await window.api.setPromptInjectionEnabled(!interceptor.promptInjectionEnabled))
    } catch {
      setPromptInjectionError('设置未保存，请重试。')
    } finally {
      setSavingPromptInjection(false)
    }
  }, [interceptor, savingPromptInjection])

  const setMode = useCallback(async (mode: ExecutionMode): Promise<void> => {
    try {
      setAutomation(await window.api.setAutomationMode(mode))
    } catch {
      /* leave the previous state in place */
    }
  }, [])

  /**
   * Bring the other platform's page to the front.
   *
   * No state is set from the result: the main process republishes the session list, and
   * `platformId` comes from there — so the button only moves if the switch actually happened.
   * The main process also re-sends `embed:state` for the newly shown view, which is what
   * updates the address bar and the conversation list.
   */
  const switchPlatform = useCallback(async (next: string): Promise<void> => {
    const context = operationContext.current
    setSwitchingPlatform(true)
    let changed = false
    try {
      changed = await window.api.switchSessionPlatform(next, sessionId)
    } catch {
      changed = false
    } finally {
      setSwitchingPlatform(false)
    }
    const latest = operationContext.current
    if (changed || latest.scope !== context.scope) return
    const block = latest.canSwitchDuringTask ? null : operationBlock(latest.runtimeBlocks, '切换模型平台')
    if (block) showOperationBlock(block, block.reason, 'switch-platform')
    else showOperationBlock({ message: '未能切换模型平台，请稍后再试。', action: null })
  }, [sessionId, showOperationBlock])

  /** Open a picker without automatically re-running the last assistant reply. */
  const openRecentCommands = useCallback(async (): Promise<void> => {
    if (!conversationId || taskRunning || recentCommandRunning) return
    if (recentCommandOpen) {
      setRecentCommandOpen(false)
      return
    }

    setRecentCommandError('')
    setRecentCommandCopied(null)
    setRecentCommandLoading(true)
    setRecentCommandOpen(true)
    try {
      setRecentCommands(await window.api.listRecentCommandJson(conversationId))
    } catch {
      setRecentCommandError('读取历史指令失败，请关闭后重试。')
    } finally {
      setRecentCommandLoading(false)
    }
  }, [conversationId, taskRunning, recentCommandRunning, recentCommandOpen])

  const runRecentCommand = useCallback(async (messageId: string): Promise<void> => {
    if (!conversationId || taskRunning || recentCommandRunning) return
    setRecentCommandRunning(messageId)
    setRecentCommandError('')
    try {
      const result = await window.api.runRecentCommand(conversationId, messageId)
      if (result === 'ok') {
        setRecentCommandOpen(false)
        setPanelTab('terminal')
        setPanelCollapsed(false)
      } else {
        const errors = {
          busy: '当前任务或终端正在运行，请结束后再重试。',
          unavailable: '当前对话或所选指令已失效，请重新打开。',
          invalid: '这条历史指令的内容无效，无法执行。',
          paused: '当前已暂停，请先恢复后再执行历史指令。',
          'terminal-mode-off': '请先开启终端模式，再执行历史指令。',
          'file-tool-unavailable': '当前文件读取工具不可用，请检查工具设置和终端连接。',
          'file-host-changed': '请切回原指令使用的本机或 SSH 主机，再重新读取文件。'
        }
        setRecentCommandError(errors[result])
      }
    } catch {
      setRecentCommandError('启动执行失败，请检查当前会话及终端状态。')
    } finally {
      setRecentCommandRunning(null)
    }
  }, [conversationId, taskRunning, recentCommandRunning])

  const copyRecentCommand = async (item: RecentCommandJson): Promise<void> => {
    setRecentCommandError('')
    try {
      await navigator.clipboard.writeText(item.payloadJson)
      setRecentCommandCopied(item.messageId)
    } catch { setRecentCommandError('复制失败，可以选中指令手动复制。') }
  }

  useEffect(() => {
    setRecentCommandOpen(false)
    setRecentCommands([])
    setRecentCommandError('')
  }, [conversationId])

  const recentCommandScope = useRef(operationScope)
  useEffect(() => {
    const sameScope = recentCommandScope.current === operationScope
    recentCommandScope.current = operationScope
    if (!recentCommandOpen) return
    if (!sameScope || panelTab !== 'control' || panelCollapsed) {
      setRecentCommandOpen(false)
    } else if (taskRunning) {
      setRecentCommandOpen(false)
      const block = operationBlock(runtimeBlocks, '重新执行指令')
      if (block && recentCommandRunning === null) showControlOperation(block)
    }
  }, [recentCommandOpen, operationScope, taskRunning, panelTab, panelCollapsed, recentCommandRunning, runtimeBlocks, showControlOperation])

  const [taskStopError, setTaskStopError] = useState('')
  const endTask = useCallback(async (): Promise<void> => {
    setTaskStopError('')
    try {
      setInterceptor(await window.api.endTask())
      await refreshExecutions()
    } catch {
      setTaskStopError('后续自动执行已撤销，部分页面或终端停止请求未确认，请查看实际状态。')
    }
  }, [refreshExecutions])

  useEffect(() => {
    setQuestionDrafts(pendingQuestion ? pendingQuestion.questions.map(() => '') : [])
    setQuestionChoices(pendingQuestion ? pendingQuestion.questions.map(() => -1) : [])
    setQuestionPage(0)
    setQuestionError('')
    setAnsweringQuestion(false)
    setCancelingQuestion(false)
    setQuestionMinimized(false)
  }, [pendingQuestion?.messageId, pendingQuestion?.taskContext?.questionId])

  const updateQuestionDraft = useCallback((value: string): void => {
    setQuestionDrafts((previous) => {
      const next = [...previous]
      next[questionPage] = value
      return next
    })
    setQuestionError('')
  }, [questionPage])

  const previousQuestion = useCallback((): void => {
    setQuestionError('')
    setQuestionPage((page) => Math.max(0, page - 1))
  }, [])

  const nextQuestion = useCallback((): void => {
    if (!currentQuestionAnswered) {
      setQuestionError('请先回答当前问题。')
      return
    }
    setQuestionError('')
    setQuestionPage((page) => Math.min(questionCount - 1, page + 1))
  }, [currentQuestionAnswered, questionCount])

  const answerQuestion = useCallback(async (): Promise<void> => {
    if (!pendingQuestion || questionBusy) return
    const submission = buildQuestionSubmission(pendingQuestion, questionDrafts, questionChoices)
    if (!submission.ok) {
      if (submission.missingIndex !== undefined) setQuestionPage(submission.missingIndex)
      setQuestionError(submission.error)
      return
    }
    setAnsweringQuestion(true)
    setQuestionError('')
    try {
      const next = await window.api.answerQuestion(pendingQuestion.messageId, submission.answer, pendingQuestion.taskContext)
      setInterceptor(current => current?.pendingQuestion?.messageId === pendingQuestion.messageId &&
        current.pendingQuestion.taskContext?.questionId === pendingQuestion.taskContext?.questionId ? next : current)
    } catch (error) {
      setQuestionError(error instanceof Error ? error.message : '回答发送失败，请重试。')
    } finally {
      setAnsweringQuestion(false)
    }
  }, [questionBusy, pendingQuestion, questionDrafts, questionChoices])

  const cancelQuestion = useCallback(async (): Promise<void> => {
    if (!pendingQuestion || questionBusy) return
    const messageId = pendingQuestion.messageId
    setCancelingQuestion(true)
    setQuestionError('')
    try {
      const next = await window.api.cancelQuestion(messageId, pendingQuestion.taskContext)
      // A late reply to cancelling an old question must preserve a newer one.
      setInterceptor((current) => current?.pendingQuestion?.messageId === messageId && current.pendingQuestion.taskContext?.questionId === pendingQuestion.taskContext?.questionId
        ? { ...current, pendingQuestion: next.pendingQuestion }
        : current)
    } catch (error) {
      setQuestionError(error instanceof Error ? error.message : '取消问题失败，请重试。')
    } finally {
      setCancelingQuestion(false)
    }
  }, [pendingQuestion, questionBusy])

  const togglePaused = useCallback(async (): Promise<void> => {
    if (!automation) return
    try {
      setAutomation(await window.api.setAutomationPaused(!automation.paused))
    } catch {
      /* leave the previous state in place */
    }
  }, [automation])

  // A late reply must not replace a newer list or another conversation's list.
  const runExecution = useCallback(
    async (messageId: string): Promise<void> => {
      const request = ++executionRequestRef.current
      try {
        const records = await window.api.runExecution(messageId)
        if (request === executionRequestRef.current) setExecutions(records)
      } catch {
        /* the pushed update will correct the list */
      }
    },
    []
  )

  const skipExecution = useCallback(async (messageId: string): Promise<void> => {
    const request = ++executionRequestRef.current
    try {
      const records = await window.api.skipExecution(messageId)
      if (request === executionRequestRef.current) setExecutions(records)
    } catch {
      /* ignore */
    }
  }, [])

  const submitCommand = useCallback(async (text: string): Promise<void> => {
    if (!terminalTargetReady) return
    try {
      if (sshActive) {
        setSsh(await window.api.sendSshInput(text))
      } else {
        setTerminal(await window.api.sendTerminalInput(text))
      }
    } catch {
      /* ignore */
    }
  }, [sshActive, terminalTargetReady])

  const refreshMountWeb2termAuth = useCallback(async (): Promise<void> => {
    setMountWeb2termAuthError('')
    try {
      setMountWeb2termAuth(await window.api.getBackendAuthState())
    } catch {
      setMountWeb2termAuthError('读取账号登录状态失败，请重试。')
    }
  }, [])
  const addLocalMountedTerminal = useCallback(async (): Promise<void> => {
    setTerminalActionError('')
    try {
      const next = await window.api.addLocalMountedTerminal(sessionId, !remoteTerminal ? (terminal?.cwd ?? '') : '', '')
      setMountedTerminals(next)
      const created = next.terminals.at(-1)
      if (created && !created.isPrimary) {
        setPanelCollapsed(false)
        setPanelTab('terminal')
        setActiveAiTerminalId(created.id)
      }
    } catch (error) {
      setTerminalActionError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '挂载本机 AI 终端失败。')
    }
  }, [sessionId, remoteTerminal, terminal?.cwd])
  const addSshMountedTerminal = useCallback(async (draft: SshHostDraft): Promise<void> => {
    setTerminalActionError('')
    setSshBusy(true)
    try {
      const next = await window.api.addSshMountedTerminal(sessionId, draft)
      setMountedTerminals(next)
      setSshHosts(await window.api.listSshHosts())
      setSshDialogOpen(false)
      setSshDialogMode('replace')
      const created = next.terminals.at(-1)
      if (created && !created.isPrimary) {
        setPanelCollapsed(false)
        setPanelTab('terminal')
        setActiveAiTerminalId(created.id)
      }
    } catch (error) {
      setTerminalActionError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '挂载 SSH AI 终端失败。')
    } finally {
      setSshBusy(false)
    }
  }, [sessionId])
  const addWeb2termMountedTerminal = useCallback(async (device: Web2termDevice): Promise<void> => {
    const next = await window.api.addWeb2termMountedTerminal(sessionId, { agentId: device.deviceId, deviceName: device.deviceName })
    setMountedTerminals(next)
    setMountWeb2termOpen(false)
    const created = next.terminals.at(-1)
    if (created && !created.isPrimary) {
      setPanelCollapsed(false)
      setPanelTab('terminal')
      setActiveAiTerminalId(created.id)
    }
  }, [sessionId])
  const connectSsh = useCallback(async (draft: SshHostDraft): Promise<void> => {
    if (sshDialogMode === 'mount') {
      await addSshMountedTerminal(draft)
      return
    }
    setTerminalActionError('')
    setSshBusy(true)
    try {
      // Resolves with `connecting`; the outcome arrives over onSshChanged.
      setSsh(await window.api.connectSsh(draft))
      setSshHosts(await window.api.listSshHosts())
      setSshDialogOpen(false)
    } catch {
      /* the dialog stays open so the input is not lost */
    } finally {
      setSshBusy(false)
    }
  }, [sshDialogMode, addSshMountedTerminal])

  /**
   * Jump straight to a saved host from the quick list.
   *
   * The point of the list is that switching costs one click: no dialog, and no
   * having to close the current session first. A host with a stored password
   * connects immediately; one without opens the form prefilled instead, because
   * connecting with no password would flip the pane over and only then report
   * that it needs one — losing the transcript you were reading.
   */
  const switchSshHost = useCallback(
    async (host: SshHost): Promise<void> => {
      // Already here: reconnecting would drop a working session for nothing.
      if (sshLive && ssh?.hostId === host.id) return
      setTerminalActionError('')

      if (!host.hasPassword) {
        setSshDraft({
          id: host.id,
          name: host.name,
          host: host.host,
          port: host.port,
          username: host.username,
          password: '',
          proxy: host.proxy
        })
        setSshDialogOpen(true)
        return
      }

      setSshBusy(true)
      try {
        setSsh(
          await window.api.connectSsh({
            id: host.id,
            name: host.name,
            host: host.host,
            port: host.port,
            username: host.username,
            // Empty means "use the password already stored for this host".
            password: '',
            proxy: host.proxy
          })
        )
        setSshHosts(await window.api.listSshHosts())
      } catch {
        /* the pane's own state reports the failure */
      } finally {
        setSshBusy(false)
      }
    },
    [ssh?.hostId, sshLive]
  )

  const uploadSshFiles = useCallback(async (): Promise<void> => {
    if (ssh?.status !== 'connected' || sshUploading) return
    setSshUploading(true)
    try {
      setSsh(await window.api.uploadSshFiles())
    } catch {
      /* upload errors are reported in the SSH transcript when possible */
    } finally {
      setSshUploading(false)
    }
  }, [ssh?.status, sshUploading])
  const toggleSshFiles = useCallback((): void => {
    if (sshFilesOpen) {
      setSshFilesOpen(false)
      return
    }
    if (ssh?.status !== 'connected') return
    const path = (sshCwd || '/').replace(/\/+$/, '') || '/'
    setSshFilesLocation({ hostId: ssh.hostId, path })
    setSshFilePath(path)
    setSshFilesLoading(true)
    setSshFilesOpen(true)
  }, [sshFilesOpen, ssh?.status, ssh?.hostId, sshCwd])

  const refreshSshFiles = useCallback((): void => {
    if (ssh?.status !== 'connected') return
    setSshFilesLocation({ hostId: ssh.hostId, path: sshFilePath })
  }, [ssh?.status, ssh?.hostId, sshFilePath])

  const navigateSshFiles = useCallback((directory: string): void => {
    if (ssh?.status !== 'connected') return
    const path = normalizeSshDirectory(directory)
    if (path === null) {
      setSshFilesError('请输入以 / 开头的绝对目录地址。')
      return
    }
    const api = sshFilemanagerApiRef.current
    const target = api?.getFile(path)
    if (target && target.type !== 'folder') {
      setSshFilesError('该地址是文件，请输入目录地址。')
      return
    }
    setSshFilePathDraft(null)
    setSshFilesError('')
    if (target && api) {
      void api.exec('set-path', { id: path }).catch((error: unknown) => {
        if (sshFilemanagerApiRef.current === api) setSshFilesError(error instanceof Error ? error.message : '切换远程目录失败')
      })
    } else {
      // A typed directory may not be in the lazy tree yet; initialize it directly.
      setSshFilePath(path)
      setSshFilesLoading(true)
      setSshFilesLocation({ hostId: ssh.hostId, path })
    }
  }, [ssh?.status, ssh?.hostId])

  const submitSshFilePath = useCallback((event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (sshFilePathDraft !== null) navigateSshFiles(sshFilePathDraft)
  }, [sshFilePathDraft, navigateSshFiles])

  const downloadSshFile = useCallback((path: string): void => {
    setSshFilesError('')
    void window.api.downloadSshFile(path, sshHostIdRef.current).catch((error: unknown) => {
      setSshFilesError(error instanceof Error ? error.message : '下载远程文件失败')
    })
  }, [])

  const editSshFile = useCallback((path: string): void => {
    const hostId = sshHostIdRef.current
    if (hostId && path) setSshTextEditor({ sessionId, hostId, path })
  }, [sessionId])

  const openSshFile = useCallback((path: string, name?: string): void => {
    if (!path) return
    if (isPdfPath(path)) {
      const hostId = sshHostIdRef.current
      if (hostId) setPdfPreview({ hostId, path, name: name || path.slice(path.lastIndexOf('/') + 1) })
    } else if (canEditSshTextFile(path)) editSshFile(path)
    else downloadSshFile(path)
  }, [downloadSshFile, editSshFile])

  useEffect(() => {
    if (pdfPreview && (!sshFilesOpen || !ssh?.attached || ssh.hostId !== pdfPreview.hostId)) setPdfPreview(null)
  }, [pdfPreview, sshFilesOpen, ssh?.attached, ssh?.hostId])

  const initSshFilemanager = useCallback((api: FilemanagerApi): void => {
    sshFilemanagerApiRef.current = api
    const requests = new Map<string, Promise<void>>()
    const isCurrentPath = (id: string): boolean => {
      const state = api.getState()
      return state.panels?.[state.activePanel ?? 0]?.path === id
    }
    const loadDirectory = (id: string): Promise<void> => {
      const pending = requests.get(id)
      if (pending) return pending
      const request = window.api.listSshFiles(id)
        .then(async (entries) => {
          if (sshFilemanagerApiRef.current !== api) return
          await api.exec('provide-data', { id, data: toFilemanagerEntities(entries) })
          if (sshFilemanagerApiRef.current === api && isCurrentPath(id)) setSshCurrentFiles(entries)
        })
        .catch((error: unknown) => {
          if (sshFilemanagerApiRef.current !== api) return
          setSshFilesError(error instanceof Error ? error.message : '读取远程目录失败')
        })
        .finally(() => {
          requests.delete(id)
          if (sshFilemanagerApiRef.current === api && isCurrentPath(id)) setSshDirectoryLoading(false)
        })
      requests.set(id, request)
      return request
    }
    api.on('set-path', (event) => {
      const id = String(event?.id ?? '/')
      setSshFilePath(id)
      setSshFileSearch('')
      setSshCurrentFiles([])
      setSshFilesError('')
      setSshDirectoryLoading(true)
      void loadDirectory(id)
    })
    api.on('request-data', (event) => {
      const id = String(event?.id ?? '/')
      setSshFilesError('')
      void loadDirectory(id)
    })
    const downloadFile = (event: { id?: string } | null): void => {
      const id = String(event?.id ?? '')
      if (id === '') return
      downloadSshFile(id)
    }
    api.on('download-file', downloadFile)
    api.on('open-file', (event) => openSshFile(String(event?.id ?? '')))
    void api.exec('set-mode', { mode: sshFileModeRef.current })
  }, [downloadSshFile, openSshFile])

  useEffect(() => {
    let cancelled = false
    if (!sshFilesOpen || ssh?.status !== 'connected') {
      setSshFilePathDraft(null)
      sshFilemanagerApiRef.current = null
      setSshDirectoryLoading(false)
      setSshFileData([])
      setSshCurrentFiles([])
      setSshFilesError('')
      setSshFilesLoading(false)
      return () => {
        cancelled = true
      }
    }
    sshFilemanagerApiRef.current = null
    const path = sshFilesStartPath
    setSshFilePathDraft(null)
    setSshFilePath(path)
    setSshFileSearch('')
    setSshFileData(toSshFilemanagerData([], path))
    setSshCurrentFiles([])
    setSshDirectoryLoading(false)
    setSshFilesError('')
    setSshFilesLoading(true)
    void window.api
      .listSshFiles(path)
      .then((entries) => {
        if (!cancelled) {
          setSshFileData(toSshFilemanagerData(entries, path))
          setSshCurrentFiles(entries)
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) setSshFilesError(error instanceof Error ? error.message : '读取远程目录失败')
      })
      .finally(() => {
        if (!cancelled) setSshFilesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [sshFilesOpen, ssh?.status, ssh?.hostId, sshFilesLocation, sshFilesStartPath])

  const disconnectSsh = useCallback(async (): Promise<void> => {
    try {
      setSsh(await window.api.disconnectSsh())
    } catch {
      /* ignore */
    }
  }, [])

  const dismissSsh = useCallback(async (): Promise<void> => {
    setTerminalActionError('')
    try {
      setSsh(await window.api.dismissSsh())
    } catch {
      /* ignore */
    }
  }, [])

  const removeSshHost = useCallback(async (id: string): Promise<void> => {
    try {
      setSshHosts(await window.api.removeSshHost(id))
      setSshDraft((current) => (current.id === id ? { ...current, id: null } : current))
    } catch {
      /* ignore */
    }
  }, [])

  const interruptTerminal = useCallback(async (): Promise<void> => {
    const next = await window.api.interruptTerminal()
    setTerminal(next)
  }, [])

  const updateSendDelay = useCallback(async (seconds: number): Promise<void> => {
    setTerminal(await window.api.setTerminalSendDelay(seconds))
  }, [])

  const resetTerminal = useCallback(async (): Promise<void> => {
    setTerminalActionError('')
    try {
      setTerminal(await window.api.resetTerminal())
    } catch {
      /* ignore */
    }
  }, [])

  const reconnectTerminal = useCallback(async (): Promise<void> => {
    setTerminalActionError('')
    try {
      setTerminal(await window.api.reconnectTerminal())
    } catch (error) {
      setTerminalActionError(error instanceof Error ? error.message : '重新连接失败，请重试。')
    }
  }, [])

  const closeWeb2termTerminal = useCallback(async (): Promise<void> => {
    setTerminalActionError('')
    setTerminal(await window.api.closeCurrentWeb2termTerminal())
  }, [])

  /**
   * Move the terminal somewhere else.
   *
   * Main re-runs the environment probe afterwards, because the working directory
   * is part of what the model is told — the prompt on screen would otherwise
   * describe a directory the terminal has already left.
   */
  const submitCwd = useCallback(
    async (event: FormEvent<HTMLFormElement>): Promise<void> => {
      event.preventDefault()
      const target = (cwdDraft ?? '').trim()
      // Closed before awaiting: the input's blur handler must not race with it.
      setCwdDraft(null)
      if (target === '') return
      try {
        setTerminal(await window.api.setTerminalCwd(target))
      } catch {
        /* main leaves the previous directory in place */
      }
    },
    [cwdDraft]
  )
  /**
   * Open the native folder picker and switch the terminal to the chosen
   * directory. Cancelling leaves the current directory untouched.
   */
  const applyCwd = useCallback(async (path: string): Promise<void> => {
    try {
      setTerminal(await window.api.setTerminalCwd(path))
    } catch {
      /* main leaves the previous directory in place */
    }
  }, [])
  const pickDirectory = useCallback(async (): Promise<void> => {
    try {
      const chosen = await window.api.selectDirectory()
      if (!chosen) return
      setTerminal(await window.api.setTerminalCwd(chosen))
    } catch {
      /* main leaves the previous directory in place */
    }
  }, [])

  const selectChatView = useCallback((view: ChatView) => {
    if (view === 'focus' && !supportsFocusView(platformId)) return
    /*
     * The app-drawn view being left fades out over the new one instead of vanishing. The
     * native page cannot be animated — it paints above the DOM — so it is shown only after
     * that fade, rather than cutting the old view off mid-frame.
     */
    if (chatView !== view && chatView !== 'original') {
      if (leavingTimer.current) clearTimeout(leavingTimer.current)
      setLeavingView(chatView)
      leavingTimer.current = setTimeout(() => { leavingTimer.current = null; setLeavingView(null) }, 160)
    }
    setChatView(view)
    try { localStorage.setItem('chat.view.' + sessionId + '.' + platformId, view) } catch { /* In-memory preference remains usable. */ }
  }, [sessionId, platformId, chatView])

  // Terminal streaming must not invalidate the focus transcript's memoized props.
  const focusOwner = useMemo(() => ({
    sessionId, platformId, conversationId,
    ...(accountScope ? { accountId: accountScope, ...(platformId === 'claude' ? { claudeAccountId: accountScope } : {}) } : {})
  }), [sessionId, platformId, conversationId, accountScope])
  const selectPlatformAccount = useCallback((id: string) => window.api.switchPlatformAccount(focusOwner, id), [focusOwner])
  const addPlatformAccount = useCallback(async (label: string) => {
    const account = await window.api.addPlatformAccount(focusOwner, label)
    if (supportsPlatformAccounts(focusOwner.platformId)) {
      const targetPlatform = focusOwner.platformId
      setPlatformAccounts(current => ({
        ...current,
        [targetPlatform]: [...current[targetPlatform].filter(item => item.id !== account.id), account]
      }))
    }
    selectChatView('original')
  }, [focusOwner, selectChatView])
  const removePlatformAccount = useCallback(async (id: string) => {
    const accounts = await window.api.removePlatformAccount(focusOwner, id)
    if (supportsPlatformAccounts(focusOwner.platformId)) {
      const targetPlatform = focusOwner.platformId
      setPlatformAccounts(current => ({ ...current, [targetPlatform]: accounts }))
    }
  }, [focusOwner])
  const setPlatformAccountQuota = useCallback(async (id: string, hasQuota: boolean) => {
    if (!supportsPlatformAccounts(focusOwner.platformId)) return
    const targetPlatform = focusOwner.platformId
    const accounts = await window.api.setPlatformAccountQuota(targetPlatform, id, hasQuota)
    setPlatformAccounts(current => ({ ...current, [targetPlatform]: accounts }))
  }, [focusOwner.platformId])
  const focusOriginal = useCallback(() => selectChatView('original'), [selectChatView])
  const focusOpenTerminal = useCallback(() => { setPanelTab('control'); setPanelCollapsed(false) }, [])
  const focusAttachment = useCallback((attachment: ConversationAttachment) =>
    <ConversationAttachmentImage key={attachment.id} attachment={attachment} onPreview={openImagePreview} />, [openImagePreview])

  /**
   * The embedded page is a NATIVE view: it always paints above the DOM. Regular dialogs,
   * including the centered pending-question modal, hide it while they are open. The
   * recent-command popover is constrained to the terminal column so it leaves the chat page usable.
   */
  const terminalModalOpen = terminalVisible && effectiveAiTerminalId === PRIMARY_TERMINAL_ID && sshActive && sshFilesOpen
  const remoteRipgrepRetry = remoteRipgrep?.availability === 'missing' && remoteRipgrep.prompt === 'pending' && remoteRipgrepDeferred === remoteRipgrep.connectionId
  const remoteRipgrepVisible = remoteRipgrep?.availability === 'missing' && ['pending', 'sending', 'uncertain'].includes(remoteRipgrep.prompt) && remoteRipgrepDeferred !== remoteRipgrep.connectionId &&
    !sshDialogOpen && !terminalModalOpen && !pdfPreview && !sshTextEditor && !imagePreview && !globalModalOpen && !promptOpen && !toolsOpen && !toolWindowOpen && !commandPreviewOpen &&
    !questionModalVisible
  const chatSurfaceVisible = !sshDialogOpen && !terminalModalOpen && !pdfPreview && !sshTextEditor && !imagePreview && !globalModalOpen && !promptOpen && !toolsOpen && !toolWindowOpen && !commandPreviewOpen && !remoteRipgrepVisible && !notesAccountDialog && !questionModalVisible
  const nativeEmbedVisible = !placeholderToggle && !isFocusView && !leavingView && chatSurfaceVisible
  const showGoogleSignInNotice = !showFocusView && !showLocalView && !switchingPlatform && isGoogleSignInRejected(embed.url)
  const showUsageLimitNotice = !showFocusView && !showLocalView && !switchingPlatform && !!usageLimit && dismissedUsageLimitKey !== usageLimitKey
  const usageLimitSummary = usageLimit ? formatUsageLimitSummary(usageLimit, activePlatformLabel || platformId) : ''
  const showHumanVerificationNotice = !showFocusView && !showLocalView && !switchingPlatform && !!humanVerification && dismissedHumanVerificationKey !== humanVerificationKey
  const humanVerificationSummary = humanVerification ? formatHumanVerificationSummary(activePlatformLabel || platformId) : ''
  const visibilityBlockers = [
    sshDialogOpen && 'sshDialogOpen',
    terminalModalOpen && 'terminalModalOpen',
    pdfPreview && 'pdfPreview',
    sshTextEditor && 'sshTextEditor',
    imagePreview && 'imagePreview',
    globalModalOpen && 'globalModalOpen',
    promptOpen && 'promptOpen',
    toolsOpen && 'toolsOpen',
    toolWindowOpen && 'toolWindowOpen',
    commandPreviewOpen && 'commandPreviewOpen',
    remoteRipgrepVisible && 'remoteRipgrepVisible',
    notesAccountDialog && 'notesAccountDialog',
    questionModalVisible && 'questionModalVisible'
  ].filter(Boolean).join(',')
  useEffect(() => {
    window.api.reportEmbedVisibilityDiag?.({
      event: 'renderer-set-embed-visible',
      sessionId, platformId, nativeEmbedVisible, chatSurfaceVisible, sshDialogOpen,
      isFocusView, leavingView: leavingView ?? '', placeholderToggle, blockers: visibilityBlockers
    })
    window.api.setEmbedVisible(nativeEmbedVisible, sessionId)
    window.api.setWorkspaceSshDialogOpen(sshDialogOpen)
  }, [nativeEmbedVisible, sshDialogOpen, sessionId])

  // While a dialog hides the page, its slot shows the picture main took just before hiding it.
  const [embedSnapshot, setEmbedSnapshot] = useState<string | null>(null)
  useEffect(() => window.api.onEmbedSnapshot(setEmbedSnapshot), [])
  useEffect(() => { if (nativeEmbedVisible) setEmbedSnapshot(null) }, [nativeEmbedVisible])
  useEffect(() => setEmbedSnapshot(null), [sessionId, platformId])
  const stageHintVisible = !showFocusView && !showLocalView && !(embedSnapshot && !nativeEmbedVisible) && (showGoogleSignInNotice || embed.isLoading)
  useEffect(() => {
    window.api.reportEmbedVisibilityDiag?.({
      event: 'renderer-stage-state',
      sessionId, platformId, stageHintVisible,
      hasSnapshot: Boolean(embedSnapshot),
      isLoading: embed.isLoading,
      showGoogleSignInNotice,
      showFocusView,
      showLocalView,
      isFocusView,
      leavingView: leavingView ?? '',
      placeholderToggle,
      chatSurfaceVisible,
      nativeEmbedVisible,
      blockers: visibilityBlockers
    })
  }, [
    sessionId, platformId, stageHintVisible, embedSnapshot, embed.isLoading,
    showGoogleSignInNotice, showFocusView, showLocalView, isFocusView,
    leavingView, placeholderToggle, chatSurfaceVisible, nativeEmbedVisible, visibilityBlockers
  ])

  // SSH state and saved hosts.
  useEffect(() => {
    let cancelled = false
    let pushed = false
    const off = window.api.onRemoteRipgrepChanged(state => { pushed = true; setRemoteRipgrep(state) }, sessionId)
    void window.api.getRemoteRipgrepState(sessionId).then(state => {
      if (!cancelled && !pushed) setRemoteRipgrep(state)
    }).catch(() => { /* A later connection probe can still publish its result. */ })
    return () => { cancelled = true; off() }
  }, [sessionId])

  useEffect(() => subscribeWithSnapshot(window.api.getSshState, window.api.onSshChanged, setSsh), [])
  useEffect(() => {
    let cancelled = false
    void window.api.listSshHosts().then((value) => {
      if (!cancelled) setSshHosts(value)
    })
    return () => { cancelled = true }
  }, [])

  /**
   * Adopt the note the main process hands over.
   *
   * Main pushes on every save AND whenever the machine in charge changes, so the
   * draft is only replaced when the editor is showing a different project or machine/directory —
   * otherwise a routine broadcast would wipe whatever is being typed.
   */
  const applyNotes = useCallback((value: TerminalNotes): void => {
    const previous = notesSnapshotRef.current
    const key = terminalNotesOwnerKey(value)
    const ownerChanged = !previous || terminalNotesOwnerKey(previous) !== key
    const cached = restoreNoteDraft(key, value.text)
    setNotesImport(cached?.from ? { expectedText: cached.baseline, from: cached.from } : null)
    if (ownerChanged) {
      setNotesNotice(cached ? '已恢复本窗口内未保存的草稿。' : '')
    } else if (cached && cached.baseline !== value.text) setNotesNotice('')
    // Shared saves update a clean editor, while routine pushes preserve unsaved typing.
    setNotesDraft(cached?.text ?? value.text)
    notesSnapshotRef.current = value
    setNotes(value)
    setNotesError('')
  }, [])

  // Main resolves both machine and live cwd; never restore a stale pull over a newer push.
  useEffect(() => subscribeWithSnapshot(window.api.getTerminalNotes, window.api.onTerminalNotesChanged, applyNotes,
    () => setNotesError('读取说明失败，请重新打开当前会话。')), [applyNotes])

  useEffect(() => window.api.onTerminalNotesAccountChanged(() => {
    setNotesAccountDialog(null)
    setNotesNotice('')
    if (notesImport) {
      setNotesImport(null)
      setNotesDraft(notesSnapshotRef.current?.text ?? '')
    }
  }), [notesImport])

  const saveNotes = useCallback(async (): Promise<void> => {
    const owner = notesSnapshotRef.current
    if (!owner || !canEditTerminalNotes(owner) || notesSaving) return
    const key = terminalNotesOwnerKey(owner)
    const cached = noteDrafts.get(key)
    const expectedText = notesImport?.expectedText ?? (cached?.baseline ?? owner.text)
    const conflict = '已保存的说明有新修改。当前草稿尚未写入，请对照新版后合并。'
    if (expectedText !== undefined && expectedText !== owner.text) {
      setNotesError(conflict)
      return
    }
    setNotesSaving(true)
    setNotesError('')
    setNotesNotice('')
    try {
      const saved = await window.api.setTerminalNotes(notesDraft, owner, expectedText, notesImport?.from)
      if (cached && noteDrafts.get(key) === cached) noteDrafts.delete(key)
      if (notesSnapshotRef.current && terminalNotesOwnerKey(notesSnapshotRef.current) === terminalNotesOwnerKey(saved)) {
        setNotesImport(null)
        applyNotes(saved)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (message.includes('目标说明有新修改')) setNotesError(conflict)
      else if (message.includes('远程补充说明已有更新') || message.includes('请重新导入补充说明')) {
        setNotesError(message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
      }
      else if (message.includes('补充说明不能超过 64 KiB')) setNotesError('关联到账号的补充说明不能超过 64 KiB。')
      else if (message.includes('补充说明正文无效')) setNotesError('补充说明正文包含无效字符。')
      else setNotesError('说明未保存，请确认当前项目或工作目录后重试。')
    } finally {
      setNotesSaving(false)
    }
  }, [applyNotes, notesDraft, notesImport, notesSaving])

  const retryNotesSync = async (): Promise<void> => {
    const owner = notesSnapshotRef.current
    if (owner?.accountLink !== 'pending') return
    const key = terminalNotesOwnerKey(owner)
    if (notesRetrying === key) return
    setNotesRetrying(key)
    setNotesError('')
    let message = ''
    try {
      const result = await window.api.retryTerminalNoteSync(owner)
      if (!result.ok && result.code !== 'conflict') message = result.message
    } catch {
      message = '补充说明同步失败，请重试。'
    } finally {
      setNotesRetrying(current => current === key ? null : current)
    }
    const current = notesSnapshotRef.current
    if (message && current?.accountLink === 'pending' && terminalNotesOwnerKey(current) === key) setNotesError(message)
  }

  const refreshNotesFromAccount = async (previewed?: AccountTerminalNoteImport): Promise<AccountTerminalNotesResult<null>> => {
    const source = notesSnapshotRef.current
    const changed = { ok: false, message: '当前项目、目录或关联说明已变化，请重新打开。' } as const
    if (!source?.accountNoteId || notesSaving || (previewed && source.accountNoteId !== previewed.id)) return changed
    setNotesSaving(true)
    setNotesError('')
    setNotesNotice('')
    const stillCurrent = (): boolean => {
      const current = notesSnapshotRef.current
      return current !== null && current.accountNoteId === source.accountNoteId &&
        terminalNotesOwnerKey(current) === terminalNotesOwnerKey(source)
    }
    try {
      const result = await window.api.refreshTerminalNote(source, previewed !== undefined, previewed)
      if (!stillCurrent()) return result.ok ? changed : result
      if (!result.ok) {
        if (!previewed) setNotesError(result.message)
        return result
      }
      noteDrafts.delete(terminalNotesOwnerKey(source))
      applyNotes(result.value)
      setNotesDraft(result.value.text)
      setNotesImport(null)
      setNotesNotice('已从账号刷新。')
      return { ok: true, value: null }
    } catch {
      const message = '刷新补充说明失败，请重试。'
      if (!previewed && stillCurrent()) setNotesError(message)
      return { ok: false, message }
    } finally { setNotesSaving(false) }
  }

  const unlinkNotes = async (): Promise<void> => {
    const source = notesSnapshotRef.current
    if (!source?.accountNoteId || notesSaving) return
    setNotesSaving(true)
    setNotesError('')
    setNotesNotice('')
    try {
      const result = await window.api.unlinkTerminalNote(source)
      const current = notesSnapshotRef.current
      if (!current || terminalNotesOwnerKey(current) !== terminalNotesOwnerKey(source)) return
      if (result.ok) {
        setNotesImport(null)
        setNotesNotice('已取消关联。')
      } else setNotesError(result.message)
    } catch {
      setNotesError('取消关联失败，请重试。')
    } finally { setNotesSaving(false) }
  }

  const openNotesAccount = (mode: 'upload' | 'import' | 'refresh'): void => {
    if (!notes || !canEditTerminalNotes(notes) || notesSaving) return
    if (mode === 'refresh' && !notes.accountNoteId) return
    setNotesNotice('')
    if (mode === 'upload') {
      if (notes.accountLink) return
      if (notesImport || notesDraft !== notes.text) {
        setNotesError('请先保存补充说明，再上传到账号。')
        return
      }
      if (!notes.text.trim()) {
        setNotesError('请先填写并保存补充说明。')
        return
      }
    }
    setNotesError('')
    setNotesAccountDialog({ mode, source: notes, draft: notesDraft })
  }
  const workspaceDialogContainer = appContainer?.closest<HTMLElement>('.workspace') ?? appContainer
  const notesDialogTargetMatches = Boolean(notes && notesAccountDialog &&
    terminalNotesOwnerKey(notes) === terminalNotesOwnerKey(notesAccountDialog.source) &&
    notes.text === notesAccountDialog.source.text && notesDraft === notesAccountDialog.draft &&
    (notesAccountDialog.mode !== 'refresh' || notes.accountNoteId === notesAccountDialog.source.accountNoteId))

  const clearPromptHighlights = useCallback((): void => {
    const registry = (CSS as unknown as { highlights?: { delete(name: string): boolean } }).highlights
    registry?.delete('prompt-search-match')
    registry?.delete('prompt-search-active')
    window.getSelection()?.removeAllRanges()
  }, [])

  // Each section starts with fresh find/copy state, including after a platform change.
  useEffect(() => {
    if (promptView === null) return
    setPromptSearchOpen(false)
    setPromptSearch('')
    setPromptCopied(false)
    promptMatchIndexRef.current = -1
    if (promptBodyRef.current) promptBodyRef.current.scrollTop = 0
    clearPromptHighlights()
    return () => {
      promptCopyGenerationRef.current += 1
      if (promptCopyTimerRef.current !== null) {
        window.clearTimeout(promptCopyTimerRef.current)
        promptCopyTimerRef.current = null
      }
      clearPromptHighlights()
    }
  }, [promptView, promptSource, clearPromptHighlights])

  const findInPrompt = useCallback((query: string, backwards: boolean): void => {
    const body = promptBodyRef.current
    const needle = query.trim().toLocaleLowerCase()
    if (!body || needle === '') {
      promptMatchIndexRef.current = -1
      clearPromptHighlights()
      return
    }

    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    const matches: Array<{ node: Text; range: Range }> = []
    while (walker.nextNode()) {
      const node = walker.currentNode as Text
      const haystack = node.data.toLocaleLowerCase()
      let from = 0
      while (from <= haystack.length - needle.length) {
        const start = haystack.indexOf(needle, from)
        if (start < 0) break
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + needle.length)
        matches.push({ node, range })
        from = start + Math.max(1, needle.length)
      }
    }

    if (matches.length === 0) {
      promptMatchIndexRef.current = -1
      clearPromptHighlights()
      return
    }

    const previous = promptMatchIndexRef.current
    const current = previous >= 0 && previous < matches.length ? previous : backwards ? 0 : -1
    const index = backwards
      ? current <= 0 ? matches.length - 1 : current - 1
      : (current + 1) % matches.length
    promptMatchIndexRef.current = index

    const registry = (CSS as unknown as { highlights?: { set(name: string, highlight: unknown): void } }).highlights
    const HighlightCtor = (window as typeof window & { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
    if (registry && HighlightCtor) {
      registry.set('prompt-search-match', new HighlightCtor(...matches.map((match) => match.range)))
      registry.set('prompt-search-active', new HighlightCtor(matches[index].range))
    } else {
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(matches[index].range)
    }

    matches[index].node.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [clearPromptHighlights])
  // Ctrl/Cmd+F opens the prompt's local find field; the dialog handles dismissal.
  useEffect(() => {
    if (!promptOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setPromptSearchOpen(true)
        return
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [promptOpen])

  const appContainerRef = useRef<HTMLDivElement | null>(null)
  const setAppContainerRef = useCallback((node: HTMLDivElement | null): void => {
    appContainerRef.current = node
    setAppContainer(node)
  }, [])
  const panelMotion = useCollapseMotion({
    collapsed: panelCollapsed,
    resetKey: `${sessionId}:${layout}`,
    containerRef: appContainerRef,
    axis: docked ? 'height' : 'width',
    trackIndex: docked ? (dual ? 1 : 2) : 1,
    sizeVar: '--panel-anim-size',
    expandedVar: '--panel-anim-expanded',
    dataAttr: 'data-panel-animating',
    collapsedSize: docked ? 34 : 46,
    measureExpanded: container => {
      if (docked) {
        const height = container.clientHeight
        const preferred = dockHeight || height * (dual ? 0.52 : 0.29)
        const max = Math.max(196, height - (dual ? 310 : 288))
        return Math.min(Math.max(preferred, 196), max)
      }
      const width = container.clientWidth
      const min = Math.min(320, width * 0.5)
      const max = Math.max(min, width - 360)
      return Math.min(Math.max(panelWidth, min), max)
    }
  })
  const showPanelChrome = !panelCollapsed || panelMotion.phase === 'collapsing'
  const collapsedBackgroundTaskCount = !showPanelChrome ? activeBackgroundTaskCount : 0
  const collapsedPanelLabel = (panelCollapsed ? '展开' : '折叠') + panelLabel
  const dockedShowToolsTitle = panelTabs.find(item => item.id === panelTab)?.title ?? '工具面板'
  const collapseButtonBadgeCount = !docked ? collapsedBackgroundTaskCount : 0

  // Capture the pointer on the separator so crossing the native page does not end a drag.
  const startResize = (event: ReactPointerEvent<HTMLDivElement>, kind: 'panel' | 'review' | 'pair'): void => {
    if (event.button !== 0) return
    event.preventDefault()
    if (kind === 'panel') panelMotion.cancel()
    const handle = event.currentTarget
    const parent = handle.parentElement!
    const width = parent.clientWidth
    const height = parent.clientHeight
    const available = parent.parentElement!.clientHeight
    const startX = event.clientX
    const startY = event.clientY
    const chatWidth = parent.parentElement!.clientWidth - width
    const mainWidth = toolboxPaneRef.current?.clientWidth ?? width / 2
    handle.setPointerCapture(event.pointerId)
    const move = (next: PointerEvent): void => {
      const dx = next.clientX - startX
      if (kind === 'review') {
        setReviewWidth(Math.max(280, Math.min(chatWidth - dx, chatWidth + width - 290)))
      } else if (kind === 'pair') {
        setPairWidth(Math.min(70, Math.max(30, (mainWidth + dx) * 100 / width)))
      } else if (docked) {
        const size = height + (dual ? 1 : -1) * (next.clientY - startY)
        setDockHeight(Math.max(196, Math.min(size, available - (dual ? 310 : 288))))
      } else {
        setPanelWidth(Math.min(Math.max(width - dx, PANEL_MIN_WIDTH), Math.max(PANEL_MIN_WIDTH, chatWidth + width - 360)))
      }
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('lostpointercapture', () => handle.removeEventListener('pointermove', move), { once: true })
  }

  const openSshMonitor = (): void => {
    if (!sshActive || ssh.status !== 'connected' || !ssh.hostId) return
    setMonitorHostId(ssh.hostId)
    setPanelTab('monitor')
  }

  const handleTerminalAction = (action: TerminalActionId): void => {
    switch (action) {
      case 'interrupt': void interruptTerminal(); break
      case 'reconnect': void reconnectTerminal(); break
      case 'reset': void resetTerminal(); break
      case 'close':
        if (web2termActive) void closeWeb2termTerminal()
        else void dismissSsh()
        break
      case 'local':
        if (sshActive) void dismissSsh()
        break
      case 'ssh': setSshDialogOpen(true); break
      case 'web2term': onOpenWeb2termConnection(terminalSwitchRef.current); break
      case 'directory':
        if (sshActive) setSshCwdEditing(true)
        else if (web2termActive) setCwdDraft(terminal?.cwd ?? '')
        else void pickDirectory()
        break
      case 'edit-directory': setCwdDraft(terminal?.cwd ?? ''); break
      case 'upload': void uploadSshFiles(); break
      case 'files': toggleSshFiles(); break
      case 'monitor': openSshMonitor(); break
    }
  }

  const gitCwd = sshActive ? sshCwd : (terminal?.cwd ?? '')
  const openTool = (kind: ToolKind): void => {
    tools.open(sessionId, kind, kind === 'git' ? gitCwd : undefined)
  }

  const browserControls = !isFocusView && !placeholderToggle
  const executionBar = <button type="button" className="workbench-execution" title={execution.title}
    aria-label={execution.title} onClick={focusOpenTerminal}>
    <WorkspaceIcon name="SquareTerminal" size={15} />
    <span className="workbench-execution__target">{execution.name}{mountedMulti ? ` · 共 ${mountedTerminals.terminals.length} 个 AI 终端` : ''}</span>
    {execution.status && execution.status !== execution.mode && <span className="workbench-execution__status">{execution.status}</span>}
    {execution.directory && <span className="workbench-execution__path"><bdi dir="ltr">{execution.directory}</bdi></span>}
    <span className="workbench-execution__mode" data-auto={execution.mode === '自动执行' || undefined}>{execution.mode}</span>
    <WorkspaceIcon name="Settings2" size={14} />
  </button>

  return (
    <div ref={setAppContainerRef} className={'app' + (panelCollapsed ? ' app--panel-collapsed' : '') + (isFocusView ? ' app--focus' : '')}
      style={{
        '--panel-width': `${panelWidth}px`, '--dock-height': dockHeight ? `${dockHeight}px` : undefined,
        '--review-chat-width': reviewWidth ? `${reviewWidth}px` : undefined, '--pair-width': `${pairWidth}%`
      } as CSSProperties}>
      <header className="topbar">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M3 12h18" />
              <path d="M12 3c2.6 2.6 3.9 5.7 3.9 9s-1.3 6.4-3.9 9c-2.6-2.6-3.9-5.7-3.9-9S9.4 5.6 12 3z" />
            </svg>
          </span>
        </div>

        <div className="toolbar">
          {browserControls && <>
          <button
            type="button"
            aria-label="后退"
            title={backBlock?.message ?? '后退'}
            aria-disabled={backBlock ? true : undefined}
            disabled={!embed.canGoBack}
            onClick={() => void runEmbedCommand('back')}
          >
            <WorkspaceIcon name="ArrowLeft" />
          </button>
          <button
            type="button"
            aria-label="前进"
            title={forwardBlock?.message ?? '前进'}
            aria-disabled={forwardBlock ? true : undefined}
            disabled={!embed.canGoForward}
            onClick={() => void runEmbedCommand('forward')}
          >
            <WorkspaceIcon name="ArrowRight" />
          </button>
          <button
            type="button"
            aria-label={embed.isLoading ? '停止加载' : '重新加载'}
            title={reloadBlock?.message ?? (embed.isLoading ? '停止加载' : '重新加载')}
            aria-disabled={reloadBlock ? true : undefined}
            onClick={() => void runEmbedCommand(embed.isLoading ? 'stop' : 'reload')}
          >
            <WorkspaceIcon name={embed.isLoading ? 'X' : 'RefreshCw'} />
          </button>
          <button type="button" aria-label="回到首页" aria-disabled={homeBlock ? true : undefined}
            title={homeBlock?.message ?? (activePlatformLabel ? `回到 ${chatTargetLabel} 首页` : '回到首页')}
            onClick={() => void openPlatformHome()}>
            <WorkspaceIcon name="House" />
          </button>
          <form className="address" onSubmit={submitAddress}>
            <input
              className="address__input"
              value={address}
              spellCheck={false}
              readOnly
              placeholder={onDot ? CHATGPT_DOT_HOME : activePlatform?.homeUrl ?? 'https://'}
              aria-label="地址"
              onChange={(event) => setAddress(event.target.value)}
              onFocus={() => setEditing(true)}
              onBlur={() => setEditing(false)}
            />
          </form>
          </>}

          {remoteRipgrepRetry ? <button type="button" className="remote-rg-retry"
            title="处理网页草稿、登录或终端设置后，点击重新打开安装提示"
            onClick={() => setRemoteRipgrepDeferred(null)}>重试安装 rg</button> : null}
          <div className="model-picker">
            <button
              type="button"
              className="model-picker__trigger"
              aria-label={`切换对话平台，当前 ${chatTargetLabel}`}
              aria-haspopup="menu"
              disabled={switchingPlatform || platformId === ''}
              aria-disabled={platformBlock ? true : undefined}
              title={platformBlock?.message ?? (taskRunning && canSwitchDuringTask ? '切换模型将中断当前 computer use 任务' : '切换对话平台')}
              onClick={(event) => {
                if (platformBlock) {
                  showOperationBlock(platformBlock, platformBlock.reason, 'switch-platform')
                  return
                }
                const anchor = event.currentTarget
                const scope = operationScope
                const rect = anchor.getBoundingClientRect()
                void window.api.showModelMenu(platformId, { x: Math.round(rect.left), y: Math.round(rect.bottom) }).then((next) => {
                  if (!next || next === platformId || !anchor.isConnected || operationContext.current.scope !== scope) return
                  void switchPlatform(next)
                }).catch(() => {
                  if (anchor.isConnected && operationContext.current.scope === scope) {
                    showOperationBlock({ message: '未能切换模型平台，请稍后再试。', action: null })
                  }
                })
              }}
            >
              <span>{activePlatformLabel || '模型'}</span>
              <svg viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" /></svg>
            </button>
          </div>
          {platformId === 'chatgpt' ? (
            <button
              type="button"
              className="toolbar__dot-toggle"
              aria-pressed={onDot}
              aria-disabled={dotSwitchBlock ? true : undefined}
              disabled={switchingPlatform || embed.isLoading}
              title={dotSwitchBlock?.message ?? dotSwitchLabel}
              onClick={() => void pageAction(dotSwitchLabel, () => window.api.navigateEmbed(onDot ? CHATGPT_ORIGIN : CHATGPT_DOT_HOME))}
            >
              Dot
            </button>
          ) : null}

          {browserControls && chatGptSidebarHint ? (
            <span className="toolbar__sidebar-shortcut" title={chatGptSidebarHint}>
              网页侧栏 <kbd>{chatGptSidebarShortcut}</kbd>
            </span>
          ) : null}
          <div className="chat-view-switch" role="tablist" aria-label="聊天视图"
            onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
                (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
              event.preventDefault()
              buttons[next]?.focus()
              buttons[next]?.click()
            }}>
            {([{ id: 'focus', label: '对话' }, { id: 'original', label: '原始网页' }, { id: 'local', label: '摘要' }] as const).map(view =>
              <button key={view.id} id={'chat-view-tab-' + view.id} type="button" role="tab"
                aria-selected={view.id === (isFocusView ? 'focus' : placeholderToggle ? 'local' : 'original')}
                tabIndex={view.id === (isFocusView ? 'focus' : placeholderToggle ? 'local' : 'original') ? 0 : -1}
                aria-controls="chat-view-panel" disabled={view.id === 'focus' && !supportsFocusView(platformId)}
                title={view.id === 'focus' && !supportsFocusView(platformId)
                  ? `专注对话当前支持 ${focusPlatformLabels()}`
                  : (view.id === 'original' ? chatGptSidebarHint : undefined) ?? view.label}
                onClick={() => selectChatView(view.id)}>{view.label}</button>)}
          </div>
        </div>
        {isFocusView && <div className="focus-chat workbench-model-host" data-theme={theme} ref={setModelHost} />}
      </header>

      <main className="stage">
        <div className={showGoogleSignInNotice ? 'stage__sign-in-notice' : undefined}>
          <p className="stage__sign-in-status" role="status">
            {showGoogleSignInNotice ? <>
              <strong>Google 登录受限。</strong>
              如果重试几次仍被拒，退出并重新打开 Web2Term 后再试。
            </> : null}
          </p>
          {showGoogleSignInNotice ? (
            <button type="button" className="stage__sign-in-retry" aria-disabled={retryLoginBlock ? true : undefined}
              title={retryLoginBlock?.message} onClick={() => void openPlatformHome('重新登录')}>
              重新登录
            </button>
          ) : null}
        </div>
        <OperationBlockNotice placement="stage" notice={scopedNotice(stageOperationNotice)}
          onDismiss={dismissStageOperation} onAction={operationNoticeAction} />
        {showHumanVerificationNotice && humanVerification ? (
          <div className="stage__usage-limit-notice stage__human-verification-notice" role="alert">
            <div className="stage__usage-limit-text">
              <strong>{humanVerificationSummary}</strong>
              <span className="stage__usage-limit-detail" title={humanVerification.message}>{humanVerification.message}</span>
            </div>
            <div className="stage__usage-limit-actions">
              <button type="button" className="stage__usage-limit-dismiss"
                onClick={() => setDismissedHumanVerificationKey(humanVerificationKey)}>
                收起
              </button>
            </div>
          </div>
        ) : null}
        {showUsageLimitNotice && usageLimit ? (
          <div className="stage__usage-limit-notice" role="alert">
            <div className="stage__usage-limit-text">
              <strong>{usageLimitSummary}</strong>
              <span className="stage__usage-limit-detail" title={usageLimit.message}>{usageLimit.message}</span>
            </div>
            <div className="stage__usage-limit-actions">
              {supportsPlatformAccounts(platformId) ? (
                accountHasQuota(currentPlatformAccount) ? (
                  <button type="button" className="stage__sign-in-retry"
                    onClick={() => { void setPlatformAccountQuota(accountId, false).catch(error => {
                      showOperationBlock({ message: `标记无额度失败：${error instanceof Error ? error.message : String(error)}`, action: null })
                    }) }}>
                    标记无额度
                  </button>
                ) : (
                  <span className="stage__usage-limit-tag">已标为无额度</span>
                )
              ) : null}
              <button type="button" className="stage__usage-limit-dismiss"
                onClick={() => setDismissedUsageLimitKey(usageLimitKey)}>
                收起
              </button>
            </div>
          </div>
        ) : null}
        {/*
          The main process sizes the native chatgpt.com view to cover this box
          exactly, so nothing may overlap it — a native view always paints above
          the DOM and cannot be rounded or z-ordered.
        */}
        <div className="stage__slot" ref={slotRef} id="chat-view-panel" role="tabpanel"
          aria-labelledby={'chat-view-tab-' + (isFocusView ? 'focus' : placeholderToggle ? 'local' : 'original')}>
          {showFocusView ? (
            <div className={'stage__view' + (isFocusView ? '' : ' stage__view--leaving')}>
            <FocusChatView key={accountScope ? transcriptScrollKey + ':' + accountScope : transcriptScrollKey}
              modelHost={modelHost} executionBar={executionBar}
              owner={focusOwner} theme={theme} viewConversationId={embed.viewConversationId ?? conversationId}
              dotChat={onDot}
              visible={isFocusView && chatSurfaceVisible} messages={transcriptConversationId === conversationId ? conversationMessages : EMPTY_MESSAGES}
              messagesReady={transcriptConversationId === conversationId && conversationMessagesReady}
              dialogContainer={workspaceDialogContainer}
              needsAnswer={!!pendingQuestion}
              taskRunning={taskRunning}
              projectRulesHasProject={Boolean(project?.id)}
              projectRulesLinked={Boolean(notes?.accountNoteId)}
              projectRulesDirectory={project?.directory}
              projectRulesDraftDirty={Boolean(notesImport || (notes && notesDraft !== notes.text))}
              reviewLocal={!sshActive && !web2termActive}
              accountIds={accountIds}
              platformAccounts={platformAccounts}
              onAccountSelect={selectPlatformAccount}
              onAccountAdd={addPlatformAccount}
              onAccountRemove={removePlatformAccount}
              onAccountSetQuota={setPlatformAccountQuota}
              newChatDisabled={embed.isLoading || switchingPlatform}
              taskPaused={runtimeBlocks.paused}
              onNewChat={startFocusConversation}
              onQuestion={focusQuestion}
              onOperationNoticeAction={operationNoticeAction}
              onOperationBlocked={showOperationBlock}
              onOperationUnblocked={clearFocusOperationBlock}
              onOriginal={focusOriginal}
              onOpenTerminal={focusOpenTerminal}
              onSkillSettings={(skill, trigger) => { skillSettingsTriggerRef.current = trigger; setToolsSkill(skill); setToolsOpen(true) }}
              onRun={runExecution} onSkip={skipExecution}
              onPreviewImage={openImagePreview}
              renderAttachment={focusAttachment} />
            </div>
          ) : null}
          {showLocalView ? (
            <div className={'stage__alternate-card' + (placeholderToggle ? '' : ' stage__alternate-card--leaving')} aria-label="会话摘要视图">
              <ConversationTranscript key={transcriptScrollKey}
                scrollKey={conversationScrollKey(sessionId, platformId, localOnlyConversationId ?? embed.viewConversationId ?? conversationId)} ready={conversationMessagesReady}>
                {localOnlyConversationId ? <p className="focus-chat__notice" role="status">临时对话已无法在网页中打开，可查看本地记录。</p> : null}
                {!conversationMessagesReady ? (
                  <div className="conversation-transcript__empty">正在加载对话记录…</div>
                ) : conversationMessages.length === 0 ? (
                  <div className="conversation-transcript__empty">暂无对话记录</div>
                ) : (
                  conversationMessages.map((message) => (
                    <article
                      key={message.id}
                      data-message-id={message.id}
                      className={`conversation-message conversation-message--${message.role}`}
                    >
                      <div className="conversation-message__avatar" aria-hidden="true">
                        {message.role === 'user' ? (
                          settings?.userAvatarDataUrl ? (
                            <img className="conversation-message__user-icon" src={settings.userAvatarDataUrl} alt="" style={{ objectPosition: `${settings.userAvatarPositionX}% ${settings.userAvatarPositionY}%` }} />
                          ) : (
                            <svg viewBox="0 0 24 24">
                              <circle cx="12" cy="8" r="4" fill="currentColor" />
                              <path d="M4.5 20c.7-4.1 3.2-6.2 7.5-6.2s6.8 2.1 7.5 6.2" fill="currentColor" />
                            </svg>
                          )
                        ) : (
                          <img className="conversation-message__assistant-icon" src={brandIcon} alt="" />
                        )}
                      </div>
                      <div className="conversation-message__content">
                        <div className="conversation-message__meta">
                          <time className="conversation-message__time" dateTime={new Date(message.createdAt).toISOString()}>
                            {formatTime(message.createdAt)}
                          </time>
                        </div>
                        <div className="conversation-message__body">
                          {message.attachments.length > 0 ? (
                            <div className="conversation-message__attachments">
                              {message.attachments.map((attachment) => (
                                <ConversationAttachmentImage key={attachment.id} attachment={attachment} onPreview={openImagePreview} />
                              ))}
                            </div>
                          ) : null}
                          {message.content.trim() !== '' ? (
                            <MDEditor.Markdown source={message.content} wrapperElement={{ 'data-color-mode': theme }} />
                          ) : null}
                        </div>
                      </div>
                    </article>
                  ))
                )}
              </ConversationTranscript>
            </div>
          ) : null}
          {!showFocusView && !showLocalView && embedSnapshot && !nativeEmbedVisible ? (
            <img className="stage__snapshot" src={embedSnapshot} alt="" aria-hidden="true" draggable={false} />
          ) : !showFocusView && !showLocalView && (showGoogleSignInNotice || embed.isLoading) ? (
            <div className="stage__hint">
              {showGoogleSignInNotice ? (
                <p className="stage__hint-title">Google 登录页暂未显示</p>
              ) : (
                <>
                  <p className="stage__hint-title">正在加载 {activePlatformHost || '站点'} …</p>
                  <p className="stage__hint-sub">
                    若长时间空白，通常是 Cloudflare 人机校验或该网络无法访问 {activePlatformHost || '该站点'}。
                  </p>
                </>
              )}
            </div>
          ) : null}
        </div>
      </main>

      {layout === 'review' && <section className="workbench-review" aria-label="代码审查">
        <div className="workbench-divider" role="separator" aria-orientation="vertical" aria-label="调整审查区宽度"
          onPointerDown={event => startResize(event, 'review')} />
        {web2termActive ? <p>设备终端暂不支持 Git 视图。</p>
          : !gitCwd || !ssh || (sshActive && ssh.status !== 'connected') ? <p>等待终端连接和工作目录…</p>
          : <ToolSurfaceContext.Provider value={{ sessionId, active: true, visible: chatSurfaceVisible, minimize: () => onLayout('split') }}>
            <GitDialog key={`${sshActive ? ssh.hostId : 'local'}:${gitCwd}`} open inline cwd={gitCwd} theme={theme} onClose={() => onLayout('split')} />
          </ToolSurfaceContext.Provider>}
      </section>}

      <aside ref={panelRef} className={panelCollapsed ? 'panel panel--collapsed' : 'panel'} data-paired={pairing && showPanelChrome || undefined}>
        {pairing && !panelCollapsed && panelMotion.phase === null && <div className="workbench-divider" role="separator" aria-orientation="vertical"
          aria-label="调整双终端宽度" onPointerDown={event => startResize(event, 'pair')} />}
        {panelCollapsed || panelMotion.phase !== null ? null : (
          <div
            className="panel__resizer"
            role="separator"
            aria-orientation={docked ? 'horizontal' : 'vertical'}
            aria-label={docked ? '调整工具面板高度' : '调整侧栏宽度'}
            onPointerDown={event => startResize(event, 'panel')}
          />
        )}
        <div className="panel__collapse-head">
          {docked && !showPanelChrome && <button type="button" className="workbench-show-tools"
            title={collapsedBackgroundTaskCount > 0 ? `${dockedShowToolsTitle} · ${collapsedBackgroundTaskCount} 个后台任务运行中` : undefined}
            aria-label={collapsedBackgroundTaskCount > 0 ? `${dockedShowToolsTitle}，${collapsedBackgroundTaskCount} 个后台任务运行中` : undefined}
            onClick={() => setPanelCollapsed(false)}>
            <WorkspaceIcon name="SquareTerminal" />{dockedShowToolsTitle}
            {collapsedBackgroundTaskCount > 0 ? <span className="panel-badge" aria-hidden="true">{formatPanelBadgeCount(collapsedBackgroundTaskCount)}</span> : null}
          </button>}
          {!showPanelChrome ? null : (
            <PanelTabs
              items={panelTabs}
              active={panelTab}
              containerRef={panelRef}
              visible={chatSurfaceVisible}
              open={panelTabListOpen}
              onOpenChange={open => { setPanelTabListOpen(open); if (open) setPanelAddMenuOpen(false) }}
              onSelect={id => { setPanelTab(id) }}
              onClose={closePanelTab}
            />
          )}
          {!showPanelChrome ? null : (
            <PanelAddMenu
              containerRef={panelRef}
              visible={chatSurfaceVisible}
              open={panelAddMenuOpen}
              questionChatAvailable={supportsSelectionQuestion(platformId)}
              terminalBlock={extraBlocked}
              sshConnected={sshActive && ssh.status === 'connected'}
              backgroundTaskCount={backgroundTasksOpen ? 0 : activeBackgroundTaskCount}
              onOpenChange={open => { setPanelAddMenuOpen(open); if (open) setPanelTabListOpen(false) }}
              onAdd={item => {
                if (item === 'mounted-local') void addLocalMountedTerminal()
                else if (item === 'mounted-ssh') {
                  setSshDialogMode('mount')
                  setSshDialogOpen(true)
                  void window.api.listSshHosts().then(setSshHosts).catch(() => {})
                } else if (item === 'mounted-web2term') {
                  setMountWeb2termOpen(true)
                  void refreshMountWeb2termAuth()
                } else if (item === 'monitor') openSshMonitor()
                else if (item === 'background') {
                  setBackgroundTasksOpen(true)
                  setPanelCollapsed(false)
                  setPanelTab('background')
                } else if (item === 'scheduled') {
                  setScheduledTasksOpen(true)
                  setPanelCollapsed(false)
                  setPanelTab('scheduled')
                } else if (item === 'github') {
                  setGithubRepositoriesOpen(true)
                  setPanelCollapsed(false)
                  setPanelTab('github')
                } else if (item === 'question') {
                  void createSideChat()
                } else void addExtraTerminal()
              }}
            />
          )}
          <button
            type="button"
            className="panel__sync panel__collapse-button"
            title={collapseButtonBadgeCount > 0 ? `${collapsedPanelLabel} · ${collapseButtonBadgeCount} 个后台任务运行中` : collapsedPanelLabel}
            aria-label={collapseButtonBadgeCount > 0 ? `${collapsedPanelLabel}，${collapseButtonBadgeCount} 个后台任务运行中` : collapsedPanelLabel}
            onClick={() => {
              setPanelCollapsed((value) => !value)
              setPanelAddMenuOpen(false)
              setPanelTabListOpen(false)
            }}
          >
            <WorkspaceIcon name={docked ? (panelCollapsed !== dual ? 'ChevronUp' : 'ChevronDown') : 'PanelRight'} />
            {collapseButtonBadgeCount > 0 ? <span className="panel-badge panel-badge--corner" aria-hidden="true">{formatPanelBadgeCount(collapseButtonBadgeCount)}</span> : null}
          </button>
        </div>
        {extraError && (!pairing || paired) && showPanelChrome && <p className="terminal-actions__error" role="alert">{extraError}</p>}
        <div className="panel__view panel__view--control" hidden={panelTab !== 'control'}>
        <div className="terminal-controls">
          <div className="terminal__row">
            <span className="terminal__label">终端模式</span>
            <span className={interceptor?.installed ? 'terminal__dot' : 'terminal__dot terminal__dot--wait'} />
            <span className="terminal__hint terminal__hint--inline">
              {interceptor === null
                ? '读取中…'
                : interceptor.enabled
                  ? interceptor.installed
                    ? '执行命令'
                    : '等待页面'
                  : '普通对话'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={interceptor?.enabled ?? false}
              aria-label="终端模式"
              disabled={!interceptor}
              className={interceptor?.enabled ? 'switch switch--on' : 'switch'}
              onClick={() => void toggleInterceptor()}
            >
              <span className="switch__knob" />
            </button>
          </div>

          <div className="terminal__row terminal__row--toggle">
            <span className="terminal__label">提示词注入</span>
            <span className="terminal__hint terminal__hint--inline">
              {savingPromptInjection
                ? '保存中…'
                : interceptor === null
                  ? '读取中…'
                  : interceptor.promptInjectionEnabled
                    ? '自动注入'
                    : '停止注入'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={interceptor?.promptInjectionEnabled ?? false}
              aria-label="提示词注入"
              disabled={!interceptor || savingPromptInjection}
              className={interceptor?.promptInjectionEnabled ? 'switch switch--on' : 'switch'}
              title="控制当前会话是否追加系统提示词和工具提示词"
              onClick={() => void togglePromptInjection()}
            >
              <span className="switch__knob" />
            </button>
          </div>
          {promptInjectionError ? <p className="terminal__hint" role="alert">{promptInjectionError}</p> : null}

          <div className="mode" role="radiogroup" aria-label="执行模式">
            <button
              type="button"
              role="radio"
              aria-checked={automation !== null && !isAuto}
              className={automation !== null && !isAuto ? 'mode__item mode__item--on' : 'mode__item'}
              disabled={!automation}
              onClick={() => void setMode('manual')}
            >
              手动确认
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={isAuto === true}
              className={isAuto ? 'mode__item mode__item--on' : 'mode__item'}
              disabled={!automation}
              onClick={() => void setMode('auto')}
            >
              自动执行
            </button>
          </div>

          <p className="terminal__hint">
            {automation === null
              ? '正在读取设置…'
              : isAuto
                ? null
                : '命令等待确认，执行结果自动回传。'}
          </p>

          <div className="terminal__row terminal__row--gap">
            <button
              type="button"
              className={automation?.paused ? 'btn btn--danger' : 'btn'}
              disabled={!automation}
              title={automation?.paused ? '恢复自动执行：继续把待执行命令下发给终端并自动运行' : '暂停自动执行：保留当前任务进度，暂时停止下发命令和自动运行，可随时恢复'}
              onClick={() => void togglePaused()}
            >
              {automation?.paused ? '已暂停 · 恢复' : '暂停'}
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={!canEndTask}
              title={canEndTask ? `停止 ${activePlatformLabel || '模型'} 生成、computer use、终端命令和自动回传；后台进程保持独立运行` : '当前没有正在运行的任务'}
              onClick={() => void endTask()}
            >
              结束任务
            </button>
            <button
              type="button"
              className="btn"
              disabled={!conversationId || recentCommandRunning !== null}
              aria-disabled={recentCommandBlock ? true : undefined}
              ref={recentCommandTriggerRef}
              aria-expanded={recentCommandOpen}
              aria-haspopup="dialog"
              aria-controls={recentCommandOpen ? `recent-command-picker-${sessionId}` : undefined}
              title={recentCommandBlock?.message ?? '查看最近三条指令，重跑命令、重新读取文件或复制工具指令'}
              onClick={() => {
                if (recentCommandBlock) showControlOperation(recentCommandBlock)
                else void openRecentCommands()
              }}
            >
              重新执行指令
            </button>
          </div>

          <OperationBlockNotice placement="control" notice={scopedNotice(controlOperationNotice)}
            onDismiss={dismissControlOperation} onAction={operationNoticeAction} />

          {recentCommandOpen && panelTab === 'control' && !panelCollapsed ? (
            <AppPopover
              id={`recent-command-picker-${sessionId}`}
              className="recent-command-picker"
              aria-label="选择历史指令"
              anchor={recentCommandTriggerRef.current}
              containerRef={panelRef}
              onClose={() => setRecentCommandOpen(false)}>
              <div className="recent-command-picker__header">
                <div>
                  <strong>选择历史指令</strong>
                  <p>最近三条，可按条目重跑、重新提问或复制。</p>
                </div>
                <button type="button" className="recent-command-picker__close" aria-label="关闭选择区域" onClick={() => setRecentCommandOpen(false)}>×</button>
              </div>
              {recentCommandLoading ? (
                <p className="recent-command-picker__empty">正在读取历史指令…</p>
              ) : recentCommands.length === 0 ? (
                <p className="recent-command-picker__empty">当前对话暂无已保存的指令。</p>
              ) : (
                <div className="recent-command-picker__list">
                  {recentCommands.map((item, index) => {
                    const category = recentCommandCategory(item.payloadJson)
                    const question = category === 'question'
                    const fileRead = item.tool === 'read_files'
                    const copyOnly = !!item.tool && !fileRead
                    const label = item.tool === 'read_files' ? '文件读取' : item.tool ? FOCUS_TOOL_LABELS[item.tool] : question ? '问题' : category === 'background' ? '后台任务' : ''
                    const terminalModeOff = !question && !copyOnly && !interceptor?.enabled
                    const action = copyOnly ? (recentCommandCopied === item.messageId ? '已复制' : '复制指令')
                      : question ? (recentCommandRunning === item.messageId ? '正在打开问题…' : '重新提问')
                        : fileRead ? (recentCommandRunning === item.messageId ? '正在启动读取…' : '重新读取并回传')
                          : recentCommandRunning === item.messageId ? '正在启动执行…' : '执行此指令'
                    return <div className="recent-command-picker__item" key={item.messageId}>
                      <div className="recent-command-picker__meta">
                        <strong>第 {index + 1} 条{label ? ' · ' + label : ''}{index === 0 ? ' · 最新' : ''}</strong>
                        <time>{new Date(item.createdAt).toLocaleString('zh-CN')}</time>
                      </div>
                      <pre className="recent-command-picker__json">{item.payloadJson}</pre>
                      <button
                        type="button"
                        className="btn btn--primary recent-command-picker__send"
                        disabled={recentCommandRunning !== null || terminalModeOff}
                        title={terminalModeOff ? '请先开启终端模式' : fileRead ? '按原请求的主机和目录重新读取文件，并向当前对话回传附件' : undefined}
                        onClick={() => { if (copyOnly) void copyRecentCommand(item); else void runRecentCommand(item.messageId) }}
                      >
                        {action}
                      </button>
                    </div>
                  })}
                </div>
              )}
              {recentCommandError ? <p className="recent-command-picker__error" role="alert">{recentCommandError}</p> : null}
            </AppPopover>
          ) : null}

          <div className="terminal__stats">
            <span className="terminal__count">已注入 {interceptor?.injectedCount ?? 0} 次</span>
            {waiting.length > 0 ? (
              <span className="terminal__count terminal__count--warn">{waiting.length} 条待处理</span>
            ) : null}
            {interceptor?.taskStartedAt != null ? (
              <span className="terminal__count terminal__count--time">
                任务耗时 {formatDuration((interceptor.taskFinishedAt ?? durationNow) - interceptor.taskStartedAt)}
              </span>
            ) : null}
          </div>

          {taskStopError ? <p className="autonomous-task-summary__error" role="alert">{taskStopError}</p> : null}
          {interceptor?.taskError ? <p className="autonomous-task-summary__error" role="alert">{interceptor.taskError}</p> : null}
          {currentGoal ? (
            <p className="terminal__last" title={currentGoal}>
              <strong>当前目标</strong>{currentGoal}
            </p>
          ) : null}

          <div className="terminal__details">
            <button
              type="button"
              className="terminal__prompt-link"
              aria-haspopup="dialog"
              onClick={event => { promptTriggerRef.current = event.currentTarget; setPromptView('base') }}
            >
              <WorkspaceIcon name="FileText" size={15} />系统提示词
            </button>
            <button
              type="button"
              className="terminal__prompt-link"
              aria-haspopup="dialog"
              ref={toolsTriggerRef}
              onClick={() => { setToolsSkill(null); setToolsOpen(true) }}
            >
              <WorkspaceIcon name="Settings2" size={15} />工具提示词
            </button>
          </div>
        </div>

        <TerminalNotesPanel
          theme={theme}
          notes={notes}
          projectName={notes?.projectId === project?.id ? project?.name : undefined}
          accountStatus={accountStatus}
          accountTrigger={notesAccountTrigger}
          panelRef={panelRef}
          value={notesDraft}
          saving={notesSaving}
          importStaged={notesImport !== null}
          retrying={notes !== null && terminalNotesOwnerKey(notes) === notesRetrying}
          error={notesError}
          notice={notesNotice}
          conflict={!!activeDraft && activeDraft.baseline !== notes?.text}
          onMerge={() => {
            if (!notes || !activeDraft || notes !== notesSnapshotRef.current) return
            const key = terminalNotesOwnerKey(notes)
            noteDrafts.set(key, { ...activeDraft, baseline: notes.text })
            if (notesImport) setNotesImport({ ...notesImport, expectedText: notes.text })
            setNotesError('')
            setNotesNotice('已确认新版。保存前请核对合并后的草稿。')
          }}
          onChange={text => {
            if (notes) editNote(terminalNotesOwnerKey(notes), notes.text, text, notesImport?.from)
            setNotesDraft(text)
          }}
          onRestore={() => {
            if (notes) noteDrafts.delete(terminalNotesOwnerKey(notes))
            setNotesImport(null)
            setNotesDraft(notes?.text ?? '')
            setNotesError('')
            setNotesNotice('')
          }}
          onSave={() => void saveNotes()}
          onUpload={() => openNotesAccount('upload')}
          onImport={() => openNotesAccount('import')}
          onSignIn={() => onOpenLogin(notesAccountTrigger.current)}
          onRetrySync={() => void retryNotesSync()}
          onUnlink={() => void unlinkNotes()}
          onRefresh={review => { if (review) openNotesAccount('refresh'); else void refreshNotesFromAccount() }}
        />
        {notesAccountDialog && workspaceDialogContainer ? <AccountTerminalNotesDialog
          mode={notesAccountDialog.mode}
          source={notesAccountDialog.source}
          projectName={notesAccountDialog.source.projectId === project?.id ? project?.name : undefined}
          draft={notesAccountDialog.draft}
          current={notesDialogTargetMatches}
          container={workspaceDialogContainer}
          trigger={notesAccountTrigger}
          onClose={() => setNotesAccountDialog(null)}
          onUploaded={() => { setNotesAccountDialog(null); setNotesNotice('已上传并关联到账号。') }}
          onRefresh={refreshNotesFromAccount}
          onImport={(content, from) => {
            const current = notesSnapshotRef.current
            if (!notesDialogTargetMatches || !current ||
              terminalNotesOwnerKey(current) !== terminalNotesOwnerKey(notesAccountDialog.source) ||
              current.text !== notesAccountDialog.source.text) return
            setNotesImport({ expectedText: current.text, from })
            editNote(terminalNotesOwnerKey(current), current.text, content, from)
            setNotesDraft(content)
            setNotesAccountDialog(null)
            setNotesNotice('已导入到草稿。保存后将关联并同步到所选账号说明。')
          }}
        /> : null}
        </div>

        <div className="panel__view" hidden={panelTab !== 'toolbox'}>
          <ToolboxPanel gitDisabled={web2termActive} gitCwd={gitCwd} onOpen={openTool} />
        </div>

        {questionChatOpen || questionChat ? (
          <div className="panel__view" hidden={!questionChatOpen || panelTab !== 'question'}>
            {/* Native chat would otherwise paint over either header popup. */}
            {questionChat ? <QuestionChatPanel key={questionChat.id} sessionId={sessionId} state={questionChat} visible={questionChatOpen && panelTab === 'question' && !panelCollapsed && chatSurfaceVisible && !panelAddMenuOpen && !panelTabListOpen} /> : (
              <section className="question-chat-sidebar question-chat-sidebar--empty" aria-label="侧边聊天">
                <strong>{questionChatCreateError ? '侧边聊天暂未打开' : '正在新建侧边聊天…'}</strong>
                {questionChatCreateError ? <>
                  <p role="alert">{questionChatCreateError}</p>
                  <button type="button" disabled={questionChatCreating} onClick={() => void createSideChat()}>重试</button>
                </> : <p>正在打开新的 {activePlatformLabel || 'AI'} 聊天。</p>}
              </section>
            )}
          </div>
        ) : null}

        {monitorOpen ? <SshTaskManager key={ssh.connectionId} sessionId={sessionId} hostId={ssh.hostId} connectionId={ssh.connectionId}
          name={ssh.name} target={ssh.target} status={ssh.status}
          visible={panelTab === 'monitor' && !panelCollapsed && windowVisible && chatSurfaceVisible} /> : null}
        {backgroundTasksOpen ? <BackgroundTasksPane sessionId={sessionId} visible={panelTab === 'background' && !panelCollapsed} /> : null}
        {scheduledTasksOpen ? <ScheduledTasksPane owner={focusOwner} visible={panelTab === 'scheduled' && !panelCollapsed} /> : null}

        {githubRepositoriesOpen ? <GithubRepositoriesPane visible={panelTab === 'github' && !panelCollapsed}
          owner={focusOwner} taskRunning={taskRunning} commandRecovery={interceptor?.commandRecovery}
          loginDisabledReason={remoteTerminal ? '请先将当前终端切回本机'
            : switchingPlatform || embed.isLoading ? '等待当前 AI 页面加载完成'
              : !interceptor?.installed || !interceptor.enabled || !interceptor.promptInjectionEnabled ? '请先启用当前对话的终端模式和提示词注入'
                : taskRunning ? '请等待当前 AI 任务结束后再登录' : null} /> : null}

        {(extraTerminals ?? []).map((item) => {
          const visible = !panelCollapsed && (pairing ? paired?.id === item.id : panelTab === `extra:${item.id}`)
          const sameSshHost = item.sshHostId === ssh?.hostId
          return item.transport === 'ssh'
            ? <ExtraSshTerminalPane
                key={item.id}
                sessionId={sessionId}
                terminal={item}
                visible={visible}
                actionsVisible={visible && chatSurfaceVisible}
                directoryAvailable={sameSshHost && ssh?.status === 'connected'}
                target={sameSshHost ? ssh?.target : undefined}
                onClose={() => void closeExtraTerminal(item.id)}
              />
            : <ExtraTerminalPane key={item.id} sessionId={sessionId} terminal={item} visible={visible} />
        })}

      {pairing && !paired && !panelCollapsed && <div className="workbench-pair-empty">
        <WorkspaceIcon name="Columns2" size={26} />
        <span>附加终端 · 仅手动</span>
        {(extraBlocked || extraError) && <span role="alert">{extraBlocked || extraError}</span>}
        {extraTerminals === null ? !extraError && <span>正在读取终端…</span> : <button type="button" disabled={creatingExtra || !!extraBlocked} onClick={() => void addExtraTerminal()}>
          <WorkspaceIcon name="Plus" />{creatingExtra ? '正在创建…' : '新建附加终端'}</button>}
      </div>}
      <section ref={toolboxPaneRef} className="terminal-pane panel__view" data-main-terminal={dual || undefined} hidden={panelTab !== 'terminal' && !pairing} aria-label="AI终端">
        {mountedMulti ? (
          <div className="ai-terminal-switcher" role="tablist" aria-label="已挂载 AI 终端">
            {mountedTerminals.terminals.map((item) => {
              const selected = effectiveAiTerminalId === item.id
              const pendingCount = waitingCountByTerminal.get(item.id) ?? 0
              const dotTone = item.running ? 'running' : item.status
              const displayLabel = item.label || (item.isPrimary
                ? (sshActive ? ssh.name || 'SSH' : web2termActive ? terminal?.transport?.deviceName || '设备' : '本机')
                : item.id)
              const titleParts = [`${item.id} · ${displayLabel}`]
              if (item.target && item.target !== displayLabel) titleParts.push(item.target)
              if (item.running) titleParts.push('执行中')
              if (pendingCount > 0) titleParts.push(`${pendingCount} 条待处理`)
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  title={titleParts.join(' · ')}
                  className={`ai-terminal-switcher__item${selected ? ' ai-terminal-switcher__item--active' : ''}`}
                  onClick={() => setActiveAiTerminalId(item.id)}
                >
                  <span className={`ai-terminal-switcher__dot ai-terminal-switcher__dot--${dotTone}`} aria-hidden="true" />
                  <span className="ai-terminal-switcher__label">{item.id} · {displayLabel}</span>
                  {pendingCount > 0 ? (
                    <span className="ai-terminal-switcher__badge" aria-label={`${pendingCount} 条待处理`}>
                      {pendingCount > 99 ? '99+' : pendingCount}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        ) : null}
        <div className="ai-terminal-body" hidden={effectiveAiTerminalId !== PRIMARY_TERMINAL_ID}>
        <div className="terminal-pane__meta">
          <div className="terminal-pane__location">
            {(() => {
              const primaryBadge = mountedMulti ? (
                <span className="mounted-terminal-badge" title="当前对话的主终端 t1">t1 · AI</span>
              ) : null
              const primaryTrailing = mountedMulti && primaryMounted ? (
                <>
                  <span className={`mounted-terminal-status mounted-terminal-status--${primaryMounted.status}`}>
                    {MOUNTED_STATUS_LABELS[primaryMounted.status]}
                  </span>
                  {primaryMounted.running ? <span className="badge">执行中</span> : null}
                </>
              ) : null
              if (sshActive) {
                return (
                  <SshTerminalLocation
                    name={ssh.name || 'SSH'}
                    target={ssh.target}
                    cwd={sshCwd}
                    ptyCwd={ssh.ptyCwd}
                    message={ssh.message}
                    connected={ssh.status === 'connected'}
                    canEdit={ssh.status === 'connected'}
                    editing={sshCwdEditing}
                    badge={primaryBadge}
                    trailing={primaryTrailing}
                    onEdit={setSshCwdEditing}
                    onPick={(path) => void applyCwd(path)}
                  />
                )
              }
              const idLabel = (
                <span className="terminal-pane__id" title={web2termActive
                  ? [terminal?.transport?.deviceId, terminal?.transport?.message, terminal?.transport?.logPath && '日志：' + terminal.transport.logPath].filter(Boolean).join('\n')
                  : undefined}>
                  {web2termActive ? 'web2term · ' + (terminal?.transport?.deviceName || '设备')
                    : '本机' + (terminal?.shellLabel ? ' · ' + terminal.shellLabel : '')}
                </span>
              )
              return <>
                {primaryBadge || primaryTrailing ? (
                  <div className="terminal-pane__title-row">
                    {primaryBadge}
                    {idLabel}
                    {primaryTrailing}
                  </div>
                ) : idLabel}
                {cwdDraft !== null ? (
                  <form className="terminal-pane__cwd-form" onSubmit={submitCwd}>
                    <input
                      className="terminal-pane__cwd-input"
                      value={cwdDraft}
                      spellCheck={false}
                      autoFocus
                      aria-label="终端目录"
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) => setCwdDraft(event.target.value)}
                      onBlur={() => setCwdDraft(null)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') setCwdDraft(null)
                      }}
                    />
                  </form>
                ) : (
                  <span className={!web2termActive || terminal?.alive ? 'terminal-pane__directory terminal-pane__directory--editable' : 'terminal-pane__directory'}
                    title={[terminal?.cwd, !web2termActive || terminal?.alive ? '双击编辑目录' : ''].filter(Boolean).join('\n')}
                    onDoubleClick={() => {
                      if (!web2termActive || terminal?.alive) setCwdDraft(terminal?.cwd ?? '')
                    }}>
                    {terminal?.cwd || '等待确定工作目录…'}
                  </span>
                )}
              </>
            })()}
          </div>
          <TerminalActionsMenu
            containerRef={toolboxPaneRef}
            triggerRef={terminalSwitchRef}
            visible={terminalVisible && effectiveAiTerminalId === PRIMARY_TERMINAL_ID && chatSurfaceVisible}
            mode={sshActive ? 'ssh' : web2termActive ? 'web2term' : 'local'}
            connected={sshActive ? ssh?.status === 'connected' : web2termActive ? Boolean(terminal?.alive) : true}
            reconnecting={sshActive ? ssh?.status === 'connecting' : terminal?.transport?.status === 'connecting'}
            resetDisabled={web2termActive
              ? terminal?.transport?.status === 'connecting' || terminal?.transport?.status === 'closing'
              : sshActive && ssh?.status === 'connecting'}
            closeDisabled={web2termActive && (!terminal?.transport?.canClose || terminal.transport.status === 'closing')}
            closing={web2termActive && terminal?.transport?.status === 'closing'}
            uploading={sshUploading}
            sendDelaySeconds={terminal?.sendDelaySeconds ?? 0}
            onAction={handleTerminalAction}
            onSendDelayChange={updateSendDelay}
          />
        </div>
        {terminalActionError ? <p className="terminal-actions__error" role="alert">{terminalActionError}</p> : null}
        {(terminalModalOpen || sshTextEditor) && appContainer ? (
          <Dialog.Root open={terminalModalOpen} modal onOpenChange={(open, details) => {
            if (open) return
            // Nested viewers/editors handle their own dismissal and unsaved changes first.
            if (pdfPreview || sshTextEditor) { details.cancel(); return }
            setSshFilesOpen(false)
          }}>
          <Dialog.Portal container={appContainer}>
          <Dialog.Popup
            ref={sshFilesModalRef}
            className="modal modal--ssh-files"
            initialFocus={sshFilesCloseButtonRef}
            finalFocus={terminalSwitchRef}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && event.button === 0 && !pdfPreview && !sshTextEditor) setSshFilesOpen(false)
            }}>
            <div className="ssh-files-modal" inert={pdfPreview !== null || sshTextEditor !== null}>
              <div className="ssh-files-modal__head">
                <div className="ssh-files-modal__heading">
                  <Dialog.Title className="ssh-files-modal__title">远程文件</Dialog.Title>
                  <span className="ssh-files-modal__path" title={sshFilePath}>{sshFilePath}</span>
                </div>
                <span className="panel__spacer" />
                <Dialog.Close ref={sshFilesCloseButtonRef} type="button" className="ssh-files-modal__close" aria-label="关闭远程文件" title="关闭（Esc）">×</Dialog.Close>
              </div>
              <div className="ssh-files">
                {sshFilesError ? <div className="ssh-files__error">{sshFilesError}</div> : null}
                <div className={`ssh-files__browser${sshFileMode === 'table' ? ' ssh-files__browser--table' : ''}`}>
                  {sshFilesLoading ? (
                    <div className="ssh-files__loading">正在读取远程文件…</div>
                  ) : (
                    <>
                      <div className="ssh-files__sidebar-head">
                        <span className="ssh-files__sidebar-title">目录</span>
                        <span className="ssh-files__sidebar-actions">
                          <button type="button" className="ssh-files__sidebar-action" aria-label="新建" title="暂不支持新建文件或目录" disabled>+</button>
                          <button type="button" className="ssh-files__sidebar-action ssh-files__sidebar-action--refresh" aria-label="刷新" title="刷新目录" onClick={refreshSshFiles}>↻</button>
                        </span>
                      </div>
                      <div className="ssh-files__topbar">
                        <nav className="ssh-files__crumbs" aria-label="远程目录导航">
                          {sshFilePathDraft !== null ? (
                            <form className="ssh-files__path-form" onSubmit={submitSshFilePath}>
                              <input
                                className="ssh-files__path-input"
                                aria-label="远程目录地址"
                                placeholder="输入绝对目录地址"
                                value={sshFilePathDraft}
                                autoComplete="off"
                                spellCheck={false}
                                autoFocus
                                onChange={(event) => setSshFilePathDraft(event.currentTarget.value)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Escape') {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    setSshFilePathDraft(null)
                                    setSshFilesError('')
                                  } else if (event.key === 'Enter' && event.nativeEvent.isComposing) {
                                    event.preventDefault()
                                  }
                                }}
                              />
                              <button type="submit" className="ssh-files__crumb-button" aria-label="进入目录" title="进入目录">进入</button>
                            </form>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="ssh-files__crumb-button ssh-files__crumb-root"
                                aria-label="返回根目录"
                                aria-current={sshFilePath === '/' ? 'location' : undefined}
                                title="根目录 /"
                                onClick={() => navigateSshFiles('/')}
                              >
                                <svg className="ssh-files__crumb-home" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-5v-6h-5v6h-5A1.5 1.5 0 0 1 3 19.5z" /></svg>
                              </button>
                              <div className="ssh-files__crumb-list">
                                {sshFileBreadcrumbs.map((crumb, index) => {
                                  const current = index === sshFileBreadcrumbs.length - 1
                                  return (
                                    <span key={crumb.path} className="ssh-files__crumb-segment">
                                      <span className="ssh-files__crumb-sep" aria-hidden="true">/</span>
                                      <button
                                        type="button"
                                        className={current ? 'ssh-files__crumb-button ssh-files__crumb-current' : 'ssh-files__crumb-button'}
                                        aria-current={current ? 'location' : undefined}
                                        title={current ? `${crumb.path}\n点击输入目录地址` : crumb.path}
                                        onClick={() => current ? setSshFilePathDraft(sshFilePath) : navigateSshFiles(crumb.path)}
                                      >
                                        {crumb.name}
                                      </button>
                                    </span>
                                  )
                                })}
                                {sshFilePath === '/' ? <span className="ssh-files__crumb-current">/</span> : null}
                              </div>
                              <button
                                type="button"
                                className="ssh-files__crumb-button ssh-files__crumb-edit"
                                aria-label="输入目录地址"
                                title="输入目录地址"
                                onClick={() => setSshFilePathDraft(sshFilePath)}
                              >
                                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
                              </button>
                            </>
                          )}
                        </nav>
                        <label className="ssh-files__search">
                          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16.5 16.5 4 4" /></svg>
                          <input
                            value={sshFileSearch}
                            placeholder="搜索文件或文件夹..."
                            onChange={(event) => {
                              setSshFileSearch(event.currentTarget.value)
                            }}
                          />
                        </label>
                        <div className="ssh-files__view-modes" aria-label="视图模式">
                          <button type="button" className={sshFileMode === 'table' ? 'is-active' : ''} aria-label="列表视图" aria-pressed={sshFileMode === 'table'} onClick={() => { setSshFileMode('table'); sshFilemanagerApiRef.current?.exec('set-mode', { mode: 'table' }) }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h3v3H4zM10 5h10M4 10.5h3v3H4zM10 12h10M4 16h3v3H4zM10 17.5h10" /></svg></button>
                          <button type="button" className={sshFileMode === 'cards' ? 'is-active' : ''} aria-label="网格视图" aria-pressed={sshFileMode === 'cards'} onClick={() => { setSshFileMode('cards'); sshFilemanagerApiRef.current?.exec('set-mode', { mode: 'cards' }) }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" /></svg></button>
                          <button type="button" className={sshFileMode === 'panels' ? 'is-active' : ''} aria-label="分栏视图" aria-pressed={sshFileMode === 'panels'} onClick={() => { setSshFileMode('panels'); sshFilemanagerApiRef.current?.exec('set-mode', { mode: 'panels' }) }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h4v16H4zM10 4h4v16h-4zM16 4h4v16h-4z" /></svg></button>
                        </div>
                      </div>                      {sshFileMode === 'table' ? (
                        <div className="ssh-files__reference-table">
                          <div className="ssh-files__table-head">
                            <span className="ssh-files__table-check" aria-hidden="true" />
                            <span className="ssh-files__table-name-head">名称 <span className="ssh-files__sort-mark"><i /><i /></span></span>
                            <span>大小</span>
                            <span>修改时间</span>
                            <span>类型</span>
                            <span />
                          </div>
                          {sshDirectoryLoading ? (
                            <div className="ssh-files__directory-loading" role="status" aria-live="polite">
                              <span className="ssh-files__directory-spinner" aria-hidden="true" />
                              <span>正在加载...</span>
                            </div>
                          ) : null}                          <div className="ssh-files__table-body">
                            {sshCurrentFiles
                              .filter((file) => !sshFileSearch || file.name.toLowerCase().includes(sshFileSearch.toLowerCase()))
                              .map((file) => {
                                const size = file.size < 1024 ? `${file.size} B` : file.size < 1024 * 1024 ? `${(file.size / 1024).toFixed(1)} KB` : `${(file.size / 1024 / 1024).toFixed(1)} MB`
                                const modified = new Date(file.modifiedAt)
                                const pad = (value: number): string => String(value).padStart(2, '0')
                                const modifiedText = `${modified.getFullYear()}-${pad(modified.getMonth() + 1)}-${pad(modified.getDate())} ${pad(modified.getHours())}:${pad(modified.getMinutes())}`
                                return (
                                  <div
                                    className="ssh-files__table-row"
                                    key={file.id}
                                    onDoubleClick={() => {
                                      if (file.type === 'folder') void sshFilemanagerApiRef.current?.exec('set-path', { id: file.id })
                                      else openSshFile(file.id, file.name)
                                    }}
                                  >
                                    <span className="ssh-files__table-check" aria-hidden="true" />
                                    <span className="ssh-files__table-file-name" title={file.name}>
                                      {file.type === 'folder' ? <svg viewBox="0 0 24 20" aria-hidden="true"><path d="M2.5 2.5A2.5 2.5 0 0 1 5 0h5l2 2h7A2.5 2.5 0 0 1 21.5 4.5v11A2.5 2.5 0 0 1 19 18H5a2.5 2.5 0 0 1-2.5-2.5z" /><path d="M2.5 5h19v10.5A2.5 2.5 0 0 1 19 18H5a2.5 2.5 0 0 1-2.5-2.5z" /></svg> : null}
                                      <span>{file.name}</span>
                                    </span>
                                    <span>{size}</span>
                                    <span>{modifiedText}</span>
                                    <span>{file.type === 'folder' ? '文件夹' : '文件'}</span>
                                    <Menu.Root>
                                      <Menu.Trigger className="ssh-files__table-more" aria-label={`${file.name} 更多操作`} onDoubleClick={(event) => event.stopPropagation()}>•••</Menu.Trigger>
                                      <Menu.Portal container={sshFilesModalRef}>
                                        <Menu.Positioner side="bottom" align="end" sideOffset={5} collisionPadding={12} className="ssh-file-menu__positioner">
                                          <Menu.Popup className="ssh-file-menu">
                                            {file.type === 'folder' ? (
                                              <Menu.Item className="ssh-file-menu__item" onClick={() => void sshFilemanagerApiRef.current?.exec('set-path', { id: file.id })}>打开文件夹</Menu.Item>
                                            ) : (
                                              <>
                                                {isPdfPath(file.name) ? <Menu.Item className="ssh-file-menu__item" onClick={() => openSshFile(file.id, file.name)}>预览 PDF</Menu.Item> : null}
                                                {canEditSshTextFile(file.name, file.size) ? <Menu.Item className="ssh-file-menu__item" onClick={() => editSshFile(file.id)}>编辑</Menu.Item> : null}
                                                <Menu.Item className="ssh-file-menu__item" onClick={() => downloadSshFile(file.id)}>下载</Menu.Item>
                                              </>
                                            )}
                                          </Menu.Popup>
                                        </Menu.Positioner>
                                      </Menu.Portal>
                                    </Menu.Root>
                                  </div>
                                )
                              })}
                          </div>
                        </div>
                      ) : null}                      <Willow>
                        <Filemanager
                          data={sshFileData}
                          panels={sshFilePanels}
                          readonly
                          mode="table"
                          preview={false}
                          icons="simple"
                          init={initSshFilemanager}
                        />
                      </Willow>
                    </>
                  )}
                </div>
              </div>
            </div>
            {pdfPreview ? <PdfPreviewDialog key={`${pdfPreview.hostId}:${pdfPreview.path}`} target={pdfPreview} theme={settings?.theme ?? 'light'} onClose={() => setPdfPreview(null)} /> : null}
          </Dialog.Popup>
          </Dialog.Portal>
          {sshTextEditor ? <Suspense fallback={null}><SshFileEditor key={`${sshTextEditor.sessionId}:${sshTextEditor.hostId}:${sshTextEditor.path}`}
            target={sshTextEditor} container={appContainer} theme={settings?.theme ?? 'light'}
            connected={ssh?.status === 'connected' && ssh.hostId === sshTextEditor.hostId && sessionId === sshTextEditor.sessionId}
            onSaved={refreshSshFiles} onClose={() => setSshTextEditor(null)} /></Suspense> : null}
          </Dialog.Root>
        ) : null}
          <>
            {/*
              The step the loop is on, on its own.

              The description was already being stored on every command and shown
              nowhere, and the command itself only existed as one line inside the
              scrollback — so "what is it doing right now, and why" meant reading
              back up through the terminal to find it.
            */}
            {primaryCurrentExecution ? (
              <div className="current">
                <div className="current__head">
                  <span className={statusTone(primaryCurrentExecution.status)}>
                    {executionLabel(primaryCurrentExecution)}
                  </span>
                  {primaryCurrentExecution.targetLabel ? (
                    <span className="mounted-terminal-badge" title={`执行目标：${primaryCurrentExecution.targetLabel}`}>
                      {primaryCurrentExecution.targetLabel}
                    </span>
                  ) : null}
                  <span
                    className="current__desc"
                    title={primaryCurrentExecution.description || undefined}
                  >
                    {primaryCurrentExecution.description || '（模型没有给出说明）'}
                  </span>
                  <span className="current__code">{primaryCurrentExecution.kind === 'read_files' ? '文件读取' : primaryCurrentExecution.background ? '后台任务 · 软件监控' : `超时 ${primaryCurrentExecution.timeoutSeconds}s`}</span>
                  {primaryCurrentExecution.exitCode !== null ? (
                    <span className="current__code">退出码 {primaryCurrentExecution.exitCode}</span>
                  ) : null}
                </div>
                <div className="current__command-wrap">
                  <button
                    type="button"
                    className="current__expand"
                    title="查看完整指令"
                    aria-label="查看完整指令"
                    aria-haspopup="dialog"
                    onClick={() => setCommandPreview({
                      command: primaryCurrentExecution.command,
                      description: primaryCurrentExecution.description,
                      language: posixTerminal ? 'shell' : 'powershell'
                    })}
                  >
                    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
                      <path d="M2.5 7.5h15M5.5 5.5h.01M8 5.5h.01" />
                    </svg>
                  </button>
                  <pre className="current__command">{primaryCurrentExecution.command || '（空命令）'}</pre>
                </div>
              </div>
            ) : null}

            {waitingForPrimary.length > 0 ? (
              <div className="pending">
                {waitingForPrimary.map((record) => (
                  <div key={record.messageId} className="pending__item">
                    <span className={record.status === 'blocked' ? 'badge badge--warn' : 'badge'}>
                      {executionLabel(record)}
                    </span>
                    {record.targetLabel ? (
                      <span className="mounted-terminal-badge" title={`执行目标：${record.targetLabel}`}>
                        {record.targetLabel}
                      </span>
                    ) : null}
                    <code
                      className="pending__command"
                      title={
                        record.description
                          ? `${record.description}

${record.command}`
                          : record.command
                      }
                    >
                      {record.command || '(空命令)'}
                    </code>
                    <span className="panel__spacer" />
                    <button
                      type="button"
                      className="panel__sync"
                      onClick={() => void runExecution(record.messageId)}
                    >
                      {canRetryFiles(record) ? '重试回传' : record.kind === 'read_files' ? '读取' : '运行'}
                    </button>
                    <button
                      type="button"
                      className="panel__sync"
                      onClick={() => void skipExecution(record.messageId)}
                    >
                      跳过
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <TerminalTranscript
              lines={sshActive ? ssh?.lines : terminal?.lines}
              posix={posixTerminal}
              visible={terminalVisible && effectiveAiTerminalId === PRIMARY_TERMINAL_ID}
              emptyMessage={sshActive ? ssh?.message || '正在连接…'
                : web2termActive ? terminal?.transport?.message || '正在连接设备…'
                  : '还没有输出。在下面直接输入命令，或让模型在这里执行。'}
            />

            {(ssh || web2termActive) && <TerminalCommandInput
              history={commandHistory}
              historyLines={commandHistoryLines}
              remote={remoteTerminal}
              posix={posixTerminal}
              placeholder={
                web2termActive && !terminal?.alive
                  ? terminal?.transport?.message || '正在连接设备…'
                  : sshActive
                  ? ssh?.status === 'connected'
                    ? '输入或粘贴命令，回车发送，Shift+回车换行'
                    : '尚未连接'
                  : '输入或粘贴命令，回车执行，Shift+回车换行'
              }
              label={web2termActive ? 'web2term 命令' : sshActive ? 'SSH 命令' : '终端命令'}
              disabled={web2termActive ? !terminal?.alive : sshActive ? ssh?.status !== 'connected' : false}
              onSubmit={text => void submitCommand(text)}
              onInterrupt={() => void interruptTerminal()}
            />}
          </>
        </div>
        {mountedExtras.map((item) => {
          const visible = terminalVisible && effectiveAiTerminalId === item.id
          const pendingForTerminal = waiting.filter(record => record.terminalId === item.id)
          return <MountedTerminalPane
            key={item.id}
            sessionId={sessionId}
            terminal={item}
            visible={visible}
            embedded
            actionsContainerRef={toolboxPaneRef}
            actionsVisible={chatSurfaceVisible}
            error={terminalActionError}
            pendingExecutions={pendingForTerminal}
            onRunExecution={messageId => void runExecution(messageId)}
            onSkipExecution={messageId => void skipExecution(messageId)}
            onError={setTerminalActionError}
          />
        })}
      </section>
      </aside>

      <footer className={showQuestionShortcut ? 'statusbar statusbar--question' : 'statusbar'}>
        {embed.botCheckSince !== null ? (
          /*
            A bot-check interstitial is transient — measured at ~24s on claude.ai from a cold
            partition — but it renders as an empty page with a spinner, which is indistinguishable
            from the app having failed. The native view covers the stage slot, so this has to live
            in the status bar to be visible at all.
          */
          <span className="bot-check" role="status">
            <span className="dot dot--busy" />
            正在通过安全校验（Cloudflare），页面加载后会自动继续
            {botCheckElapsed > 0 ? ` · 已等待 ${botCheckElapsed}s` : ''}
          </span>
        ) : null}
        {humanVerification ? (
          <button type="button" className="usage-limit-pill human-verification-pill" role="alert"
            title={`${humanVerificationSummary}\n${humanVerification.message}`}
            onClick={() => {
              setDismissedHumanVerificationKey('')
              if (placeholderToggle) selectChatView('original')
            }}>
            <span className="dot dot--busy" aria-hidden="true" />
            需真人验证
          </button>
        ) : null}
        {usageLimit ? (
          <button type="button" className="usage-limit-pill" role="status"
            title={`${usageLimitSummary}\n${usageLimit.message}`}
            onClick={() => {
              setDismissedUsageLimitKey('')
              if (placeholderToggle) selectChatView('original')
            }}>
            <span className="dot dot--busy" aria-hidden="true" />
            {usageLimit.resetLabel ? `额度已用完 · ${usageLimit.resetLabel}` : '额度已用完'}
          </button>
        ) : null}
        {embed.isLoading && <span className="dot dot--busy" role="status" aria-label="网页加载中" />}
        {isFocusView ? <span className="workbench-page-status">{embed.isLoading ? '网页加载中' : taskRunning ? automation?.paused ? '任务已暂停' : '任务进行中' : chatTargetLabel}</span> : executionBar}
        {waiting.length > 0 && <button type="button" className="workbench-waiting" title="在 AI终端 中查看待处理指令"
            onClick={() => {
              setPanelTab('terminal')
              setPanelCollapsed(false)
              if (mountedMulti && waiting.length > 0 && !waitingCountByTerminal.get(effectiveAiTerminalId)) {
                setActiveAiTerminalId(waiting[0].terminalId || PRIMARY_TERMINAL_ID)
              }
            }}>待处理 · {waiting.length}</button>}
        <span className="statusbar__spacer" />
        <ToolWindowDock sessionId={sessionId} />
        {showQuestionShortcut ? (
          <QuestionShortcutButton
            shortcut={{
              label: `待回答 · ${questionPage + 1}/${questionCount}`,
              ariaLabel: `展开待回答问题，第 ${questionPage + 1} 题，共 ${questionCount} 题`,
              title: '展开待回答问题',
              onOpen: focusQuestion
            }}
          />
        ) : null}
        {transferControls}
      </footer>

        {questionModalVisible && pendingQuestion && currentQuestion && workspaceDialogContainer ? (
          <QuestionModal
            container={workspaceDialogContainer}
            theme={theme}
            pendingQuestion={pendingQuestion}
            questionPage={questionPage}
            drafts={questionDrafts}
            choices={questionChoices}
            error={questionError}
            answering={answeringQuestion}
            canceling={cancelingQuestion}
            onMinimize={() => setQuestionMinimized(true)}
            onDraftChange={updateQuestionDraft}
            onChoiceToggle={(optionIndex) => {
              setQuestionChoices((previous) => {
                const next = [...previous]
                next[questionPage] = previous[questionPage] === optionIndex ? -1 : optionIndex
                return next
              })
              setQuestionError('')
            }}
            onPrevious={previousQuestion}
            onNext={nextQuestion}
            onSubmit={() => { void answerQuestion() }}
            onCancel={() => { void cancelQuestion() }}
          />
        ) : null}

        {toolsOpen && appContainer ? <ToolPromptsDialog key={JSON.stringify([sessionId, platformId, embed.conversationId, toolsSkill, accountScope])}
          owner={{ ...focusOwner, conversationId: embed.conversationId }} container={appContainer} theme={theme}
          skillId={toolsSkill} trigger={toolsSkill ? skillSettingsTriggerRef : toolsTriggerRef} onClose={() => setToolsOpen(false)} /> : null}
        {/* System prompt keeps its searchable, read-only viewer. */}
        {promptOpen && appContainer ? (
          <Dialog.Root open modal onOpenChange={(open, details) => {
            if (open) return
            if (details.reason === 'escape-key' && promptSearchOpen) {
              details.cancel()
              setPromptSearchOpen(false)
              setPromptSearch('')
              promptMatchIndexRef.current = -1
              clearPromptHighlights()
              promptCloseButtonRef.current?.focus()
              return
            }
            setPromptView(null)
          }}>
          <Dialog.Portal container={appContainer}>
          <Dialog.Popup
            className="modal modal--prompt"
            initialFocus={promptCloseButtonRef}
            finalFocus={promptTriggerRef}
            onMouseDown={event => { if (event.target === event.currentTarget && event.button === 0) setPromptView(null) }}>
            <div className="prompt-modal" data-color-mode={theme}>
              <div className="prompt-modal__head">
                <span className="prompt-modal__icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="20" height="20"><path d="M7 3.75h7.7L19 8.05v12.2H7z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"/><path d="M14.5 3.9v4.4h4.35M10 12h6M10 15.5h6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                </span>
                <Dialog.Title className="prompt-modal__title">{promptTitle}</Dialog.Title>
                <span className="prompt-modal__readonly">只读</span>
                <span className="panel__spacer" />
                <button
                  type="button"
                  className={promptCopied ? 'prompt-modal__action prompt-modal__action--success' : 'prompt-modal__action'}
                  disabled={!promptSource}
                  aria-label={`复制全部${promptTitle}`}
                  onClick={() => {
                    const generation = promptCopyGenerationRef.current
                    void navigator.clipboard.writeText(promptSource).then(() => {
                      if (generation !== promptCopyGenerationRef.current) return
                      if (promptCopyTimerRef.current !== null) window.clearTimeout(promptCopyTimerRef.current)
                      setPromptCopied(true)
                      promptCopyTimerRef.current = window.setTimeout(() => {
                        setPromptCopied(false)
                        promptCopyTimerRef.current = null
                      }, 1600)
                    }).catch((error) => console.warn('[prompt] Copy failed:', error))
                  }}
                >
                  <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><rect x="8" y="8" width="10" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.8"/><path d="M15 8V6.5A1.5 1.5 0 0 0 13.5 5h-7A1.5 1.5 0 0 0 5 6.5v7A1.5 1.5 0 0 0 6.5 15H8" fill="none" stroke="currentColor" strokeWidth="1.8"/></svg>
                  {promptCopied ? '已复制' : '复制全部'}
                </button>
                <button
                  type="button"
                  className={promptSearchOpen ? 'prompt-modal__action prompt-modal__action--active' : 'prompt-modal__action'}
                  disabled={!promptSource}
                  aria-label={`查找${promptTitle}`}
                  onClick={() => setPromptSearchOpen((value) => !value)}
                >
                  <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><circle cx="10.5" cy="10.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8"/><path d="m15 15 4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                  查找
                </button>
                <Dialog.Close ref={promptCloseButtonRef} type="button" className="prompt-modal__close" aria-label="关闭" title="关闭（Esc）">×</Dialog.Close>
              </div>

              {promptSearchOpen ? (
                <div className="prompt-modal__search">
                  <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><circle cx="10.5" cy="10.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8"/><path d="m15 15 4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                  <input
                    autoFocus
                    value={promptSearch}
                    placeholder={`在${promptTitle}中查找…`}
                    aria-label={`查找${promptTitle}`}
                    onChange={(event) => {
                      const value = event.target.value
                      setPromptSearch(value)
                      promptMatchIndexRef.current = -1
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || !promptSearch.trim()) return
                      event.preventDefault()
                      findInPrompt(promptSearch, event.shiftKey)
                    }}
                  />
                  <span className="prompt-modal__search-hint">Enter 下一个 · Shift+Enter 上一个</span>
                  <button type="button" aria-label="关闭查找" onClick={() => { setPromptSearchOpen(false); setPromptSearch(''); promptMatchIndexRef.current = -1; clearPromptHighlights() }}>×</button>
                </div>
              ) : null}

              <div ref={promptBodyRef} className="prompt-modal__body">
                {interceptor?.promptInjectionEnabled === false ? (
                  <p className="terminal__hint">本会话已关闭提示词注入，以下为配置内容。</p>
                ) : null}
                <MDEditor.Markdown source={promptSource || promptEmptyText} wrapperElement={{ 'data-color-mode': theme }} />
              </div>
              {promptSource ? <div className="prompt-modal__scroll-hint" aria-hidden="true"><span>↓</span> 滚动查看更多</div> : null}
            </div>
          </Dialog.Popup>
          </Dialog.Portal>
          </Dialog.Root>
        ) : null}
      {remoteRipgrepVisible && remoteRipgrep && appContainer ? <RemoteRipgrepDialog
        key={`${remoteRipgrep.connectionId}:${platformId}:${conversationId ?? ''}`}
        state={remoteRipgrep} owner={focusOwner} container={appContainer}
        onDefer={() => setRemoteRipgrepDeferred(remoteRipgrep.connectionId)}
      /> : null}
      {mountWeb2termOpen && appContainer ? (
        <Web2termDeviceDialog
          auth={mountWeb2termAuth}
          authError={mountWeb2termAuthError}
          onRetryAuth={() => void refreshMountWeb2termAuth()}
          onLogin={() => { setMountWeb2termOpen(false); setTerminalActionError('请先在左侧“我的设备”或设置中登录 Web2Term 账号后再挂载设备终端。') }}
          onClose={() => setMountWeb2termOpen(false)}
          onConnected={async () => { setMountWeb2termOpen(false) }}
          onSelectDevice={addWeb2termMountedTerminal}
        />
      ) : null}
      {sshDialogOpen && appContainer ? (
        <Dialog.Root open disablePointerDismissal={sshBusy} onOpenChange={(open, details) => {
          if (open) return
          if (sshBusy) { details.cancel(); return }
          setSshDialogOpen(false)
          setSshDialogMode('replace')
        }}>
        <Dialog.Portal container={appContainer}>
        <Dialog.Popup
          className="modal ssh-connect-overlay"
          aria-label={sshDialogMode === 'mount' ? '挂载 AI SSH 终端' : 'SSH 连接'}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !sshBusy) {
              setSshDialogOpen(false)
              setSshDialogMode('replace')
            }
          }}>
          <div className="ssh-connect-modal">
            <div className="ssh-connect__head">
              <span className="ssh-connect__title">{sshDialogMode === 'mount' ? '挂载 AI SSH 终端' : 'SSH 连接'}</span>
              <span className="panel__spacer" />
              {sshDialogMode === 'replace' && sshLive ? (
                <button
                  type="button"
                  className="ssh-connect__disconnect"
                  title="结束当前连接，但保留屏幕上的记录"
                  onClick={() => { setSshDialogOpen(false); void disconnectSsh() }}
                >
                  断开当前连接
                </button>
              ) : null}
              <Dialog.Close type="button" className="ssh-connect__close" aria-label="关闭" disabled={sshBusy}>×</Dialog.Close>
            </div>

            <div className="ssh-connect__content">
              <aside className="ssh-connect__sidebar">
                <h3 className="ssh-connect__section-title">已保存的主机</h3>
                <div className="ssh-connect__host-list">
                  {sshHosts.map((saved) => (
                    <div key={saved.id} className={sshDraft.id === saved.id ? 'ssh-connect__host ssh-connect__host--active' : 'ssh-connect__host'}>
                      <button
                        type="button"
                        className="ssh-connect__host-main"
                        onClick={() => setSshDraft({ id: saved.id, name: saved.name, host: saved.host, port: saved.port, username: saved.username, password: '', proxy: saved.proxy })}
                      >
                        <span className="ssh-connect__host-icon">▦</span>
                        <span className="ssh-connect__host-copy">
                          <strong>{saved.name}</strong>
                          <small>{saved.username}@{saved.host}:{saved.port}</small>
                        </span>
                        {saved.hasPassword ? <span className="ssh-connect__saved">已存密码</span> : null}
                      </button>
                      <button
                        type="button"
                        className="ssh-connect__host-connect"
                        title={saved.hasPassword ? (sshDialogMode === 'mount' ? `挂载 ${saved.name} 为 AI 终端` : `直接连接到 ${saved.name}`) : `填写密码后连接 ${saved.name}`}
                        disabled={sshBusy}
                        onClick={() => {
                          if (sshDialogMode === 'mount') {
                            if (!saved.hasPassword) {
                              setSshDraft({ id: saved.id, name: saved.name, host: saved.host, port: saved.port, username: saved.username, password: '', proxy: saved.proxy })
                              return
                            }
                            void addSshMountedTerminal({ id: saved.id, name: saved.name, host: saved.host, port: saved.port, username: saved.username, password: '', proxy: saved.proxy })
                            return
                          }
                          setSshDialogOpen(false)
                          void switchSshHost(saved)
                        }}
                      >
                        {sshDialogMode === 'mount' ? '挂载' : '连接'}
                      </button>
                      <button type="button" className="ssh-connect__host-remove" aria-label={`删除 ${saved.name}`} onClick={() => void removeSshHost(saved.id)}>×</button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="ssh-connect__new"
                  onClick={() => setSshDraft({ id: null, name: '', host: '', port: 22, username: 'root', password: '', proxy: '' })}
                >
                  ＋ 新建主机
                </button>
              </aside>

              <form
                className="ssh-connect__form"
                onSubmit={(event) => {
                  event.preventDefault()
                  void connectSsh(sshDraft)
                }}
              >
                <div className="ssh-connect__form-body">
                  <h3 className="ssh-connect__section-title">连接信息</h3>

                  <label className="ssh-connect__field">
                    <span>显示名称</span>
                    <input className="ssh-connect__input" value={sshDraft.name} placeholder="我的服务器" onChange={(event) => setSshDraft({ ...sshDraft, name: event.target.value })} />
                  </label>

                  <div className="ssh-connect__row">
                    <label className="ssh-connect__field ssh-connect__field--grow">
                      <span>主机 / IP</span>
                      <input className="ssh-connect__input" value={sshDraft.host} spellCheck={false} placeholder="192.168.1.10" onChange={(event) => setSshDraft({ ...sshDraft, host: event.target.value })} />
                    </label>
                    <label className="ssh-connect__field ssh-connect__field--port">
                      <span>端口</span>
                      <input className="ssh-connect__input" type="number" min={1} max={65535} value={sshDraft.port} onChange={(event) => setSshDraft({ ...sshDraft, port: Number(event.target.value) })} />
                    </label>
                  </div>

                  <label className="ssh-connect__field">
                    <span>用户名</span>
                    <input className="ssh-connect__input" value={sshDraft.username} spellCheck={false} onChange={(event) => setSshDraft({ ...sshDraft, username: event.target.value })} />
                  </label>

                  <div className={sshAdvancedOpen ? 'ssh-connect__advanced ssh-connect__advanced--open' : 'ssh-connect__advanced'}>
                    <button type="button" className="ssh-connect__advanced-toggle" onClick={() => setSshAdvancedOpen((value) => !value)}>
                      <span className="ssh-connect__chevron">⌄</span>
                      高级选项
                    </button>
                    {sshAdvancedOpen ? (
                      <div className="ssh-connect__advanced-body">
                        <SshPasswordField
                          key={`${sshDraft.id ?? ''}:${sshPasswordHostId ?? ''}`}
                          password={sshDraft.password}
                          savedHostId={sshPasswordHostId}
                          onChange={(password) => setSshDraft((draft) => ({ ...draft, password }))}
                        />
                        <label className="ssh-connect__field">
                          <span>代理（可选）</span>
                          <input className="ssh-connect__input" value={sshDraft.proxy} spellCheck={false} placeholder="留空 = 使用设置里的 SSH 代理" onChange={(event) => setSshDraft({ ...sshDraft, proxy: event.target.value })} />
                        </label>
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="ssh-connect__foot">
                  <Dialog.Close type="button" className="ssh-connect__cancel" disabled={sshBusy}>取消</Dialog.Close>
                  <button type="submit" className="ssh-connect__submit" disabled={sshBusy || sshDraft.host.trim() === '' || sshDraft.username.trim() === ''}>
                    {sshBusy ? '连接中…' : sshDialogMode === 'mount' ? '挂载' : '连接'}
                  </button>
                </div>
                {sshDialogMode === 'mount' && terminalActionError ? (
                  <p className="terminal-actions__error" role="alert">{terminalActionError}</p>
                ) : null}
              </form>
            </div>
          </div>
        </Dialog.Popup>
        </Dialog.Portal>
        </Dialog.Root>
      ) : null}
      {commandPreview !== null ? (
        <Dialog.Root open modal onOpenChange={(open) => { if (!open) setCommandPreview(null) }}>
          <Dialog.Portal container={workspaceDialogContainer}>
            <Dialog.Backdrop className="command-viewer__backdrop" />
            <Dialog.Popup className="command-viewer" data-theme={theme} aria-label="完整指令">
              <Suspense fallback={
                <>
                  <header className="command-viewer__head">
                    <Dialog.Title className="command-viewer__title">完整指令</Dialog.Title>
                    <Dialog.Close className="command-viewer__button" title="关闭（Esc）">关闭</Dialog.Close>
                  </header>
                  <p className="command-viewer__loading" role="status">正在加载指令查看器…</p>
                </>
              }>
                <CommandViewer
                  command={commandPreview.command}
                  description={commandPreview.description}
                  language={commandPreview.language}
                  theme={theme}
                />
              </Suspense>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
      {imagePreview && workspaceDialogContainer ? <ImagePreviewDialog container={workspaceDialogContainer}
        source={imagePreview.source} name={imagePreview.name} onClose={() => setImagePreview(null)} /> : null}
    </div>
  )
}
