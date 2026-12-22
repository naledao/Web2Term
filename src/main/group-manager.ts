import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PreparedAttachment } from './file-access'
import {
  GROUP_HANDOFF_MARKER,
  GROUP_USER_TEXT_MAX,
  isReservedGroupAgentName,
  neutralizeForeignCodeBlocks,
  accountSlotKey,
  diagnoseRelayMentions,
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
  canApproveGroupExecution(messageId: string): boolean
  ensureLoadedForGroup(bounds?: EmbedBounds | null): void
  sendGroupTurn(request: GroupTurnRequest): Promise<FocusSendOutcome>
  runExecutionFromGroup(messageId: string): Promise<void>
  skipExecutionFromGroup(messageId: string): Promise<void>
  stopGroupGeneration(groupTurnId: string): Promise<FocusStopOutcome>
  resetForGroup(): Promise<void>
  unloadChatPages(): Promise<void>
}

export interface GroupTurnRequest {
  groupId: string
  groupTurnId: string
  platformId: string
  accountId: string
  text: string
  attachments?: PreparedAttachment[]
  onWaitingReason?: (reason: string) => void
  signal: AbortSignal
}

interface InternalDelivery extends GroupDeliveryItem {
  triggerText: string
  triggerSenderName: string
  sourceContextSeq: number
  parallel: boolean
  relayEpoch: number
  replyMessageId: string
  sending?: Promise<FocusSendOutcome>
  stopping?: Promise<void>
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
  invalid: '消息内容无效或过长。',
  'upload-failed': '群聊记录附件上传失败，请检查当前平台是否支持附件或切入完整视图核对。',
  'unsupported-file-type': '当前平台不支持上传 Markdown 附件。'
}

export class GroupManager {
  private readonly deliveries = new Map<string, InternalDelivery[]>()
  private readonly pumping = new Set<string>()
  private readonly lastRoundRobinSpeaker = new Map<string, string>()
  private readonly relayCounters = new Map<string, number>()
  private readonly relayEpochs = new Map<string, number>()
  private readonly activeReplyMessages = new Map<string, InternalDelivery>()
  private readonly archiving = new Set<string>()
  private readonly resetting = new Set<string>()
  private readonly removingAgents = new Set<string>()
  private readonly commandWaitingReasons = new Map<string, string>()
  private readonly agentErrors = new Map<string, string>()

  constructor(private readonly deps: GroupManagerDeps) {}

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
        memberSessionIds: agents.map(agent => agent.sessionId),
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
      sshHostId: draft.sshHostId ?? '',
      sshCwd: draft.sshCwd ?? ''
    })
    this.deps.store.appendMessage({
      groupId: group.id,
      senderKind: 'system',
      senderName: '系统',
      text: `群聊「${group.title}」已创建。同一个账号在本群内最多创建 1 个 Agent。`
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
    if (patch.defaultAgentId !== undefined && patch.defaultAgentId !== null) {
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
      this.relayEpochs.set(groupId, (this.relayEpochs.get(groupId) ?? 0) + 1)
      this.lastRoundRobinSpeaker.delete(groupId)
      for (const agent of agents) {
        this.activeReplyMessages.delete(agent.id)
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
    this.archiving.add(groupId)
    try {
      await this.stopAllInGroup(groupId)
      const memberSessionIds = this.deps.store.archiveGroup(groupId)
      for (const sessionId of memberSessionIds) this.deps.archiveMemberSession(sessionId)
      this.deliveries.delete(groupId)
      this.relayCounters.delete(groupId)
      this.relayEpochs.delete(groupId)
      this.lastRoundRobinSpeaker.delete(groupId)
      this.deps.onSessionsChanged()
      this.deps.onGroupsChanged()
      return true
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
    this.deps.store.assertAgentName(name, this.deps.store.listAgents(groupId))
    const accountId = draft.accountId || DEFAULT_PLATFORM_ACCOUNT_ID
    if (supportsPlatformAccounts(draft.platformId) && !this.deps.listAccounts(draft.platformId)
      .some(account => account.id === accountId && !account.cleanupPending)) throw new Error('所选账号已不可用，请重新选择。')
    if (!supportsPlatformAccounts(draft.platformId) && accountId !== DEFAULT_PLATFORM_ACCOUNT_ID) {
      throw new Error('该平台仅支持默认账号。')
    }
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
    if (runtime.getGroupId() !== groupId) runtime.setGroupId(groupId)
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
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) throw new Error('群聊不可用。')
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
    const previous = this.deps.store.getAgent(agentId)
    const updated = this.deps.store.updateAgent(agentId, patch)
    if (!updated) throw new Error('Agent 已不在群聊中。')
    if (previous && (previous.muted !== updated.muted || previous.name !== updated.name)) {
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
    return updated
  }

  async removeAgent(agentId: string): Promise<boolean> {
    const current = this.deps.store.getAgent(agentId)
    if (!current || this.removingAgents.has(agentId) || this.archiving.has(current.groupId) || this.resetting.has(current.groupId)) return false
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
    this.pump(removed.groupId)
    return true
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
    if (this.haltPendingRelays(groupId, 'composer-typing')) {
      this.deps.onGroupSnapshotChanged(groupId)
    }
  }

  sendUserMessage(groupId: string, draft: SendGroupMessageDraft): GroupMessage {
    const group = this.deps.store.getGroup(groupId)
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId)) throw new Error('群聊不可用。')
    const text = String(draft.text ?? '').trim()
    if (!text) throw new Error('请输入消息内容。')
    if (text.length > GROUP_USER_TEXT_MAX) throw new Error(`消息长度不能超过 ${GROUP_USER_TEXT_MAX} 个字符。`)

    const agents = this.deps.store.listAgents(groupId)
    if (!agents.length) throw new Error('群里还没有 Agent，请先点击「添加 Agent」。')

    // Safety interlock: a fresh user turn cancels stale auto-relay hops and resets the budget.
    this.haltPendingRelays(groupId, 'user-message')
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
      const lastSpeakerId = this.deps.store.latestUnmutedAgentSpeakerId(groupId)
      const fallback = agents.find(agent => agent.id === lastSpeakerId)
        ?? agents.find(agent => agent.id === group.defaultAgentId && !agent.muted)
        ?? agents.find(agent => !agent.muted)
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
    console.info('[group] user message dispatched', {
      groupId,
      seq: message.seq,
      dispatchMode: group.dispatchMode,
      paused: group.paused,
      kind,
      mentionAll,
      parallel: isParallel,
      targets: targets.map(agent => agent.name)
    })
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
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId) || !agent || agent.groupId !== groupId) throw new Error('目标 Agent 不存在。')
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
    if (!group || group.archivedAt !== null || this.archiving.has(groupId) || this.resetting.has(groupId) || !message || message.groupId !== groupId) throw new Error('消息不存在。')
    if (message.senderKind !== 'agent' || !message.senderAgentId || !['failed', 'stopped', 'cancelled'].includes(message.status)) {
      throw new Error('仅支持重试已失败或中断的 Agent 回复。')
    }
    const agent = this.deps.store.getAgent(message.senderAgentId)
    if (!agent) throw new Error('对应 Agent 已移出群聊。')
    const source = message.replyToSeq
      ? this.deps.store.getMessageBySeq(groupId, message.replyToSeq) ?? message
      : message
    this.deps.store.updateMessage(message.id, { status: 'queued', error: '', executions: [] })
    this.enqueueDelivery({
      groupId,
      agent,
      sourceMessage: source,
      kind: 'retry',
      triggerText: source.senderKind === 'system' ? '请继续处理上一条群消息。' : source.senderKind === 'agent' ? neutralizeForeignCodeBlocks(source.text) : source.text,
      triggerSenderName: source.senderName || '用户',
      relayDepth: 0,
      force: true,
      existingReplyMessageId: message.id
    }, false)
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
        stopped = await runtime.stopGroupGeneration(item.id)
      }
      if ((stopped && stopped !== 'ok') || (!wasWorking && (outcome === 'unknown' || outcome === 'stuck'))) {
        throw new Error('消息可能已提交或生成尚未停止，请切入成员原始视图核对。')
      }
      this.finishDelivery(item, 'cancelled', wasWorking || outcome === 'ok' ? 'stopped' : 'cancelled',
        wasWorking || outcome === 'ok' ? '本轮已停止。' : '已取消发送。')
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

  onAgentReplySettled(sessionId: string, text: string, groupTurnId?: string): string | undefined {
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

    let replyMessage: GroupMessage | null = null
    if (active && groupTurnId) {
      replyMessage = this.deps.store.updateMessage(active.replyMessageId, {
        text: text.trim() || '（无文字回复）',
        status: 'done',
        error: ''
      })
      this.deps.store.updateAgentLastSeen(agent.id, active.coveredSeq)
      active.status = 'done'
      active.waitingReason = ''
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

    const currentEpoch = this.relayEpochs.get(group.id) ?? 0
    if (!active || !groupTurnId || !replyMessage) {
      if (text.includes('@')) {
        console.info('[group] relay skipped: non-group-turn', {
          groupId: group.id,
          from: agent.name,
          hasActive: Boolean(active),
          hasGroupTurnId: Boolean(groupTurnId),
          hasReplyMessage: Boolean(replyMessage)
        })
      }
    } else if (active.relayEpoch !== currentEpoch) {
      console.info('[group] relay skipped: epoch-changed', {
        groupId: group.id,
        from: agent.name,
        turnId: groupTurnId,
        deliveryEpoch: active.relayEpoch,
        currentEpoch,
        hasAt: text.includes('@')
      })
    } else if (group.dispatchMode !== 'auto_relay') {
      if (text.includes('@')) {
        console.info('[group] relay skipped: mode', {
          groupId: group.id,
          from: agent.name,
          turnId: groupTurnId,
          dispatchMode: group.dispatchMode
        })
      }
    } else if (group.paused) {
      console.info('[group] relay skipped: paused', {
        groupId: group.id,
        from: agent.name,
        turnId: groupTurnId,
        hasAt: text.includes('@')
      })
    } else {
      const currentDepth = this.relayCounters.get(group.id) ?? 0
      const unlimited = group.maxRelayTurns === 0
      const agents = this.deps.store.listAgents(group.id)
      const relayIds = extractRelayTargets(text, agent.id, agents)
      if (unlimited || currentDepth < group.maxRelayTurns) {
        if (relayIds.length > 0) {
          const nextDepth = currentDepth + 1
          this.relayCounters.set(group.id, nextDepth)
          const targetAgents = agents.filter(item => relayIds.includes(item.id))
          const stepLabel = unlimited ? `第 ${nextDepth} 棒，无上限` : `第 ${nextDepth}/${group.maxRelayTurns} 棒`
          console.info('[group] relay triggered', {
            groupId: group.id,
            from: agent.name,
            turnId: groupTurnId,
            depth: nextDepth,
            maxRelayTurns: group.maxRelayTurns,
            targets: targetAgents.map(item => item.name)
          })
          this.deps.store.appendMessage({
            groupId: group.id,
            senderKind: 'system',
            senderName: '系统',
            text: `「${agent.name}」已自动交接给 ${targetAgents.map(item => `「${item.name}」`).join('、')}（${stepLabel}）。`
          })
          for (const target of targetAgents) {
            this.enqueueDelivery({
              groupId: group.id,
              agent: target,
              sourceMessage: replyMessage,
              kind: 'relay',
              triggerText: neutralizeForeignCodeBlocks(text),
              triggerSenderName: agent.name,
              relayDepth: nextDepth,
              force: false
            }, false)
          }
        } else if (text.includes('@') || text.includes(GROUP_HANDOFF_MARKER)) {
          const diagnosis = diagnoseRelayMentions(text, agent.id, agents)
          console.info('[group] relay skipped: no-valid-target', {
            groupId: group.id,
            from: agent.name,
            turnId: groupTurnId,
            textLength: text.length,
            skipped: diagnosis.skipped,
            knownAgents: agents.map(item => ({ name: item.name, muted: item.muted }))
          })
        }
      } else if (relayIds.length > 0) {
        console.info('[group] relay skipped: cap-reached', {
          groupId: group.id,
          from: agent.name,
          turnId: groupTurnId,
          depth: currentDepth,
          maxRelayTurns: group.maxRelayTurns,
          targets: agents.filter(item => relayIds.includes(item.id)).map(item => item.name)
        })
        this.deps.store.appendMessage({
          groupId: group.id,
          senderKind: 'system',
          senderName: '系统',
          text: `已达到自动接力上限（${group.maxRelayTurns} 棒），已暂停继续派发。你可以继续发消息或点名指定下一位。`
        })
      }
    }

    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(group.id)
    this.pump(group.id)
    return replyMessage?.groupId
  }

  onAgentTurnStopped(sessionId: string, groupTurnId: string, error?: string): void {
    const agent = this.deps.store.getAgentBySessionId(sessionId)
    const active = agent && this.activeReplyMessages.get(agent.id)
    if (!active || active.id !== groupTurnId || active.abort.signal.aborted) return
    this.finishDelivery(active, 'failed', 'stopped', error || '回复已中断或出错。')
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
      sourceContextSeq: input.sourceMessage.contextSeq ?? input.sourceMessage.seq,
      parallel: runInParallel,
      relayEpoch: this.relayEpochs.get(input.groupId) ?? 0,
      replyMessageId,
      coveredSeq: 0,
      abort: new AbortController(),
      force: input.force
    }
    const list = this.deliveries.get(input.groupId) ?? []
    list.push(delivery)
    this.deliveries.set(input.groupId, list)

    this.pump(input.groupId)
  }

  private pump(groupId: string): void {
    const list = this.deliveries.get(groupId)
    if (!list || this.pumping.has(groupId) || this.archiving.has(groupId) || this.resetting.has(groupId)) return
    this.pumping.add(groupId)
    try {
      for (const item of list) {
        if (item.status !== 'queued' || item.abort.signal.aborted) continue
        if (this.removingAgents.has(item.agentId)) {
          this.finishDelivery(item, 'cancelled', 'cancelled', '成员正在移出群聊。')
          continue
        }
        const busy = list.some(other => this.isActive(other) && other.status !== 'queued' &&
          (!item.parallel || !other.parallel || other.agentId === item.agentId))
        if (busy && !item.parallel) break
        if (busy) continue
        void this.executeDelivery(item).catch(error => {
          if (!item.abort.signal.aborted) this.finishDelivery(item, 'failed', 'failed', error instanceof Error ? error.message : String(error))
        })
        if (!item.parallel && this.isActive(item)) break
      }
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
    this.agentErrors.delete(agent.id)
    this.activeReplyMessages.set(agent.id, delivery)
    this.deps.store.updateMessage(delivery.replyMessageId, { status: 'sending', error: '' })
    this.deps.onGroupSnapshotChanged(delivery.groupId)
    runtime.ensureLoadedForGroup(this.deps.getLastSlotBounds())

    const allAgents = this.deps.store.listAgents(group.id)
    // A reset member's fresh conversation is missing its own past replies too.
    const includeOwnHistory = agent.lastSeenGroupSeq === 0
    const unread = this.deps.store.listUnreadMessages(group.id, agent.lastSeenGroupSeq, includeOwnHistory ? undefined : agent.id)
      .filter(msg => msg.seq !== delivery.sourceSeq)
    const formatted = formatGroupDeltaPrompt({
      group,
      self: agent,
      agents: allAgents,
      unreadMessages: unread,
      includeOwnHistory,
      triggerText: delivery.triggerText,
      triggerSenderName: delivery.triggerSenderName,
      isAutoRelay: delivery.kind === 'relay',
      relayDepth: delivery.relayDepth,
      maxRelayTurns: group.maxRelayTurns
    })
    delivery.coveredSeq = Math.max(formatted.coveredUpToSeq, delivery.sourceContextSeq)
    this.deps.store.updateMessage(delivery.replyMessageId, { syncCount: formatted.syncCount })

    let tempDir: string | null = null
    let attachments: PreparedAttachment[] | undefined
    if (formatted.historyMarkdown && formatted.historyFileName) {
      const content = Buffer.from(formatted.historyMarkdown, 'utf8')
      const dir = join(tmpdir(), 'web2term-group-context', randomUUID())
      const filePath = join(dir, formatted.historyFileName)
      try {
        mkdirSync(dir, { recursive: true })
        writeFileSync(filePath, content, { flag: 'wx', mode: 0o600 })
        tempDir = dir
        attachments = [{
          path: filePath,
          fileName: formatted.historyFileName,
          mimeType: 'text/markdown',
          sizeBytes: content.byteLength,
          sha256: createHash('sha256').update(content).digest('hex')
        }]
      } catch {
        try { rmSync(dir, { recursive: true, force: true }) } catch { /* best-effort cleanup */ }
        this.finishDelivery(delivery, 'failed', 'failed', '生成群聊记录附件失败，请检查本地磁盘后重试。')
        return
      }
    }

    const holder = this.deps.accountSendCoordinator.holder(accountSlotKey(agent.platformId, agent.accountId))
    if (holder && holder.ownerId !== agent.sessionId) {
      delivery.status = 'waiting'
      delivery.waitingReason = '等待同账号「' + holder.ownerLabel + '」发送完成…'
      this.deps.onGroupSnapshotChanged(delivery.groupId)
    }
    let outcome: FocusSendOutcome
    try {
      delivery.sending = runtime.sendGroupTurn({
        groupId: group.id,
        text: formatted.prompt,
        attachments,
        groupTurnId: delivery.id,
        platformId: agent.platformId,
        accountId: agent.accountId,
        onWaitingReason: reason => {
          if (delivery.abort.signal.aborted || !this.isActive(delivery) || delivery.status === 'working') return
          if (delivery.waitingReason === reason) return
          delivery.waitingReason = reason
          this.deps.onGroupSnapshotChanged(delivery.groupId)
        },
        signal: delivery.abort.signal
      }).catch(() => 'unknown')
      outcome = await delivery.sending
    } finally {
      if (tempDir) {
        try { rmSync(tempDir, { recursive: true, force: true }) } catch { /* best-effort cleanup */ }
      }
    }
    if (delivery.abort.signal.aborted || !this.isActive(delivery)) return
    if (outcome !== 'ok') {
      this.finishDelivery(delivery, 'failed', 'failed', DELIVERY_ERROR_LABELS[outcome] || '发送失败：' + outcome)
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
    if (status === 'failed') this.agentErrors.set(item.agentId, error)
    this.deps.store.updateMessage(item.replyMessageId, { status: messageStatus, error })
    this.pruneDeliveries(item.groupId)
    this.deps.onGroupsChanged()
    this.deps.onGroupSnapshotChanged(item.groupId)
    this.pump(item.groupId)
  }

  private haltPendingRelays(groupId: string, reason: string): boolean {
    const nextEpoch = (this.relayEpochs.get(groupId) ?? 0) + 1
    this.relayEpochs.set(groupId, nextEpoch)
    const items = (this.deliveries.get(groupId) ?? []).filter(item => item.kind === 'relay' &&
      this.isActive(item) && item.status !== 'working' && !item.abort.signal.aborted)
    for (const item of items) item.abort.abort()
    for (const item of items) void this.stopDelivery(item).catch(() => {})
    if (reason !== 'user-message' || items.length > 0) {
      console.info('[group] relay epoch bumped', { groupId, reason, epoch: nextEpoch, cancelledPending: items.length })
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

  private buildAgentState(agent: GroupAgent): GroupAgentRuntimeState {
    const runtime = this.deps.getRuntime(agent.sessionId)
    const accountLabel = supportsPlatformAccounts(agent.platformId)
      ? this.deps.listAccounts(agent.platformId).find(item => item.id === agent.accountId)?.label ?? (agent.accountId === DEFAULT_PLATFORM_ACCOUNT_ID ? '默认账号' : agent.accountId.slice(0, 8))
      : '默认账号'
    const waitingReason = this.activeReplyMessages.get(agent.id)?.waitingReason || this.commandWaitingReasons.get(agent.sessionId) || ''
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
      pendingExecutions: (runtime?.listPendingExecutions() ?? []).map(record => ({
        ...toGroupExecutionSummary(record), canApprove: runtime?.canApproveGroupExecution(record.messageId) ?? false
      }))
    }
  }

}
