import { EmergencyStopController } from './emergency-stop'
import { ScheduledTasks } from './scheduled-tasks'
import type { ScheduledTaskDraft, ScheduledTaskAction } from '../shared/scheduled-tasks'
import { COMPUTER_OVERLAY_GET, COMPUTER_OVERLAY_CHANGED, COMPUTER_OVERLAY_FIT, computerOverlayEmergencySnapshot } from '../shared/computer-overlay'
import type { ComputerOverlaySnapshot } from '../shared/computer-overlay'
import { ToolboxRouter } from './toolbox-router'
import { TOOLBOX_METHODS } from '../shared/toolbox'
import { DEFAULT_CHAT_VIEW, focusOutboundQueueActions, supportsFocusView, validFocusCancelDialogChoice } from '../shared/focus-chat'
import type { FocusOwner } from '../shared/focus-chat'
import { validFocusDraftEntry } from '../shared/focus-drafts'
import type { CompactionAction } from '../shared/conversation-compaction'
import type { StoredCompaction } from './conversation-compaction'
import type { ToolboxInvocation, ToolboxMethod } from '../shared/toolbox'
import type { AppApi } from '../shared/types'
import type { BackgroundTasksState, BackgroundTaskStopResult, BackgroundTaskDeleteResult } from '../shared/background-tasks'
import { join, posix, resolve } from 'node:path'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { copyFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, protocol, safeStorage, screen, shell, Tray, webContents } from 'electron'
import { APP_NAME, configureAppIdentity, installedWorkspacePath, portableWorkspace, workspacePath } from './app-identity'
import { acquireWorkspaceLock, INSTALLED_WORKSPACE_LOCK, markPortableWorkspaceInitialized } from './portable-workspace'
import { confirmPortableUpdateStartup, requestPortableRestart } from './portable-update'
import { importedWorkspaceReport, previewInstalledImport, stageInstalledImport } from './portable-import'
import type { PortableLocalConfiguration, PortableRecoveryItem } from '../shared/portable-workspace'
import { portableImportBlockerMessage } from '../shared/portable-workspace'
import { registerDesktopNotifications, showDesktopNotification } from './desktop-notifications'
import { messageMentionsUser } from '../shared/community-chat'
import { validSshTextFileTarget } from '../shared/ssh-file-edit'
import type { SshTextFileTarget, SshTextFileSaveRequest } from '../shared/ssh-file-edit'
import type { SshMonitorRequest, SshMonitorResult } from '../shared/ssh-monitor'
import { blockPlatformWebNotifications } from './embed-permissions'
import { roundBounds, sanitizeRendererEmbedVisibilityDiag, writeEmbedVisibilityDiagnostic } from './embed-visibility-log'
import { openFocusHtmlPreview } from './focus-html-preview'
import { configureWindowsAppDetails } from './windows-app-details'
import { registerNotificationSound } from './notification-sound'
import { NotificationActivationRouter, notificationProtocol } from './notification-target'
import { taskbarCountIcon } from './taskbar-badge'
import { LINUX_AGENT_FILE_NAME, LinuxAgentDownloader } from './linux-agent-download'
import { PortableZipDownloader } from './portable-zip-download'
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import {
  EMBED_LOGIN_URL,
  IpcChannels,
  isSavedConversationId,
  terminalNotesOwnerKey
} from '../shared/types'
import { readGitDiff, readGitLog } from './git'
import { getGithubCliState, logoutGithubCli } from './github-cli'
import { getGithubRepositoryPage } from './github-repositories'
import { cloneGithubRepository } from './github-clone'
import { validGithubCloneRequest } from '../shared/github'
import type { GithubCloneRequest, GithubCloneResult } from '../shared/github'
import { registerPdfAssetHandler, registerLocalAssetSchemes } from './pdf-assets'
import { sshWorkingDirectory } from '../shared/ssh-directory'
import { nodeFallback } from './environment'
import { DEFAULT_BACKEND_URL } from '../shared/backend-url'
import { resolveBackendSettingsPatch, saveBackendSettings } from './backend-settings'
import { BackendAuthService } from './backend-auth'
import { ReleaseNotesService } from './release-notes'
import { DeepSeekModelService } from './deepseek-model'
import { FeedbackService } from './feedback'
import { CommunityChatService } from './community-chat'
import { CommunityStickerService } from './community-stickers'
import { AccountTerminalNotesService } from './account-terminal-notes'
import type { AccountTerminalNoteImport } from '../shared/account-terminal-notes'
import { TerminalNoteSync } from './terminal-note-sync'
import type { TerminalNoteAccount } from './terminal-notes'
import { AdminService } from './admin'
import { DEFAULT_SOFTWARE_PROXY, normalizeSoftwareProxy, readSoftwareProxy } from '../shared/software-proxy'
import { normalizeConnectionProxy } from '../shared/connection-proxy'
import { COOKIE_IMPORT_TASK_MESSAGE, MODEL_PROXY_TASK_MESSAGE } from '../shared/operation-block'
import { applySoftwareProxy, createSoftwareSocket, softwareFetch, softwareUploadWithProgress } from './software-network'
import { DesktopPresence } from './desktop-presence'
import { QqMailService } from './qq-mail'
import { verifyQqMailConnection, sendQqMailNotification } from './qq-mail-transport'
import type { QqMailSettingsDraft, QqMailResult } from '../shared/qq-mail'
import { DEFAULT_COMPUTER_USE_PREFERENCES, resolveComputerUseCapability } from '../shared/computer-use'
import { parseComputerUsePreferencesPatch, readComputerUsePreferences, saveComputerUsePreferences } from './computer-use-settings'
import { desktopActivityRequestsPause, HUMAN_PAUSE_STRIKES, WindowsHelperManager } from './windows-helper'
import { writeDesktopActivityDiagnostic } from './desktop-activity-log'
import { WindowsAppCatalog } from './windows-app-catalog'
import { WindowsObservationService } from './windows-observation'
import { DesktopCoordinator } from './desktop-coordinator'
import { WindowsWindowCatalog } from './windows-window-catalog'
import { Web2termConnection } from './web2term-connection'
import { WindowsAgent } from './windows-agent'
import { EMPTY_WINDOWS_AGENT, WINDOWS_AGENT_GET, WINDOWS_AGENT_SET_ENABLED, WINDOWS_AGENT_CHANGED } from '../shared/windows-agent'
import { disconnectUnusedWeb2term, parseWeb2termBinding, restorePortableWeb2termBinding, restoreWeb2termSessions, web2termHostId } from './web2term-shell'
import type { Web2termSessionBinding, Web2termShell } from './web2term-shell'
import { PRIMARY_TERMINAL_ID } from '../shared/mounted-terminals'
import type { MountedTerminalsState } from '../shared/mounted-terminals'
import { EMPTY_WEB2TERM_CONNECTION, EMPTY_WEB2TERM_TERMINALS } from '../shared/types'
import { CHAT_PLATFORMS, CHATGPT_PLATFORM, DEFAULT_PLATFORM_ID, platformById } from '../shared/platforms'
import type { ChatPlatform } from '../shared/platforms'
import type {
  AppInfo,
  AppSettings,
  AppSettingsPatch,
  AppTheme,
  BackendLoginCodeDraft,
  BackendLoginDraft,
  AutomationState,
  Conversation,
  ConversationMessage,
  EmbedAuthState,
  EmbedBounds,
  EmbedCommand,
  EmbedState,
  ExecutionMode,
  ExecutionRecord,
  RecentCommandRunResult,
  InterceptorStatus,
  PageHumanVerificationKind,
  ArchivedManagedSessionSummary,
  ManagedSessionSummary,
  WorkspaceState,
  Web2termWorkspaceOptions,
  SessionImportDraft,
  SessionImportResult,
  SshHost,
  SshPdfPreviewRequest,
  SshHostDraft,
  SshDownloadTask,
  SshUploadTask,
  SshTransferDirection,
  SshTransferTask,
  SshFileEntry,
  SshState,
  TerminalNotes,
  TerminalNotesOwner,
  TerminalState,
  ExtraTerminalPtyRestart,
  ExtraTerminalsState,
  LinuxAgentDownloadState,
  UpdateStatus,
  DiagnosticLogsExportResult
} from '../shared/types'
import { embedAuthState, importCookieSet, importSessionToken, previewSessionImport } from './session-import'
import { applyChatPartitionProxy, clearPlatformAccountPartition, listPlatformAccounts, newPlatformAccount, platformForAccount, removePlatformAccount, savePlatformAccount, setPlatformAccountQuota } from './platform-accounts'
import { AccountSendCoordinator, ResourceLeaseCoordinator } from './group-coordinators'
import { GroupManager, type GroupRuntimeAdapter } from './group-manager'
import { GroupAgentAssistantService } from './group-agent-assistant'
import type { GroupAgentAssistantSendRequest, GroupAgentAssistantStartRequest } from '../shared/group-agent-assistant'
import { createGitWorktree, getWorktreeStatus, isLocalDirectory, pathsEqual, removeGitWorktree } from './group-worktree'
import { sanitizeGroupAttachmentFileName } from '../shared/group-chat'
import type { AddGroupAgentDraft, CreateGroupDraft, GroupWorktreeOptions, GroupWorktreeRemoveOptions, SendGroupMessageDraft, UpdateGroupAgentDraft, UpdateGroupDraft } from '../shared/group-chat'
import { ACCOUNT_PLATFORMS, canRemovePlatformAccount, DEFAULT_PLATFORM_ACCOUNT_ID, fallbackPlatformAccountId, isPlatformAccountId, supportsPlatformAccounts } from '../shared/platform-accounts'
import type { AccountPlatformId } from '../shared/platform-accounts'
import { ConversationStore } from './db'
import { DEFAULT_APPEARANCE, MAX_THEME_BACKGROUND_HISTORY, PALETTES, THEME_BACKGROUND_SCHEME, defaultPalette, isAppearance, isPalette, isThemeBackground, isThemeBackgroundFileName, paletteTheme, readAppearance, readThemeBackground, resolvedPalette, themeBackgroundSettingKey, type Appearance, type Palette, type ThemeBackgroundHistoryItem, type WindowAppearance } from '../shared/appearance'
import { migrateThemeBackgroundData, serveThemeBackground, writeThemeBackgroundFile } from './theme-background-files'
import type { FocusThemeBackgroundResult } from '../shared/types'
import { readStartupTheme } from './startup-theme'
import { AppDialogs } from './app-dialog'
import { workspaceDirectory, workspaceProjectDraft, workspaceSessionOptions } from './workspace-projects'
import { rebaseProjectDirectory } from './portable-paths'
import { EMPTY_SSH_STATE, SessionRuntime } from './session-runtime'
import { installAppLog, installNetLog } from './app-log'
import { exportDiagnosticLogs } from './log-export'
import { EMPTY_NACOS_VIEW_STATE, isQuestionPayload } from '../shared/types'
import { NacosView } from './nacos-view'
import { applyPortableUpdate, applyUpdateProxy, checkForUpdates, downloadUpdate, getUpdateStatus, installUpdate, setUpdaterBroadcast, startUpdateSchedule } from './updater'

try {
  configureAppIdentity()
} catch (error) {
  if (process.env.WEB2TERM_PORTABLE_TRIAL !== 'true') dialog.showErrorBox(`${APP_NAME} 启动失败`, (error as Error).message)
  process.exit(1)
}

let portableTrialStarting = portableWorkspace()?.launch?.trial === true
const portableTrialDeadline = portableTrialStarting ? setTimeout(() => app.exit(1), 95_000) : undefined

const portablePartitions = new Set<Electron.Session>()
if (portableWorkspace()) {
  app.on('session-created', partition => {
    if (partition.storagePath) portablePartitions.add(partition)
  })
}

/*
 * Before anything else, so a failure during startup is itself recorded.
 *
 * Both are off unless their flag is set. `installNetLog` must run before the network service
 * starts, which is why it lives here rather than inside `whenReady`.
 */
const netLogFile = installNetLog()
const appLogFile = installAppLog()

/*
 * Stop Chromium from dialling hosts that a platform declares unreachable from this machine.
 *
 * `hif-dliq.deepseek.com` is IPv6-only and this machine has no IPv6 route, so the page's
 * background beacon to it failed every ~6.5s and Chromium printed a `net_error -100` line that
 * names no host — 24 of them in one 149-second run, all from that one destination. Nothing the
 * app can do makes the host reachable; it can only stop asking. See the field's comment on
 * `ChatPlatform` for why it is declared there, and for when to delete it.
 *
 * Must run before `app.whenReady()`, like the net log: the host resolver is built during
 * startup and this switch is read once.
 */
const unresolvableHosts = CHAT_PLATFORMS.flatMap((platform) => platform.unresolvableHosts)
if (unresolvableHosts.length > 0) {
  const rules = unresolvableHosts.map((host) => `MAP ${host} ~NOTFOUND`).join(', ')
  // `appendArgument` rather than `appendSwitch`: the rule text contains spaces, and
  // `--host-resolver-rules=MAP a ~NOTFOUND` has to stay ONE command-line token.
  app.commandLine.appendArgument(`--host-resolver-rules=${rules}`)
}

const rendererDevServerUrl = process.env['ELECTRON_RENDERER_URL']
const appDialogs = new AppDialogs(windowAppearance, rendererDevServerUrl)
const isDev = !app.isPackaged
registerLocalAssetSchemes()
const themeBackgroundDirectory = join(workspacePath(), 'theme-backgrounds')
const SETTING_EXECUTION_MODE = 'executionMode'
const SETTING_THEME = 'theme'
const SETTING_THEME_BACKGROUND_HISTORY_MIGRATED = 'appearance.backgroundHistoryMigrated'
/**
 * The pre-per-platform embed proxy key.
 *
 * Kept only so an existing installation is not silently reset to "no proxy" the first time this
 * version runs. Everything now lives under one key PER PLATFORM (`embedProxy:claude`), because a
 * single shared value cannot say "chatgpt.com goes through the proxy, claude.ai goes direct" —
 * and those are different destinations that routinely need different routes.
 */
const SETTING_EMBED_PROXY_LEGACY = 'embedProxy'
const embedProxyKey = (platformId: string): string => `embedProxy:${platformId}`
const SETTING_SSH_PROXY = 'sshProxy'
const SETTING_SOFTWARE_PROXY = 'softwareProxy'
const SETTING_UPDATE_PROXY = 'updateProxy'
const SETTING_DEFAULT_PLATFORM = 'defaultPlatformId'
const SETTING_DEFAULT_CHAT_VIEW = 'defaultChatView'
const SETTING_LOAD_ALL_SESSION_PAGES = 'loadAllSessionPagesOnStartup'
const SETTING_USER_AVATAR = 'userAvatarDataUrl'
const SETTING_USER_AVATAR_SOURCE = 'userAvatarSourceDataUrl'
const SETTING_USER_AVATAR_POSITION_X = 'userAvatarPositionX'
const SETTING_USER_AVATAR_POSITION_Y = 'userAvatarPositionY'
const SETTING_USER_AVATAR_SCALE = 'userAvatarScale'
const SETTING_LOCAL_MACHINE_ID = 'localMachineId'
const SETTING_WORKSPACE_SESSION_ID = 'workspaceSessionId'
const SETTING_WORKSPACE_GROUP_ID = 'workspaceGroupId'
const SETTING_WORKSPACE_OPEN_SSH_DIALOG = 'workspaceOpenSshDialog'

function readAvatarPosition(value: string | null): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 50
}

function readAvatarScale(value: string | null): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(1, Math.min(4, parsed)) : 1
}

function readDefaultChatView(value: string | null): 'original' | 'local' | 'focus' {
  return value === 'original' || value === 'local' || value === 'focus' ? value : DEFAULT_CHAT_VIEW
}

let managerWindow: BrowserWindow | null = null
/** Role-gated administration window; only administrator accounts can open it. */
let adminWindow: BrowserWindow | null = null
let communityChatWindow: BrowserWindow | null = null
let quitAfterAdminClose = false
let applicationReady = false
let computerUseOverlayWindow: BrowserWindow | null = null
const linuxAgentDownloader = new LinuxAgentDownloader((state) => {
  if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send(IpcChannels.linuxAgentDownloadChanged, state)
})
const canDownloadPortableZip = process.platform === 'win32' && process.arch === 'x64' && !portableWorkspace()
const portableZipDownloader = new PortableZipDownloader(state => {
  if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send(IpcChannels.portableZipChanged, state)
})
let tray: Tray | null = null
let quitting = false
let portableImportBusy = false
let store: ConversationStore | null = null
let scheduledTasks: ScheduledTasks | null = null
let backendAuth: BackendAuthService | null = null
let desktopPresence: DesktopPresence | null = null
let communityChat: CommunityChatService | null = null
let communityStickers: CommunityStickerService | null = null
let qqMail: QqMailService | null = null
let web2termConnection: Web2termConnection | null = null
let windowsAgent: WindowsAgent | null = null
let groupManager: GroupManager | null = null
let groupAgentAssistant: GroupAgentAssistantService | null = null
let currentGroupId: string | null = null
const accountSendCoordinator = new AccountSendCoordinator()
const resourceLeaseCoordinator = new ResourceLeaseCoordinator()
let localMachineId = ''
let settings: AppSettings = { ...DEFAULT_COMPUTER_USE_PREFERENCES, appearance: DEFAULT_APPEARANCE, theme: 'light', backendUrl: DEFAULT_BACKEND_URL, forceDefaultBackendUrl: true, softwareProxy: DEFAULT_SOFTWARE_PROXY, embedProxy: {}, sshProxy: '', updateProxy: '', userAvatarDataUrl: '', userAvatarSourceDataUrl: '', userAvatarPositionX: 50, userAvatarPositionY: 50, userAvatarScale: 1, defaultPlatformId: DEFAULT_PLATFORM_ID, defaultChatView: DEFAULT_CHAT_VIEW, loadAllSessionPagesOnStartup: false }
const runtimes = new Map<string, SessionRuntime>()
let pendingRestoreWrites: Set<SessionRuntime> | null = null
const notificationActivations = new NotificationActivationRouter(notificationProtocol(app.isPackaged),
  target => {
    if ('kind' in target) {
      openCommunityChatWindow(target.messageId)
      return true
    }
    return runtimes.get(target.sessionId)?.focusNotification(target) ?? false
  },
  () => createManagerWindow())
const releaseNotes = new ReleaseNotesService(() => ({ backendUrl: settings.backendUrl, machineId: localMachineId }), softwareFetch)
const deepSeekModel = new DeepSeekModelService(() => ({ backendUrl: settings.backendUrl }), softwareFetch)
const feedback = new FeedbackService(() => ({
  auth: backendAuth?.getState() ?? { backendUrl: '', status: 'signed-out', user: null, expiresAt: null },
  credentials: backendAuth?.getConnectionCredentials() ?? null,
  machineId: localMachineId, appVersion: app.getVersion(), platform: `${process.platform}-${process.arch}`
}), softwareFetch, rejected => backendAuth?.rejectCredentials(rejected))
const accountTerminalNotes = new AccountTerminalNotesService(() => backendAuth?.getConnectionCredentials() ?? null, softwareFetch,
  rejected => backendAuth?.rejectCredentials(rejected))
function terminalNoteAccount(): TerminalNoteAccount | null {
  const auth = backendAuth?.getState()
  return auth?.user ? { backendUrl: auth.backendUrl, accountId: auth.user.publicId } : null
}
const terminalNoteSync = new TerminalNoteSync(() => store, terminalNoteAccount, accountTerminalNotes, ownerKey => {
  for (const runtime of runtimes.values()) runtime.refreshTerminalNotesForOwner(ownerKey)
})
function resumeTerminalNoteSync(): void {
  void terminalNoteSync.resumePending().catch(() => console.error('Could not read pending terminal note syncs'))
}
const admin = new AdminService(() => backendAuth?.getConnectionCredentials() ?? null, softwareFetch, () => invalidateReleaseNotes(),
  () => { void backendAuth?.refreshProfile() }, () => invalidateDeepSeekModel())
function invalidateReleaseNotes(): void {
  releaseNotes.invalidate()
  if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send(IpcChannels.releaseNotesChanged)
}
function invalidateDeepSeekModel(): void {
  deepSeekModel.invalidate()
  if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send(IpcChannels.deepseekModelChanged)
}
function setBackendUrlState(backendUrl: string): void {
  const changed = settings.backendUrl !== backendUrl
  settings = { ...settings, backendUrl }
  if (changed) {
    desktopPresence?.setBackendUrl(backendUrl)
    communityChat?.credentialsChanged()
    invalidateReleaseNotes()
    invalidateDeepSeekModel()
  }
}
// Installed: self-contained Windows-only extraResource outside app.asar. Development: `npm run build` output.
const windowsHelper = new WindowsHelperManager({ packaged: app.isPackaged, executablePath: app.isPackaged
  ? join(process.resourcesPath, 'windows-helper', 'Web2Term.WindowsHelper.exe')
  : join(app.getAppPath(), 'out', 'windows-helper', 'Web2Term.WindowsHelper.exe') })
const windowsApps = new WindowsAppCatalog(windowsHelper)
const desktopWindows = new WindowsWindowCatalog(windowsHelper)
const desktopObservations = new WindowsObservationService(windowsHelper, desktopWindows)
const desktopCoordinator = new DesktopCoordinator(() => desktopObservations.invalidateAllInputs())
desktopCoordinator.subscribe(() => {
  const state = desktopCoordinator.getState()
  windowsHelper.setDesktopOwner(state.draining ? null : state.owner)
})
windowsHelper.subscribeDesktopActivity(event => {
  if (event.kind === 'human-stop') {
    // Capture the live goal before global cancellation clears it; the top overlay shows the stop receipt.
    try { readComputerOverlaySnapshot() } catch { /* Display failure must never block emergency cancellation. */ }
    emergencyStop.trigger('mouse-gesture')
    writeDesktopActivityDiagnostic(event, true)
    return
  }
  desktopObservations.invalidateAllInputs()
  const paused = desktopActivityRequestsPause(event) && desktopCoordinator.takeHumanControl(event.owner)
  writeDesktopActivityDiagnostic(event, paused)
  // Fewer strikes only interrupt the step; tell the user before the next one pauses computer use.
  if (event.kind === 'human-input' && event.strike !== null && event.strike < HUMAN_PAUSE_STRIKES && managerWindow && !managerWindow.isDestroyed())
    managerWindow.webContents.send(IpcChannels.desktopInputWarning, { strike: event.strike, limit: HUMAN_PAUSE_STRIKES, input: event.input, at: Date.now() })
  if (paused) void runtimes.get(event.owner.sessionId)?.pauseForUserInput(event.owner).catch(() => {
    // The task gate is already closed. Do not log native input, titles or task contents.
    console.warn('[desktop] computer use pause cancellation acknowledgement incomplete')
  })
})
const emergencyStop = new EmergencyStopController({ desktop: desktopCoordinator, helper: windowsHelper,
  gestureAvailable: () => {
    const desktop = desktopCoordinator.getState(), helper = windowsHelper.getState()
    return !!desktop.owner && !desktop.draining && helper.phase === 'ready' && helper.actions.includes('click')
  },
  sessions: () => runtimes.values(), changed: state => {
    if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send(IpcChannels.emergencyStopChanged, state)
  } })
windowsHelper.subscribe(() => {
  const state = windowsHelper.getState()
  desktopCoordinator.setNativeBlocked(!emergencyStop.isActive() && state.pid !== null && state.phase !== 'ready')
})
windowsHelper.subscribe(() => emergencyStop.refresh())
desktopCoordinator.subscribe(() => emergencyStop.refresh())
let currentSessionId: string | null = null
type UnseenCompletionCount = { total: number; group?: { id: string; count: number } }
const unseenCompletedTasks = new Map<string, UnseenCompletionCount>()
const pendingQuestionsBySession = new Map<string, Map<string, number>>()
const humanVerificationsBySession = new Map<string, Map<string, PageHumanVerificationKind>>()
const usageLimitsBySession = new Map<string, Set<string>>()

function refreshTaskbarCount(): void {
  if (process.platform !== 'win32' || !managerWindow || managerWindow.isDestroyed()) return
  const completedCount = [...unseenCompletedTasks.values()].reduce((sum, value) => sum + value.total, 0)
  const pendingCount = [...pendingQuestionsBySession.values()].reduce((sum, platforms) => sum + [...platforms.values()].reduce((total, value) => total + value, 0), 0)
  let verificationCount = 0
  let confirmationCount = 0
  for (const platforms of humanVerificationsBySession.values()) {
    for (const kind of platforms.values()) {
      if (kind === 'confirmation') confirmationCount++
      else verificationCount++
    }
  }
  let usageLimitCount = 0
  for (const platforms of usageLimitsBySession.values()) usageLimitCount += platforms.size
  const attentionCount = pendingCount + verificationCount + confirmationCount + usageLimitCount
  const overlay = attentionCount > 0 ? taskbarCountIcon(attentionCount, 'orange') : completedCount > 0 ? taskbarCountIcon(completedCount) : null
  const parts: string[] = []
  if (verificationCount > 0) parts.push(`${verificationCount} 个真人验证`)
  if (confirmationCount > 0) parts.push(`${confirmationCount} 个页面确认`)
  if (usageLimitCount > 0) parts.push(`${usageLimitCount} 个额度已用完`)
  if (pendingCount > 0) parts.push(`${pendingCount} 个问题`)
  const description = parts.length > 0
    ? `${parts.join('、')}等待处理`
    : completedCount > 0
      ? `${completedCount} 个已完成任务尚未查看`
      : ''
  managerWindow.setOverlayIcon(overlay, description)
  if (verificationCount === 0 && confirmationCount === 0 && usageLimitCount === 0) managerWindow.flashFrame(false)
}

function recordUsageLimit(id: string, platformId: string, active: boolean): void {
  let platforms = usageLimitsBySession.get(id)
  if (!platforms && active) {
    platforms = new Set()
    usageLimitsBySession.set(id, platforms)
  }
  if (!platforms) return
  if (active) {
    if (platforms.has(platformId)) return
    platforms.add(platformId)
  } else {
    if (!platforms.delete(platformId)) return
    if (platforms.size === 0) usageLimitsBySession.delete(id)
  }
  refreshTaskbarCount()
}

function recordHumanVerification(id: string, platformId: string, active: boolean, kind: PageHumanVerificationKind = 'verification'): void {
  let platforms = humanVerificationsBySession.get(id)
  if (!platforms && active) {
    platforms = new Map()
    humanVerificationsBySession.set(id, platforms)
  }
  if (!platforms) return
  if (active) {
    if (platforms.get(platformId) === kind) return
    platforms.set(platformId, kind)
  } else {
    if (!platforms.delete(platformId)) return
    if (platforms.size === 0) humanVerificationsBySession.delete(id)
  }
  refreshTaskbarCount()
}

function recordPendingQuestions(id: string, platformId: string, count: number): void {
  let platforms = pendingQuestionsBySession.get(id)
  if (!platforms && count > 0) {
    platforms = new Map()
    pendingQuestionsBySession.set(id, platforms)
  }
  if (!platforms || (platforms.get(platformId) ?? 0) === count) return
  if (count > 0) platforms.set(platformId, count)
  else {
    platforms.delete(platformId)
    if (platforms.size === 0) pendingQuestionsBySession.delete(id)
  }
  refreshTaskbarCount()
}

function restoreUnseenCompletedCount(id: string): void {
  try {
    const saved = JSON.parse(store?.getSetting(`unseenCompletedCount:${id}`) || '0') as number | UnseenCompletionCount | null
    const total = typeof saved === 'number' ? saved : saved?.total ?? 0
    const group = typeof saved === 'object' ? saved?.group : undefined
    if (Number.isSafeInteger(total) && total > 0) {
      unseenCompletedTasks.set(id, group && typeof group.id === 'string' && Number.isSafeInteger(group.count) &&
        group.count > 0 && group.count <= total ? { total, group } : { total })
    } else unseenCompletedTasks.delete(id)
  } catch { console.warn('[notification] failed to restore unread completion count') }
}

function setUnseenCompletedCount(id: string, count: UnseenCompletionCount): void {
  try { store?.setSetting(`unseenCompletedCount:${id}`, JSON.stringify(count.group ? count : count.total)) }
  catch { console.warn('[notification] failed to save unread completion count') }
  if (count.total > 0) unseenCompletedTasks.set(id, count)
  else unseenCompletedTasks.delete(id)
}

function markSessionViewed(id: string | null): void {
  if (id && unseenCompletedTasks.has(id)) {
    setUnseenCompletedCount(id, { total: 0 })
    refreshTaskbarCount()
    broadcastManagedSessions()
  }
}

function markCurrentViewViewed(): void {
  if (currentSessionId) {
    markSessionViewed(currentSessionId)
    return
  }
  if (!currentGroupId) return
  let changed = false
  for (const [id, count] of unseenCompletedTasks) {
    if (count.group?.id === currentGroupId && runtimes.get(id)?.getGroupId() === currentGroupId) {
      setUnseenCompletedCount(id, { total: count.total - count.group.count })
      changed = true
    }
  }
  if (changed) {
    refreshTaskbarCount()
    broadcastManagedSessions()
  }
}

function recordCompletedTask(id: string, groupId?: string): boolean {
  const timelineGroupId = groupId && runtimes.get(id)?.getGroupId() === groupId ? groupId : undefined
  if (managerWindow && !managerWindow.isDestroyed() && managerWindow.isFocused() &&
    (id === currentSessionId || (timelineGroupId && timelineGroupId === currentGroupId && currentSessionId === null))) return true
  const previous = unseenCompletedTasks.get(id)
  const total = Math.min(Number.MAX_SAFE_INTEGER, (previous?.total ?? 0) + 1)
  const group = timelineGroupId ? {
    id: timelineGroupId,
    count: Math.min(total, (previous?.group?.id === timelineGroupId ? previous.group.count : 0) + 1)
  } : previous?.group
  setUnseenCompletedCount(id, { total, group })
  broadcastManagedSessions()
  refreshTaskbarCount()
  return false
}
let workspaceOpenSshDialog = false
let workspaceBackgroundTasksFocus: { sessionId: string; nonce: number } | null = null
let backgroundTasksFocusSeq = 0

/** The user's own Nacos console, shown inside the window on demand. Null until first opened. */
const nacosViews = new Map<string, NacosView>()

/*
 * The startup splash.
 *
 * WHY A SEPARATE WINDOW RATHER THAN AN OVERLAY
 * -------------------------------------------
 * The chat page is a native `WebContentsView` layered ON TOP of the renderer, so a DOM
 * overlay in the main window would be painted UNDER it - the animation would be invisible
 * exactly while it is needed. A second BrowserWindow also runs in its own renderer process,
 * which is what keeps the animation smooth while the main process is busy probing the
 * machine, opening the database, and starting the first page load.
 *
 * It is a standalone static HTML file: motion is CSS, and its small inline script only
 * follows the native theme. It does not depend on the workspace renderer or preload.
 */
let splashWindow: BrowserWindow | null = null
let splashClosing = false
let splashReady = false
let splashShownAt: number | null = null
let splashCloseRequested = false
/** Fallback timer, cleared as soon as the splash closes for the normal reason. */
let splashFallbackTimer: ReturnType<typeof setTimeout> | null = null
let splashCloseTimer: ReturnType<typeof setTimeout> | null = null
let splashFirstPaint: Promise<void> | null = null
let managerStartup: {
  nativeReady: boolean
  workspacePainted: boolean
  expired: boolean
  timer: ReturnType<typeof setTimeout>
} | null = null

const SPLASH_WIDTH = 380
const SPLASH_HEIGHT = 264
/** A broken splash renderer must not stop the workspace from initializing. */
const SPLASH_FIRST_PAINT_MAX_MS = 3_000
/** Keep the animation visible for at least three seconds, even when the page is cached. */
const SPLASH_MIN_VISIBLE_MS = 3_000
/**
 * Chat-load deadline, measured from workspace creation rather than process startup.
 *
 * The normal exit is the first `did-stop-loading` of the visible chat view. That event never
 * fires when the page cannot be reached at all, and without this the splash would sit on top
 * of an otherwise working app forever. Deliberately generous: the splash is only wrong when
 * it outlives the thing it is covering.
 */
const SPLASH_MAX_MS = 20_000
// A slow local renderer can outlast the embedded page deadline. Bound that
// wait separately in case the preload or workspace never sends its signal.
const WORKSPACE_PAINT_MAX_MS = 40_000

const COMPUTER_USE_OVERLAY_WIDTH = 720
const COMPUTER_USE_OVERLAY_HEIGHT = 160
const COMPUTER_USE_OVERLAY_MARGIN = 24
let computerUseOverlayWidth = COMPUTER_USE_OVERLAY_WIDTH
let computerUseOverlayHeight = COMPUTER_USE_OVERLAY_HEIGHT
let lastActiveComputerOverlaySnapshot: ComputerOverlaySnapshot | null = null
let refreshComputerUseOverlay: (() => void) | null = null

function positionComputerUseOverlay(window: BrowserWindow): void {
  if (!managerWindow || managerWindow.isDestroyed()) return
  const display = screen.getDisplayMatching(managerWindow.getBounds())
  const { workArea } = display
  const current = window.getBounds()
  const width = Math.min(computerUseOverlayWidth, Math.max(1, workArea.width - COMPUTER_USE_OVERLAY_MARGIN * 2))
  const height = Math.min(computerUseOverlayHeight, workArea.height)
  const bounds = {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.min(COMPUTER_USE_OVERLAY_MARGIN, workArea.height - height),
    width,
    height
  }
  if (bounds.x !== current.x || bounds.y !== current.y || bounds.width !== current.width || bounds.height !== current.height) window.setBounds(bounds)
}

function showComputerUseOverlay(): void {
  if (!computerUseOverlayWindow || computerUseOverlayWindow.isDestroyed()) return
  positionComputerUseOverlay(computerUseOverlayWindow)
  if (!computerUseOverlayWindow.isVisible()) computerUseOverlayWindow.showInactive()
  computerUseOverlayWindow.setAlwaysOnTop(true, 'screen-saver')
  // A topmost fullscreen window created later (a PowerPoint slide show) stacks above us; showInactive
  // on an already visible window does not change z-order. moveTop re-asserts it without activation.
  computerUseOverlayWindow.moveTop()
}

function hideComputerUseOverlay(): void {
  if (computerUseOverlayWindow && !computerUseOverlayWindow.isDestroyed()) computerUseOverlayWindow.hide()
}

function readComputerOverlaySnapshot(): ComputerOverlaySnapshot | null {
  const stop = emergencyStop.getState()
  if (stop.active) return computerOverlayEmergencySnapshot(lastActiveComputerOverlaySnapshot, stop)
  const snapshot = currentSessionId ? runtimes.get(currentSessionId)?.getComputerOverlaySnapshot() ?? null : null
  lastActiveComputerOverlaySnapshot = snapshot && !snapshot.completed ? snapshot : null
  return snapshot
}

function createComputerUseOverlay(parent: BrowserWindow): void {
  if (computerUseOverlayWindow && !computerUseOverlayWindow.isDestroyed()) return

  const window = new BrowserWindow({
    width: COMPUTER_USE_OVERLAY_WIDTH,
    height: COMPUTER_USE_OVERLAY_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/overlay.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  computerUseOverlayWindow = window
  window.setIgnoreMouseEvents(true)
  window.setContentProtection(true)
  window.setAlwaysOnTop(true, 'screen-saver')
  positionComputerUseOverlay(window)
  window.on('closed', () => {
    clearInterval(refreshTimer)
    screen.removeListener('display-metrics-changed', reposition)
    screen.removeListener('display-removed', reposition)
    if (computerUseOverlayWindow === window) {
      computerUseOverlayWindow = null
      refreshComputerUseOverlay = null
    }
  })
  // Pull once via the narrow preload bridge; then push only changed display snapshots.
  let previousSnapshot = ''
  let refreshFailed = false
  const refresh = (): void => {
    if (window.isDestroyed() || window.webContents.isLoadingMainFrame()) return
    let operation = 'read snapshot'
    try {
      const snapshot = readComputerOverlaySnapshot()
      const encoded = JSON.stringify(snapshot)
      operation = 'publish snapshot'
      if (encoded !== previousSnapshot) {
        window.webContents.send(COMPUTER_OVERLAY_CHANGED, snapshot)
        previousSnapshot = encoded
      }
      operation = 'update window visibility'
      if (snapshot) showComputerUseOverlay()
      else hideComputerUseOverlay()
      refreshFailed = false
    } catch {
      if (!refreshFailed) console.warn(`[computer-overlay] failed to ${operation}`)
      refreshFailed = true
    }
  }
  refreshComputerUseOverlay = refresh
  // Periodic refresh also expires the brief completion and emergency-stop notices.
  const refreshTimer = setInterval(refresh, 500)
  refreshTimer.unref()
  const reposition = (): void => { if (!window.isDestroyed()) positionComputerUseOverlay(window) }
  screen.on('display-metrics-changed', reposition)
  screen.on('display-removed', reposition)
  window.webContents.on('did-finish-load', () => { previousSnapshot = ''; refresh() })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('preload-error', () => console.warn('[computer-overlay] preload failed'))
  window.webContents.on('render-process-gone', (_event, detail) => console.warn(`[computer-overlay] renderer exited: ${detail.reason}`))
  window.once('ready-to-show', refresh)

  const overlayUrl = rendererDevServerUrl ? `${rendererDevServerUrl.replace(/\/$/, '')}/overlay.html` : null
  const loaded = overlayUrl ? window.loadURL(overlayUrl) : window.loadFile(join(__dirname, '../renderer/overlay.html'))
  void loaded.catch(() => console.warn('[computer-overlay] renderer failed to load'))

  parent.on('move', () => { if (!window.isDestroyed()) positionComputerUseOverlay(window) })
  parent.on('resize', () => { if (!window.isDestroyed()) positionComputerUseOverlay(window) })
  parent.on('show', refresh)
  // Keep the native window hidden until a live computer-use task is available.
  hideComputerUseOverlay()
}

// Tray activation, a second launch and session selection must not bypass the
// first-paint wait, including when the splash itself failed to load.
function focusManagerWindow(): void {
  if (quitting || portableTrialStarting || managerStartup || splashWindow || splashClosing || !managerWindow || managerWindow.isDestroyed()) return
  if (managerWindow.isMinimized()) managerWindow.restore()
  managerWindow.show()
  managerWindow.focus()
}

function waitForManagerPaint(window: BrowserWindow): void {
  managerStartup = {
    nativeReady: false,
    workspacePainted: false,
    expired: false,
    timer: setTimeout(() => {
      if (!managerStartup || managerWindow !== window || quitting) return
      console.warn('[splash] workspace first-frame deadline reached; revealing the loading view')
      managerStartup.expired = true
      closeSplashWindow(true)
      showManagerWhenReady()
    }, WORKSPACE_PAINT_MAX_MS)
  }
  window.once('ready-to-show', () => {
    if (!managerStartup || managerWindow !== window) return
    managerStartup.nativeReady = true
    showManagerWhenReady()
  })
}

function onWorkspacePainted(event: IpcMainEvent): void {
  if (!managerStartup || !isManagerEvent(event) || managerStartup.workspacePainted) return
  managerStartup.workspacePainted = true
  console.info('[splash] workspace first frame ready')
  showManagerWhenReady()
}

function managerPaintReady(): boolean {
  return !!managerStartup && (managerStartup.expired || (managerStartup.nativeReady && managerStartup.workspacePainted))
}

function showManagerWhenReady(): void {
  if (quitting || portableTrialStarting || splashClosing || !managerStartup || !managerPaintReady() || !managerWindow || managerWindow.isDestroyed()) return
  if (splashWindow) {
    if (splashCloseRequested) closeSplashWindow()
    return
  }
  clearTimeout(managerStartup.timer)
  managerStartup = null
  // Maximizing can itself show a hidden window on Windows.
  managerWindow.maximize()
  focusManagerWindow()
}

function createSplashWindow(): Promise<void> {
  if (splashWindow && !splashWindow.isDestroyed()) return splashFirstPaint ?? Promise.resolve()

  splashClosing = false
  splashReady = false
  splashShownAt = null
  splashCloseRequested = false
  if (splashCloseTimer) {
    clearTimeout(splashCloseTimer)
    splashCloseTimer = null
  }

  const workArea = screen.getPrimaryDisplay().workAreaSize
  const window = new BrowserWindow({
    width: SPLASH_WIDTH,
    height: SPLASH_HEIGHT,
    x: Math.round((workArea.width - SPLASH_WIDTH) / 2),
    y: Math.round((workArea.height - SPLASH_HEIGHT) / 2),
    frame: false,
    title: '',
    titleBarStyle: 'hidden',
    titleBarOverlay: false,
    // Use an opaque native surface even before Chromium paints the card. Native
    // rounded corners do not require a transparent, per-pixel-alpha window.
    // The page fills these bounds without drawing another rounded border.
    // Do not set `opacity`, even to 1: Electron 44's Windows implementation
    // enables WS_EX_LAYERED whenever that constructor option is supplied.
    transparent: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0e14' : '#ffffff',
    backgroundMaterial: 'none',
    roundedCorners: true,
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  splashWindow = window
  window.setBounds({
    x: Math.round((workArea.width - SPLASH_WIDTH) / 2),
    y: Math.round((workArea.height - SPLASH_HEIGHT) / 2),
    width: SPLASH_WIDTH,
    height: SPLASH_HEIGHT
  })
  window.setResizable(false)
  window.setMaximizable(false)

  let resolveFirstPaint!: () => void
  splashFirstPaint = new Promise<void>(resolve => { resolveFirstPaint = resolve })
  const firstPaint = splashFirstPaint
  let firstPaintTimer: ReturnType<typeof setTimeout> | null = null
  const finishFirstPaint = (): void => {
    if (firstPaintTimer) { clearTimeout(firstPaintTimer); firstPaintTimer = null }
    resolveFirstPaint()
  }
  firstPaintTimer = setTimeout(() => {
    console.warn('[splash] first-frame timeout; continuing workspace initialization')
    finishFirstPaint()
    closeSplashWindow(true)
  }, SPLASH_FIRST_PAINT_MAX_MS)

  // Document load completion does not imply that Chromium has rendered a frame.
  // Show only after `ready-to-show`; if it never arrives, the deadline above
  // closes the hidden splash and lets initialization continue without exposing it.
  const revealSplash = (): void => {
    if (splashWindow !== window || window.isDestroyed() || splashReady) return
    splashReady = true
    splashShownAt = Date.now()
    console.info('[splash] first frame ready; showing opaque startup window')
    window.showInactive()
    finishFirstPaint()
    if (splashCloseRequested) closeSplashWindow()
  }
  window.once('ready-to-show', revealSplash)
  window.webContents.once('did-finish-load', () => {
    if (splashWindow === window && !window.isDestroyed()) {
      console.info(splashReady ? '[splash] document loaded after first frame' : '[splash] document loaded; waiting for first frame')
    }
  })
  window.on('focus', () => markSessionViewed(currentSessionId))
  window.on('closed', () => {
    finishFirstPaint()
    if (splashWindow === window) { splashWindow = null; splashFirstPaint = null }
    showManagerWhenReady()
  })

  // Keep the splash independent from the renderer's main route. In dev mode the workspace
  // still uses Vite/HMR, but the startup window always loads this standalone document.
  const splashPath = isDev
    ? join(app.getAppPath(), 'src/renderer/splash.html')
    : join(__dirname, '../renderer/splash.html')
  console.info(`[splash] opening separate opaque ${SPLASH_WIDTH}x${SPLASH_HEIGHT} window; waiting for ready-to-show`)
  console.info(`[splash] local page: ${splashPath}`)
  // Bootstrap already applied the saved theme before this native window existed.
  // Pin the HTML's first palette as well, before its inline stylesheet is parsed.
  void window.loadFile(splashPath, { query: { theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' } }).catch(error => {
    console.warn('[splash] could not load the startup page:', error)
    finishFirstPaint()
    closeSplashWindow(true)
  })
  return firstPaint
}

/** Start the chat-load deadline only after workspace initialization has completed. */
function armSplashFallback(): void {
  if (!splashWindow || splashClosing || splashFallbackTimer) return
  splashFallbackTimer = setTimeout(() => {
    splashFallbackTimer = null
    if (splashClosing) return
    if (!splashCloseRequested) console.warn('[splash] chat load timed out; waiting only for the workspace')
    closeSplashWindow()
  }, SPLASH_MAX_MS)
}

/**
 * Keep the splash opaque until it is destroyed.
 *
 * Idempotent, and safe to call when no splash exists: the only cost of a spurious call is
 * that a later `createSplashWindow` finds nothing to close.
 */
function closeSplashWindow(force = false): void {
  if (splashClosing) return

  const window = splashWindow
  if (!window || window.isDestroyed()) {
    splashWindow = null
    return
  }

  // The embedded page can finish before the splash has painted its first frame. Keep the
  // request pending until the splash is visible; otherwise fast dev-mode loads make the
  // animation disappear completely.
  if (!force) {
    splashCloseRequested = true
    if (!splashReady || splashShownAt === null || !managerPaintReady()) return

    const remaining = SPLASH_MIN_VISIBLE_MS - (Date.now() - splashShownAt)
    if (remaining > 0) {
      if (!splashCloseTimer) {
        splashCloseTimer = setTimeout(() => {
          splashCloseTimer = null
          closeSplashWindow()
        }, remaining)
      }
      return
    }
  }

  splashClosing = true
  splashCloseRequested = false
  if (splashFallbackTimer) {
    clearTimeout(splashFallbackTimer)
    splashFallbackTimer = null
  }
  if (splashCloseTimer) {
    clearTimeout(splashCloseTimer)
    splashCloseTimer = null
  }
  splashWindow = null
  splashFirstPaint = null

  // Close in one step after the existing minimum animation time. A window-wide
  // opacity fade would reintroduce translucency over other applications.
  window.once('closed', () => {
    splashClosing = false
    showManagerWhenReady()
  })
  window.destroy()
}

/*
 * The splash covers the app, so it must never outlive it.
 *
 * `destroy` rather than `close`: a close could be intercepted, and quitting is not the
 * moment to negotiate.
 */
function destroySplashWindow(): void {
  if (managerStartup) clearTimeout(managerStartup.timer)
  managerStartup = null
  if (splashFallbackTimer) {
    clearTimeout(splashFallbackTimer)
    splashFallbackTimer = null
  }
  if (splashCloseTimer) {
    clearTimeout(splashCloseTimer)
    splashCloseTimer = null
  }
  splashClosing = true
  splashCloseRequested = false
  const window = splashWindow
  splashWindow = null
  splashFirstPaint = null
  if (window && !window.isDestroyed()) window.destroy()
}
const EMPTY_EMBED_STATE: EmbedState = {
  url: '',
  title: '',
  isLoading: false,
  canGoBack: false,
  canGoForward: false,
  conversationId: null,
  botCheckSince: null,
  usageLimit: null,
  humanVerification: null
}

const FALLBACK_INTERCEPTOR_STATE: InterceptorStatus = {
  enabled: false,
  promptInjectionEnabled: true,
  installed: false,
  injectedCount: 0,
  lastSentText: null,
  taskStartedAt: null,
  taskFinishedAt: null,
  pendingQuestion: null,
  basePrompt: '',
  toolPrompt: '',
  prefix: ''
}

const FALLBACK_AUTOMATION: AutomationState = { mode: 'manual', paused: true }
const FALLBACK_TERMINAL_STATE: TerminalState = {
  shellKind: process.platform === 'win32' ? 'windows' : 'posix',
  shellLabel: process.platform === 'win32' ? 'PowerShell' : process.platform === 'darwin' ? 'zsh' : 'sh',
  alive: false, cwd: '', lines: [], sendDelaySeconds: 0
}
const EMPTY_NOTES: TerminalNotes = { scope: 'local', hostId: '', directoryKey: '', directory: '', label: '', text: '', legacyText: '' }

/**
 * Read each platform's proxy, migrating a single-platform setting the first time.
 *
 * The migration WRITES, rather than carrying the old value in memory on every start. That makes
 * it a one-time event: the keys exist afterwards, so the branch cannot run again, a platform
 * added later starts with no proxy instead of inheriting this one, and the log line below means
 * what it says instead of repeating on every launch.
 *
 * The legacy key is left in place rather than deleted — a downgrade would otherwise lose the
 * setting — but it is never read again once any per-platform key exists.
 */
function readEmbedProxies(store: {
  getSetting(key: string): string | null
  setSetting(key: string, value: string): void
}): Record<string, string> {
  const proxies: Record<string, string> = {}
  let anyStored = false

  for (const platform of CHAT_PLATFORMS) {
    const stored = store.getSetting(embedProxyKey(platform.id))
    if (stored !== null) {
      anyStored = true
      proxies[platform.id] = stored
    } else {
      proxies[platform.id] = ''
    }
  }

  if (anyStored) return proxies

  const legacy = store.getSetting(SETTING_EMBED_PROXY_LEGACY) ?? ''
  if (legacy === '') return proxies

  console.info(
    `[settings] migrating the single embed proxy to ${CHAT_PLATFORMS.length} per-platform keys`
  )
  for (const platform of CHAT_PLATFORMS) {
    proxies[platform.id] = legacy
    store.setSetting(embedProxyKey(platform.id), legacy)
  }
  return proxies
}

function recordProxyResult(key: string, failure?: string): void {
  const proxyFailures = { ...settings.proxyFailures }
  if (failure) proxyFailures[key] = failure
  else delete proxyFailures[key]
  settings = { ...settings, proxyFailures }
}

async function applyEmbedProxy(proxies: Record<string, string>, changed?: Record<string, string>): Promise<void> {
  for (const platform of CHAT_PLATFORMS) {
    if (changed && !(platform.id in changed)) continue
    const failures: string[] = []
    const proxy = proxies[platform.id] ?? ''
    const platformId = platform.id
    const partitions = supportsPlatformAccounts(platformId) && store
      ? listPlatformAccounts(store, platformId).map(account => platformForAccount(platformId, account.id).partition) : [platform.partition]
    for (const partition of partitions) {
      try { await applyChatPartitionProxy(partition, proxy) }
      catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        failures.push(`${partition}：${reason}`)
        console.warn(`[settings] failed to apply embed proxy to ${platform.id}:`, reason)
      }
    }
    recordProxyResult(platformId, failures.join('；'))
  }
}

function managerTitleBarOverlay(theme: AppTheme): Electron.TitleBarOverlay {
  return {
    height: 52,
    // Let the CSS title bar and modal backdrops paint beneath the native buttons.
    color: '#00000000',
    symbolColor: theme === 'dark' ? '#e6edf6' : '#354156'
  }
}

/**
 * Apply the app theme to Chromium itself, and to every embedded page.
 *
 * WHY `nativeTheme.themeSource` IS THE MAIN HALF OF THIS
 * -----------------------------------------------------
 * The app's own UI is themed with CSS variables and does not care. The EMBEDDED pages are
 * third-party sites that decide their own colours from `prefers-color-scheme`, which until
 * now reported the OPERATING SYSTEM — so switching this app to dark left every chat page
 * light, and there was nothing to see in a log, because no request, no DOM read and no state
 * anywhere in the app depends on it.
 *
 * `themeSource` is the one lever that reaches all of them at once. Electron's own docs are
 * explicit that setting it makes "the `prefers-color-scheme` CSS query match" the chosen
 * mode, and it is applied process-wide, so the four partitions cannot disagree.
 *
 * The second half is per page: a site whose appearance is PINNED to an explicit light/dark in
 * its own account settings ignores the media query entirely. That is what the injected theme
 * script is for — see `ChatGptEmbed.setTheme`.
 */
function applyAppTheme(theme: AppTheme): void {
  const source = settings.appearance.palette === 'system' ? 'system' : theme
  if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#0b0e14' : '#ffffff')
  }
  if (managerWindow && !managerWindow.isDestroyed()) {
    managerWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#0b0e14' : '#ffffff')
    if (process.platform !== 'darwin') managerWindow.setTitleBarOverlay(managerTitleBarOverlay(theme))
  }

  console.info(
    `[theme] app theme is ${theme}; embedded pages now answer prefers-color-scheme: ${theme} ` +
      `(shouldUseDarkColors=${nativeTheme.shouldUseDarkColors} views=${runtimes.size})`
  )

  for (const runtime of runtimes.values()) runtime.setTheme(theme)
  for (const view of nacosViews.values()) view.setTheme(theme)
  groupAgentAssistant?.setTheme(theme)
}

function resolveTheme(appearance: Appearance): AppTheme {
  if (appearance.palette !== 'system') return paletteTheme(appearance.palette)
  // An explicitly forced theme also changes shouldUseDarkColors. Release it first.
  if (nativeTheme.themeSource !== 'system') nativeTheme.themeSource = 'system'
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
}

// Only send resolved window preferences, not the full settings, to the administration renderer.
function windowAppearance(): WindowAppearance {
  const { palette, largeText, transparency } = settings.appearance
  return { palette: resolvedPalette(palette, settings.theme), largeText, transparency }
}

function appSettingsSnapshot(): AppSettings {
  const palette = resolvedPalette(settings.appearance.palette, settings.theme)
  return { ...settings, themeBackground: store ? readThemeBackground(store, palette) : undefined }
}

function readThemeBackgroundHistory(targetStore: ConversationStore, palette: Palette): ThemeBackgroundHistoryItem[] {
  return targetStore.listThemeBackgroundHistory(palette, MAX_THEME_BACKGROUND_HISTORY)
    .filter((item): item is ThemeBackgroundHistoryItem => item.palette === palette && isThemeBackgroundFileName(item.fileName))
}

function migrateThemeBackgroundHistory(targetStore: ConversationStore): void {
  targetStore.migrateThemeBackgroundFiles(PALETTES.map(themeBackgroundSettingKey),
    dataUrl => migrateThemeBackgroundData(themeBackgroundDirectory, dataUrl))
  if (targetStore.getSetting(SETTING_THEME_BACKGROUND_HISTORY_MIGRATED) === '1') return
  const now = Date.now()
  for (const palette of PALETTES) {
    const current = readThemeBackground(targetStore, palette)
    if (current?.fileName) {
      targetStore.recordThemeBackgroundHistory(palette, current.fileName, now, MAX_THEME_BACKGROUND_HISTORY)
    }
  }
  targetStore.setSetting(SETTING_THEME_BACKGROUND_HISTORY_MIGRATED, '1')
}

function syncAuxiliaryAppearance(): void {
  appDialogs.syncAppearance()
  if (adminWindow && !adminWindow.isDestroyed()) adminWindow.webContents.send(IpcChannels.appearanceChanged, windowAppearance())
  if (communityChatWindow && !communityChatWindow.isDestroyed()) communityChatWindow.webContents.send(IpcChannels.appearanceChanged, windowAppearance())
}

function syncSystemTheme(): void {
  if (settings.appearance.palette !== 'system' || nativeTheme.themeSource !== 'system') return
  const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  if (theme === settings.theme) return
  settings = { ...settings, theme }
  applyAppTheme(theme)
  if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send(IpcChannels.appearanceChanged, windowAppearance())
  syncAuxiliaryAppearance()
}

function managedSessions(): ManagedSessionSummary[] {
  return [...runtimes.values()]
    .filter((runtime) => !runtime.getGroupId())
    .map((runtime) => ({ ...runtime.summary(), unseenCompletedCount: unseenCompletedTasks.get(runtime.id)?.total ?? 0 }))
    .sort((a, b) => a.createdAt - b.createdAt)
}

function broadcastManagedSessions(): void {
  if (pendingRestoreWrites || !managerWindow || managerWindow.isDestroyed()) return
  managerWindow.webContents.send(IpcChannels.managerSessionsChanged, managedSessions())
}

function broadcastGroups(): void {
  if (pendingRestoreWrites || !managerWindow || managerWindow.isDestroyed() || !groupManager) return
  managerWindow.webContents.send(IpcChannels.groupsChanged, groupManager.listSummaries())
}

function broadcastArchivedGroups(): void {
  if (!managerWindow || managerWindow.isDestroyed() || !groupManager) return
  managerWindow.webContents.send(IpcChannels.groupsArchivedChanged, groupManager.listArchivedSummaries())
}

function broadcastGroupSnapshot(groupId: string): void {
  if (!managerWindow || managerWindow.isDestroyed() || !groupManager || groupId !== currentGroupId) return
  const snapshot = groupManager.getSnapshot(groupId)
  if (snapshot) managerWindow.webContents.send(IpcChannels.groupSnapshotChanged, snapshot)
}

function asGroupAdapter(runtime: SessionRuntime): GroupRuntimeAdapter {
  return {
    id: runtime.id,
    getGroupId: () => runtime.getGroupId(),
    setGroupId: (groupId) => runtime.setGroupId(groupId),
    getTitle: () => runtime.getTitle(),
    getPlatformId: () => runtime.getPlatformId(),
    getAccountId: (platformId) => runtime.getAccountId(platformId),
    getConversationId: () => runtime.getConversationId(),
    getKind: () => runtime.getKind(),
    getTarget: () => runtime.getTarget(),
    getCwd: () => runtime.getCwd(),
    getLocalCwd: () => runtime.getLocalCwd(),
    getSshHostId: () => runtime.getSshHostId(),
    getProjectId: () => runtime.getProjectId(),
    getResourceKey: () => runtime.currentResourceKey(),
    getAllResourceKeys: () => runtime.getAllResourceKeys(),
    getTerminalTargets: () => runtime.getTerminalTargets(),
    setWorkingDirectory: async (cwd) => {
      const kind = runtime.getKind()
      const { state, ok } = await runtime.changeTerminalCwd(cwd)
      if (!ok || !state.cwd || runtime.getKind() !== kind || (kind === 'local' && !pathsEqual(state.cwd, cwd))) {
        throw new Error(`切换工作目录失败，请确认目录存在且终端空闲：${cwd}`)
      }
      return state.cwd
    },
    switchIdentity: (platformId, accountId) => runtime.switchGroupIdentity(platformId, accountId),
    isLoaded: () => runtime.isLoaded(),
    isBusy: () => runtime.isBusy(),
    isTaskRunning: () => runtime.isTaskRunning(),
    isDisposed: () => runtime.isDisposed(),
    listPendingExecutions: () => runtime.listPendingExecutions(),
    canApproveGroupExecution: messageId => runtime.canApproveGroupExecution(messageId),
    getPendingQuestion: () => runtime.getPendingQuestion(),
    getUsageLimit: () => runtime.getUsageLimit(),
    getHumanVerification: () => runtime.getHumanVerification(),
    getLoginRequired: () => runtime.getLoginRequired(),
    ensureLoadedForGroup: (bounds) => runtime.ensureLoadedForGroup(bounds),
    sendGroupTurn: (request) => runtime.sendGroupTurn(request),
    runExecutionFromGroup: (messageId) => runtime.runExecutionFromGroup(messageId),
    skipExecutionFromGroup: (messageId) => runtime.skipExecutionFromGroup(messageId),
    answerQuestionFromGroup: (messageId, answer, owner) => runtime.answerQuestionFromGroup(messageId, answer, owner),
    cancelQuestionFromGroup: (messageId, owner) => runtime.cancelQuestionFromGroup(messageId, owner),
    stopGroupGeneration: (groupTurnId, reason) => runtime.stopGroupGeneration(groupTurnId, reason),
    detachGroupTurn: groupTurnId => runtime.detachGroupTurn(groupTurnId),
    readGroupSyncSnapshot: options => runtime.readGroupSyncSnapshot(options),
    reloadGroupPageAndWait: () => runtime.reloadGroupPageAndWait(),
    attachGroupLateReplyMonitor: (baselineReplyId, groupTurnId) => runtime.attachGroupLateReplyMonitor(baselineReplyId, groupTurnId),
    resetForGroup: () => runtime.resetForGroup(),
    unloadChatPages: () => runtime.unloadChatPages()
  }
}

function archivedManagedSessions(): ArchivedManagedSessionSummary[] {
  if (!store) return []
  const projects = new Map(store.listWorkspaceProjects().map(project => [project.id, project.name]))
  const sshHosts = new Map(store.listSshHosts().map(host => [host.id, host.name || host.host]))
  return store.listArchivedManagedSessions().filter(record => !record.groupId).map(record => {
    const binding = parseWeb2termBinding(store!.getSetting(`web2termSession:${record.id}`))
    const kind: ArchivedManagedSessionSummary['kind'] = binding ? 'web2term' : record.sshAttached ? 'ssh' : 'local'
    const target = binding
      ? binding.deviceName || binding.agentId
      : record.sshAttached
        ? sshHosts.get(record.sshHostId) || 'SSH'
        : '本机'
    const fallbackTitle = kind === 'web2term' ? '远程对话' : kind === 'ssh' ? 'SSH 对话' : '本地'
    return {
      id: record.id,
      projectId: record.projectId ?? null,
      projectName: record.projectId ? projects.get(record.projectId) ?? '' : '',
      title: record.title || (record.conversationId ? store!.conversationTitle(record.conversationId) : '') || fallbackTitle,
      kind,
      target,
      conversationId: record.conversationId,
      platformId: record.platformId,
      scheduledTaskCount: store!.scheduledTasks.tasks(record.id).length,
      createdAt: record.createdAt,
      archivedAt: record.archivedAt!
    }
  })
}

function broadcastArchivedSessions(): void {
  if (!managerWindow || managerWindow.isDestroyed()) return
  managerWindow.webContents.send(IpcChannels.managerArchivedSessionsChanged, archivedManagedSessions())
}

function broadcastWorkspaceProjects(): void {
  if (!managerWindow || managerWindow.isDestroyed() || !store) return
  managerWindow.webContents.send(IpcChannels.workspaceProjectsChanged, store.listWorkspaceProjects())
}

function broadcastPlatformAccounts(platformId: AccountPlatformId): void {
  if (!managerWindow || managerWindow.isDestroyed() || !store) return
  managerWindow.webContents.send(IpcChannels.platformAccountsChanged, platformId, listPlatformAccounts(store, platformId))
}

function sshTransfers(): SshTransferTask[] {
  const items: SshTransferTask[] = []
  for (const runtime of runtimes.values()) {
    for (const task of runtime.ssh.getUploads()) {
      items.push({ sessionId: runtime.id, direction: 'upload', ...task })
    }
    for (const task of runtime.ssh.getDownloads()) {
      items.push({ sessionId: runtime.id, direction: 'download', ...task })
    }
  }
  return items.sort((a, b) => b.startedAt - a.startedAt)
}

function broadcastSshTransfers(): void {
  if (!managerWindow || managerWindow.isDestroyed()) return
  managerWindow.webContents.send(IpcChannels.sshTransfersChanged, sshTransfers())
}

function workspaceState(): WorkspaceState {
  return {
    view: currentGroupId ? 'group' : currentSessionId ? 'session' : 'manager',
    sessionId: currentSessionId,
    groupId: currentGroupId,
    groupAgentSessionId: currentGroupId ? currentSessionId : null,
    windowVisible: !!managerWindow && !managerWindow.isDestroyed() && managerWindow.isVisible() && !managerWindow.isMinimized(),
    openSshDialog: workspaceOpenSshDialog,
    backgroundTasksFocus: workspaceBackgroundTasksFocus
  }
}

function broadcastWorkspaceState(): void {
  if (!managerWindow || managerWindow.isDestroyed()) return
  managerWindow.webContents.send(IpcChannels.workspaceChanged, workspaceState())
}

function persistWorkspaceState(): void {
  if (!store) return
  store.setSetting(SETTING_WORKSPACE_SESSION_ID, currentSessionId ?? '')
  store.setSetting(SETTING_WORKSPACE_GROUP_ID, currentGroupId ?? '')
  store.setSetting(SETTING_WORKSPACE_OPEN_SSH_DIALOG, workspaceOpenSshDialog ? '1' : '0')
}

interface RestartRiskSnapshot {
  risks: string[]
  backgroundSessionIds: string[]
}

function restartRisks(unsaved: boolean): RestartRiskSnapshot {
  const risks: string[] = []
  const backgroundSessionIds: string[] = []
  for (const runtime of runtimes.values()) {
    const reasons = runtime.pendingWorkReasons()
    if (!reasons.length) continue
    if (runtime.activeBackgroundTasks().length) backgroundSessionIds.push(runtime.id)
    const title = runtime.summary().title || '未命名工作区'
    risks.push(`工作区「${title}」：${reasons.join('、')}`)
  }
  const portableZipBusy = ['checking', 'selecting', 'downloading'].includes(portableZipDownloader.getState().phase)
  if (linuxAgentDownloader.busy || portableZipBusy || sshTransfers().some(item => item.status === 'uploading' || item.status === 'downloading')) {
    risks.push('文件传输尚未完成。')
  }
  if (unsaved) risks.push('工作区有未保存的内容。')
  if (adminWindow && !adminWindow.isDestroyed()) risks.push('管理后台尚未关闭（如继续重启，将先尝试关闭管理后台）。')
  return { risks, backgroundSessionIds }
}

function openSessionBackgroundTasks(sessionId: string): boolean {
  if (!runtimes.has(sessionId)) return false
  workspaceBackgroundTasksFocus = { sessionId, nonce: ++backgroundTasksFocusSeq }
  if (currentSessionId === sessionId) {
    broadcastWorkspaceState()
    focusManagerWindow()
    return true
  }
  return selectSession(sessionId)
}

async function confirmRestartWithRisks(window: BrowserWindow, message: string, snapshot: RestartRiskSnapshot, pagesIdle: boolean): Promise<boolean> {
  const hasBackground = snapshot.backgroundSessionIds.length > 0
  const detail = [
    ...snapshot.risks,
    ...(pagesIdle ? [] : ['另有网页无法确认空闲，可能仍有草稿、附件或回复。']),
    '',
    ...(hasBackground ? ['点「查看后台任务」会切换到对应工作区并打开后台任务列表，便于查看日志并停止不需要的任务。'] : []),
    '立即重启会中断上述操作或丢弃未保存内容；如确认无误可继续重启。'
  ].join('\n')
  const buttons: [string, string] | [string, string, string] = hasBackground
    ? ['稍后安装', '立即重启', '查看后台任务']
    : ['稍后安装', '立即重启']
  const choice = await appDialogs.show(window, { tone: 'warning', buttons, message, detail })
  if (choice === 2 && hasBackground) {
    openSessionBackgroundTasks(snapshot.backgroundSessionIds[0])
    return false
  }
  return choice === 1
}

async function confirmRestart(unsaved: boolean): Promise<boolean> {
  const pagesIdle = (await Promise.all([...runtimes.values()].map(runtime => runtime.loadedPagesIdle()))).every(Boolean)
  if (quitting || !managerWindow || managerWindow.isDestroyed()) return false
  const snapshot = restartRisks(unsaved)
  if (snapshot.risks.length) {
    const proceed = await confirmRestartWithRisks(managerWindow, '仍有未完成的项目，是否立即重启？', snapshot, pagesIdle)
    if (!proceed || quitting || !managerWindow || managerWindow.isDestroyed()) return false
    persistWorkspaceState()
    for (const runtime of runtimes.values()) persistManagedSession(runtime)
    return true
  }
  const choice = await appDialogs.show(managerWindow, {
    buttons: ['稍后', '重启并安装'],
    message: '保存工作区并重启 Web2Term？',
    detail: (pagesIdle ? '' : '有网页无法确认空闲，可能仍有草稿、附件或回复。\n') +
      '重启会断开终端连接。请先确认已保存网页、交互终端和其他编辑器中的内容。'
  })
  if (choice !== 1 || quitting || !managerWindow || managerWindow.isDestroyed()) return false
  const newSnapshot = restartRisks(unsaved)
  if (newSnapshot.risks.length) {
    const proceed = await confirmRestartWithRisks(managerWindow, '检测到新的未完成项目，是否立即重启？', newSnapshot, pagesIdle)
    if (!proceed || quitting || !managerWindow || managerWindow.isDestroyed()) return false
  }
  persistWorkspaceState()
  for (const runtime of runtimes.values()) persistManagedSession(runtime)
  return true
}

function showEmptyWorkspace(): boolean {
  writeEmbedVisibilityDiagnostic('select-empty', { prevGroupId: currentGroupId, prevSessionId: currentSessionId })
  if (currentSessionId) runtimes.get(currentSessionId)?.setActive(false)
  for (const view of nacosViews.values()) view.setVisible(false)
  currentSessionId = null
  currentGroupId = null
  workspaceOpenSshDialog = false
  workspaceBackgroundTasksFocus = null
  persistWorkspaceState()
  broadcastWorkspaceState()
  // No embedded page will load in an empty workspace, so it cannot close the splash.
  closeSplashWindow()
  focusManagerWindow()
  return true
}

function showWorkspaceManager(): boolean {
  const firstStandalone = [...runtimes.values()].find(runtime => !runtime.getGroupId())?.id
  if (firstStandalone) return selectSession(firstStandalone)
  const firstGroup = store?.groups.listGroups()[0]?.id
  if (firstGroup) return selectGroup(firstGroup)
  return showEmptyWorkspace()
}

function restoreWorkspaceSelection(savedId: string, openSshDialog: boolean, savedGroupId = ''): void {
  if (savedGroupId && store?.groups.getGroup(savedGroupId)?.archivedAt === null) {
    const memberValid = savedId && runtimes.get(savedId)?.getGroupId() === savedGroupId
    selectGroup(savedGroupId, memberValid ? savedId : null)
  } else if (savedId && runtimes.has(savedId)) {
    const ownerGroupId = runtimes.get(savedId)?.getGroupId()
    if (ownerGroupId) selectGroup(ownerGroupId, savedId)
    else selectSession(savedId, openSshDialog)
  } else {
    showWorkspaceManager()
  }
}

function selectGroup(groupId: string, agentSessionId: string | null = null): boolean {
  const group = store?.groups.getGroup(groupId)
  if (!group || group.archivedAt !== null) return false
  const validAgentSessionId = agentSessionId && runtimes.get(agentSessionId)?.getGroupId() === groupId ? agentSessionId : null
  writeEmbedVisibilityDiagnostic('select-group', {
    prevGroupId: currentGroupId, prevSessionId: currentSessionId,
    nextGroupId: groupId, nextSessionId: validAgentSessionId, requestedAgentSessionId: agentSessionId
  })
  if (currentSessionId && currentSessionId !== validAgentSessionId) runtimes.get(currentSessionId)?.setActive(false)
  for (const [owner, view] of nacosViews) if (owner !== validAgentSessionId) view.setVisible(false)
  currentGroupId = groupId
  currentSessionId = validAgentSessionId
  workspaceOpenSshDialog = false
  workspaceBackgroundTasksFocus = null
  if (validAgentSessionId) {
    runtimes.get(validAgentSessionId)?.setActive(true)
    if (managerWindow?.isFocused()) markSessionViewed(validAgentSessionId)
  } else {
    if (managerWindow?.isFocused()) markCurrentViewViewed()
    closeSplashWindow()
  }
  persistWorkspaceState()
  broadcastWorkspaceState()
  broadcastGroupSnapshot(groupId)
  focusManagerWindow()
  return true
}

function selectSession(id: string, openSshDialog = false): boolean {
  const runtime = runtimes.get(id)
  if (!runtime) return false
  const ownerGroupId = runtime.getGroupId()
  if (ownerGroupId) return selectGroup(ownerGroupId, id)
  writeEmbedVisibilityDiagnostic('select-session', {
    prevGroupId: currentGroupId, prevSessionId: currentSessionId,
    nextGroupId: null, nextSessionId: id, openSshDialog
  })
  if (currentSessionId && currentSessionId !== id) runtimes.get(currentSessionId)?.setActive(false)
  for (const [owner, view] of nacosViews) if (owner !== id) view.setVisible(false)
  currentGroupId = null
  currentSessionId = id
  workspaceOpenSshDialog = openSshDialog
  if (workspaceBackgroundTasksFocus?.sessionId !== id) workspaceBackgroundTasksFocus = null
  runtime.setActive(true)
  if (managerWindow?.isFocused()) markSessionViewed(id)
  persistWorkspaceState()
  broadcastWorkspaceState()
  focusManagerWindow()
  return true
}

function runtimeForEvent(event: IpcMainEvent | IpcMainInvokeEvent): SessionRuntime | null {
  if (quitting) return null
  if (!managerWindow || managerWindow.isDestroyed() || event.sender !== managerWindow.webContents || event.senderFrame !== event.sender.mainFrame) return null
  return currentSessionId ? runtimes.get(currentSessionId) ?? null : null
}

function isManagerEvent(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return !quitting && Boolean(managerWindow && !managerWindow.isDestroyed() && event.sender === managerWindow.webContents && event.senderFrame === event.sender.mainFrame)
}
/**
 * One Nacos view per session, retained while that session's tool is minimized.
 *
 * Lazy rather than eager: most sessions never open it, and a WebContentsView costs a
 * whole renderer process whether or not anyone looks at it.
 */
function nacosForSession(window: BrowserWindow, sessionId: string): NacosView {
  let view = nacosViews.get(sessionId)
  if (!view) {
    view = new NacosView({
      onState: (state): void => {
        if (!window.isDestroyed() && runtimes.has(sessionId)) window.webContents.send(IpcChannels.nacosState, state, sessionId)
      }
    })
    nacosViews.set(sessionId, view)
  }
  return view
}


function persistManagedSession(runtime: SessionRuntime): void {
  if (!store) return
  // A late async event (e.g. the SSH socket's close handler firing after dispose) can still
  // reach here with an already-torn-down runtime. Persisting it would read its cleared
  // embeds and throw, so drop the write instead.
  if (runtime.isDisposed()) return
  if (pendingRestoreWrites) {
    pendingRestoreWrites.add(runtime)
    return
  }
  const state = runtime.persistentState()
  const portable = runtime.portableLocalState()
  if (portable) {
    state.localCwd = store.portableSessionDirectoryReference(runtime.id, portable.reference, portable.directory)
    runtime.setPortableLocalReference(state.localCwd)
    store.setSettings({
      [`portableHost:paused:${runtime.id}`]: state.paused ? '1' : '0',
      [`portableHost:sshReconnect:${runtime.id}`]: state.sshReconnect ? runtime.portableSshReconnectEndpoint() : '',
      [`portableHost:deviceReconnect:${runtime.id}`]: runtime.web2term?.reconnectOnStartup ? runtime.web2term.hostId : ''
    })
    state.sshReconnect = false
  }
  store.upsertManagedSession(state)
  if (runtime.web2term) {
    const binding = runtime.web2term.persistentBinding()
    store.setSetting(`web2termSession:${runtime.id}`, JSON.stringify(portable ? { ...binding, reconnect: false } : binding))
  }
}
/** The model a newly created chat starts on: the one picked in settings, else the registry default. */
function newChatPlatform(): ChatPlatform {
  return platformById(settings.defaultPlatformId) ?? platformById(DEFAULT_PLATFORM_ID) ?? CHATGPT_PLATFORM
}

/** Seed project notes before any runtime opens a different directory or reconnects. */
function inheritWorkspaceProjectNotes(conversationStore: ConversationStore, savedSessions = conversationStore.listManagedSessions()): void {
  for (const project of conversationStore.listWorkspaceProjects()) {
    const targets: Array<{ scope: 'local' | 'ssh'; hostId: string; directory: string }> = [
      { scope: 'local', hostId: localMachineId, directory: project.directory }
    ]
    for (const session of savedSessions) {
      if (session.projectId !== project.id) continue
      const binding = parseWeb2termBinding(conversationStore.getSetting(`web2termSession:${session.id}`))
      if (binding) targets.push({ scope: 'ssh', hostId: web2termHostId(binding), directory: binding.cwd ?? '' })
      else if (session.sshAttached) targets.push({ scope: 'ssh', hostId: session.sshHostId, directory: session.sshCwd })
      else targets.push({ scope: 'local', hostId: localMachineId, directory: session.localCwd })
    }
    conversationStore.inheritWorkspaceProjectNote(project.id, targets)
  }
}

function restoreManagedSessions(conversationStore: ConversationStore): void {
  const savedSessions = conversationStore.listManagedSessions()
  inheritWorkspaceProjectNotes(conversationStore, savedSessions)
  // Creation, attachment and eager navigation can all save the same session and
  // publish full lists. Only serialize the final state of this synchronous batch.
  const writes = new Set<SessionRuntime>()
  pendingRestoreWrites = writes
  try {
    for (const savedSession of savedSessions) {
      // A platform unknown to this build must not prevent the app from opening.
      const platform = platformById(savedSession.platformId) ?? CHATGPT_PLATFORM
      createSession('local', false, savedSession, platform)
    }
  } finally {
    pendingRestoreWrites = null
  }
  for (const runtime of writes) persistManagedSession(runtime)
  broadcastManagedSessions()
  broadcastGroups()
}

function createSession(
  kind: 'local' | 'ssh' | 'web2term' = 'local',
  activate = true,
  restored?: ReturnType<ConversationStore['listManagedSessions']>[number],
  platform: ChatPlatform = CHATGPT_PLATFORM,
  web2termBinding?: Web2termSessionBinding,
  creation?: { projectId: string | null; localCwd: string; groupId?: string | null; initialAccountId?: string; sshHostId?: string; sshCwd?: string }
): SessionRuntime | null {
  if (!store) return null
  const portable = portableWorkspace()
  const id = restored?.id ?? (portable ? randomUUID() : undefined)
  const savedBinding = restored ? parseWeb2termBinding(store.getSetting(`web2termSession:${restored.id}`)) : null
  const binding = web2termBinding ?? (savedBinding && portable
    ? restorePortableWeb2termBinding(savedBinding, store.getSetting(`portableHost:deviceReconnect:${id}`)) : savedBinding)
  if (binding && !web2termConnection) return null
  const preferredCwd = restored?.localCwd ?? creation?.localCwd ?? ''
  const newLocal = !restored && kind === 'local'
  const reference = restored?.localCwd ?? (newLocal ? store.localDirectoryReference(preferredCwd || homedir()) : '')
  const authorized = newLocal || store.getSetting(`portableHost:localEnabled:${id}`) === '1'
  if (portable && id && newLocal) {
    store.bindPortableSessionDirectory(id, reference, preferredCwd || homedir())
  }
  const directory = portable && id ? store.resolveLocalDirectory('session', id, reference) : preferredCwd
  const awaitingDirectory = !authorized || !directory
  const paused = portable && restored ? store.getSetting(`portableHost:paused:${id}`) !== '0' : restored?.paused ?? false
  const savedMode = store.getSetting(SETTING_EXECUTION_MODE)
  const initialMode: ExecutionMode = savedMode === 'auto' ? 'auto' : 'manual'
  let runtime: SessionRuntime | null = null
  runtime = new SessionRuntime({
    appDialogs,
    groupId: restored?.groupId ?? creation?.groupId ?? null,
    initialAccountId: creation?.initialAccountId,
    accountSendCoordinator,
    acquireSharedCommand: async (_record, resourceKey, signal, onWaiting) => {
      if (!runtime?.getGroupId()) return () => {}
      const label = runtime.getTitle() || runtime.id.slice(0, 8)
      const sessionId = runtime.id
      try {
        const permit = await resourceLeaseCoordinator.acquire(resourceKey, sessionId, label, signal, reason => {
          groupManager?.setCommandWaitingReason(sessionId, reason)
          onWaiting(reason)
        })
        return () => permit.release()
      } finally {
        groupManager?.setCommandWaitingReason(sessionId, '')
      }
    },
    excludedGroupAccountIds: platformId => runtime ? (groupManager?.excludedAccountIdsForSession(runtime.id, platformId) ?? new Set()) : new Set(),
    onGroupAssistantSettled: (text, groupTurnId, externalReplyId, conversationId, options) =>
      runtime?.getGroupId() ? groupManager?.onAgentReplySettled(runtime.id, text, groupTurnId, externalReplyId, conversationId, options) : undefined,
    onGroupTurnResumed: groupTurnId => {
      if (runtime?.getGroupId()) groupManager?.onAgentTurnResumed(runtime.id, groupTurnId)
    },
    onGroupTurnRerun: groupTurnId =>
      runtime?.getGroupId() ? groupManager?.onAgentTurnRerun(runtime.id, groupTurnId) === true : false,
    onGroupTaskContinued: (text, conversationId, reason) =>
      runtime?.getGroupId() ? groupManager?.onAgentTaskContinued(runtime.id, text, conversationId, reason) : undefined,
    onGroupTaskConversationBound: conversationId => {
      if (runtime?.getGroupId()) groupManager?.bindAgentTaskConversation(runtime.id, conversationId)
    },
    onGroupTaskCleared: () => {
      if (runtime?.getGroupId()) groupManager?.clearAgentTask(runtime.id)
    },
    onGroupSendAnchored: (groupTurnId, conversationId, baselineReplyId) => {
      if (runtime?.getGroupId()) groupManager?.onAgentSendAnchored(runtime.id, groupTurnId, conversationId, baselineReplyId)
    },
    onGroupTurnConversationBound: (groupTurnId, conversationId) => {
      if (runtime?.getGroupId()) groupManager?.onAgentTurnConversationBound(runtime.id, groupTurnId, conversationId)
    },
    onGroupLateReplyAvailable: (groupTurnId, conversationId, baselineReplyId, externalReplyId) => {
      if (runtime?.getGroupId()) groupManager?.onAgentLateReplyAvailable(runtime.id, groupTurnId, conversationId, baselineReplyId, externalReplyId)
    },
    onGroupPageReloaded: conversationId => {
      if (runtime?.getGroupId()) void groupManager?.onAgentPageReloaded(runtime.id, conversationId)
    },
    shouldEndGroupTaskOnReply: text =>
      runtime?.getGroupId() ? groupManager?.shouldEndTaskForHandoff(runtime.id, text) === true : false,
    willReleaseGroupJoinBarrier: groupTurnId =>
      runtime?.getGroupId() ? groupManager?.willReleaseJoinBarrier(runtime.id, groupTurnId) === true : false,
    onGroupTurnStopped: (groupTurnId, error) => {
      if (runtime?.getGroupId()) groupManager?.onAgentTurnStopped(runtime.id, groupTurnId, error)
    },
    prepareGroupQuestionTurn: (questionMessageId, fromGroupModal) =>
      runtime?.getGroupId() ? groupManager?.prepareQuestionTurn(runtime.id, questionMessageId, fromGroupModal) : undefined,
    onGroupQuestionAnswered: (groupTurnId, answerText, conversationId) =>
      runtime?.getGroupId() ? groupManager?.onAgentQuestionAnswered(runtime.id, groupTurnId, answerText, conversationId) === true : false,
    onGroupQuestionTurnCancelled: groupTurnId => {
      if (runtime?.getGroupId()) groupManager?.onAgentQuestionTurnCancelled(runtime.id, groupTurnId)
    },
    onGroupQuestionDismissed: messageId => {
      if (runtime?.getGroupId()) groupManager?.clearQuestionState(runtime.id, messageId)
    },
    onGroupDirectUserMessage: text => { if (runtime?.getGroupId()) groupManager?.onAgentDirectUserMessage(runtime.id, text) },
    onGroupExecutionChanged: records => { if (runtime?.getGroupId()) groupManager?.onAgentExecutionChanged(runtime.id, records) },
    onGroupPendingQuestionChanged: () => { if (runtime?.getGroupId()) groupManager?.onAgentPendingQuestionChanged(runtime.id) },
    onGroupUsageLimitChanged: () => { if (runtime?.getGroupId()) groupManager?.onAgentUsageLimitChanged(runtime.id) },
    onGroupHumanVerificationChanged: () => { if (runtime?.getGroupId()) groupManager?.onAgentHumanVerificationChanged(runtime.id) },
    onGroupLoginRequiredChanged: () => { if (runtime?.getGroupId()) groupManager?.onAgentLoginRequiredChanged(runtime.id) },
    onGroupBackgroundResult: summary => { if (runtime?.getGroupId()) groupManager?.onAgentBackgroundResult(runtime.id, summary) },
    onGroupAccountChanged: (platformId, accountId) => { if (runtime?.getGroupId()) groupManager?.syncAgentIdentityFromSession(runtime.id, platformId, accountId) },
    onCompactionTarget: createCompactionTarget,
    onCompactionTargetOpen: id => { selectSession(id) },
    onPlatformAccountsChanged: platformId => { broadcastPlatformAccounts(platformId) },
    qqMail: qqMail ?? undefined,
    scheduledTasks: scheduledTasks ?? undefined,
    windowsHelper,
    computerUseBlocked: () => emergencyStop.isActive(),
    computerUseObservations: desktopObservations,
    onComputerOverlayChanged: () => {
      if (runtime?.id === currentSessionId && refreshComputerUseOverlay) queueMicrotask(refreshComputerUseOverlay)
    },
    desktopCoordinator,
    registerComputerUseTools: tool => {
      const unregisterApps = windowsApps.register(tool)
      try {
        const unregisterWindows = desktopWindows.register(tool)
        try {
          const unregisterObservations = desktopObservations.register(tool)
          return () => { unregisterObservations(); unregisterWindows(); unregisterApps() }
        } catch (error) { unregisterWindows(); throw error }
      } catch (error) { unregisterApps(); throw error }
    },
    web2term: binding && web2termConnection ? { binding, connection: web2termConnection } : undefined,
    web2termConnection,
    checkWeb2termSlot: (candidate) => {
      if (!web2termConnection) throw new Error('设备连接通道尚未初始化。')
      const state = web2termConnection.getState()
      if (['connecting', 'connected'].includes(state.status) && state.agentId && state.agentId !== candidate.agentId) {
        throw new Error('当前设备中继已连接到另一台 Web2Term 设备，暂不支持同时连接两台不同的 Web2Term 设备。')
      }
      const otherActive = [...runtimes.values()]
        .flatMap(item => [...(item.web2term ? [item.web2term] : []), ...item.mountedTerminals.web2termShells()])
        .some(shell => shell.needsConnection && shell.binding.agentId !== candidate.agentId)
      if (otherActive) {
        throw new Error('已有其他终端正在使用另一台 Web2Term 设备，暂不支持同时连接两台不同的 Web2Term 设备。')
      }
      const activePtys = web2termConnection.terminals.getState().sessions
        .filter(item => ['opening', 'ready', 'closing'].includes(item.status)).length
      const totalWanted = [...runtimes.values()]
        .flatMap(item => [...(item.web2term ? [item.web2term] : []), ...item.mountedTerminals.web2termShells()])
        .filter(shell => shell.needsConnection && shell.binding.agentId === candidate.agentId).length
      if (Math.max(activePtys, totalWanted) >= 3) {
        throw new Error('当前 Web2Term 设备已达到 3 个终端上限，请先关闭一个设备终端。')
      }
    },
    onMountedWeb2termClosed: (closedBinding, unconfirmed) => {
      if (!web2termConnection) return
      disconnectUnusedWeb2term(
        web2termConnection,
        [...runtimes.values()].flatMap(item => [...(item.web2term ? [item.web2term] : []), ...item.mountedTerminals.web2termShells()]),
        closedBinding,
        unconfirmed
      )
    },
    platform,
    id,
    createdAt: restored?.createdAt,
    customTitle: restored?.title,
    projectId: restored?.projectId ?? creation?.projectId ?? null,
    initialUrl: restored?.url || undefined,
    initialConversationId: restored?.conversationId ?? null,
    initialClaudeWorkspace: restored?.claudeWorkspace,
    initialGeminiWorkspace: restored?.geminiWorkspace,
    initialDeepseekWorkspace: restored?.deepseekWorkspace,
    initialChatgptWorkspace: restored?.chatgptWorkspace,
    initialAistudioWorkspace: restored?.aistudioWorkspace,
    initialPaused: paused,
    initialPromptInjectionEnabled: restored?.promptInjectionEnabled ?? true,
    initialLocalCwd: directory ?? '',
    portable: portable ? { root: portable.root, workspaceDirectory: portable.workspace, localReference: reference, awaitingDirectory,
      sshReconnectEndpoint: store.getSetting(`portableHost:sshReconnect:${id}`) ?? undefined } : undefined,
    initialSshHostId: restored?.sshHostId ?? creation?.sshHostId ?? '',
    initialSshAttached: restored?.sshAttached ?? !!creation?.sshHostId,
    initialSshReconnect: restored?.sshReconnect ?? !!creation?.sshHostId,
    initialSshCwd: restored?.sshCwd ?? creation?.sshCwd ?? '',
    initialSendDelaySeconds: restored?.sendDelaySeconds,
    initialSendDelayCustomized: restored?.sendDelayCustomized,
    initialPrimaryTerminalRole: restored?.primaryTerminalRole,
    store,
    localMachineId,
    initialMode,
    settings: () => ({ ...settings }),
    onSummaryChanged: () => {
      if (runtime) persistManagedSession(runtime)
      broadcastManagedSessions()
      if (runtime?.getGroupId()) {
        broadcastGroups()
        broadcastGroupSnapshot(runtime.getGroupId()!)
      }
    },
    onTransfersChanged: broadcastSshTransfers,
    terminalNoteAccount,
    terminalNoteHasConflict: (ownerKey, account, noteId, remoteRevision) => terminalNoteSync.hasConflict(ownerKey, account, noteId, remoteRevision),
    onTerminalNotesSaved: (owner) => {
      for (const other of runtimes.values()) other.refreshTerminalNotesForOwner(owner)
      void terminalNoteSync.sync(terminalNotesOwnerKey(owner))
    },
    onPendingQuestionsChanged: recordPendingQuestions,
    onHumanVerificationChanged: recordHumanVerification,
    onUsageLimitChanged: recordUsageLimit,
    onTaskCompleted: recordCompletedTask,
    onActivate: (id) => { selectSession(id) },
    /*
     * Ends the startup splash. Only the session the user is actually shown reports here,
     * so a restored-but-background session cannot end the animation early.
     */
    onEmbedReady: () => closeSplashWindow()
  })
  runtimes.set(runtime.id, runtime)
  if (restored?.groupId) groupManager?.syncAgentIdentityFromSession(runtime.id, runtime.getPlatformId(), runtime.getAccountId())
  restoreUnseenCompletedCount(runtime.id)
  emergencyStop.sessionAdded(runtime)
  if (runtime.web2term && web2termConnection) {
    const shell = runtime.web2term
    const connection = web2termConnection
    shell.onClosed = unconfirmed => disconnectUnusedWeb2term(connection,
      [...runtimes.values()].flatMap(item => [...(item.web2term ? [item.web2term] : []), ...item.mountedTerminals.web2termShells()]), shell.binding, unconfirmed)
  }
  persistManagedSession(runtime)
  if (web2termBinding) runtime.web2term?.activate()
  // One line per session, naming the site and the URL: when two platforms are embedded at
  // once, "which view is failing" is the first question a log has to be able to answer.
  console.info(
    `[session] created ${runtime.id.slice(0, 8)} platform=${platform.id} url=${restored?.url || platform.homeUrl}`
  )
  if (managerWindow && !managerWindow.isDestroyed()) runtime.attach(managerWindow, !!restored && settings.loadAllSessionPagesOnStartup)
  broadcastManagedSessions()
  if (activate) selectSession(runtime.id, kind === 'ssh')
  return runtime
}

function createCompactionTarget(job: StoredCompaction, summary: string): string {
  const source = runtimes.get(job.state.owner.sessionId)
  if (!source || source.isDisposed()) throw new Error('来源工作区已关闭，请重新打开后继续压缩。')
  return source.adoptCompaction(job, summary)
}

function showWeb2termWorkspace(options: Web2termWorkspaceOptions = {}): boolean {
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || (options.newChat !== undefined && typeof options.newChat !== 'boolean')
    || (options.projectId !== undefined && options.projectId !== null && typeof options.projectId !== 'string')) {
    throw new Error('新建对话选项无效。')
  }
  const state = web2termConnection?.getState()
  if (!state?.auth.user || !state.agentId || !['connecting', 'connected'].includes(state.status)) return false
  const creation = options.newChat ? workspaceSessionOptions('web2term', options.projectId, store?.listWorkspaceProjects() ?? []) : undefined
  const binding: Web2termSessionBinding = { agentId: state.agentId, deviceName: state.deviceName,
    backendUrl: state.auth.backendUrl, userId: state.auth.user.publicId }
  // Reconnection and creating a new chat are separate user actions. A new chat
  // must never silently reopen an older conversation on the same device.
  const existing = !options.newChat && [...runtimes.values()].find(runtime => runtime.web2term
    && runtime.web2term.binding.agentId === binding.agentId
    && runtime.web2term.binding.backendUrl === binding.backendUrl
    && runtime.web2term.binding.userId === binding.userId
    && !runtime.web2term.alive && !runtime.web2term.running)
  if (existing) { existing.web2term!.reconnect(); return selectSession(existing.id) }
  const otherActive = [...runtimes.values()]
    .flatMap(item => [...(item.web2term ? [item.web2term] : []), ...item.mountedTerminals.web2termShells()])
    .some(shell => shell.needsConnection && shell.binding.agentId !== binding.agentId)
  if (otherActive) throw new Error('已有其他终端正在使用另一台 Web2Term 设备，暂不支持同时连接两台不同的 Web2Term 设备。')
  const active = web2termConnection!.terminals.getState().sessions.filter(item => ['opening', 'ready', 'closing'].includes(item.status))
  if (active.length >= 3) throw new Error('最多同时运行 3 个终端，请先关闭一个会话。')
  return createSession('web2term', true, undefined, newChatPlatform(), binding, creation) !== null
}

function archiveSession(id: string): boolean {
  const runtime = runtimes.get(id)
  if (!runtime) return false

  persistManagedSession(runtime)
  scheduledTasks?.pauseSession(id)

  const wasCurrent = currentSessionId === id
  if (currentSessionId === id) {
    currentSessionId = null
    workspaceOpenSshDialog = false
  }

  markSessionViewed(id)
  const removedPending = pendingQuestionsBySession.delete(id)
  const removedHv = humanVerificationsBySession.delete(id)
  const removedLimit = usageLimitsBySession.delete(id)
  if (removedPending || removedHv || removedLimit) refreshTaskbarCount()
  if (managerWindow && !managerWindow.isDestroyed()) nacosViews.get(id)?.destroy(managerWindow)
  nacosViews.delete(id)
  runtimes.delete(id)
  const archivedWeb2termBindings = [
    ...(runtime.web2term ? [runtime.web2term.binding] : []),
    ...runtime.mountedTerminals.web2termShells().map(shell => shell.binding)
  ]
  store?.archiveManagedSession(id)
  runtime.dispose()
  if (web2termConnection && archivedWeb2termBindings.length > 0) {
    const remainingShells = [...runtimes.values()].flatMap(item => [
      ...(item.web2term ? [item.web2term] : []),
      ...item.mountedTerminals.web2termShells()
    ])
    for (const archivedBinding of archivedWeb2termBindings) {
      disconnectUnusedWeb2term(web2termConnection, remainingShells, archivedBinding, true)
    }
  }
  broadcastManagedSessions()
  broadcastArchivedSessions()
  broadcastSshTransfers()
  if (wasCurrent) {
    const nextId = runtimes.keys().next().value as string | undefined
    if (nextId) selectSession(nextId)
    else showEmptyWorkspace()
  }
  return true
}

function unarchiveSession(id: string): boolean {
  if (!store || runtimes.has(id)) return false
  const record = store.getManagedSession(id)
  if (!record || record.archivedAt == null) return false
  const archivedAt = record.archivedAt
  const binding = parseWeb2termBinding(store.getSetting(`web2termSession:${id}`))
  if (binding && !web2termConnection) throw new Error('远程设备连接尚未就绪，暂无法取消归档。')
  if (!store.unarchiveManagedSession(id)) return false
  const platform = platformById(record.platformId) ?? CHATGPT_PLATFORM
  const restored = createSession('local', false, { ...record, archivedAt: null }, platform)
  if (!restored) {
    store.archiveManagedSession(id, archivedAt)
    broadcastArchivedSessions()
    return false
  }
  broadcastArchivedSessions()
  return true
}

function deleteArchivedSession(id: string): boolean {
  if (!store || runtimes.has(id)) return false
  if (!store.purgeArchivedManagedSession(id)) return false
  broadcastArchivedSessions()
  return true
}

function createTray(): void {
  if (tray) return

  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'tray-icon.png')
    : join(app.getAppPath(), 'build', 'icon.png')

  // macOS uses the image's intrinsic size for its status item. The full 512px
  // app icon otherwise stretches across the menu bar and is vertically clipped.
  const icon = nativeImage.createFromPath(iconPath)
  tray = new Tray(process.platform === 'darwin' ? icon.resize({ width: 18, height: 18 }) : icon)
  tray.setToolTip(app.getName())
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => createManagerWindow() },
    { type: 'separator' },
    {
      label: portableWorkspace() ? '退出并移走工作区' : '退出',
      click: () => {
        if (portableWorkspace()) void exitPortableWorkspace()
        else app.quit()
      }
    }
  ]))
  tray.on('click', () => createManagerWindow())
}

let confirmingPortableExit = false
let portableAdminClose: { promise: Promise<boolean>; cancel: () => void } | undefined
let portableUpdateClosingAdmin = false
let portableUpdateDeferredAdmin: BrowserWindow | null = null

function portableExitWork(): string[] {
  const affected = [...runtimes.values()].flatMap(runtime => {
    const work = runtime.portableExitWork()
    if (!work.length) return []
    const { title } = runtime.summary()
    return work.map(item => `${title} · ${item}`)
  })
  for (const transfer of sshTransfers()) {
    if (transfer.status === 'downloading' || transfer.status === 'uploading') affected.push(`传输：${transfer.name}`)
  }
  if (linuxAgentDownloader.busy) affected.push('下载：web2term Linux 工具')
  if (getUpdateStatus().phase === 'downloading') affected.push('下载：Web2Term 便携版更新')
  return affected
}

async function restartForPortableUpdate(): Promise<void> {
  if (quitting || !applicationReady || portableImportBusy || confirmingPortableExit || portableUpdateClosingAdmin || portableExitWork().length) return
  if (adminWindow && !adminWindow.isDestroyed()) {
    if (portableUpdateDeferredAdmin === adminWindow) return
    const window = adminWindow
    portableUpdateClosingAdmin = true
    try {
      if (!await closeAdminBeforePortableExit()) portableUpdateDeferredAdmin = window
    } finally { portableUpdateClosingAdmin = false }
    // An editor may have changed while the admin window was closing. Wait for a fresh draft check.
    return
  }
  // Publish the request before quit. The launcher waits for a successful process exit.
  if (applyPortableUpdate()) app.quit()
}

function closeAdminBeforePortableExit(): Promise<boolean> {
  if (portableAdminClose) return portableAdminClose.promise
  const window = adminWindow
  if (!window || window.isDestroyed()) return Promise.resolve(true)
  let complete!: (closed: boolean) => void
  const promise = new Promise<boolean>(resolve => { complete = resolve })
  const finish = (closed: boolean): void => {
    window.removeListener('closed', onClosed)
    portableAdminClose = undefined
    complete(closed)
  }
  const onClosed = (): void => finish(true)
  portableAdminClose = { promise, cancel: () => finish(false) }
  window.once('closed', onClosed)
  try { window.close() }
  catch { finish(false) }
  return promise
}

async function exitPortableWorkspace(): Promise<void> {
  if (!portableWorkspace() || quitting || confirmingPortableExit) return
  const owner = managerWindow && !managerWindow.isDestroyed() && managerWindow.isVisible() ? managerWindow : null
  if (portableImportBusy) {
    await appDialogs.show(owner, { tone: 'warning', buttons: ['知道了'], message: '正在导入工作区', detail: '请等待导入完成后再移走便携目录。' })
    return
  }
  confirmingPortableExit = true
  try {
    const affected = portableExitWork()
    if (affected.length) {
      const choice = await appDialogs.show(owner, {
        tone: 'warning',
        buttons: ['返回处理', '仍然退出'],
        message: '这些任务或文件传输仍在进行',
        detail: affected.join('\n')
      })
      if (choice !== 1) return
    }
    if (await closeAdminBeforePortableExit() && !portableImportBusy) app.quit()
  } finally {
    confirmingPortableExit = false
  }
}

function createManagerWindow(): void {
  if (quitting) return
  if (managerWindow && !managerWindow.isDestroyed()) {
    focusManagerWindow()
    return
  }

  const windowIconPath = app.isPackaged
    ? join(process.resourcesPath, 'tray-icon.png')
    : join(app.getAppPath(), 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png')

  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    title: APP_NAME,
    minWidth: 1040,
    minHeight: 620,
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: managerTitleBarOverlay(nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0e14' : '#ffffff',
    icon: windowIconPath,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  configureWindowsAppDetails(window, !!portableWorkspace())
  managerWindow = window
  waitForManagerPaint(window)
  createComputerUseOverlay(window)
  window.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    window.hide()
  })
  // Background tasks keep running with throttling disabled, so document.hidden
  // alone cannot tell the SSH monitor when the native window disappears.
  window.on('hide', broadcastWorkspaceState)
  window.on('show', broadcastWorkspaceState)
  window.on('minimize', broadcastWorkspaceState)
  window.on('restore', broadcastWorkspaceState)
  window.on('focus', () => markCurrentViewViewed())
  window.on('closed', () => {
    if (computerUseOverlayWindow && !computerUseOverlayWindow.isDestroyed()) computerUseOverlayWindow.close()
    for (const runtime of runtimes.values()) runtime.dispose()
    runtimes.clear()
    unseenCompletedTasks.clear()
    pendingQuestionsBySession.clear()
    currentSessionId = null
    workspaceOpenSshDialog = false
    // The console view is a child of THIS window, so it dies with it; dropping the
    // reference keeps a destroyed WebContentsView from being reused after a reopen.
    nacosViews.clear()
    if (managerStartup) clearTimeout(managerStartup.timer)
    managerStartup = null
    managerWindow = null
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) {
      event.preventDefault()
      void shell.openExternal(url)
    }
  })

  if (rendererDevServerUrl) void window.loadURL(rendererDevServerUrl)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
}

function isAdminEvent(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return Boolean(adminWindow && !adminWindow.isDestroyed() && event.sender === adminWindow.webContents && event.senderFrame === event.sender.mainFrame)
}

function isCommunityChatEvent(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return Boolean(communityChatWindow && !communityChatWindow.isDestroyed() && event.sender === communityChatWindow.webContents && event.senderFrame === event.sender.mainFrame)
}

let communityChatWindowLoaded = false
let pendingCommunityChatFocusId: number | undefined

function openCommunityChatWindow(focusMessageId?: number): void {
  const validFocusId = typeof focusMessageId === 'number' && Number.isSafeInteger(focusMessageId) && focusMessageId > 0
    ? focusMessageId
    : undefined
  if (communityChatWindow && !communityChatWindow.isDestroyed()) {
    if (communityChatWindow.isMinimized()) communityChatWindow.restore()
    communityChatWindow.show()
    communityChatWindow.focus()
    if (communityChatWindowLoaded) {
      communityChatWindow.webContents.send(IpcChannels.communityChatEvent, {
        type: 'window.activated',
        ...(validFocusId ? { focusMessageId: validFocusId } : {})
      })
    } else if (validFocusId !== undefined) {
      pendingCommunityChatFocusId = validFocusId
    }
    return
  }
  const theme = settings.theme === 'dark' ? 'dark' : 'light'
  const window = new BrowserWindow({
    width: 880,
    height: 740,
    minWidth: 580,
    minHeight: 480,
    title: `${APP_NAME} 交流群（Beta）`,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: theme === 'dark' ? '#0b0b0b' : '#f5f7fb',
    icon: app.isPackaged ? join(process.resourcesPath, 'tray-icon.png') : join(app.getAppPath(), 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  configureWindowsAppDetails(window, !!portableWorkspace())
  communityChatWindow = window
  communityChatWindowLoaded = false
  pendingCommunityChatFocusId = undefined
  window.once('ready-to-show', () => window.show())
  window.on('closed', () => {
    if (communityChatWindow === window) {
      communityChatWindow = null
      communityChatWindowLoaded = false
      pendingCommunityChatFocusId = undefined
    }
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) {
      event.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  })
  const { palette, largeText, transparency } = windowAppearance()
  const query: Record<string, string> = {
    theme,
    palette,
    largeText: String(largeText),
    transparency: String(transparency),
    ...(validFocusId ? { focusMessageId: String(validFocusId) } : {})
  }
  window.webContents.on('did-finish-load', () => {
    syncAuxiliaryAppearance()
    if (communityChatWindow !== window || window.isDestroyed()) return
    communityChatWindowLoaded = true
    if (pendingCommunityChatFocusId !== undefined) {
      const nextFocusId = pendingCommunityChatFocusId
      pendingCommunityChatFocusId = undefined
      window.webContents.send(IpcChannels.communityChatEvent, {
        type: 'window.activated',
        focusMessageId: nextFocusId
      })
    }
  })
  if (rendererDevServerUrl) void window.loadURL(`${rendererDevServerUrl.replace(/\/$/u, '')}/chat.html?${new URLSearchParams(query)}`)
  else void window.loadFile(join(__dirname, '../renderer/chat.html'), { query })
}

function closeAdminWindow(): void {
  if (adminWindow && !adminWindow.isDestroyed()) adminWindow.close()
}

function openAdminWindow(): void {
  if (adminWindow && !adminWindow.isDestroyed()) {
    if (adminWindow.isMinimized()) adminWindow.restore()
    adminWindow.show()
    adminWindow.focus()
    return
  }
  const theme = settings.theme === 'dark' ? 'dark' : 'light'
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 600,
    title: `${APP_NAME} 管理后台`,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: theme === 'dark' ? '#0b0b0b' : '#f5f7fb',
    icon: app.isPackaged ? join(process.resourcesPath, 'tray-icon.png') : join(app.getAppPath(), 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  configureWindowsAppDetails(window, !!portableWorkspace())
  adminWindow = window
  window.once('ready-to-show', () => window.show())
  window.on('closed', () => {
    if (adminWindow !== window) return
    adminWindow = null
    if (quitAfterAdminClose) {
      quitAfterAdminClose = false
      setImmediate(() => app.quit())
    }
  })
  // The original unload stays vetoed while the user decides. Only a positive
  // answer may bypass the dirty editor's beforeunload handler.
  let askingToClose = false
  window.webContents.on('will-prevent-unload', () => {
    if (askingToClose) return
    askingToClose = true
    void appDialogs.show(window, {
      tone: 'danger', buttons: ['继续编辑', '放弃修改并关闭'],
      message: '有未保存的修改', detail: '关闭后，编辑器中尚未保存的内容会丢失。'
    }).then(choice => {
      askingToClose = false
      if (window.isDestroyed()) return
      if (choice !== 1) {
        quitAfterAdminClose = false
        portableAdminClose?.cancel()
        return
      }
      window.destroy()
    })
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => { if (url !== window.webContents.getURL()) event.preventDefault() })
  const { palette, largeText, transparency } = windowAppearance()
  const query = { theme, palette, largeText: String(largeText), transparency: String(transparency) }
  window.webContents.on('did-finish-load', syncAuxiliaryAppearance)
  if (rendererDevServerUrl) void window.loadURL(`${rendererDevServerUrl.replace(/\/$/u, '')}/admin.html?${new URLSearchParams(query)}`)
  else void window.loadFile(join(__dirname, '../renderer/admin.html'), { query })
}

function registerIpcHandlers(): void {
  ipcMain.handle(IpcChannels.adminConfirm, async (event, text: unknown, accept: unknown) => {
    if (!isAdminEvent(event) || !adminWindow || typeof text !== 'string' || !text.trim() ||
        typeof accept !== 'string' || !accept.trim()) return false
    const [message, ...details] = text.split('\n')
    return await appDialogs.show(adminWindow, {
      message, detail: details.join('\n').trim(), buttons: ['取消', accept], tone: 'danger'
    }) === 1
  })
  ipcMain.handle(COMPUTER_OVERLAY_GET, event => {
    if (!computerUseOverlayWindow || computerUseOverlayWindow.isDestroyed() ||
      event.sender !== computerUseOverlayWindow.webContents || event.senderFrame !== event.sender.mainFrame) return null
    return readComputerOverlaySnapshot()
  })
  ipcMain.on(COMPUTER_OVERLAY_FIT, (event, size: unknown) => {
    const window = computerUseOverlayWindow
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== event.sender.mainFrame || !size || typeof size !== 'object') return
    const { width, height } = size as Record<string, unknown>
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 ||
      typeof height !== 'number' || !Number.isFinite(height) || height <= 0) return
    computerUseOverlayWidth = Math.max(COMPUTER_USE_OVERLAY_WIDTH, Math.ceil(width))
    computerUseOverlayHeight = Math.max(COMPUTER_USE_OVERLAY_HEIGHT, Math.ceil(height))
    positionComputerUseOverlay(window)
  })
  const fromManager = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
    !quitting && managerWindow !== null && !managerWindow.isDestroyed() && event.sender === managerWindow.webContents

  const requireGithubSender = (event: IpcMainInvokeEvent): void => {
    if (!fromManager(event) || event.senderFrame !== event.sender.mainFrame) throw new Error('请求不是来自应用主窗口。')
  }
  ipcMain.handle(IpcChannels.githubCliGetState, (event) => {
    requireGithubSender(event)
    return getGithubCliState()
  })
  ipcMain.handle(IpcChannels.githubCliOpenInstall, async (event) => {
    requireGithubSender(event)
    await shell.openExternal('https://cli.github.com/')
  })
  ipcMain.handle(IpcChannels.githubCliLogout, (event, account: string) => {
    requireGithubSender(event)
    return logoutGithubCli(account)
  })
  ipcMain.handle(IpcChannels.githubLoginTask, (event, owner) => {
    requireGithubSender(event)
    if (!owner || typeof owner !== 'object' || typeof owner.sessionId !== 'string' || owner.sessionId.length > 128 ||
      typeof owner.platformId !== 'string' || !CHAT_PLATFORMS.some(platform => platform.id === owner.platformId) ||
      (owner.conversationId !== null && (typeof owner.conversationId !== 'string' || owner.conversationId.length > 512))) {
      return { status: 'blocked', message: '当前对话无效，请重新选择会话。' }
    }
    const runtime = runtimeForEvent(event)
    return runtime && runtime.id === owner.sessionId ? runtime.requestGithubLogin(owner)
      : { status: 'blocked', message: '当前会话已切换，请重新操作。' }
  })
  ipcMain.handle(IpcChannels.githubRepositoriesPage, (event, request) => {
    requireGithubSender(event)
    return getGithubRepositoryPage(request)
  })
  ipcMain.handle(IpcChannels.githubRepositoryClone, (event, request: GithubCloneRequest): Promise<GithubCloneResult> | GithubCloneResult => {
    requireGithubSender(event)
    if (!validGithubCloneRequest(request)) return { status: 'error', directory: null, message: '仓库克隆请求无效。' }
    const runtime = runtimeForEvent(event)
    if (!runtime || runtime.id !== request.sessionId) return { status: 'error', directory: null, message: '原会话已切换，请重新操作。' }
    return cloneGithubRepository(request, {
      cwd: runtime.runner.getLocalWorkingDirectory(),
      current: () => runtimeForEvent(event) === runtime && runtimes.get(request.sessionId) === runtime,
      onProgress: progress => {
        if (!event.sender.isDestroyed() && fromManager(event)) {
          event.sender.send(IpcChannels.githubRepositoryCloneProgress, { ...request, progress })
        }
      },
      chooseDirectory: async defaultPath => {
        const window = runtime.window
        if (!window || window.isDestroyed()) return null
        const selection = await dialog.showOpenDialog(window, { title: `克隆 ${request.fullName}`,
          defaultPath, buttonLabel: '克隆到此目录', properties: ['openDirectory', 'createDirectory'] })
        return selection.canceled ? null : selection.filePaths[0] ?? null
      }
    })
  })

  const toolbox = new ToolboxRouter<SessionRuntime>((id) => runtimes.get(id))
  const tool = <K extends ToolboxMethod>(method: K, handler: (runtime: SessionRuntime, ...args: Parameters<AppApi[K]>) => unknown): void => {
    toolbox.register(method, handler)
    ipcMain.handle(TOOLBOX_METHODS[method], (event, ...args: unknown[]) => {
      if (!fromManager(event)) throw new Error('请求不是来自应用窗口。')
      return toolbox.invoke({ sessionId: currentSessionId ?? '', method, args })
    })
  }
  ipcMain.handle(IpcChannels.toolboxInvoke, (event, request: ToolboxInvocation) => {
    if (!fromManager(event)) throw new Error('请求不是来自应用窗口。')
    return toolbox.invoke(request)
  })
  tool('getGitLog', async (runtime, cwd, mode) => {
    if (runtime.summary().needsLocalDirectory) throw new Error('请先定位此对话的本机目录。')
    if (mode !== undefined && !['all', 'files', 'history', 'stats'].includes(mode)) throw new Error('Git 读取类型无效。')
    const ssh = runtime.ssh
    if (ssh.getState().attached) {
      const remoteCwd = cwd || sshWorkingDirectory(ssh.getState())
      if (!remoteCwd) throw new Error('SSH 工作目录尚未确定。')
      return readGitLog(remoteCwd, ssh.gitBackend(), mode)
    }
    return readGitLog(cwd, undefined, mode)
  })
  tool('getGitDiff', async (runtime, cwd, path) => {
    if (runtime.summary().needsLocalDirectory) throw new Error('请先定位此对话的本机目录。')
    const ssh = runtime.ssh
    if (ssh.getState().attached) {
      const remoteCwd = cwd || sshWorkingDirectory(ssh.getState())
      if (!remoteCwd) throw new Error('SSH 工作目录尚未确定。')
      return readGitDiff(remoteCwd, path, ssh.gitBackend())
    }
    return readGitDiff(cwd, path)
  })

  ipcMain.handle(IpcChannels.getAppInfo, (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    canDownloadPortableZip,
    isDev,
    usingDevServer: Boolean(rendererDevServerUrl),
    userDataPath: portableWorkspace()?.data ?? workspacePath(),
    distribution: portableWorkspace() ? 'portable' : isDev ? 'development' : 'installed'
  }))
  ipcMain.handle(IpcChannels.appOpenData, event =>
    fromManager(event) ? shell.openPath(portableWorkspace()?.data ?? workspacePath()) : '无法打开数据目录。')
  ipcMain.handle(IpcChannels.portableExit, event => isManagerEvent(event) ? exitPortableWorkspace() : undefined)
  ipcMain.handle(IpcChannels.portableImportState, event => {
    const portable = portableWorkspace()
    if (!isManagerEvent(event) || !portable || !store) return null
    const report = importedWorkspaceReport(portable)
    const blocker = report ? null : store.portableImportBlocker()
    return { available: !report && blocker === null, blocker, report }
  })
  const requirePortableImportTarget = (event: IpcMainInvokeEvent) => {
    const portable = portableWorkspace()
    if (!isManagerEvent(event) || !portable || !store || portableImportBusy) {
      throw new Error('当前无法导入工作区。')
    }
    if (importedWorkspaceReport(portable)) throw new Error('此便携目录已经导入过工作区。')
    const blocker = store.portableImportBlocker()
    if (blocker) throw new Error(portableImportBlockerMessage(blocker))
    return { portable, importStore: store }
  }
  ipcMain.handle(IpcChannels.portableImportPreview, event => {
    const { portable } = requirePortableImportTarget(event)
    return previewInstalledImport(installedWorkspacePath(), portable)
  })
  ipcMain.handle(IpcChannels.portableImportConfirm, async (event, source: string) => {
    const { portable, importStore } = requirePortableImportTarget(event)
    const installed = installedWorkspacePath()
    const preview = previewInstalledImport(installed, portable)
    if (source !== preview.source) throw new Error('源目录已变化，请重新预览。')
    portableImportBusy = true
    try {
      if (!await closeAdminBeforePortableExit()) throw new Error('请先完成后台编辑，再导入工作区。')
      await stageInstalledImport(installed, portable, () => {
        if (quitting) return false
        const blocker = importStore.portableImportBlocker()
        if (blocker) throw new Error(portableImportBlockerMessage(blocker))
        return true
      })
      if (portable.launch) requestPortableRestart(portable)
      else app.relaunch()
      portableImportBusy = false
      app.quit()
    } finally { portableImportBusy = false }
  })
  ipcMain.handle(IpcChannels.portableLocalConfigurations, event => {
    const runtime = runtimeForEvent(event)
    const state = runtime?.summary()
    if (!store || !runtime || state?.kind !== 'local' || !runtime.portableLocalState()?.directory) return []
    return store.portableLocalConfigurations(localMachineId).filter(item => item.kind !== 'notes' || !state.projectId)
  })
  ipcMain.handle(IpcChannels.portablePendingRecovery, (event): PortableRecoveryItem[] => {
    if (!isManagerEvent(event) || !portableWorkspace() || !store || store.getSetting('portableHost:recoverySeen') === '1') return []
    const projects = store.listWorkspaceProjects().filter(project => project.needsDirectory)
    const items: PortableRecoveryItem[] = projects.map(project => ({ kind: 'project', id: project.id, title: project.name }))
    for (const runtime of runtimes.values()) {
      const state = runtime.summary()
      const { id, title } = state
      if (state.needsLocalDirectory && !projects.some(project => project.id === state.projectId)) {
        items.push({ kind: 'directory', id, title, sessionId: id })
      } else if (state.kind === 'ssh' && !['connected', 'connecting'].includes(runtime.ssh.getState().status)) {
        items.push({ kind: 'ssh', id, title, sessionId: id })
      } else if (runtime.web2term && !runtime.web2term.alive && !runtime.web2term.reconnectOnStartup) {
        items.push({ kind: 'device', id, title, sessionId: id })
      }
      for (const task of store.scheduledTasks.tasks(id)) {
        if (task.target.machineId !== localMachineId && task.enabled) {
          items.push({ kind: 'schedule', id: task.id, title: task.prompt.split('\n')[0].slice(0, 100), sessionId: id })
        }
      }
    }
    return items
  })
  ipcMain.handle(IpcChannels.portableDismissRecovery, event => {
    if (isManagerEvent(event) && portableWorkspace()) store?.setSetting('portableHost:recoverySeen', '1')
  })
  ipcMain.handle(IpcChannels.portableLinkLocalConfiguration, (event, value: PortableLocalConfiguration) => {
    const runtime = runtimeForEvent(event)
    const state = runtime?.summary()
    const directory = runtime?.portableLocalState()?.directory
    if (!runtime || !store || state?.kind !== 'local' || !directory || !value || (value.kind === 'notes' && state.projectId)) {
      throw new Error('请先选中已定位的本机会话。')
    }
    store.linkPortableLocalConfiguration(localMachineId, directory, value)
    for (const item of runtimes.values()) item.refreshTerminalNotesForOwner()
    return store.portableLocalConfigurations(localMachineId).filter(item => item.kind !== 'notes' || !state.projectId)
  })
  ipcMain.handle(IpcChannels.focusDraftsInit, (event, entries: unknown, scanned: unknown) => {
    if (!isManagerEvent(event) || !store || typeof scanned !== 'boolean' || !Array.isArray(entries) || entries.length > 10000 ||
        !entries.every(entry => Array.isArray(entry) && validFocusDraftEntry(entry[0], entry[1]))) throw new Error('草稿数据不可用。')
    return store.initializeFocusDrafts(entries, scanned)
  })
  ipcMain.handle(IpcChannels.focusDraftWrite, (event, key: unknown, value: unknown) => {
    if (!isManagerEvent(event) || !store || !validFocusDraftEntry(key, value) || typeof value !== 'string') throw new Error('草稿数据不可用。')
    return store.writeFocusDraft(key, value)
  })

  ipcMain.handle(IpcChannels.managerSessionsList, (event): ManagedSessionSummary[] =>
    fromManager(event) ? managedSessions() : []
  )
  ipcMain.on(IpcChannels.workspacePainted, onWorkspacePainted)
  ipcMain.handle(IpcChannels.workspaceGetState, (event): WorkspaceState =>
    fromManager(event) ? workspaceState() : { view: 'manager', sessionId: null, windowVisible: false, openSshDialog: false }
  )
  ipcMain.handle(IpcChannels.workspaceShowManager, (event): boolean =>
    fromManager(event) ? showWorkspaceManager() : false
  )
  ipcMain.on(IpcChannels.workspaceSetOpenSshDialog, (event, open: boolean) => {
    if (!fromManager(event) || !currentSessionId) return
    workspaceOpenSshDialog = Boolean(open)
    persistWorkspaceState()
  })
  ipcMain.handle(IpcChannels.sshTransfersGet, (event): SshTransferTask[] =>
    fromManager(event) ? sshTransfers() : [])
  ipcMain.handle(
    IpcChannels.sshTransferCancel,
    (event, sessionId: string, direction: SshTransferDirection, id: string): boolean => {
      if (!fromManager(event)) return false
      const runtime = runtimes.get(String(sessionId ?? ''))
      if (!runtime) return false
      return direction === 'upload'
        ? runtime.ssh.cancelUpload(String(id ?? ''))
        : direction === 'download'
          ? runtime.ssh.cancelDownload(String(id ?? ''))
          : false
    }
  )

  ipcMain.handle(
    IpcChannels.managerSessionCreate,
    (event, kind: string, projectId?: string | null): ManagedSessionSummary | null => {
      if (!fromManager(event)) return null
      const creation = workspaceSessionOptions(kind === 'ssh' ? 'ssh' : 'local', projectId, store?.listWorkspaceProjects() ?? [])
      /*
       * No platform parameter: a session is created for a purpose (this machine, or a host over
       * SSH) and the model is switched inside the chat. It starts on the model chosen in
       * settings, so that choice lives in one place rather than at every call site.
       */
      const runtime = createSession(
        kind === 'ssh' ? 'ssh' : 'local',
        true,
        undefined,
        newChatPlatform(),
        undefined,
        creation
      )
      return runtime?.summary() ?? null
    }
  )
  ipcMain.handle(IpcChannels.managerSessionOpen, (event, id: string): boolean => {
    if (!fromManager(event)) return false
    return selectSession(String(id))
  })
  ipcMain.handle(IpcChannels.workspaceProjectsList, event => fromManager(event) ? store?.listWorkspaceProjects() ?? [] : [])
  ipcMain.handle(IpcChannels.workspaceProjectSave, (event, draft: unknown) => {
    if (!fromManager(event) || !store) throw new Error('工作区不可用。')
    const validated = workspaceProjectDraft(draft)
    const previous = store.listWorkspaceProjects().find(item => item.id === validated.id)
    const project = store.saveWorkspaceProject(validated)
    if (portableWorkspace() && previous?.needsDirectory && project.directory) {
      const originalDirectory = store.projectDirectoryReference(project.id)
      for (const runtime of runtimes.values()) {
        const session = runtime.summary()
        if (session.projectId !== project.id || !session.needsLocalDirectory || runtime.runner.hasInFlightWork()) continue
        const reference = runtime.portableLocalState()?.reference ?? ''
        const directory = rebaseProjectDirectory(originalDirectory, reference, project.directory)
        if (directory) runtime.bindPortableLocalDirectory(directory)
      }
    }
    broadcastWorkspaceProjects()
    broadcastArchivedSessions()
    return project
  })
  ipcMain.handle(IpcChannels.portableLocateSession, async (event, id: string): Promise<boolean> => {
    if (!isManagerEvent(event) || !managerWindow || !portableWorkspace() || !store) return false
    const runtime = runtimes.get(id)
    if (!runtime?.summary().needsLocalDirectory) return false
    const project = store.listWorkspaceProjects().find(item => item.id === runtime.summary().projectId)
    const state = runtime.portableLocalState()
    const resolved = state && store.resolveLocalDirectory('session', id, state.reference)
    const result = await dialog.showOpenDialog(managerWindow, { title: '定位对话目录', defaultPath: resolved || project?.directory || homedir(),
      properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths[0] || !isManagerEvent(event) || !runtime.summary().needsLocalDirectory || quitting) return false
    runtime.bindPortableLocalDirectory(result.filePaths[0])
    return true
  })
  ipcMain.handle(IpcChannels.workspaceProjectReveal, (event, id: unknown): void => {
    if (!isManagerEvent(event) || !store) {
      throw new Error('当前窗口无法在资源管理器中显示项目。')
    }
    const project = typeof id === 'string' ? store.listWorkspaceProjects().find(item => item.id === id) : null
    if (!project) throw new Error('项目已不存在。')
    const directory = workspaceDirectory(project.directory)
    if (!directory) throw new Error('请先在“编辑项目”中选择本机目录。')
    shell.showItemInFolder(directory)
  })
  ipcMain.handle(IpcChannels.workspaceProjectRemove, async (event, id: string): Promise<boolean> => {
    if (!fromManager(event) || event.senderFrame !== event.sender.mainFrame || !store || typeof id !== 'string') return false
    if (!managerWindow) return false
    const project = store.listWorkspaceProjects().find(item => item.id === id)
    if (!project) throw new Error('项目已不存在。')
    const note = store.getWorkspaceProjectNote(id)
    const links = store.projectNoteLinkCount(id)
    if (note || links) {
      const choice = await appDialogs.show(managerWindow, {
        tone: 'danger',
        message: `移除“${project.name}”的本地项目数据？`,
        detail: [
          note && '本地补充说明将被永久删除。',
          links && `将移除 ${links} 个账号关联及待同步内容，已上传的账号副本会保留。`,
          '工作区和磁盘上的项目文件会保留。'
        ].filter(Boolean).join('\n'),
        buttons: note ? ['取消', '确认移除', '复制说明并取消'] : ['取消', '确认移除']
      })
      if (choice === 2 && note) clipboard.writeText(note)
      if (choice !== 1) return false
      if (note !== store.getWorkspaceProjectNote(id) || links !== store.projectNoteLinkCount(id) ||
          project.name !== store.listWorkspaceProjects().find(item => item.id === id)?.name) {
        throw new Error('项目数据已变化，请重新确认。')
      }
    }
    const removed = store.removeWorkspaceProject(id)
    for (const runtime of runtimes.values()) if (runtime.summary().projectId === id) runtime.setProjectId(null)
    groupManager?.clearProject(id)
    broadcastWorkspaceProjects()
    broadcastArchivedSessions()
    broadcastArchivedGroups()
    return removed
  })
  ipcMain.handle(IpcChannels.managerSessionMove, (event, id: string, projectId: string | null): boolean => {
    if (!fromManager(event) || !store) return false
    const runtime = runtimes.get(id)
    if (!runtime) return false
    if (projectId !== null && !store.listWorkspaceProjects().some(project => project.id === projectId)) throw new Error('项目不存在。')
    runtime.setProjectId(projectId)
    return true
  })
  ipcMain.handle(IpcChannels.managerSessionRename, (event, id: string, title: string): boolean => {
    if (!fromManager(event)) return false
    const runtime = runtimes.get(String(id))
    if (!runtime) return false
    runtime.setTitle(String(title))
    return true
  })
  ipcMain.handle(IpcChannels.managerSessionUnloadPages, async (event, id: string): Promise<void> => {
    if (!fromManager(event) || typeof id !== 'string') return
    const runtime = runtimes.get(id)
    if (!runtime) throw new Error('对话已关闭，请重新选择。')
    await runtime.unloadChatPages()
  })
  ipcMain.handle(IpcChannels.managerSessionArchive, (event, id: string): boolean => {
    if (!fromManager(event)) return false
    return archiveSession(String(id))
  })
  ipcMain.handle(IpcChannels.managerArchivedSessionsList, (event): ArchivedManagedSessionSummary[] =>
    fromManager(event) ? archivedManagedSessions() : []
  )
  ipcMain.handle(IpcChannels.managerSessionUnarchive, (event, id: string): boolean => {
    if (!fromManager(event)) return false
    return unarchiveSession(String(id))
  })
  ipcMain.handle(IpcChannels.managerSessionDeletePermanently, (event, id: string): boolean => {
    if (!fromManager(event)) return false
    return deleteArchivedSession(String(id))
  })
  ipcMain.handle(IpcChannels.groupsList, event => fromManager(event) ? groupManager?.listSummaries() ?? [] : [])
  ipcMain.handle(IpcChannels.groupSnapshotGet, (event, groupId: string) =>
    fromManager(event) && typeof groupId === 'string' ? groupManager?.getSnapshot(groupId) ?? null : null)
  ipcMain.handle(IpcChannels.groupCreate, (event, draft: CreateGroupDraft) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.createGroup(draft)
  })
  ipcMain.handle(IpcChannels.groupExpandSession, (event, sessionId: string, title?: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    const group = groupManager.expandSessionToGroup(String(sessionId), typeof title === 'string' ? title : undefined)
    selectGroup(group.id, null)
    return group
  })
  ipcMain.handle(IpcChannels.groupOpen, (event, groupId: string, agentSessionId?: string | null) =>
    fromManager(event) && typeof groupId === 'string'
      ? selectGroup(groupId, typeof agentSessionId === 'string' ? agentSessionId : null)
      : false)
  ipcMain.handle(IpcChannels.groupSelectView, (event, groupId: string, agentSessionId: string | null) =>
    fromManager(event) && typeof groupId === 'string'
      ? selectGroup(groupId, typeof agentSessionId === 'string' ? agentSessionId : null)
      : false)
  ipcMain.handle(IpcChannels.groupUpdate, (event, groupId: string, patch: UpdateGroupDraft) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.updateGroup(String(groupId), patch)
  })
  ipcMain.handle(IpcChannels.groupReset, async (event, groupId: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return await groupManager.resetGroup(String(groupId))
  })
  ipcMain.handle(IpcChannels.groupArchive, async (event, groupId: string) => {
    if (!fromManager(event) || !groupManager) return false
    const id = String(groupId)
    const archived = await groupManager.archiveGroup(id)
    if (archived && currentGroupId === id) showWorkspaceManager()
    broadcastArchivedGroups()
    return archived
  })
  ipcMain.handle(IpcChannels.groupDissolve, async (event, groupId: string) => {
    if (!fromManager(event) || !groupManager) return false
    const id = String(groupId)
    const result = await groupManager.dissolveGroup(id)
    if (result.ok && currentGroupId === id) {
      const firstReleased = result.releasedSessionIds.find(sessionId => runtimes.has(sessionId) && !runtimes.get(sessionId)?.getGroupId())
      if (firstReleased) selectSession(firstReleased)
      else showWorkspaceManager()
    }
    return result.ok
  })
  ipcMain.handle(IpcChannels.groupsArchivedList, event =>
    fromManager(event) ? groupManager?.listArchivedSummaries() ?? [] : [])
  ipcMain.handle(IpcChannels.groupUnarchive, (event, groupId: string) => {
    if (!fromManager(event) || !groupManager) return false
    const ok = groupManager.unarchiveGroup(String(groupId))
    broadcastArchivedGroups()
    return ok
  })
  ipcMain.handle(IpcChannels.groupDeletePermanently, (event, groupId: string) => {
    if (!fromManager(event) || !groupManager) return false
    const ok = groupManager.deleteArchivedGroup(String(groupId))
    broadcastArchivedGroups()
    return ok
  })
  ipcMain.handle(IpcChannels.groupAddAgent, (event, groupId: string, draft: AddGroupAgentDraft) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.addAgentAsync(String(groupId), draft)
  })
  ipcMain.handle(IpcChannels.groupAddAgentsBatch, (event, groupId: string, drafts: AddGroupAgentDraft[]) => {
    if (!fromManager(event) || event.senderFrame !== event.sender.mainFrame || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.addAgentsBatch(String(groupId), drafts)
  })
  ipcMain.handle(IpcChannels.groupAddExistingSession, (event, groupId: string, sessionId: string, options?: { name?: string; color?: string; rolePrompt?: string }) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    const targetGroupId = String(groupId)
    const targetSessionId = String(sessionId)
    const agent = groupManager.addExistingSessionToGroup(targetGroupId, targetSessionId, options)
    if (currentGroupId === null && currentSessionId === targetSessionId) {
      selectGroup(targetGroupId, targetSessionId)
    }
    return agent
  })
  ipcMain.handle(IpcChannels.groupAddPlatformAccount, (event, platformId: unknown, label: unknown) => serializeAccountOperation(async () => {
    if (!fromManager(event) || event.senderFrame !== event.sender.mainFrame || !store || typeof platformId !== 'string' || !supportsPlatformAccounts(platformId)) {
      throw new Error('当前平台不支持添加多账号。')
    }
    const account = newPlatformAccount(label)
    const platform = platformForAccount(platformId, account.id)
    await applyChatPartitionProxy(platform.partition, settings.embedProxy[platformId] ?? '')
    blockPlatformWebNotifications(platform)
    savePlatformAccount(store, platformId, account)
    broadcastPlatformAccounts(platformId)
    return account
  }))
  ipcMain.handle(IpcChannels.groupUpdateAgent, (event, agentId: string, patch: UpdateGroupAgentDraft) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    const needsAccountLock = patch?.platformId !== undefined || patch?.accountId !== undefined
    const run = () => groupManager!.updateAgentAsync(String(agentId), patch)
    return needsAccountLock ? serializeAccountOperation(run) : run()
  })
  const resolveGroupAgentRuntime = (event: Electron.IpcMainInvokeEvent, sessionId: string): SessionRuntime => {
    if (!fromManager(event)) throw new Error('当前窗口无法管理群聊成员终端。')
    const runtime = runtimes.get(String(sessionId ?? ''))
    if (!runtime || runtime.isDisposed() || !runtime.getGroupId()) {
      throw new Error('未找到该群聊成员的工作区。')
    }
    return runtime
  }
  const createWeb2termBinding = (device: { agentId: string; deviceName: string; shellKind?: 'windows' | 'posix' }): Web2termSessionBinding => {
    if (!web2termConnection || !backendAuth) throw new Error('设备连接通道尚未初始化。')
    const auth = backendAuth.getState()
    if (auth.status !== 'signed-in' || !auth.user?.publicId) {
      throw new Error('请先登录 Web2Term 账号后再挂载设备终端。')
    }
    const agentId = String(device?.agentId ?? '').trim().toLowerCase()
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(agentId)) {
      throw new Error('Web2Term 设备 ID 无效。')
    }
    return {
      agentId,
      deviceName: String(device?.deviceName ?? '').trim() || agentId,
      backendUrl: auth.backendUrl,
      userId: auth.user.publicId,
      reconnect: true,
      shellKind: device?.shellKind === 'windows' ? 'windows' : 'posix',
      cwd: ''
    }
  }
  ipcMain.handle(IpcChannels.groupSetAgentCwd, (event, agentId: string, cwd: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.setAgentWorkingDirectory(String(agentId), String(cwd ?? ''))
  })
  ipcMain.handle(IpcChannels.groupAgentTerminalsGet, (event, sessionId: string): MountedTerminalsState =>
    resolveGroupAgentRuntime(event, sessionId).getMountedTerminalsState())
  ipcMain.handle(IpcChannels.groupAgentTerminalAddLocal, (event, sessionId: string, cwd: string, role = ''): MountedTerminalsState => {
    const runtime = resolveGroupAgentRuntime(event, sessionId)
    runtime.mountedTerminals.addLocal(String(cwd ?? ''), String(role ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.groupAgentTerminalAddSsh, (event, sessionId: string, draft: SshHostDraft, role = ''): MountedTerminalsState => {
    const runtime = resolveGroupAgentRuntime(event, sessionId)
    runtime.mountedTerminals.addSsh(draft, String(role ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.groupAgentTerminalAddWeb2term, (event, sessionId: string, device: { agentId: string; deviceName: string; shellKind?: 'windows' | 'posix' }, role = ''): MountedTerminalsState => {
    const runtime = resolveGroupAgentRuntime(event, sessionId)
    runtime.mountedTerminals.addWeb2term(createWeb2termBinding(device), String(role ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.groupAgentTerminalRemove, (event, sessionId: string, terminalId: string): MountedTerminalsState => {
    const runtime = resolveGroupAgentRuntime(event, sessionId)
    const id = String(terminalId ?? '')
    if (id === PRIMARY_TERMINAL_ID) throw new Error('主终端 t1 不可移除。')
    runtime.mountedTerminals.remove(id)
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.groupAgentTerminalSetRole, (event, sessionId: string, terminalId: string, role: string): MountedTerminalsState => {
    const runtime = resolveGroupAgentRuntime(event, sessionId)
    const id = String(terminalId ?? '')
    if (id === PRIMARY_TERMINAL_ID) return runtime.setPrimaryTerminalRole(String(role ?? ''))
    runtime.mountedTerminals.setRole(id, String(role ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.groupAgentTerminalSetCwd, async (event, sessionId: string, terminalId: string, path: string): Promise<MountedTerminalsState> => {
    const runtime = resolveGroupAgentRuntime(event, sessionId)
    const id = String(terminalId ?? '')
    if (id === PRIMARY_TERMINAL_ID) await runtime.setTerminalCwd(String(path ?? ''))
    else await runtime.mountedTerminals.setCwd(id, String(path ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.groupAgentTerminalReconnect, (event, sessionId: string, terminalId: string): MountedTerminalsState => {
    const runtime = resolveGroupAgentRuntime(event, sessionId)
    const id = String(terminalId ?? '')
    if (id === PRIMARY_TERMINAL_ID) {
      runtime.runner.prepareTerminalReconnect()
      if (runtime.web2term) runtime.web2term.reconnect()
      else runtime.reconnectSsh()
    } else runtime.mountedTerminals.reconnect(id)
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.groupAgentTerminalReset, (event, sessionId: string, terminalId: string): MountedTerminalsState => {
    const runtime = resolveGroupAgentRuntime(event, sessionId)
    const id = String(terminalId ?? '')
    if (id === PRIMARY_TERMINAL_ID) {
      runtime.runner.resetTerminal()
      if (runtime.ssh.getState().attached) runtime.resetSshTerminal()
      runtime.web2term?.reset()
    } else runtime.mountedTerminals.reset(id)
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.groupAgentTerminalDisconnectSsh, (event, sessionId: string, terminalId: string): MountedTerminalsState => {
    const runtime = resolveGroupAgentRuntime(event, sessionId)
    const id = String(terminalId ?? '')
    if (id === PRIMARY_TERMINAL_ID) runtime.ssh.disconnect()
    else runtime.mountedTerminals.disconnectSsh(id)
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.groupAgentTerminalCloseWeb2term, async (event, sessionId: string, terminalId: string): Promise<MountedTerminalsState> => {
    const runtime = resolveGroupAgentRuntime(event, sessionId)
    const id = String(terminalId ?? '')
    if (id === PRIMARY_TERMINAL_ID) {
      runtime.web2term?.close()
      await runtime.runner.endTask()
    } else runtime.mountedTerminals.closeWeb2term(id)
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.groupCreateAgentWorktree, (event, agentId: string, options?: GroupWorktreeOptions) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.createAgentWorktree(String(agentId), options)
  })
  ipcMain.handle(IpcChannels.groupRemoveAgentWorktree, (event, agentId: string, options?: GroupWorktreeRemoveOptions) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.removeAgentWorktree(String(agentId), options)
  })
  ipcMain.handle(IpcChannels.groupGetAgentWorktreeStatus, (event, agentId: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.getAgentWorktreeStatus(String(agentId))
  })
  ipcMain.handle(IpcChannels.groupRemoveAgent, async (event, agentId: string) => {
    if (!fromManager(event) || !groupManager) return false
    const currentAgent = store?.groups.getAgent(String(agentId))
    const ok = await groupManager.removeAgent(String(agentId))
    if (ok && currentAgent && currentSessionId === currentAgent.sessionId && currentGroupId === currentAgent.groupId) {
      selectGroup(currentAgent.groupId, null)
    }
    return ok
  })
  ipcMain.handle(IpcChannels.groupDismissRosterChanges, (event, groupId: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.dismissRosterChanges(String(groupId))
  })
  ipcMain.handle(IpcChannels.groupApplyRoleSync, (event, groupId: string, request) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.applyRoleSync(String(groupId), request)
  })
  ipcMain.handle(IpcChannels.groupUndoRoleSync, (event, groupId: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.undoLastRoleSync(String(groupId))
  })
  ipcMain.handle(IpcChannels.groupDismissRoleSyncUndo, (event, groupId: string, expectedAt?: number) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    const at = typeof expectedAt === 'number' && Number.isFinite(expectedAt) ? expectedAt : undefined
    return groupManager.dismissRoleSyncUndo(String(groupId), at)
  })
  ipcMain.handle(IpcChannels.groupUnloadAgentPages, async (event, agentId: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    await groupManager.unloadAgentPages(String(agentId))
  })
  ipcMain.handle(IpcChannels.groupSendMessage, (event, groupId: string, draft: SendGroupMessageDraft) => {
    if (!fromManager(event) || event.senderFrame !== event.sender.mainFrame || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.sendUserMessage(String(groupId), draft)
  })
  ipcMain.handle(IpcChannels.groupAttachmentRead, (event, attachmentId: string): string | null => {
    if (!fromManager(event) || event.senderFrame !== event.sender.mainFrame || !store || typeof attachmentId !== 'string') return null
    const id = attachmentId.trim()
    if (!id || id.length > 128) return null
    return store.groups.readAttachmentDataUrl(id)
  })
  ipcMain.handle(IpcChannels.groupAttachmentSave, async (event, attachmentId: string): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> => {
    if (!fromManager(event) || event.senderFrame !== event.sender.mainFrame || !store || typeof attachmentId !== 'string') {
      return { ok: false, error: '当前会话不可用。' }
    }
    const id = attachmentId.trim()
    if (!id || id.length > 128) return { ok: false, error: '附件参数无效。' }
    const existing = store.groups.resolveExistingAttachmentFile(id)
    if (!existing) return { ok: false, error: '附件文件不存在或已被清理。' }
    const parent = BrowserWindow.fromWebContents(event.sender) ?? managerWindow ?? undefined
    const saveOptions = {
      title: '另存为附件',
      defaultPath: sanitizeGroupAttachmentFileName(existing.meta.fileName)
    }
    const result = parent && !parent.isDestroyed()
      ? await dialog.showSaveDialog(parent, saveOptions)
      : await dialog.showSaveDialog(saveOptions)
    if (result.canceled || !result.filePath) return { ok: false, cancelled: true }
    const current = store.groups.resolveExistingAttachmentFile(id)
    if (!current) return { ok: false, error: '附件文件不存在或已被清理。' }
    const srcPath = resolve(current.absolutePath)
    const destPath = resolve(result.filePath)
    const samePath = process.platform === 'win32'
      ? srcPath.toLowerCase() === destPath.toLowerCase()
      : srcPath === destPath
    if (samePath) {
      return { ok: false, error: '不能覆盖应用内部附件缓存文件，请选择其他位置。' }
    }
    try {
      await copyFile(srcPath, destPath)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '保存文件失败。' }
    }
  })
  ipcMain.on(IpcChannels.groupComposerTyping, (event, groupId: string) => {
    if (!fromManager(event) || typeof groupId !== 'string') return
    groupManager?.notifyComposerTyping(groupId)
  })
  ipcMain.handle(IpcChannels.groupForceAgentSpeak, (event, groupId: string, agentId: string, hint?: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    groupManager.forceAgentSpeak(String(groupId), String(agentId), typeof hint === 'string' ? hint : undefined)
  })
  ipcMain.handle(IpcChannels.groupRetryMessage, (event, groupId: string, messageId: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    groupManager.retryMessageDelivery(String(groupId), String(messageId))
  })
  ipcMain.handle(IpcChannels.groupSyncMessage, async (event, groupId: string, messageId: string, options) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.syncMessageFromPage(String(groupId), String(messageId), options && typeof options === 'object' ? options : undefined)
  })
  ipcMain.handle(IpcChannels.groupTriggerHandoff, (event, groupId: string, messageId: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    return groupManager.triggerMessageHandoff(String(groupId), String(messageId))
  })
  ipcMain.handle(IpcChannels.groupCancelDelivery, (event, groupId: string, deliveryId: string) =>
    fromManager(event) && groupManager ? groupManager.cancelDelivery(String(groupId), String(deliveryId)) : false)
  ipcMain.handle(IpcChannels.groupStopAll, async (event, groupId: string) => {
    if (!fromManager(event) || !groupManager) return
    await groupManager.stopAllInGroup(String(groupId))
  })
  ipcMain.handle(IpcChannels.groupRunExecution, async (event, groupId: string, sessionId: string, messageId: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    await groupManager.runExecution(String(groupId), String(sessionId), String(messageId))
  })
  ipcMain.handle(IpcChannels.groupSkipExecution, async (event, groupId: string, sessionId: string, messageId: string) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    await groupManager.skipExecution(String(groupId), String(sessionId), String(messageId))
  })
  ipcMain.handle(IpcChannels.groupAnswerQuestion, async (event, groupId: string, sessionId: string, messageId: string, answer: string, owner) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    if (typeof messageId !== 'string' || typeof answer !== 'string') throw new Error('问题参数无效。')
    await groupManager.answerQuestion(String(groupId), String(sessionId), messageId, answer, owner)
  })
  ipcMain.handle(IpcChannels.groupCancelQuestion, async (event, groupId: string, sessionId: string, messageId: string, owner) => {
    if (!fromManager(event) || !groupManager) throw new Error('群聊服务不可用。')
    if (typeof messageId !== 'string') throw new Error('问题参数无效。')
    await groupManager.cancelQuestion(String(groupId), String(sessionId), messageId, owner)
  })
  ipcMain.handle(IpcChannels.groupAgentAssistantStart, (event, request: GroupAgentAssistantStartRequest) => {
    if (!fromManager(event) || event.senderFrame !== event.sender.mainFrame || !managerWindow || managerWindow.isDestroyed() || !groupAgentAssistant) {
      throw new Error('AI 助手服务不可用。')
    }
    return groupAgentAssistant.start(managerWindow, event.sender, request)
  })
  ipcMain.handle(IpcChannels.groupAgentAssistantSend, (event, request: GroupAgentAssistantSendRequest) => {
    if (!fromManager(event) || event.senderFrame !== event.sender.mainFrame || !groupAgentAssistant) {
      return { ok: false, error: 'AI 助手服务不可用。' }
    }
    return groupAgentAssistant.send(event.sender, request)
  })
  ipcMain.on(IpcChannels.groupAgentAssistantViewport, (event, sessionId: string, bounds: unknown, visible: boolean) => {
    if (!fromManager(event) || typeof sessionId !== 'string') return
    groupAgentAssistant?.setViewport(event.sender, sessionId, bounds, visible === true)
  })
  ipcMain.on(IpcChannels.groupAgentAssistantStop, (event, sessionId: string) => {
    if (!fromManager(event) || typeof sessionId !== 'string') return
    groupAgentAssistant?.stopWaiting(event.sender, sessionId)
  })
  ipcMain.on(IpcChannels.groupAgentAssistantClose, (event, sessionId: string) => {
    if (!fromManager(event) || typeof sessionId !== 'string') return
    groupAgentAssistant?.close(event.sender, sessionId)
  })
  ipcMain.handle(
    IpcChannels.sessionShowModelMenu,
    (event, currentId: string, anchor?: { x: number; y: number }): Promise<string | null> =>
      new Promise((resolve) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win) {
          resolve(null)
          return
        }
        let settled = false
        const settle = (value: string | null): void => {
          if (settled) return
          settled = true
          resolve(value)
        }
        const menu = Menu.buildFromTemplate(CHAT_PLATFORMS.map(({ id, label }) => ({
          label,
          type: 'radio' as const,
          checked: id === currentId,
          click: () => settle(id)
        })))
        menu.popup({ window: win, ...(anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y) ? { x: Math.round(anchor.x), y: Math.round(anchor.y) } : {}), callback: () => settle(null) })
      })
  )

  ipcMain.handle(IpcChannels.sessionSwitchPlatform, (event, platformId: string, sessionId: string): boolean => {
    const runtime = runtimeForEvent(event)
    if (!runtime || runtime.id !== sessionId) return false
    /*
     * Only ids in the registry are accepted. Unlike session creation there is no sensible
     * fallback here: silently showing a different site than the one asked for would look like
     * the switch button doing nothing.
     */
    const platform = platformById(String(platformId ?? ''))
    if (!platform) return false
    const switched = runtime.switchPlatform(platform.id)
    // Persist immediately: the stored platformId/url is what a restart reopens, and a switch
    // that is not written back would come back as the old site.
    if (switched) persistManagedSession(runtime)
    return switched
  })

  ipcMain.on(IpcChannels.embedSetBounds, (event, bounds: EmbedBounds, sessionId?: unknown) => {
    const runtime = runtimeForEvent(event)
    const callerSessionId = typeof sessionId === 'string' && sessionId ? sessionId : null
    if (!runtime || (callerSessionId && callerSessionId !== runtime.id)) {
      writeEmbedVisibilityDiagnostic('ipc-set-embed-bounds-dropped', {
        currentGroupId, currentSessionId, callerSessionId,
        reason: !runtime ? 'no-runtime' : 'session-mismatch',
        bounds: roundBounds(bounds)
      })
      return
    }
    runtime.setEmbedBounds(bounds)
  })
  ipcMain.on(IpcChannels.embedSetVisible, (event, visible: boolean, sessionId?: unknown) => {
    const runtime = runtimeForEvent(event)
    const callerSessionId = typeof sessionId === 'string' && sessionId ? sessionId : null
    if (!runtime || (callerSessionId && callerSessionId !== runtime.id)) {
      writeEmbedVisibilityDiagnostic('ipc-set-embed-visible-dropped', {
        currentGroupId, currentSessionId, callerSessionId,
        reason: !runtime ? 'no-runtime' : 'session-mismatch',
        requestedVisible: Boolean(visible)
      })
      return
    }
    runtime.setEmbedVisible(Boolean(visible))
  })
  ipcMain.on(IpcChannels.embedVisibilityDiag, (event, payload: unknown) => {
    if (!isManagerEvent(event)) return
    const parsed = sanitizeRendererEmbedVisibilityDiag(payload)
    if (!parsed) return
    writeEmbedVisibilityDiagnostic(parsed.event, {
      ...parsed.details,
      currentGroupId,
      currentSessionId
    })
  })
  ipcMain.handle(IpcChannels.embedCommand, (event, command: EmbedCommand) =>
    runtimeForEvent(event)?.sendEmbedCommand(command) ?? 'unavailable')
  ipcMain.handle(IpcChannels.focusChatNewChat, (event) =>
    runtimeForEvent(event)?.startFocusNewChat() ?? 'unavailable')
  ipcMain.handle(IpcChannels.embedNavigate, (event, url: string) =>
    runtimeForEvent(event)?.navigateEmbed(String(url)) ?? 'unavailable')
  ipcMain.handle(IpcChannels.embedGetState, (event): EmbedState => runtimeForEvent(event)?.getEmbedState() ?? EMPTY_EMBED_STATE)
  const questionRuntime = (event: IpcMainEvent | IpcMainInvokeEvent, sessionId: string): SessionRuntime | null => {
    if (event.senderFrame !== event.sender.mainFrame) return null
    const runtime = runtimeForEvent(event)
    return runtime?.id === sessionId ? runtime : null
  }
  const focusRuntime = (event: IpcMainInvokeEvent, owner: unknown): SessionRuntime | null => {
    if (!owner || typeof owner !== 'object') return null
    const value = owner as { sessionId?: unknown; platformId?: unknown; conversationId?: unknown; accountId?: unknown; claudeAccountId?: unknown }
    if (typeof value.sessionId !== 'string' || value.sessionId.length > 128 ||
      typeof value.platformId !== 'string' || !supportsFocusView(value.platformId) ||
      (value.conversationId !== null && (typeof value.conversationId !== 'string' || value.conversationId.length > 512))) return null
    if (value.claudeAccountId !== undefined && (value.platformId !== 'claude' ||
      value.claudeAccountId === DEFAULT_PLATFORM_ACCOUNT_ID || !isPlatformAccountId(value.claudeAccountId))) return null
    if (value.accountId !== undefined && (!supportsPlatformAccounts(value.platformId) ||
      value.accountId === DEFAULT_PLATFORM_ACCOUNT_ID || !isPlatformAccountId(value.accountId))) return null
    if (value.accountId !== undefined && value.claudeAccountId !== undefined && value.accountId !== value.claudeAccountId) return null
    return questionRuntime(event, value.sessionId)
  }
  ipcMain.handle(IpcChannels.focusChatGet, (event, owner, cursor) => {
    const runtime = focusRuntime(event, owner)
    if (!runtime) return null
    return cursor && typeof cursor.ownerKey === 'string' && Number.isSafeInteger(cursor.turns) && typeof cursor.executions === 'string'
      ? runtime.getFocusChat(owner, cursor) : runtime.getFocusChat(owner)
  })
  ipcMain.handle(IpcChannels.compactionGet, (event, owner) => focusRuntime(event, owner)?.getCompaction(owner) ?? null)
  let accountOperation: Promise<unknown> = Promise.resolve()
  const serializeAccountOperation = <T>(task: () => Promise<T>): Promise<T> => {
    const run = accountOperation.then(task, task)
    accountOperation = run.catch(() => {})
    return run
  }
  ipcMain.handle(IpcChannels.platformAccountsList, (event, platformId: unknown) =>
    typeof platformId === 'string' && supportsPlatformAccounts(platformId) && store && fromManager(event) && event.senderFrame === event.sender.mainFrame
      ? listPlatformAccounts(store, platformId) : [])
  ipcMain.handle(IpcChannels.platformAccountAdd, (event, owner: FocusOwner, label: unknown) => serializeAccountOperation(async () => {
    const runtime = focusRuntime(event, owner)
    if (!runtime || !supportsPlatformAccounts(owner.platformId)) throw new Error('请先打开支持多账号的专注视图。')
    const account = newPlatformAccount(label)
    await runtime.switchAccount(owner, account, true)
    broadcastPlatformAccounts(owner.platformId)
    return account
  }))
  ipcMain.handle(IpcChannels.platformAccountSwitch, (event, owner: FocusOwner, accountId: unknown) => serializeAccountOperation(async () => {
    const runtime = focusRuntime(event, owner)
    if (!runtime || !supportsPlatformAccounts(owner.platformId) || !store) throw new Error('请先打开支持多账号的专注视图。')
    const platformId = owner.platformId
    const account = listPlatformAccounts(store, platformId).find(item => item.id === accountId)
    if (!account) throw new Error(`${ACCOUNT_PLATFORMS[platformId].label} 账号不可用。`)
    await runtime.switchAccount(owner, account)
  }))
  ipcMain.handle(IpcChannels.platformAccountRemove, (event, owner, accountId) => serializeAccountOperation(async () => {
    const platformId = owner && typeof owner === 'object' ? (owner as { platformId?: unknown }).platformId : undefined
    if (typeof platformId !== 'string' || !supportsPlatformAccounts(platformId)) throw new Error('当前平台不支持删除账号。')
    const label = ACCOUNT_PLATFORMS[platformId].label
    const checkRemovable = (): void => {
      const caller = focusRuntime(event, owner)
      if (!caller || !store) throw new Error(`请先打开 ${label} 专注视图。`)
      if (!caller.ownsAccountFocus(owner, platformId)) throw new Error(`当前 ${label} 对话已切换。`)
      if (!isPlatformAccountId(accountId)) throw new Error(`${label} 账号不可用。`)
      const accounts = listPlatformAccounts(store, platformId)
      if (!accounts.some(item => item.id === accountId)) throw new Error(`${label} 账号不可用。`)
      if (!canRemovePlatformAccount(accounts, accountId)) throw new Error('至少保留一个可用账号，请先添加其他账号后再删除。')
      if (scheduledTasks?.hasSendingPlatformAccount(platformId, accountId)) throw new Error(`该 ${label} 账号有定时任务正在投递，请稍后再试。`)
      for (const item of runtimes.values()) {
        item.assertAccountRemovableSync(platformId, accountId)
      }
    }
    checkRemovable()
    await Promise.all([...runtimes.values()].map(item => item.assertAccountPageIdle(platformId, accountId)))
    checkRemovable()
    if (!managerWindow || !store || !scheduledTasks) throw new Error('暂时无法核对账号的定时任务。')
    const tasks = scheduledTasks.platformAccountTaskIds(platformId, accountId)
    const accounts = listPlatformAccounts(store, platformId)
    const account = accounts.find(item => item.id === accountId)!
    if (tasks.length && await appDialogs.show(managerWindow, {
      tone: 'danger',
      message: `同时删除“${account.label}”的 ${tasks.length} 个定时任务？`,
      detail: '删除账号后，这些任务及其执行记录无法恢复。',
      buttons: ['取消', '删除账号和任务']
    }) !== 1) return accounts
    checkRemovable()
    if (JSON.stringify(tasks) !== JSON.stringify(scheduledTasks.platformAccountTaskIds(platformId, accountId))) {
      throw new Error('定时任务已变化，请重新确认。')
    }
    store.setSetting(`cleanup.platformAccount.${platformId}.${accountId}`, '1')
    try {
      // Close writers before clearing the partition. Keep drafts and task records until cleanup succeeds.
      for (const item of runtimes.values()) item.detachAccountPage(platformId, accountId)
      await clearPlatformAccountPartition(platformId, accountId)
      // The caller may now be on the default account by design.
      for (const item of runtimes.values()) item.assertAccountRemovableSync(platformId, accountId)
      if (scheduledTasks.hasSendingPlatformAccount(platformId, accountId)) throw new Error('定时任务正在投递。')
      if (JSON.stringify(tasks) !== JSON.stringify(scheduledTasks.platformAccountTaskIds(platformId, accountId))) {
        throw new Error('定时任务已变化，请重新确认。')
      }
    } catch (error) {
      broadcastPlatformAccounts(platformId)
      throw new Error(`账号和计划已保留，本地登录数据可能已部分清理。请重试删除：${error instanceof Error ? error.message : String(error)}`)
    }
    scheduledTasks.removePlatformAccount(platformId, accountId)
    for (const item of runtimes.values()) item.releaseAccount(platformId, accountId)
    const remaining = removePlatformAccount(store, platformId, accountId)
    if (portableWorkspace()) store.setSetting(`portableHost:accountCleared:${platformId}:${accountId}`, '1')
    broadcastPlatformAccounts(platformId)
    return remaining
  }))
  ipcMain.handle(IpcChannels.platformAccountSetQuota, (event, platformId: unknown, accountId: unknown, hasQuota: unknown) => {
    if (!fromManager(event) || event.senderFrame !== event.sender.mainFrame || !store ||
        typeof platformId !== 'string' || !supportsPlatformAccounts(platformId) || typeof hasQuota !== 'boolean') {
      throw new Error('账号额度操作无效。')
    }
    const updated = setPlatformAccountQuota(store, platformId, accountId, hasQuota)
    broadcastPlatformAccounts(platformId)
    return updated
  })
  ipcMain.handle(IpcChannels.compactionStart, (event, owner, generationPlatformId, generationAccountId, accountHandoff) => {
    const runtime = focusRuntime(event, owner)
    if (!runtime) throw new Error('当前会话已切换。')
    return runtime.startCompaction(owner, generationPlatformId, generationAccountId, accountHandoff)
  })
  ipcMain.handle(IpcChannels.compactionAction, (event, request, action: CompactionAction) => {
    if (typeof request?.jobId !== 'string' || request.jobId.length > 128 ||
        !['resume', 'cancel', 'source', 'summary', 'target', 'compression', 'copy-recovery', 'show-page', 'hide-page', 'export'].includes(action)) throw new Error('会话任务操作无效。')
    const runtime = focusRuntime(event, request)
    if (!runtime) throw new Error('当前会话已切换。')
    return runtime.compactionAction(request, action)
  })
  ipcMain.on(IpcChannels.compactionViewport, (event, request, bounds, visible) => {
    if (typeof request?.jobId !== 'string' || request.jobId.length > 128 || typeof visible !== 'boolean') return
    // Apply the same top-frame and active-session ownership checks as focus IPC.
    const runtime = questionRuntime(event, request.sessionId)
    runtime?.setCompactionViewport(request, bounds, visible)
  })
  ipcMain.handle(IpcChannels.focusExecutionOutput, (event, owner, messageId) =>
    focusRuntime(event, owner)?.readFocusExecutionOutput(owner, messageId) ?? null)
  ipcMain.handle(IpcChannels.focusChatRetrySend, (event, owner, failureId, kind) => {
    if (typeof failureId !== 'string' || !failureId || failureId.length > 512 || (kind !== undefined && kind !== 'reply')) return 'invalid'
    return focusRuntime(event, owner)?.retryFocusSend(owner, failureId, kind) ?? 'unavailable'
  })
  ipcMain.handle(IpcChannels.focusChatSend, (event, request) => {
    const runtime = focusRuntime(event, request)
    if (!runtime || typeof request.text !== 'string' || request.text.length > 20000) return 'invalid'
    return runtime.sendFocusMessage(request)
  })
  ipcMain.handle(IpcChannels.focusChatQueueResolve, (event, owner, itemId, action) =>
    typeof itemId === 'string' && focusOutboundQueueActions.includes(action)
      ? focusRuntime(event, owner)?.resolveFocusOutboundQueue(owner, itemId, action) ?? false : false)
  ipcMain.handle(IpcChannels.focusChatStopGeneration, (event, owner) =>
    focusRuntime(event, owner)?.stopFocusGeneration(owner) ?? 'unavailable')
  ipcMain.handle(IpcChannels.focusChatCancelDialog, (event, owner, dialogId, choice) => {
    if (typeof dialogId !== 'string' || !dialogId || dialogId.length > 200 || !validFocusCancelDialogChoice(choice)) return 'invalid'
    return focusRuntime(event, owner)?.respondFocusCancelDialog(owner, dialogId, choice) ?? 'unavailable'
  })
  ipcMain.handle(IpcChannels.focusChatAsk, (event, request) =>
    focusRuntime(event, request)?.askFocusSelection(request) ?? '当前会话已切换，请重新选择文字。')
  ipcMain.handle(IpcChannels.focusChatEdit, (event, request) => {
    const runtime = focusRuntime(event, request)
    if (!runtime || typeof request.text !== 'string' || request.text.length > 20000 ||
      typeof request.messageId !== 'string' || request.messageId.length > 512) return 'invalid'
    return runtime.editFocusMessage(request)
  })
    ipcMain.handle(IpcChannels.focusChatUiAction, (event, request) =>
      focusRuntime(event, request)?.actOnFocusUi(request) ?? 'unavailable')
  ipcMain.handle(IpcChannels.focusChatCitation, (event, request) =>
    focusRuntime(event, request)?.readFocusCitation(request) ?? { outcome: 'unavailable', sources: [] })
  ipcMain.handle(IpcChannels.focusChatCitationOpen, (event, request) =>
    focusRuntime(event, request)?.openFocusCitationSource(request) ?? 'unavailable')
  ipcMain.handle(IpcChannels.focusChatFileLink, (event, request) =>
    focusRuntime(event, request)?.openFocusFileLink(request) ?? 'unavailable')
  ipcMain.handle(IpcChannels.focusChatReviewSource, (event, request) =>
    focusRuntime(event, request)?.readFocusReviewSource(request) ?? null)
  ipcMain.handle(IpcChannels.focusChatFilePreview, (event, request) =>
    focusRuntime(event, request)?.previewFocusFile(request) ?? { outcome: 'unavailable' })
  ipcMain.handle(IpcChannels.focusChatImageDownload, async (event, sessionId: unknown, target: unknown, palette: unknown): Promise<FocusThemeBackgroundResult> => {
    if (typeof sessionId !== 'string' || sessionId.length > 128 || !isPalette(palette)) return { outcome: 'invalid' }
    const runtime = questionRuntime(event, sessionId), targetStore = store
    if (!runtime || !targetStore) return { outcome: 'cancelled' }
    const downloaded = await runtime.downloadFocusImage(target)
    if (downloaded.outcome !== 'ok') return downloaded
    if (questionRuntime(event, sessionId) !== runtime || store !== targetStore) return { outcome: 'cancelled' }
    const fileName = writeThemeBackgroundFile(themeBackgroundDirectory, downloaded.bytes)
    targetStore.setThemeBackground(themeBackgroundSettingKey(palette), palette, fileName, Date.now(), MAX_THEME_BACKGROUND_HISTORY)
    return { outcome: 'ok', settings: appSettingsSnapshot() }
  })
  ipcMain.handle(IpcChannels.focusChatFileSave, (event, request) =>
    focusRuntime(event, request)?.saveFocusFilePreview(request) ?? 'unavailable')
  ipcMain.handle(IpcChannels.focusChatFileRelease, (event, request) =>
    focusRuntime(event, request)?.releaseFocusFilePreview(request))
  ipcMain.handle(IpcChannels.focusHtmlPreview, (event, request) =>
    isManagerEvent(event) && managerWindow ? openFocusHtmlPreview(managerWindow, request, settings.softwareProxy) : 'unavailable')
  ipcMain.handle(IpcChannels.focusChatComposerMode, (event, request) =>
    focusRuntime(event, request)?.setFocusComposerMode(request) ?? 'unavailable')
  ipcMain.handle(IpcChannels.focusChatModelSettings, (event, request) =>
    focusRuntime(event, request)?.updateFocusModelSettings(request) ?? { outcome: 'unavailable', settings: null })
  ipcMain.handle(IpcChannels.focusChatGeminiUsage, (event, owner, force) =>
    typeof force === 'boolean' ? focusRuntime(event, owner)?.getFocusGeminiUsage(owner, force) ?? null : null)
  ipcMain.handle(IpcChannels.questionChatGetState, (event, sessionId: string) => questionRuntime(event, sessionId)?.embed.getQuestionChatState() ?? null)
  ipcMain.handle(IpcChannels.questionChatCreate, (event, sessionId: string, platformId: string) => {
    const runtime = questionRuntime(event, sessionId)
    if (!runtime || runtime.activePlatform.id !== platformId) return null
    return runtime.embed.createQuestionChat()
  })
  ipcMain.on(IpcChannels.questionChatViewport, (event, sessionId: string, chatId: string, bounds: unknown, visible: boolean) => {
    questionRuntime(event, sessionId)?.setQuestionChatViewport(chatId, bounds, visible === true)
  })
  ipcMain.on(IpcChannels.questionChatAction, (event, sessionId: string, chatId: string, action: string) => {
    if (action !== 'close' && action !== 'copy-prompt' && action !== 'open-context' && action !== 'reveal-context') return
    questionRuntime(event, sessionId)?.embed.questionChatAction(chatId, action)
  })
  ipcMain.on(IpcChannels.embedLoginWithEmail, (event) => runtimeForEvent(event)?.embed.navigate(EMBED_LOGIN_URL))
  ipcMain.handle(IpcChannels.embedImportSession, async (event, platformId: string, draft: SessionImportDraft): Promise<SessionImportResult> => {
    if (!isManagerEvent(event)) return { ok: false, message: '请求不是来自应用主窗口。', signedIn: false }
    const runtime = runtimeForEvent(event)
    const requested = platformById(String(platformId ?? ''))
    const active = runtime?.chatPlatform
    const isActive = Boolean(active && (!requested || requested.id === active.id))
    const platform = isActive ? active
      : requested && store && supportsPlatformAccounts(requested.id)
        ? platformForAccount(requested.id, fallbackPlatformAccountId(listPlatformAccounts(store, requested.id)))
        : requested
    if (!platform) return { ok: false, message: '请求不是来自应用窗口。', signedIn: false }
    /*
     * The TARGET PLATFORM comes from the argument, not from whichever session is in front.
     *
     * For the visible platform, keep the same partition as its live page. Other
     * platforms fall back to their surviving default/first usable account partition.
     *
     * The VIEW, separately, is only needed to confirm the result, so it is used when the session
     * in front happens to be showing the same platform and skipped otherwise. Writing is what
     * matters; verification is a bonus that must not decide the routing.
     */
    const embed = runtime && isActive ? runtime.embed : null
    if (embed && runtime?.hasModelPageWork()) return { ok: false, message: COOKIE_IMPORT_TASK_MESSAGE, signedIn: false }
    return importSessionToken(platform, draft, embed?.contents() ?? null, () => embed?.reloadAndWait() ?? Promise.resolve())
  })
  ipcMain.handle(IpcChannels.embedImportCookieSet, async (event, platformId: string, raw: string): Promise<SessionImportResult> => {
    if (!isManagerEvent(event)) return { ok: false, message: '请求不是来自应用主窗口。', signedIn: false }
    const runtime = runtimeForEvent(event)
    const requested = platformById(String(platformId ?? ''))
    const active = runtime?.chatPlatform
    const isActive = Boolean(active && (!requested || requested.id === active.id))
    const platform = isActive ? active
      : requested && store && supportsPlatformAccounts(requested.id)
        ? platformForAccount(requested.id, fallbackPlatformAccountId(listPlatformAccounts(store, requested.id)))
        : requested
    if (!platform) return { ok: false, message: '请求不是来自应用窗口。', signedIn: false }
    const embed = runtime && isActive ? runtime.embed : null
    if (embed && runtime?.hasModelPageWork()) return { ok: false, message: COOKIE_IMPORT_TASK_MESSAGE, signedIn: false }
    return importCookieSet(platform, String(raw ?? ''), embed?.contents() ?? null, () => embed?.reloadAndWait() ?? Promise.resolve())
  })
  ipcMain.handle(IpcChannels.embedPreviewSession, (event, draft: SessionImportDraft): SessionImportResult => {
    if (!isManagerEvent(event)) return { ok: false, message: '请求不是来自应用主窗口。', signedIn: false }
    return previewSessionImport(draft)
  })
  ipcMain.handle(IpcChannels.embedGetAuthState, async (event): Promise<EmbedAuthState> => {
    const runtime = runtimeForEvent(event)
    return runtime
      ? embedAuthState(runtime.chatPlatform, runtime.embed.contents())
      : { signedIn: false, cookieNames: [] }
  })

  /*
   * The Nacos console: the user's own server, embedded as a native view.
   *
   * Simpler than the chat embed by design — no scraping, no interception, no injected
   * script — so the whole surface is an address, a rectangle and four navigation buttons.
   */
  tool('openNacosView', async (runtime, url) => {
    const window = managerWindow!
    const view = nacosForSession(window, runtime.id)
    view.setTheme(settings.theme)
    await view.open(window, String(url))
    return view.getState()
  })
  tool('navigateNacos', async (runtime, url) => {
    const view = nacosForSession(managerWindow!, runtime.id)
    await view.open(managerWindow!, String(url))
    return view.getState()
  })
  const nacosOwner = (event: IpcMainEvent, requested?: string): string | null => {
    const id = requested === undefined ? currentSessionId : requested
    return fromManager(event) && typeof id === 'string' && runtimes.has(id) ? id : null
  }
  ipcMain.on(IpcChannels.nacosCommand, (event, command: EmbedCommand, sessionId?: string) => {
    const id = nacosOwner(event, sessionId)
    if (id && id === currentSessionId) nacosViews.get(id)?.command(command)
  })
  ipcMain.on(IpcChannels.nacosSetBounds, (event, bounds: EmbedBounds, sessionId?: string) => {
    const id = nacosOwner(event, sessionId)
    if (id && id === currentSessionId) nacosViews.get(id)?.setBounds(bounds)
  })
  ipcMain.on(IpcChannels.nacosSetVisible, (event, visible: boolean, sessionId?: string) => {
    const id = nacosOwner(event, sessionId)
    if (!id) return
    if (visible && id === currentSessionId) nacosForSession(managerWindow!, id).setVisible(true)
    else if (!visible) nacosViews.get(id)?.setVisible(false)
  })
  tool('getNacosState', (runtime) => nacosViews.get(runtime.id)?.getState() ?? EMPTY_NACOS_VIEW_STATE)
  tool('closeNacosView', (runtime) => {
    nacosViews.get(runtime.id)?.destroy(managerWindow!)
    nacosViews.delete(runtime.id)
    return EMPTY_NACOS_VIEW_STATE
  })
  tool('listNacosConnections', (runtime) => runtime.listNacosConnections())
  tool('saveNacosConnection', (runtime, draft) => runtime.saveNacosConnection(draft))
  tool('removeNacosConnection', (runtime, id) => runtime.removeNacosConnection(String(id ?? '')))

  ipcMain.on(IpcChannels.openChatgptExternal, (event) => {
    const runtime = runtimeForEvent(event)
    // The active session's OWN site: opening chatgpt.com from a DeepSeek session would
    // send the user somewhere they are not working.
    if (runtime) void shell.openExternal(runtime.chatPlatform.homeUrl)
  })

  ipcMain.handle(IpcChannels.conversationsList, (event): Conversation[] => runtimeForEvent(event)?.currentMachineConversations() ?? [])
  ipcMain.handle(IpcChannels.conversationMessagesList, (event, conversationId: string): ConversationMessage[] => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !store) return []
    const id = typeof conversationId === 'string' ? conversationId : ''
    return id === '' ? [] : runtime.visibleConversationMessages(id)
  })
  ipcMain.handle(IpcChannels.conversationAttachmentRead, (event, attachmentId: string): string | null => {
    if (!runtimeForEvent(event) || !store) return null
    const id = typeof attachmentId === 'string' ? attachmentId : ''
    return id === '' ? null : store.readConversationAttachment(id)
  })

  ipcMain.handle(IpcChannels.conversationsSync, async (event): Promise<Conversation[]> => runtimeForEvent(event)?.refreshFromSidebar() ?? [])
  ipcMain.handle(IpcChannels.conversationsRemove, (event, id: string): Conversation[] => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !store) return []
    store.remove(String(id))
    return runtime.currentMachineConversations()
  })
  ipcMain.handle(IpcChannels.conversationsMove, (event, id: string, projectId: string): Conversation[] => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !store) return []
    const scope = runtime.environmentScope
    const hostId = scope.scope === 'local' ? localMachineId : scope.hostId
    store.moveToProject(String(id), String(projectId), scope.scope, hostId)
    return runtime.currentMachineConversations()
  })

  ipcMain.handle(IpcChannels.interceptorGetState, (event): InterceptorStatus => runtimeForEvent(event)?.embed.getInterceptorStatus() ?? FALLBACK_INTERCEPTOR_STATE)
  ipcMain.handle(IpcChannels.interceptorSetEnabled, (event, enabled: boolean): InterceptorStatus => runtimeForEvent(event)?.embed.setInterceptorEnabled(Boolean(enabled)) ?? FALLBACK_INTERCEPTOR_STATE)
  ipcMain.handle(IpcChannels.interceptorSetPromptInjectionEnabled, (event, enabled: boolean): InterceptorStatus => {
    const runtime = runtimeForEvent(event)
    if (!runtime || typeof enabled !== 'boolean') throw new Error('当前会话不可用。')
    return runtime.setPromptInjectionEnabled(enabled)
  })
  ipcMain.handle(IpcChannels.interceptorAnswerQuestion, async (event, messageId: string, answer: string, owner): Promise<InterceptorStatus> => {
    const runtime = runtimeForEvent(event)
    if (!runtime || typeof messageId !== 'string' || typeof answer !== 'string') throw new Error('当前会话不可用。')
    return runtime.answerQuestion(messageId, answer, owner)
  })
  ipcMain.handle(IpcChannels.interceptorCancelQuestion, async (event, messageId: string, owner): Promise<InterceptorStatus> => {
    const runtime = runtimeForEvent(event)
    if (!runtime || typeof messageId !== 'string') throw new Error('当前会话不可用。')
    return runtime.cancelQuestion(messageId, owner)
  })
  ipcMain.handle(IpcChannels.interceptorEndTask, async (event): Promise<InterceptorStatus> => {
    const runtime = runtimeForEvent(event)
    return runtime ? await runtime.endTask() : FALLBACK_INTERCEPTOR_STATE
  })
  ipcMain.handle(IpcChannels.commandRecoveryRetry, async (event, owner: FocusOwner, token: number): Promise<string> => {
    if (!owner || typeof owner.sessionId !== 'string' || typeof owner.platformId !== 'string' ||
      !(owner.conversationId === null || typeof owner.conversationId === 'string')) return 'stale'
    return Number.isSafeInteger(token) ? runtimeForEvent(event)?.retryCommandRecovery(owner, token) ?? 'stale' : 'stale'
  })

  ipcMain.handle(IpcChannels.automationGetState, (event): AutomationState => runtimeForEvent(event)?.runner.getAutomation() ?? FALLBACK_AUTOMATION)
  ipcMain.handle(IpcChannels.automationSetMode, (event, mode: string): AutomationState => runtimeForEvent(event)?.applyExecutionMode(mode === 'auto' ? 'auto' : 'manual') ?? FALLBACK_AUTOMATION)
  ipcMain.handle(IpcChannels.automationSetPaused, (event, paused: boolean): AutomationState => runtimeForEvent(event)?.setPaused(Boolean(paused)) ?? FALLBACK_AUTOMATION)
  ipcMain.handle(IpcChannels.automationCheckNow, async (event): Promise<AutomationState> => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return FALLBACK_AUTOMATION
    await runtime.embed.checkForCommandNow()
    return runtime.runner.getAutomation()
  })

  ipcMain.handle(IpcChannels.recentCommandList, (event, conversationId: string) => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !store || typeof conversationId !== 'string' || runtime.embed.getState().conversationId !== conversationId) return []
    return store.listRecentCommandJson(conversationId)
  })
  ipcMain.handle(IpcChannels.recentCommandRun, async (event, conversationId: string, messageId: string): Promise<RecentCommandRunResult> => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !store || typeof conversationId !== 'string' || runtime.embed.getState().conversationId !== conversationId || typeof messageId !== 'string') return 'unavailable'
    const status = runtime.embed.getInterceptorStatus()
    if (status.taskStartedAt !== null && status.taskFinishedAt === null) return 'busy'
    const selected = store.listRecentCommandJson(conversationId).find((item) => item.messageId === messageId)
    let payload: unknown = null
    try { payload = selected ? JSON.parse(selected.payloadJson) : null } catch { /* treated as a command below */ }
    // A question is asked again in the page rather than run: the answer goes back to the model.
    // Terminal mode and 暂停 do not gate it, just as they do not gate a live question.
    if (selected && isQuestionPayload(payload)) return runtime.embed.replayQuestion(selected.messageId, selected.payloadJson)
    return runtime.runner.runRecentCommand(conversationId, messageId)
  })
  ipcMain.handle(IpcChannels.executionList, (event, conversationId: string): ExecutionRecord[] => {
    if (!runtimeForEvent(event) || !store) return []
    const id = typeof conversationId === 'string' ? conversationId : ''
    return id === '' ? [] : store.listExecutions(id, false)
  })
  ipcMain.handle(IpcChannels.executionRun, (event, messageId: string): ExecutionRecord[] => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !store) return []
    const id = String(messageId)
    const record = store.getExecution(id)
    if (!record) return []
    void runtime.runner.runExecution(id)
    return store.listExecutions(record.conversationId, false)
  })
  ipcMain.handle(IpcChannels.executionSkip, (event, messageId: string): ExecutionRecord[] => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !store) return []
    const id = String(messageId)
    const record = store.getExecution(id)
    if (!record) return []
    runtime.runner.skipExecution(id)
    return store.listExecutions(record.conversationId, false)
  })

  ipcMain.handle(IpcChannels.terminalGetState, (event): TerminalState => runtimeForEvent(event)?.runner.getTerminalState() ?? FALLBACK_TERMINAL_STATE)
  ipcMain.handle(IpcChannels.terminalInput, (event, text: string): TerminalState => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return FALLBACK_TERMINAL_STATE
    void runtime.runner.sendTerminalInput(String(text ?? ''))
    return runtime.runner.getTerminalState()
  })
  ipcMain.handle(IpcChannels.terminalInterrupt, async (event): Promise<TerminalState> => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return FALLBACK_TERMINAL_STATE
    /*
     * Logged on BOTH sides of the await, because the failure this instruments is a HANG.
     *
     * Remote interruption reports confirmation failures after its deadline. Keep
     * both messages so a missing IPC reply can still be distinguished from a
     * command whose remote stop was not confirmed.
     */
    console.info('[interrupt] requested from the renderer')
    const sshState = runtime.ssh.getState()
    if (sshState.attached && sshState.status === 'connected') {
      const handled = await runtime.runner.interruptTerminal(true)
      if (!handled) runtime.ssh.interrupt()
    } else {
      await runtime.runner.interruptTerminal()
    }
    console.info('[interrupt] completed')
    return runtime.runner.getTerminalState()
  })
  ipcMain.handle(IpcChannels.terminalReconnect, (event): TerminalState => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return FALLBACK_TERMINAL_STATE
    if (runtime.web2term) {
      const { status } = runtime.web2term.transport
      if (status !== 'connecting' && status !== 'closing') {
        runtime.runner.prepareTerminalReconnect()
        runtime.web2term.reconnect()
      }
    } else {
      runtime.reconnectSsh()
    }
    return runtime.runner.getTerminalState()
  })
  ipcMain.handle(IpcChannels.terminalReset, (event): TerminalState => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return FALLBACK_TERMINAL_STATE
    runtime.runner.resetTerminal()
    if (runtime.ssh.getState().attached) runtime.resetSshTerminal()
    runtime.web2term?.reset()
    return runtime.runner.getTerminalState()
  })
  ipcMain.handle(IpcChannels.terminalCloseWeb2term, async (event): Promise<TerminalState> => {
    if (!isManagerEvent(event) || event.senderFrame !== event.sender.mainFrame) return FALLBACK_TERMINAL_STATE
    const runtime = runtimeForEvent(event)
    if (!runtime?.web2term) return runtime?.runner.getTerminalState() ?? FALLBACK_TERMINAL_STATE
    runtime.web2term.close()
    await runtime.runner.endTask()
    return runtime.runner.getTerminalState()
  })
  ipcMain.handle(IpcChannels.terminalSetCwd, async (event, path: string): Promise<TerminalState> => runtimeForEvent(event)?.setTerminalCwd(String(path ?? '')) ?? FALLBACK_TERMINAL_STATE)
  ipcMain.handle(IpcChannels.dialogSelectDirectory, async (event): Promise<string | null> => {
    const window = runtimeForEvent(event)?.window ?? (isManagerEvent(event) ? managerWindow : null)
    const result = window && !window.isDestroyed()
      ? await dialog.showOpenDialog(window, {
          properties: ['openDirectory'],
          title: '选择终端目录'
        })
      : await dialog.showOpenDialog({
          properties: ['openDirectory'],
          title: '选择终端目录'
        })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0] ?? null
  })
  ipcMain.handle(IpcChannels.terminalSetSendDelay, (event, seconds: number): TerminalState => runtimeForEvent(event)?.setTerminalSendDelay(Number(seconds ?? 0)) ?? FALLBACK_TERMINAL_STATE)
  ipcMain.handle(IpcChannels.extraTerminalsGet, (event): ExtraTerminalsState =>
    runtimeForEvent(event)?.extraTerminals.getState() ?? { terminals: [] })
  ipcMain.handle(IpcChannels.backgroundTasksGet, (event, sessionId: string): BackgroundTasksState => {
    const runtime = runtimeForEvent(event)
    return runtime?.id === sessionId ? runtime.backgroundTasks.getState() : { tasks: [] }
  })
  ipcMain.handle(IpcChannels.scheduledTasksGet, (event, sessionId: string) => {
    const runtime = runtimeForEvent(event)
    if (!runtime || runtime.id !== sessionId || !scheduledTasks) throw new Error('当前工作区不可用，请重新打开定时任务。')
    return runtime.scheduledTasksSnapshot()
  })
  ipcMain.handle(IpcChannels.scheduledTaskSave, (event, draft: ScheduledTaskDraft) => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !scheduledTasks) throw new Error('当前工作区不可用。')
    runtime.saveScheduledTask(draft)
    return runtime.scheduledTasksSnapshot()
  })
  ipcMain.handle(IpcChannels.scheduledTaskAction, (event, sessionId: string, id: string, action: ScheduledTaskAction, runId?: string) => {
    const runtime = runtimeForEvent(event)
    if (!runtime || runtime.id !== sessionId || !scheduledTasks) throw new Error('当前工作区不可用。')
    scheduledTasks.act(runtime.id, id, action, runId)
    return runtime.scheduledTasksSnapshot()
  })
  ipcMain.handle(IpcChannels.portableRebindSchedule, (event, id: string, startAfter?: number) => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !scheduledTasks) throw new Error('当前工作区不可用。')
    runtime.rebindScheduledTask(id, startAfter)
    return runtime.scheduledTasksSnapshot()
  })
  ipcMain.handle(IpcChannels.backgroundTaskStop, async (event, sessionId: string, taskId: string): Promise<BackgroundTaskStopResult> => {
    const runtime = runtimeForEvent(event)
    if (!runtime || runtime.id !== sessionId || typeof taskId !== 'string' || taskId.length > 128) {
      return { ok: false, message: '后台任务不属于当前工作区。' }
    }
    return runtime.backgroundTasks.stop(taskId)
  })
  ipcMain.handle(IpcChannels.backgroundTaskDelete, (event, sessionId: string, taskId: string): BackgroundTaskDeleteResult => {
    const runtime = runtimeForEvent(event)
    if (!runtime || runtime.id !== sessionId || typeof taskId !== 'string' || !taskId || taskId.length > 128) {
      return { ok: false, message: '后台任务不属于当前工作区。' }
    }
    return runtime.backgroundTasks.delete(taskId)
  })
  ipcMain.handle(IpcChannels.extraTerminalCreate, (event, sessionId: string, sshHostId: string | null): { state: ExtraTerminalsState; id: string } | null => {
    const runtime = runtimeForEvent(event)
    if (!runtime || runtime.id !== sessionId) return null
    // Never redirect an in-flight manual request to a different host or the local shell.
    const ssh = runtime.ssh.getState()
    if (ssh.attached ? !ssh.hostId || ssh.hostId !== sshHostId || ssh.status !== 'connected' : sshHostId !== null) return null
    return runtime.extraTerminals.create()
  })
  ipcMain.handle(IpcChannels.extraTerminalInput, (event, id: string, text: string): void => {
    void runtimeForEvent(event)?.extraTerminals.input(String(id ?? ''), String(text ?? ''))
  })
  ipcMain.handle(IpcChannels.extraTerminalSetCwd, async (event, id: string, path: string): Promise<void> => {
    await runtimeForEvent(event)?.extraTerminals.setCwd(String(id ?? ''), String(path ?? ''))
  })
  ipcMain.handle(IpcChannels.extraTerminalInterrupt, async (event, id: string): Promise<void> => {
    await runtimeForEvent(event)?.extraTerminals.interrupt(String(id ?? ''))
  })
  ipcMain.handle(IpcChannels.extraTerminalClose, (event, id: string): ExtraTerminalsState =>
    runtimeForEvent(event)?.extraTerminals.close(String(id ?? '')) ?? { terminals: [] })
  ipcMain.handle(IpcChannels.extraTerminalPtyOpen, (event, id: string, restart?: ExtraTerminalPtyRestart) => {
    if (restart !== undefined && restart !== 'reconnect' && restart !== 'reset') return
    return runtimeForEvent(event)?.extraTerminals.openPty(String(id ?? ''), restart)
  })
  const emptyMountedState: MountedTerminalsState = { terminals: [], multiTerminal: false }
  ipcMain.handle(IpcChannels.mountedTerminalsGet, (event): MountedTerminalsState =>
    runtimeForEvent(event)?.getMountedTerminalsState() ?? emptyMountedState)
  ipcMain.handle(IpcChannels.mountedTerminalAddLocal, (event, sessionId: string, cwd: string, role = ''): MountedTerminalsState => {
    const runtime = runtimeForEvent(event)
    if (!runtime || runtime.id !== sessionId) throw new Error('当前工作区不可用。')
    runtime.mountedTerminals.addLocal(String(cwd ?? ''), String(role ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalAddSsh, (event, sessionId: string, draft: SshHostDraft, role = ''): MountedTerminalsState => {
    const runtime = runtimeForEvent(event)
    if (!runtime || runtime.id !== sessionId) throw new Error('当前工作区不可用。')
    runtime.mountedTerminals.addSsh(draft, String(role ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalAddWeb2term, (event, sessionId: string, device: { agentId: string; deviceName: string; shellKind?: 'windows' | 'posix' }, role = ''): MountedTerminalsState => {
    const runtime = runtimeForEvent(event)
    if (!runtime || runtime.id !== sessionId) throw new Error('当前工作区不可用。')
    runtime.mountedTerminals.addWeb2term(createWeb2termBinding(device), String(role ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalConnectSsh, (event, id: string, draft: SshHostDraft): MountedTerminalsState => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return emptyMountedState
    if (id === PRIMARY_TERMINAL_ID) runtime.connectSsh(draft)
    else runtime.mountedTerminals.connectSsh(String(id ?? ''), draft)
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalDisconnectSsh, (event, id: string): MountedTerminalsState => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return emptyMountedState
    if (id === PRIMARY_TERMINAL_ID) runtime.ssh.disconnect()
    else runtime.mountedTerminals.disconnectSsh(String(id ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalReconnect, (event, id: string): MountedTerminalsState => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return emptyMountedState
    if (id === PRIMARY_TERMINAL_ID) {
      runtime.runner.prepareTerminalReconnect()
      if (runtime.web2term) runtime.web2term.reconnect()
      else runtime.reconnectSsh()
    } else runtime.mountedTerminals.reconnect(String(id ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalReset, (event, id: string): MountedTerminalsState => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return emptyMountedState
    if (id === PRIMARY_TERMINAL_ID) {
      runtime.runner.resetTerminal()
      if (runtime.ssh.getState().attached) runtime.resetSshTerminal()
      runtime.web2term?.reset()
    } else runtime.mountedTerminals.reset(String(id ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalCloseWeb2term, async (event, id: string): Promise<MountedTerminalsState> => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return emptyMountedState
    if (id === PRIMARY_TERMINAL_ID) {
      runtime.web2term?.close()
      await runtime.runner.endTask()
    } else runtime.mountedTerminals.closeWeb2term(String(id ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalRemove, (event, id: string): MountedTerminalsState => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return emptyMountedState
    if (id === PRIMARY_TERMINAL_ID) throw new Error('主终端 t1 不可移除。')
    runtime.mountedTerminals.remove(String(id ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalSetRole, (event, id: string, role: string): MountedTerminalsState => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return emptyMountedState
    if (id === PRIMARY_TERMINAL_ID) return runtime.setPrimaryTerminalRole(String(role ?? ''))
    runtime.mountedTerminals.setRole(String(id ?? ''), String(role ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalSetCwd, async (event, id: string, path: string): Promise<MountedTerminalsState> => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return emptyMountedState
    if (id === PRIMARY_TERMINAL_ID) await runtime.setTerminalCwd(String(path ?? ''))
    else await runtime.mountedTerminals.setCwd(String(id ?? ''), String(path ?? ''))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalSetSendDelay, (event, id: string, seconds: number): MountedTerminalsState => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return emptyMountedState
    if (id === PRIMARY_TERMINAL_ID) runtime.setTerminalSendDelay(Number(seconds ?? 0))
    else runtime.mountedTerminals.setSendDelay(String(id ?? ''), Number(seconds ?? 0))
    return runtime.getMountedTerminalsState()
  })
  ipcMain.handle(IpcChannels.mountedTerminalInput, async (event, id: string, text: string): Promise<void> => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return
    if (id === PRIMARY_TERMINAL_ID) {
      if (runtime.ssh.getState().attached && !runtime.web2term) await runtime.ssh.write(String(text ?? ''))
      else await runtime.runner.sendTerminalInput(String(text ?? ''))
    } else await runtime.mountedTerminals.sendInput(String(id ?? ''), String(text ?? ''))
  })
  ipcMain.handle(IpcChannels.mountedTerminalInterrupt, async (event, id: string): Promise<void> => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return
    if (id === PRIMARY_TERMINAL_ID) {
      const handled = await runtime.runner.interruptTerminal(true)
      if (!handled && !runtime.web2term && runtime.ssh.getState().status === 'connected') runtime.ssh.interrupt()
    } else await runtime.mountedTerminals.interrupt(String(id ?? ''))
  })
  ipcMain.handle(IpcChannels.environmentGet, (event) =>({ ...(runtimeForEvent(event)?.environment ?? nodeFallback()) }))
  ipcMain.handle(IpcChannels.remoteRipgrepGet, (event, sessionId: string) => {
    const runtime = runtimeForEvent(event)
    return runtime?.id === sessionId ? runtime.getRemoteRipgrepState() : null
  })
  ipcMain.handle(IpcChannels.remoteRipgrepDismiss, (event, request: unknown) => runtimeForEvent(event)?.dismissRemoteRipgrep(request) ?? false)
  ipcMain.handle(IpcChannels.remoteRipgrepInstall, (event, request: unknown) => runtimeForEvent(event)?.requestRemoteRipgrepInstall(request)
    ?? { status: 'blocked', message: '当前会话不可用，请重新打开远端对话。' })
  ipcMain.handle(IpcChannels.terminalNotesGet, (event): TerminalNotes => runtimeForEvent(event)?.currentNotes() ?? EMPTY_NOTES)
  ipcMain.handle(IpcChannels.terminalNotesSet, async (event, text: string, owner: TerminalNotesOwner, expectedText?: string, from?: AccountTerminalNoteImport): Promise<TerminalNotes> => {
    const runtime = runtimeForEvent(event)
    if (!runtime || typeof text !== 'string' || (expectedText !== undefined && typeof expectedText !== 'string')) {
      throw new Error('当前会话不可用。')
    }
    if (from === undefined) return runtime.applyTerminalNotes(text, owner, expectedText)
    if (!from || !from.accountKey || terminalNoteSync.accountKey() !== from.accountKey || expectedText === undefined) {
      throw new Error('登录账号已变化，请重新导入补充说明。')
    }
    const result = await accountTerminalNotes.get(from.id)
    if (!result.ok) throw new Error(result.message)
    if (runtimeForEvent(event) !== runtime || terminalNoteSync.accountKey() !== from.accountKey) {
      throw new Error('当前会话或登录账号已变化，请重新导入补充说明。')
    }
    if (result.value.revision !== from.revision) throw new Error('远程补充说明已有更新，请重新导入。')
    return runtime.applyTerminalNotes(text, owner, expectedText, result.value)
  })
  const deniedNotes = { ok: false as const, message: '当前会话不可用，请重新打开对话。' }
  ipcMain.handle(IpcChannels.terminalNotesUpload, (event, id, title, source: TerminalNotesOwner, text: string) => {
    const current = runtimeForEvent(event)?.currentNotes()
    if (!current) return deniedNotes
    if (!source || terminalNotesOwnerKey(current) !== terminalNotesOwnerKey(source) || current.text !== text) {
      return { ok: false, message: '来源项目、目录或说明已变化，请重新打开上传。' }
    }
    return terminalNoteSync.upload(current, id, title)
  })
  ipcMain.handle(IpcChannels.terminalNotesSyncRetry, (event, owner: TerminalNotesOwner) => {
    const current = runtimeForEvent(event)?.currentNotes()
    if (!current || !owner || terminalNotesOwnerKey(current) !== terminalNotesOwnerKey(owner)) return deniedNotes
    if (!current.accountLink) return { ok: false, message: '请登录此说明关联的 Web2Term 账号。' }
    return terminalNoteSync.sync(terminalNotesOwnerKey(current))
  })
  ipcMain.handle(IpcChannels.terminalNotesUnlink, (event, source: TerminalNotes) => {
    const current = runtimeForEvent(event)?.currentNotes()
    if (!current?.accountNoteId || !source || current.accountNoteId !== source.accountNoteId ||
      terminalNotesOwnerKey(current) !== terminalNotesOwnerKey(source)) return deniedNotes
    return terminalNoteSync.unlink(current)
  })
  ipcMain.handle(IpcChannels.terminalNotesRefresh, async (event, source: TerminalNotes, discardPending: boolean, previewed?: AccountTerminalNoteImport) => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !source?.accountNoteId) return deniedNotes
    if (previewed !== undefined && (!previewed || !previewed.accountKey || previewed.id !== source.accountNoteId ||
      !Number.isSafeInteger(previewed.revision) || previewed.revision < 0)) return deniedNotes
    const targetCurrent = (): boolean => {
      if (runtimeForEvent(event) !== runtime) return false
      if (previewed && terminalNoteSync.accountKey() !== previewed.accountKey) return false
      const current = runtime.currentNotes()
      return current.accountNoteId === source.accountNoteId && current.text === source.text
        && terminalNotesOwnerKey(current) === terminalNotesOwnerKey(source)
    }
    if (!targetCurrent()) return deniedNotes
    const result = await terminalNoteSync.refresh(runtime.currentNotes(), discardPending === true, targetCurrent, previewed?.revision)
    return result.ok ? { ok: true, value: runtime.currentNotes() } : result
  })
  ipcMain.handle(IpcChannels.terminalNotesAccountList, async (event, before) => {
    if (!runtimeForEvent(event)) return deniedNotes
    const accountKey = terminalNoteSync.accountKey()
    if (!accountKey) return { ok: false, message: '请登录 Web2Term 账号后再查看上传列表。' }
    const result = await accountTerminalNotes.list(before)
    if (!result.ok) return result
    if (terminalNoteSync.accountKey() !== accountKey) return { ok: false, message: '登录账号已变化，请重新打开上传列表。' }
    return { ok: true, value: { ...result.value, accountKey } }
  })
  ipcMain.handle(IpcChannels.terminalNotesAccountDelete, (event, id: string, accountKey: string) => {
    if (!runtimeForEvent(event)) return deniedNotes
    return terminalNoteSync.delete(id, accountKey)
  })
  ipcMain.handle(IpcChannels.terminalNotesAccountGet, async (event, id) => {
    if (!runtimeForEvent(event)) return deniedNotes
    const accountKey = terminalNoteSync.accountKey()
    if (!accountKey) return { ok: false, message: '请登录 Web2Term 账号后再导入。' }
    const result = await accountTerminalNotes.get(id)
    if (!result.ok) return result
    if (terminalNoteSync.accountKey() !== accountKey) return { ok: false, message: '登录账号已变化，请重新导入。' }
    return { ok: true, value: { ...result.value, accountKey } }
  })
  tool('listMysqlConnections', (runtime) => runtime.listMysqlConnections())
  tool('saveMysqlConnection', (runtime, draft) => runtime.saveMysqlConnection(draft))
  tool('listMysqlDatabases', (runtime, draft) => runtime.listMysqlDatabases(draft))
  tool('listMysqlTables', (runtime, draft, database) => runtime.listMysqlTables(draft, database))
  tool('queryMysqlTable', (runtime, draft, database, table) => runtime.queryMysqlTable(draft, database, table))
  tool('deleteMysqlTableRow', (runtime, draft, database, table, key) => runtime.deleteMysqlTableRow(draft, database, table, key))
  tool('updateMysqlTableCell', (runtime, draft, database, table, key, column, value) => runtime.updateMysqlTableCell(draft, database, table, key, column, value))
  tool('executeMysqlSql', (runtime, draft, database, sql) => runtime.executeMysqlSql(draft, database, sql))
  tool('createMysqlTable', (runtime, draft, database, sql) => runtime.createMysqlTable(draft, database, sql))
  tool('dropMysqlTable', (runtime, draft, database, table, type) => runtime.dropMysqlTable(draft, database, table, type))
  tool('getMysqlTableDdl', (runtime, draft, database, table) => runtime.getMysqlTableDdl(draft, database, table))
  tool('exportMysqlDatabaseDdl', (runtime, draft, database) => runtime.exportMysqlDatabaseDdl(draft, database))
  tool('removeMysqlConnection', (runtime, id) => runtime.removeMysqlConnection(id))
  tool('listRedisConnections', (runtime) => runtime.listRedisConnections())
  tool('saveRedisConnection', (runtime, draft) => runtime.saveRedisConnection(draft))
  tool('removeRedisConnection', (runtime, id) => runtime.removeRedisConnection(id))
  tool('testRedisConnection', (runtime, draft) => runtime.testRedisConnection(draft))
  tool('scanRedisKeys', (runtime, draft, cursor, search) => runtime.scanRedisKeys(draft, cursor, search))
  tool('readRedisKey', (runtime, draft, keyId, cursor) => runtime.readRedisKey(draft, keyId, cursor))

  ipcMain.handle(IpcChannels.sshGetState, (event): SshState => runtimeForEvent(event)?.ssh.getState() ?? { ...EMPTY_SSH_STATE })
  ipcMain.handle(IpcChannels.sshListHosts, (event): SshHost[] => runtimeForEvent(event)?.listSshHosts() ?? [])
  ipcMain.handle(IpcChannels.sshGetSavedPassword, (event, id: unknown): string | null => {
    if (typeof id !== 'string' || id === '') return null
    return runtimeForEvent(event)?.getSavedSshPassword(id) ?? null
  })
  ipcMain.handle(IpcChannels.sshRemoveHost, (event, id: string): SshHost[] => runtimeForEvent(event)?.removeSshHost(String(id ?? '')) ?? [])
  ipcMain.handle(IpcChannels.sshConnect, (event, draft: SshHostDraft): SshState => runtimeForEvent(event)?.connectSsh(draft) ?? { ...EMPTY_SSH_STATE })
  ipcMain.handle(IpcChannels.sshDisconnect, (event): SshState => runtimeForEvent(event)?.ssh.disconnect() ?? { ...EMPTY_SSH_STATE })
  ipcMain.handle(IpcChannels.sshDismiss, (event): SshState => runtimeForEvent(event)?.ssh.dismiss() ?? { ...EMPTY_SSH_STATE })
  ipcMain.handle(IpcChannels.sshMonitorRead, async (event, request: SshMonitorRequest): Promise<SshMonitorResult> => {
    const runtime = runtimeForEvent(event)
    if (!runtime || request?.sessionId !== runtime.id || typeof request.hostId !== 'string' ||
        typeof request.connectionId !== 'string' || typeof request.monitorId !== 'string' ||
        !/^[a-zA-Z0-9-]{1,80}$/.test(request.monitorId)) return { error: 'SSH 会话已变化，请重新打开任务管理器。' }
    try {
      const sample = await runtime.ssh.readMonitor(request)
      if (runtimeForEvent(event) !== runtime) return { error: 'SSH 会话已切换。' }
      const current = runtime.ssh.getState()
      if (current.status !== 'connected' || current.connectionId !== request.connectionId) {
        return { error: 'SSH 主机已断开或切换，请重新打开任务管理器。' }
      }
      return { sample }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '读取远程资源失败。' }
    }
  })
  ipcMain.on(IpcChannels.sshMonitorStop, (event, request: SshMonitorRequest) => {
    // A session switch unmounts the previous pane after currentSessionId changes.
    if (isManagerEvent(event) && typeof request?.sessionId === 'string' &&
        typeof request?.hostId === 'string' && typeof request?.connectionId === 'string' &&
        typeof request?.monitorId === 'string') {
      runtimes.get(request.sessionId)?.ssh.stopMonitor(request)
    }
  })
  ipcMain.handle(IpcChannels.sshListFiles, async (event, path: string): Promise<SshFileEntry[]> => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return []
    try {
      const dir = join(app.getPath('userData'), 'logs')
      mkdirSync(dir, { recursive: true })
      appendFileSync(join(dir, 'ssh-cwd-picker.log'), JSON.stringify({ time: new Date().toISOString(), event: 'list-files', path: String(path ?? '/') }) + '\n', 'utf8')
    } catch {
      /* Diagnostics must never interrupt directory listing. */
    }
    return runtime.ssh.listFiles(String(path ?? '/'))
  })
  ipcMain.handle(IpcChannels.sshTextFileRead, (event, target: SshTextFileTarget) => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !validSshTextFileTarget(target) || runtime.id !== target.sessionId) throw new Error('原 SSH 工作区已变化，请返回原工作区打开文件。')
    return runtime.ssh.readTextFile(target)
  })
  ipcMain.handle(IpcChannels.sshTextFileSave, (event, request: SshTextFileSaveRequest) => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !validSshTextFileTarget(request) || runtime.id !== request.sessionId) throw new Error('原 SSH 工作区已变化，修改尚未保存。')
    return runtime.ssh.saveTextFile(request)
  })
  ipcMain.on(IpcChannels.sshCwdDebugLog, (_event, message: string): void => {
    try {
      const dir = join(app.getPath('userData'), 'logs')
      mkdirSync(dir, { recursive: true })
      appendFileSync(join(dir, 'ssh-cwd-picker.log'), String(message ?? '') + '\n', 'utf8')
    } catch {
      /* Diagnostics must never interrupt the picker. */
    }
  })
  ipcMain.handle(IpcChannels.sshDownloadFile, async (event, remotePath: string, expectedHostId?: string): Promise<boolean> => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return false
    const source = String(remotePath ?? '').trim()
    if (source === '') return false
    const hostId = expectedHostId ?? runtime.ssh.getState().hostId
    const verifyHost = (): void => {
      const state = runtime.ssh.getState()
      if (state.status !== 'connected' || !hostId || state.hostId !== hostId) throw new Error('原 SSH 主机已断开或切换，请重新下载。')
    }
    verifyHost()
    const window = runtime.window
    const options = { title: '保存 SSH 文件', defaultPath: posix.basename(source) || 'download' }
    const result = window && !window.isDestroyed()
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return false
    verifyHost()
    runtime.ssh.downloadFile(source, result.filePath)
    return true
  })
  ipcMain.handle(IpcChannels.sshPdfPreview, (event, request: SshPdfPreviewRequest) => {
    const runtime = runtimeForEvent(event)
    if (!runtime) throw new Error('当前 SSH 会话不可用。')
    return runtime.ssh.previewPdf(request)
  })
  ipcMain.handle(IpcChannels.sshPdfPreviewCancel, (event, requestId: string): void => {
    if (typeof requestId === 'string') runtimeForEvent(event)?.ssh.cancelPdfPreview(requestId)
  })
  ipcMain.handle(IpcChannels.sshDownloadsGet, (event): SshDownloadTask[] =>
    runtimeForEvent(event)?.ssh.getDownloads() ?? [])
  ipcMain.handle(IpcChannels.sshDownloadCancel, (event, id: string): boolean =>
    runtimeForEvent(event)?.ssh.cancelDownload(String(id ?? '')) ?? false)

  ipcMain.handle(IpcChannels.sshUploadFiles, async (event): Promise<SshState> => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return { ...EMPTY_SSH_STATE }
    const window = runtime.window
    const result = window && !window.isDestroyed()
      ? await dialog.showOpenDialog(window, {
          properties: ['openFile', 'multiSelections'],
          title: '选择要上传到 SSH 的文件'
        })
      : await dialog.showOpenDialog({
          properties: ['openFile', 'multiSelections'],
          title: '选择要上传到 SSH 的文件'
        })
    if (result.canceled || result.filePaths.length === 0) return runtime.ssh.getState()
    return runtime.ssh.uploadFiles(result.filePaths)
  })
  ipcMain.handle(IpcChannels.sshUploadsGet, (event): SshUploadTask[] =>
    runtimeForEvent(event)?.ssh.getUploads() ?? [])
  ipcMain.handle(IpcChannels.sshUploadCancel, (event, id: string): boolean =>
    runtimeForEvent(event)?.ssh.cancelUpload(String(id ?? '')) ?? false)
  ipcMain.handle(IpcChannels.sshInput, async (event, text: string): Promise<SshState> => {
    const runtime = runtimeForEvent(event)
    if (!runtime) return { ...EMPTY_SSH_STATE }
    await runtime.ssh.write(String(text ?? ''))
    return runtime.ssh.getState()
  })

  ipcMain.handle(IpcChannels.computerUseGetCapability, (event) => {
    if (!isManagerEvent(event) || event.senderFrame !== event.sender.mainFrame) throw new Error('当前页面无法读取桌面能力配置。')
    return runtimeForEvent(event)?.getComputerUseCapability() ?? resolveComputerUseCapability(settings, {
      sessionId: null, platformId: '', hostPlatform: process.platform, hostArch: process.arch, connection: 'none'
    })
  })
  ipcMain.handle(IpcChannels.conversationToolsGet, (event, owner) => {
    const runtime = runtimeForEvent(event)
    if (!runtime || !owner) throw new Error('当前对话不可用，请重新打开工具设置。')
    return runtime.getConversationTools(owner)
  })
  ipcMain.handle(IpcChannels.conversationToolsUpdate, (event, request) => {
    const runtime = runtimeForEvent(event)
    if (!runtime) throw new Error('当前对话不可用，工具设置未保存。')
    const state = runtime.updateConversationTools(request)
    for (const other of runtimes.values()) if (other !== runtime) other.refreshComputerUseCapabilities(request)
    return state
  })
  const requireEmergencyStopClient = (event: IpcMainInvokeEvent): void => {
    if (!isManagerEvent(event) || event.senderFrame !== event.sender.mainFrame) throw new Error('只有客户端主界面可以操作全局急停。')
  }
  ipcMain.handle(IpcChannels.emergencyStopGet, event => { requireEmergencyStopClient(event); return emergencyStop.getState() })
  ipcMain.handle(IpcChannels.emergencyStopTrigger, event => { requireEmergencyStopClient(event); return emergencyStop.trigger('button') })
  ipcMain.handle(IpcChannels.emergencyStopReset, event => { requireEmergencyStopClient(event); return emergencyStop.reset() })
  ipcMain.handle(IpcChannels.autonomousTaskGet, (event) => {
    if (!isManagerEvent(event) || event.senderFrame !== event.sender.mainFrame) throw new Error('当前页面无法读取 computer use 任务上下文。')
    return runtimeForEvent(event)?.getAutonomousTask() ?? null
  })
  const requireTaskPresentationClient = (event: IpcMainInvokeEvent): void => {
    if (!isManagerEvent(event) || event.senderFrame !== event.sender.mainFrame) throw new Error('只有客户端主界面可以查看任务进度与产物。')
  }
  ipcMain.handle(IpcChannels.taskActivityGet, (event, request) => {
    requireTaskPresentationClient(event)
    return runtimeForEvent(event)?.getTaskActivity(request) ?? null
  })
  ipcMain.handle(IpcChannels.taskObservationImageGet, (event, request) => {
    requireTaskPresentationClient(event)
    return runtimeForEvent(event)?.getTaskObservationImage(request) ?? null
  })
  ipcMain.handle(IpcChannels.taskArtifactReveal, (event, request) => {
    requireTaskPresentationClient(event)
    return runtimeForEvent(event)?.revealTaskArtifact(request) ?? '原会话已关闭。'
  })
  ipcMain.handle(IpcChannels.autonomousTaskResume, (event, request) => {
    if (!isManagerEvent(event) || event.senderFrame !== event.sender.mainFrame) throw new Error('当前页面无法恢复 computer use 任务。')
    return runtimeForEvent(event)?.resumeAutonomousTask(request) ?? '原会话已关闭。'
  })
  ipcMain.handle(IpcChannels.autonomousTaskQuestionReopen, (event, request) => runtimeForEvent(event)?.reopenTaskQuestion(request) ?? '原会话已关闭。')
  const requireQqMailClient = (event: IpcMainInvokeEvent): QqMailService => {
    if (!isManagerEvent(event) || !qqMail) throw new Error('只有客户端设置界面可以操作 QQ 邮箱配置。')
    return qqMail
  }
  const updateQqMail = (event: IpcMainInvokeEvent, change: (service: QqMailService) => QqMailResult): QqMailResult => {
    const result = change(requireQqMailClient(event))
    if (result.ok) for (const runtime of runtimes.values()) runtime.mailSettingsChanged()
    return result
  }
  ipcMain.handle(IpcChannels.qqMailGet, event => requireQqMailClient(event).getSettings())
  ipcMain.handle(IpcChannels.qqMailSave, (event, draft: QqMailSettingsDraft) => updateQqMail(event, service => service.save(draft)))
  ipcMain.handle(IpcChannels.qqMailClear, event => updateQqMail(event, service => service.clear()))
  ipcMain.handle(IpcChannels.qqMailVerify, (event, draft: QqMailSettingsDraft) => requireQqMailClient(event).verify(draft))
  ipcMain.handle(IpcChannels.qqMailRecipientSave, (event, recipientEmail: unknown) => updateQqMail(event, service => service.saveRecipient(recipientEmail)))
  ipcMain.handle(IpcChannels.qqMailRecipientClear, event => updateQqMail(event, service => service.clearRecipient()))
  ipcMain.handle(IpcChannels.settingsGet, (event): AppSettings => isManagerEvent(event) ? appSettingsSnapshot() : { ...DEFAULT_COMPUTER_USE_PREFERENCES, appearance: DEFAULT_APPEARANCE, theme: 'light', backendUrl: '', forceDefaultBackendUrl: true, softwareProxy: '', embedProxy: {}, sshProxy: '', updateProxy: '', userAvatarDataUrl: '', userAvatarSourceDataUrl: '', userAvatarPositionX: 50, userAvatarPositionY: 50, userAvatarScale: 1, defaultPlatformId: DEFAULT_PLATFORM_ID, defaultChatView: DEFAULT_CHAT_VIEW, loadAllSessionPagesOnStartup: false })
  ipcMain.handle(IpcChannels.themeBackgroundMenu, (event, palette: unknown, anchor?: { x: number; y: number }): boolean | Promise<boolean> => {
    if (!isManagerEvent(event) || !managerWindow || palette !== windowAppearance().palette ||
      !anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) return false
    const window = managerWindow
    return new Promise(resolve => {
      const menu = Menu.buildFromTemplate([{ label: '设为当前主题背景', click: () => resolve(true) }])
      menu.popup({ window, x: Math.round(anchor.x), y: Math.round(anchor.y), callback: () => resolve(false) })
    })
  })
  ipcMain.handle(IpcChannels.themeBackgroundHistoryList, (event, palette: unknown): ThemeBackgroundHistoryItem[] => {
    if (!isManagerEvent(event) || event.senderFrame !== event.sender.mainFrame || !store || !isPalette(palette)) return []
    return readThemeBackgroundHistory(store, palette)
  })
  ipcMain.handle(IpcChannels.themeBackgroundHistoryRemove, (event, palette: unknown, id: unknown): ThemeBackgroundHistoryItem[] => {
    if (!isManagerEvent(event) || event.senderFrame !== event.sender.mainFrame || !store || !isPalette(palette)) return []
    if (typeof id === 'string' && id.trim().length > 0 && id.length <= 128) {
      store.removeThemeBackgroundHistory(palette, id)
    }
    return readThemeBackgroundHistory(store, palette)
  })
  ipcMain.handle(IpcChannels.themeBackgroundFolderOpen, async (event): Promise<void> => {
    if (!isManagerEvent(event) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('主题背景目录仅供主窗口访问。')
    }
    mkdirSync(themeBackgroundDirectory, { recursive: true })
    const failure = await shell.openPath(themeBackgroundDirectory)
    if (failure) throw new Error(failure)
  })
  const deniedReleaseNotes = { ok: false as const, source: '', message: '更新说明仅供主窗口访问。' }
  ipcMain.handle(IpcChannels.releaseNotesList, (event, request) => isManagerEvent(event) ? releaseNotes.list(request) : deniedReleaseNotes)
  ipcMain.handle(IpcChannels.releaseNotesDetail, (event, request) => isManagerEvent(event) ? releaseNotes.detail(request) : deniedReleaseNotes)
  ipcMain.handle(IpcChannels.releaseNotesRead, (event, request) => isManagerEvent(event) ? releaseNotes.markRead(request) : deniedReleaseNotes)
  ipcMain.handle(IpcChannels.releaseNotesReadAll, (event, request) => isManagerEvent(event) ? releaseNotes.markAllRead(request) : deniedReleaseNotes)
  const deniedDeepSeekModel = { ok: false as const, source: '', message: '模型配置仅供主窗口访问。' }
  ipcMain.handle(IpcChannels.deepseekModelGet, (event, force) => isManagerEvent(event) ? deepSeekModel.get(Boolean(force)) : deniedDeepSeekModel)
  const deniedFeedback = { ok: false as const, message: '反馈仅供主窗口使用。' }
  ipcMain.on(IpcChannels.feedbackUploadCancel, (event, uploadId: unknown) => {
    if (isManagerEvent(event) && typeof uploadId === 'string') feedback.cancelUpload(uploadId)
  })
  ipcMain.handle(IpcChannels.feedbackUpload, (event, file: unknown) => {
    if (!isManagerEvent(event)) return deniedFeedback
    return feedback.upload(file, softwareUploadWithProgress, progress => {
      if (!event.sender.isDestroyed()) event.sender.send(IpcChannels.feedbackUploadProgress, progress)
    })
  })
  ipcMain.handle(IpcChannels.feedbackSubmit, (event, draft: unknown) => isManagerEvent(event) ? feedback.submit(draft) : deniedFeedback)
  ipcMain.handle(IpcChannels.feedbackList, (event, request) => isManagerEvent(event) ? feedback.list(request) : deniedFeedback)
  const deniedChat = { ok: false as const, message: '群聊接口仅供群聊窗口使用。' }
  const emptyBadge = { unreadCount: 0, unreadMentionCount: 0, onlineUsers: 0, connectionStatus: 'disconnected' as const }
  ipcMain.handle(IpcChannels.communityChatOpen, (event) => {
    if (!isManagerEvent(event)) return
    openCommunityChatWindow()
  })
  ipcMain.handle(IpcChannels.communityChatBadge, (event) =>
    isManagerEvent(event) || isCommunityChatEvent(event) ? communityChat?.getBadgeState() ?? emptyBadge : emptyBadge)
  ipcMain.handle(IpcChannels.communityChatRoom, (event) =>
    isCommunityChatEvent(event) || isManagerEvent(event) ? communityChat?.getRoomOverview() ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatMembers, (event, query) =>
    isCommunityChatEvent(event) ? communityChat?.listMembers(query) ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatMessages, (event, query) =>
    isCommunityChatEvent(event) ? communityChat?.listMessages(query) ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatSync, (event, query) =>
    isCommunityChatEvent(event) ? communityChat?.syncMessages(query) ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatUpload, (event, files) =>
    isCommunityChatEvent(event) ? communityChat?.uploadAttachments(files) ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatSend, (event, draft) =>
    isCommunityChatEvent(event) ? communityChat?.sendMessage(draft) ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatDelete, (event, request) =>
    isCommunityChatEvent(event) ? communityChat?.deleteMessage(request) ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatRestore, (event, messageId) =>
    isCommunityChatEvent(event) ? communityChat?.restoreMessage(messageId) ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatRead, (event, lastReadMessageId) =>
    isCommunityChatEvent(event) ? communityChat?.markRead(lastReadMessageId) ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatStickerCategories, (event) =>
    isCommunityChatEvent(event) ? communityStickers?.getCategories() ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatStickerList, (event, query) =>
    isCommunityChatEvent(event) ? communityStickers?.listStickers(query) ?? deniedChat : deniedChat)
  ipcMain.handle(IpcChannels.communityChatStickerRefresh, (event) =>
    isCommunityChatEvent(event) ? communityStickers?.refresh() ?? deniedChat : deniedChat)
  const deniedAdmin = { ok: false as const, message: '管理接口仅供管理后台窗口使用。' }
  ipcMain.handle(IpcChannels.backendAuthRefresh, async (event) => {
    const signedOut = { backendUrl: '', status: 'signed-out' as const, user: null, expiresAt: null }
    if ((!isManagerEvent(event) && !isCommunityChatEvent(event)) || !backendAuth) return signedOut
    return backendAuth.refreshProfile()
  })
  ipcMain.handle(IpcChannels.adminOpen, async (event): Promise<boolean> => {
    if (!isManagerEvent(event) || !backendAuth) return false
    // UI gate only; every admin request is authorised again by the backend.
    const state = await backendAuth.refreshProfile()
    if (state.status !== 'signed-in' || state.user?.role !== 'ADMIN') return false
    openAdminWindow()
    return true
  })
  ipcMain.handle(IpcChannels.adminAccount, async (event) => {
    if (!isAdminEvent(event) || !backendAuth) return null
    const state = await backendAuth.refreshProfile()
    return state.status === 'signed-in' && state.user ? { email: state.user.email, nickname: state.user.nickname, backendUrl: state.backendUrl } : null
  })
  ipcMain.handle(IpcChannels.adminFeedbackList, (event, query) => isAdminEvent(event) ? admin.listFeedback(query) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminFeedbackGet, (event, id) => isAdminEvent(event) ? admin.getFeedback(id) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminFeedbackUpdate, (event, patch) => isAdminEvent(event) ? admin.updateFeedback(patch) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminReleaseNotesList, (event, query) => isAdminEvent(event) ? admin.listReleaseNotes(query) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminReleaseNoteGet, (event, id) => isAdminEvent(event) ? admin.getReleaseNote(id) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminReleaseNoteCreate, (event, input) => isAdminEvent(event) ? admin.createReleaseNote(input) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminReleaseNoteUpdate, (event, input) => isAdminEvent(event) ? admin.updateReleaseNote(input) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminReleaseNoteDelete, (event, id) => isAdminEvent(event) ? admin.deleteReleaseNote(id) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminUsersList, (event, query) => isAdminEvent(event) ? admin.listUsers(query) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminUserGet, (event, publicId) => isAdminEvent(event) ? admin.getUser(publicId) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminUserUpdate, (event, patch) => isAdminEvent(event) ? admin.updateUser(patch) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminUserRevoke, (event, publicId) => isAdminEvent(event) ? admin.revokeUserSessions(publicId) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminStats, (event) => isAdminEvent(event) ? admin.getStats() : deniedAdmin)
  ipcMain.handle(IpcChannels.adminMachinesList, (event, query) => isAdminEvent(event) ? admin.listMachines(query) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminOnlineMachinesList, (event, query) => isAdminEvent(event) ? admin.listOnlineMachines(query) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminOnlineMachinesUniqueDevices, (event, query) => isAdminEvent(event) ? admin.countOnlineUniqueDevices(query) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminOnlineMachineGet, (event, id) => isAdminEvent(event) ? admin.getOnlineMachineSnapshot(id) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminOnlineMachineSnapshot, (event) => isAdminEvent(event) ? admin.createOnlineMachineSnapshot() : deniedAdmin)
  ipcMain.handle(IpcChannels.adminOnlineMachineDelete, (event, id) => isAdminEvent(event) ? admin.deleteOnlineMachineSnapshot(id) : deniedAdmin)
  ipcMain.handle(IpcChannels.adminDeepSeekModelGet, (event) => isAdminEvent(event) ? admin.getDeepSeekModel() : deniedAdmin)
  ipcMain.handle(IpcChannels.adminDeepSeekModelUpdate, (event, input) => isAdminEvent(event) ? admin.updateDeepSeekModel(input) : deniedAdmin)
  ipcMain.handle(IpcChannels.settingsUpdate, async (event, patch: AppSettingsPatch): Promise<AppSettings> => {
    if (!isManagerEvent(event) || event.senderFrame !== event.sender.mainFrame || !store) return { ...settings }
    // Validate before applying any setting so an invalid URL cannot partly save a patch.
    if (patch?.appearance !== undefined && !isAppearance(patch.appearance)) throw new Error('无效的外观设置。')
    if (patch?.themeBackground !== undefined && !isThemeBackground(patch.themeBackground)) throw new Error('无效的主题背景图片。')
    let background = patch?.themeBackground
    if (patch?.themeBackgroundImport !== undefined) {
      const input = patch.themeBackgroundImport
      if (background || !isPalette(input?.palette) || !(input.bytes instanceof Uint8Array)) throw new Error('无效的主题背景图片。')
      background = { palette: input.palette, fileName: writeThemeBackgroundFile(themeBackgroundDirectory, input.bytes) }
    }
    if (background?.fileName && !existsSync(join(themeBackgroundDirectory, background.fileName))) throw new Error('主题背景文件已丢失。')
    const computerUsePatch = parseComputerUsePreferencesPatch(patch)
    const backendPatch = { backendUrl: patch?.backendUrl, forceDefaultBackendUrl: patch?.forceDefaultBackendUrl }
    const backendPlan = resolveBackendSettingsPatch(store, backendPatch)
    const softwareProxy = patch?.softwareProxy === undefined ? settings.softwareProxy : normalizeSoftwareProxy(patch.softwareProxy)
    const sshProxy = typeof patch?.sshProxy === 'string' ? normalizeConnectionProxy(patch.sshProxy, 'ssh') : undefined
    const updateProxy = typeof patch?.updateProxy === 'string' ? normalizeConnectionProxy(patch.updateProxy, 'chromium') : undefined
    const pageProxyChanges: Record<string, string> = {}
    if (patch?.embedProxy && typeof patch.embedProxy === 'object') {
      for (const platform of CHAT_PLATFORMS) {
        const raw = patch.embedProxy[platform.id]
        if (typeof raw !== 'string') continue
        const proxy = normalizeConnectionProxy(raw, 'chromium')
        if ((settings.embedProxy[platform.id] ?? '') !== proxy || settings.proxyFailures?.[platform.id]) pageProxyChanges[platform.id] = proxy
      }
      if (Object.keys(pageProxyChanges).length && [...runtimes.values()].some(runtime => runtime.hasModelPageWork())) {
        throw new Error(MODEL_PROXY_TASK_MESSAGE)
      }
    }
    if (softwareProxy !== settings.softwareProxy) {
      await applySoftwareProxy(softwareProxy)
      store.setSetting(SETTING_SOFTWARE_PROXY, softwareProxy)
      settings = { ...settings, softwareProxy }
      desktopPresence?.reconnect()
      communityChat?.reconnect()
      invalidateReleaseNotes()
    }
    const nextAppearance = patch?.appearance ?? (patch?.theme === 'light' || patch?.theme === 'dark'
      ? { ...settings.appearance, palette: defaultPalette(patch.theme) } : undefined)
    if (nextAppearance) {
      const { palette, transparency, largeText } = nextAppearance
      const appearance = { palette, transparency, largeText }
      const previousTheme = settings.theme
      const previousSource = nativeTheme.themeSource
      const theme = resolveTheme(appearance)
      try {
        store.setSettings({ [SETTING_THEME]: theme, 'appearance.palette': palette,
          'appearance.transparency': String(transparency), 'appearance.reduceTransparency': transparency === 0 ? '1' : '0',
          'appearance.largeText': largeText ? '1' : '0' })
      } catch (error) {
        nativeTheme.themeSource = previousSource
        throw error
      }
      settings = { ...settings, theme, appearance }
      if (theme !== previousTheme) applyAppTheme(theme)
      else if (palette !== 'system' && nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme
      syncAuxiliaryAppearance()
    }
    if (background) {
      const { palette, fileName } = background
      if (fileName) {
        store.setThemeBackground(themeBackgroundSettingKey(palette), palette, fileName, Date.now(), MAX_THEME_BACKGROUND_HISTORY)
      } else {
        store.setSetting(themeBackgroundSettingKey(palette), '')
      }
    }
    if (Object.keys(pageProxyChanges).length) {
      const next = { ...settings.embedProxy, ...pageProxyChanges }
      await applyEmbedProxy(next, pageProxyChanges)
      for (const [platformId, proxy] of Object.entries(pageProxyChanges)) store.setSetting(embedProxyKey(platformId), proxy)
      settings = { ...settings, embedProxy: next }
      if (!Object.keys(pageProxyChanges).some(id => settings.proxyFailures?.[id])) {
        for (const runtime of runtimes.values()) runtime.reloadLoadedPage()
      }
    }
    if (sshProxy !== undefined) {
      settings = { ...settings, sshProxy }
      store.setSetting(SETTING_SSH_PROXY, sshProxy)
    }
    if (updateProxy !== undefined) {
      settings = { ...settings, updateProxy }
      store.setSetting(SETTING_UPDATE_PROXY, updateProxy)
      recordProxyResult('updateProxy', await applyUpdateProxy(updateProxy))
    }
    // Only a known platform id is stored; anything else keeps the current choice.
    const defaultPlatform = typeof patch?.defaultPlatformId === 'string' ? platformById(patch.defaultPlatformId) : null
    if (defaultPlatform) {
      settings = { ...settings, defaultPlatformId: defaultPlatform.id }
      store.setSetting(SETTING_DEFAULT_PLATFORM, defaultPlatform.id)
    }
    if (patch?.defaultChatView === 'original' || patch?.defaultChatView === 'local' || patch?.defaultChatView === 'focus') {
      settings = { ...settings, defaultChatView: patch.defaultChatView }
      store.setSetting(SETTING_DEFAULT_CHAT_VIEW, patch.defaultChatView)
    }
    if (typeof patch?.loadAllSessionPagesOnStartup === 'boolean') {
      settings = { ...settings, loadAllSessionPagesOnStartup: patch.loadAllSessionPagesOnStartup }
      store.setSetting(SETTING_LOAD_ALL_SESSION_PAGES, patch.loadAllSessionPagesOnStartup ? '1' : '0')
    }
    if (typeof patch?.userAvatarDataUrl === 'string') {
      settings = { ...settings, userAvatarDataUrl: patch.userAvatarDataUrl }
      store.setSetting(SETTING_USER_AVATAR, patch.userAvatarDataUrl)
    }
    if (typeof patch?.userAvatarSourceDataUrl === 'string') {
      settings = { ...settings, userAvatarSourceDataUrl: patch.userAvatarSourceDataUrl }
      store.setSetting(SETTING_USER_AVATAR_SOURCE, patch.userAvatarSourceDataUrl)
    }
    if (typeof patch?.userAvatarPositionX === 'number' && Number.isFinite(patch.userAvatarPositionX)) {
      const value = Math.max(0, Math.min(100, patch.userAvatarPositionX))
      settings = { ...settings, userAvatarPositionX: value }
      store.setSetting(SETTING_USER_AVATAR_POSITION_X, String(value))
    }
    if (typeof patch?.userAvatarPositionY === 'number' && Number.isFinite(patch.userAvatarPositionY)) {
      const value = Math.max(0, Math.min(100, patch.userAvatarPositionY))
      settings = { ...settings, userAvatarPositionY: value }
      store.setSetting(SETTING_USER_AVATAR_POSITION_Y, String(value))
    }
    if (typeof patch?.userAvatarScale === 'number' && Number.isFinite(patch.userAvatarScale)) {
      const value = Math.max(1, Math.min(4, patch.userAvatarScale))
      settings = { ...settings, userAvatarScale: value }
      store.setSetting(SETTING_USER_AVATAR_SCALE, String(value))
    }
    if (patch?.backendUrl !== undefined || patch?.forceDefaultBackendUrl !== undefined) {
      const next = backendAuth ? backendAuth.updateBackendSettings(backendPlan) : saveBackendSettings(store, backendPlan)
      settings = { ...settings, forceDefaultBackendUrl: next.forceDefaultBackendUrl }
      setBackendUrlState(next.backendUrl)
    }
    if (Object.keys(computerUsePatch).length) {
      saveComputerUsePreferences(store, computerUsePatch)
      settings = { ...settings, ...computerUsePatch }
      for (const runtime of runtimes.values()) runtime.refreshComputerUseCapabilities()
    }
    return appSettingsSnapshot()
  })

  // Account data and requests are available only to the desktop's main frame.
  const canUseBackendAuth = (event: IpcMainInvokeEvent): boolean => isManagerEvent(event) && event.senderFrame === event.sender.mainFrame
  ipcMain.handle(WINDOWS_AGENT_GET, event => canUseBackendAuth(event) ? windowsAgent?.getState() ?? EMPTY_WINDOWS_AGENT : EMPTY_WINDOWS_AGENT)
  ipcMain.handle(WINDOWS_AGENT_SET_ENABLED, (event, enabled: unknown) =>
    canUseBackendAuth(event) && typeof enabled === 'boolean' ? windowsAgent?.setEnabled(enabled) ?? EMPTY_WINDOWS_AGENT : EMPTY_WINDOWS_AGENT)
  const canUseChatAuth = (event: IpcMainInvokeEvent): boolean => canUseBackendAuth(event) || isCommunityChatEvent(event)
  ipcMain.handle(IpcChannels.backendAuthGet, (event) => {
    if (!canUseChatAuth(event) || !backendAuth) return { backendUrl: '', status: 'signed-out', user: null, expiresAt: null }
    return backendAuth.getState()
  })
  ipcMain.handle(IpcChannels.backendAuthLogout, (event) => {
    if (!canUseBackendAuth(event) || !backendAuth) throw new Error('请在 Web2Term 主窗口退出登录。')
    return backendAuth.logout()
  })
  ipcMain.handle(IpcChannels.backendLoginCode, (event, draft: BackendLoginCodeDraft) => {
    if (!canUseChatAuth(event) || !backendAuth) return { ok: false, message: '当前窗口无法发起后端登录。', logPath: null }
    return backendAuth.sendCode(draft)
  })
  ipcMain.handle(IpcChannels.backendLogin, (event, draft: BackendLoginDraft) => {
    if (!canUseChatAuth(event) || !backendAuth) return { ok: false, message: '当前窗口无法发起后端登录。', logPath: null }
    return backendAuth.login(draft)
  })
  ipcMain.handle(IpcChannels.backendProfileUpdate, (event, patch) => {
    if (!canUseChatAuth(event) || !backendAuth) return { ok: false, message: '当前窗口无法修改账号资料。', logPath: null }
    return backendAuth.updateProfile(patch)
  })
  ipcMain.handle(IpcChannels.backendAvatarUpload, (event, draft) => {
    if (!canUseChatAuth(event) || !backendAuth) return { ok: false, message: '当前窗口无法上传头像。', logPath: null }
    return backendAuth.uploadAvatar(draft, progress => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(IpcChannels.backendAvatarUploadProgress, progress)
      }
    })
  })
  ipcMain.handle(IpcChannels.web2termGetState, (event) =>
    canUseBackendAuth(event) ? web2termConnection?.getState() ?? EMPTY_WEB2TERM_CONNECTION : EMPTY_WEB2TERM_CONNECTION)
  ipcMain.handle(IpcChannels.web2termListDevices, (event) =>
    canUseBackendAuth(event) && backendAuth ? backendAuth.listDevices() : { ok: false, message: '当前窗口无法查询设备。', logPath: null })
  ipcMain.handle(IpcChannels.web2termRenameDevice, async (event, draft) => {
    if (!canUseBackendAuth(event) || !backendAuth) return { ok: false, message: '当前窗口无法修改设备名称。', logPath: null }
    const result = await backendAuth.renameDevice(draft)
    if (result.ok) {
      const auth = backendAuth.getState()
      // Only display metadata changes. Device PTYs and tasks keep running.
      for (const runtime of runtimes.values()) {
        runtime.mountedTerminals.syncWeb2termDeviceName(result.value.deviceId, result.value.deviceName, auth.backendUrl, auth.user?.publicId)
        const binding = runtime.web2term?.binding
        if (!binding || binding.agentId !== result.value.deviceId || binding.backendUrl !== auth.backendUrl || binding.userId !== auth.user?.publicId) continue
        binding.deviceName = result.value.deviceName
        runtime.runner.refreshTerminal()
        try { persistManagedSession(runtime) }
        catch { console.warn('web2term: updated device name could not be cached for a workspace') }
      }
      try { web2termConnection?.updateDeviceName(result.value.deviceId, result.value.deviceName) }
      catch { console.warn('web2term: updated device name could not be cached for the connection') }
      broadcastManagedSessions()
    }
    return result
  })
  ipcMain.handle(IpcChannels.web2termDisconnectDevice, async (event, deviceId) => {
    if (!canUseBackendAuth(event) || !backendAuth) return { ok: false, message: '当前窗口无法断开设备连接。', logPath: null }
    const result = await backendAuth.disconnectDevice(deviceId)
    if (result.ok && result.value.disconnected && web2termConnection) {
      const auth = backendAuth.getState()
      const state = web2termConnection.getState()
      if ((state.status === 'connecting' || state.status === 'connected') &&
          state.agentId === result.value.deviceId &&
          state.auth.backendUrl === auth.backendUrl &&
          state.auth.user?.publicId === auth.user?.publicId) {
        web2termConnection.disconnect()
      }
    }
    return result
  })
  ipcMain.handle(IpcChannels.web2termConnect, (event, draft) =>
    canUseBackendAuth(event) ? web2termConnection?.connect(draft) ?? EMPTY_WEB2TERM_CONNECTION : EMPTY_WEB2TERM_CONNECTION)
  ipcMain.handle(IpcChannels.web2termDisconnect, (event) =>
    canUseBackendAuth(event) ? web2termConnection?.disconnect() ?? EMPTY_WEB2TERM_CONNECTION : EMPTY_WEB2TERM_CONNECTION)
  ipcMain.handle(IpcChannels.web2termClose, (event) => {
    if (!canUseBackendAuth(event)) return EMPTY_WEB2TERM_CONNECTION
    const state = web2termConnection?.close() ?? EMPTY_WEB2TERM_CONNECTION
    return state
  })
  const terminalDenied = { ok: false, message: '当前窗口无法操作设备终端。', sessionId: null }
  ipcMain.handle(IpcChannels.web2termTerminalsGet, (event) =>
    canUseBackendAuth(event) ? web2termConnection?.terminals.getState() ?? EMPTY_WEB2TERM_TERMINALS : EMPTY_WEB2TERM_TERMINALS)
  ipcMain.handle(IpcChannels.web2termTerminalBuffer, (event, sessionId) =>
    canUseBackendAuth(event) ? web2termConnection?.terminals.getBuffer(sessionId) ?? null : null)
  ipcMain.handle(IpcChannels.web2termTerminalOpen, (event, size) =>
    canUseBackendAuth(event) ? web2termConnection?.terminals.open(size) ?? terminalDenied : terminalDenied)
  ipcMain.handle(IpcChannels.web2termTerminalClose, (event, sessionId) =>
    canUseBackendAuth(event) ? web2termConnection?.terminals.close(sessionId) ?? terminalDenied : terminalDenied)
  ipcMain.handle(IpcChannels.web2termTerminalInput, (event, sessionId, data) =>
    canUseBackendAuth(event) ? web2termConnection?.terminals.input(sessionId, data) ?? terminalDenied : terminalDenied)
  ipcMain.handle(IpcChannels.web2termTerminalResize, (event, sessionId, size) =>
    canUseBackendAuth(event) ? web2termConnection?.terminals.resize(sessionId, size) ?? terminalDenied : terminalDenied)
  ipcMain.handle(IpcChannels.workspaceShowWeb2term, (event, options?: Web2termWorkspaceOptions): boolean =>
    canUseBackendAuth(event) ? showWeb2termWorkspace(options) : false)

  const requireUpdaterWindow = (event: IpcMainInvokeEvent): void => {
    if (!isManagerEvent(event)) throw new Error('只有应用主窗口可以操作更新。')
  }
  ipcMain.handle(IpcChannels.updateGetState, (event): UpdateStatus => { requireUpdaterWindow(event); return getUpdateStatus() })
  ipcMain.handle(IpcChannels.updateCheck, event => { requireUpdaterWindow(event); return checkForUpdates() })
  ipcMain.handle(IpcChannels.updateDownload, event => { requireUpdaterWindow(event); return downloadUpdate() })
  ipcMain.handle(IpcChannels.linuxAgentDownloadGet, (event): LinuxAgentDownloadState | null =>
    isManagerEvent(event) ? linuxAgentDownloader.getState() : null)
  ipcMain.handle(IpcChannels.linuxAgentDownloadStart, async (event): Promise<LinuxAgentDownloadState | null> => {
    if (!isManagerEvent(event)) return null
    if (linuxAgentDownloader.busy) return linuxAgentDownloader.getState()
    const options = { title: '保存 web2term Linux 工具', defaultPath: join(app.getPath('downloads'), LINUX_AGENT_FILE_NAME) }
    const result = managerWindow && !managerWindow.isDestroyed()
      ? await dialog.showSaveDialog(managerWindow, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return linuxAgentDownloader.getState()
    // Not awaited: progress arrives over linuxAgentDownloadChanged.
    void linuxAgentDownloader.download(result.filePath)
    return linuxAgentDownloader.getState()
  })
  ipcMain.handle(IpcChannels.linuxAgentDownloadReveal, (event): void => {
    const state = linuxAgentDownloader.getState()
    if (isManagerEvent(event) && state.phase === 'done' && state.path) shell.showItemInFolder(state.path)
  })
  ipcMain.handle(IpcChannels.updateInstall, async (event, unsaved: unknown): Promise<void> => {
    requireUpdaterWindow(event)
    if (portableWorkspace()) {
      if (unsaved === false && getUpdateStatus().phase === 'waiting') await restartForPortableUpdate()
      return
    }
    if (!await confirmRestart(unsaved !== false)) return
    installUpdate()
  })
  ipcMain.handle(IpcChannels.portableZipGet, event =>
    canDownloadPortableZip && isManagerEvent(event) ? portableZipDownloader.getState() : null)
  ipcMain.handle(IpcChannels.portableZipDownload, async event => {
    if (!canDownloadPortableZip || !isManagerEvent(event)) return
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return
    await portableZipDownloader.download(async fileName => {
      if (window.isDestroyed()) return
      const result = await dialog.showSaveDialog(window, {
        title: '保存 Windows 便携版 ZIP',
        defaultPath: join(app.getPath('downloads'), fileName),
        filters: [{ name: 'ZIP', extensions: ['zip'] }]
      })
      return result.canceled ? undefined : result.filePath
    })
  })
  ipcMain.handle(IpcChannels.portableZipReveal, event => {
    if (!canDownloadPortableZip || !isManagerEvent(event)) return
    const state = portableZipDownloader.getState()
    if (state.phase === 'done') shell.showItemInFolder(state.path)
  })
  ipcMain.handle(IpcChannels.diagnosticLogsExport, async (event): Promise<DiagnosticLogsExportResult> => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
    const options = { title: '导出诊断日志', defaultPath: join(app.getPath('downloads'), `web2term-logs-${app.getVersion()}-${stamp}.zip`),
      filters: [{ name: 'Zip', extensions: ['zip'] }] }
    const result = window && !window.isDestroyed() ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { status: 'cancelled' }
    try {
      const saved = await exportDiagnosticLogs(result.filePath)
      shell.showItemInFolder(result.filePath)
      return { status: 'saved', path: result.filePath, ...saved }
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  })
}

async function initializeApplication(): Promise<void> {
    for (const platform of CHAT_PLATFORMS) blockPlatformWebNotifications(platform)
    registerPdfAssetHandler()
    protocol.handle(THEME_BACKGROUND_SCHEME, request => serveThemeBackground(themeBackgroundDirectory, request))
    if (!portableWorkspace()) await registerDesktopNotifications(await registerNotificationSound())
    if (quitting) return

    if (appLogFile) {
      console.info(`[app] logging this run to ${appLogFile}`)
      console.info(`[app] sessions are restored below; each prints its platform and url`)
    }
    if (netLogFile) {
      console.info(`[app] network log (tens of MB) → ${netLogFile}`)
      console.info('[app] analyse it with: node tools/diag/analyse-net-log.mjs "<that file>"')
    }
    /*
     * Say it out loud. A resolver rule that fails to apply is invisible — the only symptom is
     * the log noise coming back — so the run states which hosts it silenced, and why.
     */
    if (unresolvableHosts.length > 0) {
      console.info(
        `[app] not resolving (IPv6-only, unreachable from here): ${unresolvableHosts.join(', ')}`
      )
    }

    const portable = portableWorkspace()
    const conversationStore = new ConversationStore(join(workspacePath(), 'conversations.db'), portable)
    try { migrateThemeBackgroundHistory(conversationStore) }
    catch (error) { console.error('[theme-backgrounds] Migration failed, existing records were kept.', error) }
    store = conversationStore
    if (portable) markPortableWorkspaceInitialized(portable)
    for (const { platformId, accountId } of conversationStore.deletedPlatformAccounts()) {
      if (!supportsPlatformAccounts(platformId) || !isPlatformAccountId(accountId)) continue
      try {
        await clearPlatformAccountPartition(platformId, accountId)
        conversationStore.setSetting(`portableHost:accountCleared:${platformId}:${accountId}`, '1')
      } catch { console.warn('[portable] deleted account partition cleanup will be retried on the next startup') }
    }
    for (const account of listPlatformAccounts(conversationStore, 'gemini')) {
      blockPlatformWebNotifications(platformForAccount('gemini', account.id))
    }
    qqMail = new QqMailService(conversationStore, {
      encryptionAvailable: () => safeStorage.isEncryptionAvailable()
        && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
      encrypt: value => safeStorage.encryptString(value).toString('base64'),
      decrypt: value => safeStorage.decryptString(Buffer.from(value, 'base64')),
      verify: verifyQqMailConnection,
      send: sendQqMailNotification
    })
    localMachineId = conversationStore.getSetting(SETTING_LOCAL_MACHINE_ID) || randomUUID()
    if (!conversationStore.getSetting(SETTING_LOCAL_MACHINE_ID)) conversationStore.setSetting(SETTING_LOCAL_MACHINE_ID, localMachineId)
    scheduledTasks = new ScheduledTasks(conversationStore.scheduledTasks, {
      machineId: portableWorkspace() ? localMachineId : undefined,
      ready: (task, run) => {
        const runtime = runtimes.get(task.owner.sessionId)
        return runtime ? runtime.scheduledTaskReady(task, run) : '等待原工作区恢复。'
      },
      send: (task, run, signal) => runtimes.get(task.owner.sessionId)?.sendScheduledTask(task, run, signal) ?? Promise.resolve({ outcome: 'unavailable' }),
      changed: sessionId => runtimes.get(sessionId)?.scheduledTasksChanged()
    })
    powerMonitor.on('resume', () => scheduledTasks?.wake())

    const purged = conversationStore.purgeInvalidIds(isSavedConversationId)
    if (purged > 0) console.info(`[db] removed ${purged} non-conversation row(s)`)

    const backendSettings = saveBackendSettings(conversationStore)
    const appearance = readAppearance(conversationStore, conversationStore.getSetting(SETTING_THEME) === 'dark' ? 'dark' : 'light')
    settings = {
      ...readComputerUsePreferences(conversationStore),
      appearance, theme: resolveTheme(appearance),
      ...backendSettings,
      softwareProxy: readSoftwareProxy(conversationStore.getSetting(SETTING_SOFTWARE_PROXY)),
      embedProxy: readEmbedProxies(conversationStore),
      sshProxy: conversationStore.getSetting(SETTING_SSH_PROXY) ?? '',
      updateProxy: conversationStore.getSetting(SETTING_UPDATE_PROXY) ?? '',
      userAvatarDataUrl: conversationStore.getSetting(SETTING_USER_AVATAR) ?? '',
      userAvatarSourceDataUrl: conversationStore.getSetting(SETTING_USER_AVATAR_SOURCE) ?? conversationStore.getSetting(SETTING_USER_AVATAR) ?? '',
      userAvatarPositionX: readAvatarPosition(conversationStore.getSetting(SETTING_USER_AVATAR_POSITION_X)),
      userAvatarPositionY: readAvatarPosition(conversationStore.getSetting(SETTING_USER_AVATAR_POSITION_Y)),
      userAvatarScale: readAvatarScale(conversationStore.getSetting(SETTING_USER_AVATAR_SCALE)),
      defaultPlatformId: platformById(conversationStore.getSetting(SETTING_DEFAULT_PLATFORM) ?? '')?.id ?? DEFAULT_PLATFORM_ID,
      defaultChatView: readDefaultChatView(conversationStore.getSetting(SETTING_DEFAULT_CHAT_VIEW)),
      loadAllSessionPagesOnStartup: conversationStore.getSetting(SETTING_LOAD_ALL_SESSION_PAGES) === '1'
    }
    nativeTheme.on('updated', syncSystemTheme)
    await applySoftwareProxy(settings.softwareProxy)
    if (quitting) return
    backendAuth = new BackendAuthService(conversationStore, {
      request: softwareFetch,
      uploadWithProgress: softwareUploadWithProgress,
      encrypt(value) {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('Encryption unavailable')
        return safeStorage.encryptString(value).toString('base64')
      },
      decrypt(value) {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('Encryption unavailable')
        return safeStorage.decryptString(Buffer.from(value, 'base64'))
      },
      onBackendUrlSaved: setBackendUrlState,
      onAuthStateChanged: state => {
        if (managerWindow && !managerWindow.isDestroyed()) {
          managerWindow.webContents.send(IpcChannels.backendAuthChanged, state)
        }
        if (communityChatWindow && !communityChatWindow.isDestroyed()) {
          communityChatWindow.webContents.send(IpcChannels.backendAuthChanged, state)
        }
      },
      onLoginChanged: () => {
        web2termConnection?.credentialsChanged()
        windowsAgent?.credentialsChanged()
        communityChat?.credentialsChanged()
        closeAdminWindow()
        if (managerWindow && !managerWindow.isDestroyed()) {
          managerWindow.webContents.send(IpcChannels.terminalNotesAccountChanged)
        }
        for (const runtime of runtimes.values()) runtime.refreshTerminalNotesForOwner()
        resumeTerminalNoteSync()
      }
    })
    if (!portableTrialStarting) resumeTerminalNoteSync()
    web2termConnection = new Web2termConnection(conversationStore, backendAuth, {
      createSocket: createSoftwareSocket,
      changed(state) {
        if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send(IpcChannels.web2termChanged, state)
        for (const runtime of runtimes.values()) {
          queueMicrotask(() => {
            runtime.web2term?.sync()
            for (const shell of runtime.mountedTerminals.web2termShells()) shell.sync()
          })
        }
      },
      terminalsChanged(state) {
        if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send(IpcChannels.web2termTerminalsChanged, state)
      },
      terminalOutput(output) {
        if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send(IpcChannels.web2termTerminalOutput, output)
      }
    })
    windowsAgent = new WindowsAgent(conversationStore, backendAuth, {
      createSocket: createSoftwareSocket,
      changed(state) {
        if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send(WINDOWS_AGENT_CHANGED, state)
      }
    })
    if (!portableTrialStarting) windowsAgent.start()
    /*
     * Before workspace windows or embedded views exist, so their first paint has
     * the saved theme. The already-visible splash follows the same media change.
     */
    applyAppTheme(settings.theme)
    await applyEmbedProxy(settings.embedProxy)
    setUpdaterBroadcast((status) => {
      if (managerWindow && !managerWindow.isDestroyed()) {
        managerWindow.webContents.send(IpcChannels.updateChanged, status)
      }
    })
    recordProxyResult('updateProxy', await applyUpdateProxy(settings.updateProxy))
    if (quitting) return

    registerIpcHandlers()
    if (!portableTrialStarting) createTray()
    /*
     * The splash is already visible. Keep the workspace hidden while it paints
     * and restores sessions, then release it when the visible chat finishes loading.
     */
    createManagerWindow()
    if (portableTrialStarting && portable) {
      const window = managerWindow as BrowserWindow | null
      if (!window) throw new Error('无法创建新版便携工作区窗口。')
      await confirmPortableUpdateStartup(portable, app.getVersion(), window)
      clearTimeout(portableTrialDeadline)
      portableTrialStarting = false
      resumeTerminalNoteSync()
      windowsAgent.start()
      createTray()
      showManagerWhenReady()
    }
    armSplashFallback()
    // First check fires immediately, then every 30 minutes (packaged builds only).
    startUpdateSchedule()
    const savedWorkspaceSessionId = conversationStore.getSetting(SETTING_WORKSPACE_SESSION_ID) ?? ''
    const savedWorkspaceGroupId = conversationStore.getSetting(SETTING_WORKSPACE_GROUP_ID) ?? ''
    const savedWorkspaceOpenSshDialog = conversationStore.getSetting(SETTING_WORKSPACE_OPEN_SSH_DIALOG) === '1'
    groupManager = new GroupManager({
      store: conversationStore.groups,
      accountSendCoordinator,
      resourceLeaseCoordinator,
      listAccounts: platformId => listPlatformAccounts(conversationStore, platformId),
      listProjectNames: () => new Map(conversationStore.listWorkspaceProjects().map(project => [project.id, project.name])),
      getRuntime: sessionId => {
        const runtime = runtimes.get(sessionId)
        return runtime ? asGroupAdapter(runtime) : undefined
      },
      createMemberRuntime: ({ group, platformId, accountId, name, localCwd: overrideLocalCwd }) => {
        const platform = platformById(platformId)
        if (!platform) throw new Error('所选平台不可用。')
        if (group.sshHostId && !conversationStore.listSshHosts().some(host => host.id === group.sshHostId)) {
          throw new Error('群聊配置的 SSH 主机已不存在，请核对主机设置。')
        }
        const project = group.projectId ? conversationStore.listWorkspaceProjects().find(item => item.id === group.projectId) : null
        const localCwd = overrideLocalCwd || group.localCwd || project?.directory || ''
        const runtime = createSession('local', false, undefined, platform, undefined, {
          projectId: group.projectId,
          localCwd,
          groupId: group.id,
          initialAccountId: accountId,
          sshHostId: group.sshHostId,
          sshCwd: group.sshCwd
        })
        if (!runtime) throw new Error('无法创建 Agent 底层会话。')
        runtime.setTitle(name)
        return asGroupAdapter(runtime)
      },
      worktreeService: {
        isDirectory: isLocalDirectory,
        createWorktree: createGitWorktree,
        removeWorktree: removeGitWorktree,
        getStatus: getWorktreeStatus
      },
      getGroupBaseDirectory: group => {
        const project = group.projectId ? conversationStore.listWorkspaceProjects().find(item => item.id === group.projectId) : null
        return group.localCwd || project?.directory || ''
      },
      getLastSlotBounds: () => {
        if (!managerWindow || managerWindow.isDestroyed()) return null
        const [width, height] = managerWindow.getContentSize()
        return { x: 0, y: 0, width: Math.max(800, Math.min(1280, width - 260)), height: Math.max(500, height - 120) }
      },
      archiveMemberSession: sessionId => { archiveSession(sessionId) },
      unarchiveMemberSession: sessionId => {
        if (runtimes.has(sessionId)) return
        const record = conversationStore.getManagedSession(sessionId)
        if (!record || record.archivedAt !== null) return
        const platform = platformById(record.platformId) ?? CHATGPT_PLATFORM
        createSession('local', false, record, platform)
      },
      purgeArchivedMemberSession: sessionId => { deleteArchivedSession(sessionId) },
      onGroupsChanged: broadcastGroups,
      onGroupSnapshotChanged: broadcastGroupSnapshot,
      onSessionsChanged: broadcastManagedSessions
    })
    groupAgentAssistant = new GroupAgentAssistantService(conversationStore, settings.theme, state => {
      if (managerWindow && !managerWindow.isDestroyed()) {
        managerWindow.webContents.send(IpcChannels.groupAgentAssistantState, state)
      }
    })
    restoreManagedSessions(conversationStore)
    restoreWorkspaceSelection(savedWorkspaceSessionId, savedWorkspaceOpenSshDialog, savedWorkspaceGroupId)
    notificationActivations.markReady()
    scheduledTasks.start()

    if (web2termConnection) {
      const allShells: Web2termShell[] = [...runtimes.values()].flatMap(runtime => [
        ...(runtime.web2term ? [runtime.web2term] : []),
        ...runtime.mountedTerminals.web2termShells()
      ])
      const count = restoreWeb2termSessions(web2termConnection,
        allShells,
        currentSessionId ? runtimes.get(currentSessionId)?.web2term : null)
      if (count) console.info(`[web2term] restoring ${count} terminal workspace(s) after startup`)
    }

    app.on('activate', () => {
      createManagerWindow()
    })
    applicationReady = true
    desktopPresence = new DesktopPresence(localMachineId)
    desktopPresence.setBackendUrl(settings.backendUrl)
    if (portable?.launch?.notice) {
      void appDialogs.show(managerWindow && !managerWindow.isDestroyed() && managerWindow.isVisible() ? managerWindow : null, {
        tone: 'warning', buttons: ['知道了'], message: '便携版更新', detail: portable.launch.notice
      }).catch(() => {})
    }
    communityStickers = new CommunityStickerService(join(app.getPath('userData'), 'cache', 'community-stickers'), softwareFetch)
    communityChat = new CommunityChatService(
      () => ({
        auth: backendAuth?.getState() ?? { backendUrl: '', status: 'signed-out', user: null, expiresAt: null },
        credentials: backendAuth?.getConnectionCredentials() ?? null,
        isChatWindowFocused: () => Boolean(communityChatWindow && !communityChatWindow.isDestroyed() && communityChatWindow.isVisible() && communityChatWindow.isFocused())
      }),
      event => {
        if (communityChatWindow && !communityChatWindow.isDestroyed()) {
          communityChatWindow.webContents.send(IpcChannels.communityChatEvent, event)
        }
        if (event.type === 'badge.updated' && managerWindow && !managerWindow.isDestroyed()) {
          managerWindow.webContents.send(IpcChannels.communityChatEvent, event)
        }
        if (event.type === 'message.created') {
          const currentUserId = backendAuth?.getState().user?.publicId
          const chatFocused = Boolean(
            communityChatWindow && !communityChatWindow.isDestroyed() &&
            communityChatWindow.isVisible() && communityChatWindow.isFocused()
          )
          if (!chatFocused && messageMentionsUser(event.message, currentUserId)) {
            const title = event.message.mentionAll
              ? `${event.message.sender.nickname} @了所有人`
              : `${event.message.sender.nickname} @了你`
            const rawBody = event.message.content.replace(/\s+/g, ' ').trim()
            const body = rawBody
              ? ([...rawBody].length > 100 ? `${[...rawBody].slice(0, 100).join('')}…` : rawBody)
              : (event.message.attachments.length > 0 ? `[${event.message.attachments.length} 个附件]` : '在 Web2Term 交流群提到了你')
            showDesktopNotification(
              { kind: 'community-chat', messageId: event.message.id },
              title,
              body,
              () => openCommunityChatWindow(event.message.id)
            )
          }
        }
      },
      softwareFetch,
      rejected => backendAuth?.rejectCredentials(rejected)
    )
    communityChat.credentialsChanged()
}

async function startApplication(): Promise<void> {
  if (process.platform === 'win32' && app.isPackaged && !portableWorkspace()) {
    const release = acquireWorkspaceLock(join(workspacePath(), INSTALLED_WORKSPACE_LOCK))
    // Retain this connection until all installation data handles have closed.
    app.once('quit', release)
  }
  if (isDev && process.env.WEB2TERM_RENDERER_DIAG === '1') {
    try {
      const root = app.getAppPath()
      const probe = createRequire(join(root, 'package.json'))(join(root, 'tools', 'diag', 'renderer-memory-probe.cjs')) as {
        start(options: { throttleTarget(contents: Electron.WebContents): ReturnType<SessionRuntime['throttleProbeTarget']> }): void | Promise<void>
      }
      await probe.start({ throttleTarget: contents => {
        for (const runtime of runtimes.values()) {
          const target = runtime.throttleProbeTarget(contents)
          if (target) return target
        }
        return null
      } })
    } catch {
      console.warn('[renderer-diag] could not start the renderer memory probe')
    }
  }
  if (quitting) return
  settings = { ...settings, theme: readStartupTheme(join(workspacePath(), 'conversations.db'),
    nativeTheme.shouldUseDarkColors ? 'dark' : 'light') }
  applyAppTheme(settings.theme)
  await createSplashWindow()
  if (quitting) return
  await initializeApplication()
}

async function handleStartupFailure(error: unknown): Promise<void> {
  console.error('[startup] initialization failed:', error)
  if (quitting) return
  if (portableTrialStarting) { app.exit(1); return }
  quitting = true
  destroySplashWindow()
  const data = portableWorkspace()?.data
  const message = error instanceof Error ? error.message : String(error)
  await appDialogs.show(null, {
    tone: 'danger', buttons: ['退出'], message: `${APP_NAME} 启动失败`,
    detail: data ? `${data}\n\n${message}` : message
  })
  app.quit()
}

function handleSecondInstance(argv: string[]): void {
  if (!notificationActivations.handleCommandLine(argv) && applicationReady) createManagerWindow()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  notificationActivations.handleCommandLine(process.argv)
  app.on('second-instance', (_event, argv) => handleSecondInstance(argv))
  void app.whenReady().then(startApplication).catch(handleStartupFailure)
}

app.on('before-quit', (event) => {
  if (portableImportBusy) {
    event.preventDefault()
    return
  }
  // A dirty admin editor may veto quitting. Do not tear down running services
  // until its asynchronous confirmation has actually closed the window.
  if (!quitting && adminWindow && !adminWindow.isDestroyed()) {
    event.preventDefault()
    if (!quitAfterAdminClose) {
      quitAfterAdminClose = true
      adminWindow.close()
    }
    return
  }
  quitting = true
  scheduledTasks?.dispose()
  desktopCoordinator.dispose()
  desktopWindows.dispose()
  desktopObservations.dispose()
  windowsApps.dispose()
  windowsHelper.dispose()
  for (const runtime of runtimes.values()) persistManagedSession(runtime)
  web2termConnection?.dispose()
  windowsAgent?.dispose()
  if (portableWorkspace()) {
    for (const contents of webContents.getAllWebContents()) {
      if (contents.session.storagePath) portablePartitions.add(contents.session)
    }
    for (const partition of portablePartitions) {
      try { partition.flushStorageData() }
      catch { console.warn('[portable] a browser partition could not flush its local storage') }
    }
  }
})

app.on('will-quit', () => {
  groupAgentAssistant?.dispose()
  groupAgentAssistant = null
  desktopPresence?.dispose()
  desktopPresence = null
  communityChat?.dispose()
  communityChat = null
  if (communityChatWindow && !communityChatWindow.isDestroyed()) {
    communityChatWindow.destroy()
    communityChatWindow = null
  }
  destroySplashWindow()
  tray?.destroy()
  tray = null
  for (const runtime of runtimes.values()) runtime.dispose()
  runtimes.clear()
  web2termConnection = null
  windowsAgent = null
  store?.close()
  store = null
})
