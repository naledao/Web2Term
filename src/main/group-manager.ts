import { randomUUID } from 'node:crypto'
import {
  GROUP_USER_TEXT_MAX,
  accountSlotKey,
  extractRelayTargets,
  formatGroupDeltaPrompt,
  nextRoundRobinAgent,
  normalizeGroupAgentName,
  normalizeGroupTitle,
  parseGroupMentions,
  toGroupExecutionSummary
} from '../shared/group-chat'
import type {
  AddGroupAgentDraft,
  AgentGroup,
  ArchivedGroupSummary,
  CreateGroupDraft,
  GroupAgent,
  GroupAgentRuntimeState,
  GroupDeliveryItem,
  GroupDeliveryKind,
  GroupMessage,
  GroupSnapshot,
  GroupSummary,
  SendGroupMessageDraft,
  UpdateGroupAgentDraft,
  UpdateGroupDraft
} from '../shared/group-chat'
import type { AccountPlatformId, PlatformAccount } from '../shared/platform-accounts'
import { DEFAULT_PLATFORM_ACCOUNT_ID, supportsPlatformAccounts } from '../shared/platform-accounts'
import type { EmbedBounds, ExecutionRecord } from '../shared/types'
import type { FocusSendOutcome, FocusStopOutcome } from '../shared/focus-chat'
import { GroupAccountConflictError, type GroupStore } from './group-store'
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
  isLoaded(): boolean
  isBusy(): boolean
  isTaskRunning(): boolean
  isDisposed(): boolean
  listPendingExecutions(): ExecutionRecord[]
  ensureLoadedForGroup(bounds?: EmbedBounds | null): void
  sendGroupTurn(request: { text: string; groupTurnId: string; platformId?: string }): Promise<FocusSendOutcome>
  runExecutionFromGroup(messageId: string): Promise<void>
  skipExecutionFromGroup(messageId: string): Promise<void>
  stopGroupGeneration(): Promise<FocusStopOutcome>
  unloadChatPages(): Promise<void>
}

interface InternalDelivery extends GroupDeliveryItem {
  triggerText: string
  triggerSenderName: string
  sourceMessageId: string
  replyMessageId: string | null
  coveredSeq: number
  abort: AbortController
  force: boolean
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
  }): GroupRuntimeAdapter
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
  invalid: '消息内容无效或过长。'
}

export class GroupManager {
  private readonly deliveries = new Map<string, InternalDelivery[]>()
  private readonly activeDeliveries = new Map<string, InternalDelivery>()
  private readonly serialPumping = new Set<string>()
  private readonly lastRoundRobinSpeaker = new Map<string, string>()
  private readonly relayCounters = new Map<string, number>()
  private readonly activeReplyMessages = new Map<string, { groupId: string; agentId: string; deliveryId: string; messageId: string }>()
  private readonly pendingWaitingReasons = new Map<string, string>()
  private readonly commandWaitingReasons = new Map<string, string>()
  private readonly agentErrors = new Map<string, string>()

  constructor(private readonly deps: GroupManagerDeps) {
    this.deps.accountSendCoordinator.onChanged(() => this.emitActiveGroups())
    this.deps.resourceLeaseCoordinator.onChanged(() => this.emitActiveGroups())
  }

  listSummaries(): GroupSummary[] {
    return this.deps.store.listGroups().map(group => {
      const agents = this.deps.store.listAgents(group.id)
      let activeCount = 0
      let taskRunning = false
      let pendingExecutionCount = 0
      for (const agent of agents) {
        const runtime = this.deps.getRuntime(agent.sessionId)
        if (!runtime) continue
        if (runtime.isLoaded()) activeCount++
        if (runtime.isTaskRunning()) taskRunning = true
        pendingExecutionCount += runtime.listPendingExecutions().length
      }
      const hasActiveDelivery = (this.deliveries.get(group.id) ?? []).some(item =>
        item.status === 'queued' || item.status === 'waiting' || item.status === 'sending' || item.status === 'working'
      )
      return {
        id: group.id,
        title: group.title,
        projectId: group.projectId,
        memberCount: agents.length,
        activeCount,
        taskRunning: taskRunning || hasActiveDelivery,
        pendingExecutionCount,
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
    return {
      group,
      agents,
      agentStates,
      messages,
      deliveries: list,
      relayCount: this.relayCounters.get(groupId) ?? 0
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
      sshHostId: draft.sshHostId ?? ''
    })
    this.deps.store.appendMessage({
      groupId: group.id,
      senderKind: 'system',
      senderName: '系统',
      text: `群聊「${group.title}」已创建。每个 Agent 都是完整会话；同一个账号在本群内最多创建 1 个 Agent。`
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
      sshHostId: runtime.getSshHostId()
    })
    const platformId = runtime.getPlatformId()
    const accountId = runtime.getAccountId(platformId)
    const agent = this.deps.store.addAgent({
      groupId: group.id,
      sessionId: runtime.id,
      name: normalizeGroupAgentName(runtime.getTitle()) || '成员 1',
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
    if (!existing || existing.archivedAt !== null) throw new Error('群聊不存在或已归档。')
    if (patch.defaultAgentId !== undefined && patch.defaultAgentId !== null) {
      const member = this.deps.store.getAgent(patch.defaultAgentId)
      if (!member || member.groupId !== groupId) throw new Error('默认发言 Agent 不属于本群。')
    }
    const updated = this.deps.store.updateGroup(groupId, patch)!
    if (patch.paused === true) {
      this.haltPendingRelays(groupId)
    }
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return updated
  }

  clearProject(projectId: string): void {
    this.deps.store.clearProject(projectId)
    this.deps.onGroupsChanged()
  }

  archiveGroup(groupId: string): boolean {
    this.stopAllInGroup(groupId)
    const memberSessionIds = this.deps.store.archiveGroup(groupId)
    if (!memberSessionIds.length && !this.deps.store.getGroup(groupId)?.archivedAt) return false
    for (const sessionId of memberSessionIds) {
      this.deps.accountSendCoordinator.releaseOwner(sessionId)
      this.deps.resourceLeaseCoordinator.releaseOwner(sessionId)
      this.deps.archiveMemberSession(sessionId)
    }
    this.deliveries.delete(groupId)
    this.relayCounters.delete(groupId)
    this.lastRoundRobinSpeaker.delete(groupId)
    this.deps.onSessionsChanged()
    this.deps.onGroupsChanged()
    return true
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
    if (!group || group.archivedAt !== null) throw new Error('群聊不存在或已归档。')
    const name = normalizeGroupAgentName(draft.name)
    if (!name) throw new Error('请输入 Agent 名称。')
    const accountId = draft.accountId || DEFAULT_PLATFORM_ACCOUNT_ID
    const conflict = this.deps.store.findAgentByAccount(groupId, draft.platformId, accountId)
    if (conflict) throw new GroupAccountConflictError(conflict.name)

    const runtime = this.deps.createMemberRuntime({
      group,
      platformId: draft.platformId,
      accountId,
      name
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
    this.deps.store.appendMessage({
      groupId,
      senderKind: 'system',
      senderName: '系统',
      text: `已添加成员「${agent.name}」（${agent.platformId}），继承当前群环境配置。`
    })
    this.deps.onSessionsChanged()
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return agent
  }

  addExistingSessionToGroup(
    groupId: string,
    sessionId: string,
    options: { name?: string; color?: string; rolePrompt?: string } = {}
  ): GroupAgent {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null) throw new Error('群聊不存在或已归档。')
    const runtime = this.deps.getRuntime(sessionId)
    if (!runtime || runtime.isDisposed()) throw new Error('所选会话不存在或已关闭。')
    if (runtime.getGroupId()) throw new Error('该会话已加入其他群聊。')
    const platformId = runtime.getPlatformId()
    const accountId = runtime.getAccountId(platformId)
    const conflict = this.deps.store.findAgentByAccount(groupId, platformId, accountId)
    if (conflict) throw new GroupAccountConflictError(conflict.name)
    const name = normalizeGroupAgentName(options.name ?? runtime.getTitle()) || '新成员'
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
    const updated = this.deps.store.updateAgent(agentId, patch)
    if (!updated) throw new Error('Agent 已不在群聊中。')
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(updated.groupId)
    return updated
  }

  removeAgent(agentId: string): boolean {
    const current = this.deps.store.getAgent(agentId)
    if (!current) return false
    this.cancelAgentDeliveries(current.groupId, agentId)
    const removed = this.deps.store.removeAgent(agentId)
    if (!removed) return false
    const runtime = this.deps.getRuntime(removed.sessionId)
    runtime?.setGroupId(null)
    this.deps.accountSendCoordinator.releaseOwner(removed.sessionId)
    this.deps.resourceLeaseCoordinator.releaseOwner(removed.sessionId)
    this.agentErrors.delete(agentId)
    this.deps.store.appendMessage({
      groupId: removed.groupId,
      senderKind: 'system',
      senderName: '系统',
      text: `成员「${current.name}」已移出群聊，其账号槽位已释放，底层会话已回到单聊列表。`
    })
    this.deps.onSessionsChanged()
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(removed.groupId)
    return true
  }

  async unloadAgentPages(agentId: string): Promise<void> {
    const agent = this.deps.store.getAgent(agentId)
    if (!agent) throw new Error('Agent 已不在群聊中。')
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

  assertCanSwitchSessionPlatform(sessionId: string, nextPlatformId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    const runtime = this.deps.getRuntime(sessionId)
    const nextAccountId = runtime?.getAccountId(nextPlatformId) || DEFAULT_PLATFORM_ACCOUNT_ID
    const conflict = this.deps.store.findAgentByAccount(agent.groupId, nextPlatformId, nextAccountId, agent.id)
    if (conflict) throw new GroupAccountConflictError(conflict.name)
  }

  assertCanSwitchSessionAccount(sessionId: string, platformId: string, nextAccountId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    const conflict = this.deps.store.findAgentByAccount(agent.groupId, platformId, nextAccountId, agent.id)
    if (conflict) throw new GroupAccountConflictError(conflict.name)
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
    if (this.haltPendingRelays(groupId)) {
      this.deps.onGroupSnapshotChanged(groupId)
    }
  }

  sendUserMessage(groupId: string, draft: SendGroupMessageDraft): GroupMessage {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null) throw new Error('群聊不存在或已归档。')
    const text = String(draft.text ?? '').trim()
    if (!text) throw new Error('请输入消息内容。')
    if (text.length > GROUP_USER_TEXT_MAX) throw new Error(`消息长度不能超过 ${GROUP_USER_TEXT_MAX} 个字符。`)

    const agents = this.deps.store.listAgents(groupId)
    if (!agents.length) throw new Error('群里还没有 Agent，请先点击「添加 Agent」。')

    // Safety interlock: a fresh user turn cancels stale auto-relay hops and resets the budget.
    this.haltPendingRelays(groupId)
    this.relayCounters.set(groupId, 0)
    if (group.paused) this.deps.store.updateGroup(groupId, { paused: false })

    const parsed = parseGroupMentions(text, agents)
    const explicitIds = new Set([...(draft.targetAgentIds ?? []), ...parsed.agentIds])
    const mentionAll = Boolean(draft.targetAll || parsed.mentionAll)

    let targets: GroupAgent[] = []
    let kind: GroupDeliveryKind = 'user'
    if (mentionAll) {
      targets = agents.filter(agent => !agent.muted)
      kind = 'all'
    } else if (explicitIds.size > 0) {
      targets = agents.filter(agent => explicitIds.has(agent.id))
      kind = 'user'
    } else if (group.dispatchMode === 'round_robin') {
      const next = nextRoundRobinAgent(agents, this.lastRoundRobinSpeaker.get(groupId) ?? null)
      if (next) targets = [next]
      kind = 'round_robin'
    } else {
      const defaultAgent = (group.defaultAgentId && agents.find(agent => agent.id === group.defaultAgentId && !agent.muted))
        ?? agents.find(agent => !agent.muted)
      if (defaultAgent) targets = [defaultAgent]
      kind = 'user'
    }

    const message = this.deps.store.appendMessage({
      groupId,
      senderKind: 'user',
      senderName: '我',
      targetAgentIds: targets.map(agent => agent.id),
      targetAll: mentionAll,
      text,
      status: 'done'
    })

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

    const isParallel = mentionAll && group.allOrder === 'parallel'
    for (const target of targets) {
      this.enqueueDelivery({
        groupId,
        agent: target,
        sourceMessage: message,
        kind,
        triggerText: text,
        triggerSenderName: '用户',
        relayDepth: 0,
        force: explicitIds.has(target.id) && !mentionAll
      }, isParallel)
    }
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return message
  }

  forceAgentSpeak(groupId: string, agentId: string, hint = '请结合上方群消息发言。'): void {
    const group = this.deps.store.getGroup(groupId)
    const agent = this.deps.store.getAgent(agentId)
    if (!group || !agent || agent.groupId !== groupId) throw new Error('目标 Agent 不存在。')
    const message = this.deps.store.appendMessage({
      groupId,
      senderKind: 'system',
      senderName: '系统',
      text: `已点名「${agent.name}」强制发言。`
    })
    this.enqueueDelivery({
      groupId,
      agent,
      sourceMessage: message,
      kind: 'force',
      triggerText: hint,
      triggerSenderName: '用户',
      relayDepth: 0,
      force: true
    }, false)
    this.deps.onGroupSnapshotChanged(groupId)
  }

  retryMessageDelivery(groupId: string, messageId: string): void {
    const group = this.deps.store.getGroup(groupId)
    const message = this.deps.store.getMessage(messageId)
    if (!group || !message || message.groupId !== groupId) throw new Error('消息不存在。')
    if (message.senderKind !== 'agent' || !message.senderAgentId) throw new Error('仅支持重试失败的 Agent 回复。')
    const agent = this.deps.store.getAgent(message.senderAgentId)
    if (!agent) throw new Error('对应 Agent 已移出群聊。')
    const source = message.replyToSeq
      ? this.deps.store.listMessages(groupId, 300).find(item => item.seq === message.replyToSeq) ?? message
      : message
    this.deps.store.updateMessage(message.id, { status: 'queued', error: '' })
    this.enqueueDelivery({
      groupId,
      agent,
      sourceMessage: source,
      kind: 'retry',
      triggerText: source.senderKind === 'system' ? '请继续处理上一条群消息。' : source.text,
      triggerSenderName: source.senderName || '用户',
      relayDepth: 0,
      force: true,
      existingReplyMessageId: message.id
    }, false)
    this.deps.onGroupSnapshotChanged(groupId)
  }

  cancelDelivery(groupId: string, deliveryId: string): boolean {
    const list = this.deliveries.get(groupId)
    if (!list) return false
    const item = list.find(entry => entry.id === deliveryId)
    if (!item || item.status === 'done' || item.status === 'cancelled' || item.status === 'failed') return false
    item.abort.abort()
    item.status = 'cancelled'
    item.waitingReason = ''
    if (item.replyMessageId) {
      this.deps.store.updateMessage(item.replyMessageId, { status: 'cancelled', error: '已取消发送。' })
      this.activeReplyMessages.delete(item.agentId)
    }
    this.pruneDeliveries(groupId)
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
    return true
  }

  stopAllInGroup(groupId: string): void {
    this.haltPendingRelays(groupId)
    const list = this.deliveries.get(groupId) ?? []
    for (const item of list) {
      if (item.status === 'queued' || item.status === 'waiting' || item.status === 'sending' || item.status === 'working') {
        item.abort.abort()
        item.status = 'cancelled'
        item.waitingReason = ''
        if (item.replyMessageId) {
          this.deps.store.updateMessage(item.replyMessageId, { status: 'stopped', error: '已停止生成。' })
        }
      }
    }
    for (const agent of this.deps.store.listAgents(groupId)) {
      this.activeReplyMessages.delete(agent.id)
      const runtime = this.deps.getRuntime(agent.sessionId)
      if (runtime && runtime.isTaskRunning()) {
        void runtime.stopGroupGeneration()
      }
    }
    this.pruneDeliveries(groupId)
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(groupId)
  }

  async runExecution(groupId: string, sessionId: string, messageId: string): Promise<void> {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || agent.groupId !== groupId) throw new Error('该执行请求不属于此群聊。')
    const runtime = this.deps.getRuntime(sessionId)
    if (!runtime) throw new Error('Agent 会话不可用。')
    await runtime.runExecutionFromGroup(messageId)
    this.deps.onGroupSnapshotChanged(groupId)
  }

  async skipExecution(groupId: string, sessionId: string, messageId: string): Promise<void> {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent || agent.groupId !== groupId) throw new Error('该执行请求不属于此群聊。')
    const runtime = this.deps.getRuntime(sessionId)
    if (!runtime) throw new Error('Agent 会话不可用。')
    await runtime.skipExecutionFromGroup(messageId)
    this.deps.onGroupSnapshotChanged(groupId)
  }

  onAgentReplySettled(sessionId: string, _messageId: string, text: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    const active = this.activeReplyMessages.get(agent.id)
    const group = this.deps.store.getGroup(agent.groupId)
    if (!group || group.archivedAt !== null) return

    let replyMessage: GroupMessage | null = null
    if (active) {
      replyMessage = this.deps.store.updateMessage(active.messageId, {
        text: text.trim() || '（无文字回复）',
        status: 'done',
        error: ''
      })
      const delivery = (this.deliveries.get(agent.groupId) ?? []).find(item => item.id === active.deliveryId)
      if (delivery) {
        if (delivery.coveredSeq > 0) this.deps.store.updateAgentLastSeen(agent.id, delivery.coveredSeq)
        delivery.status = 'done'
        delivery.waitingReason = ''
        this.activeDeliveries.delete(delivery.id)
      }
      this.activeReplyMessages.delete(agent.id)
      this.lastRoundRobinSpeaker.set(group.id, agent.id)
      this.pruneDeliveries(group.id)
    } else if (agent.syncDirectMessages && text.trim()) {
      replyMessage = this.deps.store.appendMessage({
        groupId: group.id,
        senderKind: 'agent',
        senderAgentId: agent.id,
        senderName: agent.name,
        senderColor: agent.color,
        senderPlatformId: agent.platformId,
        text: text.trim(),
        status: 'done'
      })
    }

    if (active && replyMessage && group.dispatchMode === 'auto_relay' && !group.paused) {
      const currentDepth = this.relayCounters.get(group.id) ?? 0
      if (currentDepth < group.maxRelayTurns) {
        const agents = this.deps.store.listAgents(group.id)
        const relayIds = extractRelayTargets(text, agent.id, agents)
        if (relayIds.length > 0) {
          const nextDepth = currentDepth + 1
          this.relayCounters.set(group.id, nextDepth)
          const targetAgents = agents.filter(item => relayIds.includes(item.id))
          this.deps.store.appendMessage({
            groupId: group.id,
            senderKind: 'system',
            senderName: '系统',
            text: `「${agent.name}」已自动交接给 ${targetAgents.map(item => `「${item.name}」`).join('、')}（第 ${nextDepth}/${group.maxRelayTurns} 棒）。`
          })
          for (const target of targetAgents) {
            this.enqueueDelivery({
              groupId: group.id,
              agent: target,
              sourceMessage: replyMessage,
              kind: 'relay',
              triggerText: text,
              triggerSenderName: agent.name,
              relayDepth: nextDepth,
              force: false
            }, false)
          }
        }
      } else {
        const agents = this.deps.store.listAgents(group.id)
        if (extractRelayTargets(text, agent.id, agents).length > 0) {
          this.deps.store.appendMessage({
            groupId: group.id,
            senderKind: 'system',
            senderName: '系统',
            text: `已达到自动接力上限（${group.maxRelayTurns} 棒），已暂停继续派发。你可以继续发消息或点名指定下一位。`
          })
        }
      }
    }

    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(group.id)
    void this.pumpSerial(group.id)
  }

  onAgentTurnStopped(sessionId: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    if (!agent) return
    const active = this.activeReplyMessages.get(agent.id)
    if (!active) return
    this.deps.store.updateMessage(active.messageId, { status: 'stopped', error: '回复已中断或出错。' })
    const delivery = (this.deliveries.get(agent.groupId) ?? []).find(item => item.id === active.deliveryId)
    if (delivery) {
      delivery.status = 'failed'
      delivery.error = '回复已中断或出错。'
      this.activeDeliveries.delete(delivery.id)
    }
    this.activeReplyMessages.delete(agent.id)
    this.pruneDeliveries(agent.groupId)
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(agent.groupId)
    void this.pumpSerial(agent.groupId)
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
    if (active) {
      const summaries = records.slice(-12).map(toGroupExecutionSummary)
      this.deps.store.updateMessage(active.messageId, { executions: summaries })
    }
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
      kind: GroupDeliveryKind
      triggerText: string
      triggerSenderName: string
      relayDepth: number
      force: boolean
      existingReplyMessageId?: string
    },
    runInParallel: boolean
  ): void {
    const replyMessageId = input.existingReplyMessageId ?? this.deps.store.appendMessage({
      groupId: input.groupId,
      senderKind: 'agent',
      senderAgentId: input.agent.id,
      senderName: input.agent.name,
      senderColor: input.agent.color,
      senderPlatformId: input.agent.platformId,
      replyToSeq: input.sourceMessage.seq,
      text: '',
      status: 'queued'
    }).id

    const delivery: InternalDelivery = {
      id: randomUUID(),
      groupId: input.groupId,
      agentId: input.agent.id,
      agentName: input.agent.name,
      messageId: replyMessageId,
      sourceSeq: input.sourceMessage.seq,
      kind: input.kind,
      status: 'queued',
      waitingReason: '',
      error: '',
      attempt: 0,
      relayDepth: input.relayDepth,
      createdAt: Date.now(),
      triggerText: input.triggerText,
      triggerSenderName: input.triggerSenderName,
      sourceMessageId: input.sourceMessage.id,
      replyMessageId,
      coveredSeq: 0,
      abort: new AbortController(),
      force: input.force
    }
    const list = this.deliveries.get(input.groupId) ?? []
    list.push(delivery)
    this.deliveries.set(input.groupId, list)

    if (runInParallel) {
      void this.executeDelivery(delivery)
    } else {
      void this.pumpSerial(input.groupId)
    }
  }

  private async pumpSerial(groupId: string): Promise<void> {
    if (this.serialPumping.has(groupId)) return
    const list = this.deliveries.get(groupId)
    if (!list) return
    const hasWorking = list.some(item => item.status === 'sending' || item.status === 'working' || item.status === 'waiting')
    if (hasWorking) return
    const next = list.find(item => item.status === 'queued')
    if (!next) return
    this.serialPumping.add(groupId)
    try {
      await this.executeDelivery(next)
    } finally {
      this.serialPumping.delete(groupId)
    }
  }

  private async executeDelivery(delivery: InternalDelivery): Promise<void> {
    const group = this.deps.store.getGroup(delivery.groupId)
    const agent = this.deps.store.getAgent(delivery.agentId)
    if (!group || group.archivedAt !== null || !agent || delivery.abort.signal.aborted) {
      delivery.status = 'cancelled'
      if (delivery.replyMessageId) {
        this.deps.store.updateMessage(delivery.replyMessageId, { status: 'cancelled', error: '已取消。' })
      }
      this.pruneDeliveries(delivery.groupId)
      this.deps.onGroupSnapshotChanged(delivery.groupId)
      void this.pumpSerial(delivery.groupId)
      return
    }
    if (agent.muted && !delivery.force) {
      delivery.status = 'cancelled'
      if (delivery.replyMessageId) {
        this.deps.store.updateMessage(delivery.replyMessageId, { status: 'cancelled', error: '成员已静音。' })
      }
      this.pruneDeliveries(delivery.groupId)
      this.deps.onGroupSnapshotChanged(delivery.groupId)
      void this.pumpSerial(delivery.groupId)
      return
    }
    const runtime = this.deps.getRuntime(agent.sessionId)
    if (!runtime || runtime.isDisposed()) {
      this.failDelivery(delivery, agent, 'Agent 底层会话已关闭。')
      return
    }

    delivery.attempt += 1
    delivery.status = 'sending'
    delivery.waitingReason = ''
    this.agentErrors.delete(agent.id)
    this.activeDeliveries.set(delivery.id, delivery)
    this.deps.store.updateMessage(delivery.replyMessageId!, { status: 'sending', error: '' })
    this.deps.onGroupSnapshotChanged(delivery.groupId)

    try {
      runtime.ensureLoadedForGroup(this.deps.getLastSlotBounds())
    } catch (error) {
      this.failDelivery(delivery, agent, `加载网页失败：${error instanceof Error ? error.message : String(error)}`)
      return
    }

    const allAgents = this.deps.store.listAgents(group.id)
    const unread = this.deps.store.listUnreadMessages(group.id, agent.lastSeenGroupSeq, agent.id)
      .filter(msg => msg.seq !== delivery.sourceSeq)
    const formatted = formatGroupDeltaPrompt({
      group,
      self: agent,
      agents: allAgents,
      unreadMessages: unread,
      triggerText: delivery.triggerText,
      triggerSenderName: delivery.triggerSenderName,
      isAutoRelay: delivery.kind === 'relay',
      relayDepth: delivery.relayDepth,
      maxRelayTurns: group.maxRelayTurns
    })
    delivery.coveredSeq = Math.max(formatted.coveredUpToSeq, delivery.sourceSeq)
    this.deps.store.updateMessage(delivery.replyMessageId!, { syncCount: formatted.syncCount })

    const accountKey = accountSlotKey(agent.platformId, agent.accountId)
    const holder = this.deps.accountSendCoordinator.holder(accountKey)
    if (holder && holder.ownerId !== agent.sessionId) {
      delivery.status = 'waiting'
      delivery.waitingReason = `等待同账号「${holder.ownerLabel}」发送完成…`
      this.pendingWaitingReasons.set(agent.id, delivery.waitingReason)
      this.deps.onGroupSnapshotChanged(delivery.groupId)
    }

    this.activeReplyMessages.set(agent.id, {
      groupId: group.id,
      agentId: agent.id,
      deliveryId: delivery.id,
      messageId: delivery.replyMessageId!
    })

    let outcome: FocusSendOutcome
    try {
      outcome = await runtime.sendGroupTurn({
        text: formatted.prompt,
        groupTurnId: delivery.id,
        platformId: agent.platformId
      })
    } catch (error) {
      this.pendingWaitingReasons.delete(agent.id)
      this.failDelivery(delivery, agent, error instanceof Error ? error.message : String(error))
      return
    }

    this.pendingWaitingReasons.delete(agent.id)
    if (delivery.abort.signal.aborted) {
      this.activeReplyMessages.delete(agent.id)
      this.activeDeliveries.delete(delivery.id)
      delivery.status = 'cancelled'
      this.deps.store.updateMessage(delivery.replyMessageId!, { status: 'cancelled', error: '已取消。' })
      this.pruneDeliveries(delivery.groupId)
      this.deps.onGroupSnapshotChanged(delivery.groupId)
      void this.pumpSerial(delivery.groupId)
      return
    }

    if (outcome === 'ok' || outcome === 'queued') {
      // Advance cursor only after Web2Term accepts/confirms submission.
      if (outcome === 'ok') this.deps.store.updateAgentLastSeen(agent.id, delivery.coveredSeq)
      if (delivery.status === 'sending' || delivery.status === 'waiting') {
        delivery.status = 'working'
        delivery.waitingReason = ''
        this.deps.store.updateMessage(delivery.replyMessageId!, { status: 'working', error: '' })
      }
      this.deps.onGroupsChanged()
      this.deps.onGroupSnapshotChanged(delivery.groupId)
      return
    }

    this.failDelivery(delivery, agent, DELIVERY_ERROR_LABELS[outcome] || `发送失败：${outcome}`)
  }

  private failDelivery(delivery: InternalDelivery, agent: GroupAgent, error: string): void {
    this.activeReplyMessages.delete(agent.id)
    this.activeDeliveries.delete(delivery.id)
    this.pendingWaitingReasons.delete(agent.id)
    delivery.status = 'failed'
    delivery.waitingReason = ''
    delivery.error = error
    this.agentErrors.set(agent.id, error)
    if (delivery.replyMessageId) {
      this.deps.store.updateMessage(delivery.replyMessageId, { status: 'failed', error })
    }
    this.pruneDeliveries(delivery.groupId)
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(delivery.groupId)
    void this.pumpSerial(delivery.groupId)
  }

  private haltPendingRelays(groupId: string): boolean {
    const list = this.deliveries.get(groupId)
    if (!list) return false
    let changed = false
    for (const item of list) {
      if (item.kind === 'relay' && (item.status === 'queued' || item.status === 'waiting')) {
        item.abort.abort()
        item.status = 'cancelled'
        item.waitingReason = ''
        if (item.replyMessageId) {
          this.deps.store.updateMessage(item.replyMessageId, { status: 'cancelled', error: '用户打断，已暂停自动接力。' })
        }
        changed = true
      }
    }
    if (changed) this.pruneDeliveries(groupId)
    return changed
  }

  private cancelAgentDeliveries(groupId: string, agentId: string): void {
    const list = this.deliveries.get(groupId) ?? []
    for (const item of list) {
      if (item.agentId === agentId && (item.status === 'queued' || item.status === 'waiting' || item.status === 'sending' || item.status === 'working')) {
        item.abort.abort()
        item.status = 'cancelled'
        item.waitingReason = ''
        if (item.replyMessageId) {
          this.deps.store.updateMessage(item.replyMessageId, { status: 'cancelled', error: '成员已移出群聊。' })
        }
      }
    }
    this.activeReplyMessages.delete(agentId)
    this.pruneDeliveries(groupId)
  }

  private pruneDeliveries(groupId: string): void {
    const list = this.deliveries.get(groupId)
    if (!list) return
    const active = list.filter(item => item.status === 'queued' || item.status === 'waiting' || item.status === 'sending' || item.status === 'working')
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

  private buildAgentState(agent: GroupAgent): GroupAgentRuntimeState {
    const runtime = this.deps.getRuntime(agent.sessionId)
    const accountLabel = supportsPlatformAccounts(agent.platformId)
      ? this.deps.listAccounts(agent.platformId).find(item => item.id === agent.accountId)?.label ?? (agent.accountId === DEFAULT_PLATFORM_ACCOUNT_ID ? '默认账号' : agent.accountId.slice(0, 8))
      : '默认账号'
    const waitingReason = this.pendingWaitingReasons.get(agent.id) || this.commandWaitingReasons.get(agent.sessionId) || ''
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
      loaded: runtime?.isLoaded() ?? false,
      busy: runtime?.isBusy() ?? false,
      taskRunning: (runtime?.isTaskRunning() ?? false) || this.activeReplyMessages.has(agent.id),
      waitingReason,
      error: this.agentErrors.get(agent.id) ?? '',
      pendingExecutions: (runtime?.listPendingExecutions() ?? []).map(toGroupExecutionSummary)
    }
  }

  private emitActiveGroups(): void {
    for (const group of this.deps.store.listGroups()) {
      this.deps.onGroupSnapshotChanged(group.id)
    }
  }
}
