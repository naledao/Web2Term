import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, ReactElement, ReactNode } from 'react'
import { platformById } from '@shared/platforms'
import { GROUP_MAX_RELAY_TURNS_UNLIMITED, findGroupMentionRanges, groupMentionQuery, parseGroupMentions } from '@shared/group-chat'
import { cleanFocusAnswer } from '@shared/focus-chat'
import type {
  AgentGroup,
  GroupAgent,
  GroupAllOrder,
  GroupDeliveryItem,
  GroupDispatchMode,
  GroupExecutionSummary,
  GroupSnapshot
} from '@shared/group-chat'
import type { AppTheme, ManagedSessionSummary, WorkspaceProject } from '@shared/types'
import ConversationTranscript from './ConversationTranscript'
import { FOCUS_ICONS, FocusMarkdownPreview } from './FocusChatView'
import WorkspaceIcon from './WorkspaceIcon'
import { GroupAgentDialog, GroupSettingsDialog } from './GroupDialogs'
import './GroupChatView.css'

const MODE_LABELS: Record<GroupDispatchMode, string> = {
  mention: '仅 @点名',
  round_robin: '顺序轮询',
  auto_relay: '自动接力'
}

const EXEC_STATUS_LABELS: Record<string, string> = {
  pending: '等待确认',
  blocked: '等待确认',
  running: '执行中',
  done: '已完成',
  failed: '失败',
  timeout: '超时',
  interrupted: '已中断',
  skipped: '已跳过'
}

const DELIVERY_STATUS_LABELS: Record<string, string> = {
  queued: '排队中',
  waiting: '等待资源',
  sending: '发送中',
  working: '生成中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

function renderMentionText(
  text: string,
  agents: ReadonlyArray<Pick<GroupAgent, 'id' | 'name' | 'color'>>,
  className: string
): ReactNode {
  const ranges = findGroupMentionRanges(text, agents)
  if (!ranges.length) return text
  const colorById = new Map(agents.map(agent => [agent.id, agent.color]))
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor) nodes.push(text.slice(cursor, range.start))
    const color = range.agentId ? colorById.get(range.agentId) : undefined
    nodes.push(
      <mark key={range.start} className={className}
        style={color ? ({ '--mention-color': color } as CSSProperties) : undefined}>
        {text.slice(range.start, range.end)}
      </mark>
    )
    cursor = range.end
  }
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

function cleanError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    ''
  )
}

function ExecutionCard({ groupId, sessionId, exec, canApprove, onError }: {
  groupId: string
  sessionId: string
  exec: GroupExecutionSummary
  canApprove: boolean
  onError(message: string): void
}): ReactElement {
  const isPending = exec.status === 'pending' || exec.status === 'blocked'
  const [busy, setBusy] = useState(false)
  const act = async (action: 'run' | 'skip'): Promise<void> => {
    setBusy(true)
    try {
      if (action === 'run') await window.api.runGroupExecution(groupId, sessionId, exec.messageId)
      else await window.api.skipGroupExecution(groupId, sessionId, exec.messageId)
    } catch (cause) {
      onError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }
  return <div className={'focus-execution' + (isPending ? ' focus-execution--attention' : '')}>
    <div className="focus-execution__head">
      <strong>{exec.description || (exec.kind === 'read_files' ? '读取文件' : '执行命令')}</strong>
      <span>{EXEC_STATUS_LABELS[exec.status] ?? exec.status}</span>
    </div>
    {isPending && exec.command ? <pre>{exec.command}</pre> : null}
    {((!isPending && exec.command) || exec.outputPreview) ? <details>
      <summary>查看命令与输出{exec.exitCode !== null ? ' · 退出码 ' + exec.exitCode : ''}</summary>
      {!isPending && exec.command ? <pre>{exec.command}</pre> : null}
      {exec.outputPreview ? <pre className="focus-execution__output">{exec.outputPreview}</pre> : null}
    </details> : null}
    {isPending && canApprove ? <div className="focus-chat__actions">
      <button type="button" disabled={busy} onClick={() => void act('run')}>运行</button>
      <button type="button" disabled={busy} onClick={() => void act('skip')}>跳过</button>
    </div> : null}
  </div>
}

export function GroupTabStrip({ snapshot, activeAgentSessionId, onSelectView, onAddAgent, actions }: {
  snapshot: GroupSnapshot
  activeAgentSessionId: string | null
  onSelectView(agentSessionId: string | null): void
  onAddAgent?(): void
  actions?: ReactNode
}): ReactElement {
  const stateByAgent = useMemo(() => new Map(snapshot.agentStates.map(state => [state.agentId, state])), [snapshot.agentStates])
  return <header className="group-toolbar">
    <div className="chat-view-switch group-tabs" role="tablist" aria-label="群聊与成员视图切换">
      <button type="button" role="tab" aria-selected={activeAgentSessionId === null} onClick={() => onSelectView(null)}>群聊</button>
      {snapshot.agents.map(agent => {
        const state = stateByAgent.get(agent.id)
        const pending = state?.pendingExecutions.length ?? 0
        return <button key={agent.id} type="button" role="tab" aria-selected={activeAgentSessionId === agent.sessionId}
          title={agent.name + ' · ' + (platformById(agent.platformId)?.label ?? agent.platformId) + (state?.taskRunning ? '（工作中）' : '')}
          onClick={() => onSelectView(agent.sessionId)}>
          <span className="group-agent-dot" style={{ backgroundColor: agent.color }} aria-hidden="true" />
          <span className="group-tab-name">{agent.name}</span>
          {state?.taskRunning ? <span className="group-tab-live" aria-label="工作中">
            <span className="group-tab-live__spinner" aria-hidden="true" />
            <span>工作中</span>
          </span> : null}
          {pending > 0 ? <span className="group-tab-count" aria-label={pending + ' 条待确认请求'}>{pending}</span> : null}
        </button>
      })}
    </div>
    <span className="group-preview-badge" title="多 Agent 群聊为预览功能，部分调度与交互仍在完善中">预览功能</span>
    <div className="group-toolbar__actions">
      {onAddAgent ? <button type="button" className="group-toolbar__button" aria-label="添加 Agent" title="添加 Agent" onClick={onAddAgent}>
        <WorkspaceIcon name="Plus" />
      </button> : null}
      {actions}
    </div>
  </header>
}

function GroupQueue({ active, onCancel }: {
  active: GroupDeliveryItem[]
  onCancel(id: string): void
}): ReactElement | null {
  const [open, setOpen] = useState(false)
  if (!active.length) return null
  const runningCount = active.filter(item => item.status === 'sending' || item.status === 'working').length
  const waitingCount = active.filter(item => item.status === 'waiting').length
  const queuedCount = active.filter(item => item.status === 'queued').length
  const summaryParts: string[] = []
  if (runningCount > 0) summaryParts.push(`${runningCount} 进行中`)
  if (waitingCount > 0) summaryParts.push(`${waitingCount} 等待`)
  if (queuedCount > 0) summaryParts.push(`${queuedCount} 排队`)
  const peekText = active.length > 1
    ? summaryParts.join(' · ')
    : `${active[0].agentName} · ${active[0].waitingReason || DELIVERY_STATUS_LABELS[active[0].status]}`
  return <section className={'focus-queue' + (open ? '' : ' is-collapsed')} aria-label="群聊派发队列">
    <button type="button" className="focus-queue__head" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="focus-queue__dot" aria-hidden="true" />
      <span className="focus-queue__title">派发任务</span>
      <span className="focus-queue__count">{active.length}</span>
      <span className="focus-queue__peek">{peekText}</span>
      <span className="focus-queue__chevron"><WorkspaceIcon name="ChevronDown" size={13} /></span>
    </button>
    {open ? <ul className="focus-queue__list">{active.map(item => <li key={item.id} className="focus-queue__item">
      <div className="focus-queue__body">
        <span className="focus-queue__text">{item.agentName} · {DELIVERY_STATUS_LABELS[item.status]}</span>
        {item.waitingReason ? <span className="focus-queue__meta">{item.waitingReason}</span> : null}
      </div>
      <div className="focus-queue__actions">
        <button type="button" onClick={() => onCancel(item.id)}>取消</button>
      </div>
    </li>)}</ul> : null}
  </section>
}

interface RecipientOption {
  id: string
  name: string
  color?: string
  detail: string
}

function GroupComposer({ group, agents, active, error, onError }: {
  group: AgentGroup
  agents: GroupAgent[]
  active: GroupDeliveryItem[]
  error: string
  onError(message: string): void
}): ReactElement {
  const [draft, setDraft] = useState('')
  const [caret, setCaret] = useState(-1)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [everyone, setEveryone] = useState(false)
  const [dispatchOrderOverride, setDispatchOrderOverride] = useState<GroupAllOrder | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const composer = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const mirror = useRef<HTMLDivElement>(null)
  const mirrorInner = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLDivElement>(null)
  const listId = useId()
  const syncMirror = (): void => {
    const field = input.current
    const frame = mirror.current
    const inner = mirrorInner.current
    if (!field || !frame || !inner) return
    frame.style.width = field.clientWidth + 'px'
    inner.style.transform = `translate3d(${-field.scrollLeft}px, ${-field.scrollTop}px, 0)`
  }
  useLayoutEffect(() => {
    syncMirror()
    const field = input.current
    if (!field || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncMirror)
    observer.observe(field)
    return () => observer.disconnect()
  }, [draft, agents.length])
  const highlightedDraft = useMemo(() => renderMentionText(draft, agents, 'group-mention-mark'), [draft, agents])
  const parsedMentions = useMemo(() => parseGroupMentions(draft, agents), [draft, agents])
  const multiTargetCount = everyone || parsedMentions.mentionAll
    ? agents.filter(agent => !agent.muted).length
    : new Set([...selectedIds, ...parsedMentions.agentIds]).size
  const effectiveDispatchOrder: GroupAllOrder = dispatchOrderOverride ?? group.allOrder
  const mention = !pickerOpen && agents.length ? groupMentionQuery(draft, caret) : null
  const recipientOptions = useMemo<RecipientOption[]>(() => [
    { id: '', name: '全体', detail: effectiveDispatchOrder === 'parallel' ? '并行' : '串行' },
    ...agents.map(agent => ({
      id: agent.id,
      name: agent.name,
      color: agent.color,
      detail: (platformById(agent.platformId)?.label ?? agent.platformId) + (agent.muted ? ' · 静音' : '')
    }))
  ], [agents, effectiveDispatchOrder])
  const options = mention?.query ? recipientOptions.filter(option =>
    (option.name + ' ' + option.detail).toLowerCase().includes(mention.query)
  ) : recipientOptions
  const activeIndex = Math.min(mentionIndex, options.length - 1)
  const menuOpen = agents.length > 0 && (pickerOpen || (!!mention && options.length > 0))
  const recipients = everyone ? recipientOptions.slice(0, 1) : recipientOptions.filter(option => selectedIds.includes(option.id))

  useEffect(() => {
    const menu = picker.current
    if (!menuOpen || !menu) return
    menu.showPopover()
    const closeOnOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !composer.current?.contains(event.target)) {
        setPickerOpen(false)
        setCaret(-1)
      }
    }
    document.addEventListener('pointerdown', closeOnOutside)
    return () => {
      menu.hidePopover()
      document.removeEventListener('pointerdown', closeOnOutside)
    }
  }, [menuOpen])

  useEffect(() => {
    if (pickerOpen) picker.current?.querySelector('button')?.focus()
  }, [pickerOpen])

  const insertMention = (option: RecipientOption): void => {
    if (!mention) return
    const replacement = '@' + option.name + ' '
    const nextCaret = mention.start + replacement.length
    setDraft(draft.slice(0, mention.start) + replacement + draft.slice(mention.end))
    setCaret(nextCaret)
    requestAnimationFrame(() => input.current?.setSelectionRange(nextCaret, nextCaret))
  }
  const toggleRecipient = (id: string): void => {
    if (id === '') {
      setEveryone(value => !value)
      setSelectedIds([])
    } else {
      setEveryone(false)
      setSelectedIds(current => current.includes(id) ? current.filter(candidate => candidate !== id) : [...current, id])
    }
  }
  const send = async (): Promise<void> => {
    if (sending || !agents.length || !draft.trim()) return
    if (!everyone && recipients.length !== selectedIds.length) {
      setSelectedIds(recipients.map(option => option.id))
      onError('部分点名成员已移出群聊，请重新确认收件成员。')
      return
    }
    setSending(true)
    onError('')
    try {
      await window.api.sendGroupMessage(group.id, {
        text: draft,
        targetAll: everyone,
        targetAgentIds: everyone ? [] : recipients.map(option => option.id),
        ...(multiTargetCount > 1 ? { dispatchOrder: effectiveDispatchOrder } : {})
      })
      setDraft('')
      setCaret(-1)
      setSelectedIds([])
      setEveryone(false)
      setDispatchOrderOverride(null)
      setPickerOpen(false)
    } catch (cause) { onError(cleanError(cause)) }
    finally { setSending(false) }
  }
  const cancel = async (id?: string): Promise<void> => {
    onError('')
    if (id === undefined) setStopping(true)
    try {
      if (id === undefined) await window.api.stopAllInGroup(group.id)
      else await window.api.cancelGroupDelivery(group.id, id)
    } catch (cause) { onError(cleanError(cause)) }
    finally { if (id === undefined) setStopping(false) }
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (mention && options.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setMentionIndex((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
        return
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        event.preventDefault()
        insertMention(options[activeIndex])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setCaret(-1)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void send()
    }
  }

  return <div className="focus-chat__bottom">
    {error ? <div className="focus-chat__error" role="alert">{error}</div> : null}
    <GroupQueue active={active} onCancel={id => void cancel(id)} />
    <form ref={composer} className={'focus-composer' + (active.length ? ' has-queue' : '')}
      onSubmit={event => { event.preventDefault(); void send() }}>
      {menuOpen ? <div ref={picker} popover="manual" className="focus-skills group-recipient-menu" id={listId}
        role={pickerOpen ? 'group' : 'listbox'} aria-label="点名成员"
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          setPickerOpen(false)
          input.current?.focus()
        }}>
        {options.map((option, index) => <button key={option.id} type="button" className="focus-skills__item"
          id={listId + '-' + index}
          role={pickerOpen ? undefined : 'option'} tabIndex={pickerOpen ? undefined : -1}
          aria-pressed={pickerOpen ? (option.id ? selectedIds.includes(option.id) : everyone) : undefined}
          aria-selected={pickerOpen ? undefined : index === activeIndex}
          onMouseDown={event => { if (!pickerOpen) event.preventDefault() }}
          onPointerMove={event => { if (!pickerOpen && (event.movementX || event.movementY)) setMentionIndex(index) }}
          onClick={() => { if (pickerOpen) toggleRecipient(option.id); else insertMention(option) }}>
          {option.color ? <span className="group-agent-dot" style={{ backgroundColor: option.color }} /> : <span aria-hidden="true">@</span>}
          <span className="focus-skills__body"><strong>{option.name}</strong><small>{option.detail}</small></span>
          {pickerOpen && (option.id ? selectedIds.includes(option.id) : everyone) ? <WorkspaceIcon name="Check" size={14} /> : null}
        </button>)}
        {pickerOpen ? <div className="focus-chat__actions group-recipient-menu__footer">
          <button type="button" onClick={() => { setPickerOpen(false); input.current?.focus() }}>完成</button>
        </div> : null}
      </div> : null}
      <div className="group-composer__input-wrap">
        <div ref={mirror} className="group-composer__mirror" aria-hidden="true">
          <div ref={mirrorInner} className="group-composer__mirror-inner">
            {highlightedDraft}{draft.endsWith('\n') ? '\u200b' : null}
          </div>
        </div>
        <textarea ref={input} aria-label="群聊消息"
          aria-controls={menuOpen && !pickerOpen ? listId : undefined}
          aria-activedescendant={menuOpen && !pickerOpen ? listId + '-' + activeIndex : undefined}
          value={draft} rows={2} disabled={!agents.length} readOnly={sending}
          placeholder={agents.length ? '描述你想完成的任务… 输入 @ 点名' : '添加 Agent 后即可发送消息'}
          onChange={event => {
            const value = event.target.value
            setDraft(value)
            setCaret(event.target.selectionStart)
            setMentionIndex(0)
            setPickerOpen(false)
            if (value.length > draft.length && group.dispatchMode === 'auto_relay') window.api.notifyGroupComposerTyping(group.id)
          }}
          onScroll={syncMirror}
          onSelect={event => { if (!pickerOpen) setCaret(event.currentTarget.selectionStart) }}
          onKeyDown={handleKeyDown} />
      </div>
      <div className="focus-composer__tools">
        <div className="focus-composer__left">
          <button type="button" className="focus-composer__attachment" aria-expanded={pickerOpen}
            aria-controls={pickerOpen ? listId : undefined} disabled={!agents.length || sending}
            onClick={() => { setCaret(-1); setPickerOpen(open => !open) }}>@ 点名</button>
          {recipients.map(option => <button key={option.id} type="button" className="focus-composer__mode group-recipient-chip"
            aria-label={'取消点名' + option.name} aria-pressed="true" disabled={sending} onClick={() => toggleRecipient(option.id)}>
            @{option.name}<WorkspaceIcon name="X" size={12} />
          </button>)}
          {multiTargetCount > 1 ? <button type="button" className="focus-composer__mode group-order-toggle"
            disabled={sending}
            aria-pressed={effectiveDispatchOrder === 'parallel'}
            title={effectiveDispatchOrder === 'parallel'
              ? '当前并行派发：同时发给多名成员（点击切换为本条串行）'
              : '当前串行派发：按顺序等待前序回复后再发下一位（点击切换为本条并行）'}
            onClick={() => setDispatchOrderOverride(effectiveDispatchOrder === 'parallel' ? 'serial' : 'parallel')}>
            {effectiveDispatchOrder === 'parallel' ? '并行' : '串行'}
          </button> : null}
        </div>
        {active.length > 0 ? <button type="button" className="focus-composer__send" disabled={stopping}
          onClick={() => void cancel()} aria-label="停止全部派发" title="停止全部派发">
          {stopping ? '…' : <svg className="focus-composer__stop-icon" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="3" y="3" width="10" height="10" rx="0.5" fill="currentColor" />
          </svg>}
        </button> : null}
        {!active.length || draft.trim() ? <button type="submit" className="focus-composer__send"
          disabled={!agents.length || !draft.trim() || sending} aria-label={sending ? '正在发送' : '发送消息'}
          title="Enter 发送 · Shift+Enter 换行">{sending ? '…' : '↑'}</button> : null}
      </div>
    </form>
  </div>
}

export default function GroupChatView({
  snapshot,
  projects,
  standaloneSessions,
  theme,
  onSelectView,
  onGroupArchived,
  addAgentOpen,
  onCloseAddAgent
}: {
  snapshot: GroupSnapshot
  projects: WorkspaceProject[]
  standaloneSessions: ManagedSessionSummary[]
  theme: AppTheme
  onSelectView(sessionId: string | null): void
  onGroupArchived(): void
  addAgentOpen: boolean
  onCloseAddAgent(): void
}): ReactElement {
  const { group, agents, agentStates, messages, deliveries } = snapshot
  const [rosterOpen, setRosterOpen] = useState(false)
  const [error, setError] = useState('')
  const [agentDialog, setAgentDialog] = useState<{ open: boolean; editing: GroupAgent | null; cloneFrom: GroupAgent | null }>({ open: false, editing: null, cloneFrom: null })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [relayHelpOpen, setRelayHelpOpen] = useState(false)
  const [copiedId, setCopiedId] = useState('')
  const rosterId = useId()

  const stateByAgent = useMemo(() => new Map(agentStates.map(item => [item.agentId, item])), [agentStates])
  const agentById = useMemo(() => new Map(agents.map(item => [item.id, item])), [agents])
  const editingAgent = agentDialog.editing ? agentById.get(agentDialog.editing.id) ?? agentDialog.editing : null
  const cloneFromAgent = !editingAgent && agentDialog.cloneFrom ? agentById.get(agentDialog.cloneFrom.id) ?? agentDialog.cloneFrom : null

  const activeDeliveries = useMemo(
    () => deliveries.filter(item => item.status === 'queued' || item.status === 'waiting' || item.status === 'sending' || item.status === 'working'),
    [deliveries]
  )
  const activeDeliveryByMessage = useMemo(
    () => new Map(activeDeliveries.map(item => [item.messageId, item])),
    [activeDeliveries]
  )

  const runAction = async (action: () => Promise<unknown>): Promise<void> => {
    setError('')
    try { await action() } catch (cause) { setError(cleanError(cause)) }
  }

  const visibleMessages = messages.some(message => message.senderKind !== 'system') ? messages : []
  const linkedExecutionIds = new Set(visibleMessages.flatMap(message => {
    const agent = message.senderAgentId && agentById.get(message.senderAgentId)
    return agent ? message.executions.map(exec => agent.sessionId + ':' + exec.messageId) : []
  }))
  const pendingExecs = agentStates.flatMap(state => state.pendingExecutions
    .filter(exec => !linkedExecutionIds.has(state.sessionId + ':' + exec.messageId))
    .map(exec => ({ state, exec })))

  const addAgent = (): void => setAgentDialog({ open: true, editing: null, cloneFrom: null })
  const closeAgentDialog = (): void => {
    setAgentDialog({ open: false, editing: null, cloneFrom: null })
    onCloseAddAgent()
  }
  const copyReply = async (id: string, text: string): Promise<void> => {
    await runAction(async () => {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      window.setTimeout(() => setCopiedId(current => current === id ? '' : current), 1800)
    })
  }

  return <>
    <GroupTabStrip snapshot={snapshot} activeAgentSessionId={null} onSelectView={onSelectView}
      onAddAgent={agents.length ? addAgent : undefined}
      actions={<>
        {agents.length > 0 ? <span className="group-toolbar__mode" title={'多人 / @全体 · ' + (group.allOrder === 'parallel' ? '并行' : '串行')}>
          {MODE_LABELS[group.dispatchMode]} · {group.allOrder === 'parallel' ? '并行' : '串行'}
        </span> : null}
        {agents.length > 0 && group.dispatchMode === 'auto_relay' ? <>
          <button type="button" className="group-toolbar__button" aria-expanded={relayHelpOpen}
            title="查看自动接力说明" onClick={() => setRelayHelpOpen(open => !open)}>
            接力 {snapshot.relayCount}/{group.maxRelayTurns === GROUP_MAX_RELAY_TURNS_UNLIMITED ? '∞' : group.maxRelayTurns}
          </button>
          <button type="button" className="group-toolbar__button"
            onClick={() => void runAction(() => window.api.updateGroup(group.id, { paused: !group.paused }))}>
            {group.paused ? '恢复接力' : '暂停接力'}
          </button>
        </> : null}
        {agents.length > 0 ? <button type="button" className="group-toolbar__button"
          aria-label={rosterOpen ? '隐藏成员' : '显示成员'} aria-expanded={rosterOpen} aria-controls={rosterOpen ? rosterId : undefined}
          title={rosterOpen ? '隐藏成员' : '显示成员'} onClick={() => setRosterOpen(open => !open)}>
          <WorkspaceIcon name="PanelRight" />
        </button> : null}
        <button type="button" className="group-toolbar__button" aria-label="群设置" title="群设置" onClick={() => setSettingsOpen(true)}>
          <WorkspaceIcon name="Settings2" />
        </button>
      </>} />
    <div className="group-chat">
      <div className="group-chat__main">
        <section className="focus-chat" aria-label="群聊对话" data-theme={theme}>
          {relayHelpOpen && group.dispatchMode === 'auto_relay' ? <div className="focus-chat__notice group-chat__relay-help" role="note">
            正文中普通的 @ 仅作引用；回复末行写「【交接】@成员名」会立即/并行交接，写「【汇总】@成员名」会等待同批并行成员全部完成后再汇总。开始打字或暂停接力，会停止尚未发出的交接。
            {group.maxRelayTurns === GROUP_MAX_RELAY_TURNS_UNLIMITED ? '当前未设接力次数上限。' : ''}
          </div> : null}
          <div className="focus-chat__transcript">
            <ConversationTranscript scrollKey={'group:' + group.id} ready>
              {!visibleMessages.length && !pendingExecs.length ? <div className="focus-chat__empty group-chat__empty">
                <WorkspaceIcon name="MessageSquare" size={42} />
                <h2>{agents.length ? '从一个目标开始' : '添加第一个 Agent'}</h2>
                {agents.length ? <p>输入 @ 点名成员，或直接发消息开始讨论。</p> :
                  <div className="focus-chat__actions"><button type="button" onClick={addAgent}>
                    <WorkspaceIcon name="Plus" size={15} />添加 Agent
                  </button></div>}
              </div> : null}
              {visibleMessages.map(message => {
                if (message.senderKind === 'system') return <p key={message.id} data-message-id={message.id}
                  className="focus-chat__compacted" role="note">{message.text}</p>
                if (message.senderKind === 'user') {
                  const targets = message.targetAll ? ['全体'] : message.targetAgentIds.map(id => agentById.get(id)?.name ?? '已移出成员')
                  return <article key={message.id} data-message-id={message.id} className="focus-history focus-history--user">
                    {message.senderName !== '我' ? <div className="group-chat__user-source">{message.senderName}</div> : null}
                    {targets.length ? <ul className="focus-user__skills" aria-label="收件成员">
                      {targets.map((target, index) => <li key={index}>@{target}</li>)}
                    </ul> : null}
                    <div className="focus-user__bubble"><p>{renderMentionText(message.text, agents, 'group-mention-pill')}</p></div>
                  </article>
                }
                const agent = message.senderAgentId ? agentById.get(message.senderAgentId) : undefined
                const agentState = agent && stateByAgent.get(agent.id)
                const platform = message.senderPlatformId
                const icon = platform ? FOCUS_ICONS[platform] : undefined
                const answer = cleanFocusAnswer(message.text, platform ?? undefined)
                const working = ['pending', 'queued', 'sending', 'working'].includes(message.status)
                return <article key={message.id} data-message-id={message.id} className="focus-history focus-history--assistant">
                  <div className="focus-assistant__head">
                    {icon ? <img src={icon} alt="" /> : <WorkspaceIcon name="SquareTerminal" size={20} />}
                    <span>{message.senderName}</span>
                    {platform ? <span className="group-chat__platform">{platformById(platform)?.label ?? platform}</span> : null}
                  </div>
                  {message.executions.length > 0 ? <details className="focus-process" open={working || undefined}>
                    <summary>{working ? '执行过程' : '查看执行过程'} · {message.executions.length} 条记录 <WorkspaceIcon name="ChevronRight" size={13} /></summary>
                    <div className="focus-process__body">
                      {message.executions.map(exec => {
                        const pending = agentState?.pendingExecutions.find(item => item.messageId === exec.messageId)
                        return agent ? <ExecutionCard key={exec.messageId} groupId={group.id} sessionId={agent.sessionId}
                          exec={pending ?? exec} canApprove={!!pending?.canApprove} onError={setError} /> :
                          <div key={exec.messageId} className="focus-execution"><strong>{exec.description || exec.command}</strong></div>
                      })}
                    </div>
                  </details> : null}
                  {answer ? <div className="focus-answer"><FocusMarkdownPreview text={answer} theme={theme} /></div> : null}
                  {working && !answer ? <div className="group-chat__reply-status" role="status">
                    <span className="focus-chat__pulse" aria-hidden="true" />
                    {activeDeliveryByMessage.get(message.id)?.waitingReason || (message.status === 'working' ? '正在处理…' : message.status === 'sending' ? '正在发送…' : '排队等待发送…')}
                  </div> : null}
                  {message.error ? <div className="focus-chat__error" role="status">
                    {message.error}
                    {agent ? <>
                      <button type="button" onClick={() => void runAction(() => window.api.retryGroupMessage(group.id, message.id))}>重试</button>
                      <button type="button" onClick={() => onSelectView(agent.sessionId)}>打开视图</button>
                    </> : null}
                  </div> : null}
                  {answer && !working ? <div className="focus-chat__actions">
                    <button type="button" onClick={() => void copyReply(message.id, answer)}>
                      <WorkspaceIcon name={copiedId === message.id ? 'Check' : 'Copy'} size={14} />
                      {copiedId === message.id ? '已复制' : '复制回答'}
                    </button>
                  </div> : null}
                </article>
              })}
              {pendingExecs.map(({ state, exec }) => <section className="focus-history focus-history--assistant" key={state.sessionId + ':' + exec.messageId}>
                <div className="focus-assistant__head">{agentById.get(state.agentId)?.name ?? 'Agent'} · 待确认</div>
                <ExecutionCard groupId={group.id} sessionId={state.sessionId} exec={exec} canApprove={!!exec.canApprove} onError={setError} />
              </section>)}
            </ConversationTranscript>
          </div>
          <GroupComposer group={group} agents={agents} active={activeDeliveries} error={error} onError={setError} />
        </section>
      </div>

      {rosterOpen && agents.length ? <aside className="group-roster" id={rosterId} aria-label="群成员列表">
        <div className="group-roster__head">
          <strong>成员（{agents.length}）</strong>
          <button type="button" className="group-toolbar__button" aria-label="关闭成员列表" title="关闭成员列表" onClick={() => setRosterOpen(false)}>
            <WorkspaceIcon name="X" />
          </button>
        </div>
        <div className="group-roster__list">
          {agents.map(agent => {
            const state = stateByAgent.get(agent.id)
            const platformLabel = platformById(agent.platformId)?.label ?? agent.platformId
            return <section key={agent.id} className={'group-agent-card' + (agent.muted ? ' is-muted' : '')}>
              <div className="group-agent-card__top">
                <span className="group-agent-dot" style={{ backgroundColor: agent.color }} aria-hidden="true" />
                <button type="button" title="打开完整视图" onClick={() => onSelectView(agent.sessionId)}>{agent.name}</button>
              </div>
              <div className="group-agent-card__meta" title={platformLabel + ' · ' + (state?.accountLabel ?? agent.accountId)}>
                {platformLabel} · {state?.accountLabel ?? agent.accountId}
              </div>
              <div className="group-agent-card__meta" title={state?.cwd || state?.target || '本机'}>
                {state?.target ?? '本机'}{state?.cwd ? ' · ' + state.cwd : ''}
              </div>
              {state?.sharesCwdWith.length ? <div className="group-agent-card__badge is-shared" title={`与 ${state.sharesCwdWith.join('、')} 共享同一工作目录，终端命令将串行排队`}>
                共享目录 · 命令排队
              </div> : state?.usingWorktree ? <div className="group-agent-card__badge is-isolated" title={`独立 Git worktree：${agent.worktreePath}`}>
                独立分支 · {agent.worktreeBranch}
              </div> : null}
              <div className="group-agent-card__status">
                {state?.taskRunning ? '运行中' : state?.loaded ? '已加载' : '未加载'}
                {agent.muted ? ' · 已静音' : ''}
                {state?.pendingExecutions.length ? ' · 待审批 ' + state.pendingExecutions.length : ''}
                {state?.waitingReason ? ' · ' + state.waitingReason : ''}
              </div>
              <div className="group-agent-card__actions">
                <button type="button" onClick={() => void runAction(() => window.api.forceGroupAgentSpeak(group.id, agent.id))}>强制发言</button>
                <button type="button" onClick={() => void runAction(() => window.api.updateGroupAgent(agent.id, { muted: !agent.muted }))}>
                  {agent.muted ? '取消静音' : '静音'}
                </button>
                <button type="button" onClick={() => setAgentDialog({ open: true, editing: agent, cloneFrom: null })}>编辑</button>
                <button type="button" onClick={() => setAgentDialog({ open: true, editing: null, cloneFrom: agent })}>复制</button>
                {state?.loaded ? <button type="button" onClick={() => void runAction(() => window.api.unloadGroupAgentPages(agent.id))}>释放内存</button> : null}
                <button type="button" className="is-danger" onClick={() => void runAction(() => window.api.removeGroupAgent(agent.id))}>移出</button>
              </div>
            </section>
          })}
        </div>
      </aside> : null}
    </div>

    {agentDialog.open || addAgentOpen ? <GroupAgentDialog
      key={editingAgent ? `edit:${editingAgent.id}` : cloneFromAgent ? `clone:${cloneFromAgent.id}` : 'add'}
      groupId={group.id}
      groupTitle={group.title}
      groupDispatchMode={group.dispatchMode}
      groupIsSsh={Boolean(group.sshHostId)}
      existingAgents={agents}
      standaloneSessions={standaloneSessions}
      editingAgent={editingAgent}
      editingState={editingAgent ? stateByAgent.get(editingAgent.id) ?? null : null}
      cloneFromAgent={cloneFromAgent}
      onCloneRole={agent => setAgentDialog({ open: true, editing: null, cloneFrom: agent })}
      onClose={closeAgentDialog}
      onSaved={closeAgentDialog}
    /> : null}
    {settingsOpen ? <GroupSettingsDialog
      group={group}
      agents={agents}
      projects={projects}
      onClose={() => setSettingsOpen(false)}
      onSaved={() => setSettingsOpen(false)}
      onArchived={() => { setSettingsOpen(false); onGroupArchived() }}
    /> : null}
  </>
}
