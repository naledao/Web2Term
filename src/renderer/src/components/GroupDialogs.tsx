import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { clearGroupDraftAndCache } from '../group-drafts'
import { CHAT_PLATFORMS, platformById } from '@shared/platforms'
import { DEFAULT_PLATFORM_ACCOUNT_ID, supportsPlatformAccounts } from '@shared/platform-accounts'
import type { PlatformAccount } from '@shared/platform-accounts'
import {
  GROUP_AGENT_COLORS,
  GROUP_DEFAULT_AGENT_FIRST,
  GROUP_MAX_RELAY_TURNS_DEFAULT,
  GROUP_MAX_RELAY_TURNS_MAX,
  GROUP_MAX_RELAY_TURNS_MIN,
  GROUP_MAX_RELAY_TURNS_UNLIMITED,
  GROUP_ROLE_PRESETS,
  accountSlotKey,
  normalizeGroupAgentName,
  pickNextAgentColor,
  suggestDuplicateAgentName
} from '@shared/group-chat'
import { findMemberNameReferences } from '@shared/group-role-sync'
import type {
  AgentGroup,
  GroupAgent,
  GroupAgentRuntimeState,
  GroupAllOrder,
  GroupDispatchMode,
  GroupWorktreeStatus
} from '@shared/group-chat'
import type { ManagedSessionSummary, WorkspaceProject } from '@shared/types'
import AppPopover from './AppPopover'
import GroupAgentAssistantPanel from './GroupAgentAssistantPanel'
import GroupAgentTerminalsSection from './GroupAgentTerminalsSection'
import './GroupDialogs.css'

function cleanError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    ''
  )
}

function RelayLimitField({ label, value, onChange }: {
  label: string
  value: number
  onChange(next: number): void
}): ReactElement {
  const [helpOpen, setHelpOpen] = useState(false)
  const unlimited = value === GROUP_MAX_RELAY_TURNS_UNLIMITED
  return <div className="group-dialog__field">
    <span className="group-dialog__label-row">
      <span>{label}（{unlimited ? '无上限' : `${GROUP_MAX_RELAY_TURNS_MIN}–${GROUP_MAX_RELAY_TURNS_MAX} 棒`}）</span>
      <button type="button" className="group-dialog__help-btn" aria-label="查看自动接力说明"
        aria-expanded={helpOpen} title="查看自动接力说明" onClick={() => setHelpOpen(open => !open)}>?</button>
    </span>
    <div className="group-dialog__relay-row">
      <input type="number" min={GROUP_MAX_RELAY_TURNS_MIN} max={GROUP_MAX_RELAY_TURNS_MAX}
        disabled={unlimited} value={unlimited ? GROUP_MAX_RELAY_TURNS_DEFAULT : value}
        onChange={event => onChange(Math.max(GROUP_MAX_RELAY_TURNS_MIN, Math.min(GROUP_MAX_RELAY_TURNS_MAX, Math.round(Number(event.target.value) || GROUP_MAX_RELAY_TURNS_DEFAULT))))} />
      <label className="group-dialog__relay-unlimited">
        <input type="checkbox" checked={unlimited}
          onChange={event => onChange(event.target.checked ? GROUP_MAX_RELAY_TURNS_UNLIMITED : GROUP_MAX_RELAY_TURNS_DEFAULT)} />
        <span>无上限</span>
      </label>
    </div>
    {helpOpen ? <div className="group-dialog__help-panel" role="note">
      <p><strong>什么是自动接力：</strong>当调度模式设为「自动接力」时，正文中普通的 @成员仅作引用，不会触发发言；回复末行写 <code>【交接】@成员名</code> 会立即（多个空格分隔则并行）交给对方；并行任务中若需等待同批成员全部完成后再汇总，请改用 <code>【汇总】@成员名</code>。</p>
      <p><strong>棒数上限：</strong>指你每发送一条消息后，接力链最多连续推进几波（同一次并行扇出记作 1 波；设有限上限时另有单轮总派发保护上限防止循环膨胀）。</p>
      <p><strong>无上限：</strong>不限制连续接力波数，直到 Agent 不再输出交接指令为止。注意可能会持续消耗网页额度；随时在输入框打字或点右上角「暂停接力」即可停止后续派发。</p>
    </div> : null}
  </div>
}

function SyncOptionCheck({ checked, label, helpLabel, children, onChange }: {
  checked: boolean
  label: string
  helpLabel: string
  children: ReactElement
  onChange(next: boolean): void
}): ReactElement {
  const [helpOpen, setHelpOpen] = useState(false)
  return <div className="group-dialog__check-item">
    <div className="group-dialog__check-row">
      <label className="group-dialog__check">
        <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
        <span>{label}</span>
      </label>
      <button type="button" className="group-dialog__help-btn" aria-label={helpLabel}
        aria-expanded={helpOpen} title={helpLabel} onClick={() => setHelpOpen(open => !open)}>?</button>
    </div>
    {helpOpen ? <div className="group-dialog__help-panel" role="note">{children}</div> : null}
  </div>
}

export function CreateGroupDialog({ projects, initialProjectId, onClose, onCreated }: {
  projects: WorkspaceProject[]
  initialProjectId: string | null
  onClose(): void
  onCreated(group: AgentGroup): void
}): ReactElement {
  const [title, setTitle] = useState('')
  const [projectId, setProjectId] = useState(initialProjectId ?? '')
  const [dispatchMode, setDispatchMode] = useState<GroupDispatchMode>('mention')
  const [allOrder, setAllOrder] = useState<GroupAllOrder>('parallel')
  const [maxRelayTurns, setMaxRelayTurns] = useState(GROUP_MAX_RELAY_TURNS_DEFAULT)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const group = await window.api.createGroup({
        title: title.trim() || '新群聊',
        projectId: projectId || null,
        dispatchMode,
        allOrder,
        maxRelayTurns
      })
      onCreated(group)
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }

  return <AppPopover className="modal group-dialog" aria-label="新建群聊" onClose={onClose} busy={busy}>
    <form className="group-dialog__box" onSubmit={event => void submit(event)}>
      <div className="group-dialog__head">
        <div className="group-dialog__title">
          <h2>新建群聊</h2>
          <span className="group-preview-badge">预览</span>
        </div>
        <button type="button" className="group-dialog__close" aria-label="关闭" onClick={onClose}>×</button>
      </div>
      <p className="group-dialog__preview-note" role="note">多 Agent 群聊目前为预览功能，部分调度与交互仍在完善中。</p>
      <label className="group-dialog__field">
        <span>群聊名称</span>
        <input autoFocus value={title} maxLength={80} placeholder="例如：项目重构协作群" onChange={event => setTitle(event.target.value)} />
      </label>
      <label className="group-dialog__field">
        <span>归属项目（可选，自动继承项目目录与补充说明）</span>
        <select value={projectId} onChange={event => setProjectId(event.target.value)}>
          <option value="">本电脑（无项目）</option>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      <div className="group-dialog__row">
        <label className="group-dialog__field">
          <span>默认调度模式</span>
          <select value={dispatchMode} onChange={event => setDispatchMode(event.target.value as GroupDispatchMode)}>
            <option value="mention">仅 @点名（推荐）</option>
            <option value="round_robin">顺序轮询</option>
            <option value="auto_relay">自动接力（末行【交接】@成员）</option>
          </select>
        </label>
        <label className="group-dialog__field">
          <span>多人 @ / @全体 派发方式</span>
          <select value={allOrder} onChange={event => setAllOrder(event.target.value as GroupAllOrder)}>
            <option value="parallel">并行（同时派发，推荐）</option>
            <option value="serial">串行（按顺序等待前序回复）</option>
          </select>
        </label>
      </div>
      {dispatchMode === 'auto_relay' ? <RelayLimitField label="单轮自动接力上限" value={maxRelayTurns} onChange={setMaxRelayTurns} /> : null}
      {error ? <p className="group-dialog__error" role="alert">{error}</p> : null}
      <div className="group-dialog__footer">
        <button type="button" className="group-dialog__btn" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="group-dialog__btn is-primary" disabled={busy}>{busy ? '创建中…' : '创建群聊'}</button>
      </div>
    </form>
  </AppPopover>
}

export function GroupSettingsDialog({ group, agents, projects, onClose, onSaved, onArchived, onDissolved }: {
  group: AgentGroup
  agents: GroupAgent[]
  projects: WorkspaceProject[]
  onClose(): void
  onSaved(group: AgentGroup): void
  onArchived(): void
  onDissolved?(): void
}): ReactElement {
  const [title, setTitle] = useState(group.title)
  const [projectId, setProjectId] = useState(group.projectId ?? '')
  const [defaultAgentId, setDefaultAgentId] = useState(group.defaultAgentId ?? '')
  const [dispatchMode, setDispatchMode] = useState<GroupDispatchMode>(group.dispatchMode)
  const [allOrder, setAllOrder] = useState<GroupAllOrder>(group.allOrder)
  const [maxRelayTurns, setMaxRelayTurns] = useState(group.maxRelayTurns)
  const [busy, setBusy] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [confirmDissolve, setConfirmDissolve] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await window.api.updateGroup(group.id, {
        title: title.trim() || group.title,
        projectId: projectId || null,
        defaultAgentId: defaultAgentId || null,
        dispatchMode,
        allOrder,
        maxRelayTurns
      })
      onSaved(updated)
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }

  const reset = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await window.api.resetGroup(group.id)
      clearGroupDraftAndCache(group.id)
      setConfirmReset(false)
      onClose()
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }

  const archive = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (!await window.api.archiveGroup(group.id)) throw new Error('群聊已归档或不可用。')
      onArchived()
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }

  const dissolve = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (!await window.api.dissolveGroup(group.id)) throw new Error('群聊不可用或已解散。')
      clearGroupDraftAndCache(group.id)
      setConfirmDissolve(false)
      ;(onDissolved ?? onArchived)()
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }

  return <AppPopover className="modal group-dialog" aria-label="群聊设置" onClose={onClose} busy={busy}>
    <form className="group-dialog__box" onSubmit={event => void submit(event)}>
      <div className="group-dialog__head">
        <div className="group-dialog__title">
          <h2>群聊设置</h2>
          <span className="group-preview-badge">预览</span>
        </div>
        <button type="button" className="group-dialog__close" aria-label="关闭" onClick={onClose}>×</button>
      </div>
      <label className="group-dialog__field">
        <span>群聊名称</span>
        <input autoFocus value={title} maxLength={80} onChange={event => setTitle(event.target.value)} />
      </label>
      <div className="group-dialog__row">
        <label className="group-dialog__field">
          <span>归属项目</span>
          <select value={projectId} onChange={event => setProjectId(event.target.value)}>
            <option value="">本电脑（无项目）</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>
        <label className="group-dialog__field">
          <span>默认发言 Agent（未 @ 时）</span>
          <select value={defaultAgentId} onChange={event => setDefaultAgentId(event.target.value)}>
            <option value="">最新发言的 Agent（默认）</option>
            <option value={GROUP_DEFAULT_AGENT_FIRST}>自动选择首个未静音成员</option>
            {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
          </select>
        </label>
      </div>
      <div className="group-dialog__row">
        <label className="group-dialog__field">
          <span>调度模式</span>
          <select value={dispatchMode} onChange={event => setDispatchMode(event.target.value as GroupDispatchMode)}>
            <option value="mention">仅 @点名</option>
            <option value="round_robin">顺序轮询</option>
            <option value="auto_relay">自动接力（末行【交接】@成员）</option>
          </select>
        </label>
        <label className="group-dialog__field">
          <span>多人 @ / @全体 派发方式</span>
          <select value={allOrder} onChange={event => setAllOrder(event.target.value as GroupAllOrder)}>
            <option value="parallel">并行（同时派发，推荐）</option>
            <option value="serial">串行（按顺序等待前序回复）</option>
          </select>
        </label>
      </div>
      <RelayLimitField label="自动接力上限" value={maxRelayTurns} onChange={setMaxRelayTurns} />
      {error ? <p className="group-dialog__error" role="alert">{error}</p> : null}
      {confirmReset ? <div className="group-dialog__help-panel" role="alertdialog" aria-label="确认重置群聊">
        <p><strong>确认重置群聊？</strong></p>
        <p>将停止当前派发、清空本群聊天记录，并为所有已加入成员新开对话（未加载的成员将在下次加载时进入新对话页）。角色名、职责提示词、平台与账号配置会保留，旧对话仍留在历史记录中。</p>
        <div className="group-dialog__footer">
          <button type="button" className="group-dialog__btn" disabled={busy} onClick={() => setConfirmReset(false)}>取消</button>
          <button type="button" className="group-dialog__btn is-danger" disabled={busy} onClick={() => void reset()}>{busy ? '重置中…' : '确认重置'}</button>
        </div>
      </div> : confirmDissolve ? <div className="group-dialog__help-panel" role="alertdialog" aria-label="确认解散群聊">
        <p><strong>确认解散群聊？</strong></p>
        <p>将停止当前派发并解散本群聊，群内全部成员的底层会话将恢复回左侧独立单聊列表（保留完整历史、终端与工具状态，不会被归档）。本群的群聊时间线记录将被清除。</p>
        <div className="group-dialog__footer">
          <button type="button" className="group-dialog__btn" disabled={busy} onClick={() => setConfirmDissolve(false)}>取消</button>
          <button type="button" className="group-dialog__btn is-danger" disabled={busy} onClick={() => void dissolve()}>{busy ? '解散中…' : '确认解散'}</button>
        </div>
      </div> : <div className="group-dialog__footer">
        <button type="button" className="group-dialog__btn is-danger" disabled={busy} onClick={() => { setError(''); setConfirmDissolve(false); setConfirmReset(true) }}>重置群聊</button>
        <button type="button" className="group-dialog__btn is-danger" disabled={busy} title="解散群聊并将所有成员恢复为独立单聊" onClick={() => { setError(''); setConfirmReset(false); setConfirmDissolve(true) }}>解散群聊</button>
        <button type="button" className="group-dialog__btn is-danger" disabled={busy} onClick={() => void archive()}>归档群聊</button>
        <span className="group-dialog__spacer" />
        <button type="button" className="group-dialog__btn" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="group-dialog__btn is-primary" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
      </div>}
    </form>
  </AppPopover>
}

export function GroupAgentDialog({ groupId, groupTitle = '', groupDispatchMode = 'mention', groupIsSsh = false, existingAgents, standaloneSessions, editingAgent, editingState = null, cloneFromAgent = null, onCloneRole, onRemoved, onOpenTeamAssistant, onClose, onSaved, onSavedAndSync }: {
  groupId: string
  groupTitle?: string
  groupDispatchMode?: GroupDispatchMode
  groupIsSsh?: boolean
  existingAgents: GroupAgent[]
  standaloneSessions: ManagedSessionSummary[]
  editingAgent: GroupAgent | null
  editingState?: GroupAgentRuntimeState | null
  cloneFromAgent?: GroupAgent | null
  onCloneRole?(agent: GroupAgent): void
  onRemoved?(): void
  onOpenTeamAssistant?(): void
  onClose(): void
  onSaved(): void
  onSavedAndSync?(): void
}): ReactElement {
  const isEdit = editingAgent !== null
  const seedAgent = editingAgent ?? cloneFromAgent
  const [tab, setTab] = useState<'new' | 'existing'>('new')
  const [name, setName] = useState(() =>
    editingAgent ? editingAgent.name : cloneFromAgent ? suggestDuplicateAgentName(cloneFromAgent.name, existingAgents) : ''
  )
  const [color, setColor] = useState(editingAgent?.color ?? pickNextAgentColor(existingAgents.map(item => item.color)))
  const [rolePrompt, setRolePrompt] = useState(seedAgent?.rolePrompt ?? '')
  const [platformId, setPlatformId] = useState(seedAgent?.platformId ?? CHAT_PLATFORMS[0].id)
  const [accountSelection, setAccountSelection] = useState<{
    platformId: string
    accounts: PlatformAccount[]
    accountId: string
  } | null>(null)
  const [syncDirectMessages, setSyncDirectMessages] = useState(seedAgent?.syncDirectMessages ?? false)
  const [syncTaskResults, setSyncTaskResults] = useState(seedAgent?.syncTaskResults ?? false)
  const [workdirMode, setWorkdirMode] = useState<'inherit' | 'worktree' | 'custom'>('inherit')
  const [worktreeBranch, setWorktreeBranch] = useState('')
  const [customCwdDraft, setCustomCwdDraft] = useState<string | null>(null)
  const customCwd = customCwdDraft ?? editingState?.cwd ?? ''
  const [removeStatus, setRemoveStatus] = useState<GroupWorktreeStatus | null>(null)
  const [deleteBranchOnRemove, setDeleteBranchOnRemove] = useState(true)
  const [forceRemoveDirty, setForceRemoveDirty] = useState(false)
  const [workdirBusy, setWorkdirBusy] = useState(false)
  const [newAccountLabel, setNewAccountLabel] = useState('')
  const [addingAccount, setAddingAccount] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmRemoveAgent, setConfirmRemoveAgent] = useState(false)
  const [error, setError] = useState('')
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [syncRenamedReferences, setSyncRenamedReferences] = useState(true)
  const nameInputId = useId()
  const showAssistant = assistantOpen && (tab === 'new' || isEdit)
  const portalMarker = useRef<HTMLSpanElement>(null)
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setPortalContainer((portalMarker.current?.closest('.workspace') as HTMLElement | null) ?? portalMarker.current?.parentElement ?? null)
  }, [])

  const occupiedMap = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const agent of existingAgents) {
      if (editingAgent && agent.id === editingAgent.id) continue
      const key = accountSlotKey(agent.platformId, agent.accountId)
      const names = map.get(key)
      if (names) names.push(agent.name)
      else map.set(key, [agent.name])
    }
    return map
  }, [existingAgents, editingAgent])
  const occupiedRef = useRef(occupiedMap)
  occupiedRef.current = occupiedMap

  const editingPlatformId = editingAgent?.platformId ?? null
  const editingAccountId = editingAgent?.accountId ?? null
  const editingAccountLabel = editingState?.accountLabel || '默认账号'
  const selection = accountSelection?.platformId === platformId ? accountSelection : null
  const originalAccountId = platformId === editingPlatformId ? editingAccountId : null
  const accountId = selection?.accountId ?? originalAccountId ?? DEFAULT_PLATFORM_ACCOUNT_ID
  const interactionBusy = busy || workdirBusy || addingAccount
  const needsAccountSelection = !selection && !originalAccountId

  useEffect(() => {
    let active = true
    if (!supportsPlatformAccounts(platformId)) {
      setAccountSelection({
        platformId,
        accounts: [{ id: DEFAULT_PLATFORM_ACCOUNT_ID, label: '默认账号', hasQuota: true }],
        accountId: DEFAULT_PLATFORM_ACCOUNT_ID
      })
      return
    }
    void window.api.listPlatformAccounts(platformId).then(list => {
      if (!active) return
      const valid = list.filter(item => !item.cleanupPending)
      setAccountSelection(current => {
        const preferred = current?.platformId === platformId ? current.accountId : originalAccountId
        const firstFree = valid.find(item => !occupiedRef.current.has(accountSlotKey(platformId, item.id)))
        const accountId = valid.find(item => item.id === preferred)?.id ?? firstFree?.id ?? valid[0]?.id ?? DEFAULT_PLATFORM_ACCOUNT_ID
        return { platformId, accounts: valid, accountId }
      })
    }).catch(() => {
      if (!active) return
      const accountId = originalAccountId ?? DEFAULT_PLATFORM_ACCOUNT_ID
      const label = originalAccountId ? editingAccountLabel : '默认账号'
      setAccountSelection({ platformId, accounts: [{ id: accountId, label, hasQuota: true }], accountId })
    })
    return () => { active = false }
  }, [platformId, originalAccountId, editingAccountLabel])

  const identityChanged = Boolean(isEdit && editingAgent && (platformId !== editingAgent.platformId || accountId !== editingAgent.accountId))
  const normalizedName = normalizeGroupAgentName(name)
  const renamePending = Boolean(isEdit && editingAgent && normalizedName && normalizedName !== editingAgent.name)
  const roleOrNameChanged = Boolean(
    isEdit && editingAgent && existingAgents.length > 1 &&
    (renamePending || rolePrompt !== editingAgent.rolePrompt)
  )
  const renameHitAgents = useMemo(() => {
    if (!renamePending || !editingAgent) return []
    const knownNames = [editingAgent.name, normalizedName, ...existingAgents.map(agent => agent.name)]
    return existingAgents.filter(agent => {
      const prompt = agent.id === editingAgent.id ? rolePrompt : agent.rolePrompt
      return findMemberNameReferences(prompt, editingAgent.name, knownNames).count > 0
    })
  }, [renamePending, editingAgent, normalizedName, existingAgents, rolePrompt])

  const addIsolatedAccount = async (): Promise<void> => {
    if (interactionBusy || !selection || !supportsPlatformAccounts(platformId)) return
    const label = newAccountLabel.trim()
    if (!label) { setError('请输入新隔离账号的备注名。'); return }
    setAddingAccount(true)
    setError('')
    try {
      const account = await window.api.addGroupPlatformAccount(platformId, label)
      setAccountSelection(current => {
        if (current?.platformId !== platformId) return current
        return { ...current, accounts: [...current.accounts, account], accountId: account.id }
      })
      setNewAccountLabel('')
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setAddingAccount(false)
    }
  }

  const saveAgent = async (openSyncAfter: boolean): Promise<void> => {
    if (interactionBusy || needsAccountSelection) return
    if (!name.trim()) { setError('请输入 Agent 名称。'); return }
    const useCustomCwd = !isEdit && !groupIsSsh && workdirMode === 'custom'
    if (useCustomCwd && !customCwd.trim()) {
      setError('请输入或选择本机工作目录。')
      return
    }
    setBusy(true)
    setError('')
    try {
      if (isEdit && editingAgent) {
        await window.api.updateGroupAgent(editingAgent.id, {
          name: name.trim(),
          color,
          rolePrompt,
          syncDirectMessages,
          syncTaskResults,
          ...(identityChanged ? { platformId, accountId } : {}),
          ...(renameHitAgents.length > 0 ? { syncRenamedReferences } : {})
        })
      } else {
        await window.api.addGroupAgent(groupId, {
          name: name.trim(),
          color,
          rolePrompt,
          platformId,
          accountId,
          syncDirectMessages,
          syncTaskResults,
          ...(!groupIsSsh && workdirMode === 'worktree' ? { createWorktree: true, ...(worktreeBranch.trim() ? { worktreeBranch: worktreeBranch.trim() } : {}) } : {}),
          ...(useCustomCwd ? { localCwd: customCwd.trim() } : {})
        })
      }
      if (openSyncAfter && onSavedAndSync) onSavedAndSync()
      else onSaved()
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    await saveAgent(false)
  }

  const pickCustomDir = async (applyToExisting = false): Promise<void> => {
    if (busy || workdirBusy) return
    setError('')
    setWorkdirBusy(true)
    try {
      const selected = await window.api.selectDirectory()
      if (!selected) return
      setCustomCwdDraft(selected)
      if (applyToExisting && editingAgent) {
        await window.api.setGroupAgentCwd(editingAgent.id, selected)
        setCustomCwdDraft(null)
      }
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setWorkdirBusy(false)
    }
  }

  const applyManualCwd = async (): Promise<void> => {
    if (!editingAgent || !customCwd.trim() || workdirBusy) return
    setWorkdirBusy(true)
    setError('')
    try {
      await window.api.setGroupAgentCwd(editingAgent.id, customCwd.trim())
      setCustomCwdDraft(null)
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setWorkdirBusy(false)
    }
  }

  const createWorktree = async (): Promise<void> => {
    if (!editingAgent || workdirBusy) return
    setWorkdirBusy(true)
    setError('')
    try {
      await window.api.createGroupAgentWorktree(editingAgent.id, worktreeBranch.trim() ? { branchName: worktreeBranch.trim() } : undefined)
      setWorktreeBranch('')
      setCustomCwdDraft(null)
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setWorkdirBusy(false)
    }
  }

  const promptRemoveWorktree = async (): Promise<void> => {
    if (!editingAgent || workdirBusy) return
    setWorkdirBusy(true)
    setError('')
    try {
      const status = await window.api.getGroupAgentWorktreeStatus(editingAgent.id)
      setRemoveStatus(status)
      setForceRemoveDirty(false)
      setDeleteBranchOnRemove(true)
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setWorkdirBusy(false)
    }
  }

  const confirmRemoveWorktree = async (): Promise<void> => {
    if (!editingAgent || workdirBusy) return
    setWorkdirBusy(true)
    setError('')
    try {
      await window.api.removeGroupAgentWorktree(editingAgent.id, {
        deleteBranch: deleteBranchOnRemove,
        force: forceRemoveDirty
      })
      setRemoveStatus(null)
      setCustomCwdDraft(null)
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setWorkdirBusy(false)
    }
  }

  const pullIn = async (session: ManagedSessionSummary): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await window.api.addExistingSessionToGroup(groupId, session.id, {
        name: session.title || undefined,
        color,
        rolePrompt
      })
      onSaved()
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <span hidden ref={portalMarker} />
    <Dialog.Root open modal onOpenChange={(next, details) => {
      if (next) return
      if (interactionBusy) details.cancel()
      else onClose()
    }}>
      {portalContainer ? <Dialog.Portal container={portalContainer}>
        <Dialog.Backdrop className="group-dialog__backdrop" />
        <Dialog.Popup className="group-dialog__popup" aria-label={isEdit ? '编辑 Agent' : '添加 Agent'}>
          <div className={'group-dialog__box' + (showAssistant ? ' is-with-assistant' : '')}>
            <div className="group-dialog__main-pane">
            <div className="group-dialog__head">
              <Dialog.Title>{isEdit ? `编辑「${editingAgent.name}」` : cloneFromAgent ? `复制角色 · ${cloneFromAgent.name}` : '添加 Agent'}</Dialog.Title>
              <button type="button" className="group-dialog__close" aria-label="关闭" disabled={interactionBusy} onClick={onClose}>×</button>
            </div>
      {!isEdit ? <div className="group-dialog__tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'new'} disabled={interactionBusy} className={'group-dialog__tab' + (tab === 'new' ? ' is-active' : '')} onClick={() => setTab('new')}>新建 Agent</button>
        <button type="button" role="tab" aria-selected={tab === 'existing'} disabled={interactionBusy} className={'group-dialog__tab' + (tab === 'existing' ? ' is-active' : '')} onClick={() => { setTab('existing'); setAssistantOpen(false) }}>拉入已有单聊</button>
      </div> : null}

      {tab === 'new' || isEdit ? <form onSubmit={event => void submit(event)} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {!isEdit && existingAgents.length === 0 && onOpenTeamAssistant ? (
          <p className="group-dialog__hint" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', margin: 0 }}>
            <span>想一次规划多个互补角色？</span>
            <button
              type="button"
              className="group-dialog__ai-btn"
              disabled={interactionBusy}
              onClick={onOpenTeamAssistant}
            >
              试试 AI 自动组队
            </button>
          </p>
        ) : null}
        {!isEdit ? <div className="group-dialog__presets" aria-label="角色预设">
          {GROUP_ROLE_PRESETS.map(preset => <button key={preset.id} type="button" className="group-dialog__preset"
            disabled={interactionBusy}
            title={`${preset.summary}（默认平台：${platformById(preset.platformId)?.label ?? preset.platformId}）`}
            onClick={() => {
              setName(preset.name)
              setColor(preset.color)
              setRolePrompt(preset.rolePrompt)
              if (preset.platformId !== platformId) {
                setAccountSelection(null)
                setPlatformId(preset.platformId)
              }
            }}>{preset.name}</button>)}
        </div> : null}
        <div className="group-dialog__field">
          <div className="group-dialog__field-head">
            <label htmlFor={nameInputId}>Agent 名称</label>
            <button
              type="button"
              className={'group-dialog__ai-btn' + (assistantOpen ? ' is-active' : '')}
              disabled={interactionBusy}
              title="让其他平台的 AI 通过多轮对话帮你生成或优化名称与职责提示词"
              onClick={() => setAssistantOpen(open => !open)}
            >
              {assistantOpen ? '收起 AI 助手' : isEdit ? 'AI 优化' : 'AI 帮写'}
            </button>
          </div>
          <input id={nameInputId} autoFocus value={name} maxLength={32} placeholder="例如：架构师、后端开发、代码审查" onChange={event => setName(event.target.value)} />
          {renameHitAgents.length > 0 && editingAgent ? (
            <label className="group-dialog__check" style={{ marginTop: '4px', fontSize: '12px' }}>
              <input
                type="checkbox"
                checked={syncRenamedReferences}
                disabled={interactionBusy}
                onChange={event => setSyncRenamedReferences(event.target.checked)}
              />
              <span>
                同时把 {renameHitAgents.length} 位成员职责中的「{editingAgent.name}」替换为「{normalizedName}」
                （{renameHitAgents.map(agent => agent.id === editingAgent.id ? `${agent.name}·自身` : agent.name).join('、')}）
              </span>
            </label>
          ) : null}
        </div>
        <div className="group-dialog__field">
          <span>身份色标</span>
          <div className="group-dialog__colors">
            {GROUP_AGENT_COLORS.map(item => <button key={item} type="button" className={'group-dialog__color' + (color.toLowerCase() === item.toLowerCase() ? ' is-selected' : '')}
              style={{ backgroundColor: item }} aria-label={`选择颜色 ${item}`} onClick={() => setColor(item)} />)}
          </div>
        </div>
          <div className="group-dialog__row">
            <label className="group-dialog__field">
              <span>模型平台</span>
              <select value={platformId} disabled={interactionBusy} onChange={event => {
                setAccountSelection(null)
                setPlatformId(event.target.value)
              }}>
                {CHAT_PLATFORMS.map(platform => <option key={platform.id} value={platform.id}>{platform.label}</option>)}
              </select>
            </label>
            <label className="group-dialog__field">
              <span>绑定账号</span>
              <select value={accountId} disabled={interactionBusy || !selection} onChange={event => {
                const accountId = event.target.value
                setAccountSelection(current => current?.platformId === platformId ? { ...current, accountId } : current)
              }}>
                {!selection?.accounts.length ? <option value={accountId}>
                  {originalAccountId ? editingAccountLabel : '加载中…'}
                </option> : selection.accounts.map(account => {
                  const owners = occupiedMap.get(accountSlotKey(platformId, account.id))
                  return <option key={account.id} value={account.id}>
                    {account.label}{owners?.length ? `（同群已有：${owners.join('、')}）` : ''}{account.hasQuota ? '' : '（无额度）'}
                  </option>
                })}
              </select>
            </label>
          </div>
          {identityChanged ? <p className="group-dialog__hint is-warn">
            保存设定后将切换底层会话的平台/账号，并重置已读游标（下次发言重新同步群聊上下文）。
          </p> : null}
          {supportsPlatformAccounts(platformId) ? <div className="group-dialog__field">
            <span>需要独立账号隔离？新增隔离账号</span>
            <div className="group-dialog__inline-add">
              <input value={newAccountLabel} maxLength={40} placeholder="例如：工作号 2" onChange={event => setNewAccountLabel(event.target.value)} />
              <button type="button" className="group-dialog__btn" disabled={interactionBusy || !selection || !newAccountLabel.trim()} onClick={() => void addIsolatedAccount()}>
                {addingAccount ? '添加中…' : '新增隔离账号'}
              </button>
            </div>
          </div> : null}
        <label className="group-dialog__field">
          <span>角色职责提示词（可选）</span>
          <textarea value={rolePrompt} maxLength={4000} placeholder="描述该 Agent 在群聊中的职责、风格或关注重点…" onChange={event => setRolePrompt(event.target.value)} />
        </label>
        {!isEdit && !groupIsSsh ? <div className="group-dialog__field">
          <span>工作目录隔离（并行改代码）</span>
          <select value={workdirMode} onChange={event => setWorkdirMode(event.target.value as 'inherit' | 'worktree' | 'custom')}>
            <option value="inherit">继承群目录（默认，同目录成员终端命令排队）</option>
            <option value="worktree">自动创建独立 Git worktree（推荐并行改代码）</option>
            <option value="custom">指定独立本机目录</option>
          </select>
          {workdirMode === 'worktree' ? <input value={worktreeBranch} maxLength={80}
            placeholder="分支名（可选，留空自动生成）" onChange={event => setWorktreeBranch(event.target.value)} /> : null}
          {workdirMode === 'custom' ? <div className="group-dialog__inline-add">
            <input value={customCwd} placeholder="输入或选择绝对路径…" onChange={event => setCustomCwdDraft(event.target.value)} />
            <button type="button" className="group-dialog__btn" disabled={busy || workdirBusy} onClick={() => void pickCustomDir(false)}>选择…</button>
          </div> : null}
        </div> : null}
        {isEdit && editingAgent ? <div className="group-dialog__field group-dialog__workdir-box">
          <span>工作目录与并行隔离</span>
          <p className="group-dialog__hint">当前目录：{editingState?.cwd || '（未获取）'}</p>
          {editingAgent.worktreePath ? <>
            <p className={'group-dialog__hint' + (editingState?.usingWorktree ? ' is-ok' : '')}>
              Git worktree · 创建分支 <code>{editingAgent.worktreeBranch}</code>
              {editingState?.usingWorktree ? '（当前在此工作区）' : '（当前目录在此工作区之外）'}
            </p>
            {removeStatus ? <div className="group-dialog__help-panel" role="alertdialog" aria-label="确认移除 Worktree">
              <p>{removeStatus.dirty
                ? `检测到 ${removeStatus.changedCount} 处未提交改动。移除后未提交改动将丢失，请确认是否继续。`
                : editingState?.usingWorktree ? '工作区干净，移除后会切回主仓库目录。' : '工作区干净，可以移除。'}</p>
              <label className="group-dialog__check">
                <input type="checkbox" checked={deleteBranchOnRemove} onChange={event => setDeleteBranchOnRemove(event.target.checked)} />
                <span>同时删除已合并分支（未合并会自动保留）</span>
              </label>
              {removeStatus.dirty ? <label className="group-dialog__check">
                <input type="checkbox" checked={forceRemoveDirty} onChange={event => setForceRemoveDirty(event.target.checked)} />
                <span>强制移除脏工作区</span>
              </label> : null}
              <div className="group-dialog__inline-actions">
                <button type="button" className="group-dialog__btn" disabled={workdirBusy} onClick={() => setRemoveStatus(null)}>取消</button>
                <button type="button" className="group-dialog__btn is-danger" disabled={workdirBusy || (removeStatus.dirty && !forceRemoveDirty)}
                  onClick={() => void confirmRemoveWorktree()}>{workdirBusy ? '移除中…' : '确认移除'}</button>
              </div>
            </div> : <div className="group-dialog__inline-actions">
              <button type="button" className="group-dialog__btn is-danger" disabled={workdirBusy || busy}
                onClick={() => void promptRemoveWorktree()}>{workdirBusy ? '检查中…' : '移除 Worktree'}</button>
            </div>}
          </> : <>
            {editingState?.sharesCwdWith?.length ? <p className="group-dialog__hint is-warn">
              与「{editingState.sharesCwdWith.join('、')}」共享同一目录，终端命令会串行排队。
            </p> : null}
            <div className="group-dialog__inline-add">
              <input value={customCwd} placeholder="输入或选择目录路径…" onChange={event => setCustomCwdDraft(event.target.value)} />
              {(editingState?.kind ?? (groupIsSsh ? 'ssh' : 'local')) === 'local'
                ? <button type="button" className="group-dialog__btn" disabled={workdirBusy || busy} onClick={() => void pickCustomDir(true)}>选择并切换</button>
                : null}
              <button type="button" className="group-dialog__btn" disabled={workdirBusy || busy || !customCwd.trim()} onClick={() => void applyManualCwd()}>切换目录</button>
            </div>
            {(editingState?.kind ?? (groupIsSsh ? 'ssh' : 'local')) === 'local' ? <div className="group-dialog__inline-add">
              <input value={worktreeBranch} maxLength={80} placeholder="新 Worktree 分支名（可选，留空自动生成）" onChange={event => setWorktreeBranch(event.target.value)} />
              <button type="button" className="group-dialog__btn" disabled={workdirBusy || busy} onClick={() => void createWorktree()}>
                {workdirBusy ? '创建中…' : '创建独立 Worktree'}
              </button>
            </div> : null}
          </>}
        </div> : null}
        {isEdit && editingAgent ? (
          <GroupAgentTerminalsSection
            sessionId={editingAgent.sessionId}
            disabled={interactionBusy}
            refreshKey={JSON.stringify([
              editingState?.kind ?? '',
              editingState?.target ?? '',
              editingState?.cwd ?? '',
              editingState?.terminalCount ?? 1,
              editingState?.terminalTargets ?? []
            ])}
          />
        ) : null}
        <SyncOptionCheck
          checked={syncDirectMessages}
          label="把该 Agent 自身单聊视图里直接发起的消息与回复同步到群时间线"
          helpLabel="查看单聊同步说明"
          onChange={setSyncDirectMessages}
        >
          <>
            <p><strong>勾选后：</strong>当你切到该 Agent 的独立单聊视图直接发消息时，你的提问（标记为「我 → Agent名（直聊）」）与它的回复会同步写入群时间线，方便回看和共享背景。</p>
            <p><strong>不勾选：</strong>这段直聊只保留在它自己的单聊视图里。此选项仅同步展示，不会触发自动接力。</p>
          </>
        </SyncOptionCheck>
        <SyncOptionCheck
          checked={syncTaskResults}
          label="把该 Agent 的后台任务结果摘要自动同步到群时间线"
          helpLabel="查看后台任务同步说明"
          onChange={setSyncTaskResults}
        >
          <>
            <p><strong>勾选后：</strong>该 Agent 触发的后台任务或定时任务产生结果摘要时，会自动作为「Agent名（后台/定时任务）」消息追加到群时间线。</p>
            <p><strong>不勾选：</strong>结果只保留在它自己的会话里。此选项仅同步展示，不会触发自动接力。</p>
          </>
        </SyncOptionCheck>
        {error ? <p className="group-dialog__error" role="alert">{error}</p> : null}
        {isEdit && editingAgent && confirmRemoveAgent ? <div className="group-dialog__help-panel" role="alertdialog" aria-label="确认移出群聊">
          <p><strong>确认将「{editingAgent.name}」移出群聊？</strong></p>
          <p>将停止该成员在群内的当前派发，并把它移出本群聊。底层会话将恢复回左侧独立单聊列表（保留原对话历史与终端状态）。</p>
          <div className="group-dialog__footer">
            <button type="button" className="group-dialog__btn" disabled={interactionBusy} onClick={() => setConfirmRemoveAgent(false)}>取消</button>
            <button type="button" className="group-dialog__btn is-danger" disabled={interactionBusy} onClick={() => {
              if (interactionBusy) return
              setBusy(true)
              setError('')
              void window.api.removeGroupAgent(editingAgent.id).then(ok => {
                if (!ok) throw new Error('成员已不在群聊中或当前无法移出。')
                setConfirmRemoveAgent(false)
                ;(onRemoved ?? onClose)()
              }).catch(cause => {
                setError(cleanError(cause))
              }).finally(() => { setBusy(false) })
            }}>{busy ? '移出中…' : '确认移出'}</button>
          </div>
        </div> : <div className="group-dialog__footer">
          {isEdit && editingAgent ? <>
            {onCloneRole ? <button type="button" className="group-dialog__btn" disabled={interactionBusy} onClick={() => onCloneRole(editingAgent)}>复制角色</button> : null}
            <button type="button" className="group-dialog__btn is-danger" disabled={interactionBusy} title="移出群聊并恢复为独立单聊" onClick={() => { setError(''); setConfirmRemoveAgent(true) }}>移出群聊</button>
            <span className="group-dialog__spacer" />
          </> : null}
          <button type="button" className="group-dialog__btn" disabled={interactionBusy} onClick={onClose}>取消</button>
          {roleOrNameChanged && onSavedAndSync ? (
            <button
              type="button"
              className="group-dialog__btn"
              style={{ borderColor: 'var(--busy-border)', background: 'var(--busy-soft)', color: 'var(--busy)' }}
              disabled={interactionBusy || needsAccountSelection}
              onClick={() => void saveAgent(true)}
            >
              {busy ? '保存中…' : '保存并同步职责'}
            </button>
          ) : null}
          <button type="submit" className="group-dialog__btn is-primary" disabled={interactionBusy || needsAccountSelection}>
            {busy ? '保存中…' : isEdit ? '保存设定' : '添加到群聊'}
          </button>
        </div>}
      </form> : <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <p className="group-dialog__hint">把现有独立单聊拉入群聊（保留历史、终端与工具状态，支持与本群成员共用同一账号）。</p>
        <div className="group-dialog__existing-list">
          {standaloneSessions.length === 0 ? <p className="group-dialog__hint">暂无可拉入的独立单聊会话。</p> : standaloneSessions.map(session => {
            const label = platformById(session.platformId)?.label ?? session.platformId
            return <div key={session.id} className="group-dialog__existing-item">
              <div className="group-dialog__existing-meta">
                <strong>{session.title || '未命名工作区'}</strong>
                <small>{label} · {session.target}</small>
              </div>
              <button type="button" className="group-dialog__btn is-primary" disabled={busy} onClick={() => void pullIn(session)}>拉入</button>
            </div>
          })}
        </div>
        {error ? <p className="group-dialog__error" role="alert">{error}</p> : null}
        <div className="group-dialog__footer">
          <button type="button" className="group-dialog__btn" onClick={onClose}>关闭</button>
        </div>
      </div>}
            </div>
            {showAssistant ? <GroupAgentAssistantPanel
              groupId={groupId}
              groupTitle={groupTitle}
              groupDispatchMode={groupDispatchMode}
              mode={isEdit ? 'edit' : 'create'}
              targetPlatformId={platformId}
              existingAgents={existingAgents}
              editingAgentId={editingAgent?.id ?? null}
              currentName={name}
              currentRolePrompt={rolePrompt}
              onApplyDraft={patch => {
                if (patch.name !== undefined) setName(patch.name)
                if (patch.rolePrompt !== undefined) setRolePrompt(patch.rolePrompt)
                setError('')
              }}
              onClose={() => setAssistantOpen(false)}
            /> : null}
          </div>
        </Dialog.Popup>
      </Dialog.Portal> : null}
    </Dialog.Root>
  </>
}
