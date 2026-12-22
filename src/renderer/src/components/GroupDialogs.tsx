import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { CHAT_PLATFORMS, platformById } from '@shared/platforms'
import { DEFAULT_PLATFORM_ACCOUNT_ID, supportsPlatformAccounts } from '@shared/platform-accounts'
import type { AccountPlatformId, PlatformAccount } from '@shared/platform-accounts'
import {
  GROUP_AGENT_COLORS,
  GROUP_MAX_RELAY_TURNS_DEFAULT,
  GROUP_MAX_RELAY_TURNS_MAX,
  GROUP_MAX_RELAY_TURNS_MIN,
  GROUP_MAX_RELAY_TURNS_UNLIMITED,
  GROUP_ROLE_PRESETS,
  accountSlotKey,
  pickNextAgentColor
} from '@shared/group-chat'
import type {
  AgentGroup,
  GroupAgent,
  GroupAllOrder,
  GroupDispatchMode
} from '@shared/group-chat'
import type { ManagedSessionSummary, WorkspaceProject } from '@shared/types'
import AppPopover from './AppPopover'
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
      <p><strong>什么是自动接力：</strong>当调度模式设为「自动接力」时，正文中普通的 @成员仅作引用，不会触发发言；只有 Agent 在回复最后单独一行写 <code>【交接】@成员名称</code> 时，才会把任务交给对方（可接多个未静音成员）。</p>
      <p><strong>棒数上限：</strong>指你每发送一条消息后，最多允许连续自动交接几次；达到上限后会暂停并提示你决定是否继续。</p>
      <p><strong>无上限：</strong>不限制连续交接次数，直到 Agent 不再输出 <code>【交接】@成员</code> 为止。注意可能会持续消耗网页额度；随时在输入框打字或点右上角「暂停接力」即可停止后续派发。</p>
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
  const [allOrder, setAllOrder] = useState<GroupAllOrder>('serial')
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
        <h2>新建群聊</h2>
        <button type="button" className="group-dialog__close" aria-label="关闭" onClick={onClose}>×</button>
      </div>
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
          <span>@全体 执行方式</span>
          <select value={allOrder} onChange={event => setAllOrder(event.target.value as GroupAllOrder)}>
            <option value="serial">串行（后者可见前者回复）</option>
            <option value="parallel">并行（不同账号同时发）</option>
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

export function GroupSettingsDialog({ group, agents, projects, onClose, onSaved, onArchived }: {
  group: AgentGroup
  agents: GroupAgent[]
  projects: WorkspaceProject[]
  onClose(): void
  onSaved(group: AgentGroup): void
  onArchived(): void
}): ReactElement {
  const [title, setTitle] = useState(group.title)
  const [projectId, setProjectId] = useState(group.projectId ?? '')
  const [defaultAgentId, setDefaultAgentId] = useState(group.defaultAgentId ?? '')
  const [dispatchMode, setDispatchMode] = useState<GroupDispatchMode>(group.dispatchMode)
  const [allOrder, setAllOrder] = useState<GroupAllOrder>(group.allOrder)
  const [maxRelayTurns, setMaxRelayTurns] = useState(group.maxRelayTurns)
  const [busy, setBusy] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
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

  return <AppPopover className="modal group-dialog" aria-label="群聊设置" onClose={onClose} busy={busy}>
    <form className="group-dialog__box" onSubmit={event => void submit(event)}>
      <div className="group-dialog__head">
        <h2>群聊设置</h2>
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
          <span>默认发言 Agent（未 @ 且无人发言时）</span>
          <select value={defaultAgentId} onChange={event => setDefaultAgentId(event.target.value)}>
            <option value="">自动选择首个未静音成员</option>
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
          <span>@全体 执行方式</span>
          <select value={allOrder} onChange={event => setAllOrder(event.target.value as GroupAllOrder)}>
            <option value="serial">串行（可见前序回复）</option>
            <option value="parallel">并行（同时发送）</option>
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
      </div> : <div className="group-dialog__footer">
        <button type="button" className="group-dialog__btn is-danger" disabled={busy} onClick={() => { setError(''); setConfirmReset(true) }}>重置群聊</button>
        <button type="button" className="group-dialog__btn is-danger" disabled={busy} onClick={() => void archive()}>归档群聊</button>
        <span className="group-dialog__spacer" />
        <button type="button" className="group-dialog__btn" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="group-dialog__btn is-primary" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
      </div>}
    </form>
  </AppPopover>
}

export function GroupAgentDialog({ groupId, existingAgents, standaloneSessions, editingAgent, onClose, onSaved }: {
  groupId: string
  existingAgents: GroupAgent[]
  standaloneSessions: ManagedSessionSummary[]
  editingAgent: GroupAgent | null
  onClose(): void
  onSaved(): void
}): ReactElement {
  const isEdit = editingAgent !== null
  const [tab, setTab] = useState<'new' | 'existing'>('new')
  const [name, setName] = useState(editingAgent?.name ?? '')
  const [color, setColor] = useState(editingAgent?.color ?? pickNextAgentColor(existingAgents.map(item => item.color)))
  const [rolePrompt, setRolePrompt] = useState(editingAgent?.rolePrompt ?? '')
  const [platformId, setPlatformId] = useState(editingAgent?.platformId ?? CHAT_PLATFORMS[0].id)
  const [accounts, setAccounts] = useState<PlatformAccount[]>([])
  const [accountId, setAccountId] = useState(editingAgent?.accountId ?? DEFAULT_PLATFORM_ACCOUNT_ID)
  const [syncDirectMessages, setSyncDirectMessages] = useState(editingAgent?.syncDirectMessages ?? false)
  const [syncTaskResults, setSyncTaskResults] = useState(editingAgent?.syncTaskResults ?? false)
  const [newAccountLabel, setNewAccountLabel] = useState('')
  const [addingAccount, setAddingAccount] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const portalMarker = useRef<HTMLSpanElement>(null)
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setPortalContainer((portalMarker.current?.closest('.workspace') as HTMLElement | null) ?? portalMarker.current?.parentElement ?? null)
  }, [])

  const occupiedMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const agent of existingAgents) {
      if (editingAgent && agent.id === editingAgent.id) continue
      map.set(accountSlotKey(agent.platformId, agent.accountId), agent.name)
    }
    return map
  }, [existingAgents, editingAgent])

  useEffect(() => {
    if (isEdit) return
    let active = true
    if (!supportsPlatformAccounts(platformId)) {
      setAccounts([{ id: DEFAULT_PLATFORM_ACCOUNT_ID, label: '默认账号', hasQuota: true }])
      setAccountId(DEFAULT_PLATFORM_ACCOUNT_ID)
      return
    }
    void window.api.listPlatformAccounts(platformId).then(list => {
      if (!active) return
      const valid = list.filter(item => !item.cleanupPending)
      setAccounts(valid)
      const firstFree = valid.find(item => !occupiedMap.has(accountSlotKey(platformId, item.id)))
      setAccountId(firstFree?.id ?? valid[0]?.id ?? DEFAULT_PLATFORM_ACCOUNT_ID)
    }).catch(() => {
      if (!active) return
      setAccounts([{ id: DEFAULT_PLATFORM_ACCOUNT_ID, label: '默认账号', hasQuota: true }])
      setAccountId(DEFAULT_PLATFORM_ACCOUNT_ID)
    })
    return () => { active = false }
  }, [platformId, isEdit, occupiedMap])

  const selectedOccupiedBy = !isEdit ? occupiedMap.get(accountSlotKey(platformId, accountId)) : undefined

  const addIsolatedAccount = async (): Promise<void> => {
    if (addingAccount || !supportsPlatformAccounts(platformId)) return
    const label = newAccountLabel.trim()
    if (!label) { setError('请输入新隔离账号的备注名。'); return }
    setAddingAccount(true)
    setError('')
    try {
      const account = await window.api.addGroupPlatformAccount(platformId as AccountPlatformId, label)
      setAccounts(current => [...current, account])
      setAccountId(account.id)
      setNewAccountLabel('')
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setAddingAccount(false)
    }
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy) return
    if (!name.trim()) { setError('请输入 Agent 名称。'); return }
    if (!isEdit && selectedOccupiedBy) {
      setError(`该账号已被本群「${selectedOccupiedBy}」占用。同一个账号在本群内只能创建 1 个 Agent。`)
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
          syncTaskResults
        })
      } else {
        await window.api.addGroupAgent(groupId, {
          name: name.trim(),
          color,
          rolePrompt,
          platformId,
          accountId,
          syncDirectMessages,
          syncTaskResults
        })
      }
      onSaved()
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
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
      if (busy) details.cancel()
      else onClose()
    }}>
      {portalContainer ? <Dialog.Portal container={portalContainer}>
        <Dialog.Backdrop className="group-dialog__backdrop" />
        <Dialog.Popup className="group-dialog__popup" aria-label={isEdit ? '编辑 Agent' : '添加 Agent'}>
          <div className="group-dialog__box">
            <div className="group-dialog__head">
              <Dialog.Title>{isEdit ? `编辑「${editingAgent.name}」` : '添加 Agent'}</Dialog.Title>
              <button type="button" className="group-dialog__close" aria-label="关闭" disabled={busy} onClick={onClose}>×</button>
            </div>
      {!isEdit ? <div className="group-dialog__tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'new'} className={'group-dialog__tab' + (tab === 'new' ? ' is-active' : '')} onClick={() => setTab('new')}>新建 Agent</button>
        <button type="button" role="tab" aria-selected={tab === 'existing'} className={'group-dialog__tab' + (tab === 'existing' ? ' is-active' : '')} onClick={() => setTab('existing')}>拉入已有单聊</button>
      </div> : null}

      {tab === 'new' || isEdit ? <form onSubmit={event => void submit(event)} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {!isEdit ? <div className="group-dialog__presets" aria-label="角色预设">
          {GROUP_ROLE_PRESETS.map(preset => <button key={preset.id} type="button" className="group-dialog__preset" title={preset.summary}
            onClick={() => { setName(preset.name); setColor(preset.color); setRolePrompt(preset.rolePrompt) }}>{preset.name}</button>)}
        </div> : null}
        <label className="group-dialog__field">
          <span>Agent 名称</span>
          <input autoFocus value={name} maxLength={32} placeholder="例如：架构师、后端开发、代码审查" onChange={event => setName(event.target.value)} />
        </label>
        <div className="group-dialog__field">
          <span>身份色标</span>
          <div className="group-dialog__colors">
            {GROUP_AGENT_COLORS.map(item => <button key={item} type="button" className={'group-dialog__color' + (color.toLowerCase() === item.toLowerCase() ? ' is-selected' : '')}
              style={{ backgroundColor: item }} aria-label={`选择颜色 ${item}`} onClick={() => setColor(item)} />)}
          </div>
        </div>
        {!isEdit ? <>
          <div className="group-dialog__row">
            <label className="group-dialog__field">
              <span>模型平台</span>
              <select value={platformId} onChange={event => setPlatformId(event.target.value)}>
                {CHAT_PLATFORMS.map(platform => <option key={platform.id} value={platform.id}>{platform.label}</option>)}
              </select>
            </label>
            <label className="group-dialog__field">
              <span>绑定账号（同群唯一）</span>
              <select value={accountId} onChange={event => setAccountId(event.target.value)}>
                {accounts.map(account => {
                  const owner = occupiedMap.get(accountSlotKey(platformId, account.id))
                  return <option key={account.id} value={account.id} disabled={Boolean(owner)}>
                    {account.label}{owner ? `（已在本群中 · ${owner}）` : ''}{account.hasQuota ? '' : '（无额度）'}
                  </option>
                })}
              </select>
            </label>
          </div>
          {supportsPlatformAccounts(platformId) ? <div className="group-dialog__field">
            <span>没有空闲账号？直接新建隔离账号</span>
            <div className="group-dialog__inline-add">
              <input value={newAccountLabel} maxLength={40} placeholder="例如：工作号 2" onChange={event => setNewAccountLabel(event.target.value)} />
              <button type="button" className="group-dialog__btn" disabled={addingAccount || !newAccountLabel.trim()} onClick={() => void addIsolatedAccount()}>
                {addingAccount ? '添加中…' : '新增隔离账号'}
              </button>
            </div>
          </div> : null}
          {selectedOccupiedBy ? <p className="group-dialog__error" role="alert">
            该账号已被「{selectedOccupiedBy}」占用。同一个账号在同一个群聊内最多只能创建 1 个 Agent。
          </p> : null}
        </> : <p className="group-dialog__hint">当前绑定：{platformById(editingAgent.platformId)?.label ?? editingAgent.platformId}。如需切换平台或账号，可点成员的「完整视图」切换（同样受同群账号唯一限制）。</p>}
        <label className="group-dialog__field">
          <span>角色职责提示词（可选）</span>
          <textarea value={rolePrompt} maxLength={4000} placeholder="描述该 Agent 在群聊中的职责、风格或关注重点…" onChange={event => setRolePrompt(event.target.value)} />
        </label>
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
        <div className="group-dialog__footer">
          <button type="button" className="group-dialog__btn" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="group-dialog__btn is-primary" disabled={busy || (!isEdit && Boolean(selectedOccupiedBy))}>
            {busy ? '保存中…' : isEdit ? '保存设定' : '添加到群聊'}
          </button>
        </div>
      </form> : <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <p className="group-dialog__hint">把现有独立单聊拉入群聊（保留历史、终端与工具状态）。若其账号已被本群占用，会置灰阻止拉入。</p>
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
        </Dialog.Popup>
      </Dialog.Portal> : null}
    </Dialog.Root>
  </>
}
