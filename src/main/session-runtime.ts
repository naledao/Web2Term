import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { ConversationCompaction, compactionStorageKey, savedCompactionOwnedByAccount, savedCompactionUsesAccount } from './conversation-compaction'
import type { StoredCompaction } from './conversation-compaction'
import { CompactionPage } from './compaction-page'
import { ConversationReview } from './focus-review'
import type { AppDialogs } from './app-dialog'
import type { ScopedFocusTurn } from './focus-review'
import { createProjectRuleSession, prepareProjectRules, projectRuleStep } from './project-rule-migration'
import type { MigrationAccess, ProjectRuleTarget, ProjectRuleTurn } from './project-rule-migration'
import type { ReviewSourceLine, ReviewSourceRequest } from '../shared/focus-review'
import { applyChatPartitionProxy, listPlatformAccounts, platformConversationLocation, platformForAccount, recoverPortableConversation, restorePlatformWorkspace, savePlatformAccount, setPlatformAccountQuota } from './platform-accounts'
import { blockPlatformWebNotifications } from './embed-permissions'
import { ACCOUNT_PLATFORMS, ACCOUNT_PLATFORM_IDS, DEFAULT_PLATFORM_ACCOUNT_ID, fallbackPlatformAccountId, isPlatformAccountId, nextAvailablePlatformAccount, supportsPlatformAccounts } from '../shared/platform-accounts'
import type { AccountPlatformId, PlatformAccount } from '../shared/platform-accounts'
import { ConversationContinuity } from './conversation-continuity'
import type { CompactionAction, CompactionRequest, CompactionState } from '../shared/conversation-compaction'
import { supportsCompaction } from '../shared/conversation-compaction'
import type { ScheduledTasks } from './scheduled-tasks'
import { needsScheduledDirectoryRebind, needsScheduledSshRebind, sameScheduledTarget } from './scheduled-task-target'
import type { ScheduledDelivery } from './scheduled-tasks'
import { parseScheduledTaskToolRequest, scheduledTaskToolPrompt, TEMPORARY_CHAT_SCHEDULE_ERROR } from '../shared/scheduled-tasks'
import { ScheduledTaskTools } from './scheduled-task-tools'
import type { ScheduledTask, ScheduledTaskDraft, ScheduledTaskRun, ScheduledTaskTarget, ScheduledTasksState, ScheduledToolCall } from '../shared/scheduled-tasks'
import { computerOverlaySnapshot, ComputerOverlayLifetime } from '../shared/computer-overlay'
import type { ComputerOverlaySnapshot } from '../shared/computer-overlay'
import { reportedArtifactEvidence, samePresentationLease, taskActivity, taskPresentationLease, validTaskPresentationRequest } from '../shared/task-presentation'
import type { TaskActivity, TaskObservationRequest, TaskArtifactRequest } from '../shared/task-presentation'
import { recheckCompletionFile } from './task-completion'
import { TaskCoordinator } from './task-coordinator'
import { ConversationTools } from './conversation-tools'
import { writeInjectionLedgerDiagnostic } from './prompt-log'
import { roundBounds, sameBounds, writeEmbedVisibilityDiagnostic } from './embed-visibility-log'
import { addInjectionTraffic, commitInjection, noteInjectionViolation, planInjection } from '../shared/prompt-injection'
import type { InjectionLedger } from '../shared/prompt-injection'
import { MailNotifications } from './mail-notifications'
import { mailNotificationToolPrompt } from '../shared/mail-notification'
import type { MailNotificationCall } from '../shared/mail-notification'
import { ToolPromptReads } from './tool-prompt-reads'
import { TOOL_PROMPT_SUMMARIES, toolCatalogPrompt } from '../shared/tool-prompts'
import type { ToolCatalogEntry, ToolPromptLookup, ToolPromptName, ToolPromptReadCall } from '../shared/tool-prompts'
import type { QqMailService } from './qq-mail'
import { sameConversationToolsOwner } from '../shared/conversation-tools'
import type { ConversationToolsOwner, ConversationToolsState, ConversationToolsUpdate } from '../shared/conversation-tools'
import { COMPLETE_TASK_ACTION, parseTaskCompletionClaim } from '../shared/task-completion'
import { ComputerUseTool, ComputerUseActionError } from './computer-use-tool'
import type { WindowsHelperManager } from './windows-helper'
import type { WindowsObservationService } from './windows-observation'
import type { DesktopCoordinator, DesktopOwner } from './desktop-coordinator'
import { TaskProgression } from './task-progression'
import { TaskContinuityService } from './task-continuity'
import { TaskBackgroundWait, backgroundBelongsTo, reusableBackgroundTask } from './task-background-wait'
import type { ComputerUseStepRequest, StepAcceptance, TaskResultSendOutcome } from './task-progression'
import type { AutonomousTask, AutonomousTaskState, TaskLease, TaskToolContext, TaskMachine, TaskResumeRequest, TaskStopReason } from '../shared/autonomous-task'
import { computerRecoveryMessage, recoverySendBlockedMessage } from './computer-recovery'
import { parseTaskToolContext, taskPausedByInput } from '../shared/autonomous-task'
import { pendingTaskQuestion, validTaskQuestionRequest } from '../shared/task-clarification'
import type { TaskQuestion, TaskQuestionSource, TaskQuestionRequest } from '../shared/task-clarification'
import { validFocusUiAction } from '../shared/focus-smart-ui'
import { validFocusCitationTarget, validFocusCitationSourceTarget } from '../shared/focus-citations'
import type { FocusCitationRequest, FocusCitationResult, FocusCitationOpenRequest } from '../shared/focus-citations'
import { validFocusFileLinkTarget, validFocusFilePreviewToken } from '../shared/focus-file-links'
import type { FocusFileLinkRequest, FocusFilePreviewRequest, FocusFilePreviewHandle, FocusFilePreviewResult } from '../shared/focus-file-links'
import type { CapturedFocusFile } from './focus-file-preview'
import { validFocusImageTarget, type FocusImageDownloadResult } from '../shared/focus-image-download'
import type { FocusUiRequest } from '../shared/focus-smart-ui'
import type { GeminiUsageResult } from '../shared/gemini-usage'
import type { FocusCancelDialogChoice, FocusComposerModeRequest, FocusModelSettingsRequest, FocusModelSettingsResult, FocusStopOutcome, GeminiComposerMode, GeminiPreferredModel } from '../shared/focus-chat'
import { focusOwnerAccountId, geminiComposerModeKey, geminiModelLabelsDiffer, geminiPreferredModelKey, normalizePlatformConversationTitle, parseGeminiPreferredModel, validFocusCancelDialogChoice, validFocusModelLabel, validFocusModelSettingsRequest, validFocusModelValue, validGeminiComposerMode } from '../shared/focus-chat'
import { focusPromptInjectionState, estimateFocusConversation, estimateContextText, focusTextWithoutPresentation } from '../shared/focus-token-usage'
import { validFocusToolSkills, focusSkillUnavailable, focusSkillMessage, focusSkillPrefix, supportsDotFocusSkill } from '../shared/focus-skills'
import type { ContextUsageEntry } from '../shared/context-usage'
import { writeFile } from 'node:fs/promises'
import { createConnection } from 'mysql2/promise'
import { formatMysqlCell } from './mysql-field-value'
import type { Connection } from 'mysql2/promise'
import { app, BrowserWindow, clipboard, dialog, safeStorage, shell } from 'electron'
import { showDesktopNotification } from './desktop-notifications'
import type { NotificationTarget } from './notification-target'
import { writeCommandDiagnostic } from './command-log'
import type { CommandDiagnostic } from './command-log'
import {
  FALLBACK_ENVIRONMENT,
  IpcChannels,
  buildTerminalPromptParts, projectNotesHint,
  readFilesToolPrompt,
  backgroundTaskToolPrompt,
  fileReadingPlatform,
  supportsToolPrompts,
  recentToolKind,
  canEditTerminalNotes,
  terminalNotesOwnerKey,
  CHATGPT_ORIGIN,
  chatgptDotConversationIdFromPath,
  createDotVirtualConversationId,
  isDotVirtualConversationIdFor,
  legacyDotVirtualBaseConversationId,
  resolveDotConversationPath
} from '../shared/types'
import { CHAT_PLATFORMS, classifyPageAuthUrl, isAuthPagePath, isEphemeralConversation } from '../shared/platforms'
import { selectionQuestionConversation } from '../shared/deepseek-question'
import { computerUseCapabilityPrompt, computerUseSendBlock, resolveComputerUseCapability, supportsComputerUsePlatform } from '../shared/computer-use'
import { normalizeComputerResultDelay } from '../shared/computer-progress'
import { computerUseProtocol } from '../shared/computer-use-protocol'
import type { ComputerUseProtocolError } from '../shared/computer-use-protocol'
import type { ComputerUseCapability, ComputerUsePageRequest, ComputerUsePreferences, ComputerUseToolCall, ComputerUseToolResult } from '../shared/computer-use'
import type { FileReadContext, FileSendOutcome } from '../shared/file-requests'
import { bindPortableFilePaths, portableFileRequestIssue, prepareFiles } from './file-access'
import { homedir } from 'node:os'
import type { ChatPlatform } from '../shared/platforms'
import { formatHumanVerificationSummary, formatUsageLimitSummary } from '../shared/types'
import type {
  AppTheme,
  AutomationState,
  Conversation,
  ConversationImageAttachmentInput,
  EmbedBounds,
  EmbedCommand,
  EmbedActionResult,
  EmbedState,
  EnvironmentInfo,
  ExecutionMode,
  ExecutionRecord,
  InterceptorStatus,
  PageHumanVerification,
  PageHumanVerificationKind,
  PageLoginRequired,
  PageUsageLimit,
  PendingQuestion,
  ManagedSessionSummary,
  MysqlConnectionDraft,
  MysqlConnectionsState,
  MysqlDatabaseList,
  MysqlTableData,
  MysqlRowKey,
  MysqlRowDeleteResult,
  MysqlCellUpdateResult,
  MysqlSqlExecutionResult,
  MysqlTableDdl,
  MysqlDdlExportResult,
  MysqlTableList,
  MysqlSaveResult,
  RedisConnectionDraft,
  RedisConnectionResult,
  RedisConnectionsState,
  RedisSaveResult,
  RedisKeyPage,
  RedisKeyData,
  NacosConnectionDraft,
  NacosConnectionsState,
  NacosSaveResult,
  ParsedAction,
  SshHost,
  SshHostDraft,
  SshState,
  TerminalNotes,
  TerminalNotesOwner,
  TerminalState
} from '../shared/types'
import { CommandRunner } from './commands'
import type { ResolvedExecutionTerminal } from './commands'
import { ExtraTerminals } from './extra-terminals'
import { MountedTerminals } from './mounted-terminals'
import {
  normalizeTerminalRole,
  PRIMARY_TERMINAL_ID,
  promptInfoFromEnvironment
} from '../shared/mounted-terminals'
import { buildActiveCommandBadges } from '../shared/active-command-badge'
import type {
  MountedTerminalPromptInfo,
  MountedTerminalsState,
  MountedTerminalSummary
} from '../shared/mounted-terminals'
import { sshWorkingDirectory } from '../shared/ssh-directory'
import { BackgroundTasks } from './background-tasks'
import { backgroundLaunchPlan, startManagedBackground } from './background-launch'
import { BackgroundTaskResults } from './background-task-results'
import type { BackgroundTaskTarget, BackgroundTaskOwner } from './background-tasks'
import { formatTaskDuration, matchesBackgroundSshTarget, parseStoredBackgroundTask } from '../shared/background-tasks'
import type { BackgroundTaskTargetDescriptor, StoredBackgroundTask, BackgroundTask } from '../shared/background-tasks'
import type { ExtraTerminalTarget } from './extra-terminals'
import { ConversationStore } from './db'
import { normalizeNacosUrl } from './nacos-view'
import { readMysqlColumnMetadata, mysqlColumnDescriptions, mysqlRowKey, mysqlRowDeleteUnavailable, mysqlColumnsEditable, deleteMysqlRowWithConnection, updateMysqlCellWithConnection } from './mysql-table-rows'
import { readMysqlDatabaseDdl } from './mysql-ddl-export'
import { RedisReader, normalizeRedisDraft } from './redis-reader'
import { ChatGptEmbed, prepareChatBrowserIdentity } from './embed'
import { FocusChat } from './focus-chat'
import { stageFocusAttachments, stageProjectNotes } from './focus-attachments'
import { cleanFocusUserText, focusOwnerKey, supportsFocusView, validFocusFiles, focusToolInfo, focusToolDelivery, focusComputerToolUpdate, focusComputerResultUpdate } from '../shared/focus-chat'
import type { ComputerActionEvent } from '../shared/computer-actions'
import { writeFocusDiagnostic } from './focus-chat-log'
import { getGithubCliState } from './github-cli'
import { dispatchGithubLoginTask } from './github-login-task'
import type { GithubLoginTaskResult } from '../shared/github'
import type { FocusChatState, FocusChatUpdate, FocusHistoryCursor, FocusOwner, FocusSelectionRequest, FocusSendRequest, FocusEditRequest, FocusSendOutcome, FocusToolKind, FocusToolObserver,
  FocusOutboundFailure, FocusOutboundQueueAction, FocusOutboundQueueItem } from '../shared/focus-chat'
import type { EmbedHandlers } from './embed'
import { nodeFallback, parseLocalPosixEnvironment, parseRemoteEnvironment, parseRemoteWindowsEnvironment, parseWindowsEnvironment } from './environment'
import { RemoteRipgrepSetup } from './remote-ripgrep'
import { remoteRipgrepInstallPrompt, validRemoteRipgrepRequest } from '../shared/remote-ripgrep'
import type { RemoteRipgrepState, RemoteRipgrepTaskResult } from '../shared/remote-ripgrep'
import { ConversationShell, resolvePowerShell } from './shell'
import type { ExecutionShell } from './shell'
import { SshManager, verifySshHost } from './ssh'
import { realDirectory } from './portable-paths'
import { portableSshEndpointKey } from './portable-settings'
import type { RemoteShell } from './remote-shell'
import { Web2termShell } from './web2term-shell'
import type { Web2termSessionBinding } from './web2term-shell'
import type { Web2termConnection } from './web2term-connection'
import { normalizeTerminalNotesDirectory, projectAttachmentEnabled, projectNotesVersion } from './terminal-notes'
import type { TerminalNoteAccount } from './terminal-notes'
import type { AccountTerminalNote } from '../shared/account-terminal-notes'
import { AiOutboundQueue, queuePreview } from './ai-outbound-queue'
import type { AiOutboundEnqueue, AiOutboundKind, AiOutboundOwner, AiOutboundTicket } from './ai-outbound-queue'
import { accountSlotKey, normalizeGroupTurnToken } from '../shared/group-chat'
import { normalizeResourceKey } from './group-coordinators'
import type { AccountSendCoordinator } from './group-coordinators'
import type { GroupTurnRequest } from './group-manager'
import { sendQuestionChatAttachment } from './question-chat-send'
import { statSync } from 'node:fs'

/** An AI send whose retry/pause/abort/throw handling falls back to SessionRuntime.queueSend's defaults. */
type QueuedSend<T> = Omit<AiOutboundEnqueue<T>, 'retryable' | 'blockOnFailure' | 'aborted' | 'failed'> &
  Partial<Pick<AiOutboundEnqueue<T>, 'retryable' | 'blockOnFailure' | 'aborted' | 'failed'>> & {
    onAccountWaiting?: (reason: string) => void
  }

const SETTING_EXECUTION_MODE = 'executionMode'
const SETTING_LOCAL_NOTES = 'localTerminalNotes'

/**
 * Whether a URL is worth storing as a session's location.
 *
 * A DENYLIST rather than an allowlist: sites add routes constantly, and an allowlist would make a
 * session with a novel-but-valid URL silently reopen at the home page. The cost of getting a
 * denylist wrong is only that a dead end opens somewhere useless — which is what it was doing
 * anyway.
 *
 * Two families are excluded, both redirects that a restart must never re-enter:
 *
 *   - **Auth dead ends.** `reauth=1` is an explicit "log out and start over" request, so loading
 *     it puts the app back into the auth flow — and Cloudflare re-challenges the protected auth
 *     host — every single launch. Measured on claude.ai: the session row held exactly such a URL
 *     and could never get past the challenge, while the same challenge cleared in ~24s when the
 *     page was entered at its normal URL.
 *   - **Bot-check interstitials.** `__cf_chl_` links are single-use and expire in minutes; a URL
 *     holding one is guaranteed to be stale by the next start.
 */
function isRestorableUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (/[?&]reauth=/.test(url.search)) return false
  if (url.searchParams.has('__cf_chl_tk') || url.searchParams.has('__cf_chl_rt_tk')) return false
  /*
   * `log-?in` / `log-?out` rather than the bare words, because the hyphenated spellings are
   * exactly the ones in use: OpenAI's sign-in page is `auth.openai.com/log-in`, and a first
   * version of this test asserted on it and failed. Cheap to cover both; the alternative is
   * discovering the hyphen one host at a time.
   */
  if (isAuthPagePath(url.pathname)) return false
  return true
}

/**
 * One platform's embedded view plus the state that must survive being hidden.
 *
 * `conversationId` and `url` are per-platform because each site has its own notion of "where
 * this session is" â€” the same session id means a ChatGPT `/c/<uuid>` and a DeepSeek
 * `/a/chat/s/<uuid>`, and neither is meaningful on the other site. Keeping one pair for the
 * session would make the two views overwrite each other's location on every switch.
 */
/**
 * Claude's SPA router momentarily bounces a newly created chat `/new -> /chat/<id> -> /new -> /chat/<id>`
 * via same-document navigations (~85-111ms after creation, staying on /new for ~14-23ms).
 * Hold that transient /new transition briefly so it does not reset taskPromptGeneration or abort the send.
 */
const CLAUDE_NEW_CHAT_BOUNCE_WINDOW_MS = 5_000
const CLAUDE_NEW_CHAT_BOUNCE_GRACE_MS = 500

interface PlatformEmbed {
  readonly platform: ChatPlatform
  /** The controller can exist before its WebContents is loaded. */
  embed: ChatGptEmbed | null
  conversationId: string | null
  localOnlyConversationId?: string
  restoringConversationId?: string
  url: string
  title: string
  /** Last normalized page title observed on the active conversation, used to ignore stale SPA titles on switch. */
  lastObservedTitle?: string
  /** Stale title carried over from the previous conversation during a same-document switch; ignored until changed. */
  ignoredStaleTitle?: string
  terminalModeEnabled?: boolean
  recentNewChat?: { id: string; at: number }
  pendingNewChatResetTimer?: ReturnType<typeof setTimeout>
  groupTimelineReply?: { messageId: string; groupId: string }
  groupHandoffReply?: string
  lastLoginRequiredKey?: string
}

export const EMPTY_SSH_STATE: SshState = {
  status: 'disconnected',
  attached: false,
  name: '',
  target: '',
  hostId: '',
  connectionId: '',
  message: '',
  remoteExec: false,
  modelCwd: '',
  ptyCwd: '',
  lines: []
}

function defaultTerminalSendDelaySeconds(platformId: string): number {
  return platformId === 'deepseek' ? 9 : 3
}

export interface SessionRuntimeOptions {
  appDialogs: AppDialogs
  onCompactionTarget?: (job: StoredCompaction, summary: string) => string
  onCompactionTargetOpen?: (id: string) => void
  onPlatformAccountsChanged?: (platformId: AccountPlatformId) => void
  qqMail?: QqMailService
  scheduledTasks?: ScheduledTasks
  windowsHelper?: WindowsHelperManager
  computerUseObservations?: WindowsObservationService
  computerUseBlocked?: () => boolean
  onComputerOverlayChanged?: () => void
  desktopCoordinator?: DesktopCoordinator
  registerComputerUseTools?: (tool: ComputerUseTool) => () => void
  web2term?: { binding: Web2termSessionBinding; connection: Web2termConnection }
  /** Shared desktop relay connection so non-web2term sessions can mount a web2term terminal too. */
  web2termConnection?: Web2termConnection | null
  checkWeb2termSlot?: (binding: Web2termSessionBinding) => void
  onMountedWeb2termClosed?: (binding: Web2termSessionBinding, unconfirmed: boolean) => void
  /**
   * Which chat site this session starts on.
   *
   * Required. A default would let a DeepSeek session inherit ChatGPT's partition and URL
   * patterns, which fails as "signed into the wrong account" rather than as an error.
   *
   * This is the STARTING site, not a permanent property: the user can switch platforms from
   * inside the chat and both views stay alive. See `embeds`.
   */
  platform: ChatPlatform
  id?: string
  groupId?: string | null
  initialAccountId?: string
  accountSendCoordinator?: AccountSendCoordinator
  acquireSharedCommand?: (record: ExecutionRecord, resourceKey: string, signal: AbortSignal, onWaiting: (reason: string) => void) => Promise<() => void>
  excludedGroupAccountIds?: (platformId: string) => ReadonlySet<string>
  onGroupAssistantSettled?: (
    text: string,
    groupTurnId?: string,
    externalReplyId?: string | null,
    conversationId?: string | null,
    options?: {
      interim?: boolean
      waitingReason?: string
      keepTaskOpen?: boolean
      continueTask?: boolean
      endTask?: boolean
      taskCompleted?: boolean
    }
  ) => string | undefined
  onGroupTurnResumed?: (groupTurnId: string) => void
  onGroupTurnRerun?: (groupTurnId: string) => boolean | void
  onGroupTaskContinued?: (text: string, conversationId: string | null, reason: 'user' | 'clarification' | 'auto') => string | undefined
  onGroupTaskConversationBound?: (conversationId: string) => void
  onGroupTaskCleared?: () => void
  onGroupSendAnchored?: (groupTurnId: string, conversationId: string | null, baselineReplyId: string | null) => void
  onGroupTurnConversationBound?: (groupTurnId: string, conversationId: string) => void
  onGroupLateReplyAvailable?: (groupTurnId: string | undefined, conversationId: string | null, baselineReplyId: string | null, externalReplyId: string) => void
  onGroupPageReloaded?: (conversationId: string | null) => void
  shouldEndGroupTaskOnReply?: (text: string) => boolean
  willReleaseGroupJoinBarrier?: (groupTurnId: string) => boolean
  onGroupTurnStopped?: (groupTurnId: string, error?: string) => void
  prepareGroupQuestionTurn?: (questionMessageId: string, fromGroupModal: boolean) => string | undefined
  onGroupQuestionAnswered?: (groupTurnId: string, answerText: string, conversationId: string | null) => boolean
  onGroupQuestionTurnCancelled?: (groupTurnId: string) => void
  onGroupQuestionDismissed?: (questionMessageId: string) => void
  onGroupDirectUserMessage?: (text: string) => void
  onGroupExecutionChanged?: (records: ExecutionRecord[]) => void
  onGroupPendingQuestionChanged?: () => void
  onGroupUsageLimitChanged?: () => void
  onGroupHumanVerificationChanged?: () => void
  onGroupLoginRequiredChanged?: () => void
  onGroupBackgroundResult?: (summary: string) => void
  onGroupAccountChanged?: (platformId: string, accountId: string) => void
  createdAt?: number
  customTitle?: string
  projectId?: string | null
  initialUrl?: string
  initialConversationId?: string | null
  initialClaudeWorkspace?: string
  initialGeminiWorkspace?: string
  initialDeepseekWorkspace?: string
  initialChatgptWorkspace?: string
  initialAistudioWorkspace?: string
  initialPaused?: boolean
  initialPromptInjectionEnabled?: boolean
  initialLocalCwd?: string
  portable?: { root: string; workspaceDirectory: string; localReference: string; awaitingDirectory: boolean; sshReconnectEndpoint?: string }
  initialSshHostId?: string
  initialSshAttached?: boolean
  initialSshReconnect?: boolean
  initialSshCwd?: string
  initialSendDelaySeconds?: number
  initialSendDelayCustomized?: boolean
  initialPrimaryTerminalRole?: string
  store: ConversationStore
  localMachineId: string
  initialMode: ExecutionMode
  /**
   * SSH proxy, theme and desktop preferences are read here. Embed proxies are applied by
   * `index.ts` directly, per platform, and the theme is pushed to every view as it changes —
   * this callback is what a view created LATER reads, so it does not have to be told twice.
   * `embedProxy` is typed as the map it now is rather than omitting it, so this dependency
   * keeps mirroring `AppSettings` instead of becoming its own narrower shape that silently
   * drifts.
   */
  settings: () => { embedProxy: Record<string, string>; sshProxy: string; theme: AppTheme } & Partial<ComputerUsePreferences>
  onSummaryChanged: () => void
  onTransfersChanged: () => void
  terminalNoteAccount?: () => TerminalNoteAccount | null
  terminalNoteHasConflict?: (ownerKey: string, account: TerminalNoteAccount, noteId: string, remoteRevision: number | null) => boolean
  onTerminalNotesSaved: (owner: TerminalNotesOwner) => void
  onPendingQuestionsChanged: (id: string, platformId: string, count: number) => void
  onHumanVerificationChanged?: (id: string, platformId: string, active: boolean, kind?: PageHumanVerificationKind) => void
  onUsageLimitChanged?: (id: string, platformId: string, active: boolean) => void
  onTaskCompleted: (id: string, groupId?: string) => boolean | void
  onActivate: (id: string) => void
  /**
   * The ACTIVE platform's view loaded its page for the first time.
   *
   * Startup uses this to close the splash window: the splash must not go away on a
   * timer, because a cold page on a slow network takes seconds and the user would
   * then stare at a blank workspace instead of the animation. Background platforms
   * deliberately do not report here - nobody is waiting on a page they cannot see.
   */
  onEmbedReady?: () => void
}

function encryptSecret(password: string): string {
  if (password === '') return ''
  try {
    if (!safeStorage.isEncryptionAvailable()) return ''
    return safeStorage.encryptString(password).toString('base64')
  } catch {
    return ''
  }
}

function decryptSecret(secret: string): string {
  if (secret === '') return ''
  try {
    if (!safeStorage.isEncryptionAvailable()) return ''
    return safeStorage.decryptString(Buffer.from(secret, 'base64'))
  } catch {
    return ''
  }
}

/**
 * Turn a mysql2 failure into one line a user can act on.
 *
 * mysql2 errors carry a `code` for the common causes (bad password, host unreachable,
 * unknown host) and a message that is already specific; the code is what makes the
 * difference between "it failed" and "the password is wrong". Anything without a code
 * falls back to the message, so an unexpected failure is still readable rather than blank.
 */
function mysqlErrorMessage(error: unknown): string {
  const record = error as { code?: unknown; message?: unknown }
  const message = typeof record?.message === 'string' ? record.message.trim() : ''
  switch (record?.code) {
    case 'ER_ACCESS_DENIED_ERROR':
      return `用户名或密码不正确。${message}`
    case 'ER_DBACCESS_DENIED_ERROR':
      return `当前用户没有查看数据库的权限。${message}`
    case 'ECONNREFUSED':
      return `无法连接：目标端口拒绝连接，请确认 MySQL 已启动并允许远程访问。${message}`
    case 'ETIMEDOUT':
    case 'PROTOCOL_SEQUENCE_TIMEOUT':
      return `连接超时：请确认主机地址、端口和防火墙设置。${message}`
    case 'ENOTFOUND':
      return `找不到主机：请检查主机地址是否正确。${message}`
    case 'ER_NOT_SUPPORTED_AUTH_MODE':
      return `服务器要求的认证方式不受支持。${message}`
    default:
      return message === '' ? '连接失败，请检查连接信息。' : message
  }
}
function normalizeProxy(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
}

export class SessionRuntime {
  private readonly continuity: ConversationContinuity
  private pendingCompaction: { conversationId: string; url: string } | null = null
  private readonly compactions = new Map<string, ConversationCompaction>()
  private readonly accountWorkspaces = new Map<AccountPlatformId, { accountId: string; locations: Map<string, string> }>()
  private readonly observedGeminiModels = new Map<string, string | null>()
  private readonly geminiBaselineModels = new Map<string, GeminiPreferredModel>()
  private pendingGeminiHomeBaseline: { account: string | undefined; mode: GeminiComposerMode; value: string; label: string; at: number } | null = null
  private lastObservedGeminiConversationId: string | null = null
  private readonly geminiAutoRestoreCooldown = new Map<string, { until: number; kind: 'ok' | 'fail' }>()
  private switchingAccountPlatform: string | null = null

  private accountWorkspace(platformId: AccountPlatformId): { accountId: string; locations: Map<string, string> } {
    return this.accountWorkspaces.get(platformId)!
  }

  private accountIdFor(platformId: AccountPlatformId): string {
    return this.accountWorkspace(platformId).accountId
  }

  private accountLocations(platformId: AccountPlatformId): Map<string, string> {
    return this.accountWorkspace(platformId).locations
  }

  private accountScope(platformId: string): string | undefined {
    if (!supportsPlatformAccounts(platformId)) return undefined
    const accountId = this.accountIdFor(platformId)
    return accountId === DEFAULT_PLATFORM_ACCOUNT_ID ? undefined : accountId
  }

  private get compactionScope(): string {
    return supportsPlatformAccounts(this.activePlatformId) ? this.accountIdFor(this.activePlatformId) : DEFAULT_PLATFORM_ACCOUNT_ID
  }

  private get compaction(): ConversationCompaction | undefined {
    return this.compactions.get(this.compactionScope)
  }
  private readonly conversationTools: ConversationTools
  /** Main-process backends register only the desktop actions they can actually execute. */
  readonly computerUseTool: ComputerUseTool
  private readonly redisReader = new RedisReader()
  readonly id: string
  readonly createdAt: number
  readonly runner: CommandRunner
  readonly ssh: SshManager
  readonly backgroundTasks = new BackgroundTasks(state => {
    this.refreshChatGptBackgroundRendering?.()
    this.send(IpcChannels.backgroundTasksChanged, state)
    const activeCount = state.tasks.filter(task => ['checking', 'running'].includes(task.status)).length
    if (activeCount !== this.lastActiveBackgroundTaskCount) {
      this.lastActiveBackgroundTaskCount = activeCount
      this.options.onSummaryChanged()
    }
    this.taskBackgroundWait?.reconcile()
    if (this.taskCoordinator) {
      try { this.taskCoordinator.reconcileCompletionDependencies(this.activePlatformId, state.tasks) }
      catch { this.taskCoordinator.fail(this.activePlatformId, this.embed?.getState().conversationId ?? null) }
    }
    this.reconcileDeferredGroupTurn()
  },
    stored => this.persistBackgroundTask(stored), (owner, target) => this.backgroundStartupNotification(owner, target),
    id => this.deletePersistedBackgroundTask(id), id => this.backgroundTaskResults.discardTask(id))
  private readonly backgroundTaskResults = new BackgroundTaskResults({
    current: (task, owner) => this.backgroundNotificationCurrent(task, owner),
    canSend: (owner, task) => {
      if (this.disposed || this.activePlatformId !== owner.platformId || !this.runner.canSendAutomaticResult()) return false
      if (this.focusSending || this.mailNotifications?.busy || this.toolPromptReads?.busy || this.scheduledTaskTools?.busy || this.runner.hasInFlightWork()) return false
      if (task.taskContext && ((!this.active && !this.canRunConversationInBackground(owner.platformId)) || !this.getComputerUseCapability(owner.platformId).scopeSupported ||
        !['waiting-model', 'responded'].includes(this.taskCoordinator.current(owner.platformId)?.progress?.phase ?? ''))) return false
      if (owner.accountId !== undefined && (!supportsPlatformAccounts(owner.platformId) || this.accountIdFor(owner.platformId) !== owner.accountId)) return false
      const entry = this.activeEmbed()
      if (entry.conversationId === owner.conversationId && (!entry.embed?.contents() || !this.terminalRequested)) {
        this.loadEmbed(entry.platform.id)
        if (this.runner.hasInFlightWork()) return false
      }
      const embed = entry.embed
      const status = embed?.getInterceptorStatus(), page = embed?.getState()
      return Boolean(page?.conversationId === owner.conversationId && !page.isLoading &&
        status?.installed && status.enabled && !status.pendingQuestion)
    },
    send: async (text, owner, task, signal) => {
      if (this._groupId) this.options.onGroupBackgroundResult?.(text)
      const route = { sessionId: this.id, platformId: owner.platformId, conversationId: owner.conversationId, accountId: owner.accountId }
      const isDot = owner.platformId === 'chatgpt' && owner.conversationId.startsWith('dot:')
      const targetTurn = !isDot && this.groupTurn &&
        this.groupTurn.entry === this.embeds.get(owner.platformId) &&
        this.groupTurn.conversationId === owner.conversationId &&
        (owner.accountId === undefined || (supportsPlatformAccounts(owner.platformId) && this.accountIdFor(owner.platformId) === owner.accountId))
        ? this.groupTurn
        : null
      const outcome = await (isDot
        ? (() => {
            const messageId = this.backgroundTasks.sourceMessageId(task.id, owner)
            if (!messageId) return Promise.resolve('stale' as const)
            return this.enqueueTaskResult(text, route, signal,
              () => this.activePlatformId === 'chatgpt' && (owner.accountId === undefined || this.accountIdFor('chatgpt') === owner.accountId) &&
                this.backgroundNotificationCurrent(task, owner), undefined, { dotToolMessageId: messageId, dotBackgroundResult: true })
          })()
        : task.taskContext
          ? this.enqueueTaskResult(text, route, signal,
            () => (this.active || this.canRunConversationInBackground(owner.platformId)) && !this.taskEnded && this.activePlatformId === owner.platformId && this.backgroundNotificationCurrent(task, owner),
            task.id + ':' + (task.deliveryStatus ?? 'finished'))
          : this.enqueueRawResult(text, route, { conversationId: owner.conversationId, requireIdle: true }, signal))
      if (targetTurn && this.groupTurn === targetTurn) {
        if (outcome === 'ok') {
          this.resumeDeferredGroupTurn(targetTurn.entry)
        } else if (outcome === 'stuck' || outcome === 'insert-failed' || outcome === 'unknown') {
          if (targetTurn.deferredReply) {
            this.interruptGroupTurn(targetTurn.entry, '后台任务结果自动回传未确认，请切入成员视图核对后再继续。')
          }
        }
      }
      return outcome
    },
    onStatus: (id, status, message, kind) => this.backgroundTasks.setDelivery(id, status, message, kind),
    onOutcome: (task, outcome) => {
      try {
        if (task.taskContext && outcome !== 'busy' && outcome !== 'no-composer') this.taskCoordinator.noteBackgroundDelivery(task.taskContext, outcome !== 'ok')
      } catch { if (task.taskContext) this.taskCoordinator.fail(task.taskContext.platformId, task.taskContext.conversationId) }
    },
    onIdle: () => queueMicrotask(() => { this.flushTaskTools(); void this.taskProgression?.wake(); this.reconcileDeferredGroupTurn() }),
    latest: id => this.backgroundTasks.getState().tasks.find(task => task.id === id)
  })
  /** User-opened terminals beside the model's; each takes the transport and directory it has right now. */
  readonly extraTerminals = new ExtraTerminals({
    target: () => this.extraTerminalTarget(),
    openSsh: (hostId, cwd, size) => this.ssh.openExtraPty(hostId, cwd, size),
    sshHome: (hostId) => this.ssh.remoteHome(hostId),
    onChanged: (state) => this.send(IpcChannels.extraTerminalsChanged, state)
  })
  readonly mountedTerminals: MountedTerminals
  private primaryTerminalRole = ''

  window: BrowserWindow | null = null
  environment: EnvironmentInfo = nodeFallback()
  private readonly remoteRipgrep = new RemoteRipgrepSetup(state => this.send(IpcChannels.remoteRipgrepChanged, state))
  private remoteRipgrepProbePending = false
  private remoteRipgrepSend: { connectionId: string; controller: AbortController } | null = null
  environmentScope: Pick<TerminalNotes, 'scope' | 'hostId' | 'label'> = {
    scope: 'local',
    hostId: '',
    label: '本机'
  }

  /**
   * One embedded view per chat platform, ALL kept alive.
   *
   * WHY NOT ONE VIEW THAT GETS REPLACED
   * -----------------------------------
   * The obvious design is to rebuild the session when the user switches models. That would
   * call `dispose()`, which tears down `ssh` and the terminal â€” so switching models would
   * silently drop a live SSH connection, clear the terminal scrollback, and lose the
   * conversation on both sides. `SessionRuntime` owns the machine (terminal, SSH, environment
   * probe) as well as the chat, so the chat is the part that must be swappable in place.
   *
   * Keeping both views alive costs one extra WebContents and makes switching a visibility
   * change: each platform keeps its own conversation, its own scroll position, and its own
   * in-flight reply. The same reasoning as "one terminal, not one per conversation" â€” the
   * expensive shared thing (the machine) does not move when only the model changes.
   */
  private readonly embeds = new Map<string, PlatformEmbed>()
  private activePlatformId: string
  private preferredSendDelaySeconds: number
  private sendDelayCustomized: boolean
  private promptInjectionEnabled: boolean
  private remoteShell: RemoteShell | null = null
  private sshTerminalResetting = false
  readonly web2term: Web2termShell | null
  private customTitle: string
  private projectId: string | null
  private _groupId: string | null = null
  private lastGroupPendingQuestionKey = ''
  private groupSend: { request: GroupTurnRequest; entry: PlatformEmbed } | null = null
  private groupTurn: {
    id: string
    entry: PlatformEmbed
    conversationId: string | null
    acceptUnscopedReply?: boolean
    matchOriginTurnId?: string
    deferredReply?: {
      messageId: string
      text: string
      externalReplyId: string | null
      conversationId: string | null
      completed?: boolean
    } | null
  } | null = null
  private groupTask: {
    entry: PlatformEmbed
    conversationId: string | null
    originTurnId: string
    lastExternalReplyId: string | null
  } | null = null
  private readonly groupExecutionOwners = new Map<string, string>()
  private groupExecutionStartedAt = Date.now()
  private sshCwd: string
  private lastPersistedLocalCwd: string
  private lastReportedLocalDirectoryMissing = false
  private lastDirectoryNotes: TerminalNotes | null = null
  private disposed = false
  private unsubscribeWindowsHelper: (() => void) | null = null
  private unregisterComputerUseTools: (() => void) | null = null
  private active = false
  private terminalRequested = false
  private pageLifecycleEpoch = 0
  private idleBackgroundTimers?: Map<string, ReturnType<typeof setTimeout>>
  private idleBackgroundChecks?: Map<string, { invalidated: boolean }>
  // The developer A/B measures the original policy and temporarily controls the same setting.
  private readonly refreshChatGptBackgroundRendering = !app.isPackaged &&
    process.env.WEB2TERM_RENDERER_DIAG === '1' && process.env.WEB2TERM_RENDERER_DIAG_THROTTLE === '1'
    ? undefined : () => this.updateChatGptBackgroundRendering()
  private lastSummaryTaskRunning = false
  private lastActiveBackgroundTaskCount = 0
  private embedVisible = false
  private hasRealSlotBounds = false
  private snapshotHideInFlight = false
  /** Orders hide requests, so a late snapshot never hides a page that was shown again meanwhile. */
  private embedSnapshotSerial = 0
  private lastBoundsDiagSig = ''
  /**
   * Last rectangle the renderer reported for the slot.
   *
   * Kept because a platform view can be created AFTER the renderer last measured: the
   * `ResizeObserver` only fires on a resize, so nothing would tell the new view where the slot
   * is and it would appear at its default size. Applying the remembered rectangle at creation
   * keeps that from depending on a second renderer round-trip.
   */
  private lastBounds: EmbedBounds | null = null
  private readonly deferredCommands = new Map<string, ParsedAction>()
  /** Keep async execution diagnostics with their source platform after the user switches views. */
  private readonly commandDiagnosticPlatforms = new Map<string, ChatPlatform>()
  /**
   * The last thing the user asked for, held until the conversation has an id.
   *
   * The first message of a new chat is sent while the SPA is still at `/`; the `/c/<id>`
   * URL appears only AFTER the send. So the goal is captured on send and associated
   * here, and `onConversation` flushes it â€” the same ordering problem
   * `deferredCommands` exists for.
   */
  private pendingGoal = ''
  private readonly focusChat: FocusChat
  private readonly conversationReview: ConversationReview
  private reviewError: { ownerKey: string; message: string } | null = null
  private taskEnded = false
  private stoppingTask: Promise<InterceptorStatus> | null = null
  private computerUseStop: Promise<void> | null = null
  private readonly completedTaskNotifications = new Set<string>()
  private readonly usageLimitNotifications = new Map<string, string>()
  private readonly activeHumanVerifications = new Set<string>()
  private readonly humanVerificationNotifiedAt = new Map<string, number>()
  private readonly computerOverlayLifetime = new ComputerOverlayLifetime()
  private readonly taskCoordinator: TaskCoordinator
  private readonly taskProgression: TaskProgression
  private readonly taskBackgroundWait: TaskBackgroundWait
  private readonly taskContinuity: TaskContinuityService
  private pendingTaskCommand: { command: ParsedAction; lease: TaskLease } | null = null
  private pendingTaskComputer: ComputerUseStepRequest | null = null
  private pendingTaskReply: { lease: TaskLease; messageId: string; kind: 'response' | 'question' } | null = null
  private legacyToolSend: { context: TaskToolContext; abort: AbortController } | null = null
  /** All messages that mutate an AI conversation share this FIFO lane. */
  private readonly aiOutboundQueue = new AiOutboundQueue()
  /** One lane per side page (question chat, compaction page), keyed by webContents id. */
  private readonly pageQueues = new Map<number, AiOutboundQueue>()
  /** Queued composer messages that finished unsent; the focus view restores their drafts. */
  private readonly focusQueueFailures: (FocusOutboundFailure & { owner: AiOutboundOwner })[] = []
  /** Composer messages still in the main lane (or blocking it), by queue item id: what to hand back if unsent. */
  private readonly pendingFocusSends = new Map<string, { requestId: string; text: string; reviewOwnerKey?: string; attachments: { name: string; size: number }[] }>()
  /** Blocked Dot foreground tool results whose delivery can be verified against the original chat. */
  private readonly blockedDotDeliveries = new Map<string, {
    owner: AiOutboundOwner
    dotToolMessageId: string
    path: string
    generation: number
    taskContext?: TaskToolContext
    commandMessageId?: string
  }>()
  private blockedConfirmError: { itemId: string; message: string } | null = null
  private focusSending = false
  private focusFileRequest: { token: string; ownerKey: string } | null = null
  private focusFileCache: { token: string; ownerKey: string; file: CapturedFocusFile } | null = null
  private readonly mailNotifications = new MailNotifications({
    observe: call => this.observeFocusTool('send_email', call),
    mail: () => this.options.qqMail,
    current: call => this.mailNotificationCurrent(call),
    send: (text, call, signal, current) => this.enqueueTaskResult(text,
      { sessionId: this.id, platformId: this.activePlatformId, conversationId: call.conversationId }, signal, current, 'send_email:' + call.messageId,
      call.conversationId.startsWith('dot:') ? { dotToolMessageId: call.messageId } : undefined),
    note: message => this.runner.refreshTerminal(message)
  })
  private readonly toolPromptReads = new ToolPromptReads({
    observe: call => this.observeFocusTool('read_tool_prompt', call),
    current: call => this.toolPromptReadCurrent(call),
    lookup: name => this.fullToolPrompt(name, this.activePlatformId),
    send: (text, call, signal, current) => this.enqueueTaskResult(text,
      { sessionId: this.id, platformId: this.activePlatformId, conversationId: call.conversationId },
      signal, current, 'read_tool_prompt:' + call.messageId,
      call.conversationId.startsWith('dot:') ? { dotToolMessageId: call.messageId } : undefined),
    note: message => this.runner.refreshTerminal(message)
  })
  private readonly scheduledTaskTools = new ScheduledTaskTools({
    observe: call => this.observeFocusTool('scheduled_task', call),
    current: call => !!call.sourceSubmissionId && this.toolPreferences().scheduledTasksEnabled &&
      this.toolPromptReadCurrent({ ...call, sourceSubmissionId: call.sourceSubmissionId }),
    // A deferred scheduled run waits for this tool reply; wake the scheduler once it settles.
    send: (text, call, signal, current) => this.enqueueTaskResult(text,
      { sessionId: this.id, platformId: this.activePlatformId, conversationId: call.conversationId }, signal, current, 'scheduled_task:' + call.messageId,
      call.conversationId.startsWith('dot:') ? { dotToolMessageId: call.messageId } : undefined)
      .finally(() => this.options.scheduledTasks?.wake()),
    note: message => this.runner.refreshTerminal(message)
  })
  private scheduledSendAbort: AbortController | null = null
  private scheduledSubmission: { task: ScheduledTask; runId: string; text: string; autonomousTaskId: string | null } | null = null
  private readonly projectRuleSessions = new Map<string, ProjectRuleTurn & {
    handledMessages: Set<string>
    lastSubmissionId: string | null
    waitingRules?: { call: ToolPromptReadCall; embed: ChatGptEmbed; isActive: () => boolean }
  }>()
  private readonly lastSubmissions = new Map<string, string>()
  private taskRecoverySend: { request: TaskResumeRequest; text: string; pageEpoch: string; acknowledged: boolean } | null = null
  /** One 继续原任务 at a time: a forced resume waits for the app's own work, and a second click must not send twice. */
  private resumingTask = false
  private focusUiRecovering = false
  private focusUiRecoveredTurn: { platformId: string; conversationId: string; turnId: string } | null = null
  private focusRevision: { token: string; platformId: string; conversationId: string; turnIds: string[]; messageIds: string[]; acknowledged: boolean } | null = null
  private focusUploadAbort: AbortController | null = null
  /** Clean chat turns waiting for a brand-new conversation to receive its URL/id. */
  private readonly pendingConversationMessages = new Map<
    string,
    Array<{
      role: 'user' | 'assistant'
      text: string
      sourceMessageId: string | null
      attachments: ConversationImageAttachmentInput[]
      focusTurnId?: string
    }>
  >()
  private readonly pendingContextUsage = new Map<string, Map<string, ContextUsageEntry>>()

  constructor(private readonly options: SessionRuntimeOptions) {
    this.web2term = options.web2term ? new Web2termShell(options.web2term.binding, options.web2term.connection, !!options.portable) : null
    if (this.web2term) {
      const windows = this.web2term.kind === 'windows'
      this.environment = { ...FALLBACK_ENVIRONMENT, kind: windows ? 'windows' : 'posix', osCaption: windows ? 'Windows' : '', shellPath: windows ? '' : '/bin/sh', powerShellExe: windows ? 'PowerShell' : '', workingDirectory: '', remoteName: this.web2term.binding.deviceName, remoteTarget: this.web2term.binding.agentId }
      this.environmentScope = { scope: 'ssh', hostId: this.web2term.hostId, label: this.web2term.binding.deviceName || this.web2term.binding.agentId }
    }
    this.id = options.id ?? randomUUID()
    this._groupId = options.groupId ?? null
    this.primaryTerminalRole = normalizeTerminalRole(options.initialPrimaryTerminalRole)
    this.mountedTerminals = new MountedTerminals({
      sessionId: this.id,
      store: options.store,
      localMachineId: options.localMachineId,
      portable: !!options.portable,
      web2termConnection: options.web2termConnection ?? options.web2term?.connection ?? null,
      defaultSendDelaySeconds: () => this.preferredSendDelaySeconds,
      defaultSshProxy: () => options.settings().sshProxy,
      normalizeProxy,
      encryptSecret,
      decryptSecret,
      verifySshHost: (target, key, automatic, signal) =>
        verifySshHost(options.store, target.host, target.port, key, automatic, async (message, fingerprints) => {
          if (!this.window || this.window.isDestroyed()) return false
          return await options.appDialogs.show(this.window, {
            tone: fingerprints.previous ? 'danger' : 'warning',
            message,
            fingerprints,
            detail: '请通过独立的可信渠道与管理员核对指纹。指纹不一致时请取消连接。',
            buttons: ['取消', '已核对，信任并连接']
          }, signal) === 1
        }, signal),
      checkWeb2termSlot: (binding) => {
        if (options.checkWeb2termSlot) options.checkWeb2termSlot(binding)
      },
      onWeb2termClosed: (binding, unconfirmed) => {
        options.onMountedWeb2termClosed?.(binding, unconfirmed)
      },
      onChanged: () => {
        if (this.disposed) return
        this.send(IpcChannels.mountedTerminalsChanged, this.getMountedTerminalsState())
        this.syncActiveCommandBadge()
        this.options.onSummaryChanged()
      },
      onPromptChanged: () => {
        if (this.disposed) return
        this.pushPromptPartsToEmbeds()
      }
    })
    this.continuity = new ConversationContinuity(this.id, options.store)
    this.conversationTools = new ConversationTools(this.id, options.store)
    const workspaceInputs: Record<AccountPlatformId, string | undefined> = {
      claude: options.initialClaudeWorkspace,
      gemini: options.initialGeminiWorkspace,
      deepseek: options.initialDeepseekWorkspace,
      chatgpt: options.initialChatgptWorkspace,
      aistudio: options.initialAistudioWorkspace
    }
    const savedAccountIds = new Map<string, Set<string>>()
    for (const platformId of ACCOUNT_PLATFORM_IDS) {
      const raw = workspaceInputs[platformId]
      const accounts = listPlatformAccounts(options.store, platformId)
      savedAccountIds.set(platformId, new Set(accounts.map(account => account.id)))
      const workspace = restorePlatformWorkspace(platformId, raw, accounts)
      if (!raw && options.platform.id === platformId && options.initialAccountId && accounts.some(account => account.id === options.initialAccountId && !account.cleanupPending)) {
        workspace.accountId = options.initialAccountId
      }
      if (!raw && options.platform.id === platformId && options.initialUrl) {
        const legacyLocation = platformConversationLocation(platformId, options.initialUrl)
        if (legacyLocation) workspace.locations.set(workspace.accountId, legacyLocation.url)
      }
      this.accountWorkspaces.set(platformId, workspace)
      this.conversationTools.setAccountScope(platformId, this.accountScope(platformId))
    }
    this.computerUseTool = new ComputerUseTool(() => this.refreshComputerUseCapabilities(), options.desktopCoordinator)
    this.focusChat = new FocusChat(this.id, options.store)
    this.conversationReview = new ConversationReview(options.store, this.id)
    this.taskCoordinator = new TaskCoordinator(this.id, options.store, (state, completedNow) => {
      this.refreshChatGptBackgroundRendering?.()
      this.recordFocusComputer(state)
      if (state.task) this.computerOverlayLifetime.update(state.task)
      this.taskProgression?.reconcile()
      this.taskBackgroundWait?.reconcile()
      this.backgroundTaskResults.reconcile()
      this.runner?.reconcileTaskTools()
      options.desktopCoordinator?.reconcile()
      if (this.legacyToolSend && !this.taskToolCurrent(this.legacyToolSend.context)) this.legacyToolSend.abort.abort()
      queueMicrotask(() => this.flushTaskTools())
      this.refreshComputerUseStepContext(state.platformId)
      if (state.task?.status === 'completed') {
        void this.embeds.get(state.platformId)?.embed?.endTask()
        if (completedNow && state.platformId === this.activePlatformId) {
          this.notifyTaskCompleted(state.task.modelCompletion ? '任务已完成' : state.task.completion?.report?.summary ?? '任务已完成',
            state.task.modelCompletion?.messageId)
        }
      }
      if (state.platformId === this.activePlatformId) {
        this.send(IpcChannels.autonomousTaskChanged, state)
        if (this.active) options.onComputerOverlayChanged?.()
      }
    })
    this.taskBackgroundWait = new TaskBackgroundWait({ coordinator: this.taskCoordinator,
      tasks: () => this.backgroundTasks.getState().tasks, consume: (id, kinds) => this.backgroundTaskResults.consume(id, kinds) })
    this.taskContinuity = new TaskContinuityService(this.taskCoordinator)
    this.taskProgression = new TaskProgression({
      coordinator: this.taskCoordinator,
      onLateReceipt: (request, event) => this.recordFocusComputerReceipt(request, event),
      isCurrent: lease => !this.disposed && this.active && lease.sessionId === this.id &&
        lease.platformId === this.activePlatformId && this.embeds.get(lease.platformId)?.embed?.getState().conversationId === lease.conversationId &&
        !options.computerUseBlocked?.() && this.getComputerUseCapability(lease.platformId).scopeSupported && this.getComputerUseCapability(lease.platformId).computerUseEnabled,
      canRun: lease => !options.computerUseBlocked?.() && !this.taskCoordinator.waitingForUser(lease.platformId) && !!this.runner?.canSendAutomaticResult() && !this.focusSending && !this.backgroundTaskResults.isSending &&
        !this.embeds.get(lease.platformId)?.embed?.getInterceptorStatus().pendingQuestion,
      machine: lease => this.taskToolMachine(lease.platformId),
      acquire: async (call, lease, signal, waiting) => {
        if (!options.desktopCoordinator || call.action === 'wait_for' && ['background_ready', 'background_finished'].includes(call.parameters.condition as string)) return null
        return options.desktopCoordinator.acquire({ owner: { ...lease, machineId: this.taskToolMachine(lease.platformId).id }, kind: 'desktop', signal,
          current: () => this.taskCoordinator.owns(lease) && !this.disposed && this.active && this.activePlatformId === lease.platformId &&
            this.embeds.get(lease.platformId)?.embed?.getState().conversationId === lease.conversationId && this.getComputerUseCapability(lease.platformId).enabled,
          eligible: () => this.runner.canSendAutomaticResult() && !this.focusSending && !this.backgroundTaskResults.isSending && this.getComputerUseCapability(lease.platformId).available &&
            !this.embeds.get(lease.platformId)?.embed?.getInterceptorStatus().pendingQuestion,
          keep: () => this.keepDesktopLease(lease), waiting })
      },
      invoke: (call, lease, signal, step, permit) => {
        if (['focus_window', 'open', 'launch_app', 'list_windows', 'inspect_interactions'].includes(call.action)) options.computerUseObservations?.invalidateInput(this.computerUseTool, lease)
        return this.computerUseTool.invoke(call, {
          lease,
          step,
          desktopPermit: permit,
          capability: () => this.getComputerUseCapability(lease.platformId),
          isCurrent: () => this.taskCoordinator.owns(lease) && !this.taskCoordinator.waitingForUser(lease.platformId) && !this.disposed && this.active &&
            this.activePlatformId === lease.platformId && this.embeds.get(lease.platformId)?.embed?.getState().conversationId === lease.conversationId &&
            (!permit || !!options.desktopCoordinator?.authorizes(permit, lease, 'desktop')),
          waitForBackground: parameters => this.taskBackgroundWait.wait(parameters, { lease, step, signal,
            isCurrent: () => this.taskCoordinator.owns(lease) && !this.disposed && this.active && this.activePlatformId === lease.platformId &&
              this.embeds.get(lease.platformId)?.embed?.getState().conversationId === lease.conversationId && this.getComputerUseCapability(lease.platformId).enabled }),
          signal
        })
      },
      continuity: (call, result, lease, stepId) => this.taskContinuity.computer(call, result, lease, stepId),
      diagnosticContext: lease => {
        const capability = this.getComputerUseCapability(lease.platformId)
        const live = this.taskCoordinator.owns(lease) && this.active && !this.disposed && this.activePlatformId === lease.platformId &&
          capability.scopeSupported && capability.computerUseEnabled && this.embed.getInterceptorStatus().enabled
        return { actions: live && capability.available ? capability.actions : [],
          otherTools: live ? fileReadingPlatform(lease.platformId) && !this.web2term && this.toolPreferences(lease.platformId).fileReadingEnabled ? ['command', 'read_files'] : ['command'] : [] }
      },
      send: async (text, lease, signal, references, stepId) => {
        const embed = this.embeds.get(lease.platformId)?.embed
        if (!embed) return 'no-composer'
        const current = (): boolean => !signal.aborted && !this.disposed && !this.taskEnded && this.active && this.activePlatformId === lease.platformId &&
          this.taskCoordinator.owns(lease) && this.embeds.get(lease.platformId)?.embed === embed && embed.getState().conversationId === lease.conversationId
        if (!current()) return 'stale'
        const dot = embed.isDotPage()
        const step = dot ? this.taskCoordinator.current(lease.platformId)?.progress?.currentStep : null
        if (dot && step?.id !== stepId) return 'stale'
        const dotToolMessageId = step?.sourceMessageId
        const sourceId = lease.taskId + ':' + lease.generation + ':' + stepId
        if (!references?.length) return this.enqueueTaskResult(text, lease, signal, current, sourceId, { dotToolMessageId, computerResult: true })
        if (!options.computerUseObservations) return 'failed'
        let attachments: Awaited<ReturnType<NonNullable<typeof options.computerUseObservations>['prepare']>>
        try { attachments = await options.computerUseObservations.prepare(references, lease) }
        catch { return signal.aborted || !this.taskCoordinator.owns(lease) ? 'stale' : 'failed' }
        return this.enqueueTaskObservation(text, lease, signal, attachments, references[0].id, () =>
          current() && this.getComputerUseCapability(lease.platformId).enabled, sourceId, dotToolMessageId)
      },
      resultDelaySeconds: () => normalizeComputerResultDelay(this.toolPreferences().computerResultDelaySeconds),
      release: (references, lease) => options.computerUseObservations?.release(references, lease),
      onError: lease => this.taskCoordinator.fail(lease.platformId, lease.conversationId)
    })
    this.createdAt = options.createdAt ?? Date.now()
    this.customTitle = options.customTitle?.trim() ?? ''
    this.projectId = options.projectId ?? null
    this.sshCwd = options.initialSshCwd?.trim() ?? ''
    this.lastPersistedLocalCwd = options.initialLocalCwd?.trim() ?? ''
    this.activePlatformId = options.platform.id
    // Older sessions stored only the value, including defaults carried across a
    // platform switch. Treat their 3/6-second values as automatic; retain other
    // saved values (especially zero) as custom waits.
    this.sendDelayCustomized = options.initialSendDelayCustomized ??
      (options.initialSendDelaySeconds !== undefined && ![3, 6].includes(options.initialSendDelaySeconds))
    this.preferredSendDelaySeconds = this.sendDelayCustomized
      ? options.initialSendDelaySeconds ?? defaultTerminalSendDelaySeconds(this.activePlatformId)
      : defaultTerminalSendDelaySeconds(this.activePlatformId)
    this.promptInjectionEnabled = options.initialPromptInjectionEnabled ?? true

    this.computerUseTool.register(COMPLETE_TASK_ACTION, {
      validate: parameters => parseTaskCompletionClaim(parameters) ? null : 'complete_task 的逐项检查、证据引用或产物列表不符合约定。',
      execute: async (parameters, context) => {
        const claim = parseTaskCompletionClaim(parameters)
        const report = claim && context.lease && context.step && await this.taskCoordinator.evaluateCompletion(context.lease, context.step.id, claim,
          () => this.backgroundTasks.getState().tasks, context.signal)
        if (!report || !context.isCurrent() || context.signal?.aborted) throw new ComputerUseActionError({ code: 'inactive_context', execution: 'not_executed', message: '核对期间原任务已变化或取消，没有标记完成。' })
        if (report.state === 'rejected') throw new ComputerUseActionError({ code: 'verification_required', execution: 'executed', message: '目标仍需核对或存在未决事项；已保留部分结果，请按报告继续处理。', data: { completion_report: report, goal_verified: false } })
        return { message: '逐项核对与事实检查已通过；报告包含实际产物位置，确认回传原会话后才标记任务完成。', data: { completion_report: report, goal_verified: true, task_completed: false, awaiting_report_delivery: true } }
      }
    })

    for (const platform of CHAT_PLATFORMS) {
      // Restore platform locations independently of their live views.
      const isStarting = platform.id === options.platform.id
      if (supportsPlatformAccounts(platform.id)) {
        const entry = this.accountEmbedEntry(platform.id, this.accountIdFor(platform.id))
        if (isStarting && !entry.conversationId && options.initialConversationId && isEphemeralConversation(platform, options.initialConversationId)) {
          entry.localOnlyConversationId = options.initialConversationId
          entry.title = normalizePlatformConversationTitle(platform.id, options.store.conversationTitle(options.initialConversationId), platform.label)
        }
        this.embeds.set(platform.id, entry)
        continue
      }
      this.embeds.set(platform.id, {
        platform,
        embed: null,
        conversationId: isStarting ? options.initialConversationId ?? null : null,
        restoringConversationId: options.portable && isStarting ? options.initialConversationId ?? undefined : undefined,
        url: isStarting ? options.initialUrl ?? '' : '',
        title: isStarting && options.initialConversationId
          ? normalizePlatformConversationTitle(platform.id, options.store.conversationTitle(options.initialConversationId), platform.label)
          : ''
      })
    }
    this.ensureEmbed(options.platform.id)

    const portableRoot = options.portable?.root
    this.runner = new CommandRunner({
      store: options.store,
      onAdmissionChanged: () => options.desktopCoordinator?.reconcile(),
      acquireLocalCommand: (options.desktopCoordinator || options.acquireSharedCommand) ? async (record, signal, conditions) => {
        const platformId = record.taskContext?.platformId ?? this.commandDiagnosticPlatforms.get(record.conversationId)?.id ?? this.activePlatformId
        const terminalId = record.terminalId || PRIMARY_TERMINAL_ID
        const resourceKey = this._groupId ? this.resourceKeyForTerminal(terminalId) : null
        let releaseShared: (() => void) | null = null
        const current = (): boolean => conditions.current() && (!resourceKey || resourceKey === this.resourceKeyForTerminal(terminalId))
        try {
          if (resourceKey && options.acquireSharedCommand) {
            releaseShared = await options.acquireSharedCommand(record, resourceKey, signal, conditions.waiting)
            if (!current()) throw new Error('本机命令的执行环境已变化。')
          }
          if (!options.desktopCoordinator) {
            return { release: () => { releaseShared?.(); releaseShared = null } }
          }
          const owner: DesktopOwner = { sessionId: this.id, platformId, conversationId: record.conversationId,
            taskId: record.taskContext?.taskId ?? 'command:' + randomUUID(), generation: record.taskContext?.generation ?? 1, machineId: this.taskToolMachine(platformId).id }
          const permit = await options.desktopCoordinator.acquire({ owner, kind: 'command', signal,
            current: () => current() && this.activePlatformId === platformId && this.embeds.get(platformId)?.embed?.getState().conversationId === record.conversationId,
            eligible: conditions.eligible, keep: () => false, waiting: conditions.waiting })
          return {
            release: () => {
              try { permit.release() } finally { releaseShared?.(); releaseShared = null }
            }
          }
        } catch (error) {
          releaseShared?.()
          releaseShared = null
          throw error
        }
      } : undefined,
      needsRemoteCommandAdmission: () => !!this._groupId,
      acquireRemoteCommand: options.acquireSharedCommand ? async (record, signal, conditions) => {
        const terminalId = record.terminalId || PRIMARY_TERMINAL_ID
        const resourceKey = this.resourceKeyForTerminal(terminalId)
        const release = await options.acquireSharedCommand!(record, resourceKey, signal, conditions.waiting)
        if (signal.aborted || this.resourceKeyForTerminal(terminalId) !== resourceKey || !conditions.current()) {
          release()
          throw new Error('远端命令的执行环境已变化。')
        }
        return { release }
      } : undefined,
      currentConversationId: () => this.disposed ? null : this.embed.getState().conversationId,
      toolEnabled: (tool, conversationId) => {
        const preferences = this.conversationTools.read(this.activePlatformId, conversationId)
        return tool === 'files' ? preferences.fileReadingEnabled && this.anyTerminalSupportsFiles() : preferences.backgroundTasksEnabled
      },
      onCommandDiagnostic: (details) => {
        const owner = details.ownerConversationId
        const platform = (owner && this.commandDiagnosticPlatforms.get(owner)) || this.activePlatform
        if (owner && !this.commandDiagnosticPlatforms.has(owner)) {
          if (this.commandDiagnosticPlatforms.size >= 256) {
            this.commandDiagnosticPlatforms.delete(this.commandDiagnosticPlatforms.keys().next().value!)
          }
          this.commandDiagnosticPlatforms.set(owner, platform)
        }
        this.traceCommand(platform, details)
        if (details.event === 'delivery') {
          this.focusChat.delivery(platform.id, details.ownerConversationId ?? undefined, details.messageId,
            details.deliveryOutcome === 'background' ? 'background' : details.deliveryOutcome === 'ok' || details.deliveryOutcome === 'sent' ? 'sent' :
              details.deliveryOutcome === 'busy' ? 'blocked' : details.reason === 'superseded' ? 'superseded' : 'failed')
        }
      },
      sendRawToPage: async (text, context, commandResultConversationId, commandMessageId, current) => {
        // Both adapters bind the delivery to its source chat. Dot also pins the request bubble.
        if (!context) {
          const platformId = this.activePlatformId
          const dot = platformId === 'chatgpt' && this.embed.isDotPage()
          const rawOptions = (platformId === 'gemini' || dot) && commandResultConversationId
            ? { conversationId: commandResultConversationId, requireIdle: false, commandResult: true,
                ...(dot ? { dotToolMessageId: commandMessageId } : {}) } : undefined
          const owner = { sessionId: this.id, platformId, conversationId: rawOptions?.conversationId ?? this.embed.getState().conversationId }
          return this.enqueueRawResult(text, owner, rawOptions, undefined, commandMessageId)
        }
        const eligible = (): boolean => this.taskToolCurrent(context) && current?.() !== false
        if (!eligible()) return 'stale'
        const operation = { context, abort: new AbortController() }; this.legacyToolSend = operation
        try { return await this.enqueueTaskResult(text, context, operation.abort.signal, eligible,
          context.stepId + ':' + context.sourceMessageId, { commandResult: context.tool === 'command', dotToolMessageId: context.sourceMessageId }, context) }
        finally { if (this.legacyToolSend === operation) this.legacyToolSend = null }
      },
      usageLimitSummary: () => {
        const limit = this.activeEmbed().embed?.getUsageLimit?.()
        return limit ? formatUsageLimitSummary(limit, this.activePlatform.label) : null
      },
      taskTools: {
        current: context => this.taskToolCurrent(context),
        event: (context, event) => {
          try {
            if (context.tool === 'command' && event.stage === 'executing') options.computerUseObservations?.invalidateInput(this.computerUseTool, context)
            return this.taskCoordinator.noteToolStep(context, event)
          }
          catch { this.taskCoordinator.fail(context.platformId, context.conversationId); return false }
        },
        files: (context, sources) => {
          try { this.taskContinuity.files(context, sources) }
          catch (error) { this.taskCoordinator.fail(context.platformId, context.conversationId); throw error }
        },
      },
      onIdle: () => { options.desktopCoordinator?.reconcile(); this.flushTaskTools(); void this.taskProgression.wake(); this.refreshRemoteRipgrep(); this.reconcileDeferredGroupTurn() },
      fileContext: () => this.fileReadContext(),
      bindPortableFilePaths: portableRoot ? request => bindPortableFilePaths(portableRoot, request) : undefined,
      portableFileRequestIssue: portableRoot ? request => portableFileRequestIssue(portableRoot, request) : undefined,
      filePlatform: () => !this.anyTerminalSupportsFiles() || !this.toolPreferences().fileReadingEnabled ? null : fileReadingPlatform(this.activePlatform.id),
      prepareFiles: (request, signal) => prepareFiles(request, signal, (path, limit, abort) => {
        const { endpoint, hostId } = request.context
        // The whole file batch can outlive a reconnect. Check again before opening each SFTP channel.
        if (endpoint !== undefined && endpoint !== this.portableSshReconnectEndpoint()) throw new Error('原 SSH 连接已切换，未读取文件。')
        return this.ssh.readFileForModel(path, hostId, limit, abort)
      }, fileReadingPlatform(this.activePlatform.id)?.id, 'default', portableRoot),
      sendFilesToPage: (result, token, current, signal, messageId, onFailureReason) => this.enqueueFileResult(result, token, current, signal, messageId, onFailureReason),
      executionAllowed: () => !this.stoppingTask && (this.web2term || this.ssh?.getState().attached ? true : !this.portableLocalUnavailable()),
      remoteExecutionReady: () => (!this.options.portable || (this.web2term ? this.web2term.alive : !this.ssh?.getState().attached || !!this.remoteShell?.alive))
        && (!this._groupId || !this.ssh?.getState().attached || !!this.remoteShell),
      reviewProtected: conversationId => this.conversationReview.protected(this.reviewOwner(this.activePlatformId, conversationId)),
      terminalModeEnabled: () => !this.disposed && this.embed.getInterceptorStatus().enabled,
      remoteShell: () => this.web2term ?? this.remoteShell,
      remoteConnectionKey: () => this.web2term ?? this.ssh.connectionKey,
      localUnavailable: () => this.portableLocalUnavailable(),
      requireLocalWorkingDirectory: !!options.portable,
      ownsExecution: options.portable ? messageId => options.store.getSetting(`executionHost:${messageId}`) === options.localMachineId : undefined,
      terminalTransport: () => this.web2term?.transport,
      onRemoteLine: (line) => { if (!this.web2term) this.ssh.pushModelLine(line) },
      onRemoteOutput: (chunk) => { if (!this.web2term) this.ssh.pushModelOutput(chunk) },
      onExecutionChanged: (records) => {
        this.trackGroupExecutionOwners(records)
        this.refreshChatGptBackgroundRendering?.()
        this.send(IpcChannels.executionChanged, records)
        this.syncActiveCommandBadge(records)
        this.options.onGroupExecutionChanged?.(records)
        this.reconcileDeferredGroupTurn()
      },
      captureBackgroundTasks: (record, shell) => {
        if (!this.conversationTools.read(this.activePlatformId, record.conversationId).backgroundTasksEnabled) return () => 0
        const target = this.backgroundTaskTarget(shell, record.terminalId)
        const owner = this.backgroundTaskOwner(record.conversationId)
        const ready = (): boolean => this.backgroundTargetCurrent(target)
        const settled = this.backgroundTaskResults.capture(owner, ready)
        const registered = this.backgroundTaskResults.capture(owner, ready, 'created')
        const startup = this.backgroundStartupNotification(owner, target)
        return output => this.conversationTools.read(owner.platformId, owner.conversationId).backgroundTasksEnabled
          ? this.backgroundTasks.register(output, record, target, settled, registered, owner, startup) : 0
      },
      startBackgroundTask: async (record, shell, run) => {
        if (record.taskContext) {
          const previous = reusableBackgroundTask(this.backgroundTasks.getState().tasks, record.taskContext, record.command, record.backgroundOptions)
          if (previous) return { registered: 0, reused: true, result: { output: '此目标已登记相同命令、配置与目录的后台任务，本次没有重复启动。\n' +
            JSON.stringify({ background_id: previous.id, status: previous.status, result_settled: previous.resultSettled, exit_code: previous.exitCode,
              service_state: previous.startup?.state ?? null, log_path: previous.logPath }) + '\n依赖此任务时请等待原任务实际结果；手动停止的任务不得自动重启。',
            exitCode: 0, cwd: shell.cwd, rejected: false, interrupted: false, sessionLost: false, timedOut: false } }
        }
        const target = this.backgroundTaskTarget(shell, record.terminalId)
        const owner = this.backgroundTaskOwner(record.conversationId)
        const ready = (): boolean => this.backgroundTargetCurrent(target)
        const settled = this.backgroundTaskResults.capture(owner, ready)
        const created = this.backgroundTaskResults.capture(owner, ready, 'created')
        const startup = this.backgroundStartupNotification(owner, target)
        const plan = backgroundLaunchPlan(record.command, record.description, shell.kind, shell.cwd)
        return startManagedBackground(plan, run, registration =>
          this.backgroundTasks.registerTasks([registration], record, target, settled, created, owner, true, startup))
      },
      onTaskStarted: () => this.embed.startTerminalTask(),
      onTerminalChanged: (state) => {
        this.send(IpcChannels.terminalChanged, state)
        if (this.mountedTerminals.hasAny()) this.send(IpcChannels.mountedTerminalsChanged, this.getMountedTerminalsState())
        this.syncActiveCommandBadge()
        this.refreshDirectoryNotes()
        const directoryMissing = !this.web2term && !this.ssh?.getState().attached && this.portableDirectoryNeedsLocation()
        if (state.cwd !== this.lastPersistedLocalCwd || directoryMissing !== this.lastReportedLocalDirectoryMissing) {
          this.lastPersistedLocalCwd = state.cwd
          this.lastReportedLocalDirectoryMissing = directoryMissing
          this.options.onSummaryChanged()
          if (this.options.portable && this.ssh) this.scheduledTasksChanged()
        }
      },
      defaultTerminalId: () => PRIMARY_TERMINAL_ID,
      isMultiTerminal: () => this.mountedTerminals.hasAny(),
      listTerminalIds: () => [PRIMARY_TERMINAL_ID, ...this.mountedTerminals.ids()],
      resolveTerminal: (terminalId) => this.resolveExecutionTerminal(terminalId),
      onTaskCompleted: (description) => {
        this.refreshRemoteRipgrep()
        if (!this.taskCoordinator.completionNotificationAllowed(this.activePlatformId, this.embed.getState().conversationId)) return
        void this.embed.endTask()
        this.notifyTaskCompleted(description.trim() || '任务已完成')
      }
    }, options.initialLocalCwd ?? '')

    if (this.web2term) {
      this.web2term.onOutput = chunk => this.runner.pushRemoteOutput(chunk)
      this.web2term.onChanged = message => {
        if (this.disposed) return
        this.syncRemoteRipgrep()
        this.runner.refreshTerminal(message)
        this.options.onSummaryChanged()
      }
      this.web2term.onReady = () => {
        this.syncRemoteRipgrep()
        this.environment = { ...this.environment, ripgrep: 'unknown' }
        this.refreshDirectoryNotes(true)
        void this.probeEnvironment()
      }
    }

    this.runner.restoreMode(options.initialMode)
    this.runner.restorePaused(options.initialPaused ?? false)
    this.taskCoordinator.setPaused(options.initialPaused ?? false)
    this.runner.setSendDelay(this.preferredSendDelaySeconds)
    this.embed.setBaselinePolicy(options.initialMode === 'auto')

    this.ssh = new SshManager((state) => {
      if (this.web2term) return
      this.syncRemoteRipgrep()
      this.send(IpcChannels.sshChanged, state)
      const directoryChanged = state.modelCwd !== '' && state.modelCwd !== this.sshCwd
      if (state.modelCwd !== '') this.sshCwd = state.modelCwd
      this.options.onSummaryChanged()

      const next = this.ssh.execShell()
      const resetting = this.sshTerminalResetting
      // Retain the closed remote backend while reset reconnects, so commands cannot
      // fall through to the local shell between the old and new SSH channels.
      if (resetting && next === null && state.attached) return
      this.sshTerminalResetting = false
      const shellChanged = next !== this.remoteShell
      this.remoteShell = next
      if (this.options.portable && (shellChanged || directoryChanged)) {
        this.scheduledTasksChanged()
        this.options.scheduledTasks?.wake()
      }
      if (shellChanged) {
        this.syncRemoteRipgrep()
        // Do not carry local/previous-host search capabilities across a target switch.
        this.environment = { ...this.environment, ripgrep: 'unknown' }
        this.refreshDirectoryNotes(true)
        void this.probeEnvironment()
      } else if (next === null && state.status === 'error') {
        this.refreshDirectoryNotes()
        if (this.terminalRequested) void this.probeEnvironment()
      } else {
        this.refreshDirectoryNotes()
      }
      this.refreshComputerUseCapabilities()
    }, (downloads) => {
      this.send(IpcChannels.sshDownloadsChanged, downloads)
      this.options.onTransfersChanged()
    }, (uploads) => {
      this.send(IpcChannels.sshUploadsChanged, uploads)
      this.options.onTransfersChanged()
    }, (target, key, automatic, signal) =>
      verifySshHost(options.store, target.host, target.port, key, automatic, async (message, fingerprints) => {
        if (!this.window || this.window.isDestroyed()) return false
        return await options.appDialogs.show(this.window, {
          tone: fingerprints.previous ? 'danger' : 'warning',
          message,
          fingerprints,
          detail: '请通过独立的可信渠道与管理员核对指纹。指纹不一致时请取消连接。',
          buttons: ['取消', '已核对，信任并连接']
        }, signal) === 1
      }, signal))

    this.refreshDirectoryNotes()
    const restoredHostId = options.initialSshHostId?.trim() ?? ''
    if (!this.web2term && options.initialSshAttached && (restoredHostId || options.portable)) {
      const host = options.store.listSshHosts().find((item) => item.id === restoredHostId)
      if (host) {
        const target = { hostId: host.id, name: host.name, host: host.host, port: host.port }
        const permitted = options.portable
          ? options.portable.sshReconnectEndpoint === portableSshEndpointKey(host.id, host)
          : options.initialSshReconnect
        const canReconnect = permitted && decryptSecret(options.store.getSshSecret(host.id)) !== ''
        if (canReconnect) {
          this.connectSsh(
            {
              id: host.id,
              name: host.name,
              host: host.host,
              port: host.port,
              username: host.username,
              password: '',
              proxy: host.proxy
            },
            this.sshCwd, true
          )
        } else {
          this.ssh.restoreAttachment(target)
        }
      } else if (options.portable) {
        this.ssh.restoreAttachment({ hostId: restoredHostId, name: '原 SSH 主机', host: '', port: 0 })
      }
    }
    if (this.refreshChatGptBackgroundRendering) this.aiOutboundQueue.onChanged(this.refreshChatGptBackgroundRendering)
    const restoredConversation = this.activeEmbed().conversationId
    if (restoredConversation) this.syncAutonomousTask(this.activePlatformId, restoredConversation)
    this.mountedTerminals.restore(options.store.listMountedTerminals(this.id))
    this.syncEnvironmentWithMountedTerminals()
    this.restoreBackgroundTasks(savedAccountIds)
    this.unsubscribeWindowsHelper = options.windowsHelper?.subscribe(() => this.refreshComputerUseCapabilities()) ?? null
    this.unregisterComputerUseTools = options.registerComputerUseTools?.(this.computerUseTool) ?? null
  }

  /** Save one task; `active` rows (running, or a notification still owed) are never pruned. */
  private persistBackgroundTask(stored: StoredBackgroundTask): void {
    if (this.options.portable && stored.target.workspaceHostId !== this.options.localMachineId) return
    const active = !stored.settled || [stored.task.deliveryStatus, stored.task.creationDeliveryStatus, stored.task.readinessDeliveryStatus, stored.task.timeoutDeliveryStatus].some(status => status === 'pending' || status === 'sending')
    this.options.store.saveBackgroundTask(this.id, stored.task.id, stored.task.createdAt, JSON.stringify(stored), active)
  }

  private deletePersistedBackgroundTask(id: string): void {
    this.options.store.deleteBackgroundTask(this.id, id)
  }

  private backgroundTaskOwner(conversationId: string): BackgroundTaskOwner {
    const platformId = this.activePlatformId
    return { platformId, conversationId, ...(supportsPlatformAccounts(platformId) ? { accountId: this.accountIdFor(platformId) } : {}) }
  }

  private backgroundNotificationCurrent(task: BackgroundTask, owner: BackgroundTaskOwner): boolean {
    if (this.taskEnded) return false
    if (!Object.hasOwn(task, 'taskContext')) return true
    const context = parseTaskToolContext(task.taskContext), current = this.taskCoordinator?.current(owner.platformId)
    return !!context && !!current && context.platformId === owner.platformId && context.conversationId === owner.conversationId &&
      this.taskCoordinator.owns(context) && backgroundBelongsTo(task, context, current.machine)
  }

  private backgroundStartupNotification(owner: BackgroundTaskOwner, target: BackgroundTaskTarget): (task: BackgroundTask, kind: 'ready' | 'startup-timeout') => void {
    const eligible = (): boolean => this.backgroundTargetCurrent(target)
    const ready = this.backgroundTaskResults.capture(owner, eligible, 'ready')
    const timeout = this.backgroundTaskResults.capture(owner, eligible, 'startup-timeout')
    return (task, kind) => kind === 'ready' ? ready(task) : timeout(task)
  }

  /**
   * Tasks saved before a restart: running ones are observed again, and a notification that
   * had not reached the AI is queued once more for its original conversation. A task that
   * settles from here on sends its result as usual.
   */
  private restoreBackgroundTasks(savedAccountIds: ReadonlyMap<string, ReadonlySet<string>>): void {
    let items: StoredBackgroundTask[] = []
    try { items = this.options.store.listBackgroundTaskPayloads(this.id).flatMap(raw => parseStoredBackgroundTask(raw) ?? []) }
    catch (error) { console.warn('[background] restore failed:', error instanceof Error ? error.name : 'Error') }
    if (!items.length) return
    const targets = new Map<string, BackgroundTaskTarget>()
    const targetFor = (stored: StoredBackgroundTask): BackgroundTaskTarget => {
      let target = targets.get(stored.task.id)
      if (!target) { target = this.backgroundTargetFrom(stored.target); targets.set(stored.task.id, target) }
      return target
    }
    const waitingForHost = (stored: StoredBackgroundTask): boolean => !!this.options.portable && !!targetFor(stored).waitingForHost
    this.backgroundTasks.restore(items, descriptor => this.backgroundTargetFrom(descriptor),
      stored => stored.settled || waitingForHost(stored) ? undefined
        : this.backgroundTaskResults.capture(stored.owner, () => this.backgroundTargetCurrent(targetFor(stored))))
    const removedAccounts = new Map<string, { platformId: string; accountId: string }>()
    for (const stored of items) {
      if (waitingForHost(stored)) continue
      const { platformId, accountId } = stored.owner
      const ownerAccountId = supportsPlatformAccounts(platformId) ? (accountId ?? DEFAULT_PLATFORM_ACCOUNT_ID) : undefined
      if (ownerAccountId !== undefined && !savedAccountIds.get(platformId)?.has(ownerAccountId)) {
        removedAccounts.set(JSON.stringify([platformId, ownerAccountId]), { platformId, accountId: ownerAccountId })
        continue
      }
      const ready = (): boolean => this.backgroundTargetCurrent(targetFor(stored))
      if (stored.task.creationDeliveryStatus === 'pending') this.backgroundTaskResults.capture(stored.owner, ready, 'created')({ ...stored.task })
      if (!stored.settled && stored.task.startup?.state === 'ready' && [undefined, 'pending'].includes(stored.task.readinessDeliveryStatus)) this.backgroundTaskResults.capture(stored.owner, ready, 'ready')({ ...stored.task })
      if (!stored.settled && stored.task.backgroundOptions?.kind === 'service' && stored.task.startup?.state === 'timeout' && [undefined, 'pending'].includes(stored.task.timeoutDeliveryStatus)) this.backgroundTaskResults.capture(stored.owner, ready, 'startup-timeout')({ ...stored.task })
      if (stored.settled && stored.task.deliveryStatus === 'pending') this.backgroundTaskResults.capture(stored.owner, ready)({ ...stored.task })
    }
    for (const { platformId, accountId } of removedAccounts.values()) this.cancelBackgroundAccountNotifications(platformId, accountId)
  }

  private cancelBackgroundAccountNotifications(platformId: string, accountId: string): void {
    this.backgroundTaskResults.discardAccount(platformId, accountId)
    this.backgroundTasks.cancelAccountNotifications(platformId, accountId)
  }

  /**
   * Handlers for ONE platform's view.
   *
   * `platform` is a parameter rather than read from `this`, because the closures are created
   * during construction â€” before `this.activePlatformId` means anything â€” and because a
   * handler that guessed its own platform would attribute a background page's events to
   * whichever view happens to be in front.
   */
  private embedHandlers(entry: PlatformEmbed): EmbedHandlers {
    const platform = entry.platform
    let pageReady = false
    // An account switch replaces the Claude slot. Reports already queued by the old
    // webContents must be dropped before they can touch the new account's task state.
    const isCurrent = (): boolean => !this.disposed && this.embeds.get(platform.id) === entry
    /*
     * A FUNCTION, not a captured boolean. The handlers outlive a platform switch and are how
     * the background view reports in, so "am I the visible one" has to be asked at event time
     * â€” capture it and the view in front would keep the old answer forever.
     */
    const isActive = (): boolean => isCurrent() && platform.id === this.activePlatformId

    return {
      resolveDotConversationId: baseId => isCurrent() && platform.id === 'chatgpt'
        ? this.resolveDotConversationId(baseId, this.accountScope('chatgpt'))
        : baseId,
      contextTurnId: conversationId => isCurrent() ? this.focusChat?.contextUsageTurnId(platform.id, conversationId) : undefined,
      onContextUsage: usage => { if (isCurrent()) this.recordContextUsage(platform.id, usage) },
      trackUserNavigation: !!this.options.portable,
      onQuestionChat: state => {
        if (isActive()) this.send(IpcChannels.questionChatState, state)
      },
      onFocusTerminal: terminalId => {
        if (!isActive()) return
        if (terminalId === PRIMARY_TERMINAL_ID || this.mountedTerminals.hasId(terminalId)) {
          this.send(IpcChannels.focusTerminal, terminalId)
        }
      },
      sendQuestionChat: (chatPlatform, contents, contextPath, prompt, signal, current, beforeSubmit) =>
        // The side chat is its own page and conversation; enqueuePageFileMessage gives it its own lane.
        this.enqueuePageFileMessage({ sessionId: this.id, platformId: chatPlatform.id, conversationId: null }, contents,
          chatPlatform, contextPath, prompt, signal, () => isCurrent() && current(), beforeSubmit ?? (() => {})),
      readQuestionContext: conversationId => {
        if (!isCurrent() || entry.conversationId !== conversationId) return null
        const conversation = this.options.store.list().find(item => item.id === conversationId)
        if (!conversation || selectionQuestionConversation(platform.id, conversation.url)?.id !== conversationId) return null
        return { conversationId, title: conversation.title, messages: this.options.store.listConversationMessages(conversationId) }
      },
      onState: (state, userNavigation) => {
        // The initial did-start-loading can still describe the empty document. It must
        // not replace a restored conversation or invalidate its pending deliveries.
        if (!isCurrent() || (state.conversationId === null && (!state.url || state.url === 'about:blank'))) return
        this.refreshChatGptBackgroundRendering?.()
        if (isActive() && this.pendingCompaction && state.conversationId !== this.pendingCompaction.conversationId) {
          if (isActive()) this.send(IpcChannels.embedState, this.getEmbedState())
          return
        }
        if (isActive() && this.pendingCompaction) {
          this.pendingCompaction = null
          this.refreshComputerUseCapabilities()
        }
        const applyState = (nextState: EmbedState, nextUserNavigation = false): void => {
          /*
           * Remember the URL ONLY when it is one a restart should reopen.
           *
           * This used to store any non-empty URL, and that is how a session got stuck: claude.ai
           * redirected through an involuntary logout to
           * `/login?from=logout&reauth=1&returnTo=%2Fnew%3F`, that URL was written to the session
           * row, and every later start loaded it again. Loading a `reauth=1` URL asks the site to
           * log out and start over — so the app re-entered the auth flow (and its Cloudflare
           * challenge) on every launch instead of entering at the clean URL a probe used, where the
           * same challenge cleared in ~24 seconds.
           *
           * A persisted URL is a promise that reopening it is useful. A redirect dead end is not.
           */
          const accountPlatformId = supportsPlatformAccounts(platform.id) ? platform.id : null
          const location = accountPlatformId ? platformConversationLocation(accountPlatformId, nextState.url) : null
          const restorableUrl = accountPlatformId ? !!location : nextState.url !== '' && isRestorableUrl(nextState.url)
          const recovery = this.options.portable ? recoverPortableConversation(entry, nextState, restorableUrl, nextUserNavigation) : null
          if (recovery) {
            entry.restoringConversationId = recovery.restoringConversationId
            entry.localOnlyConversationId = recovery.localOnlyConversationId
          } else if (nextState.conversationId && nextState.conversationId !== entry.conversationId) entry.localOnlyConversationId = undefined
          if (recovery?.rememberLocation !== false) {
            if (accountPlatformId && location) {
              entry.url = location.url
              this.accountLocations(accountPlatformId).set(this.accountIdFor(accountPlatformId), location.url)
            } else if (!accountPlatformId && restorableUrl) entry.url = nextState.url
          }

          /*
           * Only the visible view drives the UI. A background platform keeps its own state
           * (url, conversation id) so switching back lands where it was, but pushing its
           * `embed:state` would overwrite the address bar and status line of the view the
           * user is actually looking at.
           */
          if (isActive()) this.send(IpcChannels.embedState, this.decorateEmbedState(nextState))

          if (nextState.conversationId !== entry.conversationId) {
            const previousConversationId = entry.conversationId
            const previousTitle = entry.lastObservedTitle || entry.title
            const createdNewChat = previousConversationId === null && nextState.conversationId !== null
            entry.ignoredStaleTitle = previousConversationId !== null && nextState.conversationId !== null && previousTitle
              ? previousTitle
              : undefined
            entry.lastObservedTitle = undefined
            const savedTitle = nextState.conversationId
              ? (this.options.store?.conversationTitle?.(nextState.conversationId) ?? '')
              : ''
            entry.title = nextState.conversationId
              ? normalizePlatformConversationTitle(platform.id, savedTitle, platform.label)
              : ''
            if (!createdNewChat) {
              entry.groupTimelineReply = undefined
              entry.groupHandoffReply = undefined
            }
            entry.recentNewChat = platform.id === 'claude' && createdNewChat
              ? { id: nextState.conversationId!, at: Date.now() }
              : undefined
            entry.embed?.recordNavDiag?.('on-state-conv-change', {
              previousConversationId,
              nextConversationId: nextState.conversationId,
              createdNewChat,
              rawStateUrl: nextState.url,
              isLoading: nextState.isLoading
            })
            if (createdNewChat) this.aiOutboundQueue.bindUnassigned(platform.id, nextState.conversationId!)
            if (!createdNewChat && isActive()) this.remoteRipgrepSend?.controller.abort()
            if (!createdNewChat) this.interruptTaskControl(platform.id)
            this.conversationTools.bind(platform.id, previousConversationId, nextState.conversationId)
            entry.conversationId = nextState.conversationId
            this.syncAutonomousTask(platform.id, nextState.conversationId)
            if (isActive()) this.syncActiveCommandBadge()
            if (supportsFocusView(platform.id)) this.focusChat.context(platform.id, nextState.conversationId)
            // The first send creates its conversation id; keep that task's injection.
            // A real conversation change starts with an unused prompt in every execution mode.
            if (!createdNewChat) {
              const hadTaskError = Boolean(entry.embed?.getInterceptorStatus?.().taskError)
              entry.embed?.resetTaskPrompt()
              if (hadTaskError && isActive() && entry.embed) this.send(IpcChannels.interceptorEvent, entry.embed.getInterceptorStatus())
            }
            else entry.embed?.refreshInjectionPlan()
            this.refreshComputerUseCapabilities()
            /*
             * Arming the baseline on a background view would be wasted work, and skipping it
             * is safe: showing a platform again re-arms through `switchPlatform`.
             */
            if (!createdNewChat && isActive() && this.runner?.getAutomation().mode === 'auto') {
              // `entry.embed` exists whenever a handler can fire: the handlers are passed to the
              // embed's own constructor, so this event came from it.
              void entry.embed?.armCommandBaseline()
            }
          }
          const turn = this.groupTurn
          if (turn?.entry === entry && turn.conversationId !== nextState.conversationId) {
            if (turn.conversationId === null && nextState.conversationId) {
              turn.conversationId = nextState.conversationId
              this.options.onGroupTurnConversationBound?.(turn.id, nextState.conversationId)
            } else this.interruptGroupTurn(entry)
          }
          const task = this.groupTask
          if (task?.entry === entry && task.conversationId !== nextState.conversationId) {
            if (task.conversationId === null && nextState.conversationId) {
              task.conversationId = nextState.conversationId
              this.options.onGroupTaskConversationBound?.(nextState.conversationId)
            } else this.clearGroupTask(entry)
          }
          if (nextState.conversationId) {
            const candidateTitle = normalizePlatformConversationTitle(platform.id, nextState.title, platform.label)
            if (candidateTitle) entry.lastObservedTitle = candidateTitle
            if (entry.ignoredStaleTitle && candidateTitle !== entry.ignoredStaleTitle) {
              entry.ignoredStaleTitle = undefined
            }
            if (!entry.title && candidateTitle && candidateTitle !== entry.ignoredStaleTitle) {
              entry.title = candidateTitle
            }
          } else if (recovery?.localOnlyConversationId && !entry.title) {
            entry.title = normalizePlatformConversationTitle(platform.id, this.options.store.conversationTitle(recovery.localOnlyConversationId), platform.label)
          }
          const loginKey = nextState.loginRequired ? `${nextState.loginRequired.host}${nextState.loginRequired.path}` : ''
          if (loginKey !== (entry.lastLoginRequiredKey ?? '')) {
            entry.lastLoginRequiredKey = loginKey
            if (isActive() && this._groupId) this.options.onGroupLoginRequiredChanged?.()
          }
          this.options.onSummaryChanged()
        }

        const previousConversationId = entry.conversationId
        if (platform.id === 'claude' && previousConversationId !== null && state.conversationId === null) {
          const recent = entry.recentNewChat
          let onNewChatPath = false
          if (recent && recent.id === previousConversationId && Date.now() - recent.at < CLAUDE_NEW_CHAT_BOUNCE_WINDOW_MS) {
            try {
              const parsed = new URL(state.url)
              onNewChatPath = /^\/new\/?$/.test(parsed.pathname) && platform.allowedOriginPattern.test(parsed.href)
            } catch { onNewChatPath = false }
          }
          if (onNewChatPath) {
            if (!entry.pendingNewChatResetTimer) {
              const deferredUserNavigation = Boolean(userNavigation)
              const deferredUrl = state.url
              entry.embed?.recordNavDiag?.('new-chat-bounce-deferred', {
                previousConversationId,
                rawStateUrl: state.url,
                graceMs: CLAUDE_NEW_CHAT_BOUNCE_GRACE_MS
              })
              entry.pendingNewChatResetTimer = setTimeout(() => {
                entry.pendingNewChatResetTimer = undefined
                if (this.disposed || !isCurrent()) return
                const latest = entry.embed?.getState()
                if (!latest || (latest.conversationId === null && (!latest.url || latest.url === 'about:blank')) ||
                  latest.conversationId === entry.conversationId) return
                entry.embed?.recordNavDiag?.('new-chat-bounce-committed', {
                  previousConversationId: entry.conversationId,
                  nextConversationId: latest.conversationId,
                  rawStateUrl: latest.url
                })
                applyState(latest, deferredUserNavigation && latest.url === deferredUrl)
              }, CLAUDE_NEW_CHAT_BOUNCE_GRACE_MS)
              entry.pendingNewChatResetTimer.unref?.()
            }
            return
          }
        }
        if (entry.pendingNewChatResetTimer) {
          clearTimeout(entry.pendingNewChatResetTimer)
          entry.pendingNewChatResetTimer = undefined
          if (state.conversationId === entry.conversationId) {
            entry.embed?.recordNavDiag?.('new-chat-bounce-cancelled', {
              conversationId: state.conversationId,
              rawStateUrl: state.url
            })
          }
        }
        applyState(state, userNavigation)
      },
      onReady: () => {
        if (isCurrent()) this.refreshChatGptBackgroundRendering?.()
        /*
         * Same rule as the state push above: only the visible view decides that startup
         * is over. A background platform finishing its load says nothing about the page
         * the user is looking at.
         */
        if (isActive() && this.active) this.options.onEmbedReady?.()
      },
      onConversation: (conversation) => {
        if (!isCurrent()) return
        const cleanTitle = normalizePlatformConversationTitle(platform.id, conversation.title, platform.label)
        let persistedTitle = cleanTitle
        if (conversation.id === entry.conversationId) {
          if (entry.ignoredStaleTitle && cleanTitle !== entry.ignoredStaleTitle) {
            entry.ignoredStaleTitle = undefined
          }
          if (entry.title) {
            persistedTitle = entry.title
          } else if (cleanTitle && cleanTitle !== entry.ignoredStaleTitle) {
            entry.title = cleanTitle
            persistedTitle = cleanTitle
            this.options.onSummaryChanged()
          } else {
            persistedTitle = ''
          }
        } else {
          const existingTitle = normalizePlatformConversationTitle(
            platform.id,
            this.options.store?.conversationTitle?.(conversation.id) ?? '',
            platform.label
          )
          persistedTitle = existingTitle || cleanTitle
        }
        this.options.store.upsert({ ...conversation, title: persistedTitle }, this.currentConversationProject())
        this.flushContextUsage(platform.id, conversation.id)
        this.flushDeferredCommands(conversation.id)
        this.flushPendingGoal(conversation.id)
        this.flushPendingConversationMessages(platform.id, conversation.id)
        this.focusChat.flush(platform.id)
        this.broadcastConversations()
      },
      onSynced: (scraped) => {
        if (!isCurrent()) return
        let summaryChanged = false
        const normalized = scraped.map((item) => {
          const cleanTitle = normalizePlatformConversationTitle(platform.id, item.title, platform.label)
          if (item.id === entry.conversationId) {
            if (entry.title) return { ...item, title: entry.title }
            if (cleanTitle) {
              entry.title = cleanTitle
              entry.ignoredStaleTitle = undefined
              summaryChanged = true
              return { ...item, title: cleanTitle }
            }
            return { ...item, title: '' }
          }
          const existingTitle = normalizePlatformConversationTitle(
            platform.id,
            this.options.store?.conversationTitle?.(item.id) ?? '',
            platform.label
          )
          return { ...item, title: existingTitle || cleanTitle }
        })
        this.options.store.upsertMany(normalized)
        if (summaryChanged) this.options.onSummaryChanged()
        this.broadcastConversations()
      },
      onUserStarted: (text, files, editToken, submission, scheduledRunId, userSkills, reviewToken) => {
        if (!isCurrent()) return undefined
        entry.groupTimelineReply = undefined
        entry.groupHandoffReply = undefined
        const groupSend = this.groupSend
        const groupSubmission = submission?.id.startsWith('user:group:') === true
        const groupClarificationTurnId = groupSubmission && submission?.kind === 'clarification'
          ? normalizeGroupTurnToken(submission!.id.slice('user:group:'.length))
          : undefined
        const matchesGroupSend = Boolean(
          groupSend && (
            submission?.id === 'user:group:' + groupSend.request.groupTurnId ||
            (groupSend.request.sendAttemptToken && submission?.id === 'user:group:' + groupSend.request.sendAttemptToken)
          )
        )
        let continuedGroupTask = false
        if (isActive() && groupSend?.entry === entry && matchesGroupSend) {
          this.groupTurn = { id: groupSend!.request.groupTurnId, entry, conversationId: entry.conversationId }
          if (!entry.embed?.isDotPage?.()) {
            this.groupTask = {
              entry,
              conversationId: entry.conversationId,
              originTurnId: groupSend!.request.groupTurnId,
              lastExternalReplyId: null
            }
          } else {
            this.clearGroupTask(entry)
          }
        } else if (isActive() && groupClarificationTurnId) {
          const claimed = this.options.onGroupQuestionAnswered?.(
            groupClarificationTurnId,
            cleanFocusUserText(text),
            entry.conversationId
          ) === true
          if (claimed) {
            this.groupTurn = { id: groupClarificationTurnId, entry, conversationId: entry.conversationId }
            if (!entry.embed?.isDotPage?.()) {
              const previousReplyId = this.groupTask && this.groupTask.entry === entry && this.groupTask.conversationId === entry.conversationId
                ? this.groupTask.lastExternalReplyId
                : null
              this.groupTask = {
                entry,
                conversationId: entry.conversationId,
                originTurnId: groupClarificationTurnId,
                lastExternalReplyId: previousReplyId
              }
            }
          } else {
            this.interruptGroupTurn(entry, '已在原网页提交了问题回答，已中断群聊监听。可点「核对/同步」查看原网页回复。')
          }
        } else if (isActive() && !groupSubmission) {
          const isScheduled = scheduledRunId !== undefined || submission?.id.startsWith('user:scheduled:') === true
          if (!isScheduled && !editToken && !reviewToken &&
            this.continueGroupTaskFromUser(entry, cleanFocusUserText(text), submission?.kind === 'clarification' ? 'clarification' : 'user')) {
            continuedGroupTask = true
          } else {
            const reason = isScheduled
              ? '定时任务触发了新消息，已中断群聊监听。可点「核对/同步」查看原网页回复。'
              : submission?.kind === 'clarification'
                ? '已在原网页提交了问题回答，已中断群聊监听。可点「核对/同步」查看原网页回复。'
                : '在原网页手动发送了新消息，已中断群聊监听。可点「核对/同步」查看原网页回复。'
            this.interruptGroupTurn(entry, reason)
          }
        }
        if (platform.id === 'chatgpt' && entry.conversationId?.startsWith('dot:') && !entry.embed?.getInterceptorStatus().enabled) {
          if (!groupSubmission && this._groupId) this.options.onGroupDirectUserMessage?.(cleanFocusUserText(text))
          return this.focusChat.begin(platform.id, entry.conversationId, text, files)
        }
        const controlsCurrent = !this.disposed && isActive() && (this.active || this.canRunConversationInBackground(platform.id))
        const automatic = scheduledRunId !== undefined || submission?.id.startsWith('user:scheduled:') === true
        const scheduled = this.scheduledSubmission
        const scheduledCurrent = automatic && !!scheduled && scheduledRunId === scheduled.runId &&
          submission?.id === 'user:scheduled:' + scheduled.runId && text === scheduled.text && !this.scheduledSendAbort?.signal.aborted && this.scheduledOwnerCurrent(scheduled.task)
        if (automatic && !scheduledCurrent) return undefined
        // A due plan starts a fresh goal. It never resumes a stopped goal or releases human control.
        if (scheduledCurrent && controlsCurrent) this.taskEnded = false
        if (submission) {
          if (this.lastSubmissions.get(platform.id) !== submission.id) { this.mailNotifications?.cancel(); this.toolPromptReads?.cancel(); this.scheduledTaskTools?.cancel() }
          this.lastSubmissions.set(platform.id, submission.id)
        }
        if (controlsCurrent && entry.conversationId === null) this.conversationTools.submitted(platform.id)
        if (!automatic && controlsCurrent && !this.stoppingTask && this.options.desktopCoordinator?.canReleaseHumanControl() !== false &&
          (submission?.kind !== 'clarification' || !!submission.answerTo && this.taskCoordinator.waitingForUser(platform.id))) this.taskEnded = false
        const revision = this.focusRevision
        if (editToken && (!revision || revision.acknowledged || revision.token !== editToken || revision.platformId !== platform.id ||
          revision.conversationId !== entry.conversationId)) return undefined
        if (editToken && revision) {
          this.deferredCommands.clear()
          this.backgroundTaskResults.cancel({ platformId: platform.id, conversationId: revision.conversationId })
          this.backgroundTasks.cancelNotifications({ platformId: platform.id, conversationId: revision.conversationId })
        }
        const referencedSkills = userSkills ?? (editToken && revision
          ? this.focusChat.turns(platform.id, revision.conversationId).find(turn => turn.userMessageId === revision.messageIds[0])?.userSkills : undefined)
        const turnId = editToken && revision
          ? this.focusChat.revise(platform.id, revision.conversationId, text, revision.turnIds, revision.messageIds, referencedSkills)
          : this.focusChat.begin(platform.id, entry.conversationId, text, files, referencedSkills, ...(reviewToken ? [true as const] : []))
        if (isActive() && !editToken && !automatic && !groupSubmission && !continuedGroupTask && this._groupId) {
          this.options.onGroupDirectUserMessage?.(cleanFocusUserText(text))
        }
        if (editToken && revision) revision.acknowledged = true
        if (reviewToken) {
          if (controlsCurrent && this.conversationReview.acknowledge(
            this.reviewOwner(platform.id, entry.conversationId), reviewToken, cleanFocusUserText(text), turnId)) {
            this.stopAutonomousTask(platform.id, 'interrupted')
          }
          return turnId
        }
        const reviewOwner = this.reviewOwner(platform.id, entry.conversationId)
        if (this.conversationReview?.protected(reviewOwner)) {
          if (controlsCurrent && this.conversationReview.working(reviewOwner)) this.conversationReview.stop(reviewOwner)
          return turnId
        }
        // A late send may remain in its original history, but cannot reopen task authority after handover.
        if (submission && !controlsCurrent) return turnId
        if (submission && this.taskEnded) return turnId
        if (submission && this.options.desktopCoordinator?.canReleaseHumanControl() === false) return turnId
        if (submission) {
          try {
            const recovery = this.taskRecoverySend
            const recoveryMessage = recovery?.text === text
            const previous = recoveryMessage ? this.taskCoordinator.context(platform.id, entry.conversationId).task : null
            const resumes = recovery && recoveryMessage && this.active && !this.disposed && isActive() &&
              previous?.id === recovery.request.taskId && previous.generation === recovery.request.generation &&
              recovery.request.platformId === platform.id && recovery.request.conversationId === entry.conversationId &&
              recovery.pageEpoch === entry.embed?.getComputerUsePageEpoch() && submission.kind === 'goal'
            if (recovery) this.taskRecoverySend = null
            // A late recovery acknowledgement must not create a new goal after a switch/replacement.
            if (recoveryMessage && !resumes) return turnId
            // After the user's input paused computer use, their next message continues that same task.
            const paused = !recoveryMessage && submission.kind === 'goal' ? this.taskCoordinator.context(platform.id, entry.conversationId).task : null
            const continuesPause = !automatic && !!paused && taskPausedByInput(paused)
            const submit = (resume?: { taskId: string; generation: number; userText?: boolean }): AutonomousTask | null =>
              this.taskCoordinator.submit({ platformId: platform.id, conversationId: entry.conversationId,
                submission, turnId, text: cleanFocusUserText(text), attachments: files ?? [], capability: this.getComputerUseCapability(platform.id, true),
                ...(resume ? { resume } : {}),
                machine: { id: this.options.localMachineId, label: '本机', platform: process.platform, arch: process.arch,
                  connection: 'local', workingDirectory: this.runner.getTerminalState().cwd || this.environment.workingDirectory || this.lastPersistedLocalCwd } })
            const task = resumes ? submit({ taskId: recovery.request.taskId, generation: recovery.request.generation })
              // A pause that can no longer be continued (another machine, another conversation) leaves a fresh goal.
              : continuesPause && paused ? submit({ taskId: paused.id, generation: paused.generation, userText: true }) ?? submit() : submit()
            if (resumes) {
              if (!task) this.taskCoordinator.fail(platform.id, entry.conversationId)
              else recovery.acknowledged = true
            }
            if (scheduledCurrent && scheduled) scheduled.autonomousTaskId = task?.id ?? null
            if (!automatic && task?.status === 'recorded' && submission.kind === 'goal') this.options.desktopCoordinator?.releaseHumanControl()
          } catch (error) {
            console.warn('[task] failed to record confirmed submission:', error instanceof Error ? error.name : 'Error')
            this.taskCoordinator.fail(platform.id, entry.conversationId)
          }
        }
        if (supportsFocusView(platform.id)) writeFocusDiagnostic({ sessionId: this.id, platformId: platform.id, conversationId: entry.conversationId },
          { event: 'user-started', turnId, inputLength: text.length, attachmentCount: files?.length ?? 0 })
        return turnId
      },
      onUserMessage: (text, attachments, turnId, imageSource) => {
        if (!isCurrent()) return
        const discarded = !!turnId && !this.focusChat.ownsTurn(platform.id, turnId)
        if (supportsFocusView(platform.id)) writeFocusDiagnostic({ sessionId: this.id, platformId: platform.id, conversationId: entry.conversationId },
          { event: discarded ? 'user-discarded' : 'user-captured', turnId, imageSource, inputLength: text.length, attachmentCount: attachments.length })
        if (discarded) return
        this.captureConversationMessage(platform.id, 'user', text, null, attachments, turnId)
      },
      onRawSent: textLength => {
        if (!isCurrent()) return
        this.focusChat.rawSent(platform.id)
        this.updateInjectionLedger(platform.id, ledger => addInjectionTraffic(ledger, textLength))
      },
      onContextTraffic: chars => { if (isCurrent()) this.updateInjectionLedger(platform.id, ledger => addInjectionTraffic(ledger, chars)) },
      onScheduledTask: call => {
        if (!isActive() || this.conversationReview?.protected(this.reviewOwner(platform.id, call.conversationId))) return
        this.recordRecentToolInstruction('scheduled_task', call.conversationId, call.messageId, call.rawJson)
        this.receiveScheduledTask(call)
      },
      onMailNotification: call => {
        if (!isActive() || this.conversationReview?.protected(this.reviewOwner(platform.id, call.conversationId))) return
        this.recordRecentToolInstruction('send_email', call.conversationId, call.messageId, call.rawJson)
        this.mailNotifications.receive(call,
          JSON.stringify([this.id, platform.id, call.conversationId, call.sourceSubmissionId, call.messageId]))
      },
      onProjectNotesRead: call => {
        if (!isActive() || this.conversationReview.protected(this.reviewOwner(platform.id, call.conversationId))) return
        const current = () => isActive() && this.promptInjectionEnabled && this.toolPromptReadCurrent(call)
        if (!current()) return
        const owner = this.reviewOwner(platform.id, call.conversationId)
        const observe = this.observeFocusTool('read_project_notes', call)
        const failProjectNotes = (message: string): void => {
          this.focusChat.stop(platform.id)
          entry.embed?.completeTask(message)
          if (this._groupId) this.interruptGroupTurn(entry, message)
        }
        let request: unknown
        try { request = JSON.parse(call.rawJson) } catch {
          const message = '读取项目说明的 JSON 格式有误，未发送附件。请重新发送任务。'
          observe?.({ status: 'failed', result: message, delivery: 'failed' })
          failProjectNotes(message)
          return
        }
        const signal = new AbortController().signal
        void this.replyProjectNotes(request, owner, call.messageId, signal, current).then(result => {
          observe?.({ status: result.ok ? 'done' : 'failed', result: result.message, delivery: result.delivery })
          if (result.ok) {
            const version = (request as Record<string, unknown> | null)?.version
            if (typeof version === 'string') void this.noteProjectRulesNotesRead(owner, version)
          } else {
            this.runner.refreshTerminal(result.message)
            if (current()) failProjectNotes(result.message)
          }
        }).catch(error => {
          const message = `项目说明附件发送失败：${error instanceof Error ? error.message : String(error)}`
          observe?.({ status: 'failed', result: message, delivery: 'failed' })
          this.runner.refreshTerminal(message)
          if (current()) failProjectNotes(message)
        })
      },
      onProjectRulesRequest: call => {
        const embed = entry.embed
        if (!embed || !isActive() || !this.active) return
        void this.handleProjectRulesRequest(platform.id, embed, isActive, call)
      },
      onToolPromptRead: call => {
        if (!isActive() || this.conversationReview?.protected(this.reviewOwner(platform.id, call.conversationId))) return
        this.recordRecentToolInstruction('read_tool_prompt', call.conversationId, call.messageId, call.rawJson)
        this.toolPromptReads.receive(call)
      },
      onAssistantMessage: (messageId, text, fallback, dotReplyAnchor, groupTurnId, taskCompleted) => {
        if (!isCurrent()) return
        if (platform.id === 'chatgpt' && entry.conversationId?.startsWith('dot:')) {
          if (this.focusChat.settled(platform.id, messageId, text, { appendReply: true, anchorMessageId: dotReplyAnchor })) {
            this.captureConversationMessage(platform.id, 'assistant', text, messageId)
            if (isActive() && !this.groupTurn) this.reportGroupReply(entry, messageId, text)
          }
          return
        }
        this.captureConversationMessage(platform.id, 'assistant', text, messageId)
        this.focusChat.settled(platform.id, messageId, text, fallback ? { fallback: true } : undefined)
        if (isActive()) this.reportGroupReply(entry, messageId, text, groupTurnId, taskCompleted === true)
        this.noteAutonomousReply(platform.id, messageId, 'response')
      },
      onGroupReplySettled: (groupTurnId, messageId, text) => { if (isActive()) this.reportGroupReply(entry, messageId, text, groupTurnId) },
      onGroupSendAnchored: (groupTurnId, baselineReplyId) => {
        if (isActive() && this._groupId) this.options.onGroupSendAnchored?.(groupTurnId, entry.conversationId, baselineReplyId)
      },
      onReplyUnconfirmed: (groupTurnId, _reason, _baselineReplyId, error) => {
        if (!isCurrent()) return
        this.conversationReview?.stop(this.reviewOwner(platform.id, entry.conversationId))
        this.focusChat.stop(platform.id)
        if (this.matchesActiveGroupTurn(entry, groupTurnId)) this.interruptGroupTurn(entry, error)
      },
      onLateReplyAvailable: (groupTurnId, baselineReplyId, messageId) => {
        if (isActive() && this._groupId) this.options.onGroupLateReplyAvailable?.(groupTurnId, entry.conversationId, baselineReplyId, messageId)
      },
      onPageFinishedLoad: conversationId => {
        if (isActive() && this._groupId) this.options.onGroupPageReloaded?.(conversationId)
      },
      onDotReplySettled: messageId => {
        if (isActive()) this.noteAutonomousReply(platform.id, messageId, 'response')
      },
      onReplyError: (groupTurnId, error) => {
        if (!isCurrent()) return
        this.conversationReview?.stop(this.reviewOwner(platform.id, entry.conversationId))
        this.focusChat.stop(platform.id)
        if (this.matchesActiveGroupTurn(entry, groupTurnId)) this.interruptGroupTurn(entry, error)
      },
      onReplyRerun: groupTurnId => {
        if (!isCurrent()) return
        this.focusChat.rerunReply(platform.id)
        if (isActive() && this._groupId && groupTurnId && !this.groupTurn &&
            this.options.onGroupTurnRerun?.(groupTurnId) === true) {
          this.groupTurn = {
            id: groupTurnId,
            entry,
            conversationId: entry.conversationId,
            acceptUnscopedReply: true
          }
        }
      },
      onUsageLimit: limit => {
        if (!isCurrent()) return
        const accountId = supportsPlatformAccounts(platform.id) ? this.accountIdFor(platform.id) : DEFAULT_PLATFORM_ACCOUNT_ID
        const key = `${platform.id}:${accountId}`
        if (!limit) {
          this.usageLimitNotifications.delete(key)
        } else if (isActive()) {
          const signature = `${limit.message}\n${limit.resetLabel ?? ''}`
          if (this.usageLimitNotifications.get(key) !== signature) {
            this.usageLimitNotifications.set(key, signature)
            this.notifyUsageLimit(platform.label, limit)
          }
        }
        if (isActive()) {
          if (!this.disposed) this.options.onUsageLimitChanged?.(this.id, platform.id, Boolean(limit))
          this.options.onSummaryChanged()
          if (this._groupId) this.options.onGroupUsageLimitChanged?.()
        }
      },
      onUsageLimitBlocked: (limit, groupTurnId) => {
        if (!isCurrent()) return
        this.conversationReview?.stop(this.reviewOwner(platform.id, entry.conversationId))
        this.focusChat.stop(platform.id)
        if (this.matchesActiveGroupTurn(entry, groupTurnId)) {
          this.interruptGroupTurn(entry, formatUsageLimitSummary(limit, platform.label))
        } else if (this.groupTask?.entry === entry && (!groupTurnId || groupTurnId === this.groupTask.originTurnId)) {
          this.clearGroupTask(entry)
        }
      },
      onHumanVerification: verification => {
        if (!isCurrent()) return
        const accountId = supportsPlatformAccounts(platform.id) ? this.accountIdFor(platform.id) : DEFAULT_PLATFORM_ACCOUNT_ID
        const key = `${platform.id}:${accountId}`
        if (!verification) {
          this.activeHumanVerifications.delete(key)
        } else if (isActive()) {
          if (!this.activeHumanVerifications.has(key)) {
            this.activeHumanVerifications.add(key)
            const now = Date.now()
            if (now - (this.humanVerificationNotifiedAt.get(key) ?? 0) >= 15_000) {
              this.humanVerificationNotifiedAt.set(key, now)
              this.notifyHumanVerification(platform.label, verification)
            }
          }
        }
        if (isActive()) {
          if (!this.disposed) this.options.onHumanVerificationChanged?.(this.id, platform.id, Boolean(verification), verification?.kind)
          this.options.onSummaryChanged()
          if (this._groupId) this.options.onGroupHumanVerificationChanged?.()
        }
      },
      onAssistantReasoning: (messageId, parts) => {
        if (!isCurrent() || !supportsFocusView(platform.id)) return
        this.focusChat.refreshReasoning(platform.id, entry.conversationId, messageId, parts)
      },
      onReviewReply: (messageId, text, token, pageCurrent, command) => {
        const embed = entry.embed
        if (!embed || !isActive()) return
        const owner = this.reviewOwner(platform.id, entry.conversationId)
        const turn = this.conversationReview.turn(owner, token)
        if (!turn || !owner.conversationId) return
        const resultOptions = { reviewToken: token, dotToolMessageId: messageId }
        const current = (): boolean => isActive() && entry.embed === embed && pageCurrent() &&
          entry.conversationId === owner.conversationId && this.conversationReview.turn(owner, token) === turn
        void this.conversationReview.reply(turn, messageId, text, {
          current, cwd: () => this.reviewDirectory(),
          readNotes: (request, signal) => {
            const bound = () => {
              if (!current()) return false
              if (turn.phase !== 'rules') return true
              const target = this.projectRuleTarget()
              return target.projectId === turn.target.projectId && target.directory === turn.target.directory && target.accountLinkKey === turn.target.accountLinkKey
            }
            return this.replyProjectNotes(request, owner, messageId, signal, bound, token)
          },
          ...(turn.phase === 'rules' ? {
            migration: this.projectRulesMigrationAccess(turn, current)
          } : {}),
          observe: request => this.focusChat.observeTool(platform.id, owner.conversationId!, messageId,
            turn.phase === 'rules' ? 'project_rules' : 'git_review',
            { title: turn.phase === 'rules' ? '整理项目约束' : 'Git 审查', request }, turn.turnId),
          command: (request, signal, owns, run) => {
            this.focusChat.command(platform.id, request.messageId, true)
            return this.runner.enqueueReviewCommand(request, owner.conversationId!, {
              signal, current: owns, run,
              send: body => this.enqueueTaskResult(body, owner, signal, owns, 'review-command:' + token + ':' + messageId, resultOptions)
            })
          },
          finish: (answer, report) => {
            if (!current()) return
            this.captureConversationMessage(platform.id, 'assistant', answer, messageId)
            if (report) this.focusChat.settled(platform.id, messageId, answer, { reviewReport: report })
            else this.focusChat.settled(platform.id, messageId, answer)
            embed.completeTask()
          },
          send: async (body, signal, owns) => {
            const outcome = await this.enqueueTaskResult(body, owner, signal, owns, 'review:' + token + ':' + messageId, resultOptions)
            return outcome === 'ok' ? 'sent' : outcome === 'unknown' || outcome === 'stuck' ? 'unknown' : 'failed'
          }
        }, command)
      },
      onAssistantHistoryMarkdown: (messageId, text, replyStatusTitle, imageReply, commandProse) => {
        if (!isCurrent()) return
        const conversationId = entry.conversationId
        if (!conversationId) return
        const savedId = platform.id === 'claude' && replyStatusTitle
          ? this.focusChat.claudeHistoryAnswerId(conversationId, messageId, text, replyStatusTitle)
          : messageId
        if (commandProse) {
          if (supportsFocusView(platform.id)) {
            this.focusChat.refreshAnswer(platform.id, conversationId, savedId, text, { commandProse: true })
          }
          return
        }
        const refreshed = this.options.store.refreshAssistantMessageMarkdown(conversationId, savedId, text)
        if (imageReply && !refreshed) {
          this.options.store.appendConversationMessage(conversationId, 'assistant', text, savedId, Date.now())
        }
        if (supportsFocusView(platform.id)) this.focusChat.refreshAnswer(platform.id, conversationId, savedId, text)
      },
      hasConversationPrompt: conversationId => isCurrent() && this.conversationTools.hasInjectedPrompt(platform.id, conversationId),
      onPromptInjected: conversationId => {
        if (isCurrent()) this.conversationTools.markPromptInjected(platform.id, conversationId)
      },
      planInjection: (fullPrefix, conversationId) => !isCurrent() ? null
        : planInjection(this.conversationTools.injectionLedger(platform.id, conversationId), fullPrefix, platform.id),
      onInjectionSent: (conversationId, plan) => {
        if (!isCurrent()) return
        const conversation = conversationId === null ? 'draft' : 'saved'
        if (!plan) {
          writeInjectionLedgerDiagnostic(platform.id, 'injection-unmatched', conversation, this.conversationTools.injectionLedger(platform.id, conversationId))
          return
        }
        const ledger = commitInjection(this.conversationTools.injectionLedger(platform.id, conversationId), plan, Date.now())
        this.conversationTools.setInjectionLedger(platform.id, conversationId, ledger)
        writeInjectionLedgerDiagnostic(platform.id, 'injection-committed', conversation, ledger, plan.mode)
        entry.embed?.refreshInjectionPlan()
      },
      onConversationBranched: conversationId => {
        if (!isCurrent()) return
        this.conversationTools.setInjectionLedger(platform.id, conversationId, null)
        writeInjectionLedgerDiagnostic(platform.id, 'injection-reset', conversationId === null ? 'draft' : 'saved', null)
      },
      onInterceptor: (status) => {
        if (!isCurrent()) return
        this.refreshChatGptBackgroundRendering?.()
        if (isActive() && (!status.enabled || !status.promptInjectionEnabled)) this.remoteRipgrepSend?.controller.abort()
        this.mailNotifications?.reconcile()
        this.toolPromptReads?.reconcile(); this.scheduledTaskTools?.reconcile()
        this.captureGoal(status.lastSentText)
        if (!this.disposed) this.options.onPendingQuestionsChanged(this.id, platform.id, status.pendingQuestion?.questions.length ?? 0)
        if (isActive()) this.notifyGroupPendingQuestionChanged(status.pendingQuestion)
        const taskRunning = status.taskStartedAt !== null && status.taskFinishedAt === null
        if (isActive() && taskRunning !== this.lastSummaryTaskRunning) {
          this.lastSummaryTaskRunning = taskRunning
          this.options.onSummaryChanged()
        }
        if (isActive()) this.send(IpcChannels.interceptorEvent, status)
        if (isActive() && status.installed && !pageReady) {
          pageReady = true
          this.options.scheduledTasks?.wake()
        }
        this.options.desktopCoordinator?.reconcile()
        void this.taskProgression?.wake()
      },
      onQuestion: (question, count) => {
        if (isActive()) this.notifyQuestion(question, count)
      },
      onQuestionRecorded: (messageId, rawJson) => {
        if (!isCurrent()) return
        const conversationId = entry.conversationId
        if (!conversationId) return
        try {
          this.options.store.saveRecentCommandJson(conversationId, messageId, rawJson)
        } catch (error) {
          console.warn('[cmd] question not recorded:', (error as Error).message)
        }
      },
      onTaskQuestion: (question, source) => { if (isCurrent()) this.recordTaskQuestion(platform.id, question, source) },
      onTaskCompleted: (messageId, source) => {
        if (!isActive()) return
        this.finalizeDeferredGroupTurn(entry, messageId)
        this.clearGroupTask(entry)
        this.refreshRemoteRipgrep()
        const capability = this.getComputerUseCapability(platform.id)
        if (capability.scopeSupported && capability.computerUseEnabled) {
          return this.completeComputerTaskFromModel(platform.id, messageId, source)
        } else this.notifyTaskCompleted('任务已完成', messageId)
      },
      shouldEndGroupHandoffTask: (messageId) => {
        if (!isActive() || !this._groupId || entry.groupHandoffReply !== messageId) return false
        if (entry.embed?.getInterceptorStatus().pendingQuestion) {
          console.info('[group] handoff end blocked: pending-question', { sessionId: this.id, groupId: this._groupId, messageId })
          return false
        }
        if (this.runner.hasInFlightWork() || this.listPendingExecutions().length > 0) {
          console.info('[group] handoff end blocked: in-flight-work', { sessionId: this.id, groupId: this._groupId, messageId })
          return false
        }
        const task = this.taskCoordinator.current(platform.id)
        if (task) {
          const step = task.progress?.currentStep
          const hasActiveStep = !!step && step.status !== 'delivered'
          const hasPendingTaskTool = this.pendingTaskComputer?.platformId === platform.id ||
            this.pendingTaskCommand?.lease.platformId === platform.id ||
            this.pendingTaskReply?.lease.platformId === platform.id
          if (hasActiveStep || hasPendingTaskTool || pendingTaskQuestion(task) ||
            task.backgroundDependencies?.some(dep => dep.state === 'waiting')) {
            console.info('[group] handoff end blocked: task-active', { sessionId: this.id, groupId: this._groupId, messageId })
            return false
          }
        }
        entry.groupHandoffReply = undefined
        return true
      },
      onGroupHandoffTaskEnded: () => {
        const task = this.taskCoordinator.current(platform.id)
        if (!task) return
        const step = task.progress?.currentStep
        if ((!step || step.status === 'delivered') &&
          this.pendingTaskComputer?.platformId !== platform.id &&
          this.pendingTaskCommand?.lease.platformId !== platform.id &&
          this.pendingTaskReply?.lease.platformId !== platform.id &&
          !pendingTaskQuestion(task) &&
          !task.backgroundDependencies?.some(dep => dep.state === 'waiting')) {
          this.stopAutonomousTask(platform.id, 'stopped')
        }
      },
      /*
       * ONLY the visible platform feeds the command loop.
       *
       * Not an optimisation â€” two live views with automation on would mean two sources of
       * "the model asked for this", and `executions.message_id` is the idempotency key that
       * makes a command run once. A hidden DeepSeek tab replaying its history into the same
       * terminal as the ChatGPT tab in front would be untraceable. Commands are recorded
       * under the conversation they were read from, so the visible one is the only correct
       * answer to "which conversation is this session driving".
       */
      onCommand: (command) => {
        if (!isCurrent()) return
        if (this.conversationReview?.protected(this.reviewOwner(platform.id, entry.conversationId))) return
        this.traceCommand(platform, {
          event: 'received', messageId: command.messageId, active: isActive(), live: command.live,
          commandLength: 'command' in command ? command.command.length : undefined, taskSourcePresent: Boolean(command.taskSource)
        })
        /*
         * Logged on BOTH sides of the gate.
         *
         * "The page reported a command" and "the app acted on one" are different facts, and
         * `isActive()` is what sits between them: with another platform in front, a command read
         * from a background view is dropped here â€” deliberately, and until now invisibly. That is
         * the combination that makes "the model answered with JSON and nothing ran" impossible to
         * diagnose from a log, which is exactly how this was found.
         */
        if (!isActive()) {
          this.traceCommand(platform, { event: 'skipped', reason: 'inactive-platform', messageId: command.messageId })
          console.warn(
            `[session] command DROPPED, this session is not the visible one ${JSON.stringify({
              messageId: command.messageId,
              command: 'command' in command ? command.command : command.files.map((file) => file.path)
            })}`
          )
          return
        }
        if (!command.live && this.focusChat.turns(platform.id, entry.conversationId).at(-1)?.reviewCommandScope) return
        console.info(
          `[session] command accepted ${JSON.stringify({
            messageId: command.messageId,
            description: command.description
          })}`
        )
        this.handleDetectedCommand(command)
        const isDot = platform.id === 'chatgpt' && entry.conversationId?.startsWith('dot:') === true
        const commandProse = !('type' in command) ? command.prose : undefined
        this.focusChat.command(platform.id, command.messageId, command.live, isDot, commandProse)
        if (isActive() && command.live && commandProse && !isDot) {
          this.reportGroupCommandProse(entry, command.messageId, commandProse)
        }
      },
      onComputerRequest: request => {
        if (!isCurrent()) return false
        if (this.conversationReview?.protected(this.reviewOwner(platform.id, entry.conversationId))) return false
        const accepted = this.receiveComputerUseRequest(platform.id, request)
        const conversationId = entry.embed?.conversationIdAtPath(request.pagePath)
        if (accepted && request.outcome === 'candidate' && conversationId) {
          this.recordRecentToolInstruction('computer', conversationId, request.messageId, request.rawJson)
        }
        return accepted
      },
      onComputerDocumentChanged: () => {
        if (!isCurrent()) return
        if (entry.pendingNewChatResetTimer) {
          clearTimeout(entry.pendingNewChatResetTimer)
          entry.pendingNewChatResetTimer = undefined
        }
        entry.recentNewChat = undefined
        pageReady = false
        if (platform.id === 'gemini') {
          this.clearGeminiHomeBaseline()
          if (!this.focusSending) this.pendingGeminiHomeBaseline = null
        }
        this.interruptTaskControl(platform.id)
      },
      onGeminiComposerMode: (mode, path) => {
        if (!isCurrent()) return
        const conversationId = platform.conversationIdFromPath(path)
        if (conversationId) {
          const key = geminiComposerModeKey(this.accountScope(platform.id), conversationId)
          try {
            if (this.options.store.getSetting(key) !== mode) this.options.store.setSetting(key, mode)
          } catch { /* The live page's mode remains authoritative. */ }
        }
        this.refreshComputerUseCapabilities()
      },
      onGeminiModelSelected: selection => {
        if (!isCurrent() || this.activePlatformId !== platform.id || !entry.embed) return
        const conversationId = platform.conversationIdFromPath(selection.path)
        const mode = selection.mode ?? this.resolveGeminiComposerMode(entry.embed, conversationId)
        const owner = this.reviewOwner(platform.id, conversationId)
        const previousModel = this.observedGeminiModels.get(this.observedGeminiModelKey(conversationId)) ?? null
        if (mode) this.saveGeminiPreferredModel(mode, selection.value, selection.label)
        this.geminiAutoRestoreCooldown.clear()
        this.recordObservedGeminiModel(owner, selection.value, mode, false)
        writeFocusDiagnostic(owner, {
          event: 'model-setting-outcome', setting: 'model', modelSource: 'page-user', outcome: 'ok',
          reason: 'selection-confirmed', previousModel, targetModel: selection.value, resultModel: selection.value,
          ...(mode ? { geminiModelMode: mode } : {})
        })
      },
      onParseFailed: (payload) => {
        if (!isActive()) return
        if (payload.live !== false) this.focusChat.parseFailed(platform.id, payload)
        this.runner.noteParseFailure(payload.text ?? '')
        if (payload.live === true) {
          const ledger = this.updateInjectionLedger(platform.id, noteInjectionViolation)
          if (ledger) writeInjectionLedgerDiagnostic(platform.id, 'injection-violation', entry.conversationId === null ? 'draft' : 'saved', ledger)
        }
        if (payload.live === true) void this.enqueueCommandRecovery(platform.id,
          (this.active || this.canRunConversationInBackground(platform.id)) && this.runner.canSendAutomaticResult(), false)
      },
      onCommandRecovery: recovery => {
        if (isActive()) this.focusChat.commandRecovery(platform.id, recovery)
      },
      onGeminiRefusal: (conversationId, messageId, generation) => {
        const embed = entry.embed
        if (!embed) return
        const current = () => !this.disposed && this.active && isActive() && !this.taskEnded && !this.stoppingTask &&
          entry.embed === embed && embed.getState().conversationId === conversationId
        if (!current()) return
        const owner = { sessionId: this.id, platformId: platform.id, conversationId }
        this.queueSend({ kind: 'recovery', owner, sourceId: messageId,
          text: 'Gemini 续接消息', retryable: () => false,
          execute: signal => signal.aborted || !current() || !this.runner.canSendAutomaticResult()
            ? Promise.resolve('stale') : embed.recoverGeminiRefusal(messageId, generation, signal),
          describeFailure: () => 'Gemini 续接消息的发送结果未确认，请在原始对话核对。',
          cancelled: () => 'stale', dedupeKey: `gemini-refusal:${conversationId}:${messageId}`
        })
      }
    }
  }

  private activeEmbed(): PlatformEmbed {
    const entry = this.embeds.get(this.activePlatformId)
    if (entry) return entry
    // Unreachable unless a platform id was persisted that no longer exists; fall back rather
    // than throw, because a stored row must never be able to make a session unopenable.
    const fallback = [...this.embeds.values()][0]
    this.activePlatformId = fallback.platform.id
    return fallback
  }

  /** Prepare the controller without opening a page. Reading state must never start navigation. */
  private ensureEmbed(platformId: string): PlatformEmbed {
    const entry = this.embeds.get(platformId) as PlatformEmbed
    if (entry.embed) return entry

    entry.embed = new ChatGptEmbed(
      entry.platform,
      this.embedHandlers(entry),
      entry.url || entry.platform.homeUrl
    )
    entry.embed.setVisibilityDiagOwner?.(() => ({ sessionId: this.id, groupId: this._groupId }))
    if (entry.terminalModeEnabled === false) entry.embed.setInterceptorEnabled(false)
    entry.embed.setPromptInjectionEnabled(this.promptInjectionEnabled)
    const capability = this.getComputerUseCapability(platformId)
    entry.embed.setComputerUseRecognitionEnabled(capability.scopeSupported && capability.computerUseEnabled && !this.options.computerUseBlocked?.())
    entry.embed.setSendBlock(null)
    // A lazy platform must inherit the real slot BEFORE attach starts its first navigation.
    // Hiding a zero-sized view first lets the outer bounds change while Chromium's native
    // content host retains a 0x0 viewport; showing the original page then appears to fix it.
    if (this.lastBounds) entry.embed.setBounds(this.lastBounds)
    entry.embed.setVisible(false)
    entry.embed.setBaselinePolicy(this.runner?.getAutomation().mode === 'auto')
    /*
     * A NEW EMBED STARTS WITH THE FALLBACK PROMPT, so the runtime's real one has to be pushed
     * into it here.
     *
     * `ChatGptEmbed` holds the prefix per view, and every other call site pushes it to the
     * ACTIVE view (`this.embed.setPromptParts(...)`). A view created later therefore keeps the
     * generic fallback â€” which does not describe this machine â€” and switching to it would
     * inject the wrong prompt, or (when the fallback is identical to what the page already has)
     * look like nothing was injected at all.
     */
    entry.embed.setPromptParts(buildTerminalPromptParts(this.environment, this.toolPrompt(entry.platform.id), entry.platform.id))
    this.refreshComputerUseStepContext(platformId)
    /*
     * Same reasoning as the prompt above, one line down: the theme lives per VIEW, so a view
     * created after the last theme change would otherwise come up wearing the old one — and
     * the only way to notice would be to switch platform and look.
     */
    entry.embed.setTheme(this.options.settings().theme)
    if (entry.platform.id === this.activePlatformId) {
      this.syncActiveCommandBadge()
    }
    return entry
  }

  /** The current platform's controller. It may be available before its page is loaded. */
  get embed(): ChatGptEmbed {
    const entry = this.activeEmbed()
    return entry.embed ?? this.ensureEmbed(entry.platform.id).embed!
  }

  private loadEmbed(platformId: string, purpose: 'use' | 'preload' = 'use'): ChatGptEmbed {
    const entry = this.ensureEmbed(platformId)
    const embed = entry.embed!
    const window = this.window
    if (this.disposed || !window || window.isDestroyed()) return embed
    // Selection, scheduled work and group turns need the terminal even if startup
    // already preloaded the page. Remote connections probe in their ready callbacks.
    if (purpose === 'use' && !this.terminalRequested) {
      this.terminalRequested = true
      if (!this.web2term && !this.remoteShell && this.ssh.getState().status !== 'connecting') {
        void this.probeEnvironment()
      }
    }
    if (!embed.contents()) {
      if (entry.conversationId && isEphemeralConversation(entry.platform, entry.conversationId)) {
        entry.localOnlyConversationId = entry.conversationId
        entry.conversationId = null
        entry.restoringConversationId = undefined
      } else if (this.options.portable && entry.conversationId) {
        entry.restoringConversationId = entry.conversationId
      }
      blockPlatformWebNotifications(entry.platform)
      this.pageLifecycleEpoch++
      this.recordVisibilityDiag?.('runtime-load-embed', {
        platformId, lastBounds: this.lastBounds ? { ...this.lastBounds } : null
      })
      embed.attach(window)
      this.options.onSummaryChanged()
    }
    return embed
  }

  private recordVisibilityDiag(event: string, details: Record<string, unknown> = {}): void {
    writeEmbedVisibilityDiagnostic(event, {
      sessionId: this.id,
      groupId: this._groupId,
      active: this.active,
      embedVisible: this.embedVisible,
      ...details
    })
  }

  reloadLoadedPage(): void {
    this.activeEmbed().embed?.reload()
  }

  attach(parent: BrowserWindow, loadPage = false): void {
    if (this.window === parent && !parent.isDestroyed()) return
    this.window = parent
    if (loadPage || this.active) this.loadEmbed(this.activePlatformId, this.active ? 'use' : 'preload')
    this.options.onSummaryChanged()
  }

  setActive(active: boolean): void {
    if (!active) this.compaction?.hide()
    if (!active) this.remoteRipgrepSend?.controller.abort()
    if (!active) { this.focusFileRequest = null; this.focusFileCache = null }
    // Selecting another workspace hides this conversation, but does not replace its
    // terminal, target or send owner. Only desktop-tool authority needs that handover.
    if (!active && !this.canRunConversationInBackground()) {
      this.mailNotifications?.cancel(); this.toolPromptReads?.cancel(); this.scheduledTaskTools?.cancel()
      this.scheduledSendAbort?.abort()
      if (this.active) this.interruptTaskControl(this.activePlatformId)
    }
    const prevActive = this.active
    if (this.active !== active) this.pageLifecycleEpoch++
    this.active = active
    if (!active) {
      // Invalidate any pending snapshot hide and require the next mounted App view
      // to report both real slot bounds and its desired visibility before revealing.
      this.embedSnapshotSerial++
      this.snapshotHideInFlight = false
      this.hasRealSlotBounds = false
      this.embedVisible = false
    }
    writeEmbedVisibilityDiagnostic('runtime-set-active', {
      sessionId: this.id, groupId: this._groupId, platformId: this.activePlatformId,
      prevActive, nextActive: active, embedVisible: this.embedVisible, hasRealSlotBounds: this.hasRealSlotBounds,
      hasEmbed: Boolean(this.activeEmbed().embed), lastBounds: roundBounds(this.lastBounds)
    })
    if (active) this.loadEmbed(this.activePlatformId)
    this.refreshChatGptBackgroundRendering?.()
    this.syncWindowsHelperDemand()
    this.taskProgression?.reconcile()
    if (active) { this.flushTaskTools(); void this.taskProgression?.wake() }
    this.applyVisibility()
    this.options.scheduledTasks?.wake()
  }

  /**
   * Push an app-theme change into every view of this session.
   *
   * Every view, not just the visible one: the hidden platform's page is still rendered, and a
   * view whose theme was never updated is a page that comes up in the wrong colours the next
   * time it is switched to. Views that do not exist yet are covered by `ensureEmbed`, which
   * reads the theme from settings.
   */
  setTheme(theme: AppTheme): void {
    for (const compaction of this.compactions.values()) compaction.setTheme(theme)
    for (const entry of this.embeds.values()) entry.embed?.setTheme(theme)
  }

  /**
   * Show one platform's view and hide the other.
   *
   * Only the visible view is driveable, so this is also where the command baseline is re-armed:
   * the newly shown page has replies on screen that were written long ago, and without a fresh
   * baseline the next check would treat the last one as a live command and execute it.
   *
   * A computer-use task may be interrupted by an explicit platform switch. Legacy tasks
   * and an in-flight human send retain their existing guard. Revoke the old authority first.
   */
  switchPlatform(platformId: string): boolean {
    const entry = this.embeds.get(platformId)
    if (!entry || platformId === this.activePlatformId) return false
    if (this.focusSending || this.taskRunning() && !this.taskCoordinator.current(this.activePlatformId)) return false
    this.compaction?.hide()
    this.pendingCompaction = null
    this.interruptGroupTurn(this.activeEmbed())
    this.interruptTaskControl(this.activePlatformId)
    const previousPlatformId = this.activePlatformId
    this.activePlatformId = platformId
    this.syncWindowsHelperDemand()
    if (!this.sendDelayCustomized) this.preferredSendDelaySeconds = defaultTerminalSendDelaySeconds(platformId)
    this.runner.setSendDelay(this.preferredSendDelaySeconds)
    this.mountedTerminals.notifyDefaultSendDelayChanged()
    const embed = this.loadEmbed(platformId)
    writeEmbedVisibilityDiagnostic('runtime-switch-platform', {
      sessionId: this.id, groupId: this._groupId, platformId,
      active: this.active, embedVisible: this.embedVisible, lastBounds: roundBounds(this.lastBounds)
    })
    /*
     * Re-pushed on every switch, not just at creation: this view may have been created before
     * the last environment probe or SSH handover, in which case its copy of the prompt is stale
     * and the page would inject a description of the wrong machine.
     */
    const prompts = buildTerminalPromptParts(this.environment, this.toolPrompt(entry.platform.id), entry.platform.id)
    embed.setPromptParts(prompts)
    this.applyVisibility()
    void embed.armCommandBaseline()
    /*
     * One line naming the platform, the prompt length, and whether the environment behind it is
     * the real probe result or the generic fallback.
     *
     * The prompt is stored per view, so "this view has the wrong prompt" has no symptom other
     * than messages going out un-prefixed â€” which looks exactly like terminal mode being off.
     * `detected` is what separates a probed machine from `FALLBACK_ENVIRONMENT`; the length
     * alone does not, because the two can coincide.
     */
    const prefix = prompts.prefix
    console.info(
      `[session] ${this.id.slice(0, 8)} switched to ${entry.platform.label} ` +
        `(prompt=${prefix.length} detected=${this.environment.detected} ` +
        `os=${JSON.stringify(this.environment.osCaption)})`
    )
    /*
     * Push the new view's state immediately instead of waiting for its next event: a page that
     * is already loaded and idle emits nothing, so the address bar and the interceptor panel
     * would keep describing the platform that is no longer on screen.
     */
    const nextStatus = embed.getInterceptorStatus()
    this.lastSummaryTaskRunning = nextStatus.taskStartedAt !== null && nextStatus.taskFinishedAt === null
    this.send(IpcChannels.embedState, this.getEmbedState())
    this.send(IpcChannels.interceptorEvent, nextStatus)
    this.send(IpcChannels.questionChatState, embed.getQuestionChatState())
    this.syncAutonomousTask(platformId, embed.getState().conversationId)
    this.syncActiveCommandBadge()
    this.notifyGroupPendingQuestionChanged(nextStatus.pendingQuestion)
    if (!this.disposed) {
      this.options.onHumanVerificationChanged?.(this.id, previousPlatformId, false)
      const activeVerification = embed.getHumanVerification()
      this.options.onHumanVerificationChanged?.(this.id, platformId, Boolean(activeVerification), activeVerification?.kind)
      this.options.onUsageLimitChanged?.(this.id, previousPlatformId, false)
      this.options.onUsageLimitChanged?.(this.id, platformId, Boolean(embed.getUsageLimit?.()))
    }
    if (this._groupId) {
      this.options.onGroupUsageLimitChanged?.()
      this.options.onGroupHumanVerificationChanged?.()
      this.options.onGroupLoginRequiredChanged?.()
    }
    this.options.onGroupAccountChanged?.(platformId, supportsPlatformAccounts(platformId) ? this.accountIdFor(platformId) : DEFAULT_PLATFORM_ACCOUNT_ID)
    this.refreshChatGptBackgroundRendering?.()
    this.options.onSummaryChanged()
    return true
  }

  private accountEmbedEntry(platformId: AccountPlatformId, accountId: string): PlatformEmbed {
    const platform = platformForAccount(platformId, accountId)
    const location = platformConversationLocation(platformId, this.accountLocations(platformId).get(accountId) ?? '')
    const accountScope = accountId === DEFAULT_PLATFORM_ACCOUNT_ID ? undefined : accountId
    const conversationId = platformId === 'chatgpt' && location?.conversationId?.startsWith('dot:')
      ? this.resolveDotConversationId(location.conversationId, accountScope)
      : (location?.conversationId ?? null)
    return {
      platform,
      embed: null,
      title: conversationId ? normalizePlatformConversationTitle(platformId, this.options.store.conversationTitle(conversationId), platform.label) : '',
      restoringConversationId: this.options.portable ? conversationId ?? undefined : undefined,
      url: location?.url ?? platform.homeUrl,
      conversationId
    }
  }

  private hasActiveRuntimeWork(): boolean {
    return this.taskRunning() || Boolean(this.stoppingTask) || Boolean(this.focusRevision) || this.runner.hasInFlightWork() ||
      Boolean(this.activeEmbed().embed?.getInterceptorStatus().pendingQuestion) || this.backgroundTaskResults.isSending ||
      this.mailNotifications.busy || this.toolPromptReads.busy || this.scheduledTaskTools.busy ||
      Boolean(this.scheduledSendAbort) || [...this.pageQueues.values()].some(queue => queue.state().pending > 0)
  }

  private chatGptThrottleBlockReason(entry: PlatformEmbed, contents: Electron.WebContents): string | null {
    const platformId = entry.platform?.id ?? 'chatgpt'
    const embed = entry.embed
    if (this.disposed || this.embeds.get(platformId) !== entry || !embed || embed.contents() !== contents) return 'workspace-or-view-replaced'
    const isActivePlatform = !this.activePlatformId || this.activePlatformId === platformId
    if (this.active && isActivePlatform) return 'workspace-active'
    const viewReason = embed.backgroundThrottleBlockReason(contents)
    if (viewReason) return viewReason
    const status = embed.getInterceptorStatus()
    if (!status.installed) return 'interceptor-unavailable'
    if (status.pendingQuestion) return 'question-pending'
    if (status.taskStartedAt !== null && status.taskFinishedAt === null) return 'interceptor-task-active'
    if (this.taskCoordinator.current(platformId)) return 'conversation-task-active'
    if (this.groupSend?.entry === entry || this.groupTurn?.entry === entry || this.groupTask?.entry === entry) return 'group-work-active'
    if (isActivePlatform) {
      if (this.aiOutboundQueue.state().pending > 0) return 'send-queue-pending'
      if (this.hasActiveRuntimeWork()) return 'workspace-work-active'
    }
    if ([...this.compactions.values()].some(task => task.busy || task.inProgress)) return 'compaction-active'
    if (this.backgroundTasks.getState().tasks.some(task => task.conversationId === entry.conversationId &&
      ['checking', 'running'].includes(task.status))) return 'background-task-active'
    return null
  }

  private updateChatGptBackgroundRendering(): void {
    const timers = this.idleBackgroundTimers ?? (this.idleBackgroundTimers = new Map())
    const checks = this.idleBackgroundChecks ?? (this.idleBackgroundChecks = new Map())
    const cancelFor = (platformId: string): void => {
      const timer = timers.get(platformId)
      if (timer) {
        clearTimeout(timer)
        timers.delete(platformId)
      }
      const check = checks.get(platformId)
      if (check) {
        check.invalidated = true
        checks.delete(platformId)
      }
    }

    for (const platformId of [...timers.keys()]) {
      if (this.disposed || !this.embeds.has(platformId)) cancelFor(platformId)
    }
    for (const platformId of [...checks.keys()]) {
      if (this.disposed || !this.embeds.has(platformId)) cancelFor(platformId)
    }

    for (const [platformId, entry] of this.embeds) {
      const embed = entry?.embed
      const contents = embed?.contents()
      const isActivePlatform = !this.activePlatformId || this.activePlatformId === platformId
      if (!entry || !embed || !contents || this.disposed || (this.active && isActivePlatform)) {
        cancelFor(platformId)
        embed?.setIdleBackgroundThrottling(false)
        continue
      }

      if ((embed.isIdleBackgroundThrottled() || checks.has(platformId)) && this.chatGptThrottleBlockReason(entry, contents)) {
        const check = checks.get(platformId)
        if (check) check.invalidated = true
        embed.setIdleBackgroundThrottling(false)
      }
      if (embed.isIdleBackgroundThrottled() || timers.has(platformId) || checks.has(platformId)) continue

      // A native reply can finish without a task event. Recheck an inactive page until it
      // settles, then stop polling it. Queue and task changes can wake it synchronously.
      const timer = setTimeout(async () => {
        timers.delete(platformId)
        if (!this.chatGptThrottleBlockReason(entry, contents)) {
          const check = { invalidated: false }
          checks.set(platformId, check)
          try {
            if (await embed.readBackgroundIdle(contents) && !check.invalidated && !this.chatGptThrottleBlockReason(entry, contents)) {
              embed.setIdleBackgroundThrottling(true)
            }
          } finally {
            if (checks.get(platformId) === check) checks.delete(platformId)
          }
        }
        this.updateChatGptBackgroundRendering()
      }, 2000)
      timer.unref()
      timers.set(platformId, timer)
    }
  }

  throttleProbeTarget(contents: Electron.WebContents) {
    for (const entry of this.embeds.values()) {
      const embed = entry?.embed
      if (!entry || !embed || embed.contents() !== contents) continue
      const blockReason = () => this.chatGptThrottleBlockReason(entry, contents)
      return { blockReason, apply: (onInterrupted: (reason: string) => void) =>
        blockReason() ? null : embed.startThrottleProbe(contents, onInterrupted) }
    }
    return null
  }

  private checkAccountSwitch(owner: FocusOwner, platformId: AccountPlatformId): void {
    const label = ACCOUNT_PLATFORMS[platformId].label
    if (!this.ownsAccountFocus(owner, platformId)) throw new Error(`当前 ${label} 对话已切换。`)
    this.assertAccountSwitchIdle(platformId, owner.conversationId)
  }

  private assertAccountSwitchIdle(platformId: string, conversationId: string | null): void {
    if (this.hasActiveRuntimeWork() || this.taskCoordinator.current(platformId) ||
        [...this.compactions.values()].some(task => task.busy || task.inProgress) ||
        !!conversationId && this.backgroundTasks.getState().tasks.some(task => task.conversationId === conversationId &&
          ['checking', 'running'].includes(task.status))) {
      throw new Error('任务正在运行，请等待完成或结束任务后再切换账号。')
    }
    if (this.aiOutboundQueue.state().pending > 0) throw new Error('请先处理发送队列中的消息，再切换账号。')
  }

  ownsAccountFocus(owner: FocusOwner, platformId?: AccountPlatformId): boolean {
    if (!this.active || !supportsPlatformAccounts(owner.platformId)) return false
    if (platformId && owner.platformId !== platformId) return false
    return this.ownsFocus(owner)
  }

  assertAccountRemovableSync(platformId: AccountPlatformId, accountId: string): void {
    const label = ACCOUNT_PLATFORMS[platformId].label
    for (const compaction of this.compactions.values()) {
      if (!compaction.usesAccount(platformId, accountId)) continue
      if (compaction.busy || compaction.inProgress) {
        throw new Error(`该 ${label} 账号正在执行会话压缩或生成交接文档，请等待完成或取消任务后再删除。`)
      }
      if (!compaction.ownedBy(platformId, accountId) && compaction.resumable) {
        throw new Error(`有尚未完成或待处理的任务交接正在使用该 ${label} 账号，请先完成或取消该任务后再删除。`)
      }
    }
    const savedScopes = new Set<string | undefined>([undefined])
    for (const id of ACCOUNT_PLATFORM_IDS) {
      for (const account of listPlatformAccounts(this.options.store, id)) {
        if (account.id !== DEFAULT_PLATFORM_ACCOUNT_ID) savedScopes.add(account.id)
      }
    }
    for (const scopeAccountId of savedScopes) {
      const mapKey = scopeAccountId ?? DEFAULT_PLATFORM_ACCOUNT_ID
      if (this.compactions.has(mapKey)) continue
      if (mapKey === accountId && accountId !== DEFAULT_PLATFORM_ACCOUNT_ID) continue
      if (savedCompactionUsesAccount(this.options.store, this.id, scopeAccountId, platformId, accountId, mapKey === accountId)) {
        throw new Error(`有尚未完成或待处理的任务交接正在使用该 ${label} 账号，请先完成或取消该任务后再删除。`)
      }
    }
    const queueAccountId = accountId === DEFAULT_PLATFORM_ACCOUNT_ID ? undefined : accountId
    if (this.aiOutboundQueue.stateFor({ sessionId: this.id, platformId, conversationId: null, accountId: queueAccountId }).pending > 0) {
      throw new Error(`该 ${label} 账号的发送队列中仍有待处理消息，请先处理后再删除。`)
    }
    if (this.accountIdFor(platformId) !== accountId) return
    if (this.switchingAccountPlatform === platformId) throw new Error(`正在切换 ${label} 账号，请稍后再试。`)
    if (this.taskCoordinator.current(platformId)) {
      throw new Error(`该 ${label} 账号仍有任务正在运行，请等待完成或结束任务后再删除。`)
    }
    const entry = this.embeds.get(platformId)
    const status = entry?.embed?.getInterceptorStatus()
    if (status?.pendingQuestion || (status?.taskStartedAt !== null && status?.taskFinishedAt === null)) {
      throw new Error(`该 ${label} 账号有任务正在运行，请等待完成或结束任务后再删除。`)
    }
    if (entry?.conversationId && this.backgroundTasks.getState().tasks.some(task =>
      task.conversationId === entry.conversationId && ['checking', 'running'].includes(task.status))) {
      throw new Error(`该 ${label} 账号仍有后台命令正在运行，请等待完成或结束后再删除。`)
    }
    if (this.activePlatformId === platformId && this.hasActiveRuntimeWork()) {
      throw new Error(`该 ${label} 账号有任务或操作正在运行，请等待完成或结束任务后再删除。`)
    }
  }

  async assertAccountPageIdle(platformId: AccountPlatformId, accountId: string): Promise<void> {
    if (this.accountIdFor(platformId) !== accountId) return
    const embed = this.embeds.get(platformId)?.embed
    if (!embed) return
    const label = ACCOUNT_PLATFORMS[platformId].label
    const [page, sideBusy] = await Promise.all([embed.readFocusSnapshot(), embed.questionChatGenerating()])
    if (page?.generating === 'active' || page?.waiting || sideBusy) {
      throw new Error(`该 ${label} 账号仍在回答，请等待完成或停止生成后再删除。`)
    }
  }

  private activateAccount(
    platformId: AccountPlatformId,
    accountId: string,
    activeOnPlatform: boolean,
    previousEmbed: ChatGptEmbed | null | undefined,
    pendingCompaction: { conversationId: string; url: string } | null = null
  ): void {
    if (activeOnPlatform) {
      this.compaction?.hide()
      this.interruptGroupTurn(this.activeEmbed())
    }
    this.focusChat.resetContext(platformId)
    this.pendingConversationMessages.delete(platformId)
    this.pendingContextUsage.delete(platformId)
    this.lastSubmissions.delete(platformId)
    const workspace = this.accountWorkspace(platformId)
    const previousKey = `${platformId}:${workspace.accountId}`
    this.activeHumanVerifications.delete(previousKey)
    this.usageLimitNotifications.delete(previousKey)
    workspace.accountId = accountId
    this.conversationTools.setAccountScope(platformId, this.accountScope(platformId))
    const next = this.accountEmbedEntry(platformId, accountId)
    this.embeds.set(platformId, next)
    this.taskCoordinator.clearContext(platformId)
    const loadPage = activeOnPlatform && (this.active || pendingCompaction !== null || !!previousEmbed?.contents())
    if (this.window) previousEmbed?.destroy(this.window)
    if (activeOnPlatform) {
      this.taskEnded = false
      this.pendingCompaction = pendingCompaction
      this.remoteRipgrepSend?.controller.abort()
      this.focusUiRecoveredTurn = null
      this.focusFileRequest = null
      this.focusFileCache = null
      this.pendingGoal = ''
      this.deferredCommands.clear()
      this.lastSummaryTaskRunning = false
      this.focusChat.context(platformId, next.conversationId)
      const embed = loadPage ? this.loadEmbed(platformId, this.active || pendingCompaction ? 'use' : 'preload') : null
      this.applyVisibility()
      this.syncAutonomousTask(platformId, next.conversationId)
      this.refreshComputerUseCapabilities()
      if (embed) {
        this.send(IpcChannels.embedState, this.getEmbedState())
        this.send(IpcChannels.interceptorEvent, embed.getInterceptorStatus())
        this.send(IpcChannels.questionChatState, null)
      }
    }
    if (activeOnPlatform) this.options.onGroupAccountChanged?.(platformId, accountId)
    this.options.onSummaryChanged()
  }

  detachAccountPage(platformId: AccountPlatformId, accountId: string): void {
    if (this.accountIdFor(platformId) !== accountId) return
    const previous = this.embeds.get(platformId)
    const nextAccountId = fallbackPlatformAccountId(listPlatformAccounts(this.options.store, platformId), accountId)
    this.activateAccount(platformId, nextAccountId, this.activePlatformId === platformId, previous?.embed)
  }

  releaseAccount(platformId: AccountPlatformId, accountId: string): void {
    this.cancelBackgroundAccountNotifications(platformId, accountId)
    const hadLocation = this.accountLocations(platformId).delete(accountId)
    this.conversationTools.clearPlatformAccountDraft(platformId, accountId)
    const accountCompaction = this.compactions.get(accountId)
    if (accountId !== DEFAULT_PLATFORM_ACCOUNT_ID) {
      if (accountCompaction) {
        accountCompaction.dispose()
        this.compactions.delete(accountId)
      }
      this.options.store.setSetting(compactionStorageKey(this.id, accountId), '')
    } else {
      if (accountCompaction?.ownedBy(platformId, accountId)) {
        accountCompaction.dispose()
        this.compactions.delete(accountId)
      }
      if (savedCompactionOwnedByAccount(this.options.store, this.id, undefined, platformId, accountId)) {
        this.options.store.setSetting(compactionStorageKey(this.id, undefined), '')
      }
    }
    if (this.accountIdFor(platformId) !== accountId) {
      if (hadLocation) this.options.onSummaryChanged()
      return
    }
    this.detachAccountPage(platformId, accountId)
  }

  async switchAccount(owner: FocusOwner, account: PlatformAccount, adding = false): Promise<void> {
    if (!supportsPlatformAccounts(owner.platformId)) throw new Error('当前平台不支持切换账号。')
    const platformId = owner.platformId
    const label = ACCOUNT_PLATFORMS[platformId].label
    if (account.cleanupPending) throw new Error('该账号的本地登录数据尚未清理完成，请重试删除。')
    if (this.switchingAccountPlatform) throw new Error(`正在切换 ${label} 账号。`)
    this.checkAccountSwitch(owner, platformId)
    if (account.id === this.accountIdFor(platformId)) {
      return
    }
    this.switchingAccountPlatform = platformId
    try {
      if (adding) {
        const platform = platformForAccount(platformId, account.id)
        await applyChatPartitionProxy(platform.partition, this.options.settings().embedProxy[platformId] ?? '')
        blockPlatformWebNotifications(platform)
      }
      const previous = this.activeEmbed()
      const [page, sideBusy] = await Promise.all([
        previous.embed?.readFocusSnapshot(), previous.embed?.questionChatGenerating()
      ])
      this.checkAccountSwitch(owner, platformId)
      if (this.activeEmbed() !== previous) throw new Error(`当前 ${label} 对话已切换。`)
      if (page?.generating === 'active' || page?.waiting || sideBusy) throw new Error(`${label} 仍在回答，请等待完成或停止生成。`)
      if (page?.nativeDraft) throw new Error(`${label} 原始页面有草稿，请先处理草稿再切换账号。`)
      if (isEphemeralConversation(previous.platform, owner.conversationId)) {
        this.accountLocations(platformId).set(this.accountIdFor(platformId), previous.platform.homeUrl)
      }
      if (adding) savePlatformAccount(this.options.store, platformId, account)
      this.activateAccount(platformId, account.id, true, previous.embed)
    } finally { this.switchingAccountPlatform = null }
  }

  /** Switch a group member session's platform and/or account atomically without firing an intermediate slot conflict. */
  async switchGroupIdentity(platformId: string, accountId: string): Promise<void> {
    const target = this.embeds.get(platformId)
    if (!target) throw new Error('不支持切换到目标 AI 平台。')
    const normalizedAccount = accountId.trim() || DEFAULT_PLATFORM_ACCOUNT_ID
    if (supportsPlatformAccounts(platformId)) {
      const account = listPlatformAccounts(this.options.store, platformId).find(item => item.id === normalizedAccount)
      if (!account || account.cleanupPending) throw new Error('所选账号已不可用，请重新选择。')
    } else if (normalizedAccount !== DEFAULT_PLATFORM_ACCOUNT_ID) {
      throw new Error('该平台仅支持默认账号。')
    }
    const platformChanged = platformId !== this.activePlatformId
    const currentTargetAccount = supportsPlatformAccounts(platformId) ? this.accountIdFor(platformId) : DEFAULT_PLATFORM_ACCOUNT_ID
    const accountChanged = normalizedAccount !== currentTargetAccount
    if (!platformChanged && !accountChanged) {
      return
    }
    if (this.switchingAccountPlatform) throw new Error('正在切换平台或账号，请稍候。')
    const previous = this.activeEmbed()
    this.assertAccountSwitchIdle(previous.platform.id, previous.conversationId)
    this.switchingAccountPlatform = platformId
    try {
      const entries = platformChanged && accountChanged ? [previous, target] : [previous]
      const pages = await Promise.all(entries.map(async entry => {
        const embed = entry.embed
        const [page, sideBusy] = await Promise.all([
          embed?.readFocusSnapshot(), embed?.questionChatGenerating()
        ])
        return { entry, embed, page, sideBusy }
      }))
      if (this.disposed || this.activeEmbed() !== previous || this.embeds.get(platformId) !== target ||
          pages.some(({ entry, embed }) => entry.embed !== embed)) {
        throw new Error('当前成员会话已变化，请重试。')
      }
      this.assertAccountSwitchIdle(previous.platform.id, previous.conversationId)
      for (const { entry, page, sideBusy } of pages) {
        if (page?.generating === 'active' || page?.waiting || sideBusy) {
          throw new Error(`${entry.platform.label} 仍在回答，请等待完成或停止生成后再切换平台或账号。`)
        }
        if (accountChanged && entry === target && page?.nativeDraft) {
          throw new Error(`${entry.platform.label} 原始页面有草稿，请先处理草稿再切换账号。`)
        }
      }
      if (isEphemeralConversation(previous.platform, previous.conversationId) && supportsPlatformAccounts(previous.platform.id)) {
        this.accountLocations(previous.platform.id).set(this.accountIdFor(previous.platform.id), previous.platform.homeUrl)
      }
      if (supportsPlatformAccounts(platformId) && accountChanged) {
        this.activateAccount(platformId, normalizedAccount, !platformChanged, target.embed)
      }
      if (platformChanged && !this.switchPlatform(platformId)) {
        if (supportsPlatformAccounts(platformId) && accountChanged) {
          this.activateAccount(platformId, currentTargetAccount, false, this.embeds.get(platformId)?.embed)
        }
        throw new Error('切换平台失败，请确认成员空闲后重试。')
      }
    } finally {
      this.switchingAccountPlatform = null
    }
  }

  /** Which platform this session is currently showing. */
  get activePlatform(): ChatPlatform {
    return this.activeEmbed().platform
  }

  private applyVisibility(): void {
    for (const entry of this.embeds.values()) {
      // A platform that was never switched to has no view yet, and must not get one merely
      // because visibility was recalculated.
      if (!entry.embed) continue
      const visible = this.active && this.embedVisible && this.hasRealSlotBounds && entry.platform.id === this.activePlatformId
      const before = entry.embed.getVisibilityDiagState()
      entry.embed.setVisible(visible)
      if (before.visible !== visible || before.nativeVisible !== visible) {
        writeEmbedVisibilityDiagnostic('apply-visibility', {
          sessionId: this.id, groupId: this._groupId, platformId: entry.platform.id,
          activePlatformId: this.activePlatformId, active: this.active, embedVisible: this.embedVisible,
          intendedVisible: visible, beforeVisible: before.visible, beforeNativeVisible: before.nativeVisible
        })
      }
    }
  }

  focus(): boolean {
    const window = this.window
    if (!window || window.isDestroyed()) return false
    this.options.onActivate(this.id)
    if (window.isMinimized()) window.restore()
    if (!window.isVisible()) window.show()
    window.focus()
    return true
  }

  focusNotification(target: NotificationTarget): boolean {
    if (this.disposed || target.sessionId !== this.id || !this.focus()) return false
    if (target.platformId !== this.activePlatformId) {
      if (this.taskRunning() || !this.switchPlatform(target.platformId)) return false
    }
    if (target.conversationId && this.getEmbedState().conversationId !== target.conversationId) {
      // A stale notification must not replace a different conversation's running task.
      if (this.taskRunning()) return false
      if (isEphemeralConversation(this.activePlatform, target.conversationId)) {
        this.activeEmbed().localOnlyConversationId = target.conversationId
        this.send(IpcChannels.embedState, this.getEmbedState())
        return true
      }
      const targetUrl = target.platformId === 'chatgpt' && target.conversationId.startsWith('dot:')
        ? this.dotConversationUrl(target.conversationId)
        : this.activePlatform.conversationUrl(target.conversationId)
      this.navigateEmbed(targetUrl)
    }
    return true
  }

  setTitle(title: string): void {
    this.customTitle = title.trim()
    this.options.onSummaryChanged()
  }

  setProjectId(projectId: string | null): void {
    this.projectId = projectId
    this.refreshDirectoryNotes()
    this.options.onSummaryChanged()
  }

  persistentState(): {
    id: string
    projectId: string | null
    groupId: string | null
    title: string
    url: string
    conversationId: string | null
    platformId: string
    claudeWorkspace?: string
    geminiWorkspace?: string
    deepseekWorkspace?: string
    chatgptWorkspace?: string
    aistudioWorkspace?: string
    paused: boolean
    promptInjectionEnabled: boolean
    localCwd: string
    sshHostId: string
    sshAttached: boolean
    sshReconnect: boolean
    sshCwd: string
    sendDelaySeconds: number
    sendDelayCustomized: boolean
    primaryTerminalRole: string
    createdAt: number
  } {
    const automation = this.runner.getAutomation()
    const terminal = this.runner.getTerminalState()
    const sshState = this.ssh.getState()
    const active = this.activeEmbed()
    const serializeWorkspace = (platformId: AccountPlatformId): string | undefined => {
      const locations = this.accountLocations(platformId)
      const scope = this.accountScope(platformId)
      return locations.size || scope
        ? JSON.stringify({ accountId: this.accountIdFor(platformId), locations: Object.fromEntries(locations) })
        : undefined
    }
    return {
      id: this.id,
      projectId: this.projectId,
      groupId: this._groupId,
      title: this.customTitle,
      /*
       * The persisted url/conversationId/platformId are the ACTIVE platform's. One session
       * stores one location, so restoring must reopen the view the user last had in front â€”
       * storing the starting platform instead would reopen ChatGPT every time even if the
       * user had switched to DeepSeek and left it there.
       */
      url: active.url,
      conversationId: active.restoringConversationId ?? active.conversationId ?? active.localOnlyConversationId ?? null,
      platformId: active.platform.id,
      claudeWorkspace: serializeWorkspace('claude'),
      geminiWorkspace: serializeWorkspace('gemini'),
      deepseekWorkspace: serializeWorkspace('deepseek'),
      chatgptWorkspace: serializeWorkspace('chatgpt'),
      aistudioWorkspace: serializeWorkspace('aistudio'),
      paused: automation.paused,
      promptInjectionEnabled: this.promptInjectionEnabled,
      localCwd: this.web2term ? '' : terminal.cwd,
      sshHostId: sshState.hostId,
      sshAttached: sshState.attached,
      sshReconnect: sshState.attached && sshState.status !== 'disconnected',
      sshCwd: this.sshCwd,
      sendDelaySeconds: this.preferredSendDelaySeconds,
      sendDelayCustomized: this.sendDelayCustomized,
      primaryTerminalRole: this.primaryTerminalRole,
      createdAt: this.createdAt
    }
  }
  /**
   * Which chat site this session is currently showing.
   *
   * The ACTIVE one, not the starting one: the session-import and auth-state paths use this to
   * decide which site's cookies and login page they are talking about, and after a switch the
   * answer must be the view in front.
   */
  get chatPlatform(): ChatPlatform {
    return this.activeEmbed().platform
  }

  summary(): ManagedSessionSummary {
    const entry = this.activeEmbed()
    const status = entry.embed?.getInterceptorStatus()
    const sshState = this.ssh.getState()
    const usingSsh = sshState.attached
    return {
      id: this.id,
      projectId: this.projectId,
      ...(this.options.portable && !this.web2term && !usingSsh && this.portableDirectoryNeedsLocation() ? { needsLocalDirectory: true } : {}),
      ...(this.options.portable && this.options.initialConversationId ? { portableHistory: true } : {}),
      title: this.customTitle || entry.title || (this.web2term ? '远程对话' : usingSsh ? 'SSH 对话' : '本地'),
      kind: this.web2term ? 'web2term' : usingSsh ? 'ssh' : 'local',
      target: this.web2term ? this.web2term.binding.deviceName || this.web2term.binding.agentId : usingSsh ? sshState.name || sshState.target || 'SSH' : '本机',
      conversationId: entry.conversationId ?? entry.localOnlyConversationId ?? null,
      platformId: entry.platform.id,
      // Keep the sidebar indicator aligned with the control panel and onInterceptor (not transient focusSending).
      taskRunning: !!status && status.taskStartedAt !== null && status.taskFinishedAt === null,
      activeBackgroundTaskCount: this.activeBackgroundTasks().length,
      hasLoadedChatPages: [...this.embeds.values()].some(page => !!page.embed?.contents()),
      humanVerification: Boolean(entry.embed?.getHumanVerification()),
      ...(entry.embed?.getHumanVerification()?.kind ? { humanVerificationKind: entry.embed.getHumanVerification()!.kind } : {}),
      usageLimit: Boolean(entry.embed?.getUsageLimit?.()),
      ...(entry.embed?.getUsageLimit?.()?.resetLabel ? { usageLimitResetLabel: entry.embed.getUsageLimit()!.resetLabel } : {}),
      compacting: [...this.compactions.values()].some(task => task.inProgress && !task.isExport && !task.isAccountHandoff),
      generatingHandoff: [...this.compactions.values()].some(task => task.inProgress && task.isExport && !task.isAccountHandoff),
      handingOffAccount: [...this.compactions.values()].some(task => task.inProgress && task.isAccountHandoff),
      ...(this.mountedTerminals.hasAny() ? { mountedTerminalCount: 1 + this.mountedTerminals.ids().length } : {}),
      createdAt: this.createdAt
    }
  }

  private canUnloadChatPages(): boolean {
    return !this.disposed && !this.active && !this.hasPendingWork()
  }

  async loadedPagesIdle(): Promise<boolean> {
    const pages = [...this.embeds.values()].flatMap(({ embed }) => embed?.contents() ? [embed.canUnloadPage()] : [])
    return (await Promise.all(pages)).every(Boolean)
  }

  activeBackgroundTasks(): BackgroundTask[] {
    return this.backgroundTasks.getState().tasks.filter(task => ['checking', 'running'].includes(task.status))
  }

  pendingWorkReasons(): string[] {
    const reasons: string[] = []
    if (this.switchingAccountPlatform) reasons.push('正在切换账号')
    if (this.pendingCompaction) reasons.push('正在承接压缩上下文')
    if (this.focusUploadAbort) reasons.push('正在上传消息附件')
    if (this.focusSending) reasons.push('正在发送消息或执行页面操作')
    if (this.stoppingTask) reasons.push('正在停止任务')
    if (this.focusRevision) reasons.push('正在编辑或重发消息')
    if (this.runner.hasInFlightWork()) reasons.push('有命令、文件读取或终端输出正在进行')
    if (this.backgroundTaskResults.isSending) reasons.push('正在回传后台任务结果')
    if (this.mailNotifications.busy) reasons.push('正在处理邮件通知')
    if (this.toolPromptReads.busy) reasons.push('正在读取工具说明')
    if (this.scheduledTaskTools.busy) reasons.push('正在处理定时任务工具请求')
    if (this.scheduledSendAbort) reasons.push('正在发送定时任务')
    if ([...this.pageQueues.values()].some(queue => queue.state().pending > 0)) reasons.push('有辅助页面消息等待发送')
    if (this.aiOutboundQueue.state().pending > 0) reasons.push('有消息等待发送')
    if ([...this.compactions.values()].some(task => task.busy || task.inProgress)) reasons.push('正在压缩会话或生成交接文档')
    const tasks = this.backgroundTasks.getState().tasks
    const activeTasks = tasks.filter(task => ['checking', 'running'].includes(task.status))
    if (activeTasks.length) {
      const now = Date.now()
      const listed = activeTasks.slice(0, 3).map(task => {
        const name = task.name || '未命名任务'
        const meta = [`PID ${task.pid}`, task.targetLabel || null, Number.isFinite(task.createdAt) ? `已运行 ${formatTaskDuration(now - task.createdAt)}` : null].filter(Boolean).join('，')
        return `后台任务「${name}」（${meta}）${task.status === 'checking' ? '检查中' : '运行中'}`
      })
      reasons.push(activeTasks.length > 3 ? `${listed.join('、')} 等 ${activeTasks.length} 个后台任务` : listed.join('、'))
    }
    if (tasks.some(task =>
      [task.deliveryStatus, task.creationDeliveryStatus, task.readinessDeliveryStatus, task.timeoutDeliveryStatus]
        .some(status => status === 'pending' || status === 'sending'))) reasons.push('有后台任务通知等待投递')
    for (const entry of this.embeds.values()) {
      const label = entry.platform.label || entry.platform.id
      const status = entry.embed?.getInterceptorStatus()
      if (status?.pendingQuestion) reasons.push(`${label} 有待回答的问题`)
      if (status && status.taskStartedAt !== null && status.taskFinishedAt === null) reasons.push(`${label} 有尚未结束的任务`)
      if (this.taskCoordinator.current(entry.platform.id)) reasons.push(`${label} 有正在执行的自主任务`)
    }
    return [...new Set(reasons)]
  }

  hasPendingWork(): boolean {
    return this.pendingWorkReasons().length > 0
  }

  async unloadChatPages(): Promise<void> {
    const window = this.window
    if (!window || window.isDestroyed() || this.disposed) throw new Error('对话已关闭，请重新选择。')
    if (this.active) throw new Error('请先切换到其他对话，再释放网页内存。')
    const pages = [...this.embeds.values()].flatMap(entry => {
      const embed = entry.embed, contents = embed?.contents()
      return embed && contents ? [{ entry, embed, contents, url: contents.getURL(), epoch: embed.getComputerUsePageEpoch() }] : []
    })
    if (!pages.length) return
    const busy = '网页尚未确认空闲。请等待回复和任务结束，并处理未发送的草稿、附件或待回答问题。'
    if (!this.canUnloadChatPages()) throw new Error(busy)
    const epoch = this.pageLifecycleEpoch
    const idle = await Promise.all(pages.map(({ embed }) => embed.canUnloadPage()))
    if (epoch !== this.pageLifecycleEpoch || this.window !== window || window.isDestroyed() || !this.canUnloadChatPages() ||
      idle.some(canUnload => !canUnload) || pages.some(page => this.embeds.get(page.entry.platform.id) !== page.entry ||
        page.embed.contents() !== page.contents || page.contents.isLoadingMainFrame() || page.contents.getURL() !== page.url ||
        page.embed.getComputerUsePageEpoch() !== page.epoch || page.embed.getHumanVerification())) throw new Error(busy)

    this.pageLifecycleEpoch++
    for (const { entry, embed } of pages) {
      // Replace the entry first so late callbacks from the closed page lose ownership.
      this.embeds.set(entry.platform.id, { ...entry, embed: null, lastLoginRequiredKey: '', terminalModeEnabled: embed.getInterceptorStatus().enabled })
      embed.destroy(window)
      this.options.onHumanVerificationChanged?.(this.id, entry.platform.id, false)
      this.options.onUsageLimitChanged?.(this.id, entry.platform.id, false)
    }
    this.activeHumanVerifications.clear()
    this.usageLimitNotifications.clear()
    this.refreshChatGptBackgroundRendering?.()
    this.options.onSummaryChanged()
    if (this._groupId) {
      this.options.onGroupUsageLimitChanged?.()
      this.options.onGroupHumanVerificationChanged?.()
      this.options.onGroupLoginRequiredChanged?.()
    }
  }

  setEmbedBounds(bounds: EmbedBounds): void {
    /*
     * Only the view in front is told the bounds. A hidden platform that was never switched to
     * has no view yet; and once created, `ensureEmbed` gives it the slot rectangle the first
     * time it is shown â€” so a stale rectangle cannot be applied to a view that is not there.
     */
    const activeEntry = this.activeEmbed()
    const rounded = roundBounds(bounds)
    const prevLastBounds = roundBounds(this.lastBounds)
    const isZero = !rounded || rounded.width < 1 || rounded.height < 1
    const changed = !sameBounds(prevLastBounds, rounded)
    if (!isZero) {
      this.hasRealSlotBounds = true
      this.lastBounds = bounds
    }
    // While waiting on captureSnapshot() to hide the page, do not call embed.setBounds():
    // embed.visible is still true for capturePage(), so applying bounds would flash it back on screen.
    if (!this.snapshotHideInFlight) {
      activeEntry.embed?.setBounds(bounds)
      if (!isZero && this.active && this.embedVisible) this.applyVisibility()
    }
    const sig = `${this.active}|${this.embedVisible}|${this.hasRealSlotBounds}|${this.snapshotHideInFlight}|${Boolean(activeEntry.embed)}|${rounded?.x},${rounded?.y},${rounded?.width},${rounded?.height}`
    if (isZero || changed || !this.active || !this.embedVisible || this.snapshotHideInFlight || sig !== this.lastBoundsDiagSig) {
      this.lastBoundsDiagSig = sig
      writeEmbedVisibilityDiagnostic('runtime-set-embed-bounds', {
        sessionId: this.id, groupId: this._groupId, platformId: activeEntry.platform.id,
        active: this.active, embedVisible: this.embedVisible, hasRealSlotBounds: this.hasRealSlotBounds,
        snapshotHideInFlight: this.snapshotHideInFlight,
        hasEmbed: Boolean(activeEntry.embed),
        isZero, bounds: rounded, prevLastBounds,
        embedState: activeEntry.embed?.getVisibilityDiagState() ?? null
      })
    }
  }

  setEmbedVisible(visible: boolean): void {
    /*
     * Remembered rather than applied directly, because "visible" now has two inputs (is this
     * session in front, and is this platform the shown one). Applying `visible` to the active
     * view alone would lose the request when it arrives while the session is in the manager.
     */
    const activeEntry = this.activeEmbed()
    // Several dialogs may each ask to hide; a repeat must not cancel the picture being taken.
    if (!visible && !this.embedVisible) {
      writeEmbedVisibilityDiagnostic('runtime-set-embed-visible', {
        sessionId: this.id, groupId: this._groupId, platformId: activeEntry.platform.id,
        requestedVisible: visible, active: this.active, embedVisibleBefore: this.embedVisible,
        ignoredAlreadyHidden: true, hasEmbed: Boolean(activeEntry.embed)
      })
      return
    }
    const serial = ++this.embedSnapshotSerial
    const shown = this.active && this.embedVisible && this.hasRealSlotBounds
    const prevEmbedVisible = this.embedVisible
    this.embedVisible = visible
    const embed = activeEntry.embed
    const willCapture = Boolean(!visible && shown && embed)
    if (visible) {
      const wasCapturing = this.snapshotHideInFlight
      this.snapshotHideInFlight = false
      if (wasCapturing && this.hasRealSlotBounds && this.lastBounds && embed) {
        embed.setBounds(this.lastBounds)
      }
    }
    writeEmbedVisibilityDiagnostic('runtime-set-embed-visible', {
      sessionId: this.id, groupId: this._groupId, platformId: activeEntry.platform.id,
      requestedVisible: visible, active: this.active, embedVisibleBefore: prevEmbedVisible,
      embedVisibleAfter: visible, hasRealSlotBounds: this.hasRealSlotBounds, shownBefore: shown, hasEmbed: Boolean(embed), serial,
      willCaptureSnapshot: willCapture
    })
    if (!willCapture) { this.applyVisibility(); return }
    this.snapshotHideInFlight = true
    // The page paints above the DOM, so a dialog hides it. Its slot shows a still picture of it
    // instead of the loading hint; hiding waits briefly for that picture.
    const startedAt = Date.now()
    let timedOut = false
    const timeout = new Promise<null>(resolve => setTimeout(() => { timedOut = true; resolve(null) }, 200))
    void Promise.race([embed!.captureSnapshot(), timeout]).catch(() => null).then(snapshot => {
      const stale = serial !== this.embedSnapshotSerial || this.disposed
      if (!stale) this.snapshotHideInFlight = false
      writeEmbedVisibilityDiagnostic('runtime-snapshot-done', {
        sessionId: this.id, groupId: this._groupId, platformId: activeEntry.platform.id,
        serial, currentSerial: this.embedSnapshotSerial, stale, disposed: this.disposed,
        captured: Boolean(snapshot), timedOut, elapsedMs: Date.now() - startedAt,
        active: this.active, embedVisible: this.embedVisible
      })
      if (stale) return
      if (snapshot) this.send(IpcChannels.embedSnapshot, snapshot)
      this.applyVisibility()
    })
  }

  setQuestionChatViewport(id: string, bounds: unknown, visible: boolean): void {
    this.embed.setQuestionChatViewport(id, bounds, visible && this.active)
  }

  private taskRunning(): boolean {
    if (this.focusSending) return true
    const status = this.activeEmbed().embed?.getInterceptorStatus()
    return !!status && status.taskStartedAt !== null && status.taskFinishedAt === null
  }

  hasModelPageWork(): boolean {
    return this.taskRunning() || Boolean(this.stoppingTask || this.focusRevision || this.scheduledSendAbort) ||
      this.backgroundTaskResults.isSending || [...this.embeds.values()].some(({ embed }) => {
        const status = embed?.getInterceptorStatus()
        return !!status && status.taskStartedAt !== null && status.taskFinishedAt === null
      })
  }

  sendEmbedCommand(command: EmbedCommand): EmbedActionResult {
    if (this.disposed) return 'unavailable'
    if (this.taskRunning() && command !== 'stop') return 'busy'
    if (command !== 'stop') this.pendingCompaction = null
    if (!this.embed.command(command)) return 'unavailable'
    if (this.options.portable && command === 'reload') {
      const entry = this.activeEmbed()
      if (entry.conversationId) entry.restoringConversationId = entry.conversationId
    }
    return 'ok'
  }

  private dotActiveConversationKey(baseId: string, accountScope = this.accountScope('chatgpt')): string {
    return 'dotActiveConversation:' + JSON.stringify([this.id, accountScope ?? '', baseId])
  }

  private resolveDotConversationId(baseId: string, accountScope = this.accountScope('chatgpt')): string {
    const saved = this.options.store.getSetting?.(this.dotActiveConversationKey(baseId, accountScope))
    return saved && isDotVirtualConversationIdFor(saved, baseId) ? saved : baseId
  }

  private dotConversationUrl(conversationId: string): string {
    const legacyBase = legacyDotVirtualBaseConversationId(conversationId)
    if (legacyBase) {
      const accountScope = this.accountScope('chatgpt')
      if (this.options.store.getSetting?.(this.dotActiveConversationKey(legacyBase, accountScope)) === conversationId) {
        const path = resolveDotConversationPath(conversationId, { baseId: legacyBase })
        if (path) return CHATGPT_ORIGIN + path
      }
      const savedUrl = this.options.store.list?.().find(item => item.id === conversationId)?.url
      if (savedUrl) {
        const path = resolveDotConversationPath(conversationId, { url: savedUrl })
        if (path) return CHATGPT_ORIGIN + path
      }
    }
    return this.activePlatform.conversationUrl(conversationId)
  }

  private async startDotSoftwareNewChat(entry: PlatformEmbed): Promise<EmbedActionResult> {
    const embed = entry.embed
    if (this.disposed || this.activeEmbed() !== entry || !embed?.isDotPage()) return 'unavailable'
    const baseIdOf = (): string | null => {
      try {
        const rawUrl = embed.getState().url
        return rawUrl ? chatgptDotConversationIdFromPath(new URL(rawUrl).pathname) : null
      } catch { return null }
    }
    const baseId = baseIdOf()
    if (!baseId) return 'unavailable'
    const accountScope = this.accountScope('chatgpt')
    const conversationId = entry.conversationId
    const owner = { sessionId: this.id, platformId: 'chatgpt', conversationId, accountId: accountScope }
    const busy = (): boolean => this.taskRunning() || Boolean(this.stoppingTask || this.focusRevision) ||
      this.focusSending || this.runner.hasInFlightWork() || Boolean(this.aiOutboundQueue.stateFor(owner).pending) ||
      Boolean(embed.getInterceptorStatus().pendingQuestion)
    if (busy()) return 'busy'
    let nextId = createDotVirtualConversationId(baseId, randomBytes(6).toString('hex'))
    if (!nextId) return 'unavailable'
    if (nextId === conversationId) {
      nextId = createDotVirtualConversationId(baseId, randomBytes(6).toString('hex'))
      if (!nextId || nextId === conversationId) return 'unavailable'
    }
    await embed.endTask()
    if (this.disposed || this.activeEmbed() !== entry || entry.embed !== embed || !embed.isDotPage()) return 'unavailable'
    if (baseIdOf() !== baseId || this.accountScope('chatgpt') !== accountScope || entry.conversationId !== conversationId) return 'unavailable'
    if (busy()) return 'busy'
    this.options.store.setSetting(this.dotActiveConversationKey(baseId, accountScope), nextId)
    this.pendingCompaction = null
    this.pendingConversationMessages.delete('chatgpt')
    this.pendingContextUsage.delete('chatgpt')
    this.lastSubmissions.delete('chatgpt')
    if (this.focusUiRecoveredTurn?.platformId === 'chatgpt') this.focusUiRecoveredTurn = null
    this.focusFileRequest = null
    this.focusFileCache = null
    this.pendingGoal = ''
    this.deferredCommands.clear()
    embed.publishDotConversationChange()
    this.taskEnded = false
    return 'ok'
  }

  async startFocusNewChat(): Promise<EmbedActionResult> {
    if (this.disposed) return 'unavailable'
    if (this.taskRunning()) return 'busy'
    const entry = this.activeEmbed()
    if (entry.pendingNewChatResetTimer) {
      clearTimeout(entry.pendingNewChatResetTimer)
      entry.pendingNewChatResetTimer = undefined
    }
    entry.recentNewChat = undefined
    if (entry.platform.id === 'chatgpt' && entry.embed?.isDotPage()) {
      return await this.startDotSoftwareNewChat(entry)
    }
    this.pendingCompaction = null
    return (await this.embed.startNewChat()) ? 'ok' : 'unavailable'
  }

  navigateEmbed(url: string): EmbedActionResult {
    if (this.disposed) return 'unavailable'
    if (this.taskRunning()) return 'busy'
    const entry = this.activeEmbed()
    if (entry.pendingNewChatResetTimer) {
      clearTimeout(entry.pendingNewChatResetTimer)
      entry.pendingNewChatResetTimer = undefined
    }
    entry.recentNewChat = undefined
    this.pendingCompaction = null
    return this.embed.navigate(url) ? 'ok' : 'unavailable'
  }

  private ownsFocus(owner: FocusOwner): boolean {
    return !this.disposed && owner.sessionId === this.id && supportsFocusView(owner.platformId) &&
      this.activePlatformId === owner.platformId &&
      focusOwnerAccountId(owner) === this.accountScope(owner.platformId) &&
      this.embed.getState().conversationId === owner.conversationId
  }

  private reviewOwner(platformId: string, conversationId: string | null): FocusOwner {
    return { sessionId: this.id, platformId, conversationId, accountId: this.accountScope(platformId) }
  }

  private projectRulesMigrationAccess(turn: ProjectRuleTurn, current: () => boolean): MigrationAccess {
    return {
      target: () => this.projectRuleTarget(),
      save: (nextText: string, expected: string) => this.applyTerminalNotes(nextText, { ...this.notesTarget(), projectId: turn.target.projectId }, expected),
      confirm: async (old: string, proposed: string, kind = 'conflict') => {
        if (!this.window || !current()) throw new Error('当前项目窗口已变化。')
        const lineCount = (value: string) => value ? value.split(/\r?\n/).length : 0
        const byteCount = (value: string) => Buffer.byteLength(value, 'utf8')
        const showBoth = old.length + proposed.length <= 16_000
        const dialog = kind === 'remove'
          ? {
              message: '确认移除这条项目约束',
              detail: `待移除条款\n${old}`,
              buttons: ['保留现有条款', '移除该条款'] as [string, string],
              tone: 'warning' as const
            }
          : kind === 'replace'
            ? proposed
              ? {
                  message: '确认更新项目补充说明',
                  detail: `整理后将整体替换当前项目补充说明（${lineCount(old)} 行 / ${byteCount(old)} 字节 → ${lineCount(proposed)} 行 / ${byteCount(proposed)} 字节）。` +
                    (showBoth ? `\n\n现有说明\n${old}` : '\n\n（现有说明较长，如需对照请在右侧补充说明面板查看。）') +
                    `\n\n整理后内容\n${proposed}`,
                  buttons: ['保留现有说明', '应用整理结果'] as [string, string],
                  tone: 'question' as const
                }
              : {
                  message: '确认清空项目补充说明',
                  detail: `将清空当前项目补充说明（${lineCount(old)} 行 / ${byteCount(old)} 字节）。` +
                    (old.length <= 16_000 ? `\n\n现有说明\n${old}` : '\n\n（现有说明较长，请在右侧补充说明面板确认后再操作。）'),
                  buttons: ['保留现有说明', '清空补充说明'] as [string, string],
                  tone: 'warning' as const
                }
            : {
                message: '两条项目约束发生冲突',
                detail: `现有条款\n${old}\n\n拟采用条款\n${proposed}`,
                buttons: ['保留现有条款', '采用新条款'] as [string, string]
              }
        const result = await this.options.appDialogs.show(this.window, dialog, turn.controller.signal)
        return current() && result === 1
      }
    }
  }

  private projectRuleSessionKey(owner: FocusOwner): string {
    return JSON.stringify([owner.platformId, this.accountScope(owner.platformId) ?? '', owner.conversationId ?? ''])
  }

  private async ensureProjectRuleSession(owner: FocusOwner, target: ProjectRuleTarget) {
    const key = this.projectRuleSessionKey(owner)
    const existing = this.projectRuleSessions.get(key)
    if (existing && !existing.controller.signal.aborted &&
        existing.target.projectId === target.projectId &&
        existing.target.directory === target.directory &&
        existing.target.accountLinkKey === target.accountLinkKey) {
      this.projectRuleSessions.delete(key)
      this.projectRuleSessions.set(key, existing)
      return existing
    }
    if (existing) existing.controller.abort()
    const created: ProjectRuleTurn & {
      handledMessages: Set<string>
      lastSubmissionId: string | null
      waitingRules?: { call: ToolPromptReadCall; embed: ChatGptEmbed; isActive: () => boolean }
    } = Object.assign(await createProjectRuleSession(owner, target), {
      handledMessages: new Set<string>(),
      lastSubmissionId: null
    })
    this.projectRuleSessions.set(key, created)
    while (this.projectRuleSessions.size > 24) {
      const oldest = this.projectRuleSessions.keys().next().value!
      this.projectRuleSessions.get(oldest)?.controller.abort()
      this.projectRuleSessions.delete(oldest)
    }
    return created
  }

  private async noteProjectRulesNotesRead(owner: FocusOwner, version: string): Promise<void> {
    if (!owner.conversationId) return
    try {
      const target = this.projectRuleTarget()
      if (!target.text || projectNotesVersion(target.projectId, target.text) !== version) return
      const session = await this.ensureProjectRuleSession(owner, target)
      if (session.target.projectId === target.projectId && session.target.directory === target.directory && session.target.accountLinkKey === target.accountLinkKey) {
        session.target.text = target.text
        session.readVersion = version
      }
    } catch { /* No project bound or local directory changed; rules_save will revalidate. */ }
  }

  private async handleProjectRulesRequest(platformId: string, embed: ChatGptEmbed, isActive: () => boolean, call: ToolPromptReadCall): Promise<void> {
    const owner = this.reviewOwner(platformId, call.conversationId)
    if (!owner.conversationId || this.conversationReview.protected(owner)) return
    const current = (): boolean => this.active && isActive() && this.promptInjectionEnabled &&
      this.embeds.get(platformId)?.embed === embed && this.toolPromptReadCurrent(call)
    if (!current()) return
    const observe = this.observeFocusTool('project_rules', call)
    const finish = (message: string, ok: boolean): void => {
      if (!current()) return
      observe?.({ status: ok ? 'done' : 'failed', result: message, delivery: ok ? 'sent' : 'failed' })
      this.captureConversationMessage(platformId, 'assistant', message, call.messageId)
      this.focusChat.settled(platformId, call.messageId, message)
      embed.completeTask(ok ? undefined : message)
    }
    let parsed: Record<string, unknown>
    try {
      const raw = JSON.parse(call.rawJson)
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.invalid === true) {
        throw new Error('整理项目约束的 JSON 格式有误，补充说明未写入。')
      }
      parsed = raw as Record<string, unknown>
    } catch {
      finish('整理项目约束的 JSON 格式有误，补充说明未写入。', false)
      return
    }
    let target: ProjectRuleTarget
    let session: Awaited<ReturnType<SessionRuntime['ensureProjectRuleSession']>>
    try {
      target = this.projectRuleTarget()
      session = await this.ensureProjectRuleSession(owner, target)
    } catch (error) {
      finish(error instanceof Error ? error.message : '无法开始整理项目约束。', false)
      return
    }
    if (!current()) return
    if (session.handledMessages.has(call.messageId)) return
    if (session.handling) {
      session.waitingRules = { call, embed, isActive }
      return
    }
    if (session.lastSubmissionId !== call.sourceSubmissionId) {
      session.seen.clear()
      session.lastSubmissionId = call.sourceSubmissionId
    }
    session.handledMessages.add(call.messageId)
    session.seen.add(call.messageId)
    session.handling = true
    const baseline = target.text
    try {
      const result = await projectRuleStep(session, parsed, this.projectRulesMigrationAccess(session, current), current)
      if (!current()) return
      if ('finish' in result) {
        const latest = this.currentNotes().text
        session.target.text = latest
        if (latest !== baseline) session.readVersion = undefined
        finish(result.finish, true)
      } else {
        const outcome = await this.enqueueTaskResult(result.send, owner, session.controller.signal, current,
          'rules:' + call.messageId, { dotToolMessageId: call.messageId })
        const delivery = outcome === 'ok' ? 'sent' : outcome === 'unknown' || outcome === 'stuck' ? 'unknown' : 'failed'
        observe?.({ status: outcome === 'ok' ? 'done' : 'failed', delivery })
        if (outcome !== 'ok') finish('整理资料回传未确认送达，请核对对话后重试。', false)
      }
    } catch (error) {
      finish(error instanceof Error ? error.message : '整理项目约束时发生错误。', false)
    } finally {
      session.handling = false
      const queued = session.waitingRules
      delete session.waitingRules
      if (queued && queued.isActive() && this.active) {
        void this.handleProjectRulesRequest(platformId, queued.embed, queued.isActive, queued.call)
      }
    }
  }

  private projectRuleTarget(): ProjectRuleTarget {
    const project = this.options.store.listWorkspaceProjects().find(item => item.id === this.projectId)
    if (!project) throw new Error('请先将当前工作区归入项目，再整理项目约束。')
    const local = !this.web2term && !this.remoteShell && !this.ssh.getState().attached && !this.portableLocalUnavailable() && !project.needsDirectory
    const notes = this.currentNotes()
    const account = this.options.terminalNoteAccount?.()
    return {
      projectId: project.id,
      directory: local && project.directory ? project.directory : null,
      text: notes.text,
      accountLinkKey: JSON.stringify([account?.backendUrl, account?.accountId, notes.accountNoteId])
    }
  }

  private reviewDirectory(): string {
    const unavailable = this.portableLocalUnavailable()
    if (unavailable) throw new Error(unavailable)
    if (this.web2term || this.remoteShell || this.ssh.getState().attached) throw new Error('Git 审查需要当前对话连接本机终端。')
    return this.runner.getLocalWorkingDirectory() || this.environment.workingDirectory || this.lastPersistedLocalCwd
  }

  async readFocusReviewSource(request: ReviewSourceRequest): Promise<ReviewSourceLine[] | null> {
    if (!this.active || !this.ownsFocus(request) || !request.conversationId ||
      typeof request.turnId !== 'string' || request.turnId.length > 512 ||
      !Number.isSafeInteger(request.cycle) || request.cycle < 0 ||
      typeof request.findingId !== 'string' || !/^F\d{2}$/.test(request.findingId)) return null
    const { conversationId, platformId, turnId, cycle, findingId } = request
    try {
      const turn = this.focusChat.turns(platformId, conversationId).find(item => item.id === turnId) ??
        this.continuity.history(platformId, conversationId).turns.find(item => item.id === turnId)
      const report = turn?.segments.find(segment => segment.cycle === cycle && segment.settled)?.reviewReport
      if (!report) return null
      const directory = this.reviewDirectory()
      const lines = await this.conversationReview.source(report, findingId, directory)
      return this.active && this.ownsFocus(request) && this.reviewDirectory() === directory ? lines : null
    } catch { return null }
  }

  private decorateEmbedState(state: EmbedState): EmbedState {
    const entry = this.activeEmbed()
    const offlineId = this.options.portable ? entry.localOnlyConversationId : undefined
    const draftConversationId = offlineId ? this.continuity.root(this.activePlatformId, offlineId) : null
    const offlineLocation = offlineId && supportsPlatformAccounts(entry.platform.id)
      ? platformConversationLocation(entry.platform.id, entry.url) : null
    const offlineUrl = offlineLocation && offlineLocation.conversationId === offlineId ? offlineLocation.url : undefined
    return {
      ...this.continuity.decorate(state, this.activePlatformId),
      localOnlyConversationId: entry.localOnlyConversationId,
      ...(draftConversationId ? { portableOfflineConversation: { draftConversationId, ...(offlineUrl ? { url: offlineUrl } : {}) } } : {}),
      claudeAccountId: this.accountIdFor('claude'),
      accountIds: {
        claude: this.accountIdFor('claude'),
        gemini: this.accountIdFor('gemini'),
        deepseek: this.accountIdFor('deepseek'),
        chatgpt: this.accountIdFor('chatgpt'),
        aistudio: this.accountIdFor('aistudio')
      }
    }
  }

  getEmbedState(): EmbedState {
    const entry = this.activeEmbed()
    const state = this.embed.getState()
    if (!state.url || state.url === 'about:blank') {
      state.url = entry.url || entry.platform.homeUrl
      state.title = entry.title
      state.conversationId = entry.conversationId
    }
    return this.decorateEmbedState(this.pendingCompaction ? { ...state, ...this.pendingCompaction, isLoading: true } : state)
  }
  visibleConversationMessages(conversationId: string): import('../shared/types').ConversationMessage[] {
    const entry = this.activeEmbed()
    return conversationId === entry.conversationId || (this.options.portable && conversationId === entry.localOnlyConversationId)
      ? this.continuity.displayMessages(this.activePlatformId, conversationId) : this.options.store.listConversationMessages(conversationId)
  }
  adoptCompaction(job: StoredCompaction, summary: string): string {
    const owner = job.state.owner, target = job.handoffUrl && selectionQuestionConversation(owner.platformId, job.handoffUrl)
    const targetAccountId = job.state.targetAccountId
    const rememberHandoffMode = (): void => {
      if (owner.platformId === 'gemini' && job.handoffComposerMode === 'task' && target) {
        this.options.store.setSetting(geminiComposerModeKey(targetAccountId ?? focusOwnerAccountId(owner), target.id), 'task')
      }
    }
    const entry = this.activeEmbed()
    if (this.disposed || owner.sessionId !== this.id || owner.platformId !== this.activePlatformId || !target) {
      throw new Error('来源会话已变化，暂未切换压缩上下文。')
    }
    if (targetAccountId) {
      if (!supportsPlatformAccounts(owner.platformId)) throw new Error('来源会话已变化，暂未切换压缩上下文。')
      if (this.accountIdFor(owner.platformId) === targetAccountId && entry.conversationId === target.id) return this.id
      if (focusOwnerAccountId(owner) !== this.accountScope(owner.platformId) || entry.conversationId !== owner.conversationId) {
        throw new Error('来源会话已变化，暂未切换压缩上下文。')
      }
    } else if (focusOwnerAccountId(owner) !== this.accountScope(owner.platformId) ||
        entry.conversationId !== owner.conversationId && entry.conversationId !== target.id) {
      throw new Error('来源会话已变化，暂未切换压缩上下文。')
    }
    if (this.focusSending || this.focusRevision || this.runner.hasInFlightWork()) throw new Error('请等待当前操作结束后继续承接压缩上下文。')
    if (targetAccountId) {
      const platformId = owner.platformId as AccountPlatformId
      const targetAccount = listPlatformAccounts(this.options.store, platformId).find(item => item.id === targetAccountId)
      if (!targetAccount || targetAccount.cleanupPending) throw new Error('目标账号不可用，请取消后重新交接。')
      this.options.store.upsert({ id: target.id, url: job.handoffUrl!, title: this.customTitle || job.seed.session.title })
      rememberHandoffMode()
      this.continuity.install(job, summary, { targetAccountLabel: targetAccount.label })
      this.conversationTools.update(owner.platformId, target.id, job.seed.preferences)
      const sourceAccountId = focusOwnerAccountId(owner) ?? DEFAULT_PLATFORM_ACCOUNT_ID
      try {
        setPlatformAccountQuota(this.options.store, platformId, sourceAccountId, false)
        this.options.onPlatformAccountsChanged?.(platformId)
      } catch { /* Source account may have been removed concurrently. */ }
      this.interruptTaskControl(owner.platformId)
      this.focusChat.flush(owner.platformId)
      this.customTitle = this.customTitle || job.seed.session.title
      this.accountLocations(platformId).set(targetAccountId, job.handoffUrl!)
      this.activateAccount(platformId, targetAccountId, true, entry.embed, { conversationId: target.id, url: job.handoffUrl! })
      return this.id
    }
    this.options.store.upsert({ id: target.id, url: job.handoffUrl!, title: this.customTitle || job.seed.session.title })
    rememberHandoffMode()
    this.continuity.install(job, summary)
    this.conversationTools.update(owner.platformId, target.id, job.seed.preferences)
    if (entry.conversationId === target.id) return this.id
    this.interruptTaskControl(owner.platformId)
    const hadTaskError = Boolean(this.embed.getInterceptorStatus().taskError)
    this.embed.resetTaskPrompt()
    if (hadTaskError) this.send(IpcChannels.interceptorEvent, this.embed.getInterceptorStatus())
    this.focusChat.flush(owner.platformId)
    this.customTitle = this.customTitle || job.seed.session.title
    entry.conversationId = target.id
    entry.url = job.handoffUrl!
    if (supportsPlatformAccounts(owner.platformId)) this.accountLocations(owner.platformId).set(this.accountIdFor(owner.platformId), entry.url)
    this.focusChat.context(owner.platformId, target.id)
    this.pendingCompaction = { conversationId: target.id, url: job.handoffUrl! }
    // Persist C before navigation so a restart cannot reopen A after adoption.
    this.options.onSummaryChanged()
    this.send(IpcChannels.embedState, this.getEmbedState())
    this.embed.navigate(job.handoffUrl!)
    return this.id
  }

  private compactionService(): ConversationCompaction {
    if (this.compaction) return this.compaction
    const scope = this.compactionScope
    const scopeAccountId = scope === DEFAULT_PLATFORM_ACCOUNT_ID ? undefined : scope
    const service = new ConversationCompaction({
      sessionId: this.id, accountId: scopeAccountId, claudeAccountId: scopeAccountId,
      directory: join(this.options.portable?.workspaceDirectory ?? app.getPath('userData'), 'exports', 'compactions'), store: this.options.store,
      // A compaction owns isolated pages, so selecting another workspace or
      // platform only hides its optional UI; it does not revoke the upload.
      canWork: owner => !this.disposed && owner.sessionId === this.id && !!owner.conversationId &&
        (!supportsPlatformAccounts(owner.platformId) || focusOwnerAccountId(owner) === this.accountScope(owner.platformId)) &&
        this.embeds.get(owner.platformId)?.embed?.getState().conversationId === owner.conversationId,
      canAdopt: owner => this.ownsFocus(owner) && !this.focusSending && !this.focusRevision && !this.runner.hasInFlightWork(),
      makePage: (platformId, url, onUrl, accountId) => {
        if (!this.window || this.window.isDestroyed()) throw new Error('应用窗口不可用。')
        const id = accountId ?? DEFAULT_PLATFORM_ACCOUNT_ID
        const platform = supportsPlatformAccounts(platformId)
          ? listPlatformAccounts(this.options.store, platformId).some(account => account.id === id && !account.cleanupPending) && platformForAccount(platformId, id)
          : this.embeds.get(platformId)?.platform
        if (!platform) throw new Error('生成平台不可用。')
        blockPlatformWebNotifications(platform)
        return new CompactionPage(this.window, platform, this.options.settings().theme, url, onUrl,
          prepareChatBrowserIdentity(platform.partition), this.lastBounds ?? undefined)
      },
      sendPageMessage: (owner, contents, platform, path, prompt, signal, current, beforeSubmit) =>
        this.enqueuePageFileMessage(owner, contents, platform, path, prompt, signal, current, beforeSubmit, true),
      createTarget: (job, summary) => {
        if (!this.options.onCompactionTarget) throw new Error('无法创建承接会话。')
        return this.options.onCompactionTarget(job, summary)
      },
      onStateChanged: () => this.options.onSummaryChanged(),
      isAdopted: job => job.state.targetAccountId
        ? this.continuity.ownsHandoff(job.state.owner.platformId, job.handoffUrl, job.state.id)
        : this.continuity.owns(job.state.owner.platformId, this.activeEmbed().conversationId, job.state.id)
    })
    this.compactions.set(scope, service)
    return service
  }
  getCompaction(owner: FocusOwner): CompactionState | null {
    return this.ownsFocus(owner) ? this.compactionService().state(owner) : null
  }
  async startCompaction(owner: FocusOwner, generationPlatformId?: unknown, generationAccountId?: unknown, accountHandoff?: unknown): Promise<CompactionState> {
    if (accountHandoff !== undefined && typeof accountHandoff !== 'boolean') throw new Error('会话任务参数无效。')
    const handoff = accountHandoff === true
    if (handoff && (generationPlatformId !== undefined || generationAccountId !== undefined)) {
      throw new Error('跨账号交接不支持另选生成平台。')
    }
    if (generationPlatformId !== undefined &&
        (typeof generationPlatformId !== 'string' || !supportsCompaction(generationPlatformId))) throw new Error('请选择有效的生成平台。')
    if (!this.active || !this.ownsFocus(owner) || !owner.conversationId) throw new Error('请先打开已有会话。')
    let targetAccountId: string | undefined
    if (handoff) {
      if (!supportsPlatformAccounts(owner.platformId)) throw new Error('当前平台不支持多账号交接。')
      const platformId = owner.platformId
      const accounts = listPlatformAccounts(this.options.store, platformId)
      const excluded = this.options.excludedGroupAccountIds?.(platformId) ?? new Set<string>()
      const preferred = accounts.filter(account => account.id === this.accountIdFor(platformId) || !excluded.has(account.id))
      const nextAccount = nextAvailablePlatformAccount(preferred, this.accountIdFor(platformId))
        ?? nextAvailablePlatformAccount(accounts, this.accountIdFor(platformId))
      if (!nextAccount) {
        throw new Error(`当前 ${ACCOUNT_PLATFORMS[platformId].label} 没有其他有额度的账号，请先在账号管理中添加账号或标记可用额度。`)
      }
      targetAccountId = nextAccount.id
    }
    if (generationAccountId !== undefined && (!generationPlatformId || !supportsPlatformAccounts(generationPlatformId) ||
        !isPlatformAccountId(generationAccountId) ||
        !listPlatformAccounts(this.options.store, generationPlatformId).some(account => account.id === generationAccountId && !account.cleanupPending))) {
      const label = generationPlatformId && supportsPlatformAccounts(generationPlatformId)
        ? ACCOUNT_PLATFORMS[generationPlatformId].label : '目标'
      throw new Error(`请选择有效的 ${label} 账号。`)
    }
    const accountId = generationPlatformId && supportsPlatformAccounts(generationPlatformId)
      ? typeof generationAccountId === 'string' ? generationAccountId : this.accountIdFor(generationPlatformId)
      : undefined
    const exporting = generationPlatformId !== undefined
    return this.compactionService().start(owner, async () => {
      if (this.focusSending || this.focusRevision || this.runner.hasInFlightWork() || this.backgroundTaskResults.isSending ||
          this.mailNotifications?.busy || this.toolPromptReads?.busy || this.scheduledTaskTools?.busy || this.embed.getInterceptorStatus().pendingQuestion) {
        throw new Error('当前正在发送、执行工具或等待回答，请处理完成后再试。')
      }
      const page = await this.embed.readFocusSnapshot()
      if (!this.ownsFocus(owner)) throw new Error('当前会话已切换。')
      const lastTurnWorking = this.focusChat.turns(owner.platformId, owner.conversationId!).at(-1)?.status === 'working'
      if (exporting || handoff) {
        // A quota error can replace the source composer. The export reads the
        // saved transcript and uses the selected platform's independent page.
        if (page?.generating === 'active' || (!page?.sendFailure && (page?.waiting || lastTurnWorking))) {
          throw new Error(handoff ? '请等待当前回答结束后再交给下一个号工作。' : '请等待当前回答结束后再生成交接文档。')
        }
      } else if (!page?.ready || page.generating !== 'idle' || page.waiting || page.sendFailure || page.nativeDraft || lastTurnWorking) {
        throw new Error('请等待当前回答结束，并处理原网页草稿或发送失败后再压缩。')
      }
      this.focusChat.flush(owner.platformId)
      const conversationId = owner.conversationId!
      const hidden = this.focusChat.hiddenMessageIds(owner.platformId, conversationId)
      const superseded = this.focusChat.supersededExecutionIds(owner.platformId, conversationId)
      const source = { owner: { ...owner }, title: this.embed.getState().title, capturedAt: Date.now(),
        environment: JSON.stringify({ projectId: this.projectId, project: this.currentConversationProject(),
          localCwd: this.runner.getTerminalState().cwd, sshCwd: this.sshCwd, sshHostId: this.ssh.getState().hostId,
          connection: this.web2term ? 'web2term' : this.ssh.getState().attached ? 'ssh' : 'local',
          ...(projectAttachmentEnabled(this.projectId)
            ? { projectNotesVersion: this.environment.projectNotesVersion }
            : { directoryNotes: this.currentNotes().text }) }),
        messages: this.options.store.listConversationMessages(conversationId),
        turns: this.focusChat.turns(owner.platformId, conversationId), hiddenMessageIds: hidden,
        executions: this.options.store.listExecutions(conversationId).filter(record => !superseded.has(record.messageId)) }
      const contextTokens = exporting ? undefined : estimateFocusConversation({ messages: this.continuity.visibleCurrent(owner.platformId, conversationId),
        turns: this.continuity.visibleTurns(owner.platformId, conversationId, source.turns), executions: source.executions,
        hiddenMessageIds: hidden, smartReplies: page?.smartReplies,
        contextUsage: this.options.store.contextUsage.summary(owner.platformId, conversationId) }).estimatedTokens
      return { source, contextTokens,
        view: exporting ? undefined : this.continuity.capture(owner, source.messages, source.turns, source.executions, hidden),
        seed: { session: { ...this.persistentState(), title: this.summary().title }, preferences: this.conversationTools.read(owner.platformId, conversationId),
          ...(this.web2term ? { binding: this.web2term.persistentBinding() } : {}) } }
    }, generationPlatformId, accountId, targetAccountId)
  }
  async compactionAction(request: CompactionRequest, action: CompactionAction): Promise<void> {
    const service = this.compactionService(), state = service.state(request)
    if (!this.ownsFocus(request) || !state || state.id !== request.jobId) throw new Error('会话任务已切换。')
    if (action === 'export') {
      await service.exportSummary(request, async fileName => {
        const window = this.window
        if (!this.active || !this.ownsFocus(request) || !window || window.isDestroyed()) return
        const result = await dialog.showSaveDialog(window, { title: '导出任务交接文档', defaultPath: fileName,
          filters: [{ name: 'Markdown', extensions: ['md'] }] })
        return result.canceled ? undefined : result.filePath
      })
      return
    }
    if (action === 'cancel') service.cancel()
    if (action === 'copy-recovery') clipboard.writeText(service.recoveryPrompt())
    if (action === 'show-page') service.showPage()
    if (action === 'hide-page') service.hide()
    if (action === 'resume') {
      service.hide()
      void service.resume(request); return
    }
    if (action === 'target' && state.targetSessionId) this.options.onCompactionTargetOpen?.(state.targetSessionId)
    if (action === 'source' || action === 'summary') {
      const path = service.file(action === 'source' ? 'source.md' : 'summary.md')
      if (path) shell.showItemInFolder(path)
    }
    if (action === 'compression') {
      const url = service.compressionUrl()
      if (url) await shell.openExternal(url)
    }
  }
  setCompactionViewport(request: CompactionRequest, bounds: unknown, visible: boolean): void {
    if (this.ownsFocus(request)) this.compaction?.setViewport(request, request.jobId, bounds, visible && this.active)
  }

  /** Reconcile one missed native card send from rendered history; never replay its action. */
  private async recoverFocusUi(owner: FocusOwner): Promise<void> {
    if (owner.platformId !== 'chatgpt' || !owner.conversationId || this.focusUiRecovering || this.focusSending || this.focusRevision ||
      this.focusChat.currentTurnId(owner.platformId) || this.runner.hasInFlightWork()) return
    this.focusUiRecovering = true
    let locked = false
    try {
      const messages = this.options.store.listConversationMessages(owner.conversationId)
      const sourceIds = messages.filter(message => message.role === 'assistant' && message.sourceMessageId).map(message => message.sourceMessageId!)
      const recovery = await this.embed.readFocusUiRecovery(sourceIds)
      if (!recovery || !this.ownsFocus(owner) || this.focusSending || this.focusRevision || this.focusChat.currentTurnId(owner.platformId)) return
      const current = this.options.store.listConversationMessages(owner.conversationId)
      const normalized = (text: string): string => cleanFocusUserText(text).replace(/\s+/g, ' ').trim()
      if (current.some(message => message.role === 'user' && (message.sourceMessageId === recovery.userMessageId ||
        normalized(message.content) === normalized(recovery.userText)))) return
      const index = current.findIndex(message => message.role === 'assistant' && message.sourceMessageId === recovery.sourceMessageId)
      if (index < 0) return
      this.focusSending = true; locked = true
      if (!await this.embed.adoptFocusUiRecovery(recovery) || !this.ownsFocus(owner)) return
      const turns = this.focusChat.turns(owner.platformId, owner.conversationId)
      const parent = turns.findIndex(turn => turn.segments.some(segment => segment.sourceMessageId === recovery.sourceMessageId))
      const replaced = parent >= 0 ? turns.slice(parent + 1) : turns.filter(turn => turn.createdAt > current[index].createdAt)
      const turnId = this.focusChat.revise(owner.platformId, owner.conversationId, recovery.userText,
        replaced.map(turn => turn.id), current.slice(index + 1).map(message => message.id))
      if (!turnId) return
      this.captureConversationMessage(owner.platformId, 'user', recovery.userText, recovery.userMessageId, [], turnId)
      this.focusUiRecoveredTurn = { platformId: owner.platformId, conversationId: owner.conversationId, turnId }
      writeFocusDiagnostic(owner, { event: 'smart-ui-recovered', turnId, messageId: recovery.userMessageId, inputLength: recovery.userText.length })
    } catch { /* Recovery is optional; a failed read must not break the focus transcript. */ }
    finally { if (locked) this.focusSending = false; this.focusUiRecovering = false }
  }

  private recordRecentToolInstruction(tool: FocusToolKind, conversationId: string, messageId: string, rawJson: string): void {
    try {
      if (recentToolKind(JSON.parse(rawJson)) === tool) this.options.store.saveRecentCommandJson(conversationId, messageId, rawJson)
    } catch { /* A history write must not affect ownership, execution or delivery of the tool. */ }
  }

  /** Observation callbacks retain the accepted call's owner and never participate in tool admission. */
  private observeFocusTool(tool: FocusToolKind, call: { messageId: string; rawJson: string; conversationId: string; sourceSubmissionId?: string }): FocusToolObserver | undefined {
    try {
      const platformId = this.activePlatformId
      if (!supportsFocusView(platformId) || !call.sourceSubmissionId || this.lastSubmissions.get(platformId) !== call.sourceSubmissionId) return undefined
      const observer = this.focusChat.observeTool(platformId, call.conversationId, call.messageId, tool, focusToolInfo(tool, call.rawJson))
      return observer ? update => {
        try { observer(update) } catch { /* Transcript failures must not change execution or trigger retries. */ }
      } : undefined
    } catch { return undefined }
  }

  private recordFocusComputer(state: AutonomousTaskState): void {
    try {
      const task = state.task, step = task?.progress?.currentStep
      if (!task?.conversationId || !step || (step.tool ?? 'computer') !== 'computer') return
      const turnId = (task.status === 'recorded' ? this.focusChat.contextUsageTurnId(state.platformId, task.conversationId) : undefined)
        ?? task.sourceTurnId ?? undefined
      this.focusChat.observeTool(state.platformId, task.conversationId, step.sourceMessageId, 'computer',
        { title: '电脑操作', request: step.action, status: 'unknown', working: task.status === 'recorded' }, turnId)
        ?.(focusComputerToolUpdate(step))
    } catch { /* Display metadata must never block desktop action progression. */ }
  }

  private recordFocusComputerReceipt(request: ComputerUseStepRequest, event: ComputerActionEvent): void {
    try {
      if (event.event === 'result') this.focusChat.updateTool(request.platformId, request.conversationId, request.sourceMessageId,
        focusComputerResultUpdate(event.result))
      else if (event.event === 'delivery-outcome') this.focusChat.updateTool(request.platformId, request.conversationId, request.sourceMessageId,
        { delivery: event.outcome === 'busy' || event.outcome === 'no-composer' ? 'blocked' : focusToolDelivery(event.outcome) })
    } catch { /* Late receipts update display history only, never the current task. */ }
  }

  private scheduledReceiptMessageId(task: ScheduledTask): string | undefined {
    try {
      const source = JSON.parse(task.sourceKey)
      if (Array.isArray(source) && source[0] === 'model' && source[1] === this.id && source[2] === task.owner.platformId &&
        source[3] === task.owner.conversationId && source[4] === task.receiptSubmissionId &&
        typeof source[5] === 'string' && source[5].length > 0 && source[5].length <= 512) return source[5]
    } catch { /* Legacy/UI-created plans do not carry a model tool-call association. */ }
  }

  private recordFocusScheduledReceipt(task: ScheduledTask, outcome: string): void {
    const messageId = this.scheduledReceiptMessageId(task)
    if (messageId) this.focusChat.updateTool(task.owner.platformId, task.owner.conversationId, messageId, { delivery: focusToolDelivery(outcome) })
  }

  async getFocusGeminiUsage(owner: FocusOwner, force: boolean): Promise<GeminiUsageResult | null> {
    if (!this.active || owner.platformId !== 'gemini' || !this.ownsFocus(owner)) return null
    const embed = this.embed
    const result = await embed.readFocusGeminiUsage(force)
    if (!result || !this.active || !this.ownsFocus(owner) || this.embed !== embed) return null
    writeFocusDiagnostic(owner, { event: 'gemini-usage-outcome', outcome: result.outcome === 'ok' ? 'ok' : 'unavailable',
      reason: result.outcome === 'ok' ? undefined : `usage-${result.outcome}` })
    return result
  }

  async getFocusChat(owner: FocusOwner): Promise<FocusChatState | null>
  async getFocusChat(owner: FocusOwner, cursor: FocusHistoryCursor): Promise<FocusChatUpdate | null>
  async getFocusChat(owner: FocusOwner, cursor?: FocusHistoryCursor): Promise<FocusChatUpdate | null> {
    if (!this.ownsFocus(owner)) return null
    this.focusChat.context(owner.platformId, owner.conversationId)
    await this.recoverFocusUi(owner)
    if (!this.ownsFocus(owner)) return null
    const token = this.focusChat.token(owner.platformId)
    const geminiModeKey = owner.platformId === 'gemini' && owner.conversationId
      ? geminiComposerModeKey(focusOwnerAccountId(owner), owner.conversationId) : null
    const savedMode = geminiModeKey ? this.options.store.getSetting(geminiModeKey) : null
    const knownMode = geminiModeKey && validGeminiComposerMode(savedMode) ? savedMode : undefined
    const embed = this.embed
    const dotOwner = owner.platformId === 'chatgpt' && owner.conversationId?.startsWith('dot:')
    const dotReplyAnchor = dotOwner && owner.conversationId
      ? this.focusChat.dotReplyAnchor(owner.conversationId, messageId => this.options.store.getExecution(messageId)) : undefined
    let page = await embed.readFocusSnapshot(knownMode && owner.conversationId
      ? { conversationId: owner.conversationId, mode: knownMode } : undefined, owner.platformId === 'aistudio' && this.active, dotReplyAnchor)
    if (!this.ownsFocus(owner)) return null
    if (this.active && owner.platformId === 'gemini' && owner.conversationId === null && page && embed.needsDefaultGeminiFocusMode(page)) {
      const outcome = await this.setFocusComposerMode({ ...owner, id: 'task', active: true }, true)
      if (!this.ownsFocus(owner)) return null
      if (outcome === 'ok' || outcome === 'unknown') {
        page = await embed.readFocusSnapshot() ?? page
        if (!this.ownsFocus(owner)) return null
      }
    }
    const composerMode = page?.composerMode ?? knownMode
    const upgradedMessageId = page ? this.focusChat.snapshot(owner.platformId, token, page) : undefined
    if (owner.platformId === 'gemini' && owner.conversationId && page?.geminiProgress?.length) {
      this.focusChat.refreshGeminiProgress(owner.conversationId, page.geminiProgress)
    }
    if (owner.platformId === 'aistudio' && page?.aiStudioReasoning?.length) {
      for (const { sourceMessageId, text } of page.aiStudioReasoning) {
        this.focusChat.refreshReasoning(owner.platformId, owner.conversationId, sourceMessageId, [{ kind: 'reasoning', text }])
      }
    }
    if (upgradedMessageId && owner.conversationId && page?.reply?.answer) {
      this.options.store.refreshAssistantMessageMarkdown(owner.conversationId, upgradedMessageId, page.reply.answer)
    }
    const recovered = this.focusUiRecoveredTurn
    if (recovered && recovered.platformId === owner.platformId && recovered.conversationId === owner.conversationId &&
      recovered.turnId === this.focusChat.currentTurnId(owner.platformId) && page?.ready && page.generating === 'idle' && page.reply?.sourceMessageId) {
      const turn = this.focusChat.turns(owner.platformId, owner.conversationId).find(item => item.id === recovered.turnId)
      if (turn?.status === 'working') {
        this.focusChat.settled(owner.platformId, page.reply.sourceMessageId, page.reply.answer)
        this.captureConversationMessage(owner.platformId, 'assistant', page.reply.answer, page.reply.sourceMessageId)
      }
      this.focusUiRecoveredTurn = null
    }
    // Automatic model reads need native input. A ready DOM in a background window
    // must not consume the focus view's initialization attempts after compaction.
    const pageModelSettingsReady = page?.modelSettingsReady
    const sessionActive = pageModelSettingsReady === undefined ? undefined : this.active
    const windowFocused = pageModelSettingsReady === undefined ? undefined :
      !!this.window && !this.window.isDestroyed() && this.window.isFocused()
    const modelSettingsReady = pageModelSettingsReady === undefined ? undefined :
      pageModelSettingsReady && sessionActive === true && windowFocused === true
    const modelSettingsWaitReason = pageModelSettingsReady === undefined || modelSettingsReady ? undefined :
      !pageModelSettingsReady ? 'control' as const : 'unfocused' as const
    const focusTurns = this.focusChat.turns(owner.platformId, owner.conversationId)
    if (owner.platformId === 'gemini' && page?.modelSettings) {
      if (owner.conversationId && (page.waiting || page.generating === 'active')) {
        this.bindPendingGeminiHomeBaseline(owner.conversationId)
      }
      const geminiModel = page.modelSettings.model
      this.recordObservedGeminiModel(owner, geminiModel, composerMode, true)
      if (geminiModel && composerMode) {
        const label = page.modelSettings.models.find(item => item.value === geminiModel)?.label
        this.recordGeminiBaseline(composerMode, owner.conversationId, geminiModel, label)
      }
      if (page.modelSettings.model !== null && page.ready && !page.waiting && page.generating === 'idle' &&
        page.modelSettingsReady === true && !page.cancelDialog && composerMode) {
        const restored = await this.tryRestoreGeminiPreferredModel(embed, owner, undefined, () => this.ownsFocus(owner), {
          trigger: 'passive', snapshot: page, composerMode
        })
        if (restored) page = { ...page, modelSettings: restored }
      }
    }
    if (owner.platformId === 'aistudio') embed.recordAiStudioThinkingSnapshot(page, focusTurns)
    writeFocusDiagnostic(owner, { event: 'view-state', ready: page?.ready === true,
      modelSettingsReady,
      pageModelSettingsReady,
      sessionActive,
      windowFocused,
      ...(page?.modelSettings ? {
        model: page.modelSettings.model,
        modelLabel: page.modelSettings.model ? page.modelSettings.models.find(item => item.value === page.modelSettings!.model)?.label ?? null : null,
        effort: page.modelSettings.effort,
        modelCount: page.modelSettings.models.length
      } : {}),
      dotAvatarStatus: page?.dotAvatarStatus,
      dotChoiceReady: dotOwner ? !!page?.dotChoice : undefined,
      composerModesAvailable: owner.platformId === 'gemini' && page ? !!page.composerModes?.length : undefined,
      composerMode,
      sendFailed: !!page?.sendFailure, retryable: page?.sendFailure?.retryable === true,
      nativeDraft: page?.nativeDraft === true, waiting: page?.waiting === true, generating: page?.generating ?? 'unknown',
      turnCount: focusTurns.length,
      answerLength: page?.reply?.answer.length ?? 0,
      reasoningCount: page?.reply?.parts.filter(part => part.kind === 'reasoning').length ?? 0,
      geminiProgressSteps: page?.reply?.parts.find(part => part.progress)?.progress?.steps.length,
      searchCount: page?.reply?.parts.filter(part => part.kind === 'search').length ?? 0 })
    const archivedExecutions = this.focusChat.supersededExecutionIds(owner.platformId, owner.conversationId)
    const inherited = owner.conversationId ? this.continuity.history(owner.platformId, owner.conversationId) : null
    const historyCursor: FocusHistoryCursor = { ownerKey: focusOwnerKey(owner),
      presentation: inherited?.revision ?? '',
      turns: this.focusChat.version(owner.platformId, owner.conversationId),
      executions: JSON.stringify([this.options.store.getExecutionRevision(owner.conversationId ?? ''), ...archivedExecutions]) }
    const sameOwner = cursor?.ownerKey === historyCursor.ownerKey
    const sameHistory = cursor?.presentation === historyCursor.presentation
    const sameTurns = sameOwner && sameHistory && cursor?.turns === historyCursor.turns
    const sameExecutions = sameOwner && sameHistory && cursor?.executions === historyCursor.executions
    let contextUsage: import('../shared/context-usage').ContextUsageSummary | undefined
    try { contextUsage = owner.conversationId ? this.options.store.contextUsage?.summary(owner.platformId, owner.conversationId) : undefined }
    catch { /* Optional statistics must not prevent the conversation from opening. */ }
    return { ...owner, ready: page?.ready === true, nativeDraft: page?.nativeDraft === true,
      compactions: inherited?.compactions ?? [],
      historyCursor,
      sendFailure: page?.sendFailure ?? null,
      replyError: page?.replyError ?? null,
      usageLimit: page?.usageLimit ?? this.embed.getUsageLimit(),
      humanVerification: page?.humanVerification ?? this.embed.getHumanVerification(),
      loginRequired: this.embed.getLoginRequired(),
      replyRetry: page?.replyRetry ?? null,
      cancelDialog: page?.cancelDialog ?? null,
      generating: page?.generating ?? 'unknown', waiting: page?.waiting === true,
      turns: sameTurns ? undefined : [...(inherited?.turns ?? []), ...this.continuity.visibleTurns(owner.platformId, owner.conversationId, focusTurns)],
      hiddenMessageIds: sameTurns ? undefined : this.focusChat.hiddenMessageIds(owner.platformId, owner.conversationId),
      smartReplies: page?.smartReplies ?? [],
      dotChoice: page?.dotChoice,
      dotAvatar: dotOwner ? page?.dotAvatar : page?.dotAvatar ?? null,
      geminiProgress: page?.geminiProgress,
      composerModes: page?.composerModes ?? [],
      composerMode,
      modelSettings: page?.modelSettings,
      modelSettingsReady,
      modelSettingsWaitReason,
      promptInjection: focusPromptInjectionState(owner.platformId,
        this.conversationTools.injectionLedger(owner.platformId, owner.conversationId), this.embed.getInterceptorStatus()),
      contextUsage,
      projectRulesSupported: true,
      reviewWorking: this.conversationReview.working(owner),
      ...(this.reviewError?.ownerKey === focusOwnerKey(owner) ? { reviewError: this.reviewError.message } : {}),
      sendBlock: this.options.computerUseBlocked?.() ? '' : computerUseSendBlock(this.getComputerUseCapability(owner.platformId)),
      outboundQueue: this.focusOutboundQueueState(owner),
      executions: sameExecutions ? undefined : [...(inherited?.executions ?? []), ...(owner.conversationId ? this.options.store.listExecutions(owner.conversationId, false).filter(record => !archivedExecutions.has(record.messageId)) : [])] }
  }

  private focusOutboundQueueState(owner: FocusOwner): FocusChatState['outboundQueue'] {
    const failures = this.focusQueueFailures.filter(failure => failure.owner.sessionId === this.id && failure.owner.platformId === owner.platformId &&
      focusOwnerAccountId(failure.owner) === focusOwnerAccountId(owner) &&
      (failure.owner.conversationId === null || owner.conversationId === null || failure.owner.conversationId === owner.conversationId))
      .map(({ owner: _owner, ...failure }) => ({ ...failure, ...(failure.attachments ? { attachments: failure.attachments.map(file => ({ ...file })) } : {}) }))
    const state = this.aiOutboundQueue.stateFor(owner)
    const activeBlockedId = this.aiOutboundQueue.state().blocked?.id ?? null
    for (const id of [...this.blockedDotDeliveries.keys()]) if (id !== activeBlockedId) this.blockedDotDeliveries.delete(id)
    if (this.blockedConfirmError && this.blockedConfirmError.itemId !== activeBlockedId) this.blockedConfirmError = null
    // A composer message is summarized by what the user typed, not by the skill-prefixed text sent to the page.
    const summarize = <T extends FocusOutboundQueueItem | null>(item: T): T => {
      if (!item) return item
      const pending = this.pendingFocusSends.get(item.id)
      const confirmable = this.blockedDotDeliveries.has(item.id)
      if (pending) return { ...item, text: queuePreview(pending.text), restorable: true } as T
      return confirmable ? { ...item, confirmable: true } as T : item
    }
    const blocked = summarize(state.blocked)
    const confirmError = blocked && this.blockedConfirmError?.itemId === blocked.id ? this.blockedConfirmError.message : undefined
    return { ...state, active: summarize(state.active), ...(state.queued ? { queued: state.queued.map(summarize) } : {}),
      blocked, ...(confirmError ? { confirmError } : {}), ...(failures.length ? { failures } : {}) }
  }

  private dotConfirmFailureMessage(reason: string): string {
    if (reason === 'user-row-pending') return '原工具结果仍在等待网页确认，请稍后再点「确认已送达并继续」，或到原始视图核对。'
    if (reason === 'no-new-user-row') return '未在原始对话中看到新送达的工具结果，暂不恢复原任务。请先核对原始视图；若确定未送达需人工接续，可点「仅跳过队首」。'
    if (reason === 'multiple-new-user-rows' || reason === 'not-latest-user-row') return '原对话中出现了多条新用户消息，归属存疑，已停止自动恢复。请人工接续，或点「仅跳过队首」。'
    if (reason === 'reply-anchor-changed') return '原对话的回复位置已变化，归属存疑，已停止自动恢复。请人工接续，或点「仅跳过队首」。'
    if (reason === 'text-mismatch') return '新出现的用户消息与原工具结果不匹配，归属存疑，已停止自动恢复。请人工接续，或点「仅跳过队首」。'
    if (reason === 'row-changed') return '待确认的用户消息已变化，未恢复原任务。请重新核对原始视图。'
    if (reason === 'step-state-changed') return '原任务步骤状态已变化，无法安全恢复。请人工接续，或点「仅跳过队首」。'
    return '原会话、任务代次或页面状态已变化，无法安全恢复原任务。请人工接续，或点「仅跳过队首」。'
  }

  private recordFocusQueueFailure(owner: AiOutboundOwner, sourceId: string, outcome: FocusSendOutcome, text: string,
    attachments: { name: string; size: number }[], uncertain = false): void {
    this.focusQueueFailures.push({ id: randomUUID(), owner: { ...owner }, sourceId, outcome, text,
      ...(attachments.length ? { attachments } : {}), ...(uncertain ? { uncertain } : {}) })
    if (this.focusQueueFailures.length > 10) this.focusQueueFailures.splice(0, this.focusQueueFailures.length - 10)
  }

  async resolveFocusOutboundQueue(owner: FocusOwner, itemId: string, action: FocusOutboundQueueAction): Promise<boolean> {
    if (!this.ownsFocus(owner) || typeof itemId !== 'string' || !itemId || itemId.length > 128) return false
    if (action === 'dismiss-failure') {
      const index = this.focusQueueFailures.findIndex(failure => failure.id === itemId)
      if (index < 0) return false
      this.focusQueueFailures.splice(index, 1)
      return true
    }
    // Only the items this owner's focus view shows can be acted on from it.
    const state = this.aiOutboundQueue.stateFor(owner)
    // Cancelling a waiting composer message hands its draft back (its completion records the failure).
    if (action === 'cancel' && (state.active?.id === itemId || state.queued?.some(item => item.id === itemId))) return this.aiOutboundQueue.cancel(itemId)
    if (state.blocked?.id !== itemId) return false
    if (action === 'confirm-delivered') {
      const info = this.blockedDotDeliveries.get(itemId)
      const embed = this.embeds.get(owner.platformId)?.embed
      if (!info || !embed || info.owner.sessionId !== owner.sessionId || info.owner.platformId !== owner.platformId ||
        info.owner.conversationId !== owner.conversationId) {
        this.blockedConfirmError = { itemId, message: this.dotConfirmFailureMessage('scope-mismatch') }
        return false
      }
      const taskContext = info.taskContext
      const stepReady = (): boolean => {
        if (!taskContext) return true
        const step = this.taskCoordinator.current(taskContext.platformId)?.progress?.currentStep
        const phase = this.taskCoordinator.current(taskContext.platformId)?.progress?.phase
        return this.taskToolCurrent(taskContext) && phase === 'blocked' && step?.status === 'interrupted' && step.delivery === 'uncertain'
      }
      if (!stepReady()) {
        this.blockedConfirmError = { itemId, message: this.dotConfirmFailureMessage('step-state-changed') }
        return false
      }
      const inspected = await embed.inspectDotPendingSend(info.dotToolMessageId, info.path, info.generation)
      if (!this.ownsFocus(owner) || !this.aiOutboundQueue.isBlocked(itemId) || this.disposed) return false
      if (inspected.status !== 'matched') {
        this.blockedConfirmError = { itemId, message: this.dotConfirmFailureMessage(inspected.reason) }
        return false
      }
      if (taskContext) {
        if (!stepReady() || !this.taskCoordinator.confirmUncertainToolStep(taskContext, '已人工核对确认原工具结果送达，恢复当前任务并继续检查后续回复。')) {
          this.blockedConfirmError = { itemId, message: this.dotConfirmFailureMessage('step-state-changed') }
          return false
        }
        if (taskContext.tool === 'read_files') this.options.store.setFileDeliveryStatus(taskContext.sourceMessageId, 'sent')
      }
      const confirmed = await embed.confirmDotPendingSend(inspected.rowId, info.dotToolMessageId, info.path, info.generation)
      if (!confirmed.ok) {
        if (taskContext) {
          this.taskCoordinator.noteToolStep(taskContext, { stage: 'uncertain', message: '确认送达时页面状态已变化，未恢复原任务，请重新核对。' })
          if (taskContext.tool === 'read_files') this.options.store.setFileDeliveryStatus(taskContext.sourceMessageId, 'unknown')
        }
        if (!this.disposed && this.aiOutboundQueue.isBlocked(itemId)) {
          this.blockedConfirmError = { itemId, message: this.dotConfirmFailureMessage(confirmed.reason) }
        }
        return false
      }
      this.focusChat.delivery(owner.platformId, owner.conversationId ?? undefined,
        info.commandMessageId ?? taskContext?.sourceMessageId ?? info.dotToolMessageId, 'sent')
      this.blockedDotDeliveries.delete(itemId)
      if (this.blockedConfirmError?.itemId === itemId) this.blockedConfirmError = null
      this.pendingFocusSends.delete(itemId)
      if (this.aiOutboundQueue.isBlocked(itemId)) this.aiOutboundQueue.acknowledgeBlocked(itemId)
      this.options.desktopCoordinator?.reconcile()
      this.flushTaskTools()
      void this.taskProgression.wake()
      return true
    }
    // A blocked head: 'acknowledge-skip' (and 'cancel') means skip the head only; 'restore-skip' means it was not sent.
    const pending = this.pendingFocusSends.get(itemId)
    const dotInfo = this.blockedDotDeliveries.get(itemId)
    const blockedOwner = { ...owner, conversationId: state.blocked.conversationId }
    if (!this.aiOutboundQueue.acknowledgeBlocked(itemId)) return false
    this.pendingFocusSends.delete(itemId)
    this.blockedDotDeliveries.delete(itemId)
    if (this.blockedConfirmError?.itemId === itemId) this.blockedConfirmError = null
    if (dotInfo) {
      void this.embeds.get(owner.platformId)?.embed?.dismissDotPendingSend(dotInfo.dotToolMessageId, dotInfo.path, dotInfo.generation)
    }
    if (action === 'restore-skip' && pending) this.recordFocusQueueFailure(blockedOwner, pending.requestId, 'cancelled', pending.text, pending.attachments)
    return true
  }

  readFocusExecutionOutput(owner: FocusOwner, messageId: string): string | null {
    if (!this.ownsFocus(owner) || !owner.conversationId || typeof messageId !== 'string' || !messageId || messageId.length > 512) return null
    const record = this.options.store.getExecution(messageId)
    if (!record) return null
    if (record.conversationId !== owner.conversationId) {
      return this.continuity.history(owner.platformId, owner.conversationId).executions.some(item => item.messageId === messageId && item.conversationId === record.conversationId) ? record.output : null
    }
    if (this.focusChat.supersededExecutionIds(owner.platformId, owner.conversationId).has(messageId)) return null
    return record.output
  }

  /** @returns '' once the side chat is open, otherwise the message the focus view shows. */
  async askFocusSelection(request: FocusSelectionRequest): Promise<string> {
    if (!this.ownsFocus(request) || !request.conversationId) return '当前会话已切换，请重新选择文字。'
    const { selectedText, question, answerText, sourceMessageId } = request
    if (typeof selectedText !== 'string' || typeof question !== 'string' || typeof answerText !== 'string' ||
        !selectedText.trim() || !question.trim() || selectedText.length > 20000 || question.length > 20000 || answerText.length > 500000 ||
        (sourceMessageId !== undefined && (typeof sourceMessageId !== 'string' || sourceMessageId.length > 512))) {
      return '选区已失效，请重新选中文字并输入问题。'
    }
    return this.embed.askSelectionFromFocus({ selectedText, question: question.trim(), answerText, sourceMessageId })
  }

  async requestGithubLogin(owner: FocusOwner): Promise<GithubLoginTaskResult> {
    if (this.focusSending) return { status: 'blocked', message: '当前正在发送消息，请稍后重试。' }
    this.focusSending = true
    const controller = new AbortController()
    this.focusUploadAbort = controller
    try {
      return await dispatchGithubLoginTask({
        blockedReason: () => {
          if (controller.signal.aborted) return '登录任务发送已取消。'
          if (!this.active || !this.ownsFocus(owner)) return '当前会话已切换，请在当前 AI 对话中重新操作。'
          if (this.web2term || this.ssh.getState().attached) return 'GitHub 仓库管理使用本机账号，请先将当前终端切回本机。'
          const status = this.embed.getInterceptorStatus()
          if (!status.installed || !status.enabled || !status.promptInjectionEnabled) return '请先启用当前对话的终端模式和提示词注入，再让 AI 协助登录。'
          if (status.taskStartedAt !== null && status.taskFinishedAt === null) return '当前 AI 正在处理任务，请结束后再试。'
          return this.options.computerUseBlocked?.() ? null : computerUseSendBlock(this.getComputerUseCapability())
        },
        inspect: getGithubCliState,
        send: text => this.enqueueUserTask(text, { sessionId: this.id, platformId: owner.platformId, conversationId: owner.conversationId },
          { current: () => this.ownsFocus(owner),
            kind: 'auxiliary', sourceId: 'github-login:' + randomUUID() })
      })
    } finally {
      if (this.focusUploadAbort === controller) this.focusUploadAbort = null
      this.focusSending = false
    }
  }

  /** Retry the rejected native message; never run its associated shell command again. */
  private async performRetryFocusSend(owner: FocusOwner, failureId: string, kind?: 'reply'): Promise<FocusSendOutcome> {
    if (!this.ownsFocus(owner)) return 'unavailable'
    if (this.focusSending || this.runner.hasInFlightWork()) return 'busy'
    this.focusSending = true
    writeFocusDiagnostic(owner, { event: 'send-retry-request' })
    try {
      const owns = () => this.ownsFocus(owner)
      const outcome = kind === 'reply'
        ? await this.embed.retryFocusReply(failureId, owns)
        : await this.embed.retryFocusSend(failureId, owns)
      writeFocusDiagnostic(owner, { event: 'send-retry-outcome', outcome })
      return outcome
    } finally { this.focusSending = false }
  }

  async retryFocusSend(owner: FocusOwner, failureId: string, kind?: 'reply'): Promise<FocusSendOutcome> {
    if (!this.ownsFocus(owner) || typeof failureId !== 'string' || !failureId || failureId.length > 512) return 'unavailable'
    const sourceId = (kind === 'reply' ? 'reply-rerun:' : 'retry:') + failureId
    return this.queueSend<FocusSendOutcome>({ kind: 'user', owner, sourceId,
      // A user-clicked action reports 'busy' back at once. Retrying it here would spin on local locks
      // (focusSending, in-flight runner work) whose owners may themselves be queued behind it.
      execute: () => this.performRetryFocusSend(owner, failureId, kind), retryable: () => false,
      describeFailure: () => kind === 'reply' ? '重新运行的结果未确认，请先核对原始对话。' : '重发消息的结果未确认，请先核对原始对话，再决定是否跳过队首消息。',
      cancelled: () => 'cancelled',
      dedupeKey: `focus-retry:${this.id}:${owner.platformId}:${owner.conversationId}:${sourceId}`
    }).completion
  }

  /**
   * Enqueues one AI send with the defaults every send shares: retry pre-submit refusals ('busy',
   * 'no-composer'), pause the lane on a possibly-submitted outcome ('unknown', 'stuck'), keep such an
   * outcome when the caller aborts mid-send, and treat a throw as 'unknown'. A request overrides any of them.
   */
  private queueSend<T extends string>(request: QueuedSend<T>, queue: AiOutboundQueue = this.aiOutboundQueue): AiOutboundTicket<T> {
    if (request.owner.platformId === 'chatgpt') this.embeds.get('chatgpt')?.embed?.stopThrottleProbe('send-queued')
    const uncertain = (outcome: T | undefined): outcome is T => outcome === 'unknown' || outcome === 'stuck'
    const scope = this.accountScope(request.owner.platformId)
    const accountKey = accountSlotKey(request.owner.platformId, scope ?? DEFAULT_PLATFORM_ACCOUNT_ID)
    const coordinator = this.options.accountSendCoordinator
    return queue.enqueue<T>({
      retryable: outcome => outcome === 'busy' || outcome === 'no-composer',
      blockOnFailure: uncertain,
      aborted: outcome => uncertain(outcome) ? outcome : request.cancelled(),
      failed: () => 'unknown' as unknown as T,
      ...request,
      execute: coordinator
        ? async (signal, item) => {
          let waitedForAccount = false
          const permit = await coordinator.acquire(
            accountKey,
            this.id,
            this.summary().title || this.id.slice(0, 8),
            signal,
            reason => {
              waitedForAccount = true
              request.onAccountWaiting?.(reason)
            }
          ).catch(error => {
            if (signal.aborted) return null
            throw error
          })
          if (!permit) return request.cancelled()
          if (waitedForAccount) request.onAccountWaiting?.('')
          try { return await request.execute(signal, item) }
          finally { permit.release() }
        }
        : request.execute,
      owner: {
        ...request.owner,
        ...(scope ? { accountId: scope, ...(request.owner.platformId === 'claude' ? { claudeAccountId: scope } : {}) } : {})
      }
    })
  }

  /** Side pages (question chats, compaction pages) are separate conversations with their own lane. */
  private pageQueue(contents: Electron.WebContents): AiOutboundQueue | null {
    if (contents.isDestroyed() || this.disposed) return null
    const id = contents.id
    const existing = this.pageQueues.get(id)
    if (existing) return existing
    const queue = new AiOutboundQueue()
    this.pageQueues.set(id, queue)
    if (this.refreshChatGptBackgroundRendering) queue.onChanged(this.refreshChatGptBackgroundRendering)
    contents.once('destroyed', () => {
      queue.dispose()
      if (this.pageQueues.get(id) === queue) this.pageQueues.delete(id)
    })
    return queue
  }

  async retryCommandRecovery(owner: FocusOwner, token: number): Promise<string> {
    if (!this.active || !this.ownsFocus(owner) || this.embed.getInterceptorStatus().commandRecovery?.token !== token) return 'stale'
    return this.enqueueCommandRecovery(owner.platformId, this.runner.canSendAutomaticResult(), true)
  }

  private async enqueueCommandRecovery(platformId: string, allowSend: boolean, manual: boolean): Promise<string> {
    const entry = this.embeds.get(platformId), embed = entry?.embed
    if (!embed) return 'stale'
    if (!allowSend) return embed.recoverCommand(false, manual)
    const recovery = embed.getInterceptorStatus().commandRecovery
    if (!recovery) return 'stale'
    const owner: AiOutboundOwner = { sessionId: this.id, platformId, conversationId: embed.getState().conversationId }
    return this.queueSend<string>({ kind: 'recovery', owner, sourceId: String(recovery.token), text: 'command-recovery',
      execute: (signal) => signal.aborted ? Promise.resolve('stale') : embed.recoverCommand(allowSend, manual),
      describeFailure: () => '格式恢复消息的发送结果未确认，请先核对原始对话，再决定是否跳过队首消息。',
      cancelled: () => 'stale', failed: () => 'stuck',
      dedupeKey: `command-recovery:${this.id}:${platformId}:${recovery.token}`
    }).completion
  }

  async stopFocusGeneration(owner: FocusOwner): Promise<FocusStopOutcome> {
    if (!this.ownsFocus(owner)) return 'unavailable'
    const reviewing = this.conversationReview?.working(owner)
    this.conversationReview?.stop(owner)
    const embed = this.embed
    if (reviewing) {
      this.focusChat.stop(owner.platformId)
      const status = await embed.endTask()
      return !this.ownsFocus(owner) || this.embed !== embed ? 'cancelled' : status.stopRequestAcknowledged ? 'ok' : 'unknown'
    }
    const outcome = await embed.stopFocusGeneration()
    return this.ownsFocus(owner) && this.embed === embed ? outcome : 'cancelled'
  }

  async respondFocusCancelDialog(owner: FocusOwner, dialogId: string, choice: FocusCancelDialogChoice): Promise<FocusSendOutcome> {
    if (!this.ownsFocus(owner) || !validFocusCancelDialogChoice(choice) || typeof dialogId !== 'string' || !dialogId || dialogId.length > 200) {
      return 'invalid'
    }
    const embed = this.embed
    const outcome = await embed.respondFocusCancelDialog(dialogId, choice, () => this.ownsFocus(owner) && this.embed === embed)
    if (!this.ownsFocus(owner) || this.embed !== embed) return 'cancelled'
    if (outcome === 'ok' && choice === 'confirm') {
      await this.getFocusChat(owner)
      if (!this.ownsFocus(owner) || this.embed !== embed) return 'cancelled'
      const turnId = this.focusChat.currentTurnId(owner.platformId)
      if (turnId) this.focusChat.stop(owner.platformId, turnId)
    }
    return outcome
  }

  private enqueueTaskResult(text: string, owner: AiOutboundOwner, signal: AbortSignal, current: () => boolean,
    sourceId?: string, resultOptions?: { reviewToken?: string; commandResult?: boolean; computerResult?: boolean; dotToolMessageId?: string; dotBackgroundResult?: boolean },
    taskContext?: TaskToolContext): Promise<Exclude<TaskResultSendOutcome, 'failed'>> {
    return this.queueSend<Exclude<TaskResultSendOutcome, 'failed'>>({
      kind: 'tool-result', owner, sourceId, text,
      execute: async (queueSignal, item) => {
        const embed = this.embeds.get(item.owner.platformId)?.embed
        if (!embed || !current() || queueSignal.aborted) return 'stale'
        if (item.owner.platformId === 'gemini') {
          await this.tryRestoreGeminiPreferredModel(embed, item.owner, queueSignal, current, { trigger: 'result' })
          if (!current() || queueSignal.aborted) return 'stale'
        }
        const dotScope = !resultOptions?.dotBackgroundResult && resultOptions?.dotToolMessageId ? embed.getDotDeliveryScope() : null
        const outcome = await embed.sendTaskResult(text, item.owner.conversationId ?? '', queueSignal, current, resultOptions)
        if (outcome === 'ok') {
          const entry = this.embeds.get(item.owner.platformId)
          if (entry) this.wakeGroupTask(entry, item.owner.conversationId)
        }
        if (outcome === 'stuck' && dotScope && resultOptions?.dotToolMessageId) {
          this.blockedDotDeliveries.set(item.id, {
            owner: { ...item.owner }, dotToolMessageId: resultOptions.dotToolMessageId,
            path: dotScope.path, generation: dotScope.generation,
            ...(taskContext ? { taskContext: structuredClone(taskContext) } : {})
          })
        }
        return outcome
      },
      // Let the background monitor retry a busy page after the foreground result has a chance to send.
      ...(resultOptions?.dotBackgroundResult ? { retryable: () => false } : {}),
      describeFailure: () => '发送结果可能已经提交，请先核对原始对话，再决定是否跳过队首消息。',
      cancelled: () => 'stale', signal,
      ...(sourceId ? { dedupeKey: `result:${owner.sessionId}:${owner.platformId}:${owner.conversationId}:${sourceId}` } : {})
    }).completion
  }

  /**
   * Marks a queued send as owning `focusSending`, unless an outer operation (task recovery, GitHub login,
   * remote rg install) already holds it while awaiting this very job — that holder keeps it.
   */
  private async withFocusSending<T>(work: () => Promise<T>): Promise<T> {
    const owned = !this.focusSending
    if (owned) this.focusSending = true
    try { return await work() }
    finally { if (owned) this.focusSending = false }
  }

  /**
   * `signal` lets the caller withdraw a queued or running send. With `scoped`, the page re-checks
   * `current` and the signal during the send itself (as `sendScopedUserTask` does).
   */
  private enqueueUserTask(text: string, owner: AiOutboundOwner, options: { force?: boolean; runId?: string; scoped?: boolean; signal?: AbortSignal;
    kind?: AiOutboundKind; current: () => boolean; sourceId: string }): Promise<FocusSendOutcome> {
    const dotScheduled = !!options.runId && owner.platformId === 'chatgpt' && owner.conversationId?.startsWith('dot:')
    return this.queueSend<FocusSendOutcome>({ kind: options.kind ?? (options.runId ? 'scheduled' : 'recovery'), owner, sourceId: options.sourceId, text,
      execute: async (signal, item) => {
        const embed = this.embeds.get(item.owner.platformId)?.embed
        if (!embed || signal.aborted) return 'unavailable'
        if (!options.current()) return 'cancelled'
        if (item.owner.platformId === 'gemini') {
          await this.tryRestoreGeminiPreferredModel(embed, item.owner, signal, options.current, { trigger: 'send' })
          if (signal.aborted) return 'unavailable'
          if (!options.current()) return 'cancelled'
        }
        if (options.runId) {
          const outcome = await embed.sendScheduledUser(text, item.owner.conversationId ?? '', options.runId, signal, options.current)
          return dotScheduled && outcome === 'insert-failed' ? 'busy' : outcome
        }
        return this.withFocusSending(() => options.scoped
          ? embed.sendScopedUserTask(text, signal, options.current)
          : embed.sendUserTask(text, options.force === true))
      },
      // The scheduler can preserve a known pre-send blockage as pending before its delivery deadline.
      retryable: outcome => !dotScheduled && (outcome === 'busy' || outcome === 'no-composer' || outcome === 'insert-failed'),
      // Only a possibly-submitted message pauses the lane; known pre-submit failures go back to the caller.
      describeFailure: () => '消息可能已经提交，请先核对原始对话。',
      cancelled: () => 'cancelled', signal: options.signal,
      dedupeKey: `user-task:${this.id}:${owner.platformId}:${owner.conversationId}:${options.sourceId}`
    }).completion
  }

  /** `rawOptions` is passed to `sendRaw` unchanged, so each caller keeps its own conversation/idle requirement. */
  private enqueueRawResult(text: string, owner: AiOutboundOwner, rawOptions: {
    conversationId: string; requireIdle: boolean; commandResult?: boolean; dotToolMessageId?: string
  } | undefined,
    signal?: AbortSignal, sourceId?: string): Promise<'ok' | 'busy' | 'stuck' | 'no-composer' | 'insert-failed' | 'unknown' | 'stale'> {
    return this.queueSend<'ok' | 'busy' | 'stuck' | 'no-composer' | 'insert-failed' | 'unknown' | 'stale'>({
      kind: 'auxiliary', owner, sourceId, text,
      execute: async (queueSignal, item) => {
        if (queueSignal.aborted) return 'busy'
        const embed = this.embeds.get(item.owner.platformId)?.embed
        if (!embed) return 'no-composer'
        if (rawOptions?.commandResult && (this.taskEnded || this.stoppingTask || this.activePlatformId !== item.owner.platformId ||
          embed.getState().conversationId !== rawOptions.conversationId)) return 'stale'
        if (item.owner.platformId === 'gemini') {
          const rawCurrent = (): boolean => !(rawOptions?.commandResult && (this.taskEnded || this.stoppingTask ||
            this.activePlatformId !== item.owner.platformId || embed.getState().conversationId !== rawOptions.conversationId))
          await this.tryRestoreGeminiPreferredModel(embed, item.owner, queueSignal, rawCurrent, { trigger: 'result' })
          if (queueSignal.aborted) return 'busy'
          if (!rawCurrent()) return 'stale'
        }
        const dotScope = rawOptions?.dotToolMessageId ? embed.getDotDeliveryScope() : null
        const outcome = await embed.sendRaw(text, rawOptions && { ...rawOptions })
        if (outcome === 'ok') {
          const entry = this.embeds.get(item.owner.platformId)
          if (entry) this.wakeGroupTask(entry, rawOptions?.conversationId ?? item.owner.conversationId)
        }
        if (outcome === 'stuck' && dotScope && rawOptions?.dotToolMessageId) {
          this.blockedDotDeliveries.set(item.id, {
            owner: { ...item.owner }, dotToolMessageId: rawOptions.dotToolMessageId,
            path: dotScope.path, generation: dotScope.generation,
            ...(sourceId ? { commandMessageId: sourceId } : {})
          })
        }
        return outcome
      },
      blockOnFailure: outcome => outcome === 'stuck',
      describeFailure: () => '辅助消息发送结果未确认，请先核对原始对话。',
      cancelled: () => 'stale', failed: () => 'stuck', signal,
      ...(sourceId ? { dedupeKey: `raw:${owner.sessionId}:${owner.platformId}:${owner.conversationId}:${sourceId}` } : {})
    }).completion
  }

  private enqueueTaskObservation(text: string, owner: AiOutboundOwner, signal: AbortSignal, attachments: import('./file-access').PreparedAttachment[], imageId: string,
    current: () => boolean, sourceId?: string, dotToolMessageId?: string): Promise<TaskResultSendOutcome> {
    return this.queueSend<TaskResultSendOutcome>({ kind: 'tool-result', owner, sourceId, text,
      attachments: attachments.map(file => ({ name: file.fileName, size: file.sizeBytes })),
      execute: async (queueSignal, item) => {
        const embed = this.embeds.get(item.owner.platformId)?.embed
        if (!embed || !current() || queueSignal.aborted) return 'stale'
        if (item.owner.platformId === 'gemini') {
          await this.tryRestoreGeminiPreferredModel(embed, item.owner, queueSignal, current, { trigger: 'result' })
          if (!current() || queueSignal.aborted) return 'stale'
        }
        const outcome = await embed.sendTaskObservation(text, item.owner.conversationId ?? '', queueSignal, attachments, imageId, current, dotToolMessageId)
        if (outcome === 'ok') {
          const entry = this.embeds.get(item.owner.platformId)
          if (entry) this.wakeGroupTask(entry, item.owner.conversationId)
        }
        return outcome
      },
      describeFailure: () => '截图结果可能已经提交，请先核对原始对话。', cancelled: () => 'stale', signal,
      ...(sourceId ? { dedupeKey: `observation:${owner.sessionId}:${owner.platformId}:${owner.conversationId}:${sourceId}` } : {})
    }).completion
  }

  private async replyProjectNotes(raw: unknown, owner: FocusOwner, messageId: string, signal: AbortSignal,
    current: () => boolean, reviewToken?: string): Promise<{ ok: boolean; delivery: 'sent' | 'failed' | 'blocked' | 'unknown'; message: string }> {
    const request = raw as Record<string, unknown> | null
    const version = this.environment.projectNotesVersion
    const legacyTurn = !reviewToken && typeof request?.turn === 'string' && /^W2T_RULES_[a-f0-9]{32}$/.test(request.turn)
    const valid = version && request?.type === 'read_project_notes' && request.version === version &&
      (reviewToken ? request.turn === reviewToken : request.turn === undefined || legacyTurn) &&
      Object.keys(request).every(key => ['type', 'version', ...(reviewToken || legacyTurn ? ['turn'] : [])].includes(key))
    const owns = () => current() && !signal.aborted && this.promptInjectionEnabled && this.environment.projectNotesVersion === version
    const stopped = { ok: false, delivery: 'blocked', message: '项目说明读取已取消，项目、版本或会话已变化。' } as const
    if (!owns() || !owner.conversationId) return stopped
    if (!valid) {
      const message = version ? '项目说明读取请求无效或已过期。\n' + projectNotesHint(version, reviewToken) : '当前没有可读取的项目说明附件。'
      const outcome = await this.enqueueTaskResult(message, owner, signal, owns, 'notes-status:' + messageId, { reviewToken, dotToolMessageId: messageId })
      return { ok: false, delivery: outcome === 'ok' ? 'sent' : outcome === 'unknown' ? 'unknown' : 'failed', message }
    }
    const notes = this.currentNotes()
    if (!notes.projectAttachment || !notes.projectId || projectNotesVersion(notes.projectId, notes.text) !== version) return stopped
    const caption = `【项目补充说明附件】版本 ${version}。请读取 project-notes.md 后继续当前任务。`
    const conversationId = owner.conversationId
    let failureReason = ''
    const outcome = await this.queueSend<FileSendOutcome>({
      kind: 'tool-result',
      owner,
      sourceId: messageId,
      text: caption,
      attachments: [{ name: 'project-notes.md', size: Buffer.byteLength(notes.text) }],
      signal,
      dedupeKey: `project-notes:${owner.platformId}:${conversationId}:${messageId}`,
      retryable: () => false,
      execute: async queueSignal => {
        if (!owns() || queueSignal.aborted) return 'cancelled'
        const staged = await stageProjectNotes(notes.text)
        try {
          if (!owns() || queueSignal.aborted) return 'cancelled'
          if (owner.platformId === 'gemini') {
            await this.tryRestoreGeminiPreferredModel(this.embed, owner, queueSignal, owns, { trigger: 'result' })
            if (!owns() || queueSignal.aborted) return 'cancelled'
          }
          return await this.embed.sendFileResult({ text: caption, attachments: [staged.attachment] }, randomUUID(), owns,
            queueSignal, messageId, { conversationId, reviewToken }, reason => { failureReason = reason })
        } finally { await staged.cleanup() }
      },
      cancelled: () => 'cancelled',
      describeFailure: () => '项目说明附件提交情况未确认，请核对原始对话。'
    }).completion
    if (outcome === 'cancelled') return stopped
    if (outcome === 'ok') return { ok: true, delivery: 'sent', message: '已发送 project-notes.md。' }
    const detail = failureReason === 'upload-network-error'
      ? '附件上传请求失败（连接中断或服务端报错），尚未发送。请检查网络或代理并确认网页未残留失败附件后再重试'
      : failureReason === 'debugger-detached'
        ? '页面调试会话中断，附件尚未发送'
        : outcome
    return {
      ok: false,
      delivery: outcome === 'unknown' || outcome === 'stuck' ? 'unknown' : 'failed',
      message: `项目说明附件未确认送达（${detail}），请核对原始对话及附件状态。`
    }
  }

  private enqueueFileResult(result: import('./file-access').PreparedFileResult, token: string, current: () => boolean, signal: AbortSignal,
    messageId: string, onFailureReason?: (reason: string) => void): Promise<FileSendOutcome> {
    const owner: AiOutboundOwner = { sessionId: this.id, platformId: this.activePlatformId, conversationId: this.embed.getState().conversationId }
    return this.queueSend<FileSendOutcome>({
      kind: 'tool-result', owner, sourceId: token, text: result.text,
      attachments: result.attachments.map(file => ({ name: file.fileName, size: file.sizeBytes })),
      execute: async (queueSignal, item) => {
        const embed = this.embeds.get(item.owner.platformId)?.embed
        if (!embed || queueSignal.aborted || !current()) return 'cancelled'
        if (item.owner.platformId === 'gemini') {
          await this.tryRestoreGeminiPreferredModel(embed, item.owner, queueSignal, current, { trigger: 'result' })
          if (queueSignal.aborted || !current()) return 'cancelled'
        }
        const outcome = await embed.sendFileResult(result, token, current, queueSignal, messageId, undefined, onFailureReason)
        if (outcome === 'ok') {
          const entry = this.embeds.get(item.owner.platformId)
          if (entry) this.wakeGroupTask(entry, item.owner.conversationId)
        }
        return outcome
      },
      describeFailure: () => '文件结果可能已经提交，请先核对原始对话，再决定是否跳过队首消息。',
      cancelled: () => 'cancelled', aborted: result => result === 'unknown' || result === 'stuck' || result === 'upload-failed' ? result : 'cancelled', signal,
      dedupeKey: `file:${this.id}:${owner.platformId}:${owner.conversationId}:${token}`
    }).completion
  }

  private enqueuePageFileMessage(owner: AiOutboundOwner, contents: Electron.WebContents, platform: ChatPlatform, path: string, prompt: string,
    signal: AbortSignal, current: () => boolean, beforeSubmit: () => void, compaction = false): Promise<FileSendOutcome> {
    // The side page is its own conversation: it neither waits for nor pauses the main conversation's lane.
    const queue = this.pageQueue(contents)
    if (!queue) return Promise.resolve('cancelled')
    let size = 0
    try { size = statSync(path).size } catch { /* Display metadata only. */ }
    return this.queueSend<FileSendOutcome>({ kind: 'question', owner, sourceId: path, text: prompt,
      attachments: [{ name: path.split(/[\\/]/).at(-1) ?? 'context.md', size }], signal,
      execute: async queueSignal => {
        if (queueSignal.aborted || !current()) return 'cancelled'
        return sendQuestionChatAttachment(contents, platform, path, prompt, queueSignal, current, beforeSubmit,
          compaction ? 'unlimited' : undefined, compaction)
      },
      // Each side page sends once and its caller already reports an uncertain outcome; nobody would see a paused side lane.
      blockOnFailure: () => false,
      cancelled: () => 'cancelled',
      dedupeKey: `page-message:${this.id}:${contents.id}:${owner.platformId}:${owner.conversationId}:${path}:${prompt.slice(0, 120)}`
    }, queue).completion
  }

  async sendFocusMessage(request: FocusSendRequest): Promise<FocusSendOutcome> {
    if (!this.ownsFocus(request)) return 'unavailable'
    if (typeof request.text !== 'string' || request.text.length > 20000 ||
      !validFocusToolSkills(request.skills ?? []) ||
      !validFocusFiles(request.files ?? []) || (!request.text.trim() && !request.files?.length)) return 'invalid'
    const skills = [...(request.skills ?? [])]
    if (request.platformId === 'chatgpt' && request.conversationId?.startsWith('dot:') && skills.some(id => !supportsDotFocusSkill(id))) return 'unavailable'
    const reviewing = skills.includes('git_review')
    this.reviewError = null
    if (this.conversationReview.protected(request)) return 'busy'
    const reviewFollowUp = !skills.length && !request.files?.length && this.conversationReview.isFollowUp(request, request.text)
    const migrating = skills.includes('project_rules')
    let review: ScopedFocusTurn | null = null
    let reviewDirectory = ''
    if (reviewing || reviewFollowUp || migrating) {
      if (request.files?.length) return 'invalid'
      if (this.runner.hasInFlightWork()) return 'busy'
      const interceptor = this.embed.getInterceptorStatus()
      if (migrating && (!interceptor.installed || !interceptor.promptInjectionEnabled)) return 'unavailable'
      if (!interceptor.enabled) {
        this.reviewError = { ownerKey: focusOwnerKey(request), message: '请开启当前对话的终端模式，再发送技能。' }
        return 'invalid'
      }
      try {
        if (migrating) {
          review = await prepareProjectRules(this.reviewOwner(request.platformId, request.conversationId), request.text, this.projectRuleTarget())
        } else {
          reviewDirectory = this.reviewDirectory()
          review = await this.conversationReview.prepare(this.reviewOwner(request.platformId, request.conversationId), request.text, reviewing, reviewDirectory)
        }
      } catch (error) {
        this.reviewError = { ownerKey: focusOwnerKey(request), message: error instanceof Error ? error.message : '无法开始本次技能。' }
        return 'invalid'
      }
      if (!this.ownsFocus(request)) { review?.controller.abort(); return 'cancelled' }
      if (this.conversationReview.protected(request)) { review?.controller.abort(); return 'busy' }
    } else if (skills.length) {
      const status = this.embed.getInterceptorStatus()
      if (!status.installed || !status.enabled || !status.promptInjectionEnabled) return 'unavailable'
      const tools = this.getConversationTools(request)
      if (skills.some(id => focusSkillUnavailable(id, tools))) return 'unavailable'
    }
    if (skills.includes('computer') && !this.options.computerUseBlocked?.() && computerUseSendBlock(this.getComputerUseCapability(request.platformId))) return 'helper-not-ready'
    writeFocusDiagnostic(request, { event: 'send-request', inputLength: request.text.length, attachmentCount: request.files?.length ?? 0 })
    const notesVersion = review && this.environment.projectNotesVersion
    const text = review && review.phase !== 'rules' && notesVersion && this.promptInjectionEnabled
      ? projectNotesHint(notesVersion, review.token) + '\n' + review.prompt : review?.prompt ?? focusSkillMessage(request.text, skills)
    const skillUsageId = 'skill:' + randomUUID()
    const files = (request.files ?? []).map(file => ({ ...file }))
    const requestId = typeof request.clientRequestId === 'string' && /^[\w-]{1,128}$/.test(request.clientRequestId)
      ? request.clientRequestId : randomUUID()
    const existing = this.aiOutboundQueue.findByDedupeKey(`user:${this.id}:${request.platformId}:${requestId}`)
    if (existing) {
      review?.controller.abort()
      return 'queued'
    }
    // A prepared turn can still be waiting behind another send, before arm() protects it.
    const reviewOwnerKey = review && focusOwnerKey(review.owner)
    if (review && Array.from(this.pendingFocusSends.values()).some(item => item.reviewOwnerKey === reviewOwnerKey)) {
      review.controller.abort()
      return 'busy'
    }
    const attachments = files.map(file => ({ name: file.fileName, size: file.sizeBytes }))
    const ticket = this.queueSend<FocusSendOutcome>({ kind: 'user', owner: request, sourceId: requestId, text, attachments,
      execute: async (signal, item) => {
        const owner = item.owner
        if (!this.ownsFocus(owner) || signal.aborted) return 'cancelled'
        const embed = this.embeds.get(item.owner.platformId)?.embed
        if (!embed) return 'unavailable'
        // Composed for a chat that does not exist yet, but the page has since moved to another conversation.
        if (item.owner.conversationId === null && embed.getState().conversationId !== null) return 'unavailable'
        if (review) {
          if (!this.active || this.runner.hasInFlightWork()) return 'cancelled'
          try {
            if (review.phase === 'rules') {
              const target = this.projectRuleTarget()
              if (target.projectId !== review.target.projectId || target.directory !== review.target.directory || target.accountLinkKey !== review.target.accountLinkKey || target.text !== review.target.text) return 'cancelled'
            } else if (this.reviewDirectory() !== reviewDirectory) return 'cancelled'
          }
          catch { return 'cancelled' }
          if (review.phase !== 'rules' && !this.conversationReview.arm(review)) return 'cancelled'
        }
        let staged: Awaited<ReturnType<typeof stageFocusAttachments>> | undefined
        try { staged = files.length ? await stageFocusAttachments(files) : undefined }
        catch {
          writeFocusDiagnostic(owner, { event: 'send-outcome', outcome: 'upload-failed' })
          return 'upload-failed'
        }
        const controller = new AbortController()
        const abort = (): void => controller.abort()
        signal.addEventListener('abort', abort, { once: true })
        this.focusUploadAbort = controller
        // A new conversation is bound after the page acknowledges its first send.
        const uploadCurrent = (): boolean => !this.disposed && !signal.aborted && !controller.signal.aborted &&
          this.activePlatformId === item.owner.platformId && this.embeds.get(item.owner.platformId)?.embed === embed &&
          (item.owner.conversationId === null || embed.getState().conversationId === item.owner.conversationId)
        return this.withFocusSending(async () => { try {
          const modelCheck = await this.ensureGeminiPreferredModel(embed, owner, signal)
          if (!modelCheck.ok) {
            if (review && review.phase !== 'rules') this.conversationReview.sendFinished(review, modelCheck.outcome)
            writeFocusDiagnostic(owner, { event: 'send-outcome', outcome: modelCheck.outcome })
            return modelCheck.outcome
          }
          const outcome = staged
            ? await embed.sendFocusFiles(text, staged.attachments, 'focus:' + item.id, uploadCurrent, controller.signal,
              files.filter(file => file.mimeType.startsWith('image/')).map(file => ({ ...file, width: null, height: null })), skills)
            : await embed.sendFocusUser(text, skills, review && review.phase !== 'rules' ? review.token : undefined)
          if (item.owner.platformId === 'gemini' && item.owner.conversationId === null && !['ok', 'unknown', 'stuck'].includes(outcome)) {
            this.pendingGeminiHomeBaseline = null
          }
          if (review && review.phase !== 'rules') this.conversationReview.sendFinished(review, outcome)
          if (skills.length && ['ok', 'unknown', 'stuck'].includes(outcome)) {
            const conversationId = item.owner.conversationId ?? embed.getState().conversationId
            this.recordContextUsage(item.owner.platformId, { id: skillUsageId, conversationId,
              turnId: this.focusChat.contextUsageTurnId(item.owner.platformId, conversationId) ?? null,
              sourceMessageId: null, category: 'injection', state: outcome === 'ok' ? 'sent' : 'unknown',
              ...estimateContextText(review ? review.prompt.slice(0, -(request.text.length + 2)) : focusSkillPrefix(skills)), images: 0, files: 0, createdAt: Date.now() })
          }
          writeFocusDiagnostic(owner, { event: 'send-outcome', outcome })
          return outcome
        } catch {
          if (review) this.conversationReview.sendFinished(review, 'upload-failed')
          writeFocusDiagnostic(owner, { event: 'send-outcome', outcome: 'upload-failed' })
          return 'upload-failed'
        } finally {
          signal.removeEventListener('abort', abort)
          await staged?.cleanup().catch(() => {})
          if (this.focusUploadAbort === controller) this.focusUploadAbort = null
        } })
      },
      retryable: outcome => outcome === 'busy' || outcome === 'no-composer' || outcome === 'insert-failed',
      describeFailure: () => '普通消息的发送结果未确认，请先核对原始对话：已发送就跳过；未发送可恢复草稿后跳过。',
      cancelled: () => 'cancelled', aborted: result => result ?? 'cancelled',
      dedupeKey: `user:${this.id}:${request.platformId}:${requestId}`
    })
    const pending = { requestId, text: request.text, attachments, ...(reviewOwnerKey ? { reviewOwnerKey } : {}) }
    this.pendingFocusSends.set(ticket.item.id, pending)
    // The composer already cleared its draft on 'queued'; anything but a confirmed send hands it back.
    void ticket.completion.then(outcome => {
      if (this.disposed) return
      // A blocked head waits for the user's verdict (skip as sent, or restore and skip), not for us.
      if (this.aiOutboundQueue.isBlocked(ticket.item.id)) return
      this.pendingFocusSends.delete(ticket.item.id)
      if (outcome === 'ok') return
      // 'unknown'/'stuck' here means the user cancelled mid-send: offer the draft, never restore it silently.
      this.recordFocusQueueFailure(ticket.item.owner, requestId, outcome, request.text, attachments, outcome === 'unknown' || outcome === 'stuck')
    })
    return 'queued'
  }

  async setFocusComposerMode(request: FocusComposerModeRequest, automatic = false): Promise<FocusSendOutcome> {
    if (!this.active || !this.ownsFocus(request)) return 'unavailable'
    const rules = this.activePlatform.page.focus
    if (!rules?.composerModes || (rules.composerModeChoice && request.conversationId !== null)) return 'unavailable'
    if (!rules.composerModes.some(mode => mode.id === request.id) || typeof request.active !== 'boolean' ||
      (rules.composerModeChoice && !request.active)) return 'invalid'
    if (this.focusSending || this.focusRevision || this.runner.hasInFlightWork() || this.embed.getInterceptorStatus().pendingQuestion) return 'busy'
    if ((rules.composerModeChoice || rules.runSettings) &&
        (this.taskRunning() || this.stoppingTask || this.aiOutboundQueue.stateFor(request).pending)) return 'busy'
    const embed = this.embed
    this.focusSending = true
    writeFocusDiagnostic(request, { event: 'composer-mode-request', composerMode: request.id, active: request.active })
    try {
      const result = await embed.setFocusComposerMode(request.id, request.active, automatic)
      const outcome = this.active && this.embed === embed && this.ownsFocus(request) ? result : 'cancelled'
      writeFocusDiagnostic(request, { event: 'composer-mode-outcome', composerMode: request.id, active: request.active, outcome })
      return outcome
    } finally { this.focusSending = false }
  }

  private savedGeminiComposerMode(conversationId: string | null): GeminiComposerMode | undefined {
    if (!conversationId) return undefined
    const saved = this.options.store.getSetting(geminiComposerModeKey(this.accountScope('gemini'), conversationId))
    return validGeminiComposerMode(saved) ? saved : undefined
  }

  private resolveGeminiComposerMode(embed: ChatGptEmbed, conversationId: string | null, pageMode?: GeminiComposerMode): GeminiComposerMode | undefined {
    return embed.liveGeminiComposerMode() ?? this.savedGeminiComposerMode(conversationId) ?? pageMode
  }

  private readGeminiPreferredModel(mode: GeminiComposerMode): GeminiPreferredModel | null {
    return parseGeminiPreferredModel(this.options.store.getSetting(geminiPreferredModelKey(this.accountScope('gemini'), mode)))
  }

  private saveGeminiPreferredModel(mode: GeminiComposerMode, value: string, label: string): void {
    try {
      const payload: GeminiPreferredModel = { value, label, updatedAt: Date.now() }
      this.options.store.setSetting(geminiPreferredModelKey(this.accountScope('gemini'), mode), JSON.stringify(payload))
    } catch { /* A persistence error must not break a confirmed live model switch. */ }
  }

  private geminiBaselineKey(mode: GeminiComposerMode, conversationId: string | null): string {
    return JSON.stringify([this.accountScope('gemini') ?? null, mode, conversationId ?? null])
  }

  private recordGeminiBaseline(mode: GeminiComposerMode, conversationId: string | null, value: string, label?: string): void {
    if (!validFocusModelValue(value)) return
    const key = this.geminiBaselineKey(mode, conversationId)
    if (this.geminiBaselineModels.has(key)) return
    if (this.geminiBaselineModels.size >= 100) this.geminiBaselineModels.clear()
    const cleanLabel = label && validFocusModelLabel(label) ? label : value
    this.geminiBaselineModels.set(key, { value, label: cleanLabel, updatedAt: Date.now() })
  }

  private clearGeminiHomeBaseline(): void {
    const account = this.accountScope('gemini') ?? null
    for (const mode of ['chat', 'task'] as const) {
      this.geminiBaselineModels.delete(JSON.stringify([account, mode, null]))
    }
  }

  private bindPendingGeminiHomeBaseline(conversationId: string): void {
    const pending = this.pendingGeminiHomeBaseline
    if (!pending) return
    this.pendingGeminiHomeBaseline = null
    if (pending.account === this.accountScope('gemini') && Date.now() - pending.at < 60_000) {
      this.recordGeminiBaseline(pending.mode, conversationId, pending.value, pending.label)
    }
  }

  private resolveGeminiTargetModel(mode: GeminiComposerMode, conversationId: string | null): GeminiPreferredModel | null {
    return this.readGeminiPreferredModel(mode) ?? this.geminiBaselineModels.get(this.geminiBaselineKey(mode, conversationId)) ?? null
  }

  private observedGeminiModelKey(conversationId: string | null): string {
    return JSON.stringify([this.accountScope('gemini') ?? null, conversationId ?? null])
  }

  private recordObservedGeminiModel(owner: FocusOwner, model: string | null, mode: GeminiComposerMode | undefined, logChange: boolean): void {
    if (owner.conversationId === null && this.lastObservedGeminiConversationId !== null) {
      this.clearGeminiHomeBaseline()
    }
    this.lastObservedGeminiConversationId = owner.conversationId
    const key = this.observedGeminiModelKey(owner.conversationId)
    const hadPrevious = this.observedGeminiModels.has(key)
    const previous = this.observedGeminiModels.get(key) ?? null
    if (hadPrevious && previous === model) return
    if (this.observedGeminiModels.size >= 100) this.observedGeminiModels.clear()
    this.observedGeminiModels.set(key, model)
    if (logChange && (hadPrevious || model !== null)) {
      writeFocusDiagnostic(owner, {
        event: 'model-observed', previousModel: previous, resultModel: model,
        ...(mode ? { geminiModelMode: mode } : {})
      })
    }
  }

  private geminiRestoreCooldownKey(mode: GeminiComposerMode, conversationId: string | null, target: string): string {
    return JSON.stringify([this.accountScope('gemini') ?? null, mode, conversationId ?? null, target])
  }

  private async tryRestoreGeminiPreferredModel(embed: ChatGptEmbed, owner: FocusOwner, signal: AbortSignal | undefined,
    current: () => boolean, options: { trigger: 'send' | 'result' | 'passive'; snapshot?: import('../shared/focus-chat').FocusPageSnapshot; composerMode?: GeminiComposerMode }): Promise<import('../shared/focus-chat').FocusModelSettings | null> {
    if (owner.platformId !== 'gemini' || !this.active || this.embed !== embed || !this.ownsFocus(owner) || this.focusSending ||
      !this.window || this.window.isDestroyed() || !this.window.isFocused() || !current() || signal?.aborted) return null
    const savedMode = this.savedGeminiComposerMode(owner.conversationId)
    const page = options.snapshot ?? await embed.readFocusSnapshot(savedMode && owner.conversationId
      ? { conversationId: owner.conversationId, mode: savedMode } : undefined)
    if (!page || !this.active || this.embed !== embed || !this.ownsFocus(owner) || this.focusSending || !current() || signal?.aborted) return null
    const mode = options.composerMode ?? this.resolveGeminiComposerMode(embed, owner.conversationId, page.composerMode)
    if (!mode) return null
    if (owner.conversationId && (page.waiting || page.generating === 'active')) {
      this.bindPendingGeminiHomeBaseline(owner.conversationId)
    }
    const currentModel = page.modelSettings?.model ?? null
    if (page.modelSettings) {
      this.recordObservedGeminiModel(owner, currentModel, mode, true)
      if (currentModel) {
        const label = page.modelSettings.models.find(item => item.value === currentModel)?.label
        this.recordGeminiBaseline(mode, owner.conversationId, currentModel, label)
      }
    }
    const preferred = this.resolveGeminiTargetModel(mode, owner.conversationId)
    if (!preferred) return null
    if (currentModel === preferred.value) return null
    if (options.trigger === 'passive' && currentModel === null) return null
    const toolResultWait = options.trigger === 'result' && page.waiting && page.replyActionDetected === true
    if (page.generating === 'active' || (page.waiting && !toolResultWait) || page.cancelDialog || this.stoppingTask || this.focusRevision ||
      (options.trigger !== 'result' && this.runner.hasInFlightWork()) || embed.getInterceptorStatus().pendingQuestion) return null
    const cooldownKey = this.geminiRestoreCooldownKey(mode, owner.conversationId, preferred.value)
    const cooldown = this.geminiAutoRestoreCooldown.get(cooldownKey)
    const now = Date.now()
    if (cooldown && now < cooldown.until && (cooldown.kind === 'fail' || options.trigger === 'passive')) return null
    this.focusSending = true
    try {
      const result = await this.runFocusModelSettings(embed, { ...owner, kind: 'model', value: preferred.value }, 'auto', {
        previousModel: currentModel, mode, trigger: options.trigger
      })
      if (this.geminiAutoRestoreCooldown.size >= 100) this.geminiAutoRestoreCooldown.clear()
      if (result.outcome === 'ok' && result.settings?.model === preferred.value) {
        this.geminiAutoRestoreCooldown.set(cooldownKey, { until: Date.now() + 15_000, kind: 'ok' })
        return result.settings
      }
      if (result.outcome !== 'cancelled') {
        const waitMs = result.outcome === 'busy' ? 2_000 : 30_000
        this.geminiAutoRestoreCooldown.set(cooldownKey, { until: Date.now() + waitMs, kind: 'fail' })
      }
      return null
    } finally {
      this.focusSending = false
    }
  }

  private async ensureDefaultGeminiGroupTaskMode(
    embed: ChatGptEmbed,
    owner: FocusOwner,
    signal: AbortSignal,
    current: () => boolean,
    getWaitDeadline: () => number | null,
    setWaitDeadline: (deadline: number) => void,
    onWaitingReason?: (reason: string) => void
  ): Promise<{ ok: true } | { ok: false; outcome: FocusSendOutcome }> {
    if (owner.platformId !== 'gemini' || owner.conversationId !== null) return { ok: true }
    if (!current() || signal.aborted) return { ok: false, outcome: 'cancelled' }
    if (this.focusSending || this.focusRevision || this.stoppingTask || this.runner.hasInFlightWork() ||
      embed.getInterceptorStatus().pendingQuestion) {
      return { ok: false, outcome: 'busy' }
    }
    const priorDeadline = getWaitDeadline()
    const deadline = priorDeadline ?? Date.now() + 10_000
    if (priorDeadline === null) setWaitDeadline(deadline)
    const page = await embed.readFocusSnapshot()
    if (!current() || signal.aborted) return { ok: false, outcome: 'cancelled' }
    if (!page) {
      if (Date.now() < deadline) {
        onWaitingReason?.('等待 Gemini 任务模式控件就绪…')
        return { ok: false, outcome: 'busy' }
      }
      if (priorDeadline !== null) onWaitingReason?.('')
      return { ok: true }
    }
    if (embed.needsDefaultGeminiFocusMode(page)) {
      if (this.focusSending || this.focusRevision || this.stoppingTask || this.runner.hasInFlightWork() ||
        embed.getInterceptorStatus().pendingQuestion) {
        return { ok: false, outcome: 'busy' }
      }
      writeFocusDiagnostic(owner, { event: 'composer-mode-request', composerMode: 'task', active: true })
      const outcome = await this.withFocusSending(() => embed.setFocusComposerMode('task', true, true))
      const resolved = current() && !signal.aborted ? outcome : 'cancelled'
      writeFocusDiagnostic(owner, { event: 'composer-mode-outcome', composerMode: 'task', active: true, outcome: resolved })
      if (resolved === 'cancelled') return { ok: false, outcome: 'cancelled' }
      if (resolved === 'busy' || (resolved === 'unavailable' && Date.now() < deadline)) {
        onWaitingReason?.('等待 Gemini 切换到任务模式…')
        return { ok: false, outcome: 'busy' }
      }
      if (priorDeadline !== null) onWaitingReason?.('')
      return { ok: true }
    }
    if (page.composerMode !== 'task' && !embed.hasChosenGeminiFocusHome() && !page.nativeDraft && !page.sendFailure &&
      (!page.ready || page.waiting || page.generating !== 'idle' ||
        !page.composerModes?.some(mode => mode.id === 'task' && !mode.disabled)) &&
      Date.now() < deadline) {
      onWaitingReason?.('等待 Gemini 任务模式控件就绪…')
      return { ok: false, outcome: 'busy' }
    }
    if (priorDeadline !== null) onWaitingReason?.('')
    return { ok: true }
  }

  private async ensureGeminiPreferredModel(
    embed: ChatGptEmbed,
    owner: FocusOwner,
    signal: AbortSignal,
    options?: { fromGroup?: boolean }
  ): Promise<{ ok: true } | { ok: false; outcome: FocusSendOutcome }> {
    if (owner.platformId !== 'gemini') return { ok: true }
    const savedMode = this.savedGeminiComposerMode(owner.conversationId)
    const page = await embed.readFocusSnapshot(savedMode && owner.conversationId
      ? { conversationId: owner.conversationId, mode: savedMode } : undefined)
    if (signal.aborted || !this.ownsFocus(owner)) return { ok: false, outcome: 'cancelled' }
    const mode = this.resolveGeminiComposerMode(embed, owner.conversationId, page?.composerMode)
    if (!mode) return { ok: true }
    const currentModel = page?.modelSettings?.model ?? null
    if (page?.modelSettings) {
      this.recordObservedGeminiModel(owner, currentModel, mode, true)
      if (currentModel) {
        const label = page.modelSettings.models.find(item => item.value === currentModel)?.label
        this.recordGeminiBaseline(mode, owner.conversationId, currentModel, label)
      }
    }
    const preferred = this.resolveGeminiTargetModel(mode, owner.conversationId)
    const rememberHomeBaseline = (model: GeminiPreferredModel | null): void => {
      if (owner.conversationId === null && model && !this.readGeminiPreferredModel(mode)) {
        this.pendingGeminiHomeBaseline = { account: this.accountScope('gemini'), mode, value: model.value, label: model.label, at: Date.now() }
      }
    }
    if (!preferred) return { ok: true }
    if (currentModel === preferred.value) {
      rememberHomeBaseline(preferred)
      return { ok: true }
    }
    // The caller holds `withFocusSending`, so check the interceptor's task state rather than `taskRunning()`.
    const status = embed.getInterceptorStatus()
    const taskBusy = status.taskStartedAt !== null && status.taskFinishedAt === null
    if (this.stoppingTask || this.focusRevision || this.runner.hasInFlightWork() || status.pendingQuestion ||
      (taskBusy && (page?.generating === 'active' || page?.waiting))) {
      return { ok: false, outcome: 'busy' }
    }
    if (options?.fromGroup && (!this.active || !this.window || this.window.isDestroyed() || !this.window.isFocused())) {
      const visibleLabel = page?.modelSettings?.modelLabel
      // A saved label can be the fallback model ID if the menu supplied no label.
      const labelMismatch = visibleLabel && preferred.label !== preferred.value &&
        geminiModelLabelsDiffer(visibleLabel, preferred.label)
      if (currentModel === null && !labelMismatch) {
        console.info('[group] gemini model check skipped: inactive/unfocused view and current model ID unread', {
          sessionId: this.id,
          conversationId: owner.conversationId,
          mode,
          targetModel: preferred.value
        })
        return { ok: true }
      }
      // Background group views cannot use native menu clicks to switch models;
      // record the drift and continue sending with the page's live model.
      writeFocusDiagnostic(owner, {
        event: 'model-setting-outcome', setting: 'model', modelSource: 'auto', modelTrigger: 'send',
        previousModel: currentModel, targetModel: preferred.value, resultModel: currentModel,
        modelLabel: visibleLabel,
        outcome: 'unavailable', reason: 'native-click-window-unfocused', geminiModelMode: mode
      })
      console.info('[group] gemini model switch skipped: sending with live model in inactive/unfocused view', {
        sessionId: this.id,
        conversationId: owner.conversationId,
        mode,
        currentModel,
        modelLabel: visibleLabel ?? null,
        targetModel: preferred.value
      })
      return { ok: true }
    }
    const result = await this.runFocusModelSettings(embed, { ...owner, kind: 'model', value: preferred.value }, 'auto', { previousModel: currentModel, mode, trigger: 'send' })
    if (result.outcome === 'ok' && result.settings?.model === preferred.value) {
      this.geminiAutoRestoreCooldown.set(this.geminiRestoreCooldownKey(mode, owner.conversationId, preferred.value), { until: Date.now() + 15_000, kind: 'ok' })
      rememberHomeBaseline(preferred)
      return { ok: true }
    }
    if (result.outcome === 'cancelled') return { ok: false, outcome: 'cancelled' }
    if (result.outcome === 'busy') return { ok: false, outcome: 'busy' }
    return { ok: false, outcome: 'model-switch-failed' }
  }

  private async runFocusModelSettings(embed: ChatGptEmbed, request: FocusModelSettingsRequest,
    source: 'user' | 'auto', context?: { previousModel?: string | null; mode?: GeminiComposerMode; trigger?: 'send' | 'result' | 'passive' }): Promise<FocusModelSettingsResult> {
    const current = (): boolean => this.active && this.embed === embed && this.ownsFocus(request)
    const isGemini = request.platformId === 'gemini'
    const allowToolWait = context?.trigger === 'result'
    const previousModel = isGemini
      ? (context?.previousModel !== undefined ? context.previousModel : this.observedGeminiModels.get(this.observedGeminiModelKey(request.conversationId)) ?? null)
      : undefined
    const targetModel = isGemini && request.kind === 'model' ? request.value ?? null : undefined
    let mode = isGemini ? context?.mode ?? this.resolveGeminiComposerMode(embed, request.conversationId) : undefined
    writeFocusDiagnostic(request, {
      event: 'model-setting-request', setting: request.kind,
      ...(request.kind === 'model' ? { model: request.value ?? null } : request.kind === 'effort' ? { effort: request.value ?? null } : {}),
      ...(isGemini ? {
        modelSource: source, ...(context?.trigger ? { modelTrigger: context.trigger } : {}),
        previousModel, ...(targetModel !== undefined ? { targetModel } : {}), ...(mode ? { geminiModelMode: mode } : {})
      } : {})
    })
    const result = await embed.updateFocusModelSettings(request, randomUUID(),
      () => current() && !this.stoppingTask && (allowToolWait || !this.runner.hasInFlightWork()),
      allowToolWait ? { allowToolWait: true } : undefined)
    const resolved: FocusModelSettingsResult = current() ? result : { outcome: 'cancelled', settings: null }
    if (isGemini && resolved.outcome === 'ok' && request.kind === 'model' && request.value && resolved.settings?.model === request.value) {
      if (!mode && source === 'user') {
        const savedMode = this.savedGeminiComposerMode(request.conversationId)
        const snapshot = await embed.readFocusSnapshot(savedMode && request.conversationId
          ? { conversationId: request.conversationId, mode: savedMode } : undefined)
        mode = this.resolveGeminiComposerMode(embed, request.conversationId, snapshot?.composerMode)
      }
      if (source === 'user' && mode) {
        this.saveGeminiPreferredModel(mode, request.value, resolved.settings.models.find(option => option.value === request.value)?.label ?? request.value)
        this.geminiAutoRestoreCooldown.clear()
      }
      this.recordObservedGeminiModel(request, resolved.settings.model, mode, false)
    }
    writeFocusDiagnostic(request, {
      event: 'model-setting-outcome', setting: request.kind, outcome: resolved.outcome, reason: resolved.reason,
      ...(resolved.settings ? {
        model: resolved.settings.model,
        modelLabel: resolved.settings.model ? resolved.settings.models.find(item => item.value === resolved.settings!.model)?.label ?? null : null,
        effort: resolved.settings.effort,
        modelCount: resolved.settings.models.length,
        modelOptions: resolved.settings.models.map(item => item.label)
      } : {}),
      ...(isGemini ? {
        modelSource: source, ...(context?.trigger ? { modelTrigger: context.trigger } : {}),
        previousModel, ...(targetModel !== undefined ? { targetModel } : {}),
        resultModel: resolved.settings?.model ?? null, ...(mode ? { geminiModelMode: mode } : {})
      } : {}),
      ...(resolved.diagnostic ?? {})
    })
    return resolved
  }

  async updateFocusModelSettings(request: FocusModelSettingsRequest): Promise<FocusModelSettingsResult> {
    if (!this.active || !this.ownsFocus(request)) return { outcome: 'unavailable', settings: null }
    const rules = this.activePlatform.page.focus?.modelSettings
    if (!rules) return { outcome: 'unavailable', settings: null }
    if (!validFocusModelSettingsRequest(request)) return { outcome: 'invalid', settings: null }
    if (this.focusSending || this.taskRunning() || this.stoppingTask || this.focusRevision ||
        this.runner.hasInFlightWork() || this.embed.getInterceptorStatus().pendingQuestion) return { outcome: 'busy', settings: null }
    const embed = this.embed
    const current = (): boolean => this.active && this.embed === embed && this.ownsFocus(request)
    this.focusSending = true
    try {
      if (request.platformId === 'gemini' && request.kind === 'model') {
        return await this.runFocusModelSettings(embed, request, 'user')
      }
      writeFocusDiagnostic(request, {
        event: 'model-setting-request', setting: request.kind,
        ...(request.kind === 'model' ? { model: request.value ?? null } : request.kind === 'effort' ? { effort: request.value ?? null } : {})
      })
      const result = await embed.updateFocusModelSettings(request, randomUUID(), () => current() && !this.stoppingTask && !this.runner.hasInFlightWork())
      const resolved: FocusModelSettingsResult = current() ? result : { outcome: 'cancelled', settings: null }
      if (request.platformId === 'gemini' && resolved.outcome === 'ok' && resolved.settings?.model) {
        const mode = this.resolveGeminiComposerMode(embed, request.conversationId)
        if (mode) {
          const label = resolved.settings.models.find(option => option.value === resolved.settings!.model)?.label
          this.recordGeminiBaseline(mode, request.conversationId, resolved.settings.model, label)
        }
      }
      writeFocusDiagnostic(request, {
        event: 'model-setting-outcome', setting: request.kind, outcome: resolved.outcome, reason: resolved.reason,
        ...(resolved.settings ? {
          model: resolved.settings.model,
          modelLabel: resolved.settings.model ? resolved.settings.models.find(item => item.value === resolved.settings!.model)?.label ?? null : null,
          effort: resolved.settings.effort,
          modelCount: resolved.settings.models.length,
          modelOptions: resolved.settings.models.map(item => item.label)
        } : {}),
        ...(resolved.diagnostic ?? {})
      })
      return resolved
    } finally { this.focusSending = false }
  }

  async downloadFocusImage(target: unknown): Promise<FocusImageDownloadResult> {
    if (!validFocusImageTarget(target)) return { outcome: 'invalid' }
    if (!this.active || this.activePlatformId !== 'chatgpt') return { outcome: 'unavailable' }
    const embed = this.embed
    const conversationId = embed.getState().conversationId
    if (!conversationId) return { outcome: 'unavailable' }
    if (this.hasModelPageWork()) return { outcome: 'busy' }
    const owner = this.reviewOwner('chatgpt', conversationId)
    const current = (): boolean => this.active && this.ownsFocus(owner) && this.embed === embed
    this.focusSending = true
    try {
      const result = await embed.downloadFocusImage(target, current)
      return current() ? result : { outcome: 'cancelled' }
    } catch { return { outcome: current() ? 'unavailable' : 'cancelled' } }
    finally { this.focusSending = false }
  }

  async previewFocusFile(request: FocusFilePreviewRequest): Promise<FocusFilePreviewResult> {
    if (!this.active || !this.ownsFocus(request) || request.platformId !== 'chatgpt' || !request.conversationId) return { outcome: 'unavailable' }
    if (!validFocusFileLinkTarget(request) || !validFocusFilePreviewToken(request.token)) return { outcome: 'invalid' }
    if (this.focusSending || this.focusRevision) return { outcome: 'busy' }
    const embed = this.embed, ownerKey = focusOwnerKey(request)
    this.focusFileRequest = { token: request.token, ownerKey }; this.focusFileCache = null
    this.focusSending = true
    writeFocusDiagnostic(request, { event: 'file-preview-request', messageId: request.sourceMessageId })
    const current = (): boolean => this.active && this.ownsFocus(request) && this.embed === embed && this.focusFileRequest?.token === request.token
    try {
      const result = await embed.previewFocusFile(request, current, details =>
        writeFocusDiagnostic(request, { event: 'file-preview-page', messageId: request.sourceMessageId, ...details }))
      if (!current()) return { outcome: 'cancelled' }
      writeFocusDiagnostic(request, { event: 'file-preview-outcome', outcome: result.outcome, fileStage: result.fileStage, reason: result.reason, messageId: request.sourceMessageId })
      if (result.outcome !== 'ok' || !result.file) return { outcome: result.outcome, reason: result.reason, fileStage: result.fileStage }
      const file = result.file, extension = file.fileName.split('.').at(-1)?.toLowerCase()
      const kind = extension && ['html', 'htm'].includes(extension) ? 'html' :
        extension && ['txt', 'md', 'json', 'csv', 'sql', 'js', 'ts', 'css', 'xml', 'log', 'yaml', 'yml'].includes(extension) ? 'text' : 'unsupported'
      this.focusFileCache = { token: request.token, ownerKey, file }
      return { outcome: 'ok', preview: { token: request.token, fileName: file.fileName, sizeBytes: file.bytes.length,
        kind, text: kind === 'unsupported' ? '' : file.bytes.toString('utf8').replace(/^\uFEFF/, '') } }
    } catch {
      writeFocusDiagnostic(request, { event: 'file-preview-outcome', outcome: 'unavailable', messageId: request.sourceMessageId })
      return { outcome: current() ? 'unavailable' : 'cancelled', reason: 'file-unavailable' }
    } finally { this.focusSending = false }
  }

  releaseFocusFilePreview(owner: FocusFilePreviewHandle): void {
    if (!validFocusFilePreviewToken(owner.token)) return
    const key = focusOwnerKey(owner)
    if (this.focusFileRequest?.token === owner.token && this.focusFileRequest.ownerKey === key) this.focusFileRequest = null
    if (this.focusFileCache?.token === owner.token && this.focusFileCache.ownerKey === key) this.focusFileCache = null
  }

  async saveFocusFilePreview(owner: FocusFilePreviewHandle): Promise<FocusSendOutcome> {
    const cache = this.focusFileCache
    const current = (): boolean => this.active && this.ownsFocus(owner) && validFocusFilePreviewToken(owner.token)
      && this.focusFileCache === cache && !!cache && cache.token === owner.token && cache.ownerKey === focusOwnerKey(owner)
    if (!cache || !current()) return 'unavailable'
    try {
      const options = { title: '下载文件', defaultPath: cache.file.fileName }
      const window = this.window
      const result = window && !window.isDestroyed() ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return 'cancelled'
      if (!current()) return 'cancelled'
      await writeFile(result.filePath, cache.file.bytes)
      writeFocusDiagnostic(owner, { event: 'file-preview-saved', outcome: 'ok' })
      return 'ok'
    } catch { return 'unavailable' }
  }

  async openFocusFileLink(request: FocusFileLinkRequest): Promise<FocusSendOutcome> {
    if (!this.ownsFocus(request) || request.platformId !== 'chatgpt' || !request.conversationId) return 'unavailable'
    if (!validFocusFileLinkTarget(request)) return 'invalid'
    if (this.focusSending || this.focusRevision) return 'busy'
    const embed = this.embed
    this.focusSending = true
    try {
      const result = await embed.openFocusFileLink(request, () => this.ownsFocus(request) && this.embed === embed)
      return this.ownsFocus(request) && this.embed === embed ? result : 'cancelled'
    } finally { this.focusSending = false }
  }

  async readFocusCitation(request: FocusCitationRequest): Promise<FocusCitationResult> {
    if (!this.ownsFocus(request) || request.platformId !== 'chatgpt' || !request.conversationId || !validFocusCitationTarget(request)) {
      return { outcome: 'unavailable', sources: [] }
    }
    if (this.focusSending || this.focusRevision) return { outcome: 'busy', sources: [] }
    const embed = this.embed
    this.focusSending = true
    try {
      const result = await embed.readFocusCitation(request, randomUUID(), () => this.ownsFocus(request) && this.embed === embed)
      return this.ownsFocus(request) && this.embed === embed ? result : { outcome: 'cancelled', sources: [] }
    } finally { this.focusSending = false }
  }

  async openFocusCitationSource(request: FocusCitationOpenRequest): Promise<FocusCitationResult['outcome']> {
    if (!this.active || !this.ownsFocus(request) || request.platformId !== 'chatgpt' || !request.conversationId ||
      !validFocusCitationTarget(request) || !validFocusCitationSourceTarget(request.source)) return 'unavailable'
    if (this.focusSending || this.focusRevision) return 'busy'
    const embed = this.embed
    const current = (): boolean => this.active && this.ownsFocus(request) && this.embed === embed
    this.focusSending = true
    writeFocusDiagnostic(request, { event: 'citation-open-request', messageId: request.sourceMessageId, sourceIndex: request.source.index })
    try {
      const result = await embed.openFocusCitationSource(request, randomUUID(), current, details =>
        writeFocusDiagnostic(request, { event: 'citation-open-page', messageId: request.sourceMessageId, sourceIndex: request.source.index, ...details }))
      const outcome = current() ? result : 'cancelled'
      writeFocusDiagnostic(request, { event: 'citation-open-outcome', messageId: request.sourceMessageId, sourceIndex: request.source.index, outcome })
      return outcome
    } catch { return current() ? 'unavailable' : 'cancelled' }
    finally { this.focusSending = false }
  }

  private async performActOnFocusUi(request: FocusUiRequest): Promise<FocusSendOutcome> {
    if (!this.ownsFocus(request) || request.platformId !== 'chatgpt' || !request.conversationId) return 'unavailable'
    if (!validFocusUiAction(request)) return 'invalid'
    const status = this.embed.getInterceptorStatus()
    writeFocusDiagnostic(request, { event: 'smart-ui-request', action: request.kind,
      taskOpen: status.taskStartedAt !== null && status.taskFinishedAt === null })
    // An open task also covers a settled prose answer asking the user to choose.
    // Let the page check generation/drafts; only actual work owns this main-process lock.
    const busyReason = this.focusSending ? 'send-in-progress' : this.focusRevision ? 'edit-in-progress' :
      this.runner.hasInFlightWork() ? 'command-in-flight' : status.pendingQuestion ? 'question-pending' : null
    if (busyReason) {
      writeFocusDiagnostic(request, { event: 'smart-ui-outcome', action: request.kind, outcome: 'busy', stage: 'prepare', reason: busyReason })
      return 'busy'
    }
    if (request.conversationId.startsWith('dot:')) {
      if (request.kind !== 'choose' || !this.embed.isDotPage()) return 'unavailable'
      const embed = this.embed
      const userText = this.focusChat.pendingDotChoiceText(request.conversationId)
      this.focusSending = true
      try {
        return await embed.actOnFocusUi({ ...request, token: randomUUID() }, details =>
          writeFocusDiagnostic(request, { ...details, event: 'smart-ui-page', action: request.kind }), userText ? {
          userText,
          register: submissionId => {
            if (!this.ownsFocus(request) || this.embed !== embed || this.taskEnded || this.stoppingTask ||
              this.runner.getAutomation().paused || this.options.desktopCoordinator?.getState().humanControl ||
              taskPausedByInput(this.taskCoordinator.latest(request.platformId))) return undefined
            const platform = request.platformId
            const previous = this.lastSubmissions.get(platform)
            this.lastSubmissions.set(platform, submissionId)
            return () => {
              if (this.lastSubmissions.get(platform) !== submissionId) return
              if (previous) this.lastSubmissions.set(platform, previous)
              else this.lastSubmissions.delete(platform)
            }
          }
        } : undefined)
      } finally { this.focusSending = false }
    }
    const hidden = new Set(this.focusChat.hiddenMessageIds(request.platformId, request.conversationId))
    const messages = this.options.store.listConversationMessages(request.conversationId).filter(message => !hidden.has(message.id))
    const index = messages.findIndex(message => message.role === 'assistant' && message.sourceMessageId === request.sourceMessageId)
    const turns = this.focusChat.turns(request.platformId, request.conversationId)
    const turnIndex = turns.findIndex(turn => turn.segments.some(segment => segment.sourceMessageId === request.sourceMessageId))
    if (index < 0) {
      writeFocusDiagnostic(request, { event: 'smart-ui-outcome', action: request.kind, outcome: 'unavailable', stage: 'locate', reason: 'component-missing' })
      return 'unavailable'
    }
    const token = randomUUID()
    // A native action on an older card branches from that assistant. Retain its turn,
    // archive only subsequent turns/rows, and commit that change only after a real send.
    const revision = { token, platformId: request.platformId, conversationId: request.conversationId,
      turnIds: (turnIndex >= 0 ? turns.slice(turnIndex + 1) : turns.filter(turn => turn.createdAt > messages[index].createdAt)).map(turn => turn.id),
      messageIds: messages.slice(index + 1).map(message => message.id), acknowledged: false }
    this.focusSending = true
    if (request.kind === 'submit') this.focusRevision = revision
    try {
      const result = await this.embed.actOnFocusUi({ ...request, token }, details => writeFocusDiagnostic(request, { ...details, event: 'smart-ui-page', action: request.kind }))
      const outcome = result === 'ok' && request.kind === 'submit' && !revision.acknowledged ? 'stuck' : result
      writeFocusDiagnostic(request, { event: 'smart-ui-outcome', action: request.kind, outcome })
      return outcome
    } finally {
      if (this.focusRevision === revision) this.focusRevision = null
      this.focusSending = false
    }
  }

  async actOnFocusUi(request: FocusUiRequest): Promise<FocusSendOutcome> {
    if (!this.ownsFocus(request)) return 'unavailable'
    if (!validFocusUiAction(request)) return 'invalid'
    const key = `focus-ui:${this.id}:${request.platformId}:${request.conversationId}:${request.sourceMessageId}:${request.signature}:${request.kind}:${JSON.stringify(request.selectedValues ?? [request.selectedValue])}:${request.groupIndex ?? 0}:${request.optionValue ?? ''}:${request.buttonIndex ?? ''}`
    return this.queueSend<FocusSendOutcome>({ kind: 'user', owner: request, sourceId: key.slice(-128), text: request.kind,
      // Reported to the user at once, like retryFocusSend: never spin on local locks inside the lane.
      execute: () => this.performActOnFocusUi(request), retryable: () => false,
      describeFailure: () => '交互卡片的提交结果未确认，请先核对原始对话，再决定是否跳过队首消息。',
      cancelled: () => 'cancelled', dedupeKey: key
    }).completion
  }

  private async performEditFocusMessage(request: FocusEditRequest): Promise<FocusSendOutcome> {
    if (!this.ownsFocus(request) || request.platformId !== 'chatgpt' || !request.conversationId) return 'unavailable'
    if (typeof request.text !== 'string' || !request.text.trim() || request.text.length > 20000 ||
      typeof request.messageId !== 'string' || request.messageId.length > 512) return 'invalid'
    if (this.taskRunning() || this.focusRevision) return 'busy'
    const hidden = new Set(this.focusChat.hiddenMessageIds(request.platformId, request.conversationId))
    const messages = this.options.store.listConversationMessages(request.conversationId).filter(message => !hidden.has(message.id))
    const index = messages.findIndex(message => message.id === request.messageId && message.role === 'user')
    if (index < 0) return 'unavailable'
    const message = messages[index]
    const turns = this.focusChat.turns(request.platformId, request.conversationId)
    const turnIndex = turns.findIndex(turn => turn.userMessageId === message.id)
    const turn = turns[turnIndex]
    // Attachments were not part of the measured edit interaction; retain them untouched.
    if (message.attachments.length || turn?.userAttachments?.length) return 'unavailable'
    const nextUserIndex = messages.findIndex((item, offset) => offset > index && item.role === 'user')
    const replyMessageId = turn?.segments.find(segment => segment.sourceMessageId)?.sourceMessageId || turn?.executionIds[0] ||
      messages.slice(index + 1, nextUserIndex < 0 ? undefined : nextUserIndex)
        .find(item => item.role === 'assistant' && item.sourceMessageId)?.sourceMessageId || null
    const revision = { token: randomUUID(), platformId: request.platformId, conversationId: request.conversationId,
      turnIds: (turnIndex >= 0 ? turns.slice(turnIndex) : turns.filter(item => item.createdAt >= message.createdAt)).map(item => item.id),
      messageIds: messages.slice(index).map(item => item.id), acknowledged: false }
    this.focusSending = true
    this.focusRevision = revision
    writeFocusDiagnostic(request, { event: 'edit-request', messageId: request.messageId, inputLength: request.text.length })
    try {
      const result = await this.embed.editFocusUser({ token: revision.token, originalText: turn?.userText ?? message.content,
        text: request.text, replyMessageId }, details => writeFocusDiagnostic(request, { ...details, event: 'edit-page' }))
      const outcome = result === 'ok' && !revision.acknowledged ? 'stuck' : result
      if (result === 'ok' && !revision.acknowledged) writeFocusDiagnostic(request, { event: 'edit-page', stage: 'confirm', reason: 'ack-missing' })
      writeFocusDiagnostic(request, { event: 'edit-outcome', outcome })
      return outcome
    } catch {
      writeFocusDiagnostic(request, { event: 'edit-outcome', outcome: 'stuck' })
      return 'stuck'
    } finally {
      if (this.focusRevision === revision) this.focusRevision = null
      this.focusSending = false
    }
  }

  async editFocusMessage(request: FocusEditRequest): Promise<FocusSendOutcome> {
    if (this.conversationReview?.protected(request)) return 'unavailable'
    if (!this.ownsFocus(request)) return 'unavailable'
    const key = `focus-edit:${this.id}:${request.platformId}:${request.conversationId}:${request.messageId}:${request.text}`
    return this.queueSend<FocusSendOutcome>({ kind: 'user', owner: request, sourceId: request.messageId, text: request.text,
      // Reported to the user at once: 'busy' here can come from a running task whose results are queued behind this edit.
      execute: () => this.performEditFocusMessage(request), retryable: () => false,
      describeFailure: () => '编辑并重发的结果未确认，请先核对原始对话，再决定是否跳过队首消息。',
      cancelled: () => 'cancelled', dedupeKey: key
    }).completion
  }

  endTask(detail?: string): Promise<InterceptorStatus> { return this.stopAutomation('user-ended', false, detail) }

  /**
   * The user's own input paused computer use. The task stays as it is; the user's next message continues it.
   * Native watch identity is checked again against the live goal; old activity cannot pause a replacement.
   */
  async pauseForUserInput(owner: DesktopOwner): Promise<void> {
    if (this.disposed || !this.active || owner.sessionId !== this.id || owner.platformId !== this.activePlatformId ||
      owner.machineId !== this.options.localMachineId || !this.taskCoordinator.owns(owner) ||
      this.embeds.get(owner.platformId)?.embed?.getState().conversationId !== owner.conversationId) return
    // Ending the page task resets its prompt boundary, so the next message re-sends the tool prompt; while the
    // task is paused that prompt says so (toolPrompt), and the task-state change refreshes it.
    await this.stopAutomation('input-paused', false)
  }

  interruptComputerUse(): Promise<void> {
    if (this.computerUseStop) return this.computerUseStop
    const targets = [...this.embeds].flatMap(([platformId, entry]) => {
      const task = this.taskCoordinator.current(platformId)
      const step = task?.progress?.currentStep
      const stepTool = step?.tool ?? (step?.action === 'command' || step?.action === 'read_files' ? step.action : 'computer')
      const activeComputerStep = !!task && task.status === 'recorded' && !!step && stepTool === 'computer' && step.status !== 'delivered'
      const hasPendingComputer = this.pendingTaskComputer?.platformId === platformId
      if (task && hasPendingComputer) {
        this.pendingTaskComputer = null
        this.taskCoordinator.invalidateComputerStepToken(platformId, task.id, task.generation)
      }
      return task && (activeComputerStep || hasPendingComputer) ? [{ platformId, embed: entry.embed }] : []
    })
    if (!targets.length) { this.refreshComputerUseCapabilities(); return Promise.resolve() }
    for (const target of targets) {
      this.stopAutonomousTask(target.platformId, 'stopped', 'global-emergency')
      target.embed?.completeTask()
    }
    this.taskProgression.cancel()
    this.refreshComputerUseCapabilities()
    const stopping = Promise.allSettled(targets.flatMap(target => target.embed ? [target.embed.endTask()] : []))
      .then(results => {
        if (results.some(result => result.status === 'rejected' || result.value && typeof result.value === 'object' &&
          'stopRequestAcknowledged' in result.value && result.value.stopRequestAcknowledged === false)) {
          throw new Error('Computer Use 页面停止请求未全部确认。')
        }
      })
    const tracked = stopping.finally(() => { if (this.computerUseStop === tracked) this.computerUseStop = null })
    this.computerUseStop = tracked
    return tracked
  }
  isComputerUseDraining(): boolean { return this.computerUseStop !== null }
  releaseEmergencyStop(): void {
    this.refreshComputerUseCapabilities()
  }
  private stopAutomation(reason: TaskStopReason, allPlatforms: boolean, detail?: string): Promise<InterceptorStatus> {
    this.conversationReview?.stop()
    this.remoteRipgrepSend?.controller.abort()
    this.mailNotifications?.cancel()
    this.toolPromptReads?.cancel(); this.scheduledTaskTools?.cancel()
    this.taskEnded = true
    this.interruptGroupTurn(this.activeEmbed())
    this.scheduledSendAbort?.abort()
    this.focusUploadAbort?.abort(); this.legacyToolSend?.abort.abort()
    this.taskRecoverySend = null; this.pendingTaskCommand = null; this.pendingTaskComputer = null; this.pendingTaskReply = null
    this.deferredCommands.clear()
    if (this.stoppingTask && !allPlatforms) {
      if (reason !== 'input-paused') this.stopAutonomousTask(this.activePlatformId, 'stopped', reason)
      return this.stoppingTask
    }
    const previousStop = this.stoppingTask, selected = this.embeds.get(this.activePlatformId)?.embed
    const failures: unknown[] = [], operations: Promise<unknown>[] = previousStop ? [previousStop] : []
    const attempt = (operation: () => void): void => { try { operation() } catch (error) { failures.push(error) } }
    for (const [platformId] of this.embeds) if (allPlatforms || platformId === this.activePlatformId)
      attempt(() => this.stopAutonomousTask(platformId, 'stopped', reason))
    attempt(() => this.taskProgression.cancel())
    attempt(() => this.taskBackgroundWait.reconcile())
    // Dispatch every executor/page cancellation before notification journaling can fail.
    if (!previousStop) try { operations.push(this.runner.endTask(detail)) } catch (error) { operations.push(Promise.reject(error)) }
    for (const [platformId, entry] of this.embeds) {
      if (!allPlatforms && platformId !== this.activePlatformId) continue
      if (entry.embed && (!previousStop || platformId !== this.activePlatformId)) {
        try { operations.push(entry.embed.endTask()) } catch (error) { operations.push(Promise.reject(error)) }
      }
      const conversationId = entry.embed?.getState().conversationId ?? entry.conversationId
      if (conversationId) {
        attempt(() => this.backgroundTaskResults.cancel({ platformId, conversationId }))
        attempt(() => this.backgroundTasks.cancelNotifications({ platformId, conversationId }))
      }
      attempt(() => { const turnId = this.focusChat.currentTurnId(platformId); if (turnId) this.focusChat.stop(platformId, turnId) })
    }
    if (allPlatforms) { attempt(() => this.backgroundTaskResults.cancelAll()); attempt(() => this.backgroundTasks.cancelAllNotifications()) }
    attempt(() => this.options.desktopCoordinator?.releaseSession(this.id))
    const stopping = Promise.allSettled(operations).then(results => {
      if (failures.length || results.some(r => r.status === 'rejected' || r.status === 'fulfilled' && r.value && typeof r.value === 'object' && 'stopRequestAcknowledged' in r.value && r.value.stopRequestAcknowledged === false))
        throw new Error('部分停止请求未确认，已撤销后续自动执行；请查看实际页面与终端状态。')
      return selected?.getInterceptorStatus() ?? this.embed.getInterceptorStatus()
    }).finally(() => {
      if (this.stoppingTask === stopping) this.stoppingTask = null
    })
    this.stoppingTask = stopping
    return stopping
  }

  private handleDetectedCommand(command: ParsedAction): void {
    try {
      if (this.routeTaskCommand(command)) return
    } catch (error) {
      this.traceCommand(this.activePlatform, {
        event: 'error', reason: 'exception', messageId: command.messageId,
        errorType: error instanceof Error ? error.name : 'Other'
      })
      throw error
    }

    // New chats navigate from '/' to /c/<id> asynchronously. A fast assistant
    // reply can therefore be detected before getState() exposes its conversation
    // id. Keep the command by message id and associate it when onConversation has
    // persisted the new chat, rather than losing it permanently.
    this.deferredCommands.set(command.messageId, command)
    this.traceCommand(this.activePlatform, {
      event: 'deferred', reason: 'missing-conversation', messageId: command.messageId,
      waiting: this.deferredCommands.size
    })
    /*
     * A deferred command is in limbo, and until now it was in limbo silently â€” if the
     * conversation id never arrives, it is simply never heard from again.
     */
    console.info(
      `[session] command DEFERRED until a conversation id exists ` +
        `${JSON.stringify({ messageId: command.messageId, waiting: this.deferredCommands.size })}`
    )
  }

  private taskToolMachine(platformId: string): TaskMachine {
    const task = this.taskCoordinator.current(platformId)
    return { id: this.options.localMachineId, label: task?.machine.label ?? '本机', platform: process.platform, arch: process.arch,
      connection: 'local', workingDirectory: this.runner?.getLocalWorkingDirectory() || this.environment.workingDirectory || this.lastPersistedLocalCwd }
  }

  private taskToolCurrent(context: TaskToolContext): boolean {
    const capability = this.getComputerUseCapability(context.platformId, true)
    return !this.disposed && !this.taskEnded && (this.active || this.canRunConversationInBackground(context.platformId)) && this.activePlatformId === context.platformId && context.sessionId === this.id &&
      (context.tool !== 'read_files' || this.toolPreferences(context.platformId).fileReadingEnabled) &&
      this.embeds.get(context.platformId)?.embed?.getState().conversationId === context.conversationId &&
      capability.scopeSupported && capability.computerUseEnabled && capability.context.connection === 'local' &&
      !this.taskCoordinator.waitingForUser(context.platformId) && context.machine.id === this.options.localMachineId && context.machine.platform === process.platform && context.machine.arch === process.arch && this.taskCoordinator.ownsToolStep(context)
  }

  /** A tagged reply is never downgraded to an unowned command when its task is stale or busy; only one no task ever owned. */
  private routeTaskCommand(command: ParsedAction, conversationIdOverride?: string): boolean {
    if (this.conversationReview?.protected(this.reviewOwner(this.activePlatformId, conversationIdOverride ?? this.embed.getState().conversationId))) return true
    const trace = (event: 'skipped' | 'deferred', reason: NonNullable<CommandDiagnostic['reason']>): true => {
      const task = this.taskCoordinator.current(this.activePlatformId)
      this.traceCommand(this.activePlatform, { event, reason, messageId: command.messageId,
        ownerConversationId: task?.conversationId, taskSourcePresent: Boolean(command.taskSource),
        taskPhase: task?.progress?.phase, taskDelivery: task?.progress?.currentStep?.delivery })
      return true
    }
    if (this.taskEnded) return trace('skipped', 'task-ended')
    if (this.taskCoordinator.waitingForUser(this.activePlatformId)) return trace('skipped', 'waiting-user')
    const preferences = this.toolPreferences(this.activePlatformId, conversationIdOverride ?? this.embeds.get(this.activePlatformId)?.conversationId ?? null)
    if ('type' in command ? !preferences.fileReadingEnabled || !this.anyTerminalSupportsFiles() : command.background === true && !preferences.backgroundTasksEnabled) return trace('skipped', 'tool-disabled')
    if (!command.taskSource) return this.runner.handleDetected(command, conversationIdOverride)
    if (typeof command.messageId !== 'string' || !command.messageId.trim() || command.messageId.length > 512) return trace('skipped', 'invalid-message-id')
    const platformId = this.activePlatformId, entry = this.embeds.get(platformId), source = command.taskSource
    const capability = this.getComputerUseCapability(platformId, true)
    if (!command.live || this.disposed || (!this.active && !this.canRunConversationInBackground(platformId)) || !supportsComputerUsePlatform(platformId) || !entry?.embed || !capability.scopeSupported || !capability.computerUseEnabled) return trace('skipped', 'task-context-unavailable')
    const conversationId = entry.embed.conversationIdAtPath(source.pagePath)
    let task = this.taskCoordinator.current(platformId)
    // Sent from a remote terminal, then switched back to local: no task owns this reply, so it is an
    // ordinary command. A finished, stopped or superseded task keeps its record and stays rejected.
    if (!task && this.taskCoordinator.neverTracked(platformId, source.sourceSubmissionId)) {
      this.traceCommand(this.activePlatform, { event: 'received', reason: 'task-source-untracked', messageId: command.messageId, taskSourcePresent: true })
      return this.runner.handleDetected(command, conversationIdOverride)
    }
    if (!task) return trace('skipped', 'task-missing')
    if (task.sourceSubmissionId !== source.sourceSubmissionId) return trace('skipped', 'task-source-mismatch')
    if (!conversationId || entry.embed.getState().conversationId !== conversationId) return trace('skipped', 'task-conversation-mismatch')
    if (task.conversationId === null && entry.conversationId === null) task = this.syncAutonomousTask(platformId, conversationId)?.task ?? null
    if (!task || task.conversationId !== conversationId || entry.conversationId !== null && entry.conversationId !== conversationId) return trace('skipped', 'task-conversation-mismatch')
    const lease: TaskLease = { sessionId: this.id, platformId, conversationId, taskId: task.id, generation: task.generation }
    if (task.progress?.handledMessageIds.includes(command.messageId) || this.options.store.getExecution(command.messageId.trim())) return trace('skipped', 'duplicate')
    if (['waiting-tool', 'executing-tool', 'waiting-delivery'].includes(task.progress?.phase ?? '') ||
      task.progress?.currentStep?.delivery === 'sending' || this.backgroundTaskResults.isSending) {
      if (this.pendingTaskCommand || this.pendingTaskComputer) return trace('skipped', 'pending-task-command')
      this.pendingTaskCommand = { command: structuredClone(command), lease }
      return trace('deferred', 'waiting-task-result')
    }
    if (!this.embed.getInterceptorStatus().enabled) return trace('skipped', 'interceptor-disabled')
    try {
      const context = this.taskCoordinator.reserveToolStep(lease, command.messageId, 'type' in command ? 'read_files' : 'command', this.taskToolMachine(platformId))
      if (context) this.runner.handleDetected(command, conversationId, context)
      else return trace('skipped', 'task-step-unavailable')
    } catch (error) {
      this.traceCommand(this.activePlatform, { event: 'error', reason: 'exception', messageId: command.messageId,
        errorType: error instanceof Error ? error.name : 'Other' })
      this.taskCoordinator.fail(platformId, conversationId)
    }
    return true
  }

  private flushTaskTools(): void {
    if (this.disposed) { this.pendingTaskCommand = null; this.pendingTaskComputer = null; this.pendingTaskReply = null; return }
    if (this.pendingTaskCommand && !this.taskCoordinator.owns(this.pendingTaskCommand.lease)) this.pendingTaskCommand = null
    if (this.pendingTaskComputer && !this.taskCoordinator.owns(this.pendingTaskComputer)) this.pendingTaskComputer = null
    if (this.pendingTaskReply && !this.taskCoordinator.owns(this.pendingTaskReply.lease)) this.pendingTaskReply = null
    const task = this.taskCoordinator.current(this.activePlatformId)
    if ((!this.active && !this.canRunConversationInBackground()) || !task?.progress || !['waiting-model', 'responded'].includes(task.progress.phase) || this.runner?.hasInFlightWork() || this.backgroundTaskResults.isSending) return
    const command = this.pendingTaskCommand, computer = this.pendingTaskComputer
    if (computer && (!this.active || !computer.result && !this.getComputerUseCapability(computer.platformId).available)) return
    this.pendingTaskCommand = null; this.pendingTaskComputer = null
    const reply = this.pendingTaskReply; this.pendingTaskReply = null
    if (reply) this.noteAutonomousReply(reply.lease.platformId, reply.messageId, reply.kind)
    if (command) {
      this.traceCommand(this.activePlatform, { event: 'deferred-flush', reason: 'waiting-task-result',
        messageId: command.command.messageId, ownerConversationId: command.lease.conversationId,
        taskPhase: task.progress.phase, taskDelivery: task.progress.currentStep?.delivery })
      this.routeTaskCommand(command.command)
    }
    else if (computer) this.advanceComputerUse(computer)
  }

  private traceCommand(platform: ChatPlatform, details: CommandDiagnostic): void {
    try {
      const entry = this.embeds.get(platform.id)
      const state = entry?.embed?.getState()
      writeCommandDiagnostic(platform.id, details, {
        sessionId: this.id, conversationId: state?.conversationId ?? null,
        appVersion: app.getVersion(), pageUrl: state?.url ?? entry?.url ?? ''
      })
    } catch { /* Diagnostics must never interrupt the command loop. */ }
  }

  private fileReadContext(): FileReadContext {
    if (!this.targetAvailableForExecution()) throw new Error('请先定位本机目录或连接原远程终端。')
    if (this.web2term) throw new Error('web2term 当前支持终端命令，read_files 文件传输尚未接入。请使用终端命令读取远端文件。')
    if (!fileReadingPlatform(this.activePlatform.id)) throw new Error('当前平台尚未适配 read_files。')
    const ssh = this.ssh.getState()
    if (ssh.attached) {
      const endpoint = this.portableSshReconnectEndpoint()
      if (this.options.portable && !endpoint) throw new Error('未能确认原 SSH 连接，请重新连接后读取。')
      return { scope: 'ssh', hostId: ssh.hostId ?? '', cwd: this.remoteShell?.cwd || this.sshCwd, ...(endpoint ? { endpoint } : {}) }
    }
    return { scope: 'local', hostId: '', cwd: this.options.portable ? this.runner.getLocalWorkingDirectory() : this.runner.getTerminalState().cwd || homedir() }
  }

  getComputerUseCapability(platformId = this.activePlatformId, ignoreEmergencyStop = false): ComputerUseCapability {
    const connection = this.web2term ? 'web2term'
      : this.remoteShell || this.ssh?.getState().attached || (!this.ssh && this.options.initialSshAttached) ? 'ssh' : 'local'
    const gemini = platformId === 'gemini' ? this.embeds.get(platformId) : undefined
    const liveMode = gemini?.embed?.liveGeminiComposerMode()
    const savedMode = !liveMode && gemini?.conversationId
      ? this.options.store.getSetting(geminiComposerModeKey(this.accountScope(platformId), gemini.conversationId)) : undefined
    const mode = gemini ? liveMode ?? (validGeminiComposerMode(savedMode) ? savedMode : undefined) : undefined
    const capability = resolveComputerUseCapability(this.toolPreferences(platformId), {
      sessionId: this.id, platformId, hostPlatform: process.platform, hostArch: process.arch, connection,
      ...(mode ? { geminiComposerMode: mode } : {})
    }, this.computerUseTool.definitions(), this.options.windowsHelper?.getState())
    if (this.options.portable && connection === 'local' && this.portableDirectoryNeedsLocation()) {
      return { ...capability, scopeSupported: false, enabled: false, available: false, desktopControlEnabled: false,
        actions: [], actionDefinitions: [], message: '请先定位此对话的本机目录。' }
    }
    return !ignoreEmergencyStop && this.options.computerUseBlocked?.() ? { ...capability, enabled: false, desktopControlEnabled: false, available: false, actions: [], actionDefinitions: [], reason: 'emergency-stopped', message: '全局急停已中断 Computer Use；解除急停后可开始新的桌面操作。' } : capability
  }

  /** Low-level executor. Live page/protocol adapters use advanceComputerUse for ownership and delivery. */
  invokeComputerUseTool(call: ComputerUseToolCall, signal?: AbortSignal): Promise<ComputerUseToolResult> {
    return this.computerUseTool.invoke(call, {
      capability: () => this.getComputerUseCapability(),
      isCurrent: () => !this.disposed && this.active,
      signal
    })
  }

  /** Internal, owned live requests only. The raw page parser/protocol adapters are separate. */
  advanceComputerUse(request: ComputerUseStepRequest): StepAcceptance {
    if (this.disposed || this.taskEnded || this.options.computerUseBlocked?.() || request.sessionId !== this.id || request.platformId !== this.activePlatformId) return 'inactive'
    const capability = this.getComputerUseCapability(request.platformId)
    if (!this.active) {
      if (!capability.scopeSupported || !capability.computerUseEnabled || !this.taskCoordinator.owns(request)) return 'inactive'
      if (this.pendingTaskComputer?.sourceMessageId === request.sourceMessageId) return 'duplicate'
      if (this.pendingTaskCommand || this.pendingTaskComputer) return 'busy'
      // A hidden conversation may ask to enter desktop mode after a terminal step.
      // Retain the owned request, but never admit desktop execution until selected.
      this.pendingTaskComputer = structuredClone(request)
      this.runner.refreshTerminal('电脑操作请求已保留，切回原对话后继续。')
      this.options.onSummaryChanged?.()
      return 'deferred'
    }
    if (request.result ? !capability.scopeSupported || !capability.computerUseEnabled : !capability.available) return 'inactive'
    const step = this.taskCoordinator.current(request.platformId)?.progress?.currentStep
    if (this.taskCoordinator.owns(request) && (this.backgroundTaskResults.isSending || step?.tool && step.tool !== 'computer' && step.delivery === 'sending')) {
      if (this.pendingTaskComputer?.sourceMessageId === request.sourceMessageId) return 'duplicate'
      if (this.pendingTaskCommand || this.pendingTaskComputer) return 'busy'
      this.pendingTaskComputer = structuredClone(request)
      return 'deferred'
    }
    return this.taskProgression.enqueue(request)
  }

  /** Page output is always re-parsed here; its claimed validity never authorizes dispatch. */
  private receiveComputerUseRequest(platformId: string, request: ComputerUsePageRequest): boolean {
    if (this.disposed || this.options.computerUseBlocked?.() || !supportsComputerUsePlatform(platformId) || this.activePlatformId !== platformId) return false
    const capability = this.getComputerUseCapability(platformId)
    if (!capability.scopeSupported || !capability.computerUseEnabled) return false
    const entry = this.embeds.get(platformId)
    let task = this.taskCoordinator.current(platformId)
    if (!entry?.embed || !task || task.sourceSubmissionId !== request.sourceSubmissionId) return false
    if (request.pageEpoch !== undefined && request.pageEpoch !== entry.embed.getComputerUsePageEpoch()) return false
    const conversationId = entry.embed.conversationIdAtPath(request.pagePath)
    if (!conversationId || entry.embed.getState().conversationId !== conversationId) return false
    // A first reply can beat the SPA's conversation notification. Bind the existing
    // confirmed goal once; do not restore a different conversation from a page event.
    if (task.conversationId === null && entry.conversationId === null) {
      task = this.syncAutonomousTask(platformId, conversationId)?.task ?? null
    }
    if (!task || task.conversationId !== conversationId || (entry.conversationId !== null && entry.conversationId !== conversationId)) return false
    try {
      const lease = { sessionId: this.id, platformId, conversationId, taskId: task.id, generation: task.generation }
      const checked = computerUseProtocol.check(request.rawJson, capability.actionDefinitions)
      if (this.taskCoordinator.hasComputerStep(lease, request.messageId, checked.stepToken)) return true
      let issue: ComputerUseProtocolError | null = checked.ok ? null : checked.error
      if (request.outcome === 'invalid') issue = { code: request.issue === 'oversized-request' ? 'limit_exceeded'
        : request.issue === 'ambiguous-request' ? 'ambiguous_request' : 'invalid_json',
        message: '本轮 computer 请求不完整、超出上限或包含多个请求，请按当前工具说明修正为单个完整 JSON。', field: '', offset: 0 }
      if (!issue && checked.ok && !this.taskCoordinator.isComputerStepToken(lease, checked.stepToken, true)) {
        issue = { code: 'stale_step_token', message: '该步骤令牌已失效或不属于当前任务，请使用返回的 next_step_token。', field: 'step_token', offset: 0 }
      }
      const common = { ...lease, sourceMessageId: request.messageId, stepToken: checked.stepToken, receipt: request }
      let accepted: StepAcceptance
      if (issue || !capability.available) {
        // complete_task stays registered while the helper is down, so "available" alone cannot tell
        // a missing helper from a misspelled action. Name the helper state instead of "not registered".
        const helperDown = !!capability.helper && capability.helper.phase !== 'ready'
        const unavailable = (!capability.available || helperDown) && (!issue || issue.code === 'unknown_action')
        const reason = capability.available && helperDown
          ? `Windows helper 当前不可用（${capability.helper!.message}），桌面动作暂时无法执行；helper 恢复后先用 observe 核对实际状态。`
          : capability.message
        const result: ComputerUseToolResult = { type: 'computer_result', version: 1,
          action: checked.ok ? checked.call.action : checked.action, ok: false, execution: 'not_executed',
          code: unavailable ? 'unavailable' : issue!.code,
          message: unavailable ? reason + ' 本次未执行，请使用当前实际可用的工具。' : issue!.message + ' 本次未执行桌面动作。',
          data: { ...(issue && !unavailable ? { protocol_error: issue } : {}), tool_available: capability.available, available_actions: capability.actions,
            ...(helperDown ? { helper_phase: capability.helper!.phase, helper_code: capability.helper!.code } : {}) } }
        accepted = this.advanceComputerUse({ ...common, result })
      } else if (checked.ok) accepted = this.advanceComputerUse({ ...common, call: checked.call })
      else return false
      return ['accepted', 'deferred', 'duplicate'].includes(accepted)
    } catch {
      this.taskCoordinator.fail(platformId, conversationId)
      return false
    }
  }

  private noteAutonomousReply(platformId: string, messageId: string, kind: 'response' | 'question'): void {
    try {
      const task = this.taskCoordinator.current(platformId), step = task?.progress?.currentStep
      if (task?.conversationId && (this.backgroundTaskResults.isSending || step?.tool && step.tool !== 'computer' && step.delivery === 'sending' && step.sourceMessageId !== messageId)) {
        if (this.pendingTaskReply?.messageId !== messageId || this.pendingTaskReply.kind !== 'question') this.pendingTaskReply = {
          lease: { sessionId: this.id, platformId, conversationId: task.conversationId, taskId: task.id, generation: task.generation }, messageId, kind }
        return
      }
      this.taskProgression?.noteReply(platformId, messageId, kind)
    }
    catch { this.taskCoordinator.fail(platformId, this.embeds.get(platformId)?.conversationId ?? null) }
  }

  getAutonomousTask(): AutonomousTaskState | null {
    if (this.disposed) return null
    return this.syncAutonomousTask(this.activePlatformId, this.activeEmbed().conversationId)
  }

  /** Display-only read: never restores tasks, issues tokens, observes the desktop or wakes execution. */
  getComputerOverlaySnapshot(): ComputerOverlaySnapshot | null {
    if (this.disposed || !this.active || !this.getComputerUseCapability().computerUseEnabled) return null
    const task = this.taskCoordinator.latest(this.activePlatformId)
    if (!task?.conversationId || task.conversationId !== this.embed.getState().conversationId) return null
    // A live completion stays visible briefly as a notice, then leaves the native window hidden.
    // Reading history cannot create this lifetime or renew it on each 500 ms refresh.
    // Chat, command and file tasks share progress; only the lifetime opened by a computer step may display.
    if (!this.computerOverlayLifetime.visible(task)) return null
    const lease = taskPresentationLease(task)
    let activity: TaskActivity | null = null
    try { if (lease) activity = this.getTaskActivity(lease) }
    catch { /* Optional action history and observation details must not hide live status. */ }
    return computerOverlaySnapshot(task, activity, this.runner.getAutomation().paused)
  }

  private completeComputerTaskFromModel(platformId: string, messageId?: string, source?: import('../shared/types').TaskActionSource): boolean {
    const entry = this.embeds.get(platformId), task = this.taskCoordinator.current(platformId)
    if (this.disposed || (!this.active && !this.canRunConversationInBackground(platformId)) || this.taskEnded || platformId !== this.activePlatformId || !task || !source || !messageId ||
      task.sourceSubmissionId !== source.sourceSubmissionId || task.conversationId !== entry?.embed?.conversationIdAtPath(source.pagePath) ||
      task.conversationId !== entry?.embed?.getState().conversationId) return false
    const lease = taskPresentationLease(task)
    if (!lease) return false
    try {
      if (!this.taskCoordinator.completeFromModel(lease, messageId)) return false
      this.taskEnded = true
      this.pendingTaskCommand = null; this.pendingTaskComputer = null; this.pendingTaskReply = null; this.taskRecoverySend = null
      this.deferredCommands.clear()
      this.legacyToolSend?.abort.abort()
      this.taskProgression.cancel()
      this.backgroundTaskResults.cancel({ platformId, conversationId: lease.conversationId })
      this.backgroundTasks.cancelNotifications({ platformId, conversationId: lease.conversationId })
      this.options.computerUseObservations?.invalidateInput(this.computerUseTool, lease)
      this.options.desktopCoordinator?.reconcile()
      return true
    } catch {
      this.taskCoordinator.fail(platformId, task.conversationId)
      return false
    }
  }

  /** Read the saved visible task without restoring a coordinator, issuing tokens or waking tools. */
  private presentationTask(lease: TaskLease): AutonomousTask | null {
    if (this.disposed || !this.active || lease.sessionId !== this.id || lease.platformId !== this.activePlatformId ||
      lease.conversationId !== this.embed.getState().conversationId) return null
    const task = this.options.store.latestAutonomousTask(this.id, lease.platformId, lease.conversationId)
    const owner = task && taskPresentationLease(task)
    return task && owner && samePresentationLease(owner, lease) ? task : null
  }

  getTaskActivity(request: TaskLease): TaskActivity | null {
    if (!validTaskPresentationRequest(request)) return null
    const task = this.presentationTask(request)
    return task ? taskActivity(task, this.options.store.listComputerActions(request, 51), this.options.computerUseObservations?.displaySummary(request) ?? null) : null
  }

  getTaskObservationImage(request: TaskObservationRequest): string | null {
    if (!validTaskPresentationRequest(request, 'observationId') || !this.presentationTask(request)) return null
    return this.options.computerUseObservations?.displayImage(request, request.observationId) ?? null
  }

  async revealTaskArtifact(request: TaskArtifactRequest): Promise<string> {
    if (!validTaskPresentationRequest(request, 'evidenceId')) return '产物入口参数无效。'
    const task = this.presentationTask(request), evidence = task && reportedArtifactEvidence(task, request.evidenceId)
    if (!evidence) return '产物不属于当前任务的核对报告，请刷新当前任务。'
    try {
      if (!await recheckCompletionFile(evidence)) return '文件已变化或无法读取，请核对报告中的保存位置。'
      const current = this.presentationTask(request), live = current && reportedArtifactEvidence(current, request.evidenceId)
      if (!live || live.target !== evidence.target || live.sha256 !== evidence.sha256 || live.sizeBytes !== evidence.sizeBytes) return '任务或产物已变化，请刷新后重试。'
      shell.showItemInFolder(evidence.target)
      return ''
    } catch { return '无法定位产物，文件可能已移动、删除或无法访问。' }
  }

  private recordTaskQuestion(platformId: string, question: TaskQuestion, source: TaskQuestionSource): void {
    const entry = this.embeds.get(platformId), capability = this.getComputerUseCapability(platformId, true)
    if (this.disposed || (!this.active && !this.canRunConversationInBackground(platformId)) || this.taskEnded || platformId !== this.activePlatformId ||
      !capability.scopeSupported || !capability.computerUseEnabled || !entry?.embed || entry.embed.getComputerUsePageEpoch() !== source.pageEpoch) return
    const conversationId = entry.embed.conversationIdAtPath(source.pagePath)
    if (!conversationId) return
    try {
      const task = this.syncAutonomousTask(platformId, conversationId)?.task
      if (!task || task.sourceSubmissionId !== source.sourceSubmissionId) return
      const step = task.progress?.currentStep
      const isComputerStep = !!step && (step.tool ?? (task.progress?.computerRequest ? 'computer' : undefined)) === 'computer' && step.status !== 'delivered'
      if (this.options.computerUseBlocked?.() && isComputerStep) return
      const lease = { sessionId: this.id, platformId, conversationId, taskId: task.id, generation: task.generation }
      if (!this.taskCoordinator.recordQuestion(lease, question, source)) return
      entry.embed.setTaskQuestionContext(question.messageId, { ...lease, questionId: pendingTaskQuestion(this.taskCoordinator.current(platformId)!)!.id })
      this.pendingTaskCommand = null; this.pendingTaskComputer = null; this.pendingTaskReply = null; this.deferredCommands.clear()
      this.taskProgression.cancel()
      this.options.computerUseObservations?.invalidateInput(this.computerUseTool, lease)
      this.options.desktopCoordinator?.reconcile()
    } catch { this.taskCoordinator.fail(platformId, conversationId) }
  }

  /** `beforeSubmit` runs right before the answer reaches the page; earlier throws are pre-send validation. */
  private async performAnswerQuestion(messageId: string, answer: string, owner?: TaskQuestionRequest, alreadySending = false,
    beforeSubmit: () => void = () => {}, allowBackground = false, groupTurnId?: string): Promise<InterceptorStatus> {
    const task = this.taskCoordinator.current(this.activePlatformId), question = task && pendingTaskQuestion(task)
    if (!task || !question) {
      if (owner !== undefined) throw new Error('原任务的问题已失效，请查看当前会话。')
      if (task && this.getComputerUseCapability().computerUseEnabled) throw new Error('此问题未关联当前任务，历史回放不能作为当前任务的授权；请关闭它并查看当前任务。')
      beforeSubmit()
      return this.embed.answerQuestion(messageId, answer, undefined, groupTurnId)
    }
    if (!validTaskQuestionRequest(owner) || !this.taskCoordinator.owns(owner) || owner.questionId !== question.id) throw new Error('弹窗所属任务或问题已变化，请重新打开当前任务的问题。')
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 20000) throw new Error('请输入回答（最多 20000 个字符）。')
    const pending = this.embed.getInterceptorStatus().pendingQuestion
    const activeAllowed = this.active || (allowBackground && this.canRunConversationInBackground(this.activePlatformId))
    if (this.disposed || !activeAllowed || !task.conversationId || question.messageId !== messageId || pending?.messageId !== messageId ||
      JSON.stringify(pending.questions) !== JSON.stringify(question.questions) || question.source.pageEpoch !== this.embed.getComputerUsePageEpoch()) {
      throw new Error(!this.active && allowBackground && !this.canRunConversationInBackground(this.activePlatformId)
        ? '该问题属于桌面操作任务，请切入成员视图处理。'
        : '问题或原会话已变化，请查看当前任务。')
    }
    const lease = { sessionId: this.id, platformId: this.activePlatformId, conversationId: task.conversationId, taskId: task.id, generation: task.generation }
    if (!alreadySending && !this.taskCoordinator.questionState(lease, messageId, 'sending')) throw new Error('回答正在提交或上次发送尚未确认，请先核对原对话；不会重复发送。')
    const answered = (): boolean => this.taskCoordinator.owns(lease) && this.taskCoordinator.current(lease.platformId)?.clarifications?.items.some(q => q.id === question.id && q.state === 'answered') === true
    try {
      beforeSubmit()
      const status = await this.embed.answerQuestion(messageId, answer, question.source, groupTurnId)
      if (answered()) return status
      if (this.taskCoordinator.owns(lease)) this.taskCoordinator.questionState(lease, messageId, 'uncertain')
      throw new Error('未取得原任务中回答的真实发送确认，请核对原对话；不会自动重发或视为授权。')
    } catch (error) {
      if (answered()) return this.embed.getInterceptorStatus()
      const outcome = error && typeof error === 'object' && 'questionOutcome' in error ? error.questionOutcome : null
      if (this.taskCoordinator.owns(lease)) this.taskCoordinator.questionState(lease, messageId,
        ['busy', 'insert-failed', 'no-composer', 'unavailable', 'invalid-answer', 'stale'].includes(String(outcome)) ? 'pending' : 'uncertain')
      throw error
    }
  }

  async answerQuestion(messageId: string, answer: string, owner?: TaskQuestionRequest, allowBackground = false): Promise<InterceptorStatus> {
    const task = this.taskCoordinator.current(this.activePlatformId), question = task && pendingTaskQuestion(task)
    const queueOwner: AiOutboundOwner = owner
      ? { sessionId: owner.sessionId, platformId: owner.platformId, conversationId: owner.conversationId }
      : { sessionId: this.id, platformId: this.activePlatformId, conversationId: this.embed.getState().conversationId }
    const key = `answer:${this.id}:${queueOwner.platformId}:${queueOwner.conversationId}:${messageId}`
    let claimed = false
    const claimLease = owner && { sessionId: this.id, platformId: owner.platformId, conversationId: owner.conversationId, taskId: owner.taskId, generation: owner.generation }
    if (task && question && owner && claimLease && validTaskQuestionRequest(owner) && this.taskCoordinator.owns(owner) && owner.questionId === question.id) {
      claimed = this.taskCoordinator.questionState(claimLease, messageId, 'sending')
      if (!claimed) throw new Error('回答正在提交或上次发送尚未确认，请先核对原对话；不会重复发送。')
    }
    const groupTurnId = this._groupId ? this.options.prepareGroupQuestionTurn?.(messageId, allowBackground) : undefined
    // `submitted` is false when performAnswerQuestion threw during validation, before the page saw the answer.
    type AnswerResult = { status?: InterceptorStatus; error?: unknown; submitted?: boolean }
    const outcomeOf = (result: AnswerResult): string =>
      result.error && typeof result.error === 'object' && 'questionOutcome' in result.error ? String(result.error.questionOutcome) : ''
    let attempts = 0
    let committed = false
    try {
      const result = await this.aiOutboundQueue.enqueue<AnswerResult>({ kind: 'question', owner: queueOwner, sourceId: messageId, text: answer,
        execute: async () => {
          let submitted = false
          // Only the first attempt rides on the claim made above. A failed attempt hands the question back
          // to 'pending', so a retry has to claim 'sending' again rather than send from 'pending'.
          const alreadySending = claimed && attempts++ === 0
          try { return { status: await this.performAnswerQuestion(messageId, answer, owner, alreadySending, () => { submitted = true }, allowBackground, groupTurnId) } }
          catch (error) { return { error, submitted } }
        },
        retryable: result => ['busy', 'insert-failed', 'no-composer'].includes(outcomeOf(result)),
        blockOnFailure: result => !!result.error && result.submitted === true &&
          !['busy', 'insert-failed', 'no-composer', 'unavailable', 'invalid-answer', 'stale'].includes(outcomeOf(result)),
        describeFailure: () => '回答的发送结果未确认，请先核对原始对话；不会自动重发或视为授权。',
        cancelled: () => ({ error: Object.assign(new Error('回答发送已取消。'), { questionOutcome: 'stale' }) }),
        failed: error => ({ error }), dedupeKey: key
      }).completion
      // Dropped before it ever ran (e.g. the session closed): release the claim so the question is not stuck in 'sending'.
      if (claimed && attempts === 0 && claimLease && this.taskCoordinator.owns(claimLease)) this.taskCoordinator.questionState(claimLease, messageId, 'pending')
      if (result.error) throw result.error
      committed = true
      return result.status!
    } finally {
      if (groupTurnId && !committed) this.options.onGroupQuestionTurnCancelled?.(groupTurnId)
    }
  }

  async cancelQuestion(messageId: string, owner?: TaskQuestionRequest): Promise<InterceptorStatus> {
    const task = this.taskCoordinator.current(this.activePlatformId), question = task && pendingTaskQuestion(task)
    if (owner !== undefined && (!validTaskQuestionRequest(owner) || !this.taskCoordinator.owns(owner) || question?.id !== owner.questionId) ||
      question?.messageId === messageId && owner === undefined) throw new Error('弹窗所属任务或问题已变化，未关闭当前问题。')
    const status = await this.embed.cancelQuestion(messageId)
    if (task?.conversationId && question?.messageId === messageId) this.taskCoordinator.questionState({ sessionId: this.id,
      platformId: task.platformId, conversationId: task.conversationId, taskId: task.id, generation: task.generation }, messageId, 'dismissed')
    if (this._groupId) this.options.onGroupQuestionDismissed?.(messageId)
    return status
  }

  async reopenTaskQuestion(request: TaskQuestionRequest): Promise<string> {
    if (!validTaskQuestionRequest(request) ||
      this.disposed || !this.active || !this.ownsFocus(request) || !this.taskCoordinator.owns(request)) return '原任务已切换或停止。'
    const task = this.taskCoordinator.current(request.platformId)!, question = pendingTaskQuestion(task)
    if (!question || question.id !== request.questionId || !['pending', 'dismissed'].includes(question.state) || question.source.pageEpoch !== this.embed.getComputerUsePageEpoch())
      return '问题已变化或回答发送未知，请先核对原对话；不会重新发送回答。'
    const outcome = await this.embed.replayQuestion(question.messageId, JSON.stringify({ type: 'questions', questions: question.questions }), question.source)
    if (outcome !== 'ok') return outcome === 'busy' ? '页面正在处理其他操作，请稍后重新打开问题。' : '原问题的页面上下文已失效，请通过原任务恢复入口重新核对。'
    if (!this.taskCoordinator.owns(request) || pendingTaskQuestion(this.taskCoordinator.current(request.platformId)!)?.id !== request.questionId) return '问题显示期间任务已变化。'
    return ''
  }

  /** Explicit user recovery creates a new generation only after the native send is confirmed. */
  async resumeAutonomousTask(request: TaskResumeRequest): Promise<string> {
    if (!request || typeof request !== 'object' || Array.isArray(request) || Object.keys(request).length !== 5 ||
      !['sessionId', 'platformId', 'conversationId', 'taskId', 'generation'].every(key => Object.hasOwn(request, key)) ||
      !this.active || this.disposed || request.sessionId !== this.id || request.platformId !== this.activePlatformId ||
      typeof request.conversationId !== 'string' || !request.conversationId) return '原会话已切换，请重新打开需要恢复的任务。'
    const entry = this.embeds.get(request.platformId)
    if (entry?.platform && isEphemeralConversation(entry.platform, request.conversationId) &&
        (entry.localOnlyConversationId === request.conversationId || entry.embed?.getState().conversationId !== request.conversationId)) {
      return '原临时对话已无法在网页中打开。可以查看本地记录，并在已保存的新对话中继续。'
    }
    if (!this.ownsFocus(request) || !supportsComputerUsePlatform(request.platformId)) return '原会话已切换，请重新打开需要恢复的任务。'
    if (this.resumingTask) return '正在恢复原任务，请稍候。'
    this.resumingTask = true
    try { return await this.resumeAutonomousTaskNow(request) }
    finally { this.resumingTask = false }
  }

  /*
   * 继续原任务 is the user's explicit decision to go on. Clear what the app itself holds (pause, a
   * switched-off terminal mode or prompt injection, an open question, an unconfirmed earlier recovery),
   * wait briefly for work it is finishing, and let the page stop a streaming reply and end a stale wait.
   * Only the user's own unsent draft, a changed task and an unavailable desktop still stop it.
   */
  private async resumeAutonomousTaskNow(request: TaskResumeRequest): Promise<string> {
    const until = async (ready: () => boolean, ms: number): Promise<boolean> => {
      const end = Date.now() + ms
      while (!ready()) {
        if (Date.now() >= end || this.disposed) return false
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      return true
    }
    if (this.runner.getAutomation().paused) this.setPaused(false)
    if (!this.embed.getInterceptorStatus().enabled) this.embed.setInterceptorEnabled(true)
    if (!this.embed.getInterceptorStatus().promptInjectionEnabled) this.setPromptInjectionEnabled(true)
    const question = this.embed.getInterceptorStatus().pendingQuestion
    if (question) await this.embed.cancelQuestion(question.messageId)
    this.taskRecoverySend = null
    const settled = await until(() => !this.stoppingTask && this.options.desktopCoordinator?.canReleaseHumanControl() !== false &&
      !this.focusSending && !this.runner.hasInFlightWork() && !this.backgroundTaskResults.isSending && !this.focusRevision, 15_000)
    if (!this.active || !this.ownsFocus(request)) return '原会话已切换，请重新打开需要恢复的任务。'
    if (!settled) return this.runner.hasInFlightWork() || this.backgroundTaskResults.isSending
      ? '终端命令或结果回传仍在进行，请等它结束后再点继续原任务。' : '原操作仍在退出，请稍后再点继续原任务。'
    // A restarting helper is ready within seconds; wait for it rather than refuse.
    await until(() => !computerUseSendBlock(this.getComputerUseCapability(request.platformId)), 20_000)
    if (!this.active || !this.ownsFocus(request)) return '原会话已切换，请重新打开需要恢复的任务。'
    const capability = this.getComputerUseCapability(request.platformId)
    if (!capability.available) return capability.message
    const state = this.getAutonomousTask(), task = state?.task
    if (state?.error || !task || task.id !== request.taskId || task.generation !== request.generation ||
      task.machine.id !== this.options.localMachineId || task.machine.platform !== process.platform || task.machine.arch !== process.arch ||
      !(['interrupted', 'stopped'].includes(task.status) || task.status === 'recorded' && (task.progress?.phase === 'blocked' || pendingTaskQuestion(task)?.state === 'uncertain'))) return '任务状态已变化，无法恢复这份历史记录。'
    const status = this.embed.getInterceptorStatus()
    if (this.focusSending || this.runner.hasInFlightWork() || this.backgroundTaskResults.isSending || this.focusRevision || this.runner.getAutomation().paused) return '请等待当前操作结束后再点继续原任务。'
    if (!status.enabled || !status.promptInjectionEnabled) return '未能开启当前对话的终端模式或提示词注入，请手动开启后再点继续原任务。'
    const helperBlock = computerUseSendBlock(capability)
    if (helperBlock) return helperBlock
    // Retire a blocked live delivery before sending the recovery message. Its timer/late
    // acknowledgements may refine history but cannot race this new conversation turn.
    if (task.status === 'recorded') this.stopAutonomousTask(request.platformId, 'interrupted')
    const checkpoint = this.getAutonomousTask()?.task
    if (!checkpoint || checkpoint.id !== request.taskId || checkpoint.generation !== request.generation || checkpoint.status === 'recorded') return '原任务尚未停止，暂时无法恢复。'
    let text: string
    try { text = computerRecoveryMessage(checkpoint, this.options.store.listComputerActions(request, 33)) }
    catch (error) { return error instanceof Error ? error.message : '无法读取原任务的恢复记录。' }
    const send = { request: structuredClone(request), text, pageEpoch: this.embed.getComputerUsePageEpoch(), acknowledged: false }
    this.taskRecoverySend = send
    this.focusSending = true
    try {
      const outcome = await this.enqueueUserTask(text, request,
        { force: true, current: () => !this.disposed && this.active && this.taskRecoverySend === send &&
          this.activePlatformId === request.platformId && this.embed.getState().conversationId === request.conversationId,
          sourceId: request.taskId + ':' + request.generation + ':' + send.pageEpoch })
      if (send.acknowledged) return ''
      // Known pre-submit rejection can be retried by the user. Lost acknowledgements cannot.
      if (['busy', 'no-composer', 'insert-failed', 'unavailable', 'invalid'].includes(outcome)) {
        if (this.taskRecoverySend === send) this.taskRecoverySend = null
        return outcome === 'busy' ? recoverySendBlockedMessage(await this.embed.userSendBlockReason()) : '恢复消息未发送，请等待页面就绪后再点继续原任务。'
      }
      return '恢复消息的发送确认尚未取得，请先核对原对话；不会自动重发或执行历史动作。'
    } catch { return '恢复消息的发送结果未知，请先核对原对话；不会自动重发。' }
    finally { this.focusSending = false; void this.taskProgression.wake() }
  }

  private syncAutonomousTask(platformId: string, conversationId: string | null): AutonomousTaskState | null {
    try {
      return this.taskCoordinator.context(platformId, conversationId)
    } catch (error) {
      console.warn('[task] failed to load task context:', error instanceof Error ? error.name : 'Error')
      this.taskCoordinator.fail(platformId, conversationId)
      return null
    }
  }

  private stopAutonomousTask(platformId: string, status: 'stopped' | 'interrupted' = 'stopped', reason?: TaskStopReason): void {
    const task = this.taskCoordinator.current(platformId)
    if (this.pendingTaskCommand?.lease.platformId === platformId) this.pendingTaskCommand = null
    if (this.pendingTaskComputer?.platformId === platformId) this.pendingTaskComputer = null
    if (this.pendingTaskReply?.lease.platformId === platformId) this.pendingTaskReply = null
    if (this.taskRecoverySend?.request.platformId === platformId) this.taskRecoverySend = null
    if (this.legacyToolSend?.context.platformId === platformId) this.legacyToolSend.abort.abort()
    const lease = task && taskPresentationLease(task)
    if (lease) this.options.computerUseObservations?.invalidateInput(this.computerUseTool, lease)
    try { this.taskCoordinator.stop(platformId, status, reason) }
    catch (error) {
      console.warn('[task] failed to save stopped task:', error instanceof Error ? error.name : 'Error')
      this.taskCoordinator.fail(platformId, this.embeds.get(platformId)?.conversationId ?? null)
    }
    this.taskProgression?.reconcile()
    this.taskBackgroundWait?.reconcile()
    this.runner?.reconcileTaskTools()
    this.options.desktopCoordinator?.reconcile()
  }

  /** Control-page handover revokes authority; switching a business window never calls this. */
  private interruptTaskControl(platformId: string): void {
    if (platformId === this.activePlatformId) this.conversationReview?.stop()
    this.mailNotifications?.cancel()
    this.toolPromptReads?.cancel(); this.scheduledTaskTools?.cancel()
    this.scheduledSendAbort?.abort()
    const task = this.taskCoordinator.current(platformId)
    this.embeds.get(platformId)?.embed?.recordNavDiag?.('interrupt-task-control', {
      hasTask: Boolean(task),
      taskConversationId: task?.conversationId ?? null,
      taskStatus: task?.status ?? null
    }, true)
    this.stopAutonomousTask(platformId, 'interrupted')
    if (!task) return
    if (platformId === this.activePlatformId) { this.taskEnded = true; this.deferredCommands.clear() }
    // Synchronously change the page generation. No delayed stop script can affect a later goal.
    this.embeds.get(platformId)?.embed?.completeTask()
    if (task.conversationId) {
      this.backgroundTaskResults.cancel({ platformId, conversationId: task.conversationId })
      this.backgroundTasks.cancelNotifications({ platformId, conversationId: task.conversationId })
    }
  }

  private keepDesktopLease(lease: TaskLease): boolean {
    const task = this.taskCoordinator.current(lease.platformId), embed = this.embeds.get(lease.platformId)?.embed
    return !this.disposed && this.active && this.activePlatformId === lease.platformId && this.taskCoordinator.owns(lease) &&
      this.getComputerUseCapability(lease.platformId).enabled && embed?.getState().conversationId === lease.conversationId &&
      embed.getInterceptorStatus().enabled && !embed.getInterceptorStatus().pendingQuestion && !this.runner.getAutomation().paused &&
      !!task?.progress && !['responded', 'waiting-user', 'blocked', 'interrupted'].includes(task.progress.phase)
  }

  /** Helper demand is application-wide; session/platform/transport switches release this owner. */
  private syncWindowsHelperDemand(): void {
    const helper = this.options.windowsHelper
    if (!helper) return
    helper.setDemand(this.id, !this.disposed && this.active && this.getComputerUseCapability().enabled)
  }

  /** Refresh tool metadata; helper startup is async and never dispatches a desktop action. */
  refreshComputerUseCapabilities(changed?: Pick<ConversationToolsOwner, 'platformId' | 'conversationId'>): void {
    if (this.disposed) return
    this.options.desktopCoordinator?.reconcile()
    this.syncWindowsHelperDemand?.()
    for (const entry of this.embeds.values()) {
      const capability = this.getComputerUseCapability(entry.platform.id)
      entry.embed?.setComputerUseRecognitionEnabled(capability.scopeSupported && capability.computerUseEnabled && !this.options.computerUseBlocked?.())
      entry.embed?.setSendBlock(null)
      const currentStep = this.taskCoordinator?.current(entry.platform.id)?.progress?.currentStep
      if (!this.options.computerUseBlocked?.() && (!capability.computerUseEnabled || !capability.scopeSupported ||
        !capability.desktopControlEnabled && currentStep && (currentStep.tool ?? 'computer') === 'computer' && currentStep.status !== 'delivered')) this.stopAutonomousTask(entry.platform.id, 'interrupted')
      const parts = buildTerminalPromptParts(this.environment, this.toolPrompt(entry.platform.id), entry.platform.id)
      const catalogChanged = entry.embed?.getInterceptorStatus?.()?.toolPrompt !== parts.toolPrompt
      entry.embed?.setPromptParts(parts,
        catalogChanged && !!changed && changed.platformId === entry.platform.id && changed.conversationId === entry.conversationId)
      entry.embed?.setComputerUseProtocolContext?.({ definitions: capability.actionDefinitions,
        stepToken: capability.available ? this.taskCoordinator?.computerStepToken?.(entry.platform.id) ?? null : null })
    }
    this.taskProgression?.reconcile()
    this.runner?.reconcileTaskTools()
    if (this.active && this.pendingTaskComputer) queueMicrotask(() => this.flushTaskTools())
    this.send(IpcChannels.computerUseCapabilityChanged, this.getComputerUseCapability())
    if (this.embeds.has(this.activePlatformId)) this.send(IpcChannels.conversationToolsChanged, this.getConversationTools())
  }

  private toolPreferences(platformId = this.activePlatformId, conversationId = this.embeds.get(platformId)?.conversationId ?? null) {
    return this.conversationTools.read(platformId, conversationId)
  }

  private toolsOwner(): ConversationToolsOwner {
    const scope = this.accountScope(this.activePlatformId)
    return {
      sessionId: this.id, platformId: this.activePlatformId, conversationId: this.activeEmbed().conversationId,
      ...(scope ? { accountId: scope, ...(this.activePlatformId === 'claude' ? { claudeAccountId: scope } : {}) } : {})
    }
  }

  private scheduledTarget(): ScheduledTaskTarget {
    if (this.web2term) {
      if (!this.web2term.alive) throw new Error('等待原远程设备重新连接。')
      return { machineId: this.options.localMachineId, transport: 'web2term', key: this.web2term.hostId,
        cwd: this.web2term.cwd, label: this.options.web2term?.binding.deviceName || '远程设备' }
    }
    const ssh = this.ssh.getState()
    if (ssh.attached) {
      if (ssh.status !== 'connected' || !this.remoteShell?.alive) throw new Error('等待原 SSH 主机重新连接。')
      const sshEndpoint = this.options.portable ? this.portableSshReconnectEndpoint() : undefined
      if (sshEndpoint === '') throw new Error('等待确认 SSH 执行目标。')
      return { machineId: this.options.localMachineId, transport: 'ssh', key: JSON.stringify([ssh.hostId, ssh.target]),
        cwd: this.remoteShell.cwd, label: ssh.name || ssh.target || 'SSH', ...(sshEndpoint ? { sshEndpoint } : {}) }
    }
    const unavailable = this.portableLocalUnavailable()
    if (unavailable) throw new Error(unavailable)
    return { machineId: this.options.localMachineId, transport: 'local', key: this.options.localMachineId,
      cwd: this.options.store.localDirectoryReference(this.runner.getLocalWorkingDirectory() || this.lastPersistedLocalCwd || homedir()), label: '本机' }
  }

  private scheduledOwnerCurrent(task: ScheduledTask): boolean {
    if (this.conversationReview?.protected(task.owner)) return false
    if (this.disposed || (!this.active && !this.canRunConversationInBackground(task.owner.platformId)) || task.owner.sessionId !== this.id || this.activePlatformId !== task.owner.platformId ||
      this.embed.getState().conversationId !== task.owner.conversationId || this.stoppingTask ||
      (supportsPlatformAccounts(task.owner.platformId) && focusOwnerAccountId(task.owner) !== this.accountScope(task.owner.platformId)) ||
      this.runner.getAutomation().paused || this.options.desktopCoordinator?.getState().humanControl ||
      taskPausedByInput(this.taskCoordinator.latest(task.owner.platformId)) || !this.toolPreferences(task.owner.platformId).scheduledTasksEnabled) return false
    const latest = this.options.scheduledTasks?.store.get(task.id)
    if (!latest || !latest.enabled || latest.deleted || latest.revision !== task.revision) return false
    try {
      const target = this.scheduledTarget()
      return sameScheduledTarget(target, task.target)
    } catch { return false }
  }

  scheduledTasksSnapshot(): ScheduledTasksState {
    const snapshot = this.options.scheduledTasks?.snapshot(this.id) ?? { tasks: [], runs: [] }
    if (!this.options.portable || !snapshot.tasks.length) return snapshot
    let target: ScheduledTaskTarget
    try { target = this.scheduledTarget() }
    catch { return snapshot }
    const rebindSshTaskIds = snapshot.tasks.filter(task => task.target.machineId === target.machineId &&
      needsScheduledSshRebind(task.target, target)).map(task => task.id)
    const rebindDirectoryTaskIds = snapshot.tasks.filter(task => needsScheduledDirectoryRebind(task.target, target)).map(task => task.id)
    return { ...snapshot, rebindSshTaskIds, rebindDirectoryTaskIds }
  }

  scheduledTasksChanged(): void {
    if (this.options.scheduledTasks) this.send(IpcChannels.scheduledTasksChanged, this.scheduledTasksSnapshot())
  }

  rebindScheduledTask(id: string, startAfter?: number): void {
    const scheduler = this.options.scheduledTasks
    const task = typeof id === 'string' && scheduler?.store.get(id)
    if (!this.options.portable || !scheduler || !task || !sameConversationToolsOwner(task.owner, this.toolsOwner())) {
      throw new Error('请打开计划所属的模型账号和对话。')
    }
    const target = this.scheduledTarget()
    if (target.transport !== task.target.transport || (target.transport !== 'local' && target.key !== task.target.key &&
        !needsScheduledSshRebind(task.target, target))) {
      throw new Error('请先连接计划所属的远程主机或设备。')
    }
    scheduler.rebind(this.id, id, target, startAfter)
  }

  /** Enabling a skill is not desktop activity. Only an actual desktop request requires selection. */
  private canRunConversationInBackground(platformId = this.activePlatformId): boolean {
    const capability = this.getComputerUseCapability(platformId)
    if (!capability.scopeSupported || !capability.computerUseEnabled) return true
    const task = this.taskCoordinator?.latest(platformId)
    if (!task || task.status === 'completed') return true
    const progress = task.progress, step = progress?.currentStep
    // A computer receipt remains a restriction through later mixed-tool steps and interruption.
    // Legacy desktop steps had no `tool` field; command/read_files are never desktop input.
    return !progress?.computerRequest && (!step || step.tool !== 'computer' &&
      (step.tool !== undefined || step.action === 'command' || step.action === 'read_files'))
  }

  private mailNotificationCurrent(call: MailNotificationCall): boolean {
    if (this.disposed || (!this.active && !this.canRunConversationInBackground()) || this.taskEnded || this.stoppingTask ||
      this.runner.getAutomation().paused || !this.toolPreferences().mailNotificationsEnabled ||
      this.options.desktopCoordinator?.getState().humanControl ||
      taskPausedByInput(this.taskCoordinator.latest(this.activePlatformId)) ||
      this.lastSubmissions.get(this.activePlatformId) !== call.sourceSubmissionId ||
      this.embed.getComputerUsePageEpoch() !== call.pageEpoch) return false
    const conversationId = this.embed.getState().conversationId, status = this.embed.getInterceptorStatus()
    return (conversationId === null || conversationId === call.conversationId) && status.enabled &&
      !status.pendingQuestion && !this.taskCoordinator.waitingForUser(this.activePlatformId)
  }

  private toolPromptReadCurrent(call: ToolPromptReadCall): boolean {
    if (this.disposed || (!this.active && !this.canRunConversationInBackground()) || this.taskEnded || this.stoppingTask ||
      this.runner.getAutomation().paused || this.options.desktopCoordinator?.getState().humanControl ||
      taskPausedByInput(this.taskCoordinator.latest(this.activePlatformId)) ||
      this.lastSubmissions.get(this.activePlatformId) !== call.sourceSubmissionId ||
      this.embed.getComputerUsePageEpoch() !== call.pageEpoch) return false
    const conversationId = this.embed.getState().conversationId, status = this.embed.getInterceptorStatus()
    return (conversationId === null || conversationId === call.conversationId) && status.enabled &&
      !status.pendingQuestion && !this.taskCoordinator.waitingForUser(this.activePlatformId)
  }

  mailSettingsChanged(): void {
    if (this.disposed) return
    this.mailNotifications.cancel()
    for (const entry of this.embeds.values()) {
      const parts = buildTerminalPromptParts(this.environment, this.toolPrompt(entry.platform.id), entry.platform.id)
      const catalogChanged = entry.embed?.getInterceptorStatus?.()?.toolPrompt !== parts.toolPrompt
      entry.embed?.setPromptParts(parts, catalogChanged)
    }
    this.send(IpcChannels.conversationToolsChanged, this.getConversationTools())
  }

  saveScheduledTask(draft: ScheduledTaskDraft): void {
    if (!draft || !draft.owner || !sameConversationToolsOwner(draft.owner, this.toolsOwner()) || this.disposed ||
      typeof draft.requestId !== 'string' || !/^[\w-]{1,128}$/.test(draft.requestId) || !this.options.scheduledTasks) throw new Error('当前对话已变化，请重新打开定时任务。')
    if (!this.toolPreferences().scheduledTasksEnabled) throw new Error('请先在工具提示词中启用定时任务。')
    if (draft.id) this.options.scheduledTasks.edit(this.id, draft)
    else {
      if (isEphemeralConversation(this.activePlatform, draft.owner.conversationId)) throw new Error(TEMPORARY_CHAT_SCHEDULE_ERROR)
      this.options.scheduledTasks.create(draft.owner, this.scheduledTarget(), { type: 'scheduled_task', schedule: draft.schedule, prompt: draft.prompt },
        JSON.stringify(['ui', this.id, draft.requestId]))
    }
  }

  private receiveScheduledTask(call: ScheduledToolCall): void {
    if (this.disposed || (!this.active && !this.canRunConversationInBackground())) return
    const conversationId = this.embed.getState().conversationId, scheduledTasks = this.options.scheduledTasks
    // A stale or unauthorised request is never answered to the AI, but it must not vanish without a trace.
    const ignored = !scheduledTasks ? '定时任务服务不可用。'
      : this.taskEnded ? '任务已结束。'
      : this.runner.getAutomation().paused ? '自动化已暂停。'
      : call.pageEpoch !== this.embed.getComputerUsePageEpoch() || (conversationId !== null && conversationId !== call.conversationId) ? '原对话已切换。'
      : !call.sourceSubmissionId || this.lastSubmissions.get(this.activePlatformId) !== call.sourceSubmissionId ? '该请求不属于最新一次发送。'
      : null
    if (ignored || !scheduledTasks) { this.runner.refreshTerminal('定时任务请求未处理：' + ignored); return }
    let observe: FocusToolObserver | undefined
    const refuse = (message: string): void => {
      observe ??= this.observeFocusTool('scheduled_task', call)
      observe?.({ status: 'blocked', result: message })
      this.runner.refreshTerminal('定时任务操作未完成：' + message)
      const owner = this.toolsOwner(), epoch = this.embed.getComputerUsePageEpoch()
      void this.enqueueTaskResult('【定时任务操作未完成】\n' + message,
        { sessionId: this.id, platformId: owner.platformId, conversationId: call.conversationId }, new AbortController().signal,
        () => !this.disposed && (this.active || this.canRunConversationInBackground(owner.platformId)) && sameConversationToolsOwner(owner, this.toolsOwner()) &&
          epoch === this.embeds.get(owner.platformId)?.embed?.getComputerUsePageEpoch() && this.lastSubmissions.get(owner.platformId) === call.sourceSubmissionId,
        call.messageId + ':scheduled-refusal', call.conversationId.startsWith('dot:') ? { dotToolMessageId: call.messageId } : undefined)
        .then(outcome => observe?.({ delivery: focusToolDelivery(outcome) })).catch(() => observe?.({ delivery: 'unknown' }))
    }
    if (!this.toolPreferences().scheduledTasksEnabled) { refuse('当前对话已关闭定时任务工具，不要再输出 scheduled_task 请求。'); return }
    try {
      const request = parseScheduledTaskToolRequest(JSON.parse(call.rawJson))
      if (!request) throw new Error('定时任务参数无效。请读取 scheduled_task 工具说明，使用创建格式或 list、get、update、delete 操作；修改和删除须提供真实 id 和 revision。')
      const owner = { ...this.toolsOwner(), conversationId: call.conversationId }
      const sourceKey = JSON.stringify(['model', this.id, this.activePlatformId, call.conversationId, call.sourceSubmissionId, call.messageId])
      if ('action' in request) this.scheduledTaskTools.receive(call, () => scheduledTasks.manage(owner, request, sourceKey))
      else {
        if (isEphemeralConversation(this.activePlatform, owner.conversationId)) { refuse(TEMPORARY_CHAT_SCHEDULE_ERROR); return }
        observe = this.observeFocusTool('scheduled_task', call)
        const task = scheduledTasks.create(owner, this.scheduledTarget(), request, sourceKey, true, call.sourceSubmissionId)
        observe?.({ status: 'done', result: `定时任务已创建。\n任务编号：${task.id}\n下次触发：${new Date(task.nextRunAt).toISOString()}\n计划已保存，本次不立即执行。` })
      }
    } catch (error) {
      refuse((error instanceof Error ? error.message : '参数无效。') + '\n请修正参数后重新提交。')
    }
  }

  scheduledTaskReady(task: ScheduledTask, run: ScheduledTaskRun): string | null {
    if (this.disposed) return '等待原工作区恢复。'
    if (!this.active && !this.canRunConversationInBackground(task.owner.platformId)) return '等待选中原工作区以继续桌面操作任务。'
    const entry = this.activeEmbed()
    if (task.owner.sessionId !== this.id || this.activePlatformId !== task.owner.platformId || entry.conversationId !== task.owner.conversationId ||
      (supportsPlatformAccounts(task.owner.platformId) && focusOwnerAccountId(task.owner) !== this.accountScope(task.owner.platformId))) return '等待回到原 AI 账号和对话。'
    if (run.kind === 'receipt' && (this.taskEnded || task.receiptSubmissionId !== this.lastSubmissions.get(task.owner.platformId))) return 'cancel:原任务已切换或结束，创建确认不再自动回传；计划仍已保存。'
    if (this.runner.getAutomation().paused || this.options.desktopCoordinator?.getState().humanControl || taskPausedByInput(this.taskCoordinator.latest(task.owner.platformId))) return '自动化已暂停或由用户接管，等待用户继续。'
    if (!this.toolPreferences().scheduledTasksEnabled) return '当前对话已关闭定时任务工具。'
    try {
      const current = this.scheduledTarget()
      if (!sameScheduledTarget(current, task.target)) return '等待恢复计划绑定的执行主机和工作目录。'
    } catch (error) { return error instanceof Error ? error.message : '执行目标不可用。' }
    if (this.focusSending || this.focusRevision || this.stoppingTask || this.mailNotifications?.busy || this.toolPromptReads?.busy || this.scheduledTaskTools?.busy || this.runner.hasInFlightWork() || this.backgroundTaskResults.isSending) return '等待当前发送或工具执行结束。'
    const terminalModeEnabled = entry.embed?.getInterceptorStatus().enabled ?? entry.terminalModeEnabled
    if (!this.promptInjectionEnabled || terminalModeEnabled === false) return '等待启用原对话的终端模式和提示词注入。'
    if (this.taskCoordinator.waitingForUser(task.owner.platformId)) return '等待用户回答原任务的问题。'
    const embed = this.loadEmbed(entry.platform.id)
    if (this.runner.hasInFlightWork()) return '等待终端环境探测完成。'
    const page = embed.getState(), status = embed.getInterceptorStatus()
    if (page.isLoading || !status.installed || page.conversationId !== task.owner.conversationId) return '等待原对话页面就绪。'
    if (status.pendingQuestion) return '等待用户回答原任务的问题。'
    // An unfinished AI task does not block delivery; the scheduler retries busy sends.
    return null
  }

  async sendScheduledTask(task: ScheduledTask, run: ScheduledTaskRun, signal: AbortSignal): Promise<ScheduledDelivery> {
    if (signal.aborted) return { outcome: 'cancelled' }
    if (this.scheduledTaskReady(task, run)) return { outcome: 'busy' }
    const controller = new AbortController(), abort = (): void => controller.abort()
    this.scheduledSendAbort = controller
    signal.addEventListener('abort', abort, { once: true })
    const current = (): boolean => !controller.signal.aborted && this.scheduledOwnerCurrent(task) &&
      (run.kind !== 'receipt' || !this.taskEnded && task.receiptSubmissionId === this.lastSubmissions.get(task.owner.platformId))
    try {
      if (!current()) return { outcome: 'cancelled' }
      if (run.kind === 'receipt') {
        const dot = task.owner.platformId === 'chatgpt' && task.owner.conversationId?.startsWith('dot:')
        const dotToolMessageId = dot ? this.scheduledReceiptMessageId(task) : undefined
        if (dot && !dotToolMessageId) return { outcome: 'cancelled' }
        const outcome = await this.enqueueTaskResult(run.text, task.owner, controller.signal, current, task.id + ':' + run.id,
          dotToolMessageId ? { dotToolMessageId } : undefined)
        this.recordFocusScheduledReceipt(task, outcome)
        return { outcome }
      }
      const text = ['【定时任务】', `任务编号：${task.id}`, `本次计划时间：${new Date(run.plannedAt).toISOString()}`,
        ...(run.missedSince !== null ? [`此前错过的周期已合并，从 ${new Date(run.missedSince).toISOString()} 起仅执行本次。`] : []),
        '这是本次需要执行的任务，请按当前工具能力处理：', '', task.prompt].join('\n')
      const submission = { task, runId: run.id, text, autonomousTaskId: null as string | null }
      this.scheduledSubmission = submission
      const outcome = await this.enqueueUserTask(text, task.owner, { runId: run.id, current, sourceId: run.id, signal: controller.signal })
      let message: string | undefined
      if (outcome === 'busy') {
        const reason = await this.embed.userSendBlockReason()
        const messages: Record<string, string> = { 'text-draft': '原对话有未发送的文字，等待用户处理草稿。',
          'attachment-draft': '原对话有未发送的附件，等待用户处理草稿。', 'image-draft': '原对话有未发送的图片，等待用户处理草稿。',
          'model-generating': 'AI 正在生成，等待当前回复结束。', 'awaiting-reply': '正在等待原任务的回复或用户回答。' }
        message = reason ? messages[reason] : undefined
      }
      return { outcome: ['upload-failed', 'unsupported-file-type'].includes(outcome) ? 'unknown' : outcome as ScheduledDelivery['outcome'], autonomousTaskId: submission.autonomousTaskId, message }
    } finally {
      signal.removeEventListener('abort', abort)
      if (this.scheduledSendAbort === controller) this.scheduledSendAbort = null
      // This method no longer takes focusSending (the queue serializes the send), so it must not clear
      // a flag that another operation holds.
      this.scheduledSubmission = null
    }
  }

  getConversationTools(owner?: ConversationToolsOwner): ConversationToolsState {
    const current = this.toolsOwner()
    if (owner !== undefined && (!owner || !sameConversationToolsOwner(owner, current))) throw new Error('当前对话已变化，请重新打开工具设置。')
    const preferences = this.toolPreferences(), capability = this.getComputerUseCapability()
    const platformSupported = supportsToolPrompts(current.platformId)
    const filesSupported = !!fileReadingPlatform(current.platformId)
    const preview = preferences.computerUseEnabled ? capability : resolveComputerUseCapability({ ...preferences,
      computerUseEnabled: true, desktopControlEnabled: true, desktopPointClickEnabled: true }, capability.context,
      this.computerUseTool.definitions(), capability.helper)
    return { owner: current, preferences, computerUseCapability: capability, tools: [
      { id: 'files', name: '文件读取', enabled: preferences.fileReadingEnabled, available: filesSupported && !this.web2term,
        message: this.web2term ? '当前远程设备暂不支持文件读取工具。' : filesSupported ? '' : '当前平台暂不支持文件读取工具。', summary: TOOL_PROMPT_SUMMARIES.read_files, prompt: readFilesToolPrompt },
      { id: 'background', name: '后台任务', enabled: preferences.backgroundTasksEnabled, available: platformSupported,
        message: platformSupported ? '' : '当前平台暂不支持后台任务工具。', summary: TOOL_PROMPT_SUMMARIES.background_task, prompt: backgroundTaskToolPrompt },
      { id: 'scheduled', name: '定时任务', enabled: preferences.scheduledTasksEnabled, available: platformSupported,
        message: platformSupported ? '' : '当前平台暂不支持定时任务工具。', summary: TOOL_PROMPT_SUMMARIES.scheduled_task, prompt: scheduledTaskToolPrompt },
      { id: 'mail', name: '邮件通知', enabled: preferences.mailNotificationsEnabled,
        available: platformSupported && !!this.options.qqMail?.availability().available,
        message: platformSupported ? this.options.qqMail?.availability().message ?? '请先在「设置 → 邮件通知」配置邮箱。' : '当前平台暂不支持邮件通知工具。',
        summary: TOOL_PROMPT_SUMMARIES.send_email, prompt: mailNotificationToolPrompt },
      { id: 'computer', name: '电脑操作（computer use）', enabled: preferences.computerUseEnabled, available: capability.scopeSupported,
        message: capability.scopeSupported ? '' : capability.message, summary: TOOL_PROMPT_SUMMARIES.computer,
        prompt: computerUseCapabilityPrompt(preview, preferences.computerUseEnabled && capability.available
          ? this.taskCoordinator?.computerStepToken?.(current.platformId) ?? null : undefined,
        taskPausedByInput(this.taskCoordinator?.latest(current.platformId))) }
    ] }
  }

  updateConversationTools(request: ConversationToolsUpdate): ConversationToolsState {
    if (this.disposed || !request || !sameConversationToolsOwner(request, this.toolsOwner())) throw new Error('当前对话已变化，工具设置未保存。')
    this.conversationTools.update(request.platformId, request.conversationId, request.patch)
    if (request.patch.scheduledTasksEnabled === false) this.scheduledSendAbort?.abort()
    if (request.patch.scheduledTasksEnabled === false) this.scheduledTaskTools?.cancel()
    if (request.patch.mailNotificationsEnabled === false) this.mailNotifications?.cancel()
    this.refreshComputerUseCapabilities(request)
    return this.getConversationTools()
  }

  /** The injected tool section: summaries only; full definitions are sent when the AI reads them. */
  private toolPrompt(platformId: string): string {
    const preferences = this.toolPreferences(platformId)
    const filesSupported = !!fileReadingPlatform(platformId)
    const mail = this.options?.qqMail?.availability()
    const disabled = [
      ...(filesSupported && !preferences.fileReadingEnabled ? ['当前对话已关闭文件读取工具，不要输出 read_files 请求。'] : []),
      ...(!preferences.backgroundTasksEnabled ? ['当前对话已关闭后台任务工具，不要输出 background:true 或后台登记标记。'] : []),
      ...(!preferences.scheduledTasksEnabled ? ['当前对话已关闭定时任务工具，不要输出 scheduled_task 请求。'] : []),
      ...(!preferences.mailNotificationsEnabled ? ['当前对话已关闭邮件通知工具，不要输出 send_email 请求。'] : []),
    ]
    const entries: ToolCatalogEntry[] = [
      ...(this.anyTerminalSupportsFiles() && filesSupported && preferences.fileReadingEnabled ? [{ name: 'read_files' as const }] : []),
      ...(preferences.backgroundTasksEnabled ? [{ name: 'background_task' as const }] : []),
      ...(preferences.scheduledTasksEnabled ? [{ name: 'scheduled_task' as const }] : []),
      ...(preferences.mailNotificationsEnabled ? [{ name: 'send_email' as const, note: mail?.available ? ''
        : '当前邮箱尚未配置完成：' + (mail?.message ?? '请在「设置 → 邮件通知」配置收发邮箱和 SMTP 授权码。') }] : []),
    ]
    return toolCatalogPrompt(platformId, entries, disabled.join('\n\n'))
  }

  /** One tool's full definition as it applies to this conversation right now. */
  private fullToolPrompt(name: ToolPromptName, platformId: string): ToolPromptLookup {
    if (!supportsToolPrompts(platformId)) return { unavailable: '当前平台不支持该工具。' }
    const preferences = this.toolPreferences(platformId)
    switch (name) {
      case 'read_files':
        if (!fileReadingPlatform(platformId)) return { unavailable: '当前平台不支持该工具。' }
        if (!this.anyTerminalSupportsFiles()) return { unavailable: '当前远程设备不支持文件读取工具。' }
        return preferences.fileReadingEnabled ? { prompt: readFilesToolPrompt } : { unavailable: '当前对话已关闭文件读取工具。' }
      case 'background_task':
        return preferences.backgroundTasksEnabled ? { prompt: backgroundTaskToolPrompt } : { unavailable: '当前对话已关闭后台任务工具。' }
      case 'scheduled_task':
        return preferences.scheduledTasksEnabled ? { prompt: scheduledTaskToolPrompt } : { unavailable: '当前对话已关闭定时任务工具。' }
      case 'send_email': {
        if (!preferences.mailNotificationsEnabled) return { unavailable: '当前对话已关闭邮件通知工具。' }
        const mail = this.options.qqMail?.availability()
        return { prompt: mailNotificationToolPrompt + (mail?.available ? ''
          : '\n当前邮箱尚未配置完成：' + (mail?.message ?? '请在「设置 → 邮件通知」配置收发邮箱和 SMTP 授权码。')) }
      }
      case 'computer': {
        const capability = this.getComputerUseCapability(platformId)
        if (!capability.available) return { unavailable: capability.reason === 'gemini-task-mode' ? capability.message : '当前没有可调用的 computer 桌面动作。' }
        return { prompt: computerUseCapabilityPrompt(capability, this.taskCoordinator?.computerStepToken?.(platformId) ?? null,
          taskPausedByInput(this.taskCoordinator?.latest(platformId))) }
      }
    }
  }

  /** Only computer tool metadata changes; the base system prompt remains unchanged. */
  private refreshComputerUseStepContext(platformId: string): void {
    const embed = this.embeds.get(platformId)?.embed
    if (!embed || this.disposed) return
    const capability = this.getComputerUseCapability(platformId)
    embed.setPromptParts(buildTerminalPromptParts(this.environment, this.toolPrompt(platformId), platformId))
    embed.setComputerUseProtocolContext({ definitions: capability.actionDefinitions,
      stepToken: capability.available ? this.taskCoordinator.computerStepToken(platformId) : null })
  }

  private flushDeferredCommands(conversationId: string): void {
    if (this.deferredCommands.size === 0) return
    const before = this.deferredCommands.size
    for (const [messageId, command] of this.deferredCommands) {
      if (this.routeTaskCommand(command, conversationId)) {
        this.deferredCommands.delete(messageId)
        this.traceCommand(this.activePlatform, {
          event: 'deferred-flush', messageId, ownerConversationId: conversationId,
          waiting: this.deferredCommands.size
        })
      }
    }
    console.info(
      `[session] flushed deferred commands for ${conversationId}: ` +
        `${before - this.deferredCommands.size}/${before} accepted, ` +
        `${this.deferredCommands.size} still waiting`
    )
  }

  /**
   * Move the current conversation's injection ledger. A conversation without one is left alone:
   * its next send already carries the full prompt. Replans so due refreshes can travel with results.
   */
  private updateInjectionLedger(platformId: string, change: (ledger: InjectionLedger) => InjectionLedger): InjectionLedger | null {
    const entry = this.embeds.get(platformId)
    if (this.disposed || !entry) return null
    const current = this.conversationTools.injectionLedger(platformId, entry.conversationId)
    if (!current) return null
    const ledger = change(current)
    if (ledger === current) return current
    this.conversationTools.setInjectionLedger(platformId, entry.conversationId, ledger)
    entry.embed?.refreshInjectionPlan()
    return ledger
  }

  private recordContextUsage(platformId: string, entry: ContextUsageEntry): void {
    if (this.disposed) return
    if (entry.conversationId) {
      try { this.options.store.contextUsage.save(platformId, entry); return } catch { /* The first conversation row may not exist yet. */ }
    }
    const pending = this.pendingContextUsage.get(platformId) ?? new Map<string, ContextUsageEntry>()
    const previous = pending.get(entry.id)
    if (previous?.state !== 'sent') pending.set(entry.id, entry)
    if (pending.size > 500) pending.delete(pending.keys().next().value!)
    this.pendingContextUsage.set(platformId, pending)
  }

  private flushContextUsage(platformId: string, conversationId: string): void {
    const pending = this.pendingContextUsage.get(platformId)
    if (!pending) return
    for (const [id, entry] of pending) {
      try { this.options.store.contextUsage.save(platformId, { ...entry, conversationId: entry.conversationId ?? conversationId }); pending.delete(id) }
      catch { /* Keep observations pending until their exact conversation is persisted. */ }
    }
    if (!pending.size) this.pendingContextUsage.delete(platformId)
  }

  private captureConversationMessage(
    platformId: string,
    role: 'user' | 'assistant',
    text: string,
    sourceMessageId: string | null,
    attachments: ConversationImageAttachmentInput[] = [],
    focusTurnId?: string
  ): void {
    if (text.trim() === '' && attachments.length === 0) return
    const characters = role === 'assistant' ? focusTextWithoutPresentation(text).length : text.length
    this.updateInjectionLedger(platformId, ledger => addInjectionTraffic(ledger, characters))
    const conversationId = this.embeds.get(platformId)?.conversationId ?? null
    if (conversationId) {
      const savedId = this.options.store.appendConversationMessage(
        conversationId,
        role,
        text,
        sourceMessageId,
        Date.now(),
        attachments
      )
      if (role === 'user') {
        this.focusChat.linkUser(platformId, focusTurnId, savedId)
        if (supportsFocusView(platformId)) writeFocusDiagnostic({ sessionId: this.id, platformId, conversationId },
          { event: 'user-stored', turnId: focusTurnId, messageId: savedId, attachmentCount: attachments.length,
            savedAttachmentCount: savedId ? this.options.store.countMessageAttachments(savedId) : 0 })
      }
      return
    }
    const pending = this.pendingConversationMessages.get(platformId) ?? []
    pending.push({ role, text, sourceMessageId, attachments, focusTurnId })
    this.pendingConversationMessages.set(platformId, pending)
  }

  private flushPendingConversationMessages(platformId: string, conversationId: string): void {
    if (platformId === 'gemini') this.bindPendingGeminiHomeBaseline(conversationId)
    const pending = this.pendingConversationMessages.get(platformId)
    if (!pending || pending.length === 0) return
    for (const message of pending) {
      const savedId = this.options.store.appendConversationMessage(
        conversationId,
        message.role,
        message.text,
        message.sourceMessageId,
        Date.now(),
        message.attachments
      )
      if (message.role === 'user') {
        this.focusChat.linkUser(platformId, message.focusTurnId, savedId)
        if (supportsFocusView(platformId)) writeFocusDiagnostic({ sessionId: this.id, platformId, conversationId },
          { event: 'user-stored', turnId: message.focusTurnId, messageId: savedId, attachmentCount: message.attachments.length,
            savedAttachmentCount: savedId ? this.options.store.countMessageAttachments(savedId) : 0 })
      }
    }
    this.pendingConversationMessages.delete(platformId)
  }
  /**
   * Remember what the user asked for.
   *
   * Called on EVERY interceptor push, because that is the only place the page reports
   * the user's own words â€” the main process never sees the composer. The comparison
   * against the previous value is what keeps it from being a write per event, and the
   * blank check matters because a `sent` report can legitimately carry nothing.
   */
  private captureGoal(sentText: string | null): void {
    const text = (sentText ?? '').trim()
    if (text === '' || text === this.pendingGoal) return
    this.pendingGoal = text

    const conversationId = this.embed.getState().conversationId
    if (conversationId) {
      this.flushPendingGoal(conversationId)
      return
    }

    // No id yet (the first message of a new chat): `onConversation` will fire once the
    // SPA assigns one, and flushPendingGoal() writes it then.
  }

  /** Persist the captured goal, if there is one and the conversation is known. */
  private flushPendingGoal(conversationId: string): void {
    if (this.pendingGoal === '') return
    if (this.options.store.setGoal(conversationId, this.pendingGoal)) {
      this.broadcastConversations()
    }
  }

  currentMachineConversations(): Conversation[] {
    const hostId = this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId
    return this.options.store.list(this.environmentScope.scope, this.options.portable && this.environmentScope.scope === 'local' ? undefined : hostId)
  }

  async refreshFromSidebar(): Promise<Conversation[]> {
    const entry = this.activeEmbed()
    const scraped = await this.embed.scrapeConversations()
    if (scraped.length > 0) {
      let summaryChanged = false
      const normalized = scraped.map((item) => {
        const cleanTitle = normalizePlatformConversationTitle(entry.platform.id, item.title, entry.platform.label)
        if (item.id === entry.conversationId) {
          if (entry.title) return { ...item, title: entry.title }
          if (cleanTitle) {
            entry.title = cleanTitle
            entry.ignoredStaleTitle = undefined
            summaryChanged = true
            return { ...item, title: cleanTitle }
          }
          return { ...item, title: '' }
        }
        const existingTitle = normalizePlatformConversationTitle(
          entry.platform.id,
          this.options.store.conversationTitle(item.id),
          entry.platform.label
        )
        return { ...item, title: existingTitle || cleanTitle }
      })
      this.options.store.upsertMany(normalized)
      if (summaryChanged) this.options.onSummaryChanged()
    }
    return this.currentMachineConversations()
  }

  applyExecutionMode(mode: ExecutionMode): AutomationState {
    const state = this.runner.setMode(mode)
    this.options.store.setSetting(SETTING_EXECUTION_MODE, mode)
    this.embed.setBaselinePolicy(mode === 'auto')
    this.send(IpcChannels.automationChanged, state)
    return state
  }

  setPaused(paused: boolean): AutomationState {
    if (paused) { this.mailNotifications?.cancel(); this.toolPromptReads?.cancel(); this.scheduledTaskTools?.cancel() }
    if (paused) this.scheduledSendAbort?.abort()
    const state = this.runner.setPaused(paused)
    this.taskCoordinator.setPaused(paused)
    void this.taskProgression?.wake()
    this.send(IpcChannels.automationChanged, state)
    this.options.onSummaryChanged()
    if (!paused) this.options.scheduledTasks?.wake()
    return state
  }

  /** Apply to this session's current/cached platforms, and persist with its row. */
  setPromptInjectionEnabled(enabled: boolean): InterceptorStatus {
    this.promptInjectionEnabled = enabled
    for (const entry of this.embeds.values()) entry.embed?.setPromptInjectionEnabled(enabled)
    this.options.onSummaryChanged()
    return this.embed.getInterceptorStatus()
  }

  async setTerminalCwd(path: string): Promise<TerminalState> {
    const { state } = await this.changeTerminalCwd(path)
    return state
  }

  async changeTerminalCwd(path: string): Promise<{ state: TerminalState; ok: boolean }> {
    const target = path.trim()
    if (this.web2term?.transport.needsDirectory) {
      await this.web2term.locateDirectory(target)
      return { state: this.runner.getTerminalState(), ok: !this.web2term.transport.needsDirectory }
    }
    const remote = this.remoteShell
    const result = await this.runner.setTerminalCwd(path)

    // Mirror the resolved directory to the interactive SSH terminal after a successful model-side cd.
    if (result.ok && remote !== null && remote === this.remoteShell && remote.alive && remote.cwd) {
      await this.ssh.setPtyCwd(remote.cwd)
    }

    await this.probeEnvironment()
    return result
  }

  private portableDirectoryNeedsLocation(): boolean {
    if (!this.options.portable) return false
    if (this.options.portable.awaitingDirectory) return true
    return !realDirectory(this.runner?.getLocalWorkingDirectory() ?? '')
  }

  private portableLocalUnavailable(): string | null {
    if (!this.options.portable) return null
    if (this.ssh?.getState().attached) return '请先重新连接原 SSH 主机。'
    if (this.portableDirectoryNeedsLocation()) return '请先定位此对话的本机目录。'
    return null
  }

  private targetAvailableForExecution(): boolean {
    return !this.options.portable || (this.web2term ? this.web2term.alive : this.ssh?.getState().attached
      ? !!this.remoteShell?.alive : !this.portableLocalUnavailable())
  }

  portableLocalState(): { reference: string; directory: string | null } | null {
    const portable = this.options.portable
    if (!portable) return null
    return { reference: portable.localReference, directory: this.portableDirectoryNeedsLocation() ? null : this.runner.getLocalWorkingDirectory() }
  }

  setPortableLocalReference(reference: string): void {
    if (this.options.portable) this.options.portable.localReference = reference
  }

  portableSshReconnectEndpoint(): string {
    const endpoint = this.ssh.connectionEndpoint
    return endpoint ? portableSshEndpointKey(endpoint.hostId, endpoint) : ''
  }

  bindPortableLocalDirectory(path: string): void {
    if (!this.options.portable || this.web2term || this.ssh.getState().attached || !this.portableDirectoryNeedsLocation()) {
      throw new Error('当前对话无需定位本机目录。')
    }
    if (this.runner.hasInFlightWork()) throw new Error('请等待当前命令结束后再定位目录。')
    const directory = realDirectory(path)
    if (!directory) throw new Error('所选目录已不可用，请重新选择。')
    this.options.store.bindPortableSessionDirectory(this.id, this.options.portable.localReference, directory)
    this.options.portable.awaitingDirectory = false
    this.runner.bindLocalWorkingDirectory(directory)
    this.refreshComputerUseCapabilities()
    this.options.onSummaryChanged()
    this.options.scheduledTasks?.wake()
    void this.probeEnvironment()
  }

  portableExitWork(): string[] {
    const work: string[] = []
    if (this.hasActiveRuntimeWork() || this.hasModelPageWork() || this.aiOutboundQueue.state().pending > 0) work.push('会话任务')
    if ([...this.compactions.values()].some(item => item.inProgress || item.busy)) work.push('生成交接文档')
    if (this.ssh.hasUnconfirmedPtyCommand) work.push('主终端（SSH 命令待确认）')
    for (const task of this.backgroundTasks.getState().tasks) {
      if (task.status === 'running' || task.status === 'checking') work.push(`后台任务：${task.name}`)
    }
    work.push(...this.extraTerminals.activeCommandTitles())
    return work
  }

  /** Pace the loop without touching any stored state or the environment probe. */
  setTerminalSendDelay(seconds: number): TerminalState {
    const value = Number.isFinite(seconds) ? Math.min(Math.max(Math.floor(seconds), 0), 600) : 0
    this.preferredSendDelaySeconds = value
    this.sendDelayCustomized = true
    const state = this.runner.setSendDelay(value)
    this.mountedTerminals.notifyDefaultSendDelayChanged()
    this.options.onSummaryChanged()
    return state
  }

  /** The live command shell determines the owner, rather than a stale environment probe. */
  private notesTarget(): Omit<TerminalNotes, 'text' | 'legacyText'> {
    if (this.web2term) {
      const directory = this.web2term.alive ? this.web2term.cwd : ''
      return { projectId: this.projectId, scope: 'ssh', hostId: this.web2term.hostId, label: this.web2term.binding.deviceName || this.web2term.binding.agentId,
        directory, directoryKey: normalizeTerminalNotesDirectory('ssh', directory, this.web2term.kind) }
    }
    const ssh = this.ssh?.getState()
    if (ssh?.attached) {
      const directory = this.remoteShell?.alive ? this.remoteShell.cwd || ssh.modelCwd : ''
      return {
        projectId: this.projectId, scope: 'ssh', hostId: ssh.hostId ?? '', label: ssh.name || ssh.target || '远端主机',
        directory, directoryKey: normalizeTerminalNotesDirectory('ssh', directory)
      }
    }
    const directory = this.runner?.getTerminalState().cwd ?? this.lastPersistedLocalCwd
    return {
      projectId: this.projectId, scope: 'local', label: '本机', directory,
      ...this.options.store.localNoteOrigin(this.options.localMachineId, directory)
    }
  }

  currentNotes(): TerminalNotes {
    const target = this.notesTarget()
    const store = this.options.store
    const saved = store.getSavedTerminalNote(target)
    const legacyText = saved === null
      ? target.scope === 'ssh' ? this.options.store.getSshNote(target.hostId) : this.options.store.getSetting(SETTING_LOCAL_NOTES) ?? ''
      : ''
    const account = this.options.terminalNoteAccount?.()
    const ownerKey = terminalNotesOwnerKey(target)
    const link = saved !== null && account && store.terminalNoteLink(ownerKey, account)
    const notes: TerminalNotes = {
      ...target,
      ...(projectAttachmentEnabled(target.projectId) ? { projectAttachment: true } : {}),
      text: saved ?? '',
      legacyText
    }
    if (link && account) {
      const conflict = this.options.terminalNoteHasConflict?.(ownerKey, account, link.noteId, link.remoteRevision)
      notes.accountLink = link.pendingContent === null ? 'synced' : conflict ? 'conflict' : 'pending'
      notes.accountNoteId = link.noteId
    }
    return notes
  }

  /** Called after target changes and after another session saves this same note. */
  private refreshDirectoryNotes(force = false): void {
    if (this.disposed) return
    // Older remote sessions may establish their saved directory only after
    // reconnecting. Broadcast any inherited note to already open project chats.
    const inherited = this.projectId && this.options.store.inheritWorkspaceProjectNote(this.projectId, [this.notesTarget()])
    const notes = this.currentNotes()
    const previous = this.lastDirectoryNotes
    if (!force && !inherited && previous && terminalNotesOwnerKey(previous) === terminalNotesOwnerKey(notes)
      && previous.text === notes.text && previous.legacyText === notes.legacyText
      && previous.accountLink === notes.accountLink
      && previous.accountNoteId === notes.accountNoteId
      && previous.scope === notes.scope && previous.hostId === notes.hostId
      && previous.directory === notes.directory && previous.label === notes.label) return
    this.lastDirectoryNotes = notes
    this.environment = {
      ...this.environment,
      workingDirectory: notes.directory,
      extraNotes: notes.projectAttachment ? '' : notes.text,
      projectNotesVersion: notes.projectAttachment && notes.projectId && notes.text.trim()
        ? projectNotesVersion(notes.projectId, notes.text)
        : undefined
    }
    this.syncEnvironmentWithMountedTerminals()
    for (const entry of this.embeds.values()) {
      entry.embed?.setPromptParts(buildTerminalPromptParts(this.environment, this.toolPrompt(entry.platform.id), entry.platform.id))
    }
    this.send(IpcChannels.terminalNotesChanged, notes)
    this.send(IpcChannels.environmentChanged, { ...this.environment })
    if (this.mountedTerminals.hasAny()) this.send(IpcChannels.mountedTerminalsChanged, this.getMountedTerminalsState())
    this.syncActiveCommandBadge()
    if (inherited) this.options.onTerminalNotesSaved(notes)
  }

  refreshTerminalNotesForOwner(owner?: TerminalNotesOwner | string): void {
    const ownerKey = typeof owner === 'string' ? owner : owner && terminalNotesOwnerKey(owner)
    if (!this.disposed && (!ownerKey || terminalNotesOwnerKey(this.notesTarget()) === ownerKey)) this.refreshDirectoryNotes()
  }

  applyTerminalNotes(raw: string, expectedOwner: TerminalNotesOwner, expectedText?: string, remote?: AccountTerminalNote): TerminalNotes {
    const target = this.notesTarget()
    if (!canEditTerminalNotes(target)) throw new Error('当前机器或工作目录尚未确定，无法保存说明。')
    if (!expectedOwner || terminalNotesOwnerKey(expectedOwner) !== terminalNotesOwnerKey(target)) {
      throw new Error('所属项目或工作目录已变化，请确认后重新保存说明。')
    }
    if (expectedText !== undefined && this.currentNotes().text !== expectedText) {
      throw new Error('目标说明有新修改，请确认后重新导入。')
    }
    const text = raw.trim() === '' ? '' : raw
    this.options.store.saveTerminalNote(target, text, this.options.terminalNoteAccount?.() ?? null, remote)
    this.refreshDirectoryNotes()
    this.options.onTerminalNotesSaved(target)
    return this.currentNotes()
  }

  /**
   * Every saved MySQL connection for whichever machine the terminal is driving.
   *
   * Connections describe ONE database on ONE machine, and a machine keeps a list of
   * them. The passwords are decrypted here so the dialog can show them back; they
   * never leave this process except on their way into that dialog.
   */
  listMysqlConnections(): MysqlConnectionsState {
    return this.readMysqlConnectionsState()
  }

  /**
   * Persist one connection for the machine in charge.
   *
   * A draft with no id is a new connection and gets one here, before the write — the id
   * is generated rather than read back, so the caller can open a tab on it without a
   * second round trip. An empty password keeps the stored secret.
   */
  saveMysqlConnection(draft: MysqlConnectionDraft): MysqlSaveResult {
    const machineKey = this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId
    const id = typeof draft?.id === 'string' && draft.id.trim() !== '' ? draft.id.trim() : randomUUID()
    const typed = String(draft?.password ?? '')
    this.options.store.upsertMysqlConnection({
      id,
      scope: this.environmentScope.scope,
      hostId: machineKey,
      name: String(draft?.name ?? '').trim(),
      host: String(draft?.host ?? '').trim(),
      port: Number.isFinite(Number(draft?.port)) ? Math.max(1, Math.min(65535, Math.trunc(Number(draft.port)))) : 3306,
      username: String(draft?.username ?? '').trim(),
      secret: typed === '' ? '' : encryptSecret(typed),
      database: String(draft?.database ?? '').trim()
    })
    const state = this.readMysqlConnectionsState()
    this.send(IpcChannels.mysqlConnChanged, state)
    return { ...state, id }
  }

  removeMysqlConnection(id: string): MysqlConnectionsState {
    this.options.store.removeMysqlConnection(String(id ?? ''))
    const state = this.readMysqlConnectionsState()
    this.send(IpcChannels.mysqlConnChanged, state)
    return state
  }

  /** Read every stored connection for the machine in charge and decrypt its password. */
  /**
   * Ask one connection which databases it can see.
   *
   * This is the first thing in the app that actually talks to MySQL. It opens a
   * short-lived connection, runs SHOW DATABASES, and closes it — nothing is cached and
   * nothing is written, so a failure here cannot leave the stored connection changed.
   *
   * An empty password means "use the stored one" for an existing row, the same rule the
   * save path uses, so the dropdown works on a connection that was opened without
   * retyping its password.
   */
  async listMysqlDatabases(draft: MysqlConnectionDraft): Promise<MysqlDatabaseList> {
    const host = String(draft?.host ?? '').trim()
    if (host === '') return { ok: false, databases: [], message: '请先填写主机地址。' }

    const rawPort = Number(draft?.port)
    const port = Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306
    let connection: Connection | null = null
    try {
      connection = await createConnection({
        host,
        port,
        user: String(draft?.username ?? '').trim(),
        password: this.mysqlPasswordFor(draft),
        // No database: the point is to list them, and naming one that does not exist
        // would fail the connection outright.
        connectTimeout: 8000
      })
      const [rows] = await connection.query('SHOW DATABASES')
      const databases = (Array.isArray(rows) ? rows : [])
        .map((row) => {
          const record = row as Record<string, unknown>
          const value = record.Database ?? Object.values(record)[0]
          return typeof value === 'string' ? value : ''
        })
        .filter((name) => name !== '')
        .sort((left, right) => left.localeCompare(right))
      return { ok: true, databases, message: '' }
    } catch (error) {
      return { ok: false, databases: [], message: mysqlErrorMessage(error) }
    } finally {
      if (connection) await connection.end().catch(() => undefined)
    }
  }
  /**
   * Resolve the password to use for one connection draft.
   *
   * An empty password on a SAVED row means "use the stored one", the same rule the save
   * path uses. Shared by every query below so the three of them cannot drift apart.
   */
  private mysqlPasswordFor(draft: MysqlConnectionDraft): string {
    const typed = String(draft?.password ?? '')
    if (typed !== '') return typed
    const id = typeof draft?.id === 'string' ? draft.id.trim() : ''
    if (id === '') return ''
    const machineKey = this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId
    const stored = this.options.store
      .listMysqlConnections(this.environmentScope.scope, machineKey)
      .find((row) => row.id === id)
    if (!stored?.secret) return ''
    if (this.options.portable) {
      const rawPort = Number(draft?.port)
      const port = Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306
      if (stored.host !== String(draft?.host ?? '').trim() || stored.port !== port ||
          stored.username !== String(draft?.username ?? '').trim()) return ''
    }
    return decryptSecret(stored.secret)
  }

  /**
   * List the tables and views inside one database.
   *
   * INFORMATION_SCHEMA rather than SHOW TABLES, because the type and the comment are
   * part of what the list has to show and SHOW TABLES returns neither. The database name
   * is bound as a parameter, not interpolated, so it cannot break the query.
   */
  async listMysqlTables(draft: MysqlConnectionDraft, database: string): Promise<MysqlTableList> {
    const host = String(draft?.host ?? '').trim()
    const db = String(database ?? '').trim()
    if (host === '') return { ok: false, tables: [], message: '请先填写主机地址。' }
    if (db === '') return { ok: false, tables: [], message: '请先选择默认数据库。' }
    const rawPort = Number(draft?.port)
    const port = Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306
    let connection: Connection | null = null
    try {
      connection = await createConnection({
        host,
        port,
        user: String(draft?.username ?? '').trim(),
        password: this.mysqlPasswordFor(draft),
        database: db,
        connectTimeout: 8000
      })
      const [rows] = await connection.query(
        'SELECT TABLE_NAME, TABLE_TYPE, TABLE_COMMENT FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME',
        [db]
      )
      const tables = (Array.isArray(rows) ? rows : []).map((row) => {
        const record = row as Record<string, unknown>
        return {
          name: String(record.TABLE_NAME ?? ''),
          type: String(record.TABLE_TYPE ?? ''),
          comment: String(record.TABLE_COMMENT ?? '')
        }
      })
      return { ok: true, tables: tables.filter((table) => table.name !== ''), message: '' }
    } catch (error) {
      return { ok: false, tables: [], message: mysqlErrorMessage(error) }
    } finally {
      if (connection) await connection.end().catch(() => undefined)
    }
  }

  /**
   * Read a page of rows from one table.
   *
   * Capped deliberately. A viewer that pulled an entire table would hang the renderer on
   * the first large one, and the row count is not known before the query runs. Identifiers
   * are quoted with backticks and any backtick inside them is doubled, which is the escape
   * MySQL defines; a value cannot be bound in place of a table name.
   */
  async queryMysqlTable(draft: MysqlConnectionDraft, database: string, table: string): Promise<MysqlTableData> {
    const host = String(draft?.host ?? '').trim()
    const db = String(database ?? '').trim()
    const target = String(table ?? '')
    const empty = { sql: '', columns: [], columnComments: [], columnTypes: [], columnCommentsMessage: '', rows: [], rowKeys: [], rowDeleteMessage: '', columnEditable: [], truncated: false }
    if (host === '') return { ...empty, ok: false, message: '请先填写主机地址。' }
    if (db === '') return { ...empty, ok: false, message: '请先选择默认数据库。' }
    if (target.trim() === '') return { ...empty, ok: false, message: '请先选择要查看的表。' }
    const limit = 200
    const quote = (name: string): string => '`' + name.replace(/`/g, '``') + '`'
    const rawPort = Number(draft?.port)
    const port = Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306
    let connection: Connection | null = null
    let executedSql = ''
    try {
      connection = await createConnection({
        host,
        port,
        user: String(draft?.username ?? '').trim(),
        password: this.mysqlPasswordFor(draft),
        database: db,
        // Keep server date/time text and precision; never interpret it in the machine's timezone.
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
        connectTimeout: 8000
      })
      executedSql = `SELECT * FROM ${quote(db)}.${quote(target)} LIMIT ${limit + 1}`
      const [rows, fields] = await connection.query({ sql: executedSql, timeout: 8000 })
      const raw = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : []
      const truncated = raw.length > limit
      const page = truncated ? raw.slice(0, limit) : raw
      const columns = (fields ?? []).map((field) => field.name)
      let columnComments = columns.map(() => '')
      let columnTypes = columns.map(() => '')
      let columnCommentsMessage = ''
      let rowDeleteMessage = ''
      let rowKeys: Array<MysqlRowKey | null> = page.map(() => null)
      let columnEditable = columns.map(() => false)
      try {
        const metadata = await readMysqlColumnMetadata(connection, db, target)
        const descriptions = mysqlColumnDescriptions(columns, metadata)
        columnComments = descriptions.columnComments
        columnTypes = descriptions.columnTypes
        rowDeleteMessage = mysqlRowDeleteUnavailable(metadata)
        columnEditable = mysqlColumnsEditable(columns, metadata)
        if (!rowDeleteMessage) rowKeys = page.map((row) => mysqlRowKey(row, metadata))
      } catch (error) {
        columnCommentsMessage = `字段信息读取失败：${mysqlErrorMessage(error)}`
        rowDeleteMessage = '主键读取失败，暂不支持删除记录。'
      }
      const cells = page.map((row) =>
        columns.map((column, columnIndex) => formatMysqlCell(row[column], fields?.[columnIndex]))
      )
      return { ok: true, sql: executedSql, columns, columnComments, columnTypes, columnCommentsMessage, rows: cells, rowKeys, rowDeleteMessage, columnEditable, truncated, message: '' }
    } catch (error) {
      return { ...empty, ok: false, sql: executedSql, message: mysqlErrorMessage(error) }
    } finally {
      if (connection) await connection.end().catch(() => undefined)
    }
  }

  async deleteMysqlTableRow(draft: MysqlConnectionDraft, database: string, table: string, key: MysqlRowKey): Promise<MysqlRowDeleteResult> {
    const host = String(draft?.host ?? '').trim()
    const db = String(database ?? '').trim()
    const target = String(table ?? '')
    if (!host || !db || target.trim() === '') return { ok: false, affectedRows: 0, message: '请先填写连接信息并选择数据表。' }
    const rawPort = Number(draft?.port)
    let connection: Connection | null = null
    try {
      connection = await createConnection({
        host, port: Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306,
        user: String(draft?.username ?? '').trim(), password: this.mysqlPasswordFor(draft),
        database: db, connectTimeout: 8000
      })
      return await deleteMysqlRowWithConnection(connection, db, target, key)
    } catch (error) {
      return { ok: false, affectedRows: 0, message: `删除操作失败，请刷新表数据确认当前状态：${mysqlErrorMessage(error)}` }
    } finally {
      if (connection) await connection.end().catch(() => undefined)
    }
  }

  /** Edit one cell of the record identified by its complete primary key. */
  async updateMysqlTableCell(draft: MysqlConnectionDraft, database: string, table: string, key: MysqlRowKey, column: string, value: string | null): Promise<MysqlCellUpdateResult> {
    const failed = (message: string): MysqlCellUpdateResult => ({ ok: false, message, columns: [], row: null, rowKey: null })
    const host = String(draft?.host ?? '').trim()
    const db = String(database ?? '').trim()
    const target = String(table ?? '')
    if (!host || !db || target.trim() === '') return failed('请先填写连接信息并选择数据表。')
    if (typeof column !== 'string' || column === '') return failed('请选择要编辑的字段。')
    const rawPort = Number(draft?.port)
    let connection: Connection | null = null
    try {
      connection = await createConnection({
        host, port: Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306,
        user: String(draft?.username ?? '').trim(), password: this.mysqlPasswordFor(draft),
        database: db, connectTimeout: 8000,
        // Same rendering as the table query, so the row read back matches the grid.
        dateStrings: true, supportBigNumbers: true, bigNumberStrings: true
      })
      return await updateMysqlCellWithConnection(connection, db, target, key, column, value)
    } catch (error) {
      return failed(`更新失败：${mysqlErrorMessage(error)}`)
    } finally {
      if (connection) await connection.end().catch(() => undefined)
    }
  }

  /** Run one SQL statement against the selected database and return a bounded result preview. */
  async executeMysqlSql(draft: MysqlConnectionDraft, database: string, sql: string): Promise<MysqlSqlExecutionResult> {
    const empty = { columns: [], rows: [], affectedRows: null, truncated: false }
    const host = String(draft?.host ?? '').trim()
    const db = String(database ?? '').trim()
    const statement = String(sql ?? '').trim()
    if (!host) return { ...empty, ok: false, message: '请先填写主机地址。' }
    if (!db) return { ...empty, ok: false, message: '请先选择数据库。' }
    if (!statement) return { ...empty, ok: false, message: '请输入要执行的 SQL。' }
    if (statement.length > 100000) return { ...empty, ok: false, message: 'SQL 语句超过 100000 字符的长度限制。' }
    const rawPort = Number(draft?.port)
    const port = Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306
    let connection: Connection | null = null
    try {
      connection = await createConnection({
        host,
        port,
        user: String(draft?.username ?? '').trim(),
        password: this.mysqlPasswordFor(draft),
        database: db,
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
        connectTimeout: 8000,
        multipleStatements: false
      })
      const [result, fields] = await connection.query({ sql: statement, timeout: 15000, rowsAsArray: true })
      if (!Array.isArray(result)) {
        const affectedRows = typeof (result as { affectedRows?: unknown }).affectedRows === 'number'
          ? (result as { affectedRows: number }).affectedRows : 0
        return { ...empty, ok: true, affectedRows, message: '' }
      }
      const columns = (fields ?? []).map((field) => field.name)
      const limit = 200
      const truncated = result.length > limit
      const rows = (result as unknown[][]).slice(0, limit).map((record) =>
        columns.map((_, columnIndex) => formatMysqlCell(record[columnIndex], fields?.[columnIndex]))
      )
      return { ok: true, columns, rows, affectedRows: null, truncated, message: '' }
    } catch (error) {
      return { ...empty, ok: false, message: mysqlErrorMessage(error) }
    } finally {
      if (connection) await connection.end().catch(() => undefined)
    }
  }

  /** Execute one CREATE TABLE statement on the selected MySQL database. */
  async createMysqlTable(draft: MysqlConnectionDraft, database: string, sql: string): Promise<{ ok: boolean; message: string }> {
    const host = String(draft?.host ?? '').trim()
    const db = String(database ?? '').trim()
    const statement = String(sql ?? '').trim()
    if (host === '') return { ok: false, message: '请先填写主机地址。' }
    if (db === '') return { ok: false, message: '请先选择默认数据库。' }
    if (!/^CREATE\s+TABLE\b/i.test(statement)) return { ok: false, message: '这里只能执行 CREATE TABLE 建表语句。' }
    const rawPort = Number(draft?.port)
    const port = Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306
    let connection: Connection | null = null
    try {
      connection = await createConnection({
        host,
        port,
        user: String(draft?.username ?? '').trim(),
        password: this.mysqlPasswordFor(draft),
        database: db,
        connectTimeout: 8000,
        multipleStatements: false
      })
      await connection.query({ sql: statement, timeout: 15000 })
      return { ok: true, message: '' }
    } catch (error) {
      return { ok: false, message: mysqlErrorMessage(error) }
    } finally {
      if (connection) await connection.end().catch(() => undefined)
    }
  }

  /** Drop one table or view from the selected MySQL database. */
  async dropMysqlTable(draft: MysqlConnectionDraft, database: string, table: string, type: string): Promise<{ ok: boolean; message: string }> {
    const host = String(draft?.host ?? '').trim()
    const db = String(database ?? '').trim()
    const target = String(table ?? '')
    if (host === '') return { ok: false, message: '请先填写主机地址。' }
    if (db === '') return { ok: false, message: '请先选择默认数据库。' }
    if (target.trim() === '') return { ok: false, message: '请先选择要删除的表。' }
    const quote = (name: string): string => '`' + name.replace(/`/g, '``') + '`'
    // A view has to be dropped with DROP VIEW; DROP TABLE on it fails rather than guessing.
    const keyword = String(type ?? '').toUpperCase() === 'VIEW' ? 'VIEW' : 'TABLE'
    const rawPort = Number(draft?.port)
    const port = Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306
    let connection: Connection | null = null
    try {
      connection = await createConnection({
        host,
        port,
        user: String(draft?.username ?? '').trim(),
        password: this.mysqlPasswordFor(draft),
        database: db,
        connectTimeout: 8000,
        multipleStatements: false
      })
      await connection.query({ sql: `DROP ${keyword} ${quote(db)}.${quote(target)}`, timeout: 15000 })
      return { ok: true, message: '' }
    } catch (error) {
      return { ok: false, message: mysqlErrorMessage(error) }
    } finally {
      if (connection) await connection.end().catch(() => undefined)
    }
  }

  /** Read the CREATE statement returned by MySQL, including view definitions. */
  async getMysqlTableDdl(draft: MysqlConnectionDraft, database: string, table: string): Promise<MysqlTableDdl> {
    const host = String(draft?.host ?? '').trim()
    const db = String(database ?? '').trim()
    const target = String(table ?? '')
    if (host === '') return { ok: false, ddl: '', message: '请先填写主机地址。' }
    if (db === '') return { ok: false, ddl: '', message: '请先选择默认数据库。' }
    if (target.trim() === '') return { ok: false, ddl: '', message: '请先选择要查看的表。' }
    const quote = (name: string): string => '`' + name.replace(/`/g, '``') + '`'
    const rawPort = Number(draft?.port)
    const port = Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306
    let connection: Connection | null = null
    try {
      connection = await createConnection({
        host,
        port,
        user: String(draft?.username ?? '').trim(),
        password: this.mysqlPasswordFor(draft),
        database: db,
        connectTimeout: 8000
      })
      const [rows] = await connection.query({
        sql: `SHOW CREATE TABLE ${quote(db)}.${quote(target)}`,
        timeout: 8000
      })
      const record = Array.isArray(rows) ? rows[0] as Record<string, unknown> | undefined : undefined
      const ddl = record?.['Create Table'] ?? record?.['Create View']
      if (typeof ddl !== 'string' || ddl.trim() === '') {
        return { ok: false, ddl: '', message: '服务器未返回该表的 DDL。' }
      }
      return { ok: true, ddl, message: '' }
    } catch (error) {
      return { ok: false, ddl: '', message: mysqlErrorMessage(error) }
    } finally {
      if (connection) await connection.end().catch(() => undefined)
    }
  }

  /** Export schema only, after the user chooses one local SQL file. */
  async exportMysqlDatabaseDdl(draft: MysqlConnectionDraft, database: string): Promise<MysqlDdlExportResult> {
    const empty = { ok: false, canceled: false, tableCount: 0, filePath: '', message: '' }
    const host = String(draft?.host ?? '').trim()
    const db = String(database ?? '').trim()
    if (host === '') return { ...empty, message: '请先填写主机地址。' }
    if (db === '') return { ...empty, message: '请先选择默认数据库。' }
    let connection: Connection | null = null
    try {
      // Capture credentials before the save dialog: the active machine may change meanwhile.
      const rawPort = Number(draft?.port)
      const options = {
        host,
        port: Number.isFinite(rawPort) && rawPort > 0 ? Math.trunc(rawPort) : 3306,
        user: String(draft?.username ?? '').trim(),
        password: this.mysqlPasswordFor(draft),
        database: db,
        connectTimeout: 8000,
        multipleStatements: false
      }
      const saveOptions = {
        title: '导出全部表 DDL',
        defaultPath: db.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') + '-ddl.sql',
        filters: [{ name: 'SQL 文件', extensions: ['sql'] }]
      }
      const window = this.window
      const destination = window && !window.isDestroyed()
        ? await dialog.showSaveDialog(window, saveOptions)
        : await dialog.showSaveDialog(saveOptions)
      if (destination.canceled || !destination.filePath) return { ...empty, canceled: true }
      if (this.disposed) return { ...empty, message: '原会话已关闭，请重新打开工具。' }

      connection = await createConnection(options)
      const exported = await readMysqlDatabaseDdl(connection, db)
      // Finish reading every table before writing, so a query failure cannot save a partial schema.
      await writeFile(destination.filePath, exported.sql, 'utf8')
      return { ok: true, canceled: false, tableCount: exported.tableCount, filePath: destination.filePath, message: '' }
    } catch (error) {
      return { ...empty, message: mysqlErrorMessage(error) }
    } finally {
      if (connection) await connection.end().catch(() => undefined)
    }
  }

  listRedisConnections(): RedisConnectionsState {
    return this.readRedisConnectionsState()
  }

  saveRedisConnection(draft: RedisConnectionDraft): RedisSaveResult {
    const connection = normalizeRedisDraft(draft)
    const machineKey = this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId
    if (connection.id && !this.options.store.listRedisConnections(this.environmentScope.scope, machineKey).some((row) => row.id === connection.id)) {
      throw new Error('连接已被删除或已切换机器，请重新打开连接。')
    }
    const secret = encryptSecret(connection.password)
    if (connection.password && !secret) throw new Error('系统密码加密不可用，连接未保存。')
    const id = connection.id || randomUUID()
    this.options.store.upsertRedisConnection({
      id, scope: this.environmentScope.scope, hostId: machineKey, name: connection.name,
      host: connection.host, port: connection.port, username: connection.username,
      secret, database: connection.database, tls: connection.tls
    })
    const state = this.readRedisConnectionsState()
    this.send(IpcChannels.redisConnChanged, state)
    return { ...state, id }
  }

  removeRedisConnection(id: string): RedisConnectionsState {
    const machineKey = this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId
    this.options.store.removeRedisConnection(String(id ?? ''), this.environmentScope.scope, machineKey)
    const state = this.readRedisConnectionsState()
    this.send(IpcChannels.redisConnChanged, state)
    return state
  }

  private readRedisConnectionsState(): RedisConnectionsState {
    const hostId = this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId
    const connections = this.options.store.listRedisConnections(this.environmentScope.scope, hostId).map(({ secret, ...row }) => {
      const password = decryptSecret(secret)
      if (secret && !password && !this.options.portable) throw new Error('已保存的 Redis 密码无法解密，请检查系统加密服务。')
      const needsAuthorization = this.options.portable && !password && (secret ||
        this.options.store.getSetting(`credentialRequired:redis:${row.id}`) === '1')
      return { ...row, password, scope: this.environmentScope.scope, hostId, ...(needsAuthorization ? { needsAuthorization: true } : {}) }
    })
    return { machineLabel: this.environmentScope.label, ownerKey: `${this.environmentScope.scope}:${hostId}`, connections,
      ...(this.options.portable ? { portable: true } : {}) }
  }

  testRedisConnection(draft: RedisConnectionDraft): Promise<RedisConnectionResult> {
    return this.redisReader.testConnection(draft)
  }

  scanRedisKeys(draft: RedisConnectionDraft, cursor: string, search: string): Promise<RedisKeyPage> {
    return this.redisReader.scanKeys(draft, cursor, search)
  }

  readRedisKey(draft: RedisConnectionDraft, keyId: string, cursor: string): Promise<RedisKeyData> {
    return this.redisReader.readKey(draft, keyId, cursor)
  }

  /* ---------------- nacos connections ---------------- */

  /** Every saved Nacos console for whichever machine the terminal is driving. */
  listNacosConnections(): NacosConnectionsState {
    return this.readNacosConnectionsState()
  }

  /**
   * Persist one console for the machine in charge.
   *
   * Same id rule as MySQL: a draft with no id is new and gets one here, so the caller can
   * open its tab without a second round trip. The address is normalized before it is
   * stored, so a saved row is always a URL the view can actually load.
   */
  saveNacosConnection(draft: NacosConnectionDraft): NacosSaveResult {
    const machineKey = this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId
    const id = typeof draft?.id === 'string' && draft.id.trim() !== '' ? draft.id.trim() : randomUUID()
    const url = normalizeNacosUrl(String(draft?.url ?? '')) ?? ''
    this.options.store.upsertNacosConnection({
      id,
      scope: this.environmentScope.scope,
      hostId: machineKey,
      name: String(draft?.name ?? '').trim(),
      url,
      namespace: String(draft?.namespace ?? '').trim()
    })
    const state = this.readNacosConnectionsState()
    this.send(IpcChannels.nacosConnChanged, state)
    return { ...state, id }
  }

  removeNacosConnection(id: string): NacosConnectionsState {
    this.options.store.removeNacosConnection(String(id ?? ''))
    const state = this.readNacosConnectionsState()
    this.send(IpcChannels.nacosConnChanged, state)
    return state
  }

  private readNacosConnectionsState(): NacosConnectionsState {
    const machineKey = this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId
    const connections = this.options.store.listNacosConnections(this.environmentScope.scope, machineKey).map((row) => ({
      id: row.id,
      scope: this.environmentScope.scope,
      hostId: machineKey,
      name: row.name,
      url: row.url,
      namespace: row.namespace,
      updatedAt: row.updatedAt
    }))
    return { machineLabel: this.environmentScope.label, connections }
  }

  private readMysqlConnectionsState(): MysqlConnectionsState {
    const machineKey = this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId
    const connections = this.options.store.listMysqlConnections(this.environmentScope.scope, machineKey).map(({ secret, ...row }) => {
      const password = secret === '' ? '' : decryptSecret(secret)
      const needsAuthorization = this.options.portable && !password && (secret ||
        this.options.store.getSetting(`credentialRequired:mysql:${row.id}`) === '1')
      return { ...row, scope: this.environmentScope.scope, hostId: machineKey,
        password, ...(needsAuthorization ? { needsAuthorization: true } : {}) }
    })
    return { machineLabel: this.environmentScope.label, connections, ...(this.options.portable ? { portable: true } : {}) }
  }
  listSshHosts(): SshHost[] {
    const hosts = this.options.store.listSshHosts()
    return this.options.portable ? hosts.map(host => ({ ...host,
      hasPassword: host.hasPassword && !!decryptSecret(this.options.store.getSshSecret(host.id)) })) : hosts
  }

  getSavedSshPassword(id: string): string | null {
    return decryptSecret(this.options.store.getSshSecret(id)) || null
  }

  removeSshHost(id: string): SshHost[] {
    this.options.store.removeSshHost(id)
    return this.options.store.listSshHosts()
  }

  resetSshTerminal(): SshState {
    this.sshTerminalResetting = this.ssh.getState().status === 'connected'
    return this.ssh.resetTerminal()
  }

  reconnectSsh(): SshState {
    const state = this.ssh.getState()
    if (!state.attached || state.status === 'connecting') return state
    this.runner.prepareTerminalReconnect()
    this.sshTerminalResetting = state.status === 'connected'
    const resumed = this.ssh.reconnect()
    if (resumed) return resumed

    // Restored panes have no in-memory credentials; resolve their saved host.
    const host = this.options.store.listSshHosts().find(item => item.id === state.hostId)
    if (!host) throw new Error('当前 SSH 主机配置已不存在，请通过“切换连接 → SSH 连接”重新选择主机。')
    const next = this.connectSsh({ ...host, password: '' }, this.sshCwd)
    if (next.status === 'error') throw new Error(next.message)
    return next
  }

  connectSsh(draft: SshHostDraft, resumeCwd = '', restoring = false): SshState {
    if (this.web2term) throw new Error('此会话使用 web2term，请通过 + 另建 SSH 会话。')
    const host = String(draft?.host ?? '').trim()
    const username = String(draft?.username ?? '').trim()
    const name = String(draft?.name ?? '').trim() || host
    const rawPort = Number(draft?.port)
    const port = Number.isFinite(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 22
    const typed = typeof draft?.password === 'string' ? draft.password : ''
    const proxy = normalizeProxy(String(draft?.proxy ?? '') || this.options.settings().sshProxy)

    if (host === '' || username === '') {
      return {
        ...EMPTY_SSH_STATE,
        status: 'error',
        attached: true,
        message: '需要填写主机地址和用户名',
        lines: [{ kind: 'error', text: '需要填写主机地址和用户名' }]
      }
    }

    const id = typeof draft?.id === 'string' && draft.id !== '' ? draft.id : randomUUID()
    const previousSshState = this.ssh.getState()
    const password = typed || decryptSecret(this.options.store.getSshSecret(id, { host, port, username }))
    if (password === '') {
      const message = safeStorage.isEncryptionAvailable()
        ? '请输入密码（这台主机还没有保存过密码）'
        : '请输入密码（当前系统不支持安全保存密码，每次连接都需要重新输入）'
      return {
        ...EMPTY_SSH_STATE,
        status: 'error',
        attached: true,
        name,
        target: `${host}:${port}`,
        message,
        lines: [{ kind: 'error', text: message }]
      }
    }

    this.options.store.upsertSshHost({ id, name, host, port, username, proxy: String(draft?.proxy ?? ''), secret: encryptSecret(typed) })
    const requestedCwd = resumeCwd.trim()
    const reconnectCwd =
      requestedCwd !== '' ? requestedCwd : previousSshState.hostId === id ? this.sshCwd : ''
    return this.ssh.connect({ hostId: id, name, host, port, username, password, proxy }, reconnectCwd, reconnectCwd, false, false, restoring)
  }

  /** A connection key changes on a reconnect, never on cwd changes or ordinary output. */
  private syncRemoteRipgrep(): void {
    if (this.disposed) this.remoteRipgrep.observe(null)
    else if (this.web2term) {
      const key = this.web2term.connectionKey
      this.remoteRipgrep.observe(key, { transport: 'web2term', hostId: this.web2term.hostId,
        name: this.web2term.binding.deviceName || this.web2term.binding.agentId, target: this.web2term.binding.agentId })
    } else {
      const ssh = this.ssh?.getState()
      const key = ssh?.status === 'connected' ? this.ssh.connectionKey : null
      this.remoteRipgrep.observe(key, ssh ? { transport: 'ssh', hostId: ssh.hostId, name: ssh.name, target: ssh.target } : undefined)
    }
    if (this.remoteRipgrepSend && this.remoteRipgrep.getState()?.connectionId !== this.remoteRipgrepSend.connectionId) {
      this.remoteRipgrepSend.controller.abort()
    }
  }

  getRemoteRipgrepState(): RemoteRipgrepState | null {
    this.syncRemoteRipgrep()
    return this.remoteRipgrep.getState()
  }

  dismissRemoteRipgrep(request: unknown): boolean {
    if (!validRemoteRipgrepRequest(request) || this.disposed || !this.active || request.sessionId !== this.id) return false
    this.syncRemoteRipgrep()
    return this.remoteRipgrep.dismiss(request.connectionId)
  }

  async requestRemoteRipgrepInstall(request: unknown): Promise<RemoteRipgrepTaskResult> {
    const blocked = (message: string): RemoteRipgrepTaskResult => ({ status: 'blocked', message })
    if (!validRemoteRipgrepRequest(request) || this.disposed || !this.active || request.sessionId !== this.id ||
      request.platformId !== this.activePlatformId || request.conversationId !== this.embed.getState().conversationId) {
      return blocked('当前机器或 AI 对话已切换，请在当前连接的提示框中重新操作。')
    }
    const target = this.getRemoteRipgrepState()
    if (!target || target.connectionId !== request.connectionId) return blocked('远端连接已变化，请等待当前连接检查完成。')
    if (this.web2term ? !this.web2term.alive : !this.remoteShell?.alive) return blocked('远端命令终端尚未就绪，请等待连接恢复后再试。')
    if (this.focusSending || this.focusRevision || this.runner.hasInFlightWork() || this.taskRunning() ||
      this.mailNotifications?.busy || this.toolPromptReads?.busy || this.scheduledTaskTools?.busy) {
      return blocked('当前 AI 或终端正在处理任务，请结束后再点击“让 AI 安装”。')
    }
    const status = this.embed.getInterceptorStatus()
    if (!status.installed || !status.enabled || !status.promptInjectionEnabled) {
      return blocked('请先启用当前对话的终端模式和提示词注入，再让 AI 安装 rg。')
    }
    this.focusSending = true
    const embed = this.embed
    const sending = { connectionId: request.connectionId, controller: new AbortController() }
    this.remoteRipgrepSend = sending
    const current = (): boolean => !this.disposed && this.active && this.embed === embed && request.platformId === this.activePlatformId &&
      // A successful first send assigns the new conversation id while confirmation is pending.
      (request.conversationId === null || request.conversationId === embed.getState().conversationId) &&
      this.getRemoteRipgrepState()?.connectionId === request.connectionId
    try {
      return await this.remoteRipgrep.request(request.connectionId, async () => {
        if (!current()) return 'cancelled'
        const prompt = remoteRipgrepInstallPrompt(target, this.environment.osCaption, this.environment.architecture)
        return this.enqueueUserTask(prompt, { sessionId: this.id, platformId: request.platformId, conversationId: request.conversationId },
          { current, scoped: true, signal: sending.controller.signal, kind: 'auxiliary', sourceId: 'remote-ripgrep:' + sending.connectionId })
      })
    } finally {
      if (this.remoteRipgrepSend === sending) this.remoteRipgrepSend = null
      this.focusSending = false
      this.options.scheduledTasks?.wake()
    }
  }

  /** Recheck after an AI command releases the shell, including after installation. */
  private refreshRemoteRipgrep(): void {
    const state = this.remoteRipgrep?.getState()
    if (!state || state.availability === 'available' || (state.availability !== 'unknown' && state.prompt !== 'requested') ||
      (this.web2term ? !this.web2term.alive : !this.remoteShell?.alive) ||
      this.remoteRipgrepProbePending || this.focusSending || this.runner.hasInFlightWork()) return
    this.remoteRipgrepProbePending = true
    void this.probeEnvironment().finally(() => { this.remoteRipgrepProbePending = false })
  }

  async probeEnvironment(): Promise<EnvironmentInfo> {
    if (!this.targetAvailableForExecution() || (this.web2term && !this.web2term.alive)) return { ...this.environment }
    // Match CommandRunner's execution target: a web2term probe is remote even
    // though there is no SSH exec channel. Never parse it with the desktop OS fallback.
    const backend = this.web2term ?? this.remoteShell
    const connectionId = this.getRemoteRipgrepState()?.connectionId
    try {
      const { kind, result } = await this.runner.runEnvironmentProbe()
      this.syncRemoteRipgrep()
      if (this.disposed || backend !== (this.web2term ?? this.remoteShell) || (backend && !backend.alive)
        || (backend && connectionId !== this.remoteRipgrep.getState()?.connectionId)
        || result.rejected || result.interrupted || result.timedOut || result.sessionLost) {
        return { ...this.environment }
      }

      const sshState = this.ssh.getState()
      const info =
        backend
          ? (kind === 'windows' ? parseRemoteWindowsEnvironment : parseRemoteEnvironment)(result.output, this.web2term?.binding.deviceName ?? sshState.name ?? '', this.web2term?.binding.agentId ?? sshState.target ?? '')
          : kind === 'posix' ? parseLocalPosixEnvironment(result.output) : parseWindowsEnvironment(result.output, resolvePowerShell())

      this.environmentScope =
        backend
          ? {
              scope: 'ssh',
              hostId: this.web2term?.hostId ?? sshState.hostId ?? '',
              label: this.web2term?.binding.deviceName || sshState.name || sshState.target || '远端主机'
            }
          : { scope: 'local', hostId: '', label: '本机' }

      this.environment = info
      if (backend && connectionId) this.remoteRipgrep.update(connectionId, info.ripgrep ?? 'unknown')
      try { this.send(IpcChannels.redisConnChanged, this.readRedisConnectionsState()) } catch {
        // Credential failures belong to the Redis page and must not abort environment updates.
        const hostId = this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId
        this.send(IpcChannels.redisConnChanged, {
          machineLabel: this.environmentScope.label, ownerKey: `${this.environmentScope.scope}:${hostId}`, connections: []
        })
      }
      this.refreshDirectoryNotes(true)
      this.broadcastConversations()
      this.options.onSummaryChanged()
      return { ...this.environment }
    } catch (error) {
      console.warn(`[env:${this.id}] probe failed:`, (error as Error).message)
      return { ...this.environment }
    }
  }

  /** True once dispose() has run. Callers holding a runtime reference across an async boundary (e.g. a late SSH event) must check this before touching state. */
  isDisposed(): boolean {
    return this.disposed
  }

  private groupPendingQuestionKey(question: PendingQuestion | null): string {
    return question ? JSON.stringify([this.activePlatformId, question.messageId, question.taskContext?.questionId ?? '', question.questions]) : ''
  }
  private notifyGroupPendingQuestionChanged(question: PendingQuestion | null): void {
    if (!this._groupId) return
    const key = this.groupPendingQuestionKey(question)
    if (key === this.lastGroupPendingQuestionKey) return
    this.lastGroupPendingQuestionKey = key
    this.options.onGroupPendingQuestionChanged?.()
  }
  getGroupId(): string | null { return this._groupId }
  setGroupId(groupId: string | null): void {
    if (this._groupId !== groupId) {
      this.groupSend = null
      this.groupExecutionOwners.clear()
      for (const entry of this.embeds.values()) {
        entry.groupTimelineReply = undefined
        entry.groupHandoffReply = undefined
        this.interruptGroupTurn(entry)
      }
      this.clearGroupTask()
      this.groupTurn = null
    }
    this._groupId = groupId
    this.lastGroupPendingQuestionKey = groupId
      ? this.groupPendingQuestionKey(this.activeEmbed().embed?.getInterceptorStatus().pendingQuestion ?? null)
      : ''
    this.options.onSummaryChanged()
  }
  getTitle(): string { return this.summary().title }
  getPlatformId(): string { return this.activePlatformId }
  getAccountId(platformId = this.activePlatformId): string {
    return supportsPlatformAccounts(platformId) ? this.accountIdFor(platformId) : DEFAULT_PLATFORM_ACCOUNT_ID
  }
  getConversationId(): string | null { return this.activeEmbed().conversationId ?? this.activeEmbed().localOnlyConversationId ?? null }
  getKind(): 'local' | 'ssh' | 'web2term' { return this.web2term ? 'web2term' : this.ssh.getState().attached ? 'ssh' : 'local' }
  getTarget(): string { return this.summary().target }
  getCwd(): string { return this.web2term ? this.web2term.cwd : this.ssh.getState().attached ? this.sshCwd : this.runner.getTerminalState().cwd }
  getLocalCwd(): string { return this.runner.getLocalWorkingDirectory() }
  getSshHostId(): string { return this.ssh.getState().hostId }
  getProjectId(): string | null { return this.projectId }
  isLoaded(): boolean { return [...this.embeds.values()].some(page => !!page.embed?.contents()) }
  isBusy(): boolean { return this.focusSending || this.aiOutboundQueue.state().pending > 0 || this.runner.hasInFlightWork() }
  isTaskRunning(): boolean { return this.summary().taskRunning }
  currentResourceKey(): string {
    return this.resourceKeyForTerminal(PRIMARY_TERMINAL_ID)
  }
  resourceKeyForTerminal(terminalId: string): string {
    if (terminalId && terminalId !== PRIMARY_TERMINAL_ID) {
      const mountedKey = this.mountedTerminals.resourceKeyFor(terminalId)
      if (mountedKey) return mountedKey
    }
    if (this.web2term) return normalizeResourceKey('web2term', this.web2term.binding.agentId, this.web2term.cwd)
    const ssh = this.ssh.getState()
    if (ssh.attached) return normalizeResourceKey('ssh', ssh.hostId || ssh.target, this.sshCwd)
    return normalizeResourceKey('local', this.options.localMachineId, this.runner.getTerminalState().cwd)
  }
  getAllResourceKeys(): string[] {
    return [this.currentResourceKey(), ...this.mountedTerminals.allResourceKeys()]
  }
  getTerminalTargets(): string[] {
    if (!this.mountedTerminals.hasAny()) return [this.getTarget()]
    return this.getMountedTerminalsState().terminals.map(item =>
      item.role ? `${item.id} · ${item.role}` : `${item.id} · ${item.label}`
    )
  }
  getMountedTerminalsState(): MountedTerminalsState {
    return {
      terminals: [this.primaryTerminalSummary(), ...this.mountedTerminals.listSummaries()],
      multiTerminal: this.mountedTerminals.hasAny()
    }
  }
  setPrimaryTerminalRole(role: string): MountedTerminalsState {
    const normalized = normalizeTerminalRole(role)
    if (this.primaryTerminalRole !== normalized) {
      this.primaryTerminalRole = normalized
      this.pushPromptPartsToEmbeds()
      this.options.onSummaryChanged()
    }
    const state = this.getMountedTerminalsState()
    this.send(IpcChannels.mountedTerminalsChanged, state)
    this.syncActiveCommandBadge()
    return state
  }
  private syncActiveCommandBadge(recordsOverride?: ExecutionRecord[]): void {
    if (this.disposed) return
    const embed = this.activeEmbed()?.embed
    if (!embed) return
    const conversationId = embed.getState().conversationId
    if (!conversationId) {
      embed.setActiveCommandBadge({ items: [], extraCount: 0 })
      return
    }
    let records: ExecutionRecord[]
    if (recordsOverride && recordsOverride.length > 0) {
      if (recordsOverride.some(record => record.conversationId !== conversationId)) return
      records = recordsOverride
    } else {
      records = this.options.store.listExecutions(conversationId, false)
    }
    embed.setActiveCommandBadge(buildActiveCommandBadges(records, this.getMountedTerminalsState()))
  }
  private anyTerminalSupportsFiles(): boolean {
    if (!this.web2term) return true
    return this.mountedTerminals.ids().some(id => this.mountedTerminals.canReadFiles(id))
  }
  private primaryTerminalPromptInfo(): MountedTerminalPromptInfo {
    const ssh = this.ssh.getState()
    const cwd = this.web2term ? this.web2term.cwd : ssh.attached ? (this.remoteShell?.cwd || this.sshCwd) : this.runner.getTerminalState().cwd
    const env = cwd ? { ...this.environment, workingDirectory: cwd } : this.environment
    const alive = this.web2term ? this.web2term.alive : ssh.attached ? Boolean(this.remoteShell?.alive) : true
    return promptInfoFromEnvironment(PRIMARY_TERMINAL_ID, env, {
      role: this.primaryTerminalRole,
      isPrimary: true,
      canReadFiles: !this.web2term,
      alive
    })
  }
  private primaryTerminalSummary(): MountedTerminalSummary {
    const terminal = this.runner.getTerminalState()
    const ssh = this.ssh.getState()
    const usingSsh = !this.web2term && ssh.attached
    const kind = this.web2term ? 'web2term' : usingSsh ? 'ssh' : 'local'
    const label = this.web2term
      ? (this.web2term.binding.deviceName || this.web2term.binding.agentId)
      : usingSsh ? (ssh.name || ssh.target || 'SSH') : `本机 · ${terminal.shellLabel}`
    const target = this.web2term
      ? (this.web2term.binding.deviceName || this.web2term.binding.agentId)
      : usingSsh ? (ssh.target || ssh.name || 'SSH') : terminal.shellLabel
    const status: MountedTerminalSummary['status'] = this.web2term
      ? this.web2term.transport.status
      : usingSsh ? ssh.status : 'connected'
    const message = this.web2term
      ? this.web2term.transport.message
      : usingSsh ? ssh.message : ''
    return {
      id: PRIMARY_TERMINAL_ID,
      isPrimary: true,
      role: this.primaryTerminalRole,
      kind,
      label,
      target,
      cwd: usingSsh ? (this.remoteShell?.cwd || this.sshCwd || terminal.cwd) : terminal.cwd,
      shellKind: terminal.shellKind,
      shellLabel: terminal.shellLabel,
      alive: this.web2term ? this.web2term.alive : usingSsh ? Boolean(this.remoteShell?.alive) : terminal.alive,
      running: this.web2term ? this.web2term.alive && this.web2term.running : usingSsh ? Boolean(this.remoteShell?.running) : this.runner.isTerminalRunning(PRIMARY_TERMINAL_ID),
      status,
      message,
      ripgrep: this.environment.ripgrep ?? 'unknown',
      canReadFiles: !this.web2term,
      sendDelaySeconds: terminal.sendDelaySeconds,
      lines: usingSsh ? ssh.lines : terminal.lines,
      ...(usingSsh ? { ssh } : {}),
      ...(terminal.transport ? { transport: terminal.transport } : {})
    }
  }
  private syncEnvironmentWithMountedTerminals(): void {
    if (!this.mountedTerminals.hasAny()) {
      if (this.environment.mountedTerminals) {
        const { mountedTerminals: _omit, ...rest } = this.environment
        this.environment = rest
      }
      return
    }
    this.environment = {
      ...this.environment,
      mountedTerminals: [this.primaryTerminalPromptInfo(), ...this.mountedTerminals.listPromptInfos()]
    }
  }
  private pushPromptPartsToEmbeds(): void {
    this.syncEnvironmentWithMountedTerminals()
    for (const entry of this.embeds.values()) {
      entry.embed?.setPromptParts(buildTerminalPromptParts(this.environment, this.toolPrompt(entry.platform.id), entry.platform.id))
    }
    this.send(IpcChannels.environmentChanged, { ...this.environment })
  }
  private resolveExecutionTerminal(terminalId: string): ResolvedExecutionTerminal | null {
    if (!terminalId || terminalId === PRIMARY_TERMINAL_ID) {
      const terminal = this.runner.getTerminalState()
      const ssh = this.ssh.getState()
      const usingSsh = !this.web2term && ssh.attached
      const kind = this.web2term ? 'web2term' : usingSsh ? 'ssh' : 'local'
      const label = this.web2term
        ? (this.web2term.binding.deviceName || this.web2term.binding.agentId)
        : usingSsh ? (ssh.name || ssh.target || 'SSH') : `本机 · ${terminal.shellLabel}`
      const remote = this.web2term ?? this.remoteShell
      const cwd = usingSsh ? (this.remoteShell?.cwd || this.sshCwd || terminal.cwd) : terminal.cwd
      return {
        id: PRIMARY_TERMINAL_ID,
        role: this.primaryTerminalRole,
        label,
        transport: kind,
        shellKind: remote?.kind ?? terminal.shellKind,
        osCaption: this.environment.osCaption,
        isPrimary: true,
        isLocal: !this.web2term && !usingSsh,
        isRemote: Boolean(this.web2term || usingSsh),
        shell: remote,
        connectionKey: this.web2term ?? this.ssh.connectionKey,
        ready: !this._groupId || !usingSsh || Boolean(this.remoteShell),
        cwd,
        canReadFiles: !this.web2term,
        fileContext: () => {
          const context = this.fileReadContext()
          return this.mountedTerminals.hasAny()
            ? { ...context, terminalId: PRIMARY_TERMINAL_ID, terminalRole: this.primaryTerminalRole || undefined, multiTerminal: true }
            : context
        },
        sendDelaySeconds: terminal.sendDelaySeconds,
        onLine: (line) => { if (!this.web2term) this.ssh.pushModelLine(line) },
        onOutput: (chunk) => { if (!this.web2term) this.ssh.pushModelOutput(chunk) }
      }
    }
    if (!this.mountedTerminals.hasId(terminalId)) return null
    const kind = this.mountedTerminals.getKind(terminalId)!
    const env = this.mountedTerminals.getEnvironment(terminalId)
    const shell = this.mountedTerminals.getShell(terminalId)
    return {
      id: terminalId,
      role: this.mountedTerminals.getRole(terminalId),
      label: this.mountedTerminals.getDisplayLabel(terminalId),
      transport: kind,
      shellKind: shell?.kind ?? env?.kind ?? 'posix',
      osCaption: env?.osCaption,
      isPrimary: false,
      isLocal: kind === 'local',
      isRemote: kind !== 'local',
      shell,
      connectionKey: this.mountedTerminals.getConnectionKey(terminalId),
      ready: this.mountedTerminals.isReady(terminalId),
      cwd: this.mountedTerminals.getCwd(terminalId),
      canReadFiles: this.mountedTerminals.canReadFiles(terminalId),
      fileContext: () => this.mountedTerminals.getFileContext(terminalId),
      prepareFiles: (request, signal) => prepareFiles(
        request,
        signal,
        (path, limit, abort) => {
          const endpoint = request.context.endpoint
          if (endpoint !== undefined && endpoint !== this.mountedTerminals.sshReconnectEndpoint(terminalId)) {
            throw new Error('原 SSH 连接已切换，未读取文件。')
          }
          return this.mountedTerminals.readFileForModel(terminalId, path, limit, abort)
        },
        fileReadingPlatform(this.activePlatform.id)?.id,
        'default',
        this.options.portable?.root
      ),
      sendDelaySeconds: this.mountedTerminals.getSendDelay(terminalId),
      onLine: (line) => this.mountedTerminals.pushModelLine(terminalId, line),
      onOutput: (chunk) => this.mountedTerminals.pushModelOutput(terminalId, chunk),
      onCwdChanged: (cwd) => this.mountedTerminals.updateCwdFromResult(terminalId, cwd)
    }
  }
  listPendingExecutions(): ExecutionRecord[] {
    const conversationId = this.getConversationId()
    if (!conversationId) return []
    return this.options.store.listExecutions(conversationId, false)
      .filter(record => record.status === 'pending' || record.status === 'blocked')
  }
  getUsageLimit(): PageUsageLimit | null {
    return this.activeEmbed().embed?.getUsageLimit() ?? null
  }
  getHumanVerification(): PageHumanVerification | null {
    return this.activeEmbed().embed?.getHumanVerification() ?? null
  }
  getLoginRequired(): PageLoginRequired | null {
    return this.activeEmbed().embed?.getLoginRequired() ?? null
  }
  getPendingQuestion(): PendingQuestion | null {
    const question = this.activeEmbed().embed?.getInterceptorStatus().pendingQuestion ?? null
    return question ? structuredClone(question) : null
  }
  async answerQuestionFromGroup(messageId: string, answer: string, owner?: TaskQuestionRequest): Promise<InterceptorStatus> {
    if (!this._groupId) throw new Error('当前会话不属于群聊。')
    return this.answerQuestion(messageId, answer, owner, true)
  }
  async cancelQuestionFromGroup(messageId: string, owner?: TaskQuestionRequest): Promise<InterceptorStatus> {
    if (!this._groupId) throw new Error('当前会话不属于群聊。')
    return this.cancelQuestion(messageId, owner)
  }
  ensureLoadedForGroup(bounds?: EmbedBounds | null): void {
    if (this.disposed) return
    if (bounds && bounds.width > 0 && bounds.height > 0 && !this.lastBounds) {
      this.lastBounds = bounds
    }
    if (!this.lastBounds) {
      this.lastBounds = { x: 0, y: 0, width: 1200, height: 760 }
    }
    const entry = this.ensureEmbed(this.activePlatformId)
    const hadContents = Boolean(entry.embed?.contents())
    writeEmbedVisibilityDiagnostic('runtime-ensure-loaded-for-group', {
      sessionId: this.id, groupId: this._groupId, platformId: this.activePlatformId,
      active: this.active, embedVisible: this.embedVisible, passedBounds: roundBounds(bounds),
      lastBounds: roundBounds(this.lastBounds), hadContents
    })
    if (!hadContents) {
      entry.embed?.setBounds(this.lastBounds)
      entry.embed?.setVisible(false)
    }
    const embed = this.loadEmbed(this.activePlatformId)
    embed.setIdleBackgroundThrottling(false)
    if (!this.active) embed.setVisible(false)
    this.refreshChatGptBackgroundRendering?.()
  }
  async sendGroupTurn(request: GroupTurnRequest): Promise<FocusSendOutcome> {
    if (this.disposed || this._groupId !== request.groupId || request.signal.aborted ||
      request.platformId !== this.activePlatformId || request.accountId !== this.getAccountId()) return 'cancelled'
    const entry = this.activeEmbed()
    const owner: FocusOwner = {
      sessionId: this.id,
      platformId: request.platformId,
      conversationId: entry.conversationId,
      accountId: this.accountScope(request.platformId)
    }
    let loadWaitStartedAt: number | null = null
    let interceptorWaitStartedAt: number | null = null
    let notifiedLoadWait = false
    let modeWaitDeadline: number | null = null
    const groupScopeCurrent = (): boolean => !this.disposed && !request.signal.aborted && this._groupId === request.groupId &&
      this.activeEmbed() === entry && this.accountScope(owner.platformId) === owner.accountId
    const sessionCurrent = (): boolean => groupScopeCurrent() && entry.conversationId === owner.conversationId
    const current = (): boolean => sessionCurrent() && this.ownsFocus(owner)
    return this.queueSend<FocusSendOutcome>({
      kind: 'user',
      owner,
      sourceId: 'group:' + request.groupTurnId,
      text: request.text,
      onAccountWaiting: request.onWaitingReason,
      ...(request.attachments?.length ? { attachments: request.attachments.map(file => ({ name: file.fileName, size: file.sizeBytes })) } : {}),
      signal: request.signal,
      execute: async signal => {
        if (!sessionCurrent() || signal.aborted) return 'cancelled'
        const embed = entry.embed
        const contents = embed?.contents()
        if (!contents || !embed) {
          request.onFailureReason?.('')
          return 'unavailable'
        }
        const platformLabel = entry.platform.label
        const embedState = embed.getState()
        const currentUrl = embedState.url || contents.getURL()
        if (embedState.botCheckSince !== null) {
          loadWaitStartedAt = null
          interceptorWaitStartedAt = null
          notifiedLoadWait = true
          request.onFailureReason?.('bot-check')
          request.onWaitingReason?.(`${platformLabel} 页面正在进行安全检查，请稍候或切入成员视图处理…`)
          return 'busy'
        }
        const authState = classifyPageAuthUrl(currentUrl, entry.platform.homeUrl)
        if (authState?.kind === 'login-required') {
          loadWaitStartedAt = null
          interceptorWaitStartedAt = null
          notifiedLoadWait = true
          request.onFailureReason?.('login-required')
          request.onWaitingReason?.(`${platformLabel} 页面需要登录，请切入成员视图完成登录后自动继续…`)
          return 'busy'
        }
        if (authState?.kind === 'off-origin') {
          loadWaitStartedAt = null
          interceptorWaitStartedAt = null
          notifiedLoadWait = true
          request.onFailureReason?.('off-origin')
          request.onWaitingReason?.(`目标页面当前位于 ${authState.host}，请切入成员视图检查登录或返回 ${platformLabel}…`)
          return 'busy'
        }
        const verification = embed.getHumanVerification()
        if (verification) {
          loadWaitStartedAt = null
          interceptorWaitStartedAt = null
          notifiedLoadWait = true
          const confirmation = verification.kind === 'confirmation'
          request.onFailureReason?.(confirmation ? 'human-confirmation' : 'human-verification')
          request.onWaitingReason?.(confirmation
            ? `${platformLabel} 需要手动确认弹窗，请切入成员视图确认后自动继续…`
            : `${platformLabel} 需要完成真人验证，请切入成员视图验证后自动继续…`)
          return 'busy'
        }
        const usageLimit = embed.getUsageLimit?.()
        if (usageLimit) {
          request.onFailureReason?.('usage-limit')
          return 'unavailable'
        }
        if (contents.isLoadingMainFrame()) {
          interceptorWaitStartedAt = null
          loadWaitStartedAt ??= Date.now()
          if (Date.now() - loadWaitStartedAt < 120_000) {
            notifiedLoadWait = true
            request.onFailureReason?.('page-loading')
            request.onWaitingReason?.('等待目标页面加载完成…')
            return 'busy'
          }
          request.onFailureReason?.('page-load-timeout')
          return 'unavailable'
        }
        if (!embed.getInterceptorStatus().installed) {
          interceptorWaitStartedAt ??= Date.now()
          if (Date.now() - interceptorWaitStartedAt < 30_000) {
            notifiedLoadWait = true
            request.onFailureReason?.('interceptor-not-ready')
            request.onWaitingReason?.('等待页面脚本就绪…')
            return 'busy'
          }
          request.onFailureReason?.('interceptor-not-ready')
          return 'unavailable'
        }
        loadWaitStartedAt = null
        interceptorWaitStartedAt = null
        if (!current()) return 'cancelled'
        if (this.conversationReview.protected(owner)) {
          notifiedLoadWait = true
          request.onFailureReason?.('conversation-review')
          request.onWaitingReason?.('目标成员正在处理会话复核，稍后自动继续…')
          return 'busy'
        }
        if (this.stoppingTask) {
          notifiedLoadWait = true
          request.onFailureReason?.('stopping-task')
          request.onWaitingReason?.('正在停止目标成员当前任务，稍后自动继续…')
          return 'busy'
        }
        if (this.runner.hasInFlightWork()) {
          notifiedLoadWait = true
          request.onFailureReason?.('terminal-running')
          request.onWaitingReason?.('等待目标成员当前终端命令执行完成…')
          return 'busy'
        }
        if (notifiedLoadWait) {
          notifiedLoadWait = false
          request.onWaitingReason?.('')
        }
        const modeCheck = await this.ensureDefaultGeminiGroupTaskMode(
          embed, owner, signal, current, () => modeWaitDeadline, next => { modeWaitDeadline = next }, request.onWaitingReason
        )
        if (!modeCheck.ok) return modeCheck.outcome
        const modelCheck = await this.ensureGeminiPreferredModel(embed, owner, signal, { fromGroup: true })
        if (!modelCheck.ok) return modelCheck.outcome
        if (!current() || signal.aborted) return 'cancelled'
        const sending = { request, entry }
        this.groupSend = sending
        let failureReason = ''
        request.onFailureReason?.('')
        const formatBusyReason = (reason: string): string => {
          if (reason === 'login-required') return `${platformLabel} 页面需要登录，请切入成员视图完成登录后自动继续…`
          if (reason === 'bot-check') return `${platformLabel} 页面正在进行安全检查，请稍候或切入成员视图处理…`
          if (reason === 'human-verification') return `${platformLabel} 需要完成真人验证，请切入成员视图验证后自动继续…`
          if (reason === 'off-origin') return `目标页面不在 ${platformLabel}，请切入成员视图检查登录或页面状态…`
          if (reason === 'text-draft') return '目标输入框有未发送草稿，请切入成员视图清空后自动继续…'
          if (reason === 'draft-attachment-present' || reason === 'image-draft' || reason === 'attachment-draft') {
            return '目标输入框有未发送附件，请切入成员视图处理后自动继续…'
          }
          if (reason === 'caption-draft-changed' || reason === 'draft-changed') {
            return '目标输入框内容正在变化，请切入成员视图处理后自动继续…'
          }
          if (reason === 'cancel-dialog-open') return '目标页面有未关闭的确认弹窗，请切入成员视图处理后自动继续…'
          if (reason === 'focus-editing') return '目标页面正在编辑消息，请稍候…'
          if (reason === 'focus-mode-changing') return '等待目标页面模式切换完成…'
          if (reason === 'conversation-changed') return '目标页面正在切换对话，正在重试…'
          if (reason === 'prompt-prefix-not-ready') return '等待目标页面提示词配置就绪…'
          if (reason === 'conversation-review') return '目标成员正在处理会话复核，稍后自动继续…'
          if (reason === 'stopping-task') return '正在停止目标成员当前任务，稍后自动继续…'
          if (reason === 'terminal-running') return '等待目标成员当前终端命令执行完成…'
          if (reason === 'model-generating' || reason === 'awaiting-reply' || reason === 'file-send' || reason === 'programmatic-send') {
            return '等待目标页面当前任务完成…'
          }
          if (reason === 'no-composer') return `未找到 ${platformLabel} 网页输入框，请切入成员视图检查登录或加载状态…`
          if (reason === 'page-loading') return '等待目标页面加载完成…'
          if (reason === 'page-unresponsive') return '目标页面响应超时，正在重试…'
          if (reason === 'insert-failed') return '网页暂未接受输入，正在重试…'
          return '目标页面正忙，正在重试…'
        }
        try {
          const onFailureReason = (reason: string): void => {
            failureReason = reason
            request.onFailureReason?.(reason)
          }
          // sendPageFiles pins the first conversation created by this submission. Keep the original
          // conversation guard before submission and allow its single transition during confirmation.
          const confirmationCurrent = (): boolean => entry.embed === embed && (owner.conversationId === null ? groupScopeCurrent() : current())
          const outcome = await this.withFocusSending(() => request.attachments?.length
            ? embed.sendFocusFiles(request.text, request.attachments, request.sendAttemptToken ?? request.groupTurnId, current, signal, [], [], { confirmationCurrent, onFailureReason })
            : embed.sendScopedUserTask(request.text, signal, current, request.groupTurnId, onFailureReason))
          if (outcome === 'ok' || outcome === 'cancelled') request.onWaitingReason?.('')
          else if (outcome === 'busy' || outcome === 'no-composer' || outcome === 'insert-failed') {
            request.onWaitingReason?.(formatBusyReason(failureReason || outcome))
          }
          return outcome
        } finally {
          if (this.groupSend === sending) this.groupSend = null
        }
      },
      retryable: outcome => outcome === 'busy' || outcome === 'no-composer' || outcome === 'insert-failed',
      // GroupChatView has no outbound-queue unblock banner, and GroupManager already serializes deliveries
      // and surfaces unconfirmed outcomes for manual sync/retry. Blocking the shared lane here would silently
      // deadlock follow-up terminal command results (and group retries) behind an invisible paused head.
      blockOnFailure: () => false,
      describeFailure: () => '群聊消息发送结果未确认，请切入该 Agent 的原始网页核对。',
      cancelled: () => 'cancelled',
      aborted: result => result === 'ok' || result === 'unknown' || result === 'stuck' ? result : 'cancelled',
      dedupeKey: ['group', this.id, request.sendAttemptToken ?? request.groupTurnId].join(':')
    }).completion
  }

  private pendingGroupContinuationReason(entry: PlatformEmbed): string | null {
    if (this.disposed || this.taskEnded || entry.embed?.isDotPage?.()) return null
    if (entry.embed?.getInterceptorStatus().pendingQuestion) return null
    if (this.runner.hasInFlightWork() || this.listPendingExecutions().length > 0) {
      return '等待终端命令执行完成，继续处理中…'
    }
    const conversationId = entry.conversationId
    if (!conversationId) return null
    const owner: BackgroundTaskOwner = {
      platformId: entry.platform.id,
      conversationId,
      ...(supportsPlatformAccounts(entry.platform.id) ? { accountId: this.accountIdFor(entry.platform.id) } : {})
    }
    if (this.backgroundTaskResults.hasPending(owner) || this.backgroundTasks.hasPendingGroupContinuation(owner)) {
      return '等待后台任务完成，继续处理中…'
    }
    return null
  }

  private resumeDeferredGroupTurn(entry: PlatformEmbed): void {
    const turn = this.groupTurn
    if (!turn || turn.entry !== entry || !turn.deferredReply) return
    turn.deferredReply = null
    this.options.onGroupTurnResumed?.(turn.id)
  }

  private isCompletedGroupReplyText(text: string): boolean {
    return /^(?:#{1,6}\s*)?(?:\*\*)?(?:【任务完成】|任务完成(?=$|[\s。！!：:]))/.test(text.trimStart())
  }

  private matchesActiveGroupTurn(entry: PlatformEmbed, groupTurnId?: string): boolean {
    const turn = this.groupTurn
    if (!turn || turn.entry !== entry) return false
    if (!groupTurnId) return turn.acceptUnscopedReply === true
    return turn.id === groupTurnId || (turn.matchOriginTurnId !== undefined && turn.matchOriginTurnId === groupTurnId)
  }

  private clearGroupTask(entry?: PlatformEmbed): void {
    if (!this.groupTask) return
    if (entry && this.groupTask.entry !== entry) return
    this.groupTask = null
    this.options.onGroupTaskCleared?.()
    this.refreshChatGptBackgroundRendering?.()
  }

  private continueGroupTaskFromUser(
    entry: PlatformEmbed,
    text: string,
    reason: 'user' | 'clarification'
  ): boolean {
    if (this.disposed || !this._groupId || this.taskEnded || entry.embed?.isDotPage?.()) return false
    const task = this.groupTask
    if (!task || task.entry !== entry || task.conversationId !== entry.conversationId) return false
    const continuationTurnId = this.options.onGroupTaskContinued?.(text, entry.conversationId, reason)
    if (!continuationTurnId) return false
    this.groupTurn = {
      id: continuationTurnId,
      entry,
      conversationId: entry.conversationId,
      acceptUnscopedReply: true
    }
    this.groupTask = {
      ...task,
      originTurnId: continuationTurnId
    }
    return true
  }

  private wakeGroupTask(entry: PlatformEmbed, conversationId: string | null): void {
    if (this.disposed || !this._groupId || this.taskEnded || this.groupTurn) return
    if (entry !== this.activeEmbed() || entry.embed?.isDotPage?.()) return
    const task = this.groupTask
    if (!task || task.entry !== entry || task.conversationId !== conversationId || task.conversationId !== entry.conversationId) return
    const continuationTurnId = this.options.onGroupTaskContinued?.('', entry.conversationId, 'auto')
    if (!continuationTurnId) return
    this.groupTurn = {
      id: continuationTurnId,
      entry,
      conversationId: entry.conversationId,
      acceptUnscopedReply: true,
      matchOriginTurnId: task.originTurnId
    }
  }

  private finalizeDeferredGroupTurn(entry: PlatformEmbed, messageId?: string): void {
    const turn = this.groupTurn
    const deferred = turn?.deferredReply
    if (!turn || !deferred || turn.entry !== entry) return
    if (messageId !== undefined && deferred.messageId !== messageId) return
    const isDot = entry.embed?.isDotPage?.() === true
    const isCompleted = deferred.completed === true || this.isCompletedGroupReplyText(deferred.text)
    const isHandoff = !isDot && this.options.shouldEndGroupTaskOnReply?.(deferred.text) === true
    const releasesBarrier = !isDot && this.options.willReleaseGroupJoinBarrier?.(turn.id) === true
    const shouldEndTask = isDot || isCompleted || isHandoff || releasesBarrier
    this.groupTurn = null
    const groupId = this.options.onGroupAssistantSettled?.(
      deferred.text,
      turn.id,
      deferred.externalReplyId,
      deferred.conversationId,
      { interim: false, keepTaskOpen: !shouldEndTask, endTask: shouldEndTask, taskCompleted: isCompleted }
    )
    if (shouldEndTask) {
      if (this.groupTask?.entry === entry) this.groupTask = null
    } else {
      this.groupTask = {
        entry,
        conversationId: deferred.conversationId ?? entry.conversationId,
        originTurnId: turn.matchOriginTurnId ?? turn.id,
        lastExternalReplyId: deferred.externalReplyId ?? deferred.messageId
      }
    }
    if (groupId) entry.groupTimelineReply = { messageId: deferred.messageId, groupId }
    entry.groupHandoffReply = (isHandoff || releasesBarrier) ? deferred.messageId : undefined
  }

  private reconcileDeferredGroupTurn(): void {
    const turn = this.groupTurn
    if (!turn?.deferredReply || this.disposed) return
    if (turn.entry !== this.activeEmbed()) return
    if (turn.entry.embed?.getInterceptorStatus().pendingQuestion) return
    if (this.pendingGroupContinuationReason(turn.entry)) return
    this.finalizeDeferredGroupTurn(turn.entry)
  }

  private reportGroupCommandProse(entry: PlatformEmbed, messageId: string, prose: string): void {
    if (!this._groupId || this.taskEnded || entry.embed?.isDotPage?.()) return
    const activeTurn = this.groupTurn
    if (activeTurn && activeTurn.entry === entry && !activeTurn.deferredReply) {
      const turnId = activeTurn.id
      this.groupTurn = null
      const groupId = this.options.onGroupAssistantSettled?.(prose, turnId, messageId || null, entry.conversationId, {
        keepTaskOpen: true,
        endTask: false,
        taskCompleted: false
      })
      this.groupTask = {
        entry,
        conversationId: entry.conversationId,
        originTurnId: activeTurn.matchOriginTurnId ?? turnId,
        lastExternalReplyId: messageId || null
      }
      if (groupId) entry.groupTimelineReply = { messageId, groupId }
      return
    }
    if (!activeTurn && this.groupTask && this.groupTask.entry === entry && this.groupTask.conversationId === entry.conversationId) {
      if (messageId && messageId === this.groupTask.lastExternalReplyId) return
      const groupId = this.options.onGroupAssistantSettled?.(prose, undefined, messageId || null, entry.conversationId, {
        continueTask: true,
        keepTaskOpen: true,
        endTask: false,
        taskCompleted: false
      })
      if (messageId) this.groupTask.lastExternalReplyId = messageId
      if (groupId) entry.groupTimelineReply = { messageId, groupId }
    }
  }

  private reportGroupReply(entry: PlatformEmbed, messageId: string, text: string, groupTurnId?: string, taskCompleted = false): void {
    if (!this._groupId) return
    const isDot = entry.embed?.isDotPage?.() === true
    const isCompleted = taskCompleted || this.isCompletedGroupReplyText(text)
    const activeTurn = this.groupTurn
    if (activeTurn && activeTurn.entry === entry && this.matchesActiveGroupTurn(entry, groupTurnId)) {
      const turnId = activeTurn.id
      const isHandoff = !isDot && this.options.shouldEndGroupTaskOnReply?.(text) === true
      if (!isHandoff && !isCompleted) {
        const waitingReason = this.pendingGroupContinuationReason(entry)
        if (waitingReason) {
          activeTurn.deferredReply = {
            messageId,
            text,
            externalReplyId: messageId || null,
            conversationId: entry.conversationId,
            completed: false
          }
          const groupId = this.options.onGroupAssistantSettled?.(text, turnId, messageId || null, entry.conversationId, {
            interim: true,
            waitingReason
          })
          if (groupId) entry.groupTimelineReply = { messageId, groupId }
          entry.groupHandoffReply = undefined
          return
        }
      }
      const releasesBarrier = !isDot && !isHandoff && this.options.willReleaseGroupJoinBarrier?.(turnId) === true
      const shouldEndTask = isDot || isCompleted || isHandoff || releasesBarrier
      this.groupTurn = null
      const groupId = this.options.onGroupAssistantSettled?.(text, turnId, messageId || null, entry.conversationId, {
        keepTaskOpen: !shouldEndTask,
        endTask: shouldEndTask,
        taskCompleted: isCompleted
      })
      if (shouldEndTask) {
        if (this.groupTask?.entry === entry) this.groupTask = null
      } else {
        this.groupTask = {
          entry,
          conversationId: entry.conversationId,
          originTurnId: activeTurn.matchOriginTurnId ?? turnId,
          lastExternalReplyId: messageId || null
        }
      }
      if (groupId) entry.groupTimelineReply = { messageId, groupId }
      entry.groupHandoffReply = (isHandoff || releasesBarrier) ? messageId : undefined
      return
    }
    if (!activeTurn && !isDot && !this.taskEnded && this.groupTask &&
      this.groupTask.entry === entry && this.groupTask.conversationId === entry.conversationId &&
      (!groupTurnId || groupTurnId === this.groupTask.originTurnId)) {
      if (messageId && messageId === this.groupTask.lastExternalReplyId) return
      const isHandoff = this.options.shouldEndGroupTaskOnReply?.(text) === true
      const shouldEndTask = isCompleted || isHandoff
      const groupId = this.options.onGroupAssistantSettled?.(text, undefined, messageId || null, entry.conversationId, {
        continueTask: true,
        keepTaskOpen: !shouldEndTask,
        endTask: shouldEndTask,
        taskCompleted: isCompleted
      })
      if (shouldEndTask) {
        this.groupTask = null
      } else if (messageId) {
        this.groupTask.lastExternalReplyId = messageId
      }
      if (groupId) entry.groupTimelineReply = { messageId, groupId }
      entry.groupHandoffReply = isHandoff ? messageId : undefined
      return
    }
    if (groupTurnId) {
      console.info('[group] runtime reply dropped', {
        sessionId: this.id,
        groupId: this._groupId,
        groupTurnId,
        activeTurnId: activeTurn?.id ?? null,
        sameEntry: activeTurn?.entry === entry
      })
      return
    }
    if (activeTurn) {
      if (text.includes('@')) {
        console.info('[group] runtime reply dropped: missing groupTurnId while turn active', {
          sessionId: this.id,
          groupId: this._groupId,
          activeTurnId: activeTurn.id
        })
      }
      return
    }
    const groupId = this.options.onGroupAssistantSettled?.(text, undefined, messageId || null, entry.conversationId)
    if (groupId) entry.groupTimelineReply = { messageId, groupId }
    entry.groupHandoffReply = (!isDot && this.options.shouldEndGroupTaskOnReply?.(text) === true)
      ? messageId
      : undefined
  }

  detachGroupTurn(groupTurnId: string): void {
    if (this.groupTurn?.id === groupTurnId) {
      this.groupTurn = null
    }
  }

  async readGroupSyncSnapshot(options: {
    baselineReplyId?: string | null
    expectedPromptHint?: string
    maxTurns?: number
  }): Promise<import('../shared/group-chat').GroupSyncSnapshot | null> {
    const entry = this.activeEmbed()
    const embed = entry.embed
    if (!embed) return null
    const snapshot = await embed.readSyncSnapshot(options)
    if (!snapshot) return null
    return {
      ...snapshot,
      conversationId: snapshot.conversationId ?? entry.conversationId
    }
  }

  async reloadGroupPageAndWait(): Promise<boolean> {
    const embed = this.activeEmbed().embed
    if (!embed) return false
    return embed.reloadAndWaitReady()
  }

  async attachGroupLateReplyMonitor(baselineReplyId: string | null, groupTurnId?: string | null): Promise<boolean> {
    const embed = this.activeEmbed().embed
    if (!embed) return false
    return embed.attachLateReplyMonitor(baselineReplyId, groupTurnId)
  }

  private interruptGroupTurn(entry: PlatformEmbed, error?: string): void {
    this.clearGroupTask(entry)
    const turn = this.groupTurn
    if (turn?.entry !== entry) return
    this.groupTurn = null
    this.options.onGroupTurnStopped?.(turn.id, error)
    this.refreshChatGptBackgroundRendering?.()
  }

  private groupExecutionOwner(): string {
    return JSON.stringify([this.activePlatformId, this.getAccountId(), this.getConversationId(), this.currentResourceKey()])
  }

  private trackGroupExecutionOwners(records: ExecutionRecord[]): void {
    if (!this._groupId) return
    const conversationId = this.getConversationId()
    if (!conversationId) return
    for (const record of records) {
      if (record.status !== 'pending' && record.status !== 'blocked') {
        this.groupExecutionOwners.delete(record.messageId)
      } else if (record.conversationId === conversationId && record.createdAt >= this.groupExecutionStartedAt &&
        !this.groupExecutionOwners.has(record.messageId)) {
        this.groupExecutionOwners.set(record.messageId, this.groupExecutionOwner())
      }
    }
  }

  canApproveGroupExecution(messageId: string): boolean {
    const record = this.options.store.getExecution(messageId)
    return !!this._groupId && !!record && (record.status === 'pending' || record.status === 'blocked') &&
      record.conversationId === this.getConversationId() && this.groupExecutionOwners.get(messageId) === this.groupExecutionOwner()
  }

  async runExecutionFromGroup(messageId: string): Promise<void> {
    const groupId = this._groupId
    const owner = this.groupExecutionOwner()
    const current = (): boolean => groupId === this._groupId && owner === this.groupExecutionOwner()
    if (!this.canApproveGroupExecution(messageId)) throw new Error('执行请求的对话或终端已变化，请在成员视图核对后处理。')
    await this.runner.runExecution(messageId, current)
  }

  async skipExecutionFromGroup(messageId: string): Promise<void> {
    if (!this.canApproveGroupExecution(messageId)) throw new Error('执行请求的对话或终端已变化，请在成员视图核对后处理。')
    this.runner.skipExecution(messageId)
  }

  async stopGroupGeneration(groupTurnId: string, reason?: string): Promise<FocusStopOutcome> {
    const turn = this.groupTurn
    if (turn?.id !== groupTurnId || turn.entry !== this.activeEmbed()) return 'unavailable'
    await this.stopAutomation('user-ended', false, reason)
    return 'ok'
  }

  async resetForGroup(): Promise<void> {
    if (this.disposed) throw new Error('Agent 底层会话已关闭。')
    const entry = this.activeEmbed()
    const label = this.customTitle || entry.platform.label
    const embed = entry.embed
    const accountId = this.getAccountId()
    const current = (): boolean => !this.disposed && this.activeEmbed() === entry && entry.embed === embed && this.getAccountId() === accountId
    if (entry.pendingNewChatResetTimer) {
      clearTimeout(entry.pendingNewChatResetTimer)
      entry.pendingNewChatResetTimer = undefined
    }
    entry.recentNewChat = undefined
    this.pendingCompaction = null
    this.remoteRipgrepSend?.controller.abort()
    this.focusFileRequest = null
    this.focusFileCache = null
    this.pendingGoal = ''
    this.deferredCommands.clear()
    this.pendingConversationMessages.delete(entry.platform.id)
    this.pendingContextUsage.delete(entry.platform.id)
    this.lastSubmissions.delete(entry.platform.id)
    if (this.focusUiRecoveredTurn?.platformId === entry.platform.id) this.focusUiRecoveredTurn = null
    this.groupSend = null
    this.groupTurn = null
    this.clearGroupTask()
    this.groupExecutionOwners.clear()
    this.groupExecutionStartedAt = Date.now()

    const resetLocationState = (homeUrl: string): void => {
      entry.url = homeUrl
      entry.conversationId = null
      entry.localOnlyConversationId = undefined
      entry.groupTimelineReply = undefined
      entry.groupHandoffReply = undefined
      entry.title = ''
      entry.lastObservedTitle = undefined
      entry.ignoredStaleTitle = undefined
      if (supportsPlatformAccounts(entry.platform.id)) {
        this.accountLocations(entry.platform.id).set(this.accountIdFor(entry.platform.id), homeUrl)
      }
      this.focusChat.context(entry.platform.id, null)
      this.syncAutonomousTask(entry.platform.id, null)
      this.taskEnded = false
      this.options.onSummaryChanged()
    }

    if (embed?.contents()) {
      this.pageLifecycleEpoch++
      if (this.taskRunning()) {
        await this.stopAutomation('user-ended', false)
      }
      const failed = (): Error => new Error(`「${label}」新开对话失败，请切入完整视图核对。`)
      if (!current() || !embed.contents()) throw failed()
      await embed.clearGroupDraft()
      if (!current() || !embed.contents()) throw failed()
      if (entry.platform.id === 'chatgpt' && embed.isDotPage()) {
        const result = await this.startDotSoftwareNewChat(entry)
        if (result !== 'ok') throw new Error(`「${label}」新开对话失败（${result === 'busy' ? '页面正忙' : '页面不可用'}）。`)
        this.options.onSummaryChanged()
        return
      }
      if (!await embed.startNewChatForGroup() || !current()) throw failed()
      resetLocationState(embed.getState().url)
      return
    }

    // Unloaded member: do not spin up a browser view just to reset; clear its stored location so next load starts fresh.
    this.pageLifecycleEpoch++
    if (entry.embed) {
      if (this.window && !this.window.isDestroyed()) entry.embed.destroy(this.window)
      entry.embed = null
    }
    resetLocationState(entry.platform.homeUrl)
  }

  dispose(): void {
    this.conversationReview.stop()
    for (const session of this.projectRuleSessions.values()) session.controller.abort()
    this.projectRuleSessions.clear()
    for (const compaction of this.compactions.values()) compaction.dispose()
    this.compactions.clear()
    this.focusFileRequest = null; this.focusFileCache = null
    this.remoteRipgrepSend?.controller.abort()
    this.mailNotifications?.cancel()
    this.toolPromptReads?.cancel(); this.scheduledTaskTools?.cancel()
    this.scheduledSendAbort?.abort()
    if (this.disposed) return
    this.aiOutboundQueue.dispose()
    this.blockedDotDeliveries.clear()
    this.blockedConfirmError = null
    for (const queue of this.pageQueues.values()) queue.dispose()
    this.pageQueues.clear()
    this.disposed = true
    this.activeHumanVerifications.clear()
    this.options.onHumanVerificationChanged?.(this.id, this.activePlatformId, false)
    this.options.onUsageLimitChanged?.(this.id, this.activePlatformId, false)
    this.refreshChatGptBackgroundRendering?.()
    this.remoteRipgrep.observe(null)
    this.options.desktopCoordinator?.releaseSession(this.id)
    this.unregisterComputerUseTools?.(); this.unregisterComputerUseTools = null
    this.unsubscribeWindowsHelper?.(); this.unsubscribeWindowsHelper = null
    this.options.windowsHelper?.setDemand(this.id, false)
    this.focusUploadAbort?.abort()
    this.focusChat.flush()
    for (const platformId of this.embeds.keys()) this.stopAutonomousTask(platformId, 'interrupted')
    this.taskCoordinator.dispose()
    this.taskProgression?.dispose()
    this.taskBackgroundWait?.dispose()
    this.backgroundTaskResults.dispose()
    this.backgroundTasks.dispose()
    this.redisReader.dispose()
    this.web2term?.dispose()
    this.active = false
    this.deferredCommands.clear()
    const window = this.window
    if (window && !window.isDestroyed()) {
      // Every view that exists, not just the active one: a platform switched away from owns a
      // live WebContents too, and destroying only the visible one would leak a running page.
      for (const entry of this.embeds.values()) entry.embed?.destroy(window)
    }
    this.ssh.dispose()
    for (const entry of this.embeds.values()) {
      if (entry.pendingNewChatResetTimer) {
        clearTimeout(entry.pendingNewChatResetTimer)
        entry.pendingNewChatResetTimer = undefined
      }
      entry.recentNewChat = undefined
    }
    this.embeds.clear()
    this.window = null
    this.remoteShell = null
    this.runner.disposeAll()
    this.mountedTerminals.disposeAll()
    this.extraTerminals.disposeAll()
  }

  /** Where the model's shell runs right now, captured before the startup command. */
  private backgroundTaskTarget(shell: ExecutionShell, terminalId?: string): BackgroundTaskTarget {
    const workspaceHostId = this.options.portable ? this.options.localMachineId : undefined
    const multi = this.mountedTerminals.hasAny()
    if (terminalId && terminalId !== PRIMARY_TERMINAL_ID && this.mountedTerminals.hasId(terminalId)) {
      const kind = this.mountedTerminals.getKind(terminalId)!
      const role = this.mountedTerminals.getRole(terminalId)
      // Privacy boundary: background notifications are sent to third-party AI chats,
      // so never include SSH nicknames/host:port or web2term deviceName/agentId here.
      const safeLabel = role ? `${terminalId}（${role}）` : terminalId
      const summary = this.mountedTerminals.getSummary(terminalId)
      if (kind === 'web2term') {
        const w2t = this.mountedTerminals.web2termShells().find(item => item === shell)
        if (w2t) {
          const { agentId, deviceName, backendUrl, userId } = w2t.binding
          return this.backgroundTargetFrom({ workspaceHostId, transport: 'web2term', key: w2t.hostId, label: safeLabel,
            kind: shell.kind, cwd: shell.cwd, web2term: { agentId, deviceName, backendUrl, userId } })
        }
      }
      if (kind === 'ssh' && summary?.ssh) {
        const endpoint = this.options.portable ? this.mountedTerminals.sshReconnectEndpoint(terminalId) : undefined
        const key = endpoint ? `ssh:${endpoint}` : `ssh:${summary.ssh.hostId}:${summary.ssh.target}`
        return this.backgroundTargetFrom({ workspaceHostId, transport: 'ssh', key,
          label: safeLabel, kind: shell.kind, cwd: shell.cwd,
          ssh: { hostId: summary.ssh.hostId, address: summary.ssh.target, ...(endpoint ? { endpoint } : {}) } })
      }
      return this.backgroundTargetFrom({ workspaceHostId, transport: 'local', key: `local:${terminalId}`, label: safeLabel, kind: shell.kind, cwd: shell.cwd })
    }
    const primarySafeLabel = this.primaryTerminalRole ? `${PRIMARY_TERMINAL_ID}（${this.primaryTerminalRole}）` : PRIMARY_TERMINAL_ID
    const web2term = this.web2term
    if (shell === web2term && this.options.web2term) {
      const { agentId, deviceName, backendUrl, userId } = web2term.binding
      return this.backgroundTargetFrom({ workspaceHostId, transport: 'web2term', key: web2term.hostId, label: multi ? primarySafeLabel : (deviceName || agentId),
        kind: shell.kind, cwd: shell.cwd, web2term: { agentId, deviceName, backendUrl, userId } })
    }
    if (shell === this.remoteShell) {
      const state = this.ssh.getState()
      const endpoint = this.options.portable ? this.portableSshReconnectEndpoint() : undefined
      const key = endpoint ? `ssh:${endpoint}` : `ssh:${state.hostId}:${state.target}`
      return this.backgroundTargetFrom({ workspaceHostId, transport: 'ssh', key,
        label: multi ? primarySafeLabel : (state.name || state.target || 'SSH'), kind: shell.kind, cwd: shell.cwd,
        ssh: { hostId: state.hostId, address: state.target, ...(endpoint ? { endpoint } : {}) } })
    }
    return this.backgroundTargetFrom({ workspaceHostId, transport: 'local', key: 'local', label: multi ? primarySafeLabel : '本机', kind: shell.kind, cwd: shell.cwd })
  }

  /**
   * A live observer target from its saved description — used for new tasks and, after a
   * restart, for restored ones. An SSH or Web2Term target is available only while this
   * session is connected to that same host or device; until then the task reads 状态未知.
   */
  private backgroundTargetFrom(descriptor: BackgroundTaskTargetDescriptor): BackgroundTaskTarget {
    const base = { key: descriptor.key, label: descriptor.label, transport: descriptor.transport, kind: descriptor.kind,
      cwd: descriptor.cwd, descriptor }
    if (this.options.portable && (descriptor.workspaceHostId !== this.options.localMachineId ||
        (descriptor.transport === 'ssh' && !descriptor.ssh?.endpoint))) {
      return { ...base, waitingForHost: true, available: () => false, open: async () => { throw new Error('等待原主机。') } }
    }
    const device = descriptor.web2term
    if (descriptor.transport === 'web2term' && device) {
      const connection = this.options.web2termConnection ?? this.options.web2term?.connection
      const binding = { ...device, reconnect: false, shellKind: descriptor.kind, cwd: descriptor.kind === 'windows' ? descriptor.cwd : '/' }
      const available = (): boolean => {
        if (this.disposed || !connection) return false
        const state = connection.getState()
        return state.status === 'connected' && state.agentId === binding.agentId
          && state.auth.status === 'signed-in' && state.auth.backendUrl === binding.backendUrl
          && state.auth.user?.publicId === binding.userId
      }
      return {
        ...base, available,
        open: signal => new Promise((resolve, reject) => {
          if (!connection) { reject(new Error('任务所属的 Web2Term 设备不属于当前工作区。')); return }
          const observer = new Web2termShell(binding, connection, !!this.options.portable)
          let settled = false
          const finish = (error?: Error): void => {
            if (settled) return
            settled = true
            clearTimeout(timeout)
            signal.removeEventListener('abort', cancelled)
            observer.onReady = () => {}
            observer.onChanged = () => {}
            observer.onClosed = () => {}
            if (error) { observer.dispose(); reject(error) } else resolve(observer)
          }
          const cancelled = (): void => finish(new Error('后台任务观察已关闭。'))
          const timeout = setTimeout(() => finish(new Error('设备后台监控终端打开超时。')), 25000)
          observer.onReady = () => finish()
          observer.onChanged = () => {
            if (observer.transport.status === 'error') finish(new Error(observer.transport.message))
          }
          observer.onClosed = () => finish(new Error('设备后台监控终端已断开。'))
          signal.addEventListener('abort', cancelled, { once: true })
          if (signal.aborted || !available()) cancelled()
          else observer.activate()
        })
      }
    }
    const host = descriptor.ssh
    if (descriptor.transport === 'ssh' && host) {
      const primaryAvailable = (): boolean => {
        const state = this.ssh.getState()
        return !this.disposed && state.status === 'connected' && matchesBackgroundSshTarget(host, {
          hostId: state.hostId, address: state.target,
          endpoint: this.options.portable ? this.portableSshReconnectEndpoint() : undefined
        })
      }
      const available = (): boolean => primaryAvailable() || Boolean(this.mountedTerminals.matchesSshTarget(host.hostId, host.address, host.endpoint))
      return {
        ...base, available,
        open: async () => {
          if (primaryAvailable()) return this.ssh.openExtraShell('', { onOutput: () => {}, onClosed: () => {} })
          const mounted = this.mountedTerminals.matchesSshTarget(host.hostId, host.address, host.endpoint)
          if (mounted) return mounted.open()
          throw new Error('任务所属的 SSH 主机已断开。')
        }
      }
    }
    return { ...base, available: () => !this.disposed && !this.portableLocalUnavailable(),
      open: async () => new ConversationShell({ initialCwd: descriptor.cwd, requireWorkingDirectory: !!this.options.portable }) }
  }

  /** Whether the session is on the task's own host, so a notification about it may go out now. */
  private backgroundTargetCurrent(target: BackgroundTaskTarget): boolean {
    if (!target.available()) return false
    if (target.transport === 'local') {
      if (target.key.startsWith('local:')) {
        const id = target.key.slice('local:'.length)
        return this.mountedTerminals.getKind(id) === 'local'
      }
      return !this.web2term && !this.ssh.getState().attached
    }
    if (target.transport === 'web2term') {
      return Boolean(this.web2term?.alive && (!target.descriptor?.web2term || this.web2term.binding.agentId === target.descriptor.web2term.agentId)) ||
        this.mountedTerminals.hasLiveTarget('web2term', target.key, undefined, target.descriptor?.web2term?.agentId)
    }
    return Boolean(this.remoteShell?.alive && target.descriptor?.ssh &&
      this.ssh.getState().hostId === target.descriptor.ssh.hostId && this.ssh.getState().target === target.descriptor.ssh.address) ||
      this.mountedTerminals.hasLiveTarget('ssh', target.key, target.descriptor?.ssh)
  }

  /** Same transport the session terminal pane is showing: web2term, an attached SSH host, or local. */
  private extraTerminalTarget(): ExtraTerminalTarget {
    const web2term = this.web2term
    if (web2term && this.options.web2term) {
      const connection = this.options.web2term.connection
      return {
        transport: 'web2term',
        label: 'web2term · ' + (web2term.binding.deviceName || '设备'),
        // Never resumed after a restart: added terminals live only as long as this runtime.
        create: () => new Web2termShell({ ...web2term.binding, reconnect: false, cwd: web2term.cwd }, connection)
      }
    }
    const ssh = this.ssh.getState()
    if (ssh.attached && ssh.status === 'connected') {
      return { transport: 'ssh', label: ssh.name || ssh.target || 'SSH', hostId: ssh.hostId, cwd: sshWorkingDirectory(ssh) }
    }
    if (ssh.attached) throw new Error('SSH 未连接，请先连接或退出 SSH。')
    const unavailable = this.portableLocalUnavailable()
    if (unavailable) throw new Error(unavailable)
    return { transport: 'local', cwd: this.runner.getTerminalState().cwd || this.lastPersistedLocalCwd,
      requireWorkingDirectory: !!this.options.portable }
  }

  private currentConversationProject(): {
    machineScope: 'local' | 'ssh'
    hostId: string
    machineLabel: string
    name: string
    path: string
  } | null {
    const projectPath = this.environment.workingDirectory.trim()
    if (projectPath === '') return null
    const parts = projectPath.split(/[\\/]+/).filter((part) => part !== '')
    return {
      machineScope: this.environmentScope.scope,
      hostId: this.environmentScope.scope === 'local' ? this.options.localMachineId : this.environmentScope.hostId,
      machineLabel: this.environmentScope.label,
      name: parts[parts.length - 1] ?? projectPath,
      path: projectPath
    }
  }

  private broadcastConversations(): void {
    this.send(IpcChannels.conversationsChanged, this.currentMachineConversations())
  }

  private notifyUsageLimit(platformLabel: string, limit: PageUsageLimit): void {
    if (this.disposed) return
    const window = this.window
    if (this.active && window && !window.isDestroyed() && window.isFocused()) return
    if (window && !window.isDestroyed() && (!this.active || !window.isFocused()) && typeof window.flashFrame === 'function') {
      window.flashFrame(true)
    }
    const title = formatUsageLimitSummary(limit, platformLabel)
    const label = this.customTitle.trim()
    const body = `${label ? `「${label}」` : ''}${limit.message}，点击前往查看`
    const target = this.notificationTarget()
    showDesktopNotification(target, title, body, () => { this.focusNotification(target) })
  }
  private notifyHumanVerification(platformLabel: string, verification: PageHumanVerification): void {
    if (this.disposed) return
    const window = this.window
    if (window && !window.isDestroyed() && (!this.active || !window.isFocused()) && typeof window.flashFrame === 'function') {
      window.flashFrame(true)
    }
    const title = formatHumanVerificationSummary(platformLabel, verification)
    const label = this.customTitle.trim()
    const body = `${label ? `「${label}」` : ''}${verification.message}，点击前往处理`
    const target = this.notificationTarget()
    showDesktopNotification(target, title, body, () => { this.focusNotification(target) })
  }
  private notifyQuestion(question: string, count: number): void {
    if (this.taskEnded) return
    const window = this.window
    if (this.active && window && !window.isDestroyed() && window.isFocused()) return
    const summary = question.replace(/\s+/g, ' ').trim()
    const excerpt = summary.length > 140 ? `${summary.slice(0, 137)}...` : summary
    const target = this.notificationTarget()
    showDesktopNotification(target, '有问题等待回答', count > 1 ? `共 ${count} 个问题：${excerpt}` : excerpt,
      () => { this.focusNotification(target) })
  }
  private notifyTaskCompleted(body: string, messageId?: string): void {
    if (this.taskEnded) return
    if (this.taskCoordinator.hasError(this.activePlatformId, this.embed.getState().conversationId) ||
      !this.taskCoordinator.completionNotificationAllowed(this.activePlatformId, this.embed.getState().conversationId)) return
    const completedTaskId = this.taskCoordinator.completedTaskId(this.activePlatformId, this.embed.getState().conversationId)
    if (completedTaskId) {
      if (this.completedTaskNotifications.has(completedTaskId)) return
      this.completedTaskNotifications.add(completedTaskId)
      if (this.completedTaskNotifications.size > 256) this.completedTaskNotifications.delete(this.completedTaskNotifications.values().next().value!)
    }
    const window = this.window
    const groupReply = this.activeEmbed().groupTimelineReply
    const groupId = groupReply && groupReply.messageId === messageId ? groupReply.groupId : undefined
    const viewed = this.options.onTaskCompleted(this.id, groupId) === true
    if (viewed || (this.active && window && !window.isDestroyed() && window.isFocused())) return
    const target = this.notificationTarget()
    showDesktopNotification(target, 'Web2Term', body, () => { this.focusNotification(target) })
  }

  private notificationTarget(): NotificationTarget {
    return { sessionId: this.id, platformId: this.activePlatformId,
      conversationId: this.embed.getState().conversationId }
  }

  private send(channel: string, payload: unknown): void {
    const window = this.window
    if (!this.active || !window || window.isDestroyed()) return
    if (channel === IpcChannels.mysqlConnChanged || channel === IpcChannels.redisConnChanged || channel === IpcChannels.nacosConnChanged || channel === IpcChannels.questionChatState || channel === IpcChannels.backgroundTasksChanged || channel === IpcChannels.scheduledTasksChanged || channel === IpcChannels.remoteRipgrepChanged) {
      window.webContents.send(channel, payload, this.id)
    } else {
      window.webContents.send(channel, payload)
    }
  }
}
