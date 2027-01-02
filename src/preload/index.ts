import type { DesktopInputWarning, EmergencyStopState, EmergencyStopResetResult } from '../shared/emergency-stop'
import type { MountedTerminalsState } from '../shared/mounted-terminals'
import type { QqMailResult, QqMailSettings, QqMailSettingsDraft } from '../shared/qq-mail'
import type { ToolboxInvocation } from '../shared/toolbox'
import type { ComputerUseCapability } from '../shared/computer-use'
import type { ConversationToolsOwner, ConversationToolsState, ConversationToolsUpdate } from '../shared/conversation-tools'
import type { ScheduledTasksState, ScheduledTaskDraft, ScheduledTaskAction } from '../shared/scheduled-tasks'
import type { AutonomousTaskState, TaskResumeRequest } from '../shared/autonomous-task'
import type { TaskLease } from '../shared/autonomous-task'
import type { TaskActivity, TaskObservationRequest, TaskArtifactRequest } from '../shared/task-presentation'
import type { BackgroundTasksState, BackgroundTaskStopResult, BackgroundTaskDeleteResult } from '../shared/background-tasks'
import type { GithubCliState, GithubCloneProgressEvent, GithubCloneRequest, GithubCloneResult, GithubLoginTaskResult, GithubLogoutResult, GithubRepositoryPage, GithubRepositoryRequest } from '../shared/github'
import type { FocusOwner, FocusChatState, FocusChatUpdate, FocusHistoryCursor, FocusSelectionRequest, FocusSendRequest, FocusEditRequest, FocusSendOutcome, FocusStopOutcome, FocusCancelDialogChoice, FocusModelSettingsResult, FocusOutboundQueueAction } from '../shared/focus-chat'
import type { FocusUiRequest } from '../shared/focus-smart-ui'
import type { FocusCitationRequest, FocusCitationResult, FocusCitationOpenRequest } from '../shared/focus-citations'
import type { FocusFileLinkRequest, FocusFilePreviewRequest, FocusFilePreviewResult, FocusFilePreviewHandle } from '../shared/focus-file-links'
import type { ReviewSourceLine, ReviewSourceRequest } from '../shared/focus-review'
import type { FocusHtmlPreviewRequest, FocusHtmlPreviewOutcome } from '../shared/focus-html-preview'
import type { RemoteRipgrepRequest, RemoteRipgrepState, RemoteRipgrepTaskResult } from '../shared/remote-ripgrep'
import { contextBridge, ipcRenderer } from 'electron'
import { WINDOWS_AGENT_GET, WINDOWS_AGENT_SET_ENABLED, WINDOWS_AGENT_CHANGED } from '../shared/windows-agent'
import type { WindowsAgentState } from '../shared/windows-agent'
import type { IpcRendererEvent } from 'electron'
import { IpcChannels } from '../shared/types'
import type { QuestionChatAction, QuestionChatState } from '../shared/deepseek-question'
import type {
  AppApi,
  AppInfo,
  AppSettings,
  AppSettingsPatch,
  BackendAuthResult,
  BackendAuthState,
  BackendLoginCodeDraft,
  BackendLoginDraft,
  Web2termConnectionState,
  Web2termConnectDraft,
  Web2termDevice,
  Web2termDeviceDisconnectResult,
  Web2termDeviceRenameDraft,
  Web2termTerminalsState,
  Web2termTerminalBuffer,
  Web2termTerminalSize,
  Web2termTerminalResult,
  Web2termTerminalOutput,
  AutomationState,
  Conversation,
  ConversationMessage,
  EmbedAuthState,
  EmbedBounds,
  EmbedCommand,
  EmbedActionResult,
  EmbedState,
  EnvironmentInfo,
  ExecutionMode,
  ExecutionRecord,
  RecentCommandJson,
  RecentCommandRunResult,
  InterceptorStatus,
  GitFileDiff,
  GitLogResult,
  GitReadMode,
  ArchivedManagedSessionSummary,
  ManagedSessionSummary,
  WorkspaceProject,
  WorkspaceProjectDraft,
  Web2termWorkspaceOptions,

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
  WorkspaceState,
  SessionImportDraft,
  SessionImportResult,
  SshHost,
  SshHostDraft,
  SshFileEntry,
  SshDownloadTask,
  SshUploadTask,
  SshTransferDirection,
  SshTransferTask,
  SshState,
  SshPdfPreviewRequest,
  SshPdfPreviewData,
  TerminalNotes,
  TerminalState,
  ExtraTerminalPtyRestart,
  ExtraTerminalsState,
  LinuxAgentDownloadState,
  PortableZipDownloadState,
  UpdateStatus,
  DiagnosticLogsExportResult,
  NacosConnectionDraft,
  NacosConnectionsState,
  NacosSaveResult,
  NacosViewState
} from '../shared/types'

/**
 * The bridge exposed to the renderer. It is typed as `AppApi`, so removing or
 * changing a signature here fails the typecheck instead of breaking the UI.
 */
const api: AppApi = {
  listReleaseNotes: request => ipcRenderer.invoke(IpcChannels.releaseNotesList, request),
  getReleaseNote: request => ipcRenderer.invoke(IpcChannels.releaseNotesDetail, request),
  markReleaseNoteRead: request => ipcRenderer.invoke(IpcChannels.releaseNotesRead, request),
  markAllReleaseNotesRead: request => ipcRenderer.invoke(IpcChannels.releaseNotesReadAll, request),
  onReleaseNotesChanged: listener => {
    const handler = (): void => listener()
    ipcRenderer.on(IpcChannels.releaseNotesChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.releaseNotesChanged, handler)
  },
  getDeepSeekModel: force => ipcRenderer.invoke(IpcChannels.deepseekModelGet, force),
  onDeepSeekModelChanged: listener => {
    const handler = (): void => listener()
    ipcRenderer.on(IpcChannels.deepseekModelChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.deepseekModelChanged, handler)
  },
  uploadFeedbackAttachment: file => ipcRenderer.invoke(IpcChannels.feedbackUpload, file),
  cancelFeedbackUpload: uploadId => ipcRenderer.send(IpcChannels.feedbackUploadCancel, uploadId),
  onFeedbackUploadProgress: listener => {
    const handler = (_event: IpcRendererEvent, progress: Parameters<typeof listener>[0]): void => listener(progress)
    ipcRenderer.on(IpcChannels.feedbackUploadProgress, handler)
    return () => ipcRenderer.removeListener(IpcChannels.feedbackUploadProgress, handler)
  },
  submitFeedback: draft => ipcRenderer.invoke(IpcChannels.feedbackSubmit, draft),
  listFeedback: request => ipcRenderer.invoke(IpcChannels.feedbackList, request),
  openCommunityChatWindow: () => ipcRenderer.invoke(IpcChannels.communityChatOpen),
  getCommunityChatBadge: () => ipcRenderer.invoke(IpcChannels.communityChatBadge),
  getCommunityChatRoom: () => ipcRenderer.invoke(IpcChannels.communityChatRoom),
  listCommunityChatMembers: query => ipcRenderer.invoke(IpcChannels.communityChatMembers, query),
  listCommunityChatMessages: query => ipcRenderer.invoke(IpcChannels.communityChatMessages, query),
  syncCommunityChatMessages: query => ipcRenderer.invoke(IpcChannels.communityChatSync, query),
  uploadCommunityChatAttachments: files => ipcRenderer.invoke(IpcChannels.communityChatUpload, files),
  sendCommunityChatMessage: draft => ipcRenderer.invoke(IpcChannels.communityChatSend, draft),
  deleteCommunityChatMessage: request => ipcRenderer.invoke(IpcChannels.communityChatDelete, request),
  restoreCommunityChatMessage: messageId => ipcRenderer.invoke(IpcChannels.communityChatRestore, messageId),
  markCommunityChatRead: lastReadMessageId => ipcRenderer.invoke(IpcChannels.communityChatRead, lastReadMessageId),
  getCommunityStickerCategories: () => ipcRenderer.invoke(IpcChannels.communityChatStickerCategories),
  listCommunityStickers: query => ipcRenderer.invoke(IpcChannels.communityChatStickerList, query),
  refreshCommunityStickers: () => ipcRenderer.invoke(IpcChannels.communityChatStickerRefresh),
  onCommunityChatEvent: listener => {
    const handler = (_event: IpcRendererEvent, payload: Parameters<typeof listener>[0]): void => listener(payload)
    ipcRenderer.on(IpcChannels.communityChatEvent, handler)
    return () => ipcRenderer.removeListener(IpcChannels.communityChatEvent, handler)
  },
  refreshBackendProfile: () => ipcRenderer.invoke(IpcChannels.backendAuthRefresh),
  updateBackendProfile: patch => ipcRenderer.invoke(IpcChannels.backendProfileUpdate, patch),
  uploadBackendAvatar: draft => ipcRenderer.invoke(IpcChannels.backendAvatarUpload, draft),
  onBackendAvatarUploadProgress: listener => {
    const handler = (_event: IpcRendererEvent, progress: Parameters<typeof listener>[0]): void => listener(progress)
    ipcRenderer.on(IpcChannels.backendAvatarUploadProgress, handler)
    return () => ipcRenderer.removeListener(IpcChannels.backendAvatarUploadProgress, handler)
  },
  openAdminWindow: () => ipcRenderer.invoke(IpcChannels.adminOpen),
  getAdminAccount: () => ipcRenderer.invoke(IpcChannels.adminAccount),
  listAdminFeedback: query => ipcRenderer.invoke(IpcChannels.adminFeedbackList, query),
  getAdminFeedback: id => ipcRenderer.invoke(IpcChannels.adminFeedbackGet, id),
  updateAdminFeedback: patch => ipcRenderer.invoke(IpcChannels.adminFeedbackUpdate, patch),
  listAdminReleaseNotes: query => ipcRenderer.invoke(IpcChannels.adminReleaseNotesList, query),
  getAdminReleaseNote: id => ipcRenderer.invoke(IpcChannels.adminReleaseNoteGet, id),
  createAdminReleaseNote: input => ipcRenderer.invoke(IpcChannels.adminReleaseNoteCreate, input),
  updateAdminReleaseNote: input => ipcRenderer.invoke(IpcChannels.adminReleaseNoteUpdate, input),
  deleteAdminReleaseNote: id => ipcRenderer.invoke(IpcChannels.adminReleaseNoteDelete, id),
  listAdminUsers: query => ipcRenderer.invoke(IpcChannels.adminUsersList, query),
  getAdminUser: publicId => ipcRenderer.invoke(IpcChannels.adminUserGet, publicId),
  updateAdminUser: patch => ipcRenderer.invoke(IpcChannels.adminUserUpdate, patch),
  revokeAdminUserSessions: publicId => ipcRenderer.invoke(IpcChannels.adminUserRevoke, publicId),
  getAdminStats: () => ipcRenderer.invoke(IpcChannels.adminStats),
  listAdminMachines: query => ipcRenderer.invoke(IpcChannels.adminMachinesList, query),
  listAdminOnlineMachines: query => ipcRenderer.invoke(IpcChannels.adminOnlineMachinesList, query),
  countAdminOnlineUniqueDevices: query => ipcRenderer.invoke(IpcChannels.adminOnlineMachinesUniqueDevices, query),
  getAdminOnlineMachineSnapshot: id => ipcRenderer.invoke(IpcChannels.adminOnlineMachineGet, id),
  createAdminOnlineMachineSnapshot: () => ipcRenderer.invoke(IpcChannels.adminOnlineMachineSnapshot),
  deleteAdminOnlineMachineSnapshot: id => ipcRenderer.invoke(IpcChannels.adminOnlineMachineDelete, id),
  getAdminDeepSeekModel: () => ipcRenderer.invoke(IpcChannels.adminDeepSeekModelGet),
  updateAdminDeepSeekModel: input => ipcRenderer.invoke(IpcChannels.adminDeepSeekModelUpdate, input),
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke(IpcChannels.getAppInfo),
  openDataDirectory: () => ipcRenderer.invoke(IpcChannels.appOpenData),
  locatePortableSession: id => ipcRenderer.invoke(IpcChannels.portableLocateSession, id),
  exitPortableWorkspace: () => ipcRenderer.invoke(IpcChannels.portableExit),
  rebindPortableSchedule: (id, startAfter) => ipcRenderer.invoke(IpcChannels.portableRebindSchedule, id, startAfter),
  getPortableImportState: () => ipcRenderer.invoke(IpcChannels.portableImportState),
  previewPortableImport: () => ipcRenderer.invoke(IpcChannels.portableImportPreview),
  importInstalledWorkspace: source => ipcRenderer.invoke(IpcChannels.portableImportConfirm, source),
  listPortableLocalConfigurations: () => ipcRenderer.invoke(IpcChannels.portableLocalConfigurations),
  linkPortableLocalConfiguration: config => ipcRenderer.invoke(IpcChannels.portableLinkLocalConfiguration, config),
  getPortablePendingRecovery: () => ipcRenderer.invoke(IpcChannels.portablePendingRecovery),
  dismissPortableRecovery: () => ipcRenderer.invoke(IpcChannels.portableDismissRecovery),
  initializeFocusDrafts: (entries, scanned) => ipcRenderer.invoke(IpcChannels.focusDraftsInit, entries, scanned),
  writeFocusDraft: (key, value) => ipcRenderer.invoke(IpcChannels.focusDraftWrite, key, value),
  getGithubCliState: (): Promise<GithubCliState> => ipcRenderer.invoke(IpcChannels.githubCliGetState),
  openGithubCliInstall: (): Promise<void> => ipcRenderer.invoke(IpcChannels.githubCliOpenInstall),
  logoutGithubCli: (account: string): Promise<GithubLogoutResult> => ipcRenderer.invoke(IpcChannels.githubCliLogout, account),
  requestGithubLogin: (owner: FocusOwner): Promise<GithubLoginTaskResult> => ipcRenderer.invoke(IpcChannels.githubLoginTask, owner),
  getGithubRepositoryPage: (request: GithubRepositoryRequest): Promise<GithubRepositoryPage> => ipcRenderer.invoke(IpcChannels.githubRepositoriesPage, request),
  cloneGithubRepository: (request: GithubCloneRequest): Promise<GithubCloneResult> => ipcRenderer.invoke(IpcChannels.githubRepositoryClone, request),
  onGithubCloneProgress: (listener: (event: GithubCloneProgressEvent) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, progress: GithubCloneProgressEvent): void => listener(progress)
    ipcRenderer.on(IpcChannels.githubRepositoryCloneProgress, handler)
    return () => ipcRenderer.removeListener(IpcChannels.githubRepositoryCloneProgress, handler)
  },

  invokeToolbox: (request: ToolboxInvocation): Promise<unknown> => ipcRenderer.invoke(IpcChannels.toolboxInvoke, request),

  getGitLog: (cwd: string, mode?: GitReadMode): Promise<GitLogResult> => ipcRenderer.invoke(IpcChannels.gitLog, cwd, mode),
  getGitDiff: (cwd: string, path: string): Promise<GitFileDiff> => ipcRenderer.invoke(IpcChannels.gitDiff, cwd, path),

  listManagedSessions: (): Promise<ManagedSessionSummary[]> =>
    ipcRenderer.invoke(IpcChannels.managerSessionsList),

  createManagedSession: (kind: 'local' | 'ssh', projectId?: string | null): Promise<ManagedSessionSummary | null> =>
    ipcRenderer.invoke(IpcChannels.managerSessionCreate, kind, projectId),

  listWorkspaceProjects: (): Promise<WorkspaceProject[]> => ipcRenderer.invoke(IpcChannels.workspaceProjectsList),
  saveWorkspaceProject: (draft: WorkspaceProjectDraft): Promise<WorkspaceProject> => ipcRenderer.invoke(IpcChannels.workspaceProjectSave, draft),
  revealWorkspaceProject: (id: string): Promise<void> => ipcRenderer.invoke(IpcChannels.workspaceProjectReveal, id),
  removeWorkspaceProject: (id: string): Promise<boolean> => ipcRenderer.invoke(IpcChannels.workspaceProjectRemove, id),
  moveManagedSession: (id: string, projectId: string | null): Promise<boolean> => ipcRenderer.invoke(IpcChannels.managerSessionMove, id, projectId),
  onWorkspaceProjectsChanged: (listener: (items: WorkspaceProject[]) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, items: WorkspaceProject[]): void => listener(items)
    ipcRenderer.on(IpcChannels.workspaceProjectsChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.workspaceProjectsChanged, handler)
  },

  openManagedSession: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannels.managerSessionOpen, id),

  renameManagedSession: (id: string, title: string): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannels.managerSessionRename, id, title),
  unloadManagedSessionPages: (id: string): Promise<void> =>
    ipcRenderer.invoke(IpcChannels.managerSessionUnloadPages, id),

  archiveManagedSession: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannels.managerSessionArchive, id),

  listArchivedManagedSessions: (): Promise<ArchivedManagedSessionSummary[]> =>
    ipcRenderer.invoke(IpcChannels.managerArchivedSessionsList),

  unarchiveManagedSession: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannels.managerSessionUnarchive, id),

  deleteArchivedManagedSession: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannels.managerSessionDeletePermanently, id),

  onArchivedManagedSessionsChanged: (listener: (items: ArchivedManagedSessionSummary[]) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, items: ArchivedManagedSessionSummary[]): void => listener(items)
    ipcRenderer.on(IpcChannels.managerArchivedSessionsChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.managerArchivedSessionsChanged, handler)
  },

  switchSessionPlatform: (platformId: string, sessionId: string): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannels.sessionSwitchPlatform, platformId, sessionId),

  showModelMenu: (currentId: string, anchor?: { x: number; y: number }): Promise<string | null> =>
    ipcRenderer.invoke(IpcChannels.sessionShowModelMenu, currentId, anchor),

  onManagedSessionsChanged: (listener: (items: ManagedSessionSummary[]) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, items: ManagedSessionSummary[]): void => listener(items)
    ipcRenderer.on(IpcChannels.managerSessionsChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.managerSessionsChanged, handler)
  },

  getWorkspaceState: (): Promise<WorkspaceState> => ipcRenderer.invoke(IpcChannels.workspaceGetState),
  notifyWorkspacePainted: () => ipcRenderer.send(IpcChannels.workspacePainted),
  showWeb2termConnection: (options?: Web2termWorkspaceOptions): Promise<boolean> => ipcRenderer.invoke(IpcChannels.workspaceShowWeb2term, options),

  showWorkspaceManager: (): Promise<boolean> => ipcRenderer.invoke(IpcChannels.workspaceShowManager),

  setWorkspaceSshDialogOpen: (open: boolean): void => {
    ipcRenderer.send(IpcChannels.workspaceSetOpenSshDialog, open)
  },

  onWorkspaceChanged: (listener: (state: WorkspaceState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: WorkspaceState): void => listener(state)
    ipcRenderer.on(IpcChannels.workspaceChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.workspaceChanged, handler)
  },

  getSshTransfers: (): Promise<SshTransferTask[]> =>
    ipcRenderer.invoke(IpcChannels.sshTransfersGet),

  cancelSshTransfer: (sessionId: string, direction: SshTransferDirection, id: string): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannels.sshTransferCancel, sessionId, direction, id),

  onSshTransfersChanged: (listener: (items: SshTransferTask[]) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, items: SshTransferTask[]): void => listener(items)
    ipcRenderer.on(IpcChannels.sshTransfersChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.sshTransfersChanged, handler)
  },

  setEmbedBounds: (bounds: EmbedBounds, sessionId?: string): void => {
    ipcRenderer.send(IpcChannels.embedSetBounds, bounds, sessionId)
  },

  setEmbedVisible: (visible: boolean, sessionId?: string): void => {
    ipcRenderer.send(IpcChannels.embedSetVisible, visible, sessionId)
  },
  reportEmbedVisibilityDiag: (payload: Record<string, string | number | boolean | null>): void => {
    ipcRenderer.send(IpcChannels.embedVisibilityDiag, payload)
  },
  onEmbedSnapshot: (listener: (dataUrl: string) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, dataUrl: string): void => listener(dataUrl)
    ipcRenderer.on(IpcChannels.embedSnapshot, handler)
    return () => ipcRenderer.removeListener(IpcChannels.embedSnapshot, handler)
  },

  sendEmbedCommand: (command: EmbedCommand): Promise<EmbedActionResult> =>
    ipcRenderer.invoke(IpcChannels.embedCommand, command),
  startFocusNewChat: (): Promise<EmbedActionResult> =>
    ipcRenderer.invoke(IpcChannels.focusChatNewChat),

  navigateEmbed: (url: string): Promise<EmbedActionResult> =>
    ipcRenderer.invoke(IpcChannels.embedNavigate, url),

  getEmbedState: (): Promise<EmbedState> => ipcRenderer.invoke(IpcChannels.embedGetState),
  getFocusChat: (owner: FocusOwner): Promise<FocusChatState | null> => ipcRenderer.invoke(IpcChannels.focusChatGet, owner),
  getFocusGeminiUsage: (owner, force) => ipcRenderer.invoke(IpcChannels.focusChatGeminiUsage, owner, force),
  getCompaction: owner => ipcRenderer.invoke(IpcChannels.compactionGet, owner),
  listPlatformAccounts: platformId => ipcRenderer.invoke(IpcChannels.platformAccountsList, platformId),
  addPlatformAccount: (owner, label) => ipcRenderer.invoke(IpcChannels.platformAccountAdd, owner, label),
  switchPlatformAccount: (owner, accountId) => ipcRenderer.invoke(IpcChannels.platformAccountSwitch, owner, accountId),
  removePlatformAccount: (owner, accountId) => ipcRenderer.invoke(IpcChannels.platformAccountRemove, owner, accountId),
  setPlatformAccountQuota: (platformId, accountId, hasQuota) =>
    ipcRenderer.invoke(IpcChannels.platformAccountSetQuota, platformId, accountId, hasQuota),
  onPlatformAccountsChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, platformId: Parameters<typeof listener>[0], accounts: Parameters<typeof listener>[1]): void =>
      listener(platformId, accounts)
    ipcRenderer.on(IpcChannels.platformAccountsChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.platformAccountsChanged, handler)
  },
  startCompaction: (owner, generationPlatformId, generationAccountId, accountHandoff) =>
    ipcRenderer.invoke(IpcChannels.compactionStart, owner, generationPlatformId, generationAccountId, accountHandoff),
  compactionAction: (request, action) => ipcRenderer.invoke(IpcChannels.compactionAction, request, action),
  setCompactionViewport: (request, bounds, visible) => ipcRenderer.send(IpcChannels.compactionViewport, request, bounds, visible),
  pollFocusChat: (owner: FocusOwner, cursor?: FocusHistoryCursor): Promise<FocusChatUpdate | null> => ipcRenderer.invoke(IpcChannels.focusChatGet, owner, cursor),
  readFocusExecutionOutput: (owner: FocusOwner, messageId: string): Promise<string | null> => ipcRenderer.invoke(IpcChannels.focusExecutionOutput, owner, messageId),
  sendFocusMessage: (request: FocusSendRequest): Promise<FocusSendOutcome> => ipcRenderer.invoke(IpcChannels.focusChatSend, request),
  resolveFocusOutboundQueue: (owner: FocusOwner, itemId: string, action: FocusOutboundQueueAction): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannels.focusChatQueueResolve, owner, itemId, action),
  stopFocusGeneration: (owner: FocusOwner): Promise<FocusStopOutcome> => ipcRenderer.invoke(IpcChannels.focusChatStopGeneration, owner),
  respondFocusCancelDialog: (owner: FocusOwner, dialogId: string, choice: FocusCancelDialogChoice): Promise<FocusSendOutcome> =>
    ipcRenderer.invoke(IpcChannels.focusChatCancelDialog, owner, dialogId, choice),
  retryFocusSend: (owner, failureId, kind): Promise<FocusSendOutcome> => ipcRenderer.invoke(IpcChannels.focusChatRetrySend, owner, failureId, kind),
  editFocusMessage: (request: FocusEditRequest): Promise<FocusSendOutcome> => ipcRenderer.invoke(IpcChannels.focusChatEdit, request),
  actOnFocusUi: (request: FocusUiRequest): Promise<FocusSendOutcome> => ipcRenderer.invoke(IpcChannels.focusChatUiAction, request),
  readFocusCitation: (request: FocusCitationRequest): Promise<FocusCitationResult> => ipcRenderer.invoke(IpcChannels.focusChatCitation, request),
  openFocusCitationSource: (request: FocusCitationOpenRequest): Promise<FocusCitationResult['outcome']> => ipcRenderer.invoke(IpcChannels.focusChatCitationOpen, request),
  openFocusFileLink: (request: FocusFileLinkRequest): Promise<FocusSendOutcome> => ipcRenderer.invoke(IpcChannels.focusChatFileLink, request),
  readFocusReviewSource: (request: ReviewSourceRequest): Promise<ReviewSourceLine[] | null> => ipcRenderer.invoke(IpcChannels.focusChatReviewSource, request),
  previewFocusFile: (request: FocusFilePreviewRequest): Promise<FocusFilePreviewResult> => ipcRenderer.invoke(IpcChannels.focusChatFilePreview, request),
  downloadFocusImage: (sessionId, target, palette) => ipcRenderer.invoke(IpcChannels.focusChatImageDownload, sessionId, target, palette),
  saveFocusFilePreview: (owner: FocusFilePreviewHandle): Promise<FocusSendOutcome> => ipcRenderer.invoke(IpcChannels.focusChatFileSave, owner),
  releaseFocusFilePreview: (owner: FocusFilePreviewHandle): Promise<void> => ipcRenderer.invoke(IpcChannels.focusChatFileRelease, owner),
  previewFocusHtml: (request: FocusHtmlPreviewRequest): Promise<FocusHtmlPreviewOutcome> => ipcRenderer.invoke(IpcChannels.focusHtmlPreview, request),
  setFocusComposerMode: (request): Promise<FocusSendOutcome> => ipcRenderer.invoke(IpcChannels.focusChatComposerMode, request),
  updateFocusModelSettings: (request): Promise<FocusModelSettingsResult> => ipcRenderer.invoke(IpcChannels.focusChatModelSettings, request),
  /** '' once the side chat is open, otherwise the message to show. */
  askFocusSelection: (request: FocusSelectionRequest): Promise<string> => ipcRenderer.invoke(IpcChannels.focusChatAsk, request),

  getQuestionChatState: (sessionId: string): Promise<QuestionChatState | null> => ipcRenderer.invoke(IpcChannels.questionChatGetState, sessionId),
  createQuestionChat: (sessionId: string, platformId: string): Promise<QuestionChatState | null> => ipcRenderer.invoke(IpcChannels.questionChatCreate, sessionId, platformId),
  onQuestionChatState: (listener: (state: QuestionChatState | null, sessionId: string) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: QuestionChatState | null, sessionId: string): void => listener(state, sessionId)
    ipcRenderer.on(IpcChannels.questionChatState, handler)
    return () => ipcRenderer.removeListener(IpcChannels.questionChatState, handler)
  },
  setQuestionChatViewport: (sessionId: string, chatId: string, bounds: EmbedBounds, visible: boolean): void => {
    ipcRenderer.send(IpcChannels.questionChatViewport, sessionId, chatId, bounds, visible)
  },
  questionChatAction: (sessionId: string, chatId: string, action: QuestionChatAction): void => {
    ipcRenderer.send(IpcChannels.questionChatAction, sessionId, chatId, action)
  },

  loginWithEmail: (): void => {
    ipcRenderer.send(IpcChannels.embedLoginWithEmail)
  },

  importSession: (platformId: string, draft: SessionImportDraft): Promise<SessionImportResult> =>
    ipcRenderer.invoke(IpcChannels.embedImportSession, platformId, draft),

  previewSessionImport: (draft: SessionImportDraft): Promise<SessionImportResult> =>
    ipcRenderer.invoke(IpcChannels.embedPreviewSession, draft),

  importCookieSet: (platformId: string, raw: string): Promise<SessionImportResult> =>
    ipcRenderer.invoke(IpcChannels.embedImportCookieSet, platformId, raw),

  getEmbedAuthState: (): Promise<EmbedAuthState> =>
    ipcRenderer.invoke(IpcChannels.embedGetAuthState),

  openChatgptExternal: (): void => {
    ipcRenderer.send(IpcChannels.openChatgptExternal)
  },

  listConversations: (): Promise<Conversation[]> =>
    ipcRenderer.invoke(IpcChannels.conversationsList),

  listConversationMessages: (conversationId: string): Promise<ConversationMessage[]> =>
    ipcRenderer.invoke(IpcChannels.conversationMessagesList, conversationId),

  readConversationAttachment: (attachmentId: string): Promise<string | null> =>
    ipcRenderer.invoke(IpcChannels.conversationAttachmentRead, attachmentId),

  syncConversations: (): Promise<Conversation[]> =>
    ipcRenderer.invoke(IpcChannels.conversationsSync),

removeConversation: (id: string): Promise<Conversation[]> =>
    ipcRenderer.invoke(IpcChannels.conversationsRemove, id),

  moveConversation: (id: string, projectId: string): Promise<Conversation[]> =>
    ipcRenderer.invoke(IpcChannels.conversationsMove, id, projectId),

  onConversationsChanged: (listener: (items: Conversation[]) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, items: Conversation[]): void => listener(items)
    ipcRenderer.on(IpcChannels.conversationsChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.conversationsChanged, handler)
    }
  },

  getInterceptorStatus: (): Promise<InterceptorStatus> =>
    ipcRenderer.invoke(IpcChannels.interceptorGetState),

  setInterceptorEnabled: (enabled: boolean): Promise<InterceptorStatus> =>
    ipcRenderer.invoke(IpcChannels.interceptorSetEnabled, enabled),

  setPromptInjectionEnabled: (enabled: boolean): Promise<InterceptorStatus> =>
    ipcRenderer.invoke(IpcChannels.interceptorSetPromptInjectionEnabled, enabled),

  answerQuestion: (messageId: string, answer: string, owner?: import('../shared/task-clarification').TaskQuestionRequest): Promise<InterceptorStatus> =>
    ipcRenderer.invoke(IpcChannels.interceptorAnswerQuestion, messageId, answer, owner),

  cancelQuestion: (messageId: string, owner?: import('../shared/task-clarification').TaskQuestionRequest): Promise<InterceptorStatus> =>
    ipcRenderer.invoke(IpcChannels.interceptorCancelQuestion, messageId, owner),

  getEmergencyStop: (): Promise<EmergencyStopState> => ipcRenderer.invoke(IpcChannels.emergencyStopGet),
  triggerEmergencyStop: (): Promise<EmergencyStopState> => ipcRenderer.invoke(IpcChannels.emergencyStopTrigger),
  resetEmergencyStop: (): Promise<EmergencyStopResetResult> => ipcRenderer.invoke(IpcChannels.emergencyStopReset),
  onEmergencyStopChanged: (listener: (state: EmergencyStopState) => void) => {
    const handler = (_event: IpcRendererEvent, state: EmergencyStopState): void => listener(state)
    ipcRenderer.on(IpcChannels.emergencyStopChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.emergencyStopChanged, handler)
  },
  onDesktopInputWarning: (listener: (warning: DesktopInputWarning) => void) => {
    const handler = (_event: IpcRendererEvent, warning: DesktopInputWarning): void => listener(warning)
    ipcRenderer.on(IpcChannels.desktopInputWarning, handler)
    return () => ipcRenderer.removeListener(IpcChannels.desktopInputWarning, handler)
  },
  endTask: (): Promise<InterceptorStatus> => ipcRenderer.invoke(IpcChannels.interceptorEndTask),
  retryCommandRecovery: (owner: FocusOwner, token: number): Promise<string> => ipcRenderer.invoke(IpcChannels.commandRecoveryRetry, owner, token),

  onInterceptorEvent: (listener: (status: InterceptorStatus) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, status: InterceptorStatus): void => listener(status)
    ipcRenderer.on(IpcChannels.interceptorEvent, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.interceptorEvent, handler)
    }
  },

  confirmAdminAction: (text, accept) => ipcRenderer.invoke(IpcChannels.adminConfirm, text, accept),
  showThemeBackgroundMenu: (palette, anchor) => ipcRenderer.invoke(IpcChannels.themeBackgroundMenu, palette, anchor),
  listThemeBackgroundHistory: palette => ipcRenderer.invoke(IpcChannels.themeBackgroundHistoryList, palette),
  removeThemeBackgroundHistory: (palette, id) => ipcRenderer.invoke(IpcChannels.themeBackgroundHistoryRemove, palette, id),
  openThemeBackgroundFolder: () => ipcRenderer.invoke(IpcChannels.themeBackgroundFolderOpen),
  onAppearanceChanged: listener => {
    const handler = (_event: IpcRendererEvent, appearance: import('../shared/appearance').WindowAppearance): void => listener(appearance)
    ipcRenderer.on(IpcChannels.appearanceChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.appearanceChanged, handler)
  },
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke(IpcChannels.settingsGet),

  updateSettings: (patch: AppSettingsPatch): Promise<AppSettings> =>
    ipcRenderer.invoke(IpcChannels.settingsUpdate, patch),

  getQqMailSettings: (): Promise<QqMailSettings> => ipcRenderer.invoke(IpcChannels.qqMailGet),
  saveQqMailSettings: (draft: QqMailSettingsDraft): Promise<QqMailResult> => ipcRenderer.invoke(IpcChannels.qqMailSave, draft),
  clearQqMailSettings: (): Promise<QqMailResult> => ipcRenderer.invoke(IpcChannels.qqMailClear),
  verifyQqMailSettings: (draft: QqMailSettingsDraft): Promise<QqMailResult> => ipcRenderer.invoke(IpcChannels.qqMailVerify, draft),
  saveQqMailRecipient: (recipientEmail: string): Promise<QqMailResult> => ipcRenderer.invoke(IpcChannels.qqMailRecipientSave, recipientEmail),
  clearQqMailRecipient: (): Promise<QqMailResult> => ipcRenderer.invoke(IpcChannels.qqMailRecipientClear),

  getComputerUseCapability: (): Promise<ComputerUseCapability> =>
    ipcRenderer.invoke(IpcChannels.computerUseGetCapability),
  getConversationTools: (owner: ConversationToolsOwner): Promise<ConversationToolsState> =>
    ipcRenderer.invoke(IpcChannels.conversationToolsGet, owner),
  updateConversationTools: (request: ConversationToolsUpdate): Promise<ConversationToolsState> =>
    ipcRenderer.invoke(IpcChannels.conversationToolsUpdate, request),
  onConversationToolsChanged: (listener: (state: ConversationToolsState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: ConversationToolsState): void => listener(state)
    ipcRenderer.on(IpcChannels.conversationToolsChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.conversationToolsChanged, handler)
  },
  onComputerUseCapabilityChanged: (listener: (capability: ComputerUseCapability) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, capability: ComputerUseCapability): void => listener(capability)
    ipcRenderer.on(IpcChannels.computerUseCapabilityChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.computerUseCapabilityChanged, handler)
  },

  getAutonomousTask: (): Promise<AutonomousTaskState | null> => ipcRenderer.invoke(IpcChannels.autonomousTaskGet),
  getTaskActivity: (request: TaskLease): Promise<TaskActivity | null> => ipcRenderer.invoke(IpcChannels.taskActivityGet, request),
  getTaskObservationImage: (request: TaskObservationRequest): Promise<string | null> => ipcRenderer.invoke(IpcChannels.taskObservationImageGet, request),
  revealTaskArtifact: (request: TaskArtifactRequest): Promise<string> => ipcRenderer.invoke(IpcChannels.taskArtifactReveal, request),
  reopenTaskQuestion: (request: import('../shared/task-clarification').TaskQuestionRequest): Promise<string> => ipcRenderer.invoke(IpcChannels.autonomousTaskQuestionReopen, request),
  resumeAutonomousTask: (request: TaskResumeRequest): Promise<string> => ipcRenderer.invoke(IpcChannels.autonomousTaskResume, request),
  onAutonomousTaskChanged: (listener: (state: AutonomousTaskState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: AutonomousTaskState): void => listener(state)
    ipcRenderer.on(IpcChannels.autonomousTaskChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.autonomousTaskChanged, handler)
  },

  getBackendAuthState: (): Promise<BackendAuthState> => ipcRenderer.invoke(IpcChannels.backendAuthGet),
  onBackendAuthChanged: (listener: (state: BackendAuthState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: BackendAuthState): void => listener(state)
    ipcRenderer.on(IpcChannels.backendAuthChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.backendAuthChanged, handler)
  },
  logoutBackend: (): Promise<BackendAuthState> => ipcRenderer.invoke(IpcChannels.backendAuthLogout),
  sendBackendLoginCode: (draft: BackendLoginCodeDraft): Promise<BackendAuthResult<{ resendAfterSeconds: number }>> =>
    ipcRenderer.invoke(IpcChannels.backendLoginCode, draft),
  loginBackend: (draft: BackendLoginDraft): Promise<BackendAuthResult<BackendAuthState>> =>
    ipcRenderer.invoke(IpcChannels.backendLogin, draft),
  getWeb2termConnection: (): Promise<Web2termConnectionState> => ipcRenderer.invoke(IpcChannels.web2termGetState),
  getWindowsAgent: (): Promise<WindowsAgentState> => ipcRenderer.invoke(WINDOWS_AGENT_GET),
  setWindowsAgentEnabled: (enabled: boolean): Promise<WindowsAgentState> => ipcRenderer.invoke(WINDOWS_AGENT_SET_ENABLED, enabled),
  onWindowsAgentChanged: (listener: (state: WindowsAgentState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: WindowsAgentState): void => listener(state)
    ipcRenderer.on(WINDOWS_AGENT_CHANGED, handler)
    return () => { ipcRenderer.removeListener(WINDOWS_AGENT_CHANGED, handler) }
  },
  listWeb2termDevices: (): Promise<BackendAuthResult<Web2termDevice[]>> => ipcRenderer.invoke(IpcChannels.web2termListDevices),
  renameWeb2termDevice: (draft: Web2termDeviceRenameDraft): Promise<BackendAuthResult<Web2termDeviceRenameDraft>> => ipcRenderer.invoke(IpcChannels.web2termRenameDevice, draft),
  disconnectWeb2termDevice: (deviceId: string): Promise<BackendAuthResult<Web2termDeviceDisconnectResult>> => ipcRenderer.invoke(IpcChannels.web2termDisconnectDevice, deviceId),
  connectWeb2term: (draft: Web2termConnectDraft): Promise<Web2termConnectionState> => ipcRenderer.invoke(IpcChannels.web2termConnect, draft),
  disconnectWeb2term: (): Promise<Web2termConnectionState> => ipcRenderer.invoke(IpcChannels.web2termDisconnect),
  closeWeb2termConnection: (): Promise<Web2termConnectionState> => ipcRenderer.invoke(IpcChannels.web2termClose),
  onWeb2termConnectionChanged: (listener: (state: Web2termConnectionState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: Web2termConnectionState): void => listener(state)
    ipcRenderer.on(IpcChannels.web2termChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.web2termChanged, handler)
  },
  getWeb2termTerminals: (): Promise<Web2termTerminalsState> => ipcRenderer.invoke(IpcChannels.web2termTerminalsGet),
  getWeb2termTerminalBuffer: (id: string): Promise<Web2termTerminalBuffer | null> => ipcRenderer.invoke(IpcChannels.web2termTerminalBuffer, id),
  openWeb2termTerminal: (size: Web2termTerminalSize): Promise<Web2termTerminalResult> => ipcRenderer.invoke(IpcChannels.web2termTerminalOpen, size),
  closeWeb2termTerminal: (id: string): Promise<Web2termTerminalResult> => ipcRenderer.invoke(IpcChannels.web2termTerminalClose, id),
  sendWeb2termTerminalInput: (id: string, data: Uint8Array): Promise<Web2termTerminalResult> => ipcRenderer.invoke(IpcChannels.web2termTerminalInput, id, data),
  resizeWeb2termTerminal: (id: string, size: Web2termTerminalSize): Promise<Web2termTerminalResult> => ipcRenderer.invoke(IpcChannels.web2termTerminalResize, id, size),
  onWeb2termTerminalsChanged: (listener: (state: Web2termTerminalsState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: Web2termTerminalsState): void => listener(state)
    ipcRenderer.on(IpcChannels.web2termTerminalsChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.web2termTerminalsChanged, handler)
  },
  onWeb2termTerminalOutput: (listener: (output: Web2termTerminalOutput) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, output: Web2termTerminalOutput): void => listener(output)
    ipcRenderer.on(IpcChannels.web2termTerminalOutput, handler)
    return () => ipcRenderer.removeListener(IpcChannels.web2termTerminalOutput, handler)
  },

  getEnvironment: (): Promise<EnvironmentInfo> => ipcRenderer.invoke(IpcChannels.environmentGet),
  getRemoteRipgrepState: (sessionId: string): Promise<RemoteRipgrepState | null> => ipcRenderer.invoke(IpcChannels.remoteRipgrepGet, sessionId),
  dismissRemoteRipgrep: (request: RemoteRipgrepRequest): Promise<boolean> => ipcRenderer.invoke(IpcChannels.remoteRipgrepDismiss, request),
  requestRemoteRipgrepInstall: (request: RemoteRipgrepRequest): Promise<RemoteRipgrepTaskResult> => ipcRenderer.invoke(IpcChannels.remoteRipgrepInstall, request),
  onRemoteRipgrepChanged: (listener: (state: RemoteRipgrepState | null) => void, sessionId: string): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: RemoteRipgrepState | null, sourceSessionId: string): void => {
      if (sourceSessionId === sessionId) listener(state)
    }
    ipcRenderer.on(IpcChannels.remoteRipgrepChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.remoteRipgrepChanged, handler)
  },

  onEnvironmentChanged: (listener: (info: EnvironmentInfo) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, info: EnvironmentInfo): void => listener(info)
    ipcRenderer.on(IpcChannels.environmentChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.environmentChanged, handler)
    }
  },

  listSshHosts: (): Promise<SshHost[]> => ipcRenderer.invoke(IpcChannels.sshListHosts),
  getSavedSshPassword: (id: string): Promise<string | null> =>
    ipcRenderer.invoke(IpcChannels.sshGetSavedPassword, id),

  connectSsh: (draft: SshHostDraft): Promise<SshState> =>
    ipcRenderer.invoke(IpcChannels.sshConnect, draft),

  disconnectSsh: (): Promise<SshState> => ipcRenderer.invoke(IpcChannels.sshDisconnect),

  dismissSsh: (): Promise<SshState> => ipcRenderer.invoke(IpcChannels.sshDismiss),

  removeSshHost: (id: string): Promise<SshHost[]> =>
    ipcRenderer.invoke(IpcChannels.sshRemoveHost, id),

  getSshState: (): Promise<SshState> => ipcRenderer.invoke(IpcChannels.sshGetState),

  sendSshInput: (text: string): Promise<SshState> =>
    ipcRenderer.invoke(IpcChannels.sshInput, text),

  uploadSshFiles: (): Promise<SshState> => ipcRenderer.invoke(IpcChannels.sshUploadFiles),

  getSshUploads: (): Promise<SshUploadTask[]> => ipcRenderer.invoke(IpcChannels.sshUploadsGet),

  cancelSshUpload: (id: string): Promise<boolean> => ipcRenderer.invoke(IpcChannels.sshUploadCancel, id),

  onSshUploadsChanged: (listener: (items: SshUploadTask[]) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, items: SshUploadTask[]): void => listener(items)
    ipcRenderer.on(IpcChannels.sshUploadsChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.sshUploadsChanged, handler)
  },

  readSshTextFile: (target) => ipcRenderer.invoke(IpcChannels.sshTextFileRead, target),
  saveSshTextFile: (request) => ipcRenderer.invoke(IpcChannels.sshTextFileSave, request),

  listSshFiles: (path: string): Promise<SshFileEntry[]> =>
    ipcRenderer.invoke(IpcChannels.sshListFiles, path),

  readSshMonitor: (request) => ipcRenderer.invoke(IpcChannels.sshMonitorRead, request),
  stopSshMonitor: (request) => ipcRenderer.send(IpcChannels.sshMonitorStop, request),

  logSshCwdDebug: (message: string): void => {
    ipcRenderer.send(IpcChannels.sshCwdDebugLog, message)
  },

  previewSshPdf: (request: SshPdfPreviewRequest): Promise<SshPdfPreviewData> =>
    ipcRenderer.invoke(IpcChannels.sshPdfPreview, request),
  cancelSshPdfPreview: (requestId: string): Promise<void> =>
    ipcRenderer.invoke(IpcChannels.sshPdfPreviewCancel, requestId),

  downloadSshFile: (path: string, expectedHostId?: string): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannels.sshDownloadFile, path, expectedHostId),

  getSshDownloads: (): Promise<SshDownloadTask[]> =>
    ipcRenderer.invoke(IpcChannels.sshDownloadsGet),

  cancelSshDownload: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IpcChannels.sshDownloadCancel, id),

  onSshDownloadsChanged: (listener: (items: SshDownloadTask[]) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, items: SshDownloadTask[]): void => listener(items)
    ipcRenderer.on(IpcChannels.sshDownloadsChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.sshDownloadsChanged, handler)
  },

  onSshChanged: (listener: (state: SshState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: SshState): void => listener(state)
    ipcRenderer.on(IpcChannels.sshChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.sshChanged, handler)
    }
  },

  getAutomationState: (): Promise<AutomationState> =>
    ipcRenderer.invoke(IpcChannels.automationGetState),

  setAutomationMode: (mode: ExecutionMode): Promise<AutomationState> =>
    ipcRenderer.invoke(IpcChannels.automationSetMode, mode),

  setAutomationPaused: (paused: boolean): Promise<AutomationState> =>
    ipcRenderer.invoke(IpcChannels.automationSetPaused, paused),

  listRecentCommandJson: (conversationId: string): Promise<RecentCommandJson[]> =>
    ipcRenderer.invoke(IpcChannels.recentCommandList, conversationId),

  runRecentCommand: (conversationId: string, messageId: string): Promise<RecentCommandRunResult> =>
    ipcRenderer.invoke(IpcChannels.recentCommandRun, conversationId, messageId),
  checkLastReply: (): Promise<AutomationState> =>
    ipcRenderer.invoke(IpcChannels.automationCheckNow),

  onAutomationChanged: (listener: (state: AutomationState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: AutomationState): void => listener(state)
    ipcRenderer.on(IpcChannels.automationChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.automationChanged, handler)
    }
  },

  listExecutions: (conversationId: string): Promise<ExecutionRecord[]> =>
    ipcRenderer.invoke(IpcChannels.executionList, conversationId),

  runExecution: (messageId: string): Promise<ExecutionRecord[]> =>
    ipcRenderer.invoke(IpcChannels.executionRun, messageId),

  skipExecution: (messageId: string): Promise<ExecutionRecord[]> =>
    ipcRenderer.invoke(IpcChannels.executionSkip, messageId),

  onExecutionChanged: (listener: (records: ExecutionRecord[]) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, records: ExecutionRecord[]): void => listener(records)
    ipcRenderer.on(IpcChannels.executionChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.executionChanged, handler)
    }
  },

  getTerminalState: (): Promise<TerminalState> => ipcRenderer.invoke(IpcChannels.terminalGetState),

  sendTerminalInput: (text: string): Promise<TerminalState> =>
    ipcRenderer.invoke(IpcChannels.terminalInput, text),

  interruptTerminal: (): Promise<TerminalState> => ipcRenderer.invoke(IpcChannels.terminalInterrupt),
  resetTerminal: (): Promise<TerminalState> => ipcRenderer.invoke(IpcChannels.terminalReset),
  reconnectTerminal: (): Promise<TerminalState> => ipcRenderer.invoke(IpcChannels.terminalReconnect),
  closeCurrentWeb2termTerminal: (): Promise<TerminalState> => ipcRenderer.invoke(IpcChannels.terminalCloseWeb2term),

  setTerminalCwd: (path: string): Promise<TerminalState> =>
    ipcRenderer.invoke(IpcChannels.terminalSetCwd, path),

  setTerminalSendDelay: (seconds: number): Promise<TerminalState> =>
    ipcRenderer.invoke(IpcChannels.terminalSetSendDelay, seconds),

  getLinuxAgentDownload: (): Promise<LinuxAgentDownloadState> => ipcRenderer.invoke(IpcChannels.linuxAgentDownloadGet),
  downloadLinuxAgent: (): Promise<LinuxAgentDownloadState> => ipcRenderer.invoke(IpcChannels.linuxAgentDownloadStart),
  revealLinuxAgentDownload: (): Promise<void> => ipcRenderer.invoke(IpcChannels.linuxAgentDownloadReveal),
  onLinuxAgentDownloadChanged: (listener: (state: LinuxAgentDownloadState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: LinuxAgentDownloadState): void => listener(state)
    ipcRenderer.on(IpcChannels.linuxAgentDownloadChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.linuxAgentDownloadChanged, handler)
    }
  },
  getExtraTerminals: (): Promise<ExtraTerminalsState> => ipcRenderer.invoke(IpcChannels.extraTerminalsGet),
  getBackgroundTasks: (sessionId: string): Promise<BackgroundTasksState> => ipcRenderer.invoke(IpcChannels.backgroundTasksGet, sessionId),
  getScheduledTasks: (sessionId: string): Promise<ScheduledTasksState> => ipcRenderer.invoke(IpcChannels.scheduledTasksGet, sessionId),
  saveScheduledTask: (draft: ScheduledTaskDraft): Promise<ScheduledTasksState> => ipcRenderer.invoke(IpcChannels.scheduledTaskSave, draft),
  actOnScheduledTask: (sessionId: string, id: string, action: ScheduledTaskAction, runId?: string): Promise<ScheduledTasksState> =>
    ipcRenderer.invoke(IpcChannels.scheduledTaskAction, sessionId, id, action, runId),
  onScheduledTasksChanged: (listener: (state: ScheduledTasksState, sessionId: string) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: ScheduledTasksState, sessionId: string): void => listener(state, sessionId)
    ipcRenderer.on(IpcChannels.scheduledTasksChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.scheduledTasksChanged, handler)
  },
  stopBackgroundTask: (sessionId: string, taskId: string): Promise<BackgroundTaskStopResult> => ipcRenderer.invoke(IpcChannels.backgroundTaskStop, sessionId, taskId),
  deleteBackgroundTask: (sessionId: string, taskId: string): Promise<BackgroundTaskDeleteResult> => ipcRenderer.invoke(IpcChannels.backgroundTaskDelete, sessionId, taskId),
  onBackgroundTasksChanged: (listener: (state: BackgroundTasksState, sessionId: string) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: BackgroundTasksState, sessionId: string): void => listener(state, sessionId)
    ipcRenderer.on(IpcChannels.backgroundTasksChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.backgroundTasksChanged, handler)
  },
  createExtraTerminal: (sessionId: string, sshHostId: string | null): Promise<{ state: ExtraTerminalsState; id: string } | null> =>
    ipcRenderer.invoke(IpcChannels.extraTerminalCreate, sessionId, sshHostId),
  sendExtraTerminalInput: (id: string, text: string): Promise<void> =>
    ipcRenderer.invoke(IpcChannels.extraTerminalInput, id, text),
  setExtraTerminalCwd: (id: string, path: string): Promise<void> =>
    ipcRenderer.invoke(IpcChannels.extraTerminalSetCwd, id, path),
  interruptExtraTerminal: (id: string): Promise<void> => ipcRenderer.invoke(IpcChannels.extraTerminalInterrupt, id),
  closeExtraTerminal: (id: string): Promise<ExtraTerminalsState> => ipcRenderer.invoke(IpcChannels.extraTerminalClose, id),
  openExtraTerminalPty: (id: string, restart?: ExtraTerminalPtyRestart): Promise<void> =>
    ipcRenderer.invoke(IpcChannels.extraTerminalPtyOpen, id, restart),
  onExtraTerminalsChanged: (listener: (state: ExtraTerminalsState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: ExtraTerminalsState): void => listener(state)
    ipcRenderer.on(IpcChannels.extraTerminalsChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.extraTerminalsChanged, handler)
    }
  },
  getMountedTerminals: (): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalsGet),
  addLocalMountedTerminal: (sessionId: string, cwd: string, role?: string): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalAddLocal, sessionId, cwd, role ?? ''),
  addSshMountedTerminal: (sessionId: string, draft: SshHostDraft, role?: string): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalAddSsh, sessionId, draft, role ?? ''),
  addWeb2termMountedTerminal: (sessionId: string, device: { agentId: string; deviceName: string; shellKind?: 'windows' | 'posix' }, role?: string): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalAddWeb2term, sessionId, device, role ?? ''),
  connectSshMountedTerminal: (id: string, draft: SshHostDraft): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalConnectSsh, id, draft),
  disconnectSshMountedTerminal: (id: string): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalDisconnectSsh, id),
  reconnectMountedTerminal: (id: string): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalReconnect, id),
  resetMountedTerminal: (id: string): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalReset, id),
  closeWeb2termMountedTerminal: (id: string): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalCloseWeb2term, id),
  removeMountedTerminal: (id: string): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalRemove, id),
  setMountedTerminalRole: (id: string, role: string): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalSetRole, id, role),
  setMountedTerminalCwd: (id: string, path: string): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalSetCwd, id, path),
  setMountedTerminalSendDelay: (id: string, seconds: number): Promise<MountedTerminalsState> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalSetSendDelay, id, seconds),
  sendMountedTerminalInput: (id: string, text: string): Promise<void> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalInput, id, text),
  interruptMountedTerminal: (id: string): Promise<void> =>
    ipcRenderer.invoke(IpcChannels.mountedTerminalInterrupt, id),
  onMountedTerminalsChanged: (listener: (state: MountedTerminalsState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: MountedTerminalsState): void => listener(state)
    ipcRenderer.on(IpcChannels.mountedTerminalsChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.mountedTerminalsChanged, handler)
    }
  },
  onFocusTerminal: (listener: (terminalId: string) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, terminalId: string): void => listener(terminalId)
    ipcRenderer.on(IpcChannels.focusTerminal, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.focusTerminal, handler)
    }
  },

  selectDirectory: (): Promise<string | null> =>
    ipcRenderer.invoke(IpcChannels.dialogSelectDirectory),

  onTerminalChanged: (listener: (state: TerminalState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: TerminalState): void => listener(state)
    ipcRenderer.on(IpcChannels.terminalChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.terminalChanged, handler)
    }
  },

  getTerminalNotes: (): Promise<TerminalNotes> =>
    ipcRenderer.invoke(IpcChannels.terminalNotesGet),

  setTerminalNotes: (text, owner, expectedText, from): Promise<TerminalNotes> =>
    ipcRenderer.invoke(IpcChannels.terminalNotesSet, text, owner, expectedText, from),

  onTerminalNotesChanged: (listener: (notes: TerminalNotes) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, notes: TerminalNotes): void => listener(notes)
    ipcRenderer.on(IpcChannels.terminalNotesChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.terminalNotesChanged, handler)
    }
  },
  uploadTerminalNote: (id, title, source, text) => ipcRenderer.invoke(IpcChannels.terminalNotesUpload, id, title, source, text),
  listAccountTerminalNotes: before => ipcRenderer.invoke(IpcChannels.terminalNotesAccountList, before),
  getAccountTerminalNote: id => ipcRenderer.invoke(IpcChannels.terminalNotesAccountGet, id),
  deleteAccountTerminalNote: (id, accountKey) => ipcRenderer.invoke(IpcChannels.terminalNotesAccountDelete, id, accountKey),
  onTerminalNotesAccountChanged: listener => {
    const handler = (): void => listener()
    ipcRenderer.on(IpcChannels.terminalNotesAccountChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.terminalNotesAccountChanged, handler)
  },
  retryTerminalNoteSync: owner => ipcRenderer.invoke(IpcChannels.terminalNotesSyncRetry, owner),
  unlinkTerminalNote: source => ipcRenderer.invoke(IpcChannels.terminalNotesUnlink, source),
  refreshTerminalNote: (source, discardPending, previewed) => ipcRenderer.invoke(IpcChannels.terminalNotesRefresh, source, discardPending, previewed),
  listMysqlConnections: (): Promise<MysqlConnectionsState> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnList),

  saveMysqlConnection: (draft: MysqlConnectionDraft): Promise<MysqlSaveResult> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnSave, draft),

  listMysqlTables: (draft: MysqlConnectionDraft, database: string): Promise<MysqlTableList> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnListTables, draft, database),

  queryMysqlTable: (draft: MysqlConnectionDraft, database: string, table: string): Promise<MysqlTableData> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnQueryTable, draft, database, table),

  deleteMysqlTableRow: (draft: MysqlConnectionDraft, database: string, table: string, key: MysqlRowKey): Promise<MysqlRowDeleteResult> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnDeleteRow, draft, database, table, key),

  updateMysqlTableCell: (draft: MysqlConnectionDraft, database: string, table: string, key: MysqlRowKey, column: string, value: string | null): Promise<MysqlCellUpdateResult> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnUpdateCell, draft, database, table, key, column, value),

  executeMysqlSql: (draft: MysqlConnectionDraft, database: string, sql: string): Promise<MysqlSqlExecutionResult> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnExecuteSql, draft, database, sql),

  createMysqlTable: (draft: MysqlConnectionDraft, database: string, sql: string): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnCreateTable, draft, database, sql),

  dropMysqlTable: (draft: MysqlConnectionDraft, database: string, table: string, type: string): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnDropTable, draft, database, table, type),

  getMysqlTableDdl: (draft: MysqlConnectionDraft, database: string, table: string): Promise<MysqlTableDdl> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnTableDdl, draft, database, table),

  exportMysqlDatabaseDdl: (draft: MysqlConnectionDraft, database: string): Promise<MysqlDdlExportResult> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnExportDdl, draft, database),

  listMysqlDatabases: (draft: MysqlConnectionDraft): Promise<MysqlDatabaseList> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnListDatabases, draft),

  removeMysqlConnection: (id: string): Promise<MysqlConnectionsState> =>
    ipcRenderer.invoke(IpcChannels.mysqlConnRemove, id),

  onMysqlConnectionChanged: (listener: (state: MysqlConnectionsState) => void, sessionId?: string): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: MysqlConnectionsState, sourceSessionId?: string): void => {
      if (!sessionId || sessionId === sourceSessionId) listener(state)
    }
    ipcRenderer.on(IpcChannels.mysqlConnChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.mysqlConnChanged, handler)
    }
  },

  listRedisConnections: (): Promise<RedisConnectionsState> => ipcRenderer.invoke(IpcChannels.redisConnList),
  saveRedisConnection: (draft: RedisConnectionDraft): Promise<RedisSaveResult> => ipcRenderer.invoke(IpcChannels.redisConnSave, draft),
  removeRedisConnection: (id: string): Promise<RedisConnectionsState> => ipcRenderer.invoke(IpcChannels.redisConnRemove, id),
  testRedisConnection: (draft: RedisConnectionDraft): Promise<RedisConnectionResult> => ipcRenderer.invoke(IpcChannels.redisTestConnection, draft),
  scanRedisKeys: (draft: RedisConnectionDraft, cursor: string, search: string): Promise<RedisKeyPage> =>
    ipcRenderer.invoke(IpcChannels.redisScanKeys, draft, cursor, search),
  readRedisKey: (draft: RedisConnectionDraft, keyId: string, cursor: string): Promise<RedisKeyData> =>
    ipcRenderer.invoke(IpcChannels.redisReadKey, draft, keyId, cursor),
  onRedisConnectionChanged: (listener: (state: RedisConnectionsState) => void, sessionId?: string): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: RedisConnectionsState, sourceSessionId?: string): void => {
      if (!sessionId || sessionId === sourceSessionId) listener(state)
    }
    ipcRenderer.on(IpcChannels.redisConnChanged, handler)
    return () => { ipcRenderer.removeListener(IpcChannels.redisConnChanged, handler) }
  },

  listNacosConnections: (): Promise<NacosConnectionsState> => ipcRenderer.invoke(IpcChannels.nacosConnList),

  saveNacosConnection: (draft: NacosConnectionDraft): Promise<NacosSaveResult> =>
    ipcRenderer.invoke(IpcChannels.nacosConnSave, draft),

  removeNacosConnection: (id: string): Promise<NacosConnectionsState> =>
    ipcRenderer.invoke(IpcChannels.nacosConnRemove, id),

  onNacosConnectionChanged: (listener: (state: NacosConnectionsState) => void, sessionId?: string): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: NacosConnectionsState, sourceSessionId?: string): void => {
      if (!sessionId || sessionId === sourceSessionId) listener(state)
    }
    ipcRenderer.on(IpcChannels.nacosConnChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.nacosConnChanged, handler)
    }
  },

  openNacosView: (url: string): Promise<NacosViewState> =>
    ipcRenderer.invoke(IpcChannels.nacosOpen, url),

  navigateNacos: (url: string): Promise<NacosViewState> =>
    ipcRenderer.invoke(IpcChannels.nacosNavigate, url),

  sendNacosCommand: (command: EmbedCommand, sessionId?: string): void => {
    ipcRenderer.send(IpcChannels.nacosCommand, command, sessionId)
  },

  closeNacosView: (): Promise<NacosViewState> =>
    ipcRenderer.invoke(IpcChannels.nacosClose),

  setNacosBounds: (bounds: EmbedBounds, sessionId?: string): void => {
    ipcRenderer.send(IpcChannels.nacosSetBounds, bounds, sessionId)
  },

  setNacosVisible: (visible: boolean, sessionId?: string): void => {
    ipcRenderer.send(IpcChannels.nacosSetVisible, visible, sessionId)
  },

  getNacosState: (): Promise<NacosViewState> => ipcRenderer.invoke(IpcChannels.nacosGetState),

  onNacosState: (listener: (state: NacosViewState) => void, sessionId?: string): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: NacosViewState, sourceSessionId?: string): void => {
      if (!sessionId || sessionId === sourceSessionId) listener(state)
    }
    ipcRenderer.on(IpcChannels.nacosState, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.nacosState, handler)
    }
  },
  onEmbedState: (listener: (state: EmbedState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: EmbedState): void => listener(state)
    ipcRenderer.on(IpcChannels.embedState, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.embedState, handler)
    }
  },

  getUpdateStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke(IpcChannels.updateGetState),
  checkForUpdates: (): Promise<UpdateStatus> => ipcRenderer.invoke(IpcChannels.updateCheck),
  downloadUpdate: (): Promise<UpdateStatus> => ipcRenderer.invoke(IpcChannels.updateDownload),
  installUpdate: (unsaved): Promise<void> => ipcRenderer.invoke(IpcChannels.updateInstall, unsaved),
  getPortableZipDownload: (): Promise<PortableZipDownloadState | null> => ipcRenderer.invoke(IpcChannels.portableZipGet),
  downloadPortableZip: (): Promise<void> => ipcRenderer.invoke(IpcChannels.portableZipDownload),
  revealPortableZip: (): Promise<void> => ipcRenderer.invoke(IpcChannels.portableZipReveal),
  onPortableZipDownloadChanged: (listener: (state: PortableZipDownloadState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: PortableZipDownloadState): void => listener(state)
    ipcRenderer.on(IpcChannels.portableZipChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.portableZipChanged, handler)
  },
  exportDiagnosticLogs: (): Promise<DiagnosticLogsExportResult> => ipcRenderer.invoke(IpcChannels.diagnosticLogsExport),

  listGroups: () => ipcRenderer.invoke(IpcChannels.groupsList),
  onGroupsChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, items: import('../shared/group-chat').GroupSummary[]): void => listener(items)
    ipcRenderer.on(IpcChannels.groupsChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.groupsChanged, handler)
  },
  getGroupSnapshot: (groupId) => ipcRenderer.invoke(IpcChannels.groupSnapshotGet, groupId),
  onGroupSnapshotChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, snapshot: import('../shared/group-chat').GroupSnapshot): void => listener(snapshot)
    ipcRenderer.on(IpcChannels.groupSnapshotChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.groupSnapshotChanged, handler)
  },
  createGroup: (draft) => ipcRenderer.invoke(IpcChannels.groupCreate, draft),
  expandSessionToGroup: (sessionId, title) => ipcRenderer.invoke(IpcChannels.groupExpandSession, sessionId, title),
  openGroup: (groupId, agentSessionId) => ipcRenderer.invoke(IpcChannels.groupOpen, groupId, agentSessionId),
  selectGroupView: (groupId, agentSessionId) => ipcRenderer.invoke(IpcChannels.groupSelectView, groupId, agentSessionId),
  updateGroup: (groupId, patch) => ipcRenderer.invoke(IpcChannels.groupUpdate, groupId, patch),
  resetGroup: (groupId) => ipcRenderer.invoke(IpcChannels.groupReset, groupId),
  archiveGroup: (groupId) => ipcRenderer.invoke(IpcChannels.groupArchive, groupId),
  dissolveGroup: (groupId) => ipcRenderer.invoke(IpcChannels.groupDissolve, groupId),
  listArchivedGroups: () => ipcRenderer.invoke(IpcChannels.groupsArchivedList),
  onArchivedGroupsChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, items: import('../shared/group-chat').ArchivedGroupSummary[]): void => listener(items)
    ipcRenderer.on(IpcChannels.groupsArchivedChanged, handler)
    return () => ipcRenderer.removeListener(IpcChannels.groupsArchivedChanged, handler)
  },
  unarchiveGroup: (groupId) => ipcRenderer.invoke(IpcChannels.groupUnarchive, groupId),
  deleteArchivedGroup: (groupId) => ipcRenderer.invoke(IpcChannels.groupDeletePermanently, groupId),
  addGroupAgent: (groupId, draft) => ipcRenderer.invoke(IpcChannels.groupAddAgent, groupId, draft),
  addGroupAgentsBatch: (groupId, drafts) => ipcRenderer.invoke(IpcChannels.groupAddAgentsBatch, groupId, drafts),
  addExistingSessionToGroup: (groupId, sessionId, options) => ipcRenderer.invoke(IpcChannels.groupAddExistingSession, groupId, sessionId, options),
  addGroupPlatformAccount: (platformId, label) => ipcRenderer.invoke(IpcChannels.groupAddPlatformAccount, platformId, label),
  updateGroupAgent: (agentId, patch) => ipcRenderer.invoke(IpcChannels.groupUpdateAgent, agentId, patch),
  setGroupAgentCwd: (agentId, cwd) => ipcRenderer.invoke(IpcChannels.groupSetAgentCwd, agentId, cwd),
  getGroupAgentTerminals: (sessionId) => ipcRenderer.invoke(IpcChannels.groupAgentTerminalsGet, sessionId),
  addGroupAgentLocalTerminal: (sessionId, cwd, role = '') => ipcRenderer.invoke(IpcChannels.groupAgentTerminalAddLocal, sessionId, cwd, role),
  addGroupAgentSshTerminal: (sessionId, draft, role = '') => ipcRenderer.invoke(IpcChannels.groupAgentTerminalAddSsh, sessionId, draft, role),
  addGroupAgentWeb2termTerminal: (sessionId, device, role = '') => ipcRenderer.invoke(IpcChannels.groupAgentTerminalAddWeb2term, sessionId, device, role),
  removeGroupAgentTerminal: (sessionId, terminalId) => ipcRenderer.invoke(IpcChannels.groupAgentTerminalRemove, sessionId, terminalId),
  setGroupAgentTerminalRole: (sessionId, terminalId, role) => ipcRenderer.invoke(IpcChannels.groupAgentTerminalSetRole, sessionId, terminalId, role),
  setGroupAgentTerminalCwd: (sessionId, terminalId, path) => ipcRenderer.invoke(IpcChannels.groupAgentTerminalSetCwd, sessionId, terminalId, path),
  reconnectGroupAgentTerminal: (sessionId, terminalId) => ipcRenderer.invoke(IpcChannels.groupAgentTerminalReconnect, sessionId, terminalId),
  resetGroupAgentTerminal: (sessionId, terminalId) => ipcRenderer.invoke(IpcChannels.groupAgentTerminalReset, sessionId, terminalId),
  disconnectGroupAgentSshTerminal: (sessionId, terminalId) => ipcRenderer.invoke(IpcChannels.groupAgentTerminalDisconnectSsh, sessionId, terminalId),
  closeGroupAgentWeb2termTerminal: (sessionId, terminalId) => ipcRenderer.invoke(IpcChannels.groupAgentTerminalCloseWeb2term, sessionId, terminalId),
  createGroupAgentWorktree: (agentId, options) => ipcRenderer.invoke(IpcChannels.groupCreateAgentWorktree, agentId, options),
  removeGroupAgentWorktree: (agentId, options) => ipcRenderer.invoke(IpcChannels.groupRemoveAgentWorktree, agentId, options),
  getGroupAgentWorktreeStatus: (agentId) => ipcRenderer.invoke(IpcChannels.groupGetAgentWorktreeStatus, agentId),
  removeGroupAgent: (agentId) => ipcRenderer.invoke(IpcChannels.groupRemoveAgent, agentId),
  dismissGroupRosterChanges: (groupId) => ipcRenderer.invoke(IpcChannels.groupDismissRosterChanges, groupId),
  applyGroupRoleSync: (groupId, request) => ipcRenderer.invoke(IpcChannels.groupApplyRoleSync, groupId, request),
  undoGroupRoleSync: (groupId) => ipcRenderer.invoke(IpcChannels.groupUndoRoleSync, groupId),
  dismissGroupRoleSyncUndo: (groupId, expectedAt) => ipcRenderer.invoke(IpcChannels.groupDismissRoleSyncUndo, groupId, expectedAt),
  unloadGroupAgentPages: (agentId) => ipcRenderer.invoke(IpcChannels.groupUnloadAgentPages, agentId),
  sendGroupMessage: (groupId, draft) => ipcRenderer.invoke(IpcChannels.groupSendMessage, groupId, draft),
  readGroupAttachment: (attachmentId) => ipcRenderer.invoke(IpcChannels.groupAttachmentRead, attachmentId),
  saveGroupAttachment: (attachmentId) => ipcRenderer.invoke(IpcChannels.groupAttachmentSave, attachmentId),
  notifyGroupComposerTyping: (groupId) => { ipcRenderer.send(IpcChannels.groupComposerTyping, groupId) },
  forceGroupAgentSpeak: (groupId, agentId, hint) => ipcRenderer.invoke(IpcChannels.groupForceAgentSpeak, groupId, agentId, hint),
  retryGroupMessage: (groupId, messageId) => ipcRenderer.invoke(IpcChannels.groupRetryMessage, groupId, messageId),
  syncGroupMessage: (groupId, messageId, options) => ipcRenderer.invoke(IpcChannels.groupSyncMessage, groupId, messageId, options),
  triggerGroupMessageHandoff: (groupId, messageId) => ipcRenderer.invoke(IpcChannels.groupTriggerHandoff, groupId, messageId),
  cancelGroupDelivery: (groupId, deliveryId) => ipcRenderer.invoke(IpcChannels.groupCancelDelivery, groupId, deliveryId),
  stopAllInGroup: (groupId) => ipcRenderer.invoke(IpcChannels.groupStopAll, groupId),
  runGroupExecution: (groupId, sessionId, messageId) => ipcRenderer.invoke(IpcChannels.groupRunExecution, groupId, sessionId, messageId),
  skipGroupExecution: (groupId, sessionId, messageId) => ipcRenderer.invoke(IpcChannels.groupSkipExecution, groupId, sessionId, messageId),
  answerGroupQuestion: (groupId, sessionId, messageId, answer, owner) => ipcRenderer.invoke(IpcChannels.groupAnswerQuestion, groupId, sessionId, messageId, answer, owner),
  cancelGroupQuestion: (groupId, sessionId, messageId, owner) => ipcRenderer.invoke(IpcChannels.groupCancelQuestion, groupId, sessionId, messageId, owner),
  startGroupAgentAssistant: (request) => ipcRenderer.invoke(IpcChannels.groupAgentAssistantStart, request),
  sendGroupAgentAssistantMessage: (request) => ipcRenderer.invoke(IpcChannels.groupAgentAssistantSend, request),
  setGroupAgentAssistantViewport: (sessionId, bounds, visible) => { ipcRenderer.send(IpcChannels.groupAgentAssistantViewport, sessionId, bounds, visible) },
  stopGroupAgentAssistant: (sessionId) => { ipcRenderer.send(IpcChannels.groupAgentAssistantStop, sessionId) },
  closeGroupAgentAssistant: (sessionId) => { ipcRenderer.send(IpcChannels.groupAgentAssistantClose, sessionId) },
  onGroupAgentAssistantState: (listener) => {
    const handler = (_event: IpcRendererEvent, state: import('../shared/group-agent-assistant').GroupAgentAssistantState): void => listener(state)
    ipcRenderer.on(IpcChannels.groupAgentAssistantState, handler)
    return () => ipcRenderer.removeListener(IpcChannels.groupAgentAssistantState, handler)
  },

  onUpdateChanged: (listener: (status: UpdateStatus) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, status: UpdateStatus): void => listener(status)
    ipcRenderer.on(IpcChannels.updateChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannels.updateChanged, handler)
    }
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error('[preload] failed to expose the API:', error)
  }
} else {
  // contextIsolation is enabled in this project; this is only a defensive fallback.
  ;(globalThis as unknown as { api: AppApi }).api = api
}
