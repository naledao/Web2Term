import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import type { PreparedAttachment } from './file-access'
import {
  GROUP_DEFAULT_AGENT_FIRST,
  GROUP_HANDOFF_MARKER,
  GROUP_JOIN_MARKER,
  GROUP_MAX_BATCH_ADD_AGENTS,
  GROUP_MAX_BATCH_BYTES,
  GROUP_MAX_FILES,
  GROUP_MAX_RELAY_DISPATCHES_PER_TURN,
  GROUP_USER_TEXT_MAX,
  extractGroupPromptHint,
  isGroupAllOrder,
  isGroupColor,
  isReservedGroupAgentName,
  neutralizeForeignCodeBlocks,
  accountSlotKey,
  diagnoseRelayMentions,
  extractRelayAction,
  formatGroupDeltaPrompt,
  nextRoundRobinAgent,
  normalizeGroupAgentName,
  normalizeGroupTitle,
  parseGroupMentions,
  pickNextAgentColor,
  sanitizeGroupAttachmentFileName,
  toGroupExecutionSummary,
  validGroupFiles
} from '../shared/group-chat'
import type {
  AddGroupAgentDraft,
  AgentGroup,
  ApplyGroupRoleSyncRequest,
  ApplyGroupRoleSyncResult,
  ArchivedGroupSummary,
  CreateGroupDraft,
  GroupAgent,
  GroupAgentRuntimeState,
  GroupAllOrder,
  GroupDeliveryItem,
  GroupDeliveryKind,
  GroupMessage,
  GroupRelayActionMode,
  GroupRoleSyncUndoInfo,
  GroupRosterChange,
  GroupSnapshot,
  GroupSummary,
  GroupSyncHandoffResult,
  GroupSyncMessageOptions,
  GroupSyncMessageResult,
  GroupSyncNotice,
  GroupSyncSnapshot,
  GroupWorktreeOptions,
  GroupWorktreeRemoveOptions,
  GroupWorktreeStatus,
  SendGroupMessageDraft,
  UndoGroupRoleSyncResult,
  UpdateGroupAgentDraft,
  UpdateGroupDraft
} from '../shared/group-chat'
import {
  analyzeMemberRoleImpacts,
  collectKnownMemberNames,
  compactRosterChanges,
  findMemberNameReferences,
  replaceMemberNameReferences
} from '../shared/group-role-sync'
import type { AccountPlatformId, PlatformAccount } from '../shared/platform-accounts'
import { ACCOUNT_PLATFORMS, DEFAULT_PLATFORM_ACCOUNT_ID, supportsPlatformAccounts } from '../shared/platform-accounts'
import type { EmbedBounds, ExecutionRecord, InterceptorStatus, PendingQuestion } from '../shared/types'
import type { TaskQuestionRequest } from '../shared/task-clarification'
import type { FocusSendOutcome, FocusStopOutcome } from '../shared/focus-chat'
import type { GroupStore } from './group-store'
import type { AccountSendCoordinator, ResourceLeaseCoordinator } from './group-coordinators'

export interface GroupRuntimeAdapter {
  readonly id: string
  getGroupId(): string | null
  setGroupId(groupId: string | null): void
  getTitle(): string
  getPlatformId(): string
  getAccountId(platformId?: string): string
  getConversationId(): string | null
  getKind(): 'local' | 'ssh' | 'web2term'
  getTarget(): string
  getCwd(): string
  getLocalCwd(): string
  getSshHostId(): string
  getProjectId(): string | null
  getResourceKey?(): string
  getAllResourceKeys?(): string[]
  getTerminalTargets?(): string[]
  setWorkingDirectory?(cwd: string): Promise<string>
  switchIdentity?(platformId: string, accountId: string): Promise<void>
  isLoaded(): boolean
  isBusy(): boolean
  isTaskRunning(): boolean
  isDisposed(): boolean
  listPendingExecutions(): ExecutionRecord[]
  canApproveGroupExecution(messageId: string): boolean
  getPendingQuestion(): PendingQuestion | null
  getUsageLimit?(): import('../shared/types').PageUsageLimit | null
  getHumanVerification?(): import('../shared/types').PageHumanVerification | null
  getLoginRequired?(): import('../shared/types').PageLoginRequired | null
  ensureLoadedForGroup(bounds?: EmbedBounds | null): void
  sendGroupTurn(request: GroupTurnRequest): Promise<FocusSendOutcome>
  runExecutionFromGroup(messageId: string): Promise<void>
  skipExecutionFromGroup(messageId: string): Promise<void>
  answerQuestionFromGroup(messageId: string, answer: string, owner?: TaskQuestionRequest): Promise<InterceptorStatus>
  cancelQuestionFromGroup(messageId: string, owner?: TaskQuestionRequest): Promise<InterceptorStatus>
  stopGroupGeneration(groupTurnId: string, reason?: string): Promise<FocusStopOutcome>
  detachGroupTurn?(groupTurnId: string): void
  readGroupSyncSnapshot?(options: {
    baselineReplyId?: string | null
    expectedPromptHint?: string
    maxTurns?: number
  }): Promise<GroupSyncSnapshot | null>
  reloadGroupPageAndWait?(): Promise<boolean>
  attachGroupLateReplyMonitor?(baselineReplyId: string | null, groupTurnId?: string | null): Promise<boolean>
  resetForGroup(): Promise<void>
  unloadChatPages(): Promise<void>
}

export interface GroupTurnRequest {
  groupId: string
  groupTurnId: string
  sendAttemptToken?: string
  platformId: string
  accountId: string
  text: string
  attachments?: PreparedAttachment[]
  onWaitingReason?: (reason: string) => void
  onFailureReason?: (reason: string) => void
  signal: AbortSignal
}

interface GroupQuestionOrigin {
  groupId: string
  agentId: string
  sessionId: string
  questionMessageId: string
  questionSummaryText: string
  relayDepth: number
  batchId: string
  serialBatchId: string | null
  originBatchId: string | null
  relayMode: GroupRelayActionMode | null
  peerAgentNames: string[]
  isRelayKind: boolean
  userAttachmentIds: string[]
  relayEpoch: number
  sourceDeliveryId: string
  sourceReplyMessageId: string
}

interface GroupTaskContinuation {
  groupId: string
  agentId: string
  sessionId: string
  conversationId: string | null
  originTurnId: string
  relayEpoch: number
  typingEpoch: number
  relayDepth: number
  batchId: string
  serialBatchId: string | null
  originBatchId: string | null
  relayMode: GroupRelayActionMode | null
  peerAgentNames: string[]
  isRelayKind: boolean
  userAttachmentIds: string[]
  sourceSeq: number
  sourceReplyMessageId: string
  coveredSeq: number
  lastExternalReplyId: string | null
}

interface PendingQuestionTurn {
  groupId: string
  agentId: string
  sessionId: string
  questionMessageId: string
  origin: GroupQuestionOrigin | null
}

interface RelaySourceNote {
  agentName: string
  sourceSeq: number
  sourceContextSeq: number
  triggerText: string
}

interface InternalDelivery extends GroupDeliveryItem {
  triggerText: string
  triggerSenderName: string
  sourceContextSeq: number
  batchId: string
  serialBatchId: string | null
  originBatchId: string | null
  relayMode: GroupRelayActionMode | null
  waitForBatchId: string | null
  peerAgentNames: string[]
  relaySources: RelaySourceNote[]
  userAttachmentIds: string[]
  relayEpoch: number
  typingEpoch: number
  replyMessageId: string
  sending?: Promise<FocusSendOutcome>
  stopping?: Promise<void>
  interruptReason?: string
  coveredSeq: number
  abort: AbortController
  force: boolean
}

export interface GroupWorktreeService {
  isDirectory(dir: string): boolean
  createWorktree(options: {
    sourceDir: string
    groupId: string
    agentId: string
    agentName: string
    branchName?: string
    targetPath?: string
    baseRef?: string
  }): Promise<{ repoRoot: string; worktreePath: string; branch: string }>
  removeWorktree(options: {
    repoRoot: string
    worktreePath: string
    branch?: string
    deleteBranch?: boolean
    force?: boolean
  }): Promise<{ removed: boolean; branchDeleted: boolean; branchNote?: string }>
  getStatus(worktreePath: string): Promise<GroupWorktreeStatus>
}

export interface GroupManagerDeps {
  store: GroupStore
  accountSendCoordinator: AccountSendCoordinator
  resourceLeaseCoordinator: ResourceLeaseCoordinator
  listAccounts(platformId: AccountPlatformId): PlatformAccount[]
  listProjectNames(): Map<string, string>
  getRuntime(sessionId: string): GroupRuntimeAdapter | undefined
  createMemberRuntime(options: {
    group: AgentGroup
    platformId: string
    accountId: string
    name: string
    localCwd?: string
  }): GroupRuntimeAdapter
  worktreeService?: GroupWorktreeService
  getGroupBaseDirectory?(group: AgentGroup): string
  getLastSlotBounds(): EmbedBounds | null
  archiveMemberSession(sessionId: string): void
  unarchiveMemberSession(sessionId: string): void
  purgeArchivedMemberSession(sessionId: string): void
  onGroupsChanged(): void
  onGroupSnapshotChanged(groupId: string): void
  onSessionsChanged(): void
}

const MAX_FINISHED_DELIVERIES_KEPT = 12
const DELIVERY_ERROR_LABELS: Record<string, string> = {
  busy: '页面正忙或保留着草稿，请稍后重试或切入该 Agent 完整视图处理。',
  stuck: '发送结果未确认，请切入该 Agent 原始网页核对后再决定是否重试。',
  'no-composer': '未找到网页输入框，请切入该 Agent 原始网页完成登录或验证。',
  'insert-failed': '网页未接受输入，请切入该 Agent 完整视图处理。',
  unavailable: '当前 Agent 网页不可用，请打开其完整视图检查。',
  unknown: '发送结果未确认，请切入该 Agent 原始网页核对。',
  cancelled: '已取消发送。',
  invalid: '消息内容无效或过长。',
  'upload-failed': '群聊记录附件上传失败，请切入完整视图核对后重试。',
  'unsupported-file-type': '当前平台不支持上传 Markdown 附件。',
  'model-switch-failed': 'Gemini 自动切换模型失败。请点击「打开视图」，确认首选模型可用并选中后再重试。'
}

const UPLOAD_FAILED_REASON_LABELS: Record<string, string> = {
  'file-input-refresh-failed': '群聊记录附件上传失败：页面上传控件尚未就绪或发生刷新，未发送消息，请重试或切入完整视图核对。',
  'file-input-node-missing': '群聊记录附件上传失败：页面上传控件尚未就绪或发生刷新，未发送消息，请重试或切入完整视图核对。',
  'no-file-input': '群聊记录附件上传失败：页面未找到可用的文件输入框，未发送消息，请重试或切入完整视图核对。',
  'upload-network-error': '群聊记录附件上传失败：上传请求失败（连接中断或服务端报错），未发送消息，请检查网络或代理后重试。',
  'upload-ready-timeout': '群聊记录附件上传失败：上传等待超时，未发送消息，请切入完整视图检查是否有残留草稿后再重试。',
  'caption-ready-timeout': '群聊记录附件上传失败：附件已上传，但正文填入后未就绪，未发送消息，请切入完整视图核对。',
  'submit-not-confirmed': '群聊记录附件上传失败：附件已就绪，但未能触发发送，请切入完整视图核对后再重试。',
  'debugger-detached': '群聊记录附件上传失败：页面调试会话中断，未发送消息，请重试。',
  'debugger-already-attached': '群聊记录附件上传失败：页面调试会话正被占用，未发送消息，请稍后重试。',
  'local-upload-entry-missing': '群聊记录附件上传失败：未能找到页面本地文件上传入口，未发送消息，请切入完整视图核对。',
  'local-upload-entry-blocked': '群聊记录附件上传失败：页面本地文件上传入口不可用或被拦截，未发送消息，请切入完整视图核对。',
  'file-chooser-timeout': '群聊记录附件上传失败：等待页面文件选择器超时，未发送消息，请切入完整视图核对。',
  'file-chooser-input-missing': '群聊记录附件上传失败：页面文件选择器未返回可用的上传控件，未发送消息，请切入完整视图核对。',
  'file-chooser-not-multiple': '群聊记录附件上传失败：当前页面上传入口不支持多选附件，未发送消息，请切入完整视图核对。',
  'native-click-dispatch-failed': '群聊记录附件上传失败：未能点击页面上传入口，未发送消息，请切入完整视图核对。',
  'external-picker-open': '群聊记录附件上传失败：页面打开了外部/云端文件选择器，未发送消息，请关闭弹窗后重试。'
}

const UNAVAILABLE_REASON_LABELS: Record<string, string> = {
  'page-load-timeout': '目标页面加载超时（可能受网络或代理影响），请切入完整视图停止加载并刷新，或稍后重试。',
  'interceptor-not-ready': '目标页面已停止加载，但交互脚本尚未就绪，请切入完整视图刷新或检查登录状态。',
  'usage-limit': '目标平台消息额度已用完，请切入该 Agent 视图查看恢复时间、切换账号或升级后重试。'
}

const BUSY_REASON_ERROR_LABELS: Record<string, string> = {
  'login-required': '目标页面需要登录，请切入该 Agent 原始网页完成登录后重试。',
  'bot-check': '目标页面停留在安全检查页（如 Cloudflare），请切入该 Agent 原始网页处理后重试。',
  'human-verification': '目标页面需要完成真人验证，请切入该 Agent 原始网页完成验证后重试。',
  'human-confirmation': '目标页面需要手动确认弹窗，请切入该 Agent 原始网页确认后重试。',
  'off-origin': '目标页面当前不在预期平台站点，请切入该 Agent 原始网页检查登录或返回聊天页后重试。',
  'text-draft': '目标输入框存在未发送草稿，请切入该 Agent 完整视图清空后重试。',
  'draft-attachment-present': '目标输入框存在未发送附件，请切入该 Agent 完整视图处理后重试。',
  'attachment-draft': '目标输入框存在未发送附件，请切入该 Agent 完整视图处理后重试。',
  'image-draft': '目标输入框存在未发送附件，请切入该 Agent 完整视图处理后重试。',
  'cancel-dialog-open': '目标页面有未关闭的确认弹窗，请切入该 Agent 完整视图处理后重试。',
  'model-generating': '目标页面长时间仍在生成回复，请切入该 Agent 完整视图核对后重试。',
  'awaiting-reply': '目标页面仍在等待上一轮回复或待回答问题，请切入该 Agent 完整视图核对后重试。',
  'terminal-running': '目标成员终端命令长时间未结束，请切入该 Agent 完整视图检查终端后重试。',
  'page-loading': '目标页面长时间处于加载状态，请切入该 Agent 完整视图刷新后重试。'
}

function formatDeliveryError(
  outcome: string,
  failureReason: string,
  context: { hasUserAttachments?: boolean } = {}
): string {
  const hasUserAttachments = context.hasUserAttachments === true
  if (outcome === 'unsupported-file-type' && hasUserAttachments) {
    return '当前平台不支持上传所选附件类型，请切入完整视图核对或移除不兼容的文件。'
  }
  if (outcome === 'upload-failed') {
    const label = failureReason && UPLOAD_FAILED_REASON_LABELS[failureReason]
      ? UPLOAD_FAILED_REASON_LABELS[failureReason]
      : DELIVERY_ERROR_LABELS[outcome]
    return hasUserAttachments ? label.replace(/^群聊记录附件上传失败/, '消息附件上传失败') : label
  }
  if (outcome === 'unavailable' && failureReason && UNAVAILABLE_REASON_LABELS[failureReason]) {
    return UNAVAILABLE_REASON_LABELS[failureReason]
  }
  if ((outcome === 'busy' || outcome === 'no-composer') && failureReason && BUSY_REASON_ERROR_LABELS[failureReason]) {
    return BUSY_REASON_ERROR_LABELS[failureReason]
  }
  return DELIVERY_ERROR_LABELS[outcome] || '发送失败：' + outcome
}

export class GroupManager {
  private readonly deliveries = new Map<string, InternalDelivery[]>()
  private readonly pumping = new Set<string>()
  private readonly lastRoundRobinSpeaker = new Map<string, string>()
  private readonly relayCounters = new Map<string, number>()
  private readonly relayDispatches = new Map<string, number>()
  private readonly relayEpochs = new Map<string, number>()
  private readonly typingEpochs = new Map<string, number>()
  private readonly batchOutcomes = new Map<string, Array<{ agentName: string; status: 'done' | 'failed' | 'cancelled' }>>()
  private readonly activeReplyMessages = new Map<string, InternalDelivery>()
  private readonly activeTasks = new Map<string, GroupTaskContinuation>()
  private readonly archiving = new Set<string>()
  private readonly resetting = new Set<string>()
  private readonly removingAgents = new Set<string>()
  private readonly changingAgentDirectories = new Map<string, string>()
  private readonly changingAgentIdentities = new Map<string, { groupId: string; name?: string }>()
  private readonly commandWaitingReasons = new Map<string, string>()
  private readonly agentErrors = new Map<string, string>()
  private readonly syncNotices = new Map<string, Map<string, GroupSyncNotice>>()
  private readonly questionOrigins = new Map<string, GroupQuestionOrigin>()
  private readonly pendingQuestionTurns = new Map<string, PendingQuestionTurn>()
  private readonly roleSyncUndos = new Map<string, {
    info: GroupRoleSyncUndoInfo
    items: Array<{ agentId: string; name: string; previousPrompt: string; appliedPrompt: string }>
    previousPendingChanges: GroupRosterChange[] | null
  }>()

  constructor(private readonly deps: GroupManagerDeps) {}

  listSummaries(): GroupSummary[] {
    return this.deps.store.listGroups().map(group => {
      const agents = this.deps.store.listAgents(group.id)
      let activeCount = 0
      let taskRunning = false
      let pendingExecutionCount = 0
      let pendingQuestionCount = 0
      let humanVerificationCount = 0
      let humanConfirmationCount = 0
      let loginRequiredCount = 0
      let usageLimitCount = 0
      for (const agent of agents) {
        const runtime = this.deps.getRuntime(agent.sessionId)
        if (!runtime) continue
        if (runtime.isLoaded()) activeCount++
        if (runtime.isTaskRunning()) taskRunning = true
        pendingExecutionCount += runtime.listPendingExecutions().length
        if (runtime.getPendingQuestion()) pendingQuestionCount++
        const verification = runtime.getHumanVerification?.()
        if (verification) {
          humanVerificationCount++
          if (verification.kind === 'confirmation') humanConfirmationCount++
        }
        if (runtime.getLoginRequired?.()) loginRequiredCount++
        if (runtime.getUsageLimit?.()) usageLimitCount++
      }
      const hasActiveDelivery = (this.deliveries.get(group.id) ?? []).some(item =>
        item.status === 'queued' || item.status === 'waiting' || item.status === 'sending' || item.status === 'working'
      )
      const pendingRosterChanges = group.pendingRosterChanges ?? []
      const pendingRosterChangeCount = agents.length > 0 ? pendingRosterChanges.length : 0
      const brokenRoleCount = pendingRosterChangeCount > 0
        ? analyzeMemberRoleImpacts(agents, pendingRosterChanges).filter(item => item.severity === 'broken').length
        : 0
      return {
        id: group.id,
        title: group.title,
        projectId: group.projectId,
        memberCount: agents.length,
        memberSessionIds: agents.map(agent => agent.sessionId),
        activeCount,
        taskRunning: taskRunning || hasActiveDelivery,
        pendingExecutionCount,
        pendingQuestionCount,
        humanVerificationCount,
        humanConfirmationCount,
        loginRequiredCount,
        usageLimitCount,
        pendingRosterChangeCount,
        brokenRoleCount,
        dispatchMode: group.dispatchMode,
        paused: group.paused,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt
      }
    })
  }

  listArchivedSummaries(): ArchivedGroupSummary[] {
    const projects = this.deps.listProjectNames()
    return this.deps.store.listArchivedGroups().map(group => ({
      id: group.id,
      title: group.title,
      projectId: group.projectId,
      projectName: group.projectId ? projects.get(group.projectId) ?? '' : '',
      memberCount: this.deps.store.listAgents(group.id).length,
      createdAt: group.createdAt,
      archivedAt: group.archivedAt!
    }))
  }

  getSnapshot(groupId: string): GroupSnapshot | null {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null) return null
    const agents = this.deps.store.listAgents(groupId)
    const agentStates: GroupAgentRuntimeState[] = agents.map(agent => this.buildAgentState(agent))
    const messages = this.deps.store.listMessages(groupId, 300)
    const list = (this.deliveries.get(groupId) ?? []).map(item => this.publicDelivery(item))
    const noticeMap = this.syncNotices.get(groupId)
    const syncNotices = noticeMap && noticeMap.size > 0 ? Object.fromEntries(noticeMap.entries()) : undefined
    return {
      group,
      agents,
      agentStates,
      messages,
      deliveries: list,
      relayCount: this.relayCounters.get(groupId) ?? 0,
      roleSyncUndo: this.roleSyncUndos.get(groupId)?.info ?? null,
      ...(syncNotices ? { syncNotices } : {})
    }
  }

  createGroup(draft: CreateGroupDraft): AgentGroup {
    const title = normalizeGroupTitle(draft.title) || '新群聊'
    const group = this.deps.store.createGroup({
      title,
      projectId: draft.projectId ?? null,
      dispatchMode: draft.dispatchMode,
      allOrder: draft.allOrder,
      maxRelayTurns: draft.maxRelayTurns,
      localCwd: draft.localCwd ?? '',
      sshHostId: draft.sshHostId ?? '',
      sshCwd: draft.sshCwd ?? ''
    })
    this.deps.store.appendMessage({
      groupId: group.id,
      senderKind: 'system',
      senderName: '系统',
      text: `群聊「${group.title}」已创建。`
    })
    this.deps.onGroupsChanged()
    return group
  }

  expandSessionToGroup(sessionId: string, title?: string): AgentGroup {
    const runtime = this.deps.getRuntime(sessionId)
    if (!runtime || runtime.isDisposed()) throw new Error('来源会话不存在或已关闭。')
    if (runtime.getGroupId()) throw new Error('该会话已属于某个群聊。')
    const groupTitle = normalizeGroupTitle(title) || `${runtime.getTitle() || '会话'} 群聊`
    const group = this.deps.store.createGroup({
      title: groupTitle,
      projectId: runtime.getProjectId(),
      localCwd: runtime.getLocalCwd(),
      sshHostId: runtime.getKind() === 'ssh' ? runtime.getSshHostId() : '',
      sshCwd: runtime.getKind() === 'ssh' ? runtime.getCwd() : ''
    })
    const platformId = runtime.getPlatformId()
    const accountId = runtime.getAccountId(platformId)
    const name = normalizeGroupAgentName(runtime.getTitle()) || '成员 1'
    const agent = this.deps.store.addAgent({
      groupId: group.id,
      sessionId: runtime.id,
      name: isReservedGroupAgentName(name) ? name + ' 1' : name,
      platformId,
      accountId,
      lastSeenGroupSeq: 0
    })
    runtime.setGroupId(group.id)
    this.deps.store.appendMessage({
      groupId: group.id,
      senderKind: 'system',
      senderName: '系统',
      text: `已从单聊扩展为群聊，并集成「${agent.name}」（保留完整历史、终端与工具状态）。`
    })
    this.deps.onSessionsChanged()
    this.deps.onGroupsChanged()
    return group
  }

  updateGroup(groupId: string, patch: UpdateGroupDraft): AgentGroup {
    const existing = this.deps.store.getGroup(groupId)
    if (!existing || existing.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) throw new Error('群聊不可用。')
    if (patch.defaultAgentId !== undefined && patch.defaultAgentId !== null && patch.defaultAgentId !== GROUP_DEFAULT_AGENT_FIRST) {
      const member = this.deps.store.getAgent(patch.defaultAgentId)
      if (!member || member.groupId !== groupId) throw new Error('默认发言 Agent 不属于本群。')
    }
    const updated = this.deps.store.updateGroup(groupId, patch)!
    if (patch.paused !== undefined && patch.paused !== existing.paused ||
      updated.dispatchMode !== existing.dispatchMode ||
      updated.maxRelayTurns !== existing.maxRelayTurns) {
      console.info('[group] group updated', {
        groupId,
        dispatchMode: updated.dispatchMode,
        prevDispatchMode: existing.dispatchMode,
        paused: updated.paused,
        prevPaused: existing.paused,
        maxRelayTurns: updated.maxRelayTurns
      })
    }
    if (patch.paused === true || updated.dispatchMode !== existing.dispatchMode) {
      this.haltPendingRelays(groupId, patch.paused === true ? 'pause' : 'mode-change')
    }
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return updated
  }

  clearProject(projectId: string): void {
    this.deps.store.clearProject(projectId)
    this.deps.onGroupsChanged()
  }

  async resetGroup(groupId: string): Promise<boolean> {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) {
      throw new Error('群聊不可用或正在重置。')
    }
    this.assertGroupDirectoriesIdle(groupId)
    this.resetting.add(groupId)
    const resetAgentIds: string[] = []
    try {
      await this.stopAllInGroup(groupId)
      const agents = this.deps.store.listAgents(groupId)
      const entries = agents.map(agent => ({ agent, runtime: this.deps.getRuntime(agent.sessionId) }))
      const unavailable = entries.filter(item => !item.runtime || item.runtime.isDisposed()).map(item => `「${item.agent.name}」`)
      if (unavailable.length > 0) {
        throw new Error(`以下成员底层会话不可用，未清空群聊记录：${unavailable.join('、')}`)
      }
      const loaded = entries.filter(item => item.runtime!.isLoaded())
      const unloaded = entries.filter(item => !item.runtime!.isLoaded())
      const runBatch = async (batch: typeof entries): Promise<void> => {
        if (!batch.length) return
        const results = await Promise.allSettled(batch.map(item => item.runtime!.resetForGroup()))
        const failures: string[] = []
        results.forEach((result, index) => {
          const agent = batch[index].agent
          if (result.status === 'rejected') {
            const detail = result.reason instanceof Error ? result.reason.message : String(result.reason)
            failures.push(`「${agent.name}」（${detail}）`)
          } else resetAgentIds.push(agent.id)
        })
        if (failures.length > 0) {
          const resync = resetAgentIds.length ? '。已切换的成员下次派发时会重新同步群历史。' : ''
          throw new Error(`以下成员新开对话失败，未清空群聊记录：${failures.join('；')}${resync}`)
        }
      }
      await runBatch(loaded)
      await runBatch(unloaded)

      const reset = this.deps.store.resetGroup(groupId)
      if (!reset) throw new Error('群聊不可用。')
      this.deliveries.delete(groupId)
      this.relayCounters.delete(groupId)
      this.relayDispatches.delete(groupId)
      this.relayEpochs.set(groupId, (this.relayEpochs.get(groupId) ?? 0) + 1)
      this.typingEpochs.set(groupId, (this.typingEpochs.get(groupId) ?? 0) + 1)
      this.lastRoundRobinSpeaker.delete(groupId)
      this.roleSyncUndos.delete(groupId)
      this.syncNotices.delete(groupId)
      this.clearQuestionStateForGroup(groupId)
      this.cleanupBatchOutcomes(groupId)
      for (const agent of agents) {
        this.activeReplyMessages.delete(agent.id)
        this.activeTasks.delete(agent.id)
        this.agentErrors.delete(agent.id)
        this.commandWaitingReasons.delete(agent.sessionId)
      }
      this.deps.store.appendMessage({
        groupId,
        senderKind: 'system',
        senderName: '系统',
        text: '群聊记录已重置，所有成员已切换到新对话，角色配置已保留。'
      })
      console.info('[group] group reset', { groupId, memberCount: agents.length, loadedCount: loaded.length })
      this.deps.onSessionsChanged()
      this.deps.onGroupsChanged()
      this.deps.onGroupSnapshotChanged(groupId)
      return true
    } catch (error) {
      if (resetAgentIds.length > 0) {
        // The group timeline survived, but these members need its context in their new conversations.
        for (const agentId of resetAgentIds) this.deps.store.resetAgentLastSeen(agentId)
        this.deps.onGroupsChanged()
        this.deps.onGroupSnapshotChanged(groupId)
      }
      throw error
    } finally {
      this.resetting.delete(groupId)
    }
  }

  async archiveGroup(groupId: string): Promise<boolean> {
    if (this.archiving.has(groupId) || this.resetting.has(groupId) || this.deps.store.getGroup(groupId)?.archivedAt !== null) return false
    this.assertGroupDirectoriesIdle(groupId)
    this.archiving.add(groupId)
    try {
      await this.stopAllInGroup(groupId)
      const agents = this.deps.store.listAgents(groupId)
      const memberSessionIds = this.deps.store.archiveGroup(groupId)
      for (const agent of agents) {
        this.activeReplyMessages.delete(agent.id)
        this.activeTasks.delete(agent.id)
        this.agentErrors.delete(agent.id)
        this.commandWaitingReasons.delete(agent.sessionId)
      }
      for (const sessionId of memberSessionIds) {
        this.deps.archiveMemberSession(sessionId)
      }
      for (const [agentId, task] of this.activeTasks) {
        if (task.groupId === groupId) this.activeTasks.delete(agentId)
      }
      this.deliveries.delete(groupId)
      this.relayCounters.delete(groupId)
      this.relayDispatches.delete(groupId)
      this.relayEpochs.delete(groupId)
      this.typingEpochs.delete(groupId)
      this.lastRoundRobinSpeaker.delete(groupId)
      this.roleSyncUndos.delete(groupId)
      this.syncNotices.delete(groupId)
      this.clearQuestionStateForGroup(groupId)
      this.cleanupBatchOutcomes(groupId)
      this.deps.onSessionsChanged()
      this.deps.onGroupsChanged()
      return true
    } finally {
      this.archiving.delete(groupId)
    }
  }

  async dissolveGroup(groupId: string): Promise<{ ok: boolean; releasedSessionIds: string[] }> {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) {
      return { ok: false, releasedSessionIds: [] }
    }
    this.assertGroupDirectoriesIdle(groupId)
    for (const pending of this.changingAgentIdentities.values()) {
      if (pending.groupId === groupId) throw new Error('请等待群成员切换平台或账号完成后再解散群聊。')
    }
    const agentsBeforeDissolve = this.deps.store.listAgents(groupId)
    for (const agent of agentsBeforeDissolve) {
      if (this.removingAgents.has(agent.id)) throw new Error('请等待成员移出操作完成后再解散群聊。')
    }
    this.archiving.add(groupId)
    try {
      await this.stopAllInGroup(groupId)
      const agents = this.deps.store.listAgents(groupId)
      const dissolved = this.deps.store.dissolveGroup(groupId)
      if (!dissolved) return { ok: false, releasedSessionIds: [] }
      for (const agent of agents) {
        this.activeReplyMessages.delete(agent.id)
        this.activeTasks.delete(agent.id)
        this.agentErrors.delete(agent.id)
      }
      for (const sessionId of dissolved.memberSessionIds) {
        const runtime = this.deps.getRuntime(sessionId)
        runtime?.setGroupId(null)
        this.deps.resourceLeaseCoordinator.releaseOwner(sessionId)
        this.commandWaitingReasons.delete(sessionId)
        this.clearQuestionStateForSession(sessionId)
      }
      for (const [agentId, task] of this.activeTasks) {
        if (task.groupId === groupId) this.activeTasks.delete(agentId)
      }
      this.deliveries.delete(groupId)
      this.relayCounters.delete(groupId)
      this.relayDispatches.delete(groupId)
      this.relayEpochs.delete(groupId)
      this.typingEpochs.delete(groupId)
      this.lastRoundRobinSpeaker.delete(groupId)
      this.roleSyncUndos.delete(groupId)
      this.syncNotices.delete(groupId)
      this.clearQuestionStateForGroup(groupId)
      this.cleanupBatchOutcomes(groupId)
      this.deps.onSessionsChanged()
      this.deps.onGroupsChanged()
      return { ok: true, releasedSessionIds: dissolved.memberSessionIds }
    } finally {
      this.archiving.delete(groupId)
    }
  }

  unarchiveGroup(groupId: string): boolean {
    const memberSessionIds = this.deps.store.unarchiveGroup(groupId)
    if (!this.deps.store.getGroup(groupId) || this.deps.store.getGroup(groupId)?.archivedAt !== null) return false
    for (const sessionId of memberSessionIds) {
      this.deps.unarchiveMemberSession(sessionId)
    }
    this.deps.onSessionsChanged()
    this.deps.onGroupsChanged()
    return true
  }

  deleteArchivedGroup(groupId: string): boolean {
    const memberSessionIds = this.deps.store.deleteArchivedGroup(groupId)
    if (!memberSessionIds.length) {
      const stillThere = this.deps.store.getGroup(groupId)
      if (stillThere) return false
    }
    for (const sessionId of memberSessionIds) {
      this.deps.purgeArchivedMemberSession(sessionId)
    }
    this.deps.onGroupsChanged()
    return true
  }

  addAgent(groupId: string, draft: AddGroupAgentDraft): GroupAgent {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) throw new Error('群聊不可用。')
    const name = normalizeGroupAgentName(draft.name)
    if (!name) throw new Error('请输入 Agent 名称。')
    this.assertAgentNameNotReserved(groupId, name)
    this.deps.store.assertAgentName(name, this.deps.store.listAgents(groupId))
    const accountId = draft.accountId || DEFAULT_PLATFORM_ACCOUNT_ID
    if (supportsPlatformAccounts(draft.platformId) && !this.deps.listAccounts(draft.platformId)
      .some(account => account.id === accountId && !account.cleanupPending)) throw new Error('所选账号已不可用，请重新选择。')
    if (!supportsPlatformAccounts(draft.platformId) && accountId !== DEFAULT_PLATFORM_ACCOUNT_ID) {
      throw new Error('该平台仅支持默认账号。')
    }

    const requestedLocalCwd = draft.localCwd?.trim() || ''
    if (draft.localCwd !== undefined && !requestedLocalCwd) {
      throw new Error('请输入或选择本机工作目录。')
    }
    if (requestedLocalCwd) {
      if (group.sshHostId) {
        throw new Error('SSH 群聊不支持为新成员指定本机目录。')
      }
      if (!this.deps.worktreeService?.isDirectory(requestedLocalCwd)) {
        throw new Error(`指定的本机工作目录不存在：${requestedLocalCwd}`)
      }
    }
    const existingAgentsBeforeAdd = this.deps.store.listAgents(groupId)
    const runtime = this.deps.createMemberRuntime({
      group,
      platformId: draft.platformId,
      accountId,
      name,
      ...(requestedLocalCwd ? { localCwd: requestedLocalCwd } : {})
    })
    let agent: GroupAgent
    try {
      agent = this.deps.store.addAgent({
        groupId,
        sessionId: runtime.id,
        name,
        color: draft.color,
        rolePrompt: draft.rolePrompt,
        platformId: draft.platformId,
        accountId,
        syncDirectMessages: draft.syncDirectMessages,
        syncTaskResults: draft.syncTaskResults
      })
    } catch (error) {
      this.deps.archiveMemberSession(runtime.id)
      throw error
    }
    if (runtime.getGroupId() !== groupId) runtime.setGroupId(groupId)
    if (!draft.createWorktree) {
      this.recordRosterChange(groupId, {
        id: randomUUID(),
        kind: 'added',
        agentId: agent.id,
        name: agent.name,
        platformId: agent.platformId,
        createdAt: Date.now()
      }, existingAgentsBeforeAdd)
      this.deps.store.appendMessage({
        groupId,
        senderKind: 'system',
        senderName: '系统',
        text: requestedLocalCwd
          ? `已添加成员「${agent.name}」（${agent.platformId}），工作目录：${requestedLocalCwd}。`
          : `已添加成员「${agent.name}」（${agent.platformId}），继承当前群环境配置。`
      })
      this.deps.onSessionsChanged()
      this.deps.onGroupsChanged()
      this.deps.onGroupSnapshotChanged(groupId)
    }
    return agent
  }

  async addAgentAsync(groupId: string, draft: AddGroupAgentDraft): Promise<GroupAgent> {
    let agent = this.addAgent(groupId, draft)
    if (!draft.createWorktree) return agent
    const group = this.deps.store.getGroup(groupId)!
    const runtime = this.deps.getRuntime(agent.sessionId)
    if (!runtime) {
      this.rollbackNewAgent(agent.id)
      throw new Error('Agent 底层会话未就绪。')
    }
    return this.withAgentDirectoryChange(agent, async () => {
      try {
        agent = await this.createAgentWorktreeInternal(group, agent, runtime, {
          branchName: draft.worktreeBranch
        })
      } catch (error) {
        this.rollbackNewAgent(agent.id)
        throw error
      }
      const otherAgents = this.deps.store.listAgents(groupId).filter(item => item.id !== agent.id)
      this.recordRosterChange(groupId, {
        id: randomUUID(),
        kind: 'added',
        agentId: agent.id,
        name: agent.name,
        platformId: agent.platformId,
        createdAt: Date.now()
      }, otherAgents)
      this.deps.store.appendMessage({
        groupId,
        senderKind: 'system',
        senderName: '系统',
        text: `已添加成员「${agent.name}」（${agent.platformId}），并创建独立 Git worktree（分支 ${agent.worktreeBranch}）：${agent.worktreePath}。`
      })
      this.deps.onSessionsChanged()
      this.deps.onGroupsChanged()
      return agent
    })
  }

  private rollbackNewAgent(agentId: string): void {
    const removed = this.deps.store.removeAgent(agentId)
    if (!removed) return
    this.deps.getRuntime(removed.sessionId)?.setGroupId(null)
    this.deps.archiveMemberSession(removed.sessionId)
  }

  addAgentsBatch(groupId: string, drafts: AddGroupAgentDraft[]): GroupAgent[] {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) {
      throw new Error('群聊不可用。')
    }
    if (!Array.isArray(drafts) || drafts.length === 0) {
      throw new Error('请至少添加一个 Agent。')
    }
    if (drafts.length > GROUP_MAX_BATCH_ADD_AGENTS) {
      throw new Error(`单次最多批量创建 ${GROUP_MAX_BATCH_ADD_AGENTS} 个 Agent。`)
    }

    const existingAgentsBeforeBatch = this.deps.store.listAgents(groupId)
    const existingNamesLower = new Set(existingAgentsBeforeBatch.map(agent => agent.name.toLowerCase()))
    const batchNamesLower = new Set<string>()
    const accountsCache = new Map<AccountPlatformId, PlatformAccount[]>()
    const getAccounts = (platformId: AccountPlatformId): PlatformAccount[] => {
      let list = accountsCache.get(platformId)
      if (!list) {
        list = this.deps.listAccounts(platformId)
        accountsCache.set(platformId, list)
      }
      return list
    }

    // Validate the entire batch before creating any runtime or database row.
    const prepared: Array<{
      name: string
      color?: string
      rolePrompt?: string
      platformId: string
      accountId: string
      syncDirectMessages?: boolean
      syncTaskResults?: boolean
      requestedLocalCwd: string
    }> = []

    for (let i = 0; i < drafts.length; i++) {
      const draft = drafts[i]
      if (!draft || typeof draft !== 'object') {
        throw new Error(`第 ${i + 1} 位成员配置无效。`)
      }
      if (draft.createWorktree) {
        throw new Error('批量创建暂不支持同时创建 Git worktree，请在创建后进入单个成员编辑开启。')
      }
      const name = normalizeGroupAgentName(draft.name)
      if (!name) throw new Error(`第 ${i + 1} 位成员名称不能为空。`)
      if (isReservedGroupAgentName(name)) {
        throw new Error(`名称「${name}」保留用于 @全体，请使用其他名称。`)
      }
      this.assertAgentNameNotReserved(groupId, name)
      const lower = name.toLowerCase()
      if (existingNamesLower.has(lower)) {
        throw new Error(`名称「${name}」与本群现有成员重名。`)
      }
      if (batchNamesLower.has(lower)) {
        throw new Error(`本批方案中存在重名成员「${name}」。`)
      }
      batchNamesLower.add(lower)

      const platformId = String(draft.platformId ?? '')
      if (!supportsPlatformAccounts(platformId)) {
        throw new Error(`第 ${i + 1} 位成员「${name}」所选平台不支持：${platformId || '（空）'}。`)
      }
      const accountId = draft.accountId || DEFAULT_PLATFORM_ACCOUNT_ID
      if (!getAccounts(platformId).some(account => account.id === accountId && !account.cleanupPending)) {
        throw new Error(`第 ${i + 1} 位成员「${name}」所选账号已不可用，请重新选择。`)
      }

      if (draft.localCwd !== undefined && typeof draft.localCwd !== 'string') {
        throw new Error(`第 ${i + 1} 位成员「${name}」的工作目录参数无效。`)
      }
      const requestedLocalCwd = typeof draft.localCwd === 'string' ? draft.localCwd.trim() : ''
      if (draft.localCwd !== undefined && !requestedLocalCwd) {
        throw new Error(`第 ${i + 1} 位成员「${name}」的工作目录不能为空。`)
      }
      if (requestedLocalCwd) {
        if (group.sshHostId) {
          throw new Error('SSH 群聊不支持为新成员指定本机目录。')
        }
        if (!this.deps.worktreeService?.isDirectory(requestedLocalCwd)) {
          throw new Error(`指定的本机工作目录不存在：${requestedLocalCwd}`)
        }
      }

      prepared.push({
        name,
        color: draft.color,
        rolePrompt: draft.rolePrompt,
        platformId,
        accountId,
        syncDirectMessages: draft.syncDirectMessages,
        syncTaskResults: draft.syncTaskResults,
        requestedLocalCwd
      })
    }

    const usedColors = existingAgentsBeforeBatch.map(agent => agent.color)
    const created: GroupAgent[] = []
    let currentRuntimeId: string | null = null
    try {
      for (const item of prepared) {
        const color = isGroupColor(item.color) ? item.color : pickNextAgentColor(usedColors)
        usedColors.push(color)
        const runtime = this.deps.createMemberRuntime({
          group,
          platformId: item.platformId,
          accountId: item.accountId,
          name: item.name,
          ...(item.requestedLocalCwd ? { localCwd: item.requestedLocalCwd } : {})
        })
        currentRuntimeId = runtime.id
        const agent = this.deps.store.addAgent({
          groupId,
          sessionId: runtime.id,
          name: item.name,
          color,
          rolePrompt: item.rolePrompt,
          platformId: item.platformId,
          accountId: item.accountId,
          syncDirectMessages: item.syncDirectMessages,
          syncTaskResults: item.syncTaskResults
        })
        currentRuntimeId = null
        created.push(agent)
        if (runtime.getGroupId() !== groupId) runtime.setGroupId(groupId)
      }
    } catch (error) {
      if (currentRuntimeId) {
        try { this.deps.archiveMemberSession(currentRuntimeId) } catch { /* Best-effort rollback. */ }
      }
      for (let i = created.length - 1; i >= 0; i--) {
        try { this.rollbackNewAgent(created[i].id) } catch { /* Best-effort rollback. */ }
      }
      throw error
    }

    // Bootstrapping an empty group creates one coherent team, so don't flag members as unsynced.
    // For non-empty groups, compare every member against the pre-batch peers so the batch is symmetric.
    if (existingAgentsBeforeBatch.length > 0) {
      const peersSnapshot = [...existingAgentsBeforeBatch]
      for (const agent of created) {
        this.recordRosterChange(groupId, {
          id: randomUUID(),
          kind: 'added',
          agentId: agent.id,
          name: agent.name,
          platformId: agent.platformId,
          createdAt: Date.now()
        }, peersSnapshot)
      }
    }

    const summaryList = created
      .map(agent => `${agent.name}·${ACCOUNT_PLATFORMS[agent.platformId as AccountPlatformId]?.label ?? agent.platformId}`)
      .join('、')
    this.deps.store.appendMessage({
      groupId,
      senderKind: 'system',
      senderName: '系统',
      text: `已通过 AI 组队添加 ${created.length} 位成员（${summaryList}），继承当前群环境配置。`
    })
    this.deps.onSessionsChanged()
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return created
  }

  addExistingSessionToGroup(
    groupId: string,
    sessionId: string,
    options: { name?: string; color?: string; rolePrompt?: string } = {}
  ): GroupAgent {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) throw new Error('群聊不可用。')
    const runtime = this.deps.getRuntime(sessionId)
    if (!runtime || runtime.isDisposed()) throw new Error('所选会话不存在或已关闭。')
    if (runtime.getGroupId()) throw new Error('该会话已加入其他群聊。')
    const platformId = runtime.getPlatformId()
    const accountId = runtime.getAccountId(platformId)
    const name = normalizeGroupAgentName(options.name ?? runtime.getTitle()) || '新成员'
    this.assertAgentNameNotReserved(groupId, name)
    const existingAgentsBeforeAdd = this.deps.store.listAgents(groupId)
    const agent = this.deps.store.addAgent({
      groupId,
      sessionId: runtime.id,
      name,
      color: options.color,
      rolePrompt: options.rolePrompt,
      platformId,
      accountId
    })
    runtime.setGroupId(groupId)
    this.recordRosterChange(groupId, {
      id: randomUUID(),
      kind: 'added',
      agentId: agent.id,
      name: agent.name,
      platformId: agent.platformId,
      createdAt: Date.now()
    }, existingAgentsBeforeAdd)
    this.deps.store.appendMessage({
      groupId,
      senderKind: 'system',
      senderName: '系统',
      text: `已拉入现有会话「${agent.name}」（${agent.platformId}），保留原会话历史与终端状态。`
    })
    this.deps.onSessionsChanged()
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return agent
  }

  updateAgent(agentId: string, patch: UpdateGroupAgentDraft): GroupAgent {
    const previous = this.deps.store.getAgent(agentId)
    if (!previous) throw new Error('Agent 已不在群聊中。')
    const targetPlatformId = patch.platformId !== undefined ? String(patch.platformId) : previous.platformId
    const targetAccountId = patch.accountId !== undefined
      ? (String(patch.accountId).trim() || DEFAULT_PLATFORM_ACCOUNT_ID)
      : (targetPlatformId === previous.platformId ? previous.accountId : DEFAULT_PLATFORM_ACCOUNT_ID)
    if (targetPlatformId !== previous.platformId || targetAccountId !== previous.accountId) {
      throw new Error('切换平台或账号请使用异步更新接口。')
    }
    if (patch.name !== undefined) {
      this.assertAgentNameNotReserved(previous.groupId, normalizeGroupAgentName(patch.name), agentId)
    }
    const updated = this.deps.store.updateAgent(agentId, patch)
    if (!updated) throw new Error('Agent 已不在群聊中。')
    if (previous.name !== updated.name) {
      this.handleAgentRenamed(updated.groupId, previous, updated, patch.syncRenamedReferences === true)
    }
    if (previous.rolePrompt !== updated.rolePrompt) {
      this.handleAgentRoleUpdated(updated.groupId, previous, updated)
    }
    if (previous.muted !== updated.muted || previous.name !== updated.name) {
      console.info('[group] agent updated', {
        groupId: updated.groupId,
        agent: updated.name,
        prevName: previous.name,
        muted: updated.muted,
        prevMuted: previous.muted
      })
    }
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(updated.groupId)
    return this.deps.store.getAgent(agentId)!
  }

  async updateAgentAsync(agentId: string, patch: UpdateGroupAgentDraft): Promise<GroupAgent> {
    const previous = this.deps.store.getAgent(agentId)
    if (!previous) throw new Error('Agent 已不在群聊中。')
    const targetPlatformId = patch.platformId !== undefined ? String(patch.platformId) : previous.platformId
    const targetAccountId = patch.accountId !== undefined
      ? (String(patch.accountId).trim() || DEFAULT_PLATFORM_ACCOUNT_ID)
      : (targetPlatformId === previous.platformId ? previous.accountId : DEFAULT_PLATFORM_ACCOUNT_ID)
    const identityChanged = targetPlatformId !== previous.platformId || targetAccountId !== previous.accountId
    if (!identityChanged) return this.updateAgent(agentId, patch)

    const group = this.deps.store.getGroup(previous.groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(group.id) || this.resetting.has(group.id)) {
      throw new Error('群聊不可用。')
    }
    if (this.removingAgents.has(agentId)) throw new Error('成员正在移出群聊。')
    if (this.changingAgentDirectories.has(agentId)) throw new Error('请等待该成员的工作目录操作完成。')
    if (this.changingAgentIdentities.has(agentId)) throw new Error('正在切换该成员的平台或账号，请稍候。')

    const nextName = patch.name === undefined ? undefined : normalizeGroupAgentName(patch.name)
    if (nextName !== undefined) {
      if (!nextName) throw new Error('Agent 名称不能为空。')
      this.assertAgentNameNotReserved(group.id, nextName, agentId)
      this.deps.store.assertAgentName(nextName, this.deps.store.listAgents(group.id).filter(agent => agent.id !== agentId))
    }
    if (supportsPlatformAccounts(targetPlatformId)) {
      const account = this.deps.listAccounts(targetPlatformId).find(item => item.id === targetAccountId && !item.cleanupPending)
      if (!account) throw new Error('所选账号已不可用，请重新选择。')
    } else if (targetAccountId !== DEFAULT_PLATFORM_ACCOUNT_ID) {
      throw new Error('该平台仅支持默认账号。')
    }

    const runtime = this.deps.getRuntime(previous.sessionId)
    if (!runtime || runtime.isDisposed() || runtime.getGroupId() !== group.id) {
      throw new Error('Agent 底层会话不可用。')
    }
    if (!runtime.switchIdentity) throw new Error('当前会话不支持切换平台或账号。')
    const hasActiveDelivery = (this.deliveries.get(group.id) ?? []).some(item =>
      item.agentId === agentId && (item.status === 'sending' || item.status === 'working')
    )
    if (hasActiveDelivery || this.activeReplyMessages.has(agentId) || runtime.isBusy() || runtime.isTaskRunning()) {
      throw new Error('该成员正在发送或执行任务，请等待完成后再切换平台或账号。')
    }

    this.changingAgentIdentities.set(agentId, { groupId: group.id, name: nextName?.toLowerCase() })
    try {
      await runtime.switchIdentity(targetPlatformId, targetAccountId)
      this.deps.store.updateAgentIdentity(agentId, targetPlatformId, targetAccountId)
      const updated = this.deps.store.updateAgent(agentId, patch)
      if (!updated) throw new Error('Agent 已不在群聊中。')
      if (previous.name !== updated.name) {
        this.handleAgentRenamed(group.id, previous, updated, patch.syncRenamedReferences === true)
      }
      if (previous.rolePrompt !== updated.rolePrompt) {
        this.handleAgentRoleUpdated(group.id, previous, updated)
      }
      this.deps.store.resetAgentLastSeen(agentId)
      this.agentErrors.delete(agentId)
      const accountLabel = supportsPlatformAccounts(targetPlatformId)
        ? (this.deps.listAccounts(targetPlatformId).find(item => item.id === targetAccountId)?.label ?? targetAccountId)
        : '默认账号'
      this.deps.store.appendMessage({
        groupId: group.id,
        senderKind: 'system',
        senderName: '系统',
        text: `成员「${updated.name}」已切换为 ${targetPlatformId}（${accountLabel}），下次发言将重新同步群聊上下文。`
      })
      console.info('[group] agent identity switched', {
        groupId: group.id,
        agent: updated.name,
        fromPlatform: previous.platformId,
        fromAccount: previous.accountId,
        toPlatform: targetPlatformId,
        toAccount: targetAccountId
      })
      this.deps.onSessionsChanged()
      this.deps.onGroupsChanged()
      this.deps.onGroupSnapshotChanged(group.id)
      return this.deps.store.getAgent(agentId)!
    } finally {
      this.changingAgentIdentities.delete(agentId)
      this.pump(group.id)
    }
  }

  private assertAgentNameNotReserved(groupId: string, name: string, agentId?: string): void {
    const normalizedName = name.toLowerCase()
    for (const [changingAgentId, pending] of this.changingAgentIdentities) {
      if (pending.groupId === groupId && changingAgentId !== agentId && pending.name === normalizedName) {
        throw new Error('本群有成员正在切换平台或账号并保存同名设定，请使用其他名称或稍后重试。')
      }
    }
  }

  async removeAgent(agentId: string): Promise<boolean> {
    const current = this.deps.store.getAgent(agentId)
    if (!current || this.removingAgents.has(agentId) || this.archiving.has(current.groupId) || this.resetting.has(current.groupId)) return false
    if (this.changingAgentDirectories.has(agentId)) throw new Error('请等待该成员的工作目录操作完成。')
    if (this.changingAgentIdentities.has(agentId)) throw new Error('请等待该成员切换平台或账号完成。')
    this.removingAgents.add(agentId)
    try {
      const items = (this.deliveries.get(current.groupId) ?? []).filter(item => item.agentId === agentId && this.isActive(item))
      for (const item of items) item.abort.abort()
      await Promise.all(items.map(item => this.stopDelivery(item)))
    } finally {
      this.removingAgents.delete(agentId)
    }
    const removed = this.deps.store.removeAgent(agentId)
    if (!removed) return false
    const runtime = this.deps.getRuntime(removed.sessionId)
    runtime?.setGroupId(null)
    this.deps.resourceLeaseCoordinator.releaseOwner(removed.sessionId)
    this.activeReplyMessages.delete(agentId)
    this.agentErrors.delete(agentId)
    this.activeTasks.delete(agentId)
    this.commandWaitingReasons.delete(removed.sessionId)
    if (this.lastRoundRobinSpeaker.get(removed.groupId) === agentId) {
      this.lastRoundRobinSpeaker.delete(removed.groupId)
    }
    this.clearQuestionStateForSession(removed.sessionId)
    this.pruneDeliveries(removed.groupId)
    const remainingAgents = this.deps.store.listAgents(removed.groupId)
    const knownNames = collectKnownMemberNames(remainingAgents, [
      { id: '', kind: 'removed', agentId: current.id, name: current.name, platformId: current.platformId, createdAt: 0 }
    ])
    const refHits = remainingAgents.filter(agent =>
      findMemberNameReferences(agent.rolePrompt, current.name, knownNames).count > 0
    ).length
    this.recordRosterChange(removed.groupId, {
      id: randomUUID(),
      kind: 'removed',
      agentId: current.id,
      name: current.name,
      platformId: current.platformId,
      removedRolePrompt: current.rolePrompt,
      createdAt: Date.now()
    }, remainingAgents)
    const worktreeNote = current.worktreePath
      ? `（独立 worktree 已保留未删除：${current.worktreePath}${current.worktreeBranch ? '，分支 ' + current.worktreeBranch : ''}）`
      : ''
    const refNote = refHits > 0
      ? ` 检测到 ${refHits} 位成员的职责提示词仍引用了「${current.name}」，可通过上方提示同步更新。`
      : ''
    this.deps.store.appendMessage({
      groupId: removed.groupId,
      senderKind: 'system',
      senderName: '系统',
      text: `成员「${current.name}」已移出群聊，底层会话已回到单聊列表。${worktreeNote}${refNote}`
    })
    this.deps.onSessionsChanged()
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(removed.groupId)
    this.pump(removed.groupId)
    return true
  }

  private recordRosterChange(
    groupId: string,
    change: GroupRosterChange,
    peerAgents: readonly GroupAgent[]
  ): void {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null) return
    const existing = group.pendingRosterChanges ?? []
    const hasExistingEntry = existing.some(item => item.agentId === change.agentId)
    if (!hasExistingEntry && change.kind !== 'renamed' && !peerAgents.some(agent => agent.rolePrompt.trim().length > 0)) {
      return
    }
    const next = compactRosterChanges(existing, change)
    this.deps.store.setPendingRosterChanges(groupId, next)
  }

  private handleAgentRenamed(
    groupId: string,
    previous: GroupAgent,
    updated: GroupAgent,
    syncReferences: boolean
  ): void {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null) return
    const allAgents = this.deps.store.listAgents(groupId)
    const knownNames = collectKnownMemberNames(allAgents, [
      { id: '', kind: 'renamed', agentId: updated.id, name: updated.name, previousName: previous.name, platformId: updated.platformId, createdAt: 0 },
      ...(group.pendingRosterChanges ?? [])
    ])
    const existing = group.pendingRosterChanges ?? []
    const existingEntry = existing.find(item => item.agentId === updated.id)

    if (syncReferences) {
      const updates = allAgents
        .map(agent => {
          const replaced = replaceMemberNameReferences(agent.rolePrompt, previous.name, updated.name, knownNames)
          return replaced.changed ? { agentId: agent.id, rolePrompt: replaced.text } : null
        })
        .filter((item): item is { agentId: string; rolePrompt: string } => item !== null)
      if (updates.length > 0) {
        const result = this.deps.store.batchUpdateAgentRoles(groupId, updates)
        if (result.updated.length > 0) {
          const names = result.previous.map(item => item.name)
          this.roleSyncUndos.set(groupId, {
            info: { updatedCount: result.updated.length, updatedNames: names, at: Date.now() },
            items: result.previous,
            previousPendingChanges: null
          })
          this.deps.store.appendMessage({
            groupId,
            senderKind: 'system',
            senderName: '系统',
            text: `成员「${previous.name}」已重命名为「${updated.name}」，并已同步更新 ${result.updated.length} 位成员职责提示词中的名称引用（${names.join('、')}）。`
          })
        }
        if (existingEntry) {
          this.deps.store.setPendingRosterChanges(groupId, compactRosterChanges(existing, {
            id: randomUUID(),
            kind: 'renamed',
            agentId: updated.id,
            name: updated.name,
            previousName: previous.name,
            platformId: updated.platformId,
            createdAt: Date.now()
          }))
        }
        return
      }
    }

    if (allAgents.length <= 1 && !existingEntry) return
    const next = compactRosterChanges(existing, {
      id: randomUUID(),
      kind: 'renamed',
      agentId: updated.id,
      name: updated.name,
      previousName: previous.name,
      platformId: updated.platformId,
      createdAt: Date.now()
    })
    this.deps.store.setPendingRosterChanges(groupId, next)
  }

  private handleAgentRoleUpdated(
    groupId: string,
    previous: GroupAgent,
    updated: GroupAgent
  ): void {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null) return
    const allAgents = this.deps.store.listAgents(groupId)
    const existing = group.pendingRosterChanges ?? []
    const existingEntry = existing.find(item => item.agentId === updated.id)
    if (allAgents.length <= 1 && !existingEntry) return
    const next = compactRosterChanges(existing, {
      id: randomUUID(),
      kind: 'role_updated',
      agentId: updated.id,
      name: updated.name,
      platformId: updated.platformId,
      previousRolePrompt: previous.rolePrompt,
      createdAt: Date.now()
    })
    this.deps.store.setPendingRosterChanges(groupId, next)
  }

  dismissRosterChanges(groupId: string): AgentGroup {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) {
      throw new Error('群聊不可用。')
    }
    const updated = this.deps.store.setPendingRosterChanges(groupId, [])!
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return updated
  }

  applyRoleSync(groupId: string, request: ApplyGroupRoleSyncRequest): ApplyGroupRoleSyncResult {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) {
      throw new Error('群聊不可用。')
    }
    const clearPending = request?.clearPendingChanges !== false
    const previousPendingChanges = [...(group.pendingRosterChanges ?? [])]
    const result = this.deps.store.batchUpdateAgentRoles(groupId, request?.updates ?? [])
    if (clearPending && previousPendingChanges.length > 0) {
      this.deps.store.setPendingRosterChanges(groupId, [])
    }
    let undo: GroupRoleSyncUndoInfo | null = null
    if (result.updated.length > 0) {
      const updatedNames = result.previous.map(item => item.name)
      undo = {
        updatedCount: result.updated.length,
        updatedNames,
        at: Date.now()
      }
      this.roleSyncUndos.set(groupId, {
        info: undo,
        items: result.previous,
        previousPendingChanges: clearPending ? previousPendingChanges : null
      })
      this.deps.store.appendMessage({
        groupId,
        senderKind: 'system',
        senderName: '系统',
        text: `已同步更新 ${result.updated.length} 位成员的职责提示词（${updatedNames.join('、')}），会话未重置，下次发言生效。`
      })
    }
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return {
      updatedCount: result.updated.length,
      updatedNames: result.previous.map(item => item.name),
      undo
    }
  }

  dismissRoleSyncUndo(groupId: string, expectedAt?: number): boolean {
    const entry = this.roleSyncUndos.get(groupId)
    if (!entry) return false
    if (expectedAt !== undefined && entry.info.at !== expectedAt) return false
    this.roleSyncUndos.delete(groupId)
    this.deps.onGroupSnapshotChanged(groupId)
    return true
  }

  undoLastRoleSync(groupId: string): UndoGroupRoleSyncResult {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) {
      throw new Error('群聊不可用。')
    }
    const entry = this.roleSyncUndos.get(groupId)
    if (!entry) {
      return { restoredCount: 0, restoredNames: [], skippedNames: [] }
    }
    const restoreUpdates: Array<{ agentId: string; rolePrompt: string; expectedUpdatedAt: number }> = []
    const skippedNames: string[] = []
    for (const item of entry.items) {
      const current = this.deps.store.getAgent(item.agentId)
      if (!current || current.groupId !== groupId || current.rolePrompt !== item.appliedPrompt) {
        skippedNames.push(item.name)
        continue
      }
      restoreUpdates.push({
        agentId: current.id,
        rolePrompt: item.previousPrompt,
        expectedUpdatedAt: current.updatedAt
      })
    }
    const restored = restoreUpdates.length > 0
      ? this.deps.store.batchUpdateAgentRoles(groupId, restoreUpdates)
      : { updated: [], previous: [] }
    if (entry.previousPendingChanges && entry.previousPendingChanges.length > 0) {
      this.deps.store.setPendingRosterChanges(groupId, entry.previousPendingChanges)
    }
    this.roleSyncUndos.delete(groupId)
    const restoredNames = restored.previous.map(item => item.name)
    if (restored.updated.length > 0) {
      const skipNote = skippedNames.length > 0 ? `；另有 ${skippedNames.join('、')} 已被后续修改，已跳过` : ''
      this.deps.store.appendMessage({
        groupId,
        senderKind: 'system',
        senderName: '系统',
        text: `已撤销上次职责提示词更新（恢复 ${restoredNames.join('、')}${skipNote}）。`
      })
    }
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return {
      restoredCount: restored.updated.length,
      restoredNames,
      skippedNames
    }
  }

  async setAgentWorkingDirectory(agentId: string, cwd: string): Promise<GroupAgent> {
    const agent = this.deps.store.getAgent(agentId)
    if (!agent) throw new Error('Agent 已不在群聊中。')
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(group.id) || this.resetting.has(group.id)) {
      throw new Error('群聊不可用。')
    }
    const target = String(cwd ?? '').trim()
    if (!target) throw new Error('请输入有效的工作目录。')
    const runtime = this.assertRuntimeIdleForCwdChange(agent)
    if (runtime.getKind() === 'local' && this.deps.worktreeService && !this.deps.worktreeService.isDirectory(target)) {
      throw new Error(`目标本机目录不存在：${target}`)
    }
    const setWorkingDirectory = runtime.setWorkingDirectory
    if (!setWorkingDirectory) {
      throw new Error('当前会话不支持切换工作目录。')
    }
    return this.withAgentDirectoryChange(agent, async () => {
      const nextCwd = await setWorkingDirectory.call(runtime, target)
      const clearedWorktree = Boolean(agent.worktreePath && !this.usesWorktree(agent, runtime))
      const updated = clearedWorktree
        ? this.deps.store.updateAgentWorktree(agent.id, { path: '', branch: '', repoRoot: '' })!
        : agent
      this.deps.store.appendMessage({
        groupId: group.id,
        senderKind: 'system',
        senderName: '系统',
        text: `成员「${agent.name}」的工作目录已切换为：${nextCwd}${clearedWorktree ? '（原 worktree 记录已解绑，目录本身未删除）。' : '。'}`
      })
      this.deps.onSessionsChanged()
      this.deps.onGroupsChanged()
      return updated
    })
  }

  async createAgentWorktree(agentId: string, options: GroupWorktreeOptions = {}): Promise<GroupAgent> {
    const agent = this.deps.store.getAgent(agentId)
    if (!agent) throw new Error('Agent 已不在群聊中。')
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(group.id) || this.resetting.has(group.id)) {
      throw new Error('群聊不可用。')
    }
    const runtime = this.assertRuntimeIdleForCwdChange(agent)
    if (agent.worktreePath && this.deps.worktreeService?.isDirectory(agent.worktreePath)) {
      throw new Error(`该成员已绑定独立 worktree：${agent.worktreePath}。如需更换，请先移除原 worktree。`)
    }
    return this.withAgentDirectoryChange(agent, async () => {
      const updated = await this.createAgentWorktreeInternal(group, agent, runtime, options)
      this.deps.store.appendMessage({
        groupId: group.id,
        senderKind: 'system',
        senderName: '系统',
        text: `已为「${updated.name}」创建独立 Git worktree（分支 ${updated.worktreeBranch}）：${updated.worktreePath}。`
      })
      this.deps.onSessionsChanged()
      this.deps.onGroupsChanged()
      return updated
    })
  }

  async getAgentWorktreeStatus(agentId: string): Promise<GroupWorktreeStatus> {
    const agent = this.deps.store.getAgent(agentId)
    if (!agent || !agent.worktreePath) {
      return { exists: false, dirty: false, changedCount: 0, branch: '' }
    }
    if (!this.deps.worktreeService) {
      return { exists: false, dirty: false, changedCount: 0, branch: agent.worktreeBranch }
    }
    return this.deps.worktreeService.getStatus(agent.worktreePath)
  }

  async removeAgentWorktree(agentId: string, options: GroupWorktreeRemoveOptions = {}): Promise<GroupAgent> {
    const agent = this.deps.store.getAgent(agentId)
    if (!agent) throw new Error('Agent 已不在群聊中。')
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(group.id) || this.resetting.has(group.id)) {
      throw new Error('群聊不可用。')
    }
    if (!agent.worktreePath || !agent.worktreeRepoRoot) {
      throw new Error('该成员当前没有绑定独立 worktree。')
    }
    const worktreeService = this.deps.worktreeService
    if (!worktreeService) {
      throw new Error('Git worktree 服务不可用。')
    }
    const runtime = this.assertRuntimeIdleForCwdChange(agent)
    return this.withAgentDirectoryChange(agent, async () => {
      const previousCwd = this.usesWorktree(agent, runtime) ? runtime.getLocalCwd() : ''
      if (previousCwd) {
        if (!runtime.setWorkingDirectory) throw new Error('当前会话不支持切换工作目录。')
        await runtime.setWorkingDirectory(agent.worktreeRepoRoot)
      }
      let result: Awaited<ReturnType<GroupWorktreeService['removeWorktree']>>
      try {
        result = await worktreeService.removeWorktree({
          repoRoot: agent.worktreeRepoRoot,
          worktreePath: agent.worktreePath,
          branch: agent.worktreeBranch,
          deleteBranch: options.deleteBranch,
          force: options.force
        })
      } catch (error) {
        if (previousCwd && worktreeService.isDirectory(previousCwd)) {
          try {
            await runtime.setWorkingDirectory?.(previousCwd)
          } catch (restoreError) {
            throw new Error(`${error instanceof Error ? error.message : String(error)}\n恢复原工作目录失败：${restoreError instanceof Error ? restoreError.message : String(restoreError)}`)
          }
        }
        throw error
      }
      const updated = this.deps.store.updateAgentWorktree(agent.id, { path: '', branch: '', repoRoot: '' })!
      const note = result.branchDeleted ? `分支「${agent.worktreeBranch}」已删除` : result.branchNote
      this.deps.store.appendMessage({
        groupId: group.id,
        senderKind: 'system',
        senderName: '系统',
        text: `已移除「${updated.name}」的独立 worktree（${agent.worktreePath}）${note ? '，' + note : ''}。`
      })
      this.deps.onSessionsChanged()
      this.deps.onGroupsChanged()
      return updated
    })
  }

  async unloadAgentPages(agentId: string): Promise<void> {
    const agent = this.deps.store.getAgent(agentId)
    if (!agent) throw new Error('Agent 已不在群聊中。')
    if (this.resetting.has(agent.groupId)) throw new Error('群聊正在重置。')
    const runtime = this.deps.getRuntime(agent.sessionId)
    if (!runtime) throw new Error('Agent 会话未就绪。')
    await runtime.unloadChatPages()
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  excludedAccountIdsForSession(sessionId: string, platformId: string): ReadonlySet<string> {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return new Set()
    return this.deps.store.occupiedAccountsInGroup(agent.groupId, platformId, agent.id)
  }

  syncAgentIdentityFromSession(sessionId: string, platformId: string, accountId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    try {
      this.deps.store.updateAgentIdentity(agent.id, platformId, accountId)
      this.agentErrors.delete(agent.id)
      this.deps.onGroupsChanged()
      this.deps.onGroupSnapshotChanged(agent.groupId)
    } catch (error) {
      this.agentErrors.set(agent.id, error instanceof Error ? error.message : String(error))
      this.deps.onGroupSnapshotChanged(agent.groupId)
    }
  }

  notifyComposerTyping(groupId: string): void {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.dispatchMode !== 'auto_relay') return
    if (this.haltPendingRelays(groupId, 'composer-typing', { bumpRelayEpoch: false, bumpTypingEpoch: true })) {
      this.deps.onGroupSnapshotChanged(groupId)
    }
  }

  sendUserMessage(groupId: string, draft: SendGroupMessageDraft): GroupMessage {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) throw new Error('群聊不可用。')
    const text = String(draft.text ?? '').trim()
    const rawFiles = draft.files ?? []
    if (!Array.isArray(rawFiles) || (rawFiles.length > 0 && !validGroupFiles(rawFiles))) {
      throw new Error(`附件无效：每条消息最多 ${GROUP_MAX_FILES} 个，单个不超过 20 MB，合计不超过 25 MB。`)
    }
    if (!text && rawFiles.length === 0) throw new Error('请输入消息内容或添加附件。')
    if (text.length > GROUP_USER_TEXT_MAX) throw new Error(`消息长度不能超过 ${GROUP_USER_TEXT_MAX} 个字符。`)

    const agents = this.deps.store.listAgents(groupId)
    if (!agents.length) throw new Error('群里还没有 Agent，请先点击「添加 Agent」。')

    const parsed = parseGroupMentions(text, agents)
    const agentById = new Map(agents.map(agent => [agent.id, agent]))
    const mentionAll = Boolean(draft.targetAll || parsed.mentionAll)
    const explicitIds = new Set([...parsed.agentIds, ...(draft.targetAgentIds ?? [])])
    if (!mentionAll && [...explicitIds].some(id => !agentById.has(id))) {
      throw new Error('部分点名成员已移出群聊，请重新确认收件成员。')
    }

    // Safety interlock: a fresh user turn cancels stale auto-relay hops and resets the budget.
    this.haltPendingRelays(groupId, 'user-message')
    const currentEpoch = this.relayEpochs.get(groupId) ?? 0
    this.relayCounters.set(groupId, 0)
    this.relayDispatches.set(groupId, 0)
    if (group.paused) this.deps.store.updateGroup(groupId, { paused: false })

    let targets: GroupAgent[] = []
    let kind: GroupDeliveryKind = 'user'
    if (mentionAll) {
      targets = agents.filter(agent => !agent.muted)
      kind = 'all'
    } else if (explicitIds.size > 0) {
      targets = [...explicitIds].map(id => agentById.get(id)!)
      kind = 'user'
    } else if (group.dispatchMode === 'round_robin') {
      const next = nextRoundRobinAgent(agents, this.lastRoundRobinSpeaker.get(groupId) ?? null)
      if (next) targets = [next]
      kind = 'round_robin'
    } else {
      let fallback: GroupAgent | undefined
      if (group.defaultAgentId === GROUP_DEFAULT_AGENT_FIRST) {
        fallback = agents.find(agent => !agent.muted)
      } else if (group.defaultAgentId) {
        fallback = agents.find(agent => agent.id === group.defaultAgentId && !agent.muted)
          ?? agents.find(agent => !agent.muted)
      } else {
        const lastSpeakerId = this.deps.store.latestUnmutedAgentSpeakerId(groupId)
        fallback = agents.find(agent => agent.id === lastSpeakerId)
          ?? agents.find(agent => !agent.muted)
      }
      if (fallback) targets = [fallback]
      kind = 'user'
    }

    const message = this.deps.store.appendMessage({
      groupId,
      senderKind: 'user',
      senderName: '我',
      targetAgentIds: targets.map(agent => agent.id),
      targetAll: mentionAll,
      text,
      attachments: rawFiles.length > 0 ? rawFiles : undefined,
      status: 'done'
    })
    const userAttachmentIds = (message.attachments ?? []).map(item => item.id).slice(0, GROUP_MAX_FILES)

    if (!targets.length) {
      this.deps.store.appendMessage({
        groupId,
        senderKind: 'system',
        senderName: '系统',
        text: '当前没有可发言的未静音成员，请取消静音或显式 @ 某个 Agent。'
      })
      this.deps.onGroupSnapshotChanged(groupId)
      return message
    }

    const effectiveOrder: GroupAllOrder = isGroupAllOrder(draft.dispatchOrder) ? draft.dispatchOrder : group.allOrder
    const isParallelBatch = targets.length > 1 && effectiveOrder === 'parallel'
    const batchId = randomUUID()
    const serialBatchId = targets.length > 1 && effectiveOrder === 'serial' ? batchId : null
    console.info('[group] user message dispatched', {
      groupId,
      seq: message.seq,
      dispatchMode: group.dispatchMode,
      paused: group.paused,
      kind,
      mentionAll,
      order: effectiveOrder,
      parallel: isParallelBatch,
      attachmentCount: userAttachmentIds.length,
      targets: targets.map(agent => agent.name)
    })
    const shouldInterruptTargets = mentionAll || explicitIds.size > 0
    if (shouldInterruptTargets) {
      for (const target of targets) {
        this.interruptAgentDeliveries(groupId, target.id, '已被新的 @ 消息打断。')
      }
      // Stop stale auto-relay turns still running from earlier epochs while keeping other direct user turns intact.
      this.interruptStaleRelays(groupId, currentEpoch, '已被新的 @ 消息打断。')
    }
    for (const target of targets) {
      this.activeTasks.delete(target.id)
      this.enqueueDelivery({
        groupId,
        agent: target,
        sourceMessage: message,
        kind,
        triggerText: text,
        triggerSenderName: '用户',
        relayDepth: 0,
        force: explicitIds.has(target.id) && !mentionAll,
        batchId,
        serialBatchId,
        peerAgentNames: isParallelBatch ? targets.filter(item => item.id !== target.id).map(item => item.name) : [],
        userAttachmentIds
      }, false)
    }
    this.pump(groupId)
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return message
  }

  forceAgentSpeak(groupId: string, agentId: string, hint = '请结合上方群消息发言。'): void {
    const group = this.deps.store.getGroup(groupId)
    const agent = this.deps.store.getAgent(agentId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId) || !agent || agent.groupId !== groupId) throw new Error('目标 Agent 不存在。')
    const message = this.deps.store.appendMessage({
      groupId,
      senderKind: 'system',
      senderName: '系统',
      text: `已点名「${agent.name}」强制发言。`
    })
    this.interruptAgentDeliveries(groupId, agent.id, '已被强制发言打断。', { skipBarriers: true })
    this.activeTasks.delete(agent.id)
    this.enqueueDelivery({
      groupId,
      agent,
      sourceMessage: message,
      kind: 'force',
      triggerText: hint,
      triggerSenderName: '用户',
      relayDepth: 0,
      force: true
    })
    this.deps.onGroupSnapshotChanged(groupId)
  }

  retryMessageDelivery(groupId: string, messageId: string): void {
    const group = this.deps.store.getGroup(groupId)
    const message = this.deps.store.getMessage(messageId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId) || !message || message.groupId !== groupId) throw new Error('消息不存在。')
    if (message.senderKind !== 'agent' || !message.senderAgentId || !['failed', 'stopped', 'cancelled'].includes(message.status)) {
      throw new Error('仅支持重试已失败或中断的 Agent 回复。')
    }
    const agent = this.deps.store.getAgent(message.senderAgentId)
    if (!agent) throw new Error('对应 Agent 已移出群聊。')
    const source = message.replyToSeq
      ? this.deps.store.getMessageBySeq(groupId, message.replyToSeq) ?? message
      : message
    this.clearSyncNotice(groupId, message.id)
    this.activeTasks.delete(agent.id)
    this.deps.store.updateMessage(message.id, {
      status: 'queued',
      error: '',
      executions: [],
      conversationId: null,
      baselineReplyId: null,
      externalReplyId: null,
      expectedPromptHint: ''
    })
    this.enqueueDelivery({
      groupId,
      agent,
      sourceMessage: source,
      kind: 'retry',
      triggerText: source.senderKind === 'system' ? '请继续处理上一条群消息。' : source.senderKind === 'agent' ? neutralizeForeignCodeBlocks(source.text) : source.text,
      triggerSenderName: source.senderName || '用户',
      relayDepth: 0,
      force: true,
      existingReplyMessageId: message.id,
      userAttachmentIds: this.resolveOriginUserAttachmentIds(groupId, source)
    })
    this.deps.onGroupSnapshotChanged(groupId)
  }

  async cancelDelivery(groupId: string, deliveryId: string): Promise<boolean> {
    const item = this.deliveries.get(groupId)?.find(entry => entry.id === deliveryId)
    if (!item || !this.isActive(item) || item.abort.signal.aborted) return false
    item.abort.abort()
    await this.stopDelivery(item)
    return true
  }

  async stopAllInGroup(groupId: string): Promise<void> {
    const items = (this.deliveries.get(groupId) ?? []).filter(item => this.isActive(item))
    for (const item of items) item.abort.abort()
    this.haltPendingRelays(groupId, 'stop-all')
    const results = await Promise.allSettled(items.map(item => this.stopDelivery(item)))
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }

  private stopDelivery(item: InternalDelivery): Promise<void> {
    item.stopping ??= this.stopDeliveryOnce(item)
    return item.stopping
  }

  private async stopDeliveryOnce(item: InternalDelivery): Promise<void> {
    const wasWorking = item.status === 'working'
    const outcome = item.sending ? await item.sending : undefined
    const agent = this.deps.store.getAgent(item.agentId)
    const runtime = agent && this.deps.getRuntime(agent.sessionId)
    let stopped: FocusStopOutcome | undefined
    try {
      if (runtime && (wasWorking || outcome === 'ok' || outcome === 'unknown' || outcome === 'stuck')) {
        stopped = await runtime.stopGroupGeneration(item.id, item.interruptReason)
      }
      if ((stopped && stopped !== 'ok') || (!wasWorking && (outcome === 'unknown' || outcome === 'stuck'))) {
        throw new Error('消息可能已提交或生成尚未停止，请切入成员原始视图核对。')
      }
      this.finishDelivery(item, 'cancelled', wasWorking || outcome === 'ok' ? 'stopped' : 'cancelled',
        item.interruptReason ?? (wasWorking || outcome === 'ok' ? '本轮已停止。' : '已取消发送。'))
    } catch (error) {
      this.finishDelivery(item, 'failed', 'stopped', error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  async runExecution(groupId: string, sessionId: string, messageId: string): Promise<void> {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || agent.groupId !== groupId || this.archiving.has(groupId) || this.removingAgents.has(agent.id)) {
      throw new Error('该执行请求在此群聊中已不可用。')
    }
    const runtime = this.deps.getRuntime(sessionId)
    if (!runtime) throw new Error('Agent 会话不可用。')
    await runtime.runExecutionFromGroup(messageId)
    this.deps.onGroupSnapshotChanged(groupId)
  }

  async skipExecution(groupId: string, sessionId: string, messageId: string): Promise<void> {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || agent.groupId !== groupId || this.archiving.has(groupId) || this.removingAgents.has(agent.id)) {
      throw new Error('该执行请求在此群聊中已不可用。')
    }
    const runtime = this.deps.getRuntime(sessionId)
    if (!runtime) throw new Error('Agent 会话不可用。')
    await runtime.skipExecutionFromGroup(messageId)
    this.deps.onGroupSnapshotChanged(groupId)
  }

  async answerQuestion(groupId: string, sessionId: string, messageId: string, answer: string, owner?: TaskQuestionRequest): Promise<void> {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || agent.groupId !== groupId || this.archiving.has(groupId) || this.resetting.has(groupId) || this.removingAgents.has(agent.id)) {
      throw new Error('该待回答问题在此群聊中已不可用。')
    }
    const runtime = this.deps.getRuntime(sessionId)
    if (!runtime || runtime.isDisposed()) throw new Error('Agent 会话不可用。')
    await runtime.answerQuestionFromGroup(messageId, answer, owner)
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
  }

  async cancelQuestion(groupId: string, sessionId: string, messageId: string, owner?: TaskQuestionRequest): Promise<void> {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || agent.groupId !== groupId || this.archiving.has(groupId) || this.resetting.has(groupId) || this.removingAgents.has(agent.id)) {
      throw new Error('该待回答问题在此群聊中已不可用。')
    }
    const runtime = this.deps.getRuntime(sessionId)
    if (!runtime || runtime.isDisposed()) throw new Error('Agent 会话不可用。')
    await runtime.cancelQuestionFromGroup(messageId, owner)
    this.clearQuestionState(sessionId, messageId)
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
  }

  clearQuestionState(sessionId: string, messageId: string): void {
    this.questionOrigins.delete(this.questionOriginKey(sessionId, messageId))
    for (const [turnId, pending] of this.pendingQuestionTurns) {
      if (pending.sessionId === sessionId && pending.questionMessageId === messageId) {
        this.pendingQuestionTurns.delete(turnId)
      }
    }
  }

  prepareQuestionTurn(sessionId: string, questionMessageId: string, fromGroupModal = false): string | undefined {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || this.removingAgents.has(agent.id)) return undefined
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(group.id) || this.resetting.has(group.id)) {
      return undefined
    }
    const origin = this.questionOrigins.get(this.questionOriginKey(sessionId, questionMessageId)) ?? null
    if (!origin && !fromGroupModal) return undefined
    const turnId = randomUUID()
    this.pendingQuestionTurns.set(turnId, {
      groupId: group.id,
      agentId: agent.id,
      sessionId,
      questionMessageId,
      origin
    })
    return turnId
  }

  onAgentQuestionTurnCancelled(sessionId: string, groupTurnId: string): void {
    const pending = this.pendingQuestionTurns.get(groupTurnId)
    if (pending && pending.sessionId === sessionId) {
      this.pendingQuestionTurns.delete(groupTurnId)
    }
  }

  onAgentQuestionAnswered(
    sessionId: string,
    groupTurnId: string,
    answerText: string,
    conversationId: string | null
  ): boolean {
    const pending = this.pendingQuestionTurns.get(groupTurnId)
    if (!pending || pending.sessionId !== sessionId) return false
    this.clearQuestionState(sessionId, pending.questionMessageId)
    const group = this.deps.store.getGroup(pending.groupId)
    const agent = this.deps.store.getAgent(pending.agentId)
    if (!group || group.archivedAt !== null || this.archiving.has(group.id) || this.resetting.has(group.id) ||
      !agent || agent.groupId !== group.id || this.removingAgents.has(agent.id)) {
      return false
    }
    const previousActive = this.activeReplyMessages.get(agent.id)
    if (previousActive && !previousActive.abort.signal.aborted) {
      if (pending.origin && previousActive.id === pending.origin.sourceDeliveryId) {
        previousActive.abort.abort()
        const existingReply = this.deps.store.getMessage(previousActive.replyMessageId)
        const preservedText = existingReply?.text.trim()
          ? existingReply.text
          : (pending.origin.questionSummaryText || '（已向你发起提问）')
        this.deps.store.updateMessage(previousActive.replyMessageId, {
          text: preservedText,
          status: 'done',
          error: '',
          ...(conversationId ? { conversationId } : {})
        })
        this.clearSyncNotice(group.id, previousActive.replyMessageId)
        previousActive.status = 'done'
        previousActive.waitingReason = ''
        this.recordBatchOutcome(previousActive, 'done')
        this.activeReplyMessages.delete(agent.id)
        this.pruneDeliveries(group.id)
      } else {
        previousActive.abort.abort()
        this.finishDelivery(previousActive, 'failed', 'stopped', '已提交问题回答，原群聊等待已结束。')
      }
    }

    const trimmedAnswer = answerText.trim() || '（已提交回答）'
    const userMessage = this.deps.store.appendMessage({
      groupId: group.id,
      senderKind: 'user',
      senderName: `我 → ${agent.name}（回答提问）`,
      targetAgentIds: [agent.id],
      text: trimmedAnswer,
      status: 'done'
    })
    const currentEpoch = this.relayEpochs.get(group.id) ?? 0
    const origin = pending.origin
    const sameEpoch = origin !== null && origin.relayEpoch === currentEpoch
    const delivery = this.enqueueDelivery({
      groupId: group.id,
      agent,
      sourceMessage: userMessage,
      kind: sameEpoch && origin.isRelayKind ? 'relay' : 'user',
      triggerText: trimmedAnswer,
      triggerSenderName: '用户',
      relayDepth: sameEpoch ? origin.relayDepth : 0,
      force: true,
      deliveryId: groupTurnId,
      initialStatus: 'working',
      batchId: sameEpoch ? origin.batchId : randomUUID(),
      serialBatchId: sameEpoch ? origin.serialBatchId : null,
      originBatchId: sameEpoch ? origin.originBatchId : null,
      relayMode: sameEpoch && origin.relayMode ? origin.relayMode : undefined,
      peerAgentNames: sameEpoch ? origin.peerAgentNames : [],
      userAttachmentIds: sameEpoch ? origin.userAttachmentIds : []
    }, false)
    delivery.attempt = 1
    delivery.coveredSeq = Math.max(agent.lastSeenGroupSeq, userMessage.contextSeq ?? userMessage.seq)
    this.agentErrors.delete(agent.id)
    this.activeReplyMessages.set(agent.id, delivery)
    this.activeTasks.set(agent.id, {
      groupId: group.id,
      agentId: agent.id,
      sessionId,
      conversationId: conversationId ?? this.deps.getRuntime(sessionId)?.getConversationId() ?? null,
      originTurnId: groupTurnId,
      relayEpoch: delivery.relayEpoch,
      typingEpoch: delivery.typingEpoch,
      relayDepth: delivery.relayDepth,
      batchId: delivery.batchId,
      serialBatchId: delivery.serialBatchId,
      originBatchId: delivery.originBatchId,
      relayMode: delivery.relayMode,
      peerAgentNames: [...delivery.peerAgentNames],
      isRelayKind: delivery.kind === 'relay',
      userAttachmentIds: [...delivery.userAttachmentIds],
      sourceSeq: userMessage.seq,
      sourceReplyMessageId: delivery.replyMessageId,
      coveredSeq: delivery.coveredSeq,
      lastExternalReplyId: this.activeTasks.get(agent.id)?.lastExternalReplyId ?? null
    })
    this.deps.store.updateMessage(delivery.replyMessageId, {
      ...(conversationId ? { conversationId } : {}),
      expectedPromptHint: extractGroupPromptHint(trimmedAnswer)
    })
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(group.id)
    return true
  }

  onAgentTaskContinued(
    sessionId: string,
    text: string,
    conversationId: string | null,
    reason: 'user' | 'clarification' | 'auto'
  ): string | undefined {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || this.removingAgents.has(agent.id)) return undefined
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(group.id) || this.resetting.has(group.id)) {
      return undefined
    }
    const task = this.activeTasks.get(agent.id)
    if (!task || task.groupId !== group.id) return undefined
    const previousActive = this.activeReplyMessages.get(agent.id)
    if (reason === 'auto' && previousActive && !previousActive.abort.signal.aborted) return undefined
    if (previousActive && !previousActive.abort.signal.aborted) {
      previousActive.abort.abort()
      const existingReply = this.deps.store.getMessage(previousActive.replyMessageId)
      const preservedText = existingReply?.text.trim() ?? ''
      if (preservedText) {
        this.deps.store.updateMessage(previousActive.replyMessageId, {
          text: preservedText,
          status: 'done',
          error: '',
          ...(conversationId ? { conversationId } : {})
        })
        this.clearSyncNotice(group.id, previousActive.replyMessageId)
        previousActive.status = 'done'
        previousActive.waitingReason = ''
        this.recordBatchOutcome(previousActive, 'done')
      } else {
        previousActive.status = 'cancelled'
        previousActive.waitingReason = ''
        previousActive.error = '已在原网页继续对话，本条等待已结束。'
        this.recordBatchOutcome(previousActive, 'cancelled')
        this.deps.store.updateMessage(previousActive.replyMessageId, {
          status: 'stopped',
          error: previousActive.error
        })
      }
      this.activeReplyMessages.delete(agent.id)
      this.pruneDeliveries(group.id)
    }

    let sourceMessage: GroupMessage
    let triggerText = text.trim()
    let triggerSenderName = task.isRelayKind ? '群成员' : '用户'
    if (reason === 'user' || reason === 'clarification') {
      const displayText = triggerText || '（发送了附件）'
      sourceMessage = this.deps.store.appendMessage({
        groupId: group.id,
        senderKind: 'user',
        senderName: reason === 'clarification' ? `我 → ${agent.name}（回答提问）` : `我 → ${agent.name}（继续任务）`,
        targetAgentIds: [agent.id],
        text: displayText,
        status: 'done'
      })
      triggerText = displayText
      triggerSenderName = '用户'
    } else {
      sourceMessage = this.deps.store.getMessageBySeq(group.id, task.sourceSeq)
        ?? this.deps.store.getMessage(task.sourceReplyMessageId)
        ?? this.deps.store.listMessages(group.id, 1).at(-1)!
      if (!sourceMessage) return undefined
    }

    const deliveryId = randomUUID()
    const typingEpoch = reason === 'auto' ? task.typingEpoch : (this.typingEpochs.get(group.id) ?? 0)
    const delivery = this.enqueueDelivery({
      groupId: group.id,
      agent,
      sourceMessage,
      kind: task.isRelayKind ? 'relay' : 'user',
      triggerText,
      triggerSenderName,
      relayDepth: task.relayDepth,
      force: true,
      deliveryId,
      initialStatus: 'working',
      batchId: task.batchId,
      serialBatchId: task.serialBatchId,
      originBatchId: task.originBatchId,
      relayMode: task.relayMode ?? undefined,
      peerAgentNames: [...task.peerAgentNames],
      userAttachmentIds: [...task.userAttachmentIds]
    }, false)
    delivery.attempt = 1
    delivery.relayEpoch = task.relayEpoch
    delivery.typingEpoch = typingEpoch
    delivery.coveredSeq = reason === 'auto'
      ? task.coveredSeq
      : Math.max(agent.lastSeenGroupSeq, sourceMessage.contextSeq ?? sourceMessage.seq)
    this.agentErrors.delete(agent.id)
    this.activeReplyMessages.set(agent.id, delivery)
    this.activeTasks.set(agent.id, {
      ...task,
      conversationId: conversationId ?? task.conversationId,
      originTurnId: reason === 'auto' ? task.originTurnId : deliveryId,
      typingEpoch,
      sourceSeq: reason === 'auto' ? task.sourceSeq : sourceMessage.seq,
      sourceReplyMessageId: delivery.replyMessageId,
      coveredSeq: delivery.coveredSeq
    })
    this.deps.store.updateMessage(delivery.replyMessageId, {
      ...(conversationId ? { conversationId } : {}),
      ...(reason === 'auto' ? {} : { expectedPromptHint: extractGroupPromptHint(triggerText) })
    })
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(group.id)
    return deliveryId
  }

  bindAgentTaskConversation(sessionId: string, conversationId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || !conversationId) return
    const task = this.activeTasks.get(agent.id)
    if (task) task.conversationId = conversationId
  }

  clearAgentTask(sessionId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    this.activeTasks.delete(agent.id)
  }

  /** Whether a settled reply explicitly ended this agent's turn with a valid auto-relay marker. */
  shouldEndTaskForHandoff(sessionId: string, text: string): boolean {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return false
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null || this.resetting.has(group.id)) return false
    if (group.dispatchMode !== 'auto_relay') return false
    const agents = this.deps.store.listAgents(group.id)
    return extractRelayAction(text, agent.id, agents).targetIds.length > 0
  }

  /** Whether finalizing this agent's active delivery will immediately release a waiting parallel 【汇总】 barrier. */
  willReleaseJoinBarrier(sessionId: string, groupTurnId: string): boolean {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return false
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null || this.resetting.has(group.id)) return false
    if (group.dispatchMode !== 'auto_relay') return false
    const active = this.activeReplyMessages.get(agent.id)
    if (!active || active.id !== groupTurnId || active.groupId !== group.id || !active.batchId || active.abort.signal.aborted) {
      return false
    }
    const list = this.deliveries.get(group.id) ?? []
    const hasWaitingBarrier = list.some(item =>
      item !== active &&
      !item.abort.signal.aborted &&
      item.status === 'waiting' &&
      item.waitForBatchId === active.batchId
    )
    if (!hasWaitingBarrier) return false
    return !list.some(other =>
      other !== active &&
      other.batchId === active.batchId &&
      this.isActive(other)
    )
  }

  onAgentSendAnchored(sessionId: string, groupTurnId: string, conversationId: string | null, baselineReplyId: string | null): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    const delivery = (this.deliveries.get(agent.groupId) ?? []).find(item => item.id === groupTurnId && item.agentId === agent.id)
    if (!delivery) return
    const patch: { conversationId?: string | null; baselineReplyId?: string | null } = {
      baselineReplyId: baselineReplyId ?? null
    }
    if (conversationId) patch.conversationId = conversationId
    this.deps.store.updateMessage(delivery.replyMessageId, patch)
  }

  onAgentTurnConversationBound(sessionId: string, groupTurnId: string, conversationId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || !conversationId) return
    const delivery = (this.deliveries.get(agent.groupId) ?? []).find(item => item.id === groupTurnId && item.agentId === agent.id)
    if (!delivery) return
    this.deps.store.updateMessage(delivery.replyMessageId, { conversationId })
  }

  onAgentLateReplyAvailable(
    sessionId: string,
    groupTurnId: string | undefined,
    conversationId: string | null,
    baselineReplyId: string | null,
    externalReplyId: string
  ): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || !conversationId || !externalReplyId) return
    if (this.deps.store.hasExternalReply(agent.groupId, agent.id, conversationId, externalReplyId)) return
    const target = this.findPendingAnchorMessage(agent, groupTurnId, conversationId, baselineReplyId)
    if (!target) return
    this.setSyncNotice(agent.groupId, target.id, {
      assistantId: externalReplyId,
      message: '检测到原网页已有新回复，点击「核对/同步」回填到群聊。',
      at: Date.now()
    })
    this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  async onAgentPageReloaded(sessionId: string, conversationId: string | null): Promise<void> {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || !conversationId) return
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null || this.resetting.has(group.id)) return
    const runtime = this.deps.getRuntime(sessionId)
    if (!runtime || runtime.isDisposed()) return
    const pending = this.deps.store.listPendingSyncMessages(agent.groupId, agent.id, conversationId)
      .find(msg => Boolean(msg.baselineReplyId))
    if (!pending) return
    await runtime.attachGroupLateReplyMonitor?.(pending.baselineReplyId ?? null, null)
    const snapshot = await runtime.readGroupSyncSnapshot?.({
      baselineReplyId: pending.baselineReplyId ?? null,
      expectedPromptHint: pending.expectedPromptHint ?? '',
      maxTurns: 6
    })
    if (!snapshot || !snapshot.baselineFound) return
    const unsynced = snapshot.turnsAfterBaseline.filter(turn =>
      !turn.isGenerating &&
      turn.assistantText.trim() !== '' &&
      !this.deps.store.hasExternalReply(agent.groupId, agent.id, conversationId, turn.assistantId)
    )
    if (unsynced.length > 0) {
      this.setSyncNotice(agent.groupId, pending.id, {
        assistantId: unsynced.at(-1)!.assistantId,
        message: unsynced.length === 1
          ? '刷新后检测到原网页已有新回复，点击「核对/同步」回填到群聊。'
          : `刷新后检测到原网页新增了 ${unsynced.length} 条回复，点击「核对/同步」选择回填。`,
        at: Date.now()
      })
      this.deps.onGroupSnapshotChanged(agent.groupId)
    } else if (snapshot.generating === 'active') {
      this.setSyncNotice(agent.groupId, pending.id, {
        assistantId: '',
        message: '刷新后原网页仍在生成中，完成后将提示同步。',
        at: Date.now()
      })
      this.deps.onGroupSnapshotChanged(agent.groupId)
    }
  }

  async syncMessageFromPage(
    groupId: string,
    messageId: string,
    options: GroupSyncMessageOptions = {}
  ): Promise<GroupSyncMessageResult> {
    const group = this.deps.store.getGroup(groupId)
    const message = this.deps.store.getMessage(messageId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId) || !message || message.groupId !== groupId) {
      return { outcome: 'unavailable', message: '群聊或消息不存在。' }
    }
    if (message.senderKind !== 'agent' || !message.senderAgentId) {
      return { outcome: 'unavailable', message: '仅支持从原网页同步 Agent 回复。' }
    }
    if (message.status === 'done' && message.externalReplyId && !options.externalReplyId) {
      return { outcome: 'already-synced', message: '该条回复已与原网页同步。' }
    }
    const agent = this.deps.store.getAgent(message.senderAgentId)
    if (!agent || agent.groupId !== groupId) {
      return { outcome: 'unavailable', message: '对应成员已不在群聊中。' }
    }
    const runtime = this.deps.getRuntime(agent.sessionId)
    if (!runtime || runtime.isDisposed()) {
      return { outcome: 'unavailable', message: '对应成员底层会话不可用。' }
    }
    if (!runtime.readGroupSyncSnapshot) {
      return { outcome: 'unavailable', message: '当前会话不支持读取原网页快照。' }
    }
    runtime.ensureLoadedForGroup(this.deps.getLastSlotBounds())
    if (options.reload && runtime.reloadGroupPageAndWait) {
      const reloaded = await runtime.reloadGroupPageAndWait()
      if (!reloaded) {
        return { outcome: 'unavailable', message: '刷新原网页超时或失败，请切入成员视图确认。' }
      }
    }
    const liveConversationId = runtime.getConversationId()
    if (message.conversationId && liveConversationId && message.conversationId !== liveConversationId) {
      return {
        outcome: 'conversation-mismatch',
        message: '该成员当前打开的已不是发送时的原对话，请先切回原对话再同步。'
      }
    }
    const snapshot = await runtime.readGroupSyncSnapshot({
      baselineReplyId: message.baselineReplyId ?? null,
      expectedPromptHint: message.expectedPromptHint ?? '',
      maxTurns: 6
    })
    if (!snapshot) {
      return { outcome: 'unavailable', message: '未能读取原网页状态，请确认页面加载完成后重试。' }
    }
    const conversationId = message.conversationId || snapshot.conversationId || liveConversationId
    const filterUnsynced = (list: GroupSyncSnapshot['recentTurns']) =>
      list.filter(turn =>
        !turn.isGenerating &&
        turn.assistantText.trim() !== '' &&
        !(conversationId && this.deps.store.hasExternalReply(groupId, agent.id, conversationId, turn.assistantId))
      )

    if (options.externalReplyId) {
      const target = [...snapshot.turnsAfterBaseline, ...snapshot.recentTurns]
        .find(turn => turn.assistantId === options.externalReplyId)
      if (!target || target.isGenerating || !target.assistantText.trim()) {
        return { outcome: 'no-new-reply', baselineFound: snapshot.baselineFound, message: '未找到所选的已完成回复，请刷新后重试。' }
      }
      if (conversationId && this.deps.store.hasExternalReply(groupId, agent.id, conversationId, target.assistantId)) {
        return { outcome: 'already-synced', message: '该条原网页回复已经同步过了。' }
      }
      return this.applySyncedTurns(group, agent, message, conversationId, [target])
    }

    if (snapshot.baselineFound) {
      const generatingAfter = snapshot.turnsAfterBaseline.some(turn => turn.isGenerating)
      const unsynced = filterUnsynced(snapshot.turnsAfterBaseline)
      if (unsynced.length === 0) {
        if (generatingAfter || snapshot.generating === 'active') {
          if (message.baselineReplyId) {
            await runtime.attachGroupLateReplyMonitor?.(message.baselineReplyId, null)
          }
          this.setSyncNotice(groupId, message.id, {
            assistantId: '',
            message: '原网页仍在生成中，完成后可再次同步。',
            at: Date.now()
          })
          this.deps.onGroupSnapshotChanged(groupId)
          return { outcome: 'still-generating', message: '原网页仍在生成中，请等待完成后再次同步。' }
        }
        if (message.baselineReplyId) {
          await runtime.attachGroupLateReplyMonitor?.(message.baselineReplyId, null)
        }
        const errHint = snapshot.replyError ? `（原网页报错：${snapshot.replyError}）` : ''
        return {
          outcome: 'no-new-reply',
          baselineFound: true,
          message: `原网页目前仍停在上一条回复，未发现新回复${errHint}。你可以尝试「刷新并核对」或重新派发。`
        }
      }
      if (options.syncMode === 'all') {
        return this.applySyncedTurns(group, agent, message, conversationId, unsynced)
      }
      if (options.syncMode === 'latest' || unsynced.length === 1) {
        return this.applySyncedTurns(group, agent, message, conversationId, [unsynced.at(-1)!])
      }
      return {
        outcome: 'needs-selection',
        reason: 'multiple',
        candidates: unsynced,
        message: `原网页在锚点之后新增了 ${unsynced.length} 条回复，请选择要同步的条目。`
      }
    }

    if (snapshot.generating === 'active') {
      return { outcome: 'still-generating', message: '原网页仍在生成中，请等待完成后再次同步。' }
    }
    const recentUnsynced = filterUnsynced(snapshot.recentTurns)
    if (recentUnsynced.length === 0) {
      return {
        outcome: 'no-new-reply',
        baselineFound: false,
        message: snapshot.recentTurns.length === 0
          ? '原网页未找到锚点，也未读取到已渲染的回复（页面可能仍在加载，请稍后再点「核对/同步」）。'
          : '原网页未找到锚点，也没有发现尚未同步的新回复。'
      }
    }
    return {
      outcome: 'needs-selection',
      reason: 'baseline-missing',
      candidates: recentUnsynced,
      message: '原网页已无法定位发送前的锚点消息（可能因对话较长被折叠），请手动核对并选择要同步的回复。'
    }
  }

  triggerMessageHandoff(groupId: string, messageId: string): GroupSyncHandoffResult {
    const group = this.deps.store.getGroup(groupId)
    const message = this.deps.store.getMessage(messageId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId) || !message || message.groupId !== groupId) {
      return { outcome: 'disabled', targets: [], message: '群聊或消息不存在。' }
    }
    if (group.dispatchMode !== 'auto_relay') {
      return { outcome: 'disabled', targets: [], message: '当前群聊未开启自动接力模式。' }
    }
    if (group.paused) {
      return { outcome: 'paused', targets: [], message: '当前群聊已暂停自动接力。' }
    }
    if (message.senderKind !== 'agent' || !message.senderAgentId || message.status !== 'done') {
      return { outcome: 'no-target', targets: [], message: '仅支持对已完成的成员回复触发交接。' }
    }
    const agent = this.deps.store.getAgent(message.senderAgentId)
    if (!agent || agent.groupId !== groupId) {
      return { outcome: 'no-target', targets: [], message: '对应成员已不在群聊中。' }
    }
    const result = this.dispatchRelayFromMessage(group, agent, message, {
      relayDepth: 0,
      batchId: randomUUID(),
      serialBatchId: null,
      peerAgentNames: [],
      isRelayKind: false,
      turnId: 'manual-sync-handoff',
      userAttachmentIds: this.resolveOriginUserAttachmentIds(group.id, message)
    })
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(group.id)
    this.pump(group.id)
    return result
  }

  onAgentReplySettled(
    sessionId: string,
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
  ): string | undefined {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) {
      if (groupTurnId) console.info('[group] reply ignored: no-agent', { sessionId, groupTurnId })
      return
    }
    const active = this.activeReplyMessages.get(agent.id)
    if (groupTurnId && (active?.id !== groupTurnId || active.abort.signal.aborted)) {
      console.info('[group] reply ignored: turn-mismatch', {
        groupId: agent.groupId,
        agent: agent.name,
        groupTurnId,
        activeTurnId: active?.id ?? null,
        aborted: active?.abort.signal.aborted ?? false
      })
      return
    }
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null || this.resetting.has(group.id)) {
      if (groupTurnId) console.info('[group] reply ignored: group-unavailable', { groupId: agent.groupId, agent: agent.name, groupTurnId })
      return
    }

    if (active && groupTurnId && options?.interim) {
      const replyMessage = this.deps.store.updateMessage(active.replyMessageId, {
        text: text.trim() || '（无文字回复）',
        status: 'working',
        error: '',
        ...(conversationId ? { conversationId } : {})
      })
      this.clearSyncNotice(group.id, active.replyMessageId)
      active.status = 'working'
      active.waitingReason = options.waitingReason || '等待后台任务完成，继续处理中…'
      this.deps.onGroupsChanged()
      this.deps.onGroupSnapshotChanged(group.id)
      return replyMessage?.groupId
    }

    let replyMessage: GroupMessage | null = null
    let continuedTask: GroupTaskContinuation | null = null
    if (active && groupTurnId) {
      const pendingQuestion = this.deps.getRuntime(sessionId)?.getPendingQuestion() ?? null
      if (pendingQuestion && (!externalReplyId || pendingQuestion.messageId === externalReplyId)) {
        this.recordQuestionOrigin(agent, pendingQuestion, active)
      }
      replyMessage = this.deps.store.updateMessage(active.replyMessageId, {
        text: text.trim() || '（无文字回复）',
        status: 'done',
        error: '',
        ...(externalReplyId ? { externalReplyId } : {}),
        ...(conversationId ? { conversationId } : {})
      })
      this.clearSyncNotice(group.id, active.replyMessageId)
      this.deps.store.updateAgentLastSeen(agent.id, active.coveredSeq)
      active.status = 'done'
      active.waitingReason = ''
      this.recordBatchOutcome(active, 'done')
      this.activeReplyMessages.delete(agent.id)
      this.lastRoundRobinSpeaker.set(group.id, agent.id)
      if (options?.taskCompleted || options?.endTask) {
        this.activeTasks.delete(agent.id)
      } else if (options?.keepTaskOpen) {
        this.activeTasks.set(agent.id, {
          groupId: group.id,
          agentId: agent.id,
          sessionId,
          conversationId: conversationId ?? this.deps.getRuntime(sessionId)?.getConversationId() ?? null,
          originTurnId: groupTurnId,
          relayEpoch: active.relayEpoch,
          typingEpoch: active.typingEpoch,
          relayDepth: active.relayDepth,
          batchId: active.batchId,
          serialBatchId: active.serialBatchId,
          originBatchId: active.originBatchId,
          relayMode: active.relayMode,
          peerAgentNames: [...active.peerAgentNames],
          isRelayKind: active.kind === 'relay',
          userAttachmentIds: [...active.userAttachmentIds],
          sourceSeq: replyMessage?.replyToSeq ?? active.sourceSeq,
          sourceReplyMessageId: replyMessage?.id ?? active.replyMessageId,
          coveredSeq: active.coveredSeq,
          lastExternalReplyId: externalReplyId ?? null
        })
      }
      this.pruneDeliveries(group.id)
    } else if (options?.continueTask && !active) {
      const task = this.activeTasks.get(agent.id)
      if (!task || task.groupId !== group.id) return
      if (externalReplyId && task.lastExternalReplyId === externalReplyId) return
      const trimmed = text.trim()
      if (!trimmed) return
      replyMessage = this.deps.store.appendMessage({
        groupId: group.id,
        senderKind: 'agent',
        senderAgentId: agent.id,
        senderName: agent.name,
        senderColor: agent.color,
        senderPlatformId: agent.platformId,
        replyToSeq: task.sourceSeq,
        text: trimmed,
        status: 'done',
        ...(externalReplyId ? { externalReplyId } : {}),
        ...(conversationId ? { conversationId } : {})
      })
      this.lastRoundRobinSpeaker.set(group.id, agent.id)
      if (options.taskCompleted || options.endTask) {
        this.activeTasks.delete(agent.id)
      } else {
        this.activeTasks.set(agent.id, {
          ...task,
          conversationId: conversationId ?? task.conversationId,
          sourceReplyMessageId: replyMessage.id,
          lastExternalReplyId: externalReplyId ?? task.lastExternalReplyId
        })
      }
      continuedTask = task
    } else if (agent.syncDirectMessages && text.trim()) {
      replyMessage = this.deps.store.appendMessage({
        groupId: group.id,
        senderKind: 'agent',
        senderAgentId: agent.id,
        senderName: agent.name,
        senderColor: agent.color,
        senderPlatformId: agent.platformId,
        text: text.trim(),
        status: 'done',
        ...(externalReplyId ? { externalReplyId } : {}),
        ...(conversationId ? { conversationId } : {})
      })
    }

    const currentEpoch = this.relayEpochs.get(group.id) ?? 0
    const currentTypingEpoch = this.typingEpochs.get(group.id) ?? 0
    const relayOrigin = active && groupTurnId
      ? {
          relayEpoch: active.relayEpoch,
          typingEpoch: active.typingEpoch,
          relayDepth: active.relayDepth,
          batchId: active.batchId,
          serialBatchId: active.serialBatchId,
          peerAgentNames: active.peerAgentNames,
          isRelayKind: active.kind === 'relay',
          turnId: groupTurnId,
          userAttachmentIds: active.userAttachmentIds
        }
      : continuedTask
        ? {
            relayEpoch: continuedTask.relayEpoch,
            typingEpoch: continuedTask.typingEpoch,
            relayDepth: continuedTask.relayDepth,
            batchId: continuedTask.batchId,
            serialBatchId: continuedTask.serialBatchId,
            peerAgentNames: continuedTask.peerAgentNames,
            isRelayKind: continuedTask.isRelayKind,
            turnId: continuedTask.originTurnId,
            userAttachmentIds: continuedTask.userAttachmentIds
          }
        : null
    if (!relayOrigin || !replyMessage) {
      if (text.includes('@')) {
        console.info('[group] relay skipped: non-group-turn', {
          groupId: group.id,
          from: agent.name,
          hasActive: Boolean(active),
          hasGroupTurnId: Boolean(groupTurnId),
          hasContinuedTask: Boolean(continuedTask),
          hasReplyMessage: Boolean(replyMessage)
        })
      }
    } else if (relayOrigin.relayEpoch !== currentEpoch || relayOrigin.typingEpoch !== currentTypingEpoch) {
      console.info('[group] relay skipped: epoch-changed', {
        groupId: group.id,
        from: agent.name,
        turnId: relayOrigin.turnId,
        deliveryEpoch: relayOrigin.relayEpoch,
        currentEpoch,
        deliveryTypingEpoch: relayOrigin.typingEpoch,
        currentTypingEpoch,
        hasAt: text.includes('@')
      })
    } else if (group.dispatchMode !== 'auto_relay') {
      if (text.includes('@')) {
        console.info('[group] relay skipped: mode', {
          groupId: group.id,
          from: agent.name,
          turnId: relayOrigin.turnId,
          dispatchMode: group.dispatchMode
        })
      }
    } else if (group.paused) {
      console.info('[group] relay skipped: paused', {
        groupId: group.id,
        from: agent.name,
        turnId: relayOrigin.turnId,
        hasAt: text.includes('@')
      })
    } else {
      const relayResult = this.dispatchRelayFromMessage(group, agent, replyMessage, {
        relayDepth: relayOrigin.relayDepth,
        batchId: relayOrigin.batchId,
        serialBatchId: relayOrigin.serialBatchId,
        peerAgentNames: relayOrigin.peerAgentNames,
        isRelayKind: relayOrigin.isRelayKind,
        turnId: relayOrigin.turnId,
        textOverride: text,
        userAttachmentIds: relayOrigin.userAttachmentIds
      })
      if (relayResult.outcome === 'dispatched' || relayResult.outcome === 'limit-reached') {
        this.activeTasks.delete(agent.id)
      }
    }

    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(group.id)
    this.pump(group.id)
    return replyMessage?.groupId
  }

  private dispatchRelayFromMessage(
    group: AgentGroup,
    agent: GroupAgent,
    replyMessage: GroupMessage,
    origin: {
      relayDepth: number
      batchId: string
      serialBatchId: string | null
      peerAgentNames: string[]
      isRelayKind: boolean
      turnId: string
      textOverride?: string
      userAttachmentIds?: string[]
    }
  ): GroupSyncHandoffResult {
    const relayUserAttachmentIds = [...new Set(origin.userAttachmentIds ?? [])].slice(0, GROUP_MAX_FILES)
    const text = origin.textOverride ?? replyMessage.text
    const currentEpoch = this.relayEpochs.get(group.id) ?? 0
    const currentMaxDepth = this.relayCounters.get(group.id) ?? 0
    const currentDispatches = this.relayDispatches.get(group.id) ?? 0
    const unlimited = group.maxRelayTurns === 0
    const agents = this.deps.store.listAgents(group.id)
    const byId = new Map(agents.map(item => [item.id, item]))
    const relayAction = extractRelayAction(text, agent.id, agents)
    const targetAgents = relayAction.targetIds.map(id => byId.get(id)!).filter(Boolean)
    const isParallelSource = origin.serialBatchId === null && origin.peerAgentNames.length > 0
    const baseDepth = origin.isRelayKind || isParallelSource
      ? origin.relayDepth
      : Math.max(origin.relayDepth, currentMaxDepth)
    const nextDepth = baseDepth + 1
    const depthAllowed = unlimited || baseDepth < group.maxRelayTurns
    if (targetAgents.length > 0 && depthAllowed) {
      const neutralizedText = neutralizeForeignCodeBlocks(text)
      const list = this.deliveries.get(group.id) ?? []
      const waitForBatchId = relayAction.mode === 'join' && isParallelSource ? origin.batchId : null
      const activeSiblings = waitForBatchId
        ? list.filter(other => other.batchId === waitForBatchId && this.isActive(other))
        : []
      const relayBatchId = randomUUID()
      const spawnedTargets: GroupAgent[] = []
      const restartingTargets: Array<{ target: GroupAgent; previous: InternalDelivery }> = []
      const mergedTargets: GroupAgent[] = []
      const skippedForBudget: GroupAgent[] = []
      const source = {
        agentName: agent.name,
        sourceSeq: replyMessage.seq,
        sourceContextSeq: replyMessage.contextSeq ?? replyMessage.seq,
        triggerText: neutralizedText
      }
      for (const target of targetAgents) {
        const existing = list.find(item =>
          item.agentId === target.id &&
          item.kind === 'relay' &&
          item.relayEpoch === currentEpoch &&
          item.originBatchId === origin.batchId &&
          item.relayMode === relayAction.mode &&
          !item.abort.signal.aborted &&
          (item.status === 'queued' || (item.status === 'waiting' && item.waitForBatchId !== null))
        )
        if (existing) {
          this.mergeRelaySource(existing, source, nextDepth, relayUserAttachmentIds)
          mergedTargets.push(target)
          continue
        }
        const activeSameBatchHandoff = relayAction.mode === 'handoff'
          ? list.find(item =>
              item.agentId === target.id &&
              item.kind === 'relay' &&
              item.relayEpoch === currentEpoch &&
              item.originBatchId === origin.batchId &&
              item.relayMode === 'handoff' &&
              !item.abort.signal.aborted &&
              this.isActive(item) &&
              item.waitForBatchId === null
            )
          : undefined
        if (activeSameBatchHandoff) {
          restartingTargets.push({ target, previous: activeSameBatchHandoff })
        } else if (unlimited || currentDispatches + spawnedTargets.length < GROUP_MAX_RELAY_DISPATCHES_PER_TURN) {
          spawnedTargets.push(target)
        } else {
          skippedForBudget.push(target)
        }
      }
      const dispatchedTargets = [...spawnedTargets, ...restartingTargets.map(entry => entry.target)]
      const isParallelFanOut = dispatchedTargets.length > 1
      if (spawnedTargets.length > 0 || restartingTargets.length > 0 || mergedTargets.length > 0) {
        this.relayCounters.set(group.id, Math.max(currentMaxDepth, nextDepth))
        this.relayDispatches.set(group.id, currentDispatches + spawnedTargets.length)
      }
      const stepLabel = unlimited ? `第 ${nextDepth} 棒，无上限` : `第 ${nextDepth}/${group.maxRelayTurns} 棒`
      console.info('[group] relay triggered', {
        groupId: group.id,
        from: agent.name,
        turnId: origin.turnId,
        mode: relayAction.mode,
        depth: nextDepth,
        maxRelayTurns: group.maxRelayTurns,
        waitForBatchId,
        spawned: spawnedTargets.map(item => item.name),
        restarted: restartingTargets.map(entry => entry.target.name),
        merged: mergedTargets.map(item => item.name),
        parallel: isParallelFanOut
      })
      const parts: string[] = []
      if (spawnedTargets.length > 0) {
        const actionLabel = relayAction.mode === 'join'
          ? (activeSiblings.length > 0 ? `已登记汇总交接（等待 ${activeSiblings.map(item => item.agentName).join('、')} 完成后触发）` : '已触发汇总交接')
          : (isParallelFanOut ? '已并行自动交接' : '已自动交接')
        parts.push(`「${agent.name}」${actionLabel}给 ${spawnedTargets.map(item => `「${item.name}」`).join('、')}（${stepLabel}）。`)
      }
      if (restartingTargets.length > 0) {
        parts.push(`「${agent.name}」的接力内容已打断并合并到 ${restartingTargets.map(entry => `「${entry.target.name}」`).join('、')} 的进行中交接（${stepLabel}）。`)
      }
      if (mergedTargets.length > 0) {
        parts.push(`「${agent.name}」的接力内容已合并到 ${mergedTargets.map(item => `「${item.name}」`).join('、')} 的待发${relayAction.mode === 'join' ? '汇总' : '交接'}中。`)
      }
      if (skippedForBudget.length > 0) {
        parts.push(`已达本轮总接力派发保护上限（${GROUP_MAX_RELAY_DISPATCHES_PER_TURN} 次），已跳过：${skippedForBudget.map(item => `「${item.name}」`).join('、')}。`)
      }
      if (relayAction.mode === 'handoff' && (dispatchedTargets.length > 0 || mergedTargets.length > 0)) {
        this.interruptStaleRelays(group.id, currentEpoch, '已被新的 @ 交接打断。')
      }
      if (parts.length > 0) {
        this.deps.store.appendMessage({
          groupId: group.id,
          senderKind: 'system',
          senderName: '系统',
          text: parts.join('')
        })
      }
      for (const target of spawnedTargets) {
        if (relayAction.mode === 'handoff') {
          this.interruptAgentDeliveries(group.id, target.id, '已被新的 @ 交接打断。', { skipBarriers: true })
        }
        this.enqueueDelivery({
          groupId: group.id,
          agent: target,
          sourceMessage: replyMessage,
          kind: 'relay',
          triggerText: neutralizedText,
          triggerSenderName: agent.name,
          relayDepth: nextDepth,
          force: false,
          batchId: relayBatchId,
          serialBatchId: null,
          originBatchId: origin.batchId,
          relayMode: relayAction.mode,
          waitForBatchId,
          peerAgentNames: isParallelFanOut ? dispatchedTargets.filter(item => item.id !== target.id).map(item => item.name) : [],
          initialWaitingReason: activeSiblings.length > 0
            ? `等待并行成员（${activeSiblings.map(item => item.agentName).join('、')}）完成后汇总…`
            : '',
          relaySources: [source],
          userAttachmentIds: relayUserAttachmentIds
        }, false)
      }
      for (const { target, previous } of restartingTargets) {
        this.interruptAgentDeliveries(group.id, target.id, '已被新的 @ 交接打断。', { skipBarriers: true })
        const relaySources = [...previous.relaySources, source]
        const mergedAttachmentIds = [...new Set([...previous.userAttachmentIds, ...relayUserAttachmentIds])].slice(0, GROUP_MAX_FILES)
        const combined = this.formatRelaySources(relaySources)
        this.enqueueDelivery({
          groupId: group.id,
          agent: target,
          sourceMessage: replyMessage,
          sourceContextSeq: Math.max(previous.sourceContextSeq, source.sourceContextSeq),
          kind: 'relay',
          triggerText: combined.triggerText,
          triggerSenderName: combined.triggerSenderName,
          relayDepth: Math.max(previous.relayDepth, nextDepth),
          force: false,
          batchId: relayBatchId,
          serialBatchId: null,
          originBatchId: origin.batchId,
          relayMode: 'handoff',
          waitForBatchId: null,
          peerAgentNames: isParallelFanOut ? dispatchedTargets.filter(item => item.id !== target.id).map(item => item.name) : [],
          relaySources,
          userAttachmentIds: mergedAttachmentIds
        }, false)
      }
      return {
        outcome: dispatchedTargets.length > 0 || mergedTargets.length > 0 ? 'dispatched' : 'limit-reached',
        targets: [...dispatchedTargets, ...mergedTargets].map(item => item.name),
        message: parts.join('') || '未触发交接。'
      }
    }
    if (targetAgents.length === 0 && (text.includes('@') || text.includes(GROUP_HANDOFF_MARKER) || text.includes(GROUP_JOIN_MARKER))) {
      const diagnosis = diagnoseRelayMentions(text, agent.id, agents)
      console.info('[group] relay skipped: no-valid-target', {
        groupId: group.id,
        from: agent.name,
        turnId: origin.turnId,
        textLength: text.length,
        skipped: diagnosis.skipped,
        knownAgents: agents.map(item => ({ name: item.name, muted: item.muted }))
      })
      return { outcome: 'no-target', targets: [], message: '回复中未识别到可交接的群成员。' }
    }
    if (targetAgents.length > 0) {
      console.info('[group] relay skipped: cap-reached', {
        groupId: group.id,
        from: agent.name,
        turnId: origin.turnId,
        depth: baseDepth,
        dispatches: currentDispatches,
        maxRelayTurns: group.maxRelayTurns,
        targets: targetAgents.map(item => item.name)
      })
      this.deps.store.appendMessage({
        groupId: group.id,
        senderKind: 'system',
        senderName: '系统',
        text: `已达到自动接力上限（${group.maxRelayTurns} 棒），已暂停继续派发。你可以继续发消息或点名指定下一位。`
      })
      return {
        outcome: 'limit-reached',
        targets: [],
        message: `已达到自动接力上限（${group.maxRelayTurns} 棒）。`
      }
    }
    return { outcome: 'no-target', targets: [], message: '回复末尾未包含交接指令。' }
  }

  private applySyncedTurns(
    group: AgentGroup,
    agent: GroupAgent,
    message: GroupMessage,
    conversationId: string | null,
    turns: GroupSyncSnapshot['recentTurns']
  ): GroupSyncMessageResult {
    const first = turns[0]
    const activeDelivery = (this.deliveries.get(group.id) ?? []).find(item =>
      item.replyMessageId === message.id && this.isActive(item)
    )
    if (activeDelivery) {
      const runtime = this.deps.getRuntime(agent.sessionId)
      runtime?.detachGroupTurn?.(activeDelivery.id)
      activeDelivery.abort.abort()
      activeDelivery.status = 'done'
      activeDelivery.waitingReason = ''
      activeDelivery.error = ''
      this.recordBatchOutcome(activeDelivery, 'done')
      if (this.activeReplyMessages.get(agent.id) === activeDelivery) this.activeReplyMessages.delete(agent.id)
      if (activeDelivery.coveredSeq > 0) this.deps.store.updateAgentLastSeen(agent.id, activeDelivery.coveredSeq)
      this.lastRoundRobinSpeaker.set(group.id, agent.id)
      this.pruneDeliveries(group.id)
    }
    this.deps.store.updateMessage(message.id, {
      text: first.assistantText.trim() || '（无文字回复）',
      status: 'done',
      error: '',
      externalReplyId: first.assistantId,
      ...(conversationId ? { conversationId } : {})
    })
    for (let i = 1; i < turns.length; i++) {
      const turn = turns[i]
      this.deps.store.appendMessage({
        groupId: group.id,
        senderKind: 'agent',
        senderAgentId: agent.id,
        senderName: agent.name,
        senderColor: agent.color,
        senderPlatformId: agent.platformId,
        replyToSeq: message.replyToSeq,
        text: turn.assistantText.trim() || '（无文字回复）',
        status: 'done',
        externalReplyId: turn.assistantId,
        ...(conversationId ? { conversationId } : {})
      })
    }
    this.clearSyncNotice(group.id, message.id)
    this.agentErrors.delete(agent.id)
    const lastText = turns.at(-1)!.assistantText
    const agents = this.deps.store.listAgents(group.id)
    const canHandoff = group.dispatchMode === 'auto_relay' &&
      !group.paused &&
      extractRelayAction(lastText, agent.id, agents).targetIds.length > 0
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(group.id)
    this.pump(group.id)
    return {
      outcome: 'synced',
      messageId: message.id,
      syncedCount: turns.length,
      externalReplyId: turns.at(-1)!.assistantId,
      canHandoff,
      message: turns.length === 1
        ? '已从原网页同步回复（未自动执行命令或触发交接）。'
        : `已从原网页同步 ${turns.length} 条回复（未自动执行命令或触发交接）。`
    }
  }

  private findPendingAnchorMessage(
    agent: GroupAgent,
    groupTurnId: string | undefined,
    conversationId: string,
    baselineReplyId: string | null
  ): GroupMessage | null {
    if (groupTurnId) {
      const delivery = (this.deliveries.get(agent.groupId) ?? []).find(item => item.id === groupTurnId && item.agentId === agent.id)
      if (delivery) {
        const msg = this.deps.store.getMessage(delivery.replyMessageId)
        if (msg && msg.status !== 'done' && !msg.externalReplyId) return msg
      }
    }
    const candidates = this.deps.store.listPendingSyncMessages(agent.groupId, agent.id, conversationId)
    if (baselineReplyId) {
      const matched = candidates.find(msg => msg.baselineReplyId === baselineReplyId)
      if (matched) return matched
    }
    return candidates[0] ?? null
  }

  private setSyncNotice(groupId: string, messageId: string, notice: GroupSyncNotice): void {
    let map = this.syncNotices.get(groupId)
    if (!map) {
      map = new Map()
      this.syncNotices.set(groupId, map)
    }
    map.set(messageId, notice)
  }

  private clearSyncNotice(groupId: string, messageId: string): void {
    const map = this.syncNotices.get(groupId)
    if (!map) return
    map.delete(messageId)
    if (map.size === 0) this.syncNotices.delete(groupId)
  }

  onAgentTurnStopped(sessionId: string, groupTurnId: string, error?: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    const active = agent && this.activeReplyMessages.get(agent.id)
    if (!active || active.id !== groupTurnId || active.abort.signal.aborted) return
    this.finishDelivery(active, 'failed', 'stopped', error || '回复已中断或出错。')
  }

  onAgentTurnResumed(sessionId: string, groupTurnId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    const active = agent && this.activeReplyMessages.get(agent.id)
    if (!active || active.id !== groupTurnId || active.abort.signal.aborted || active.status !== 'working') return
    if (!active.waitingReason) return
    active.waitingReason = ''
    this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  onAgentTurnRerun(sessionId: string, groupTurnId: string): boolean {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || !groupTurnId) return false
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null || this.resetting.has(group.id)) return false
    if (this.activeReplyMessages.has(agent.id)) return false
    const delivery = (this.deliveries.get(group.id) ?? []).find(item =>
      item.id === groupTurnId && item.agentId === agent.id && item.status === 'failed' && !item.abort.signal.aborted
    )
    if (!delivery) return false
    if (delivery.relayEpoch !== (this.relayEpochs.get(group.id) ?? 0) ||
        delivery.typingEpoch !== (this.typingEpochs.get(group.id) ?? 0)) return false
    const message = this.deps.store.getMessage(delivery.replyMessageId)
    if (!message || message.groupId !== group.id || (message.status !== 'stopped' && message.status !== 'failed')) return false
    if (delivery.batchId) {
      const outcomes = this.batchOutcomes.get(delivery.batchId)
      if (outcomes) {
        for (let i = outcomes.length - 1; i >= 0; i -= 1) {
          if (outcomes[i].agentName === delivery.agentName && outcomes[i].status === 'failed') {
            outcomes.splice(i, 1)
            break
          }
        }
      }
    }
    if (this.agentErrors.get(agent.id) === delivery.error) this.agentErrors.delete(agent.id)
    this.clearSyncNotice(group.id, delivery.replyMessageId)
    delivery.status = 'working'
    delivery.waitingReason = ''
    delivery.error = ''
    this.activeReplyMessages.set(agent.id, delivery)
    this.deps.store.updateMessage(delivery.replyMessageId, { status: 'working', error: '' })
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(group.id)
    return true
  }

  onAgentDirectUserMessage(sessionId: string, text: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || !agent.syncDirectMessages) return
    const trimmed = text.trim()
    if (!trimmed) return
    this.deps.store.appendMessage({
      groupId: agent.groupId,
      senderKind: 'user',
      senderName: `我 → ${agent.name}（直聊）`,
      targetAgentIds: [agent.id],
      text: trimmed,
      status: 'done'
    })
    this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  onAgentExecutionChanged(sessionId: string, records: ExecutionRecord[]): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    const active = this.activeReplyMessages.get(agent.id)
    if (active && this.deps.getRuntime(sessionId)?.getConversationId() === records[0]?.conversationId) {
      const summaries = records.slice(-12).map(toGroupExecutionSummary)
      this.deps.store.updateMessage(active.replyMessageId, { executions: summaries })
    }
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  onAgentPendingQuestionChanged(sessionId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    const question = this.deps.getRuntime(sessionId)?.getPendingQuestion() ?? null
    const active = this.activeReplyMessages.get(agent.id)
    if (question && active && !active.abort.signal.aborted) {
      this.recordQuestionOrigin(agent, question, active)
    }
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  private questionOriginKey(sessionId: string, questionMessageId: string): string {
    return `${sessionId}\0${questionMessageId}`
  }

  private recordQuestionOrigin(agent: GroupAgent, question: PendingQuestion, active: InternalDelivery): void {
    const questionSummaryText = question.questions
      .map((item, index) => `${index + 1}. ${item.question}`)
      .join('\n')
    this.questionOrigins.set(this.questionOriginKey(agent.sessionId, question.messageId), {
      groupId: agent.groupId,
      agentId: agent.id,
      sessionId: agent.sessionId,
      questionMessageId: question.messageId,
      questionSummaryText,
      relayDepth: active.relayDepth,
      batchId: active.batchId,
      serialBatchId: active.serialBatchId,
      originBatchId: active.originBatchId,
      relayMode: active.relayMode,
      peerAgentNames: [...active.peerAgentNames],
      isRelayKind: active.kind === 'relay',
      userAttachmentIds: [...active.userAttachmentIds],
      relayEpoch: active.relayEpoch,
      sourceDeliveryId: active.id,
      sourceReplyMessageId: active.replyMessageId
    })
  }

  private clearQuestionStateForGroup(groupId: string): void {
    for (const [key, origin] of this.questionOrigins) {
      if (origin.groupId === groupId) this.questionOrigins.delete(key)
    }
    for (const [turnId, pending] of this.pendingQuestionTurns) {
      if (pending.groupId === groupId) this.pendingQuestionTurns.delete(turnId)
    }
  }

  private clearQuestionStateForSession(sessionId: string): void {
    for (const [key, origin] of this.questionOrigins) {
      if (origin.sessionId === sessionId) this.questionOrigins.delete(key)
    }
    for (const [turnId, pending] of this.pendingQuestionTurns) {
      if (pending.sessionId === sessionId) this.pendingQuestionTurns.delete(turnId)
    }
  }

  onAgentUsageLimitChanged(sessionId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  onAgentHumanVerificationChanged(sessionId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  onAgentLoginRequiredChanged(sessionId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  onAgentBackgroundResult(sessionId: string, summary: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || !agent.syncTaskResults) return
    const text = summary.trim()
    if (!text) return
    this.deps.store.appendMessage({
      groupId: agent.groupId,
      senderKind: 'tool',
      senderAgentId: agent.id,
      senderName: `${agent.name}（后台/定时任务）`,
      senderColor: agent.color,
      senderPlatformId: agent.platformId,
      text,
      status: 'done'
    })
    this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  setCommandWaitingReason(sessionId: string, reason: string): void {
    if (reason) this.commandWaitingReasons.set(sessionId, reason)
    else this.commandWaitingReasons.delete(sessionId)
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (agent) this.deps.onGroupSnapshotChanged(agent.groupId)
  }

  private enqueueDelivery(
    input: {
      groupId: string
      agent: GroupAgent
      sourceMessage: GroupMessage
      sourceContextSeq?: number
      kind: GroupDeliveryKind
      triggerText: string
      triggerSenderName: string
      relayDepth: number
      force: boolean
      existingReplyMessageId?: string
      batchId?: string
      serialBatchId?: string | null
      originBatchId?: string | null
      relayMode?: GroupRelayActionMode
      waitForBatchId?: string | null
      peerAgentNames?: string[]
      initialWaitingReason?: string
      relaySources?: RelaySourceNote[]
      userAttachmentIds?: string[]
      deliveryId?: string
      initialStatus?: 'queued' | 'waiting' | 'working'
    },
    pumpNow = true
  ): InternalDelivery {
    const waitForBatchId = input.waitForBatchId ?? null
    const initialStatus = input.initialStatus ?? (waitForBatchId ? 'waiting' : 'queued')
    const replyMessageId = input.existingReplyMessageId ?? this.deps.store.appendMessage({
      groupId: input.groupId,
      senderKind: 'agent',
      senderAgentId: input.agent.id,
      senderName: input.agent.name,
      senderColor: input.agent.color,
      senderPlatformId: input.agent.platformId,
      replyToSeq: input.sourceMessage.seq,
      text: '',
      status: initialStatus === 'working' ? 'working' : 'queued'
    }).id

    const delivery: InternalDelivery = {
      id: input.deliveryId ?? randomUUID(),
      groupId: input.groupId,
      agentId: input.agent.id,
      agentName: input.agent.name,
      messageId: replyMessageId,
      sourceSeq: input.sourceMessage.seq,
      kind: input.kind,
      status: initialStatus,
      waitingReason: waitForBatchId ? (input.initialWaitingReason || '等待并行成员完成后汇总…') : '',
      error: '',
      attempt: 0,
      relayDepth: input.relayDepth,
      createdAt: Date.now(),
      triggerText: input.triggerText,
      triggerSenderName: input.triggerSenderName,
      sourceContextSeq: input.sourceContextSeq ?? input.sourceMessage.contextSeq ?? input.sourceMessage.seq,
      batchId: input.batchId ?? randomUUID(),
      serialBatchId: input.serialBatchId ?? null,
      originBatchId: input.originBatchId ?? null,
      relayMode: input.relayMode ?? null,
      waitForBatchId,
      peerAgentNames: input.peerAgentNames ?? [],
      relaySources: input.relaySources ?? [],
      userAttachmentIds: [...new Set(input.userAttachmentIds ?? [])].slice(0, GROUP_MAX_FILES),
      relayEpoch: this.relayEpochs.get(input.groupId) ?? 0,
      typingEpoch: this.typingEpochs.get(input.groupId) ?? 0,
      replyMessageId,
      coveredSeq: 0,
      abort: new AbortController(),
      force: input.force
    }
    const list = this.deliveries.get(input.groupId) ?? []
    list.push(delivery)
    this.deliveries.set(input.groupId, list)

    if (pumpNow) this.pump(input.groupId)
    return delivery
  }

  private pump(groupId: string): void {
    const list = this.deliveries.get(groupId)
    if (!list || this.pumping.has(groupId) || this.archiving.has(groupId) || this.resetting.has(groupId)) return
    this.pumping.add(groupId)
    let waitingChanged = false
    try {
      for (let index = 0; index < list.length; index++) {
        const item = list[index]
        if (item.abort.signal.aborted) continue
        if (item.status === 'waiting' && item.waitForBatchId) {
          const pendingSiblings = list.filter(other =>
            other !== item && other.batchId === item.waitForBatchId && this.isActive(other)
          )
          if (pendingSiblings.length > 0) {
            const nextReason = `等待并行成员（${pendingSiblings.map(other => other.agentName).join('、')}）完成后汇总…`
            if (item.waitingReason !== nextReason) {
              item.waitingReason = nextReason
              waitingChanged = true
            }
            continue
          }
          this.releaseBarrierDelivery(item)
          this.interruptAgentDeliveries(groupId, item.agentId, '已被汇总交接打断。', { exclude: item, skipBarriers: true })
          waitingChanged = true
        }
        if (item.status !== 'queued' || item.abort.signal.aborted) continue
        if (this.removingAgents.has(item.agentId)) {
          this.finishDelivery(item, 'cancelled', 'cancelled', '成员正在移出群聊。')
          continue
        }
        // Keep FIFO for ready work. A summary still waiting for its batch has no claim on the agent.
        const activeSameAgent = list.filter((other, otherIndex) =>
          other !== item &&
          this.isActive(other) &&
          !other.waitForBatchId &&
          other.agentId === item.agentId &&
          (otherIndex < index || this.activeReplyMessages.get(item.agentId) === other)
        )
        const sameAgentBusy = activeSameAgent.length > 0 || this.activeReplyMessages.has(item.agentId)
        if (sameAgentBusy) {
          const interrupting = activeSameAgent.some(other => other.abort.signal.aborted && Boolean(other.stopping))
          const reason = interrupting ? '正在打断上一轮并准备重新发送…' : ''
          if (item.waitingReason !== reason) {
            item.waitingReason = reason
            waitingChanged = true
          }
          continue
        }
        if (this.changingAgentDirectories.has(item.agentId)) {
          const reason = '等待成员的工作目录操作完成…'
          if (item.waitingReason !== reason) {
            item.waitingReason = reason
            waitingChanged = true
          }
          continue
        }
        if (this.changingAgentIdentities.has(item.agentId)) {
          const reason = '等待成员切换平台或账号完成…'
          if (item.waitingReason !== reason) {
            item.waitingReason = reason
            waitingChanged = true
          }
          continue
        }
        // Rule 2: serial batches strictly wait for earlier items in the SAME batch only.
        const earlierSerialBusy = item.serialBatchId !== null && list.some((other, otherIndex) =>
          otherIndex < index &&
          other.serialBatchId === item.serialBatchId &&
          this.isActive(other)
        )
        if (earlierSerialBusy) continue
        void this.executeDelivery(item).catch(error => {
          if (!item.abort.signal.aborted) this.finishDelivery(item, 'failed', 'failed', error instanceof Error ? error.message : String(error))
        })
      }
      this.cleanupBatchOutcomes(groupId)
      if (waitingChanged) this.deps.onGroupSnapshotChanged(groupId)
    } finally {
      this.pumping.delete(groupId)
    }
  }

  private async executeDelivery(delivery: InternalDelivery): Promise<void> {
    const group = this.deps.store.getGroup(delivery.groupId)
    const agent = this.deps.store.getAgent(delivery.agentId)
    if (!group || group.archivedAt !== null || !agent || delivery.abort.signal.aborted || (agent.muted && !delivery.force)) {
      this.finishDelivery(delivery, 'cancelled', 'cancelled', agent?.muted ? '成员已静音。' : '已取消。')
      return
    }
    const runtime = this.deps.getRuntime(agent.sessionId)
    if (!runtime || runtime.isDisposed() || runtime.getGroupId() !== group.id) {
      this.finishDelivery(delivery, 'failed', 'failed', 'Agent 底层会话不可用。')
      return
    }
    if (runtime.getPlatformId() !== agent.platformId || runtime.getAccountId() !== agent.accountId) {
      this.finishDelivery(delivery, 'failed', 'failed', '成员的账号或平台已变化，请在完整视图选择可用账号后重试。')
      return
    }

    delivery.attempt++
    delivery.status = 'sending'
    delivery.waitingReason = ''
    this.agentErrors.delete(agent.id)
    this.activeTasks.delete(agent.id)
    this.activeReplyMessages.set(agent.id, delivery)
    this.deps.store.updateMessage(delivery.replyMessageId, { status: 'sending', error: '' })
    this.deps.onGroupSnapshotChanged(delivery.groupId)
    runtime.ensureLoadedForGroup(this.deps.getLastSlotBounds())

    const allAgents = this.deps.store.listAgents(group.id)
    // A reset member's fresh conversation is missing its own past replies too.
    const includeOwnHistory = agent.lastSeenGroupSeq === 0
    const relaySourceSeqs = new Set(delivery.relaySources.map(item => item.sourceSeq))
    const unread = this.deps.store.listUnreadMessages(group.id, agent.lastSeenGroupSeq, includeOwnHistory ? undefined : agent.id)
      .filter(msg => msg.seq !== delivery.sourceSeq && !relaySourceSeqs.has(msg.seq))
    const parallelPeers = delivery.peerAgentNames
    const sharedCwdPeers = parallelPeers.length > 0 ? this.findSharedCwdPeers(agent, allAgents, parallelPeers) : []

    const userFiles: Array<{ meta: { fileName: string; kind: 'image' | 'file'; mimeType: string; sizeBytes: number; sha256: string }; bytes: Buffer }> = []
    const takenUserNames = new Set<string>()
    for (const attachmentId of delivery.userAttachmentIds) {
      const stored = this.deps.store.readAttachmentBytes(attachmentId)
      if (!stored) {
        this.finishDelivery(delivery, 'failed', 'failed', '消息附件文件已丢失或无法读取，请重新发送。')
        return
      }
      const stagedName = this.disambiguateStagedFileName(stored.meta.fileName, takenUserNames)
      userFiles.push({ meta: { ...stored.meta, fileName: stagedName }, bytes: stored.bytes })
    }
    const userTotalBytes = userFiles.reduce((sum, item) => sum + item.bytes.byteLength, 0)
    const selfForPrompt = this.usesWorktree(agent, runtime) ? agent : { ...agent, worktreePath: '', worktreeBranch: '' }
    let attemptIndex = 0

    const runSendAttempt = async (preferInlineHistory: boolean): Promise<{ outcome: FocusSendOutcome; failureReason: string; hasHistoryAttachment: boolean }> => {
      attemptIndex += 1
      const sendAttemptToken = `${delivery.id}:a${attemptIndex}`
      if (attemptIndex > 1) {
        delivery.status = 'sending'
        delivery.waitingReason = ''
        this.deps.onGroupSnapshotChanged(delivery.groupId)
      }
      let formatted = formatGroupDeltaPrompt({
        group,
        self: selfForPrompt,
        agents: allAgents,
        unreadMessages: unread,
        includeOwnHistory,
        triggerText: delivery.triggerText,
        triggerSenderName: delivery.triggerSenderName,
        isAutoRelay: delivery.kind === 'relay',
        relayDepth: delivery.relayDepth,
        maxRelayTurns: group.maxRelayTurns,
        parallelPeers,
        sharedCwdPeers,
        triggerAttachments: userFiles.map(item => item.meta),
        inlineHistory: preferInlineHistory
      })
      if (!preferInlineHistory && formatted.historyMarkdown && formatted.historyFileName) {
        const historySize = Buffer.byteLength(formatted.historyMarkdown, 'utf8')
        if (userFiles.length >= GROUP_MAX_FILES || userTotalBytes + historySize > GROUP_MAX_BATCH_BYTES) {
          formatted = formatGroupDeltaPrompt({
            group,
            self: selfForPrompt,
            agents: allAgents,
            unreadMessages: unread,
            includeOwnHistory,
            triggerText: delivery.triggerText,
            triggerSenderName: delivery.triggerSenderName,
            isAutoRelay: delivery.kind === 'relay',
            relayDepth: delivery.relayDepth,
            maxRelayTurns: group.maxRelayTurns,
            parallelPeers,
            sharedCwdPeers,
            triggerAttachments: userFiles.map(item => item.meta),
            inlineHistory: true
          })
        }
      }
      const wantHistoryFile = Boolean(formatted.historyMarkdown && formatted.historyFileName)
      let safeHistoryFileName: string | undefined
      if (wantHistoryFile && formatted.historyFileName) {
        const reservedForHistory = new Set(takenUserNames)
        safeHistoryFileName = this.disambiguateStagedFileName(formatted.historyFileName, reservedForHistory)
        if (safeHistoryFileName !== formatted.historyFileName) {
          formatted = formatGroupDeltaPrompt({
            group,
            self: selfForPrompt,
            agents: allAgents,
            unreadMessages: unread,
            includeOwnHistory,
            triggerText: delivery.triggerText,
            triggerSenderName: delivery.triggerSenderName,
            isAutoRelay: delivery.kind === 'relay',
            relayDepth: delivery.relayDepth,
            maxRelayTurns: group.maxRelayTurns,
            parallelPeers,
            sharedCwdPeers,
            triggerAttachments: userFiles.map(item => item.meta),
            inlineHistory: !formatted.historyMarkdown,
            historyFileNameOverride: safeHistoryFileName
          })
        }
      }
      delivery.coveredSeq = Math.max(formatted.coveredUpToSeq, delivery.sourceContextSeq)
      this.deps.store.updateMessage(delivery.replyMessageId, {
        syncCount: formatted.syncCount,
        conversationId: runtime.getConversationId(),
        expectedPromptHint: extractGroupPromptHint(delivery.triggerText)
      })

      let tempDir: string | null = null
      let attachments: PreparedAttachment[] | undefined
      let hasHistoryAttachment = false
      const finalWantHistoryFile = Boolean(formatted.historyMarkdown && formatted.historyFileName)
      if (userFiles.length > 0 || finalWantHistoryFile) {
        const dir = join(tmpdir(), 'web2term-group-context', randomUUID())
        const staged: PreparedAttachment[] = []
        try {
          mkdirSync(dir, { recursive: true })
          tempDir = dir
          userFiles.forEach((item, index) => {
            const folder = join(dir, String(index))
            mkdirSync(folder, { recursive: true })
            const safeName = item.meta.fileName
            const filePath = join(folder, safeName)
            writeFileSync(filePath, item.bytes, { flag: 'wx', mode: 0o600 })
            staged.push({
              path: filePath,
              fileName: safeName,
              mimeType: item.meta.mimeType,
              sizeBytes: item.bytes.byteLength,
              sha256: item.meta.sha256
            })
          })
          if (finalWantHistoryFile && formatted.historyMarkdown && formatted.historyFileName) {
            const content = Buffer.from(formatted.historyMarkdown, 'utf8')
            const folder = userFiles.length > 0 ? join(dir, String(userFiles.length)) : dir
            if (userFiles.length > 0) mkdirSync(folder, { recursive: true })
            const safeHistoryName = safeHistoryFileName ?? formatted.historyFileName
            const filePath = join(folder, safeHistoryName)
            writeFileSync(filePath, content, { flag: 'wx', mode: 0o600 })
            staged.push({
              path: filePath,
              fileName: safeHistoryName,
              mimeType: 'text/markdown',
              sizeBytes: content.byteLength,
              sha256: createHash('sha256').update(content).digest('hex')
            })
            hasHistoryAttachment = true
          }
          attachments = staged
        } catch {
          try { rmSync(dir, { recursive: true, force: true }) } catch { /* best-effort cleanup */ }
          throw new Error(userFiles.length > 0
            ? '准备消息附件临时文件失败，请检查本地磁盘后重试。'
            : '生成群聊记录附件失败，请检查本地磁盘后重试。')
        }
      }

      const holder = this.deps.accountSendCoordinator.holder(accountSlotKey(agent.platformId, agent.accountId))
      if (holder && holder.ownerId !== agent.sessionId) {
        delivery.status = 'waiting'
        delivery.waitingReason = '等待同账号「' + holder.ownerLabel + '」发送完成…'
        this.deps.onGroupSnapshotChanged(delivery.groupId)
      }
      let failureReason = ''
      try {
        delivery.sending = runtime.sendGroupTurn({
          groupId: group.id,
          text: formatted.prompt,
          attachments,
          groupTurnId: delivery.id,
          sendAttemptToken,
          platformId: agent.platformId,
          accountId: agent.accountId,
          onWaitingReason: reason => {
            if (delivery.abort.signal.aborted || !this.isActive(delivery) || delivery.status === 'working') return
            const nextStatus = reason.startsWith('等待同账号')
              ? 'waiting'
              : (delivery.status === 'waiting' && !delivery.waitForBatchId ? 'sending' : delivery.status)
            if (delivery.waitingReason === reason && delivery.status === nextStatus) return
            delivery.status = nextStatus
            delivery.waitingReason = reason
            this.deps.onGroupSnapshotChanged(delivery.groupId)
          },
          onFailureReason: reason => { failureReason = reason },
          signal: delivery.abort.signal
        }).catch(() => 'unknown')
        const outcome = await delivery.sending
        return { outcome, failureReason, hasHistoryAttachment }
      } finally {
        if (tempDir) {
          try { rmSync(tempDir, { recursive: true, force: true }) } catch { /* best-effort cleanup */ }
        }
      }
    }

    let attemptResult: { outcome: FocusSendOutcome; failureReason: string; hasHistoryAttachment: boolean }
    try {
      attemptResult = await runSendAttempt(userFiles.length >= GROUP_MAX_FILES)
      const shouldFallbackInline = attemptResult.outcome === 'unsupported-file-type' ||
        (attemptResult.outcome === 'upload-failed' && attemptResult.failureReason === 'file-chooser-not-multiple' && userFiles.length === 1)
      if (
        shouldFallbackInline &&
        userFiles.length > 0 &&
        attemptResult.hasHistoryAttachment &&
        !delivery.abort.signal.aborted &&
        this.isActive(delivery)
      ) {
        console.info('[group] mixed attachment upload rejected; retrying with inlined history', {
          groupId: group.id,
          agent: agent.name,
          outcome: attemptResult.outcome,
          reason: attemptResult.failureReason,
          userFileCount: userFiles.length
        })
        attemptResult = await runSendAttempt(true)
      }
    } catch (error) {
      if (delivery.abort.signal.aborted || !this.isActive(delivery)) return
      this.finishDelivery(delivery, 'failed', 'failed', error instanceof Error ? error.message : String(error))
      return
    }
    const { outcome, failureReason } = attemptResult
    if (delivery.abort.signal.aborted || !this.isActive(delivery)) return
    if (outcome !== 'ok') {
      const activeLimit = (failureReason === 'usage-limit' || outcome === 'stuck') ? runtime.getUsageLimit?.() : null
      const errorText = activeLimit
        ? `${activeLimit.resetLabel?.trim() ? `当前平台消息额度已用完（恢复时间：${activeLimit.resetLabel.trim()}）` : '当前平台消息额度已用完'}，请切入该 Agent 视图查看、切换账号或升级后重试。`
        : formatDeliveryError(outcome, failureReason, {
            hasUserAttachments: userFiles.length > 0
          })
      this.finishDelivery(delivery, 'failed', 'failed', errorText)
      return
    }
    this.deps.store.updateAgentLastSeen(agent.id, delivery.coveredSeq)
    delivery.status = 'working'
    delivery.waitingReason = ''
    this.deps.store.updateMessage(delivery.replyMessageId, { status: 'working', error: '' })
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(delivery.groupId)
  }

  private isActive(item: InternalDelivery): boolean {
    return item.status === 'queued' || item.status === 'waiting' || item.status === 'sending' || item.status === 'working'
  }

  private finishDelivery(item: InternalDelivery, status: 'failed' | 'cancelled', messageStatus: GroupMessage['status'], error: string): void {
    if (this.activeReplyMessages.get(item.agentId) === item) this.activeReplyMessages.delete(item.agentId)
    item.status = status
    item.waitingReason = ''
    item.error = error
    this.recordBatchOutcome(item, status)
    if (status === 'failed') this.agentErrors.set(item.agentId, error)
    this.deps.store.updateMessage(item.replyMessageId, { status: messageStatus, error })
    this.pruneDeliveries(item.groupId)
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(item.groupId)
    this.pump(item.groupId)
  }

  private interruptAgentDeliveries(
    groupId: string,
    agentId: string,
    reason: string,
    options: { exclude?: InternalDelivery; skipBarriers?: boolean } = {}
  ): boolean {
    const items = (this.deliveries.get(groupId) ?? []).filter(item =>
      item.agentId === agentId &&
      item !== options.exclude &&
      this.isActive(item) &&
      !(options.skipBarriers && item.waitForBatchId !== null) &&
      !item.abort.signal.aborted
    )
    return this.abortDeliveries(groupId, items, reason, { scope: 'agent', agentId })
  }

  private interruptStaleRelays(groupId: string, currentEpoch: number, reason: string): boolean {
    const items = (this.deliveries.get(groupId) ?? []).filter(item =>
      item.kind === 'relay' &&
      this.isActive(item) &&
      item.relayEpoch < currentEpoch &&
      !item.abort.signal.aborted
    )
    return this.abortDeliveries(groupId, items, reason, { scope: 'stale-relay' })
  }

  private abortDeliveries(
    groupId: string,
    items: InternalDelivery[],
    reason: string,
    logContext: { scope: 'agent' | 'stale-relay'; agentId?: string }
  ): boolean {
    if (!items.length) return false
    for (const item of items) {
      item.interruptReason = reason
      item.abort.abort()
      if (item.status === 'working' || item.status === 'sending' || (item.status === 'waiting' && item.waitForBatchId === null)) {
        item.waitingReason = '正在打断…'
      }
    }
    for (const item of items) void this.stopDelivery(item).catch(() => {})
    console.info('[group] agent deliveries interrupted', {
      groupId,
      scope: logContext.scope,
      ...(logContext.agentId ? { agentId: logContext.agentId } : { agentIds: items.map(item => item.agentId) }),
      reason,
      count: items.length,
      statuses: items.map(item => item.status)
    })
    return true
  }

  private haltPendingRelays(
    groupId: string,
    reason: string,
    options: { bumpRelayEpoch?: boolean; bumpTypingEpoch?: boolean } = {}
  ): boolean {
    const bumpRelayEpoch = options.bumpRelayEpoch ?? true
    const nextEpoch = bumpRelayEpoch
      ? (this.relayEpochs.get(groupId) ?? 0) + 1
      : (this.relayEpochs.get(groupId) ?? 0)
    if (bumpRelayEpoch) this.relayEpochs.set(groupId, nextEpoch)
    if (options.bumpTypingEpoch) {
      this.typingEpochs.set(groupId, (this.typingEpochs.get(groupId) ?? 0) + 1)
    }
    const items = (this.deliveries.get(groupId) ?? []).filter(item => item.kind === 'relay' &&
      this.isActive(item) && item.status !== 'working' && !item.abort.signal.aborted)
    for (const item of items) item.abort.abort()
    for (const item of items) void this.stopDelivery(item).catch(() => {})
    if (reason !== 'user-message' || items.length > 0) {
      console.info('[group] relay epoch bumped', {
        groupId,
        reason,
        epoch: nextEpoch,
        typingEpoch: this.typingEpochs.get(groupId) ?? 0,
        cancelledPending: items.length
      })
    }
    return items.length > 0
  }

  private pruneDeliveries(groupId: string): void {
    const list = this.deliveries.get(groupId)
    if (!list) return
    const active = list.filter(item => this.isActive(item))
    const finished = list.filter(item => !active.includes(item)).slice(-MAX_FINISHED_DELIVERIES_KEPT)
    this.deliveries.set(groupId, [...active, ...finished])
  }

  private publicDelivery(item: InternalDelivery): GroupDeliveryItem {
    return {
      id: item.id,
      groupId: item.groupId,
      agentId: item.agentId,
      agentName: item.agentName,
      messageId: item.messageId,
      sourceSeq: item.sourceSeq,
      kind: item.kind,
      status: item.status,
      waitingReason: item.waitingReason,
      error: item.error,
      attempt: item.attempt,
      relayDepth: item.relayDepth,
      createdAt: item.createdAt
    }
  }

  private formatRelaySources(sources: readonly RelaySourceNote[]): { triggerSenderName: string; triggerText: string } {
    return {
      triggerSenderName: [...new Set(sources.map(item => item.agentName))].join('、'),
      triggerText: sources
        .map(item => `【来自 ${item.agentName}（#${item.sourceSeq}）】\n${item.triggerText}`)
        .join('\n\n---\n\n')
    }
  }

  private disambiguateStagedFileName(rawName: string, takenLower: Set<string>): string {
    const base = sanitizeGroupAttachmentFileName(rawName)
    if (!takenLower.has(base.toLowerCase())) {
      takenLower.add(base.toLowerCase())
      return base
    }
    const dot = base.lastIndexOf('.')
    const stem = dot > 0 ? base.slice(0, dot) : base
    const ext = dot > 0 ? base.slice(dot) : ''
    for (let suffix = 2; suffix < 1000; suffix++) {
      const tail = `-${suffix}${ext}`
      const candidate = sanitizeGroupAttachmentFileName(stem.slice(0, Math.max(1, 240 - tail.length)) + tail)
      if (!takenLower.has(candidate.toLowerCase())) {
        takenLower.add(candidate.toLowerCase())
        return candidate
      }
    }
    const fallback = sanitizeGroupAttachmentFileName(`${randomUUID().slice(0, 8)}${ext}`)
    takenLower.add(fallback.toLowerCase())
    return fallback
  }

  private resolveOriginUserAttachmentIds(groupId: string, startMessage: GroupMessage): string[] {
    let current: GroupMessage | null = startMessage
    const seen = new Set<number>()
    const MAX_ORIGIN_WALK = 10_000
    for (let depth = 0; current && depth < MAX_ORIGIN_WALK; depth++) {
      if (seen.has(current.seq)) break
      seen.add(current.seq)
      if (current.senderKind === 'user') {
        return (current.attachments ?? []).map(item => item.id).slice(0, GROUP_MAX_FILES)
      }
      if (current.senderKind !== 'agent' || !current.replyToSeq) break
      current = this.deps.store.getMessageBySeq(groupId, current.replyToSeq)
    }
    if (current && current.senderKind === 'agent') {
      console.warn('[group] origin attachment walk reached safety cap', { groupId, startSeq: startMessage.seq })
    }
    return []
  }

  private mergeRelaySource(
    target: InternalDelivery,
    source: RelaySourceNote,
    nextDepth: number,
    userAttachmentIds: readonly string[] = []
  ): void {
    target.relaySources.push(source)
    if (userAttachmentIds.length > 0) {
      target.userAttachmentIds = [...new Set([...target.userAttachmentIds, ...userAttachmentIds])].slice(0, GROUP_MAX_FILES)
    }
    target.relayDepth = Math.max(target.relayDepth, nextDepth)
    target.sourceContextSeq = Math.max(target.sourceContextSeq, source.sourceContextSeq)
    const combined = this.formatRelaySources(target.relaySources)
    target.triggerSenderName = combined.triggerSenderName
    target.triggerText = combined.triggerText
  }

  private releaseBarrierDelivery(item: InternalDelivery): void {
    const batchId = item.waitForBatchId
    item.waitForBatchId = null
    item.status = 'queued'
    item.waitingReason = ''
    if (!batchId) return
    const outcomes = this.batchOutcomes.get(batchId) ?? []
    const incomplete = outcomes.filter(entry => entry.status !== 'done')
    if (incomplete.length > 0) {
      const note = incomplete
        .map(entry => `${entry.agentName}（${entry.status === 'failed' ? '失败' : '已取消'}）`)
        .join('、')
      item.triggerText = `${item.triggerText}\n\n【并行汇总状态】同批并行成员已全部结束，其中以下成员未正常完成：${note}。请基于已完成的结果继续汇总或指出风险。`
    }
  }

  private recordBatchOutcome(item: InternalDelivery, status: 'done' | 'failed' | 'cancelled'): void {
    if (!item.batchId) return
    const list = this.batchOutcomes.get(item.batchId) ?? []
    list.push({ agentName: item.agentName, status })
    this.batchOutcomes.set(item.batchId, list)
  }

  private cleanupBatchOutcomes(groupId: string): void {
    const list = this.deliveries.get(groupId) ?? []
    if (!list.length && this.batchOutcomes.size === 0) return
    const needed = new Set<string>()
    for (const items of this.deliveries.values()) {
      for (const entry of items) {
        if (this.isActive(entry)) {
          needed.add(entry.batchId)
          if (entry.waitForBatchId) needed.add(entry.waitForBatchId)
        }
      }
    }
    for (const batchId of [...this.batchOutcomes.keys()]) {
      if (!needed.has(batchId)) this.batchOutcomes.delete(batchId)
    }
  }

  private assertRuntimeIdleForCwdChange(agent: GroupAgent): GroupRuntimeAdapter {
    const runtime = this.deps.getRuntime(agent.sessionId)
    if (!runtime || runtime.isDisposed() || this.removingAgents.has(agent.id)) throw new Error('Agent 底层会话不可用。')
    const hasActiveDelivery = (this.deliveries.get(agent.groupId) ?? [])
      .some(item => item.agentId === agent.id && this.isActive(item))
    if (hasActiveDelivery || this.activeReplyMessages.has(agent.id) || runtime.isBusy() || runtime.isTaskRunning()) {
      throw new Error('请等待该成员当前任务完成后再切换或修改工作目录。')
    }
    return runtime
  }

  private assertGroupDirectoriesIdle(groupId: string): void {
    for (const changingGroupId of this.changingAgentDirectories.values()) {
      if (changingGroupId === groupId) throw new Error('请等待群成员的工作目录操作完成。')
    }
  }

  private async withAgentDirectoryChange<T>(agent: GroupAgent, change: () => Promise<T>): Promise<T> {
    if (this.changingAgentDirectories.has(agent.id)) throw new Error('请等待该成员的工作目录操作完成。')
    this.changingAgentDirectories.set(agent.id, agent.groupId)
    try {
      return await change()
    } finally {
      this.changingAgentDirectories.delete(agent.id)
      this.pump(agent.groupId)
      this.deps.onGroupSnapshotChanged(agent.groupId)
    }
  }

  private async createAgentWorktreeInternal(
    group: AgentGroup,
    agent: GroupAgent,
    runtime: GroupRuntimeAdapter,
    options: GroupWorktreeOptions
  ): Promise<GroupAgent> {
    if (runtime.getKind() !== 'local') {
      throw new Error('目前仅本机成员支持自动创建 Git worktree，远端成员请手动指定独立目录。')
    }
    if (!this.deps.worktreeService) {
      throw new Error('Git worktree 服务不可用。')
    }
    if (!runtime.setWorkingDirectory) {
      throw new Error('当前会话不支持切换工作目录。')
    }
    const sourceDir = runtime.getLocalCwd() || this.deps.getGroupBaseDirectory?.(group) || group.localCwd
    if (!sourceDir) {
      throw new Error('无法确定主仓库目录，请先为群聊归属本地 Git 项目或手动指定目录。')
    }
    const created = await this.deps.worktreeService.createWorktree({
      sourceDir,
      groupId: group.id,
      agentId: agent.id,
      agentName: agent.name,
      branchName: options.branchName,
      targetPath: options.targetPath,
      baseRef: options.baseRef
    })
    try {
      await runtime.setWorkingDirectory(created.worktreePath)
    } catch (error) {
      await this.deps.worktreeService.removeWorktree({
        repoRoot: created.repoRoot,
        worktreePath: created.worktreePath,
        branch: created.branch,
        deleteBranch: true,
        force: false
      }).catch(() => {})
      throw error
    }
    return this.deps.store.updateAgentWorktree(agent.id, {
      path: created.worktreePath,
      branch: created.branch,
      repoRoot: created.repoRoot
    })!
  }

  private usesWorktree(agent: GroupAgent, runtime?: GroupRuntimeAdapter): boolean {
    if (!agent.worktreePath || runtime?.getKind() !== 'local') return false
    const cwd = runtime.getLocalCwd()
    const path = /^(?:[A-Za-z]:|\\\\)/.test(agent.worktreePath) ? win32 : posix
    if (!path.isAbsolute(cwd)) return false
    const relativeCwd = path.relative(agent.worktreePath, cwd)
    return relativeCwd !== '..' && !relativeCwd.startsWith('..' + path.sep) && !path.isAbsolute(relativeCwd)
  }

  private computeAgentCwdKey(agent: GroupAgent): string {
    const runtime = this.deps.getRuntime(agent.sessionId)
    if (!runtime) return ''
    if (runtime.getResourceKey) return runtime.getResourceKey()
    const kind = runtime.getKind()
    const cwd = runtime.getCwd().trim()
    if (kind === 'web2term') {
      const target = runtime.getTarget().trim().toLowerCase()
      return target ? `web2term:${target}` : ''
    }
    if (kind === 'ssh') {
      const host = (runtime.getSshHostId() || runtime.getTarget()).trim().toLowerCase()
      return `ssh:${host}:${cwd.replace(/\/+$/, '') || '/'}`
    }
    const normalized = /^[A-Za-z]:/.test(cwd)
      ? cwd.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
      : cwd.replace(/\/+$/, '') || '/'
    return cwd ? `local:${normalized}` : ''
  }

  private computeAgentCwdKeys(agent: GroupAgent): string[] {
    const runtime = this.deps.getRuntime(agent.sessionId)
    if (!runtime) return []
    if (runtime.getAllResourceKeys) return runtime.getAllResourceKeys().filter(Boolean)
    const key = this.computeAgentCwdKey(agent)
    return key ? [key] : []
  }

  private findSharedCwdPeers(self: GroupAgent, allAgents: readonly GroupAgent[], candidateNames: readonly string[]): string[] {
    const selfKeys = new Set(this.computeAgentCwdKeys(self))
    if (selfKeys.size === 0) return []
    const allowed = new Set(candidateNames)
    return allAgents
      .filter(other => other.id !== self.id && allowed.has(other.name) && this.computeAgentCwdKeys(other).some(key => selfKeys.has(key)))
      .map(other => other.name)
  }

  private buildAgentState(agent: GroupAgent): GroupAgentRuntimeState {
    const runtime = this.deps.getRuntime(agent.sessionId)
    const allAgents = this.deps.store.listAgents(agent.groupId)
    const selfKeys = new Set(this.computeAgentCwdKeys(agent))
    const sharesCwdWith = selfKeys.size > 0
      ? allAgents.filter(other => other.id !== agent.id && this.computeAgentCwdKeys(other).some(key => selfKeys.has(key))).map(other => other.name)
      : []
    const terminalTargets = runtime?.getTerminalTargets?.()
    const accountLabel = supportsPlatformAccounts(agent.platformId)
      ? this.deps.listAccounts(agent.platformId).find(item => item.id === agent.accountId)?.label ?? (agent.accountId === DEFAULT_PLATFORM_ACCOUNT_ID ? '默认账号' : agent.accountId.slice(0, 8))
      : '默认账号'
    const activeDelivery = this.activeReplyMessages.get(agent.id)
      ?? (this.deliveries.get(agent.groupId) ?? []).find(item => item.agentId === agent.id && this.isActive(item) && item.waitingReason)
    const waitingReason = activeDelivery?.waitingReason || this.commandWaitingReasons.get(agent.sessionId) || ''
    return {
      agentId: agent.id,
      sessionId: agent.sessionId,
      platformId: agent.platformId,
      accountId: agent.accountId,
      accountLabel,
      conversationId: runtime?.getConversationId() ?? null,
      kind: runtime?.getKind() ?? 'local',
      target: runtime?.getTarget() ?? '本机',
      cwd: runtime?.getCwd() ?? '',
      ...(terminalTargets && terminalTargets.length > 1 ? { terminalCount: terminalTargets.length, terminalTargets } : {}),
      sharesCwdWith,
      usingWorktree: this.usesWorktree(agent, runtime),
      loaded: runtime?.isLoaded() ?? false,
      busy: runtime?.isBusy() ?? false,
      taskRunning: (runtime?.isTaskRunning() ?? false) || this.activeReplyMessages.has(agent.id),
      waitingReason,
      error: this.agentErrors.get(agent.id) ?? '',
      pendingExecutions: (runtime?.listPendingExecutions() ?? []).map(record => ({
        ...toGroupExecutionSummary(record), canApprove: runtime?.canApproveGroupExecution(record.messageId) ?? false
      })),
      pendingQuestion: runtime?.getPendingQuestion() ?? null,
      usageLimit: runtime?.getUsageLimit?.() ?? null,
      humanVerification: runtime?.getHumanVerification?.() ?? null,
      loginRequired: runtime?.getLoginRequired?.() ?? null
    }
  }

}
