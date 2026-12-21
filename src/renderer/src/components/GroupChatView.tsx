import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactElement } from 'react'
import MDEditor from '@uiw/react-md-editor'
import { platformById } from '@shared/platforms'
import { groupMentionQuery } from '@shared/group-chat'
import type {
  GroupAgent,
  GroupAgentRuntimeState,
  GroupDispatchMode,
  GroupExecutionSummary,
  GroupMessage,
  GroupSnapshot
} from '@shared/group-chat'
import type { AppTheme, ManagedSessionSummary, WorkspaceProject } from '@shared/types'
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

function cleanError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    ''
  )
}

type MarkdownNode = { type: string; children?: MarkdownNode[] }

function stripRawHtml() {
  return (tree: MarkdownNode): void => {
    const visit = (node: MarkdownNode): void => {
      if (!node.children) return
      node.children = node.children.filter(child => child.type !== 'html')
      for (const child of node.children) visit(child)
    }
    visit(tree)
  }
}

const groupMarkdownPlugins = [stripRawHtml]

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
  return <div className={'group-exec-card' + (isPending ? ' is-pending' : '')}>
    <div className="group-exec-card__top">
      <strong>{exec.description || (exec.kind === 'read_files' ? '读取文件' : '终端命令')}</strong>
      <span className="group-chat__pill">{EXEC_STATUS_LABELS[exec.status] ?? exec.status}{exec.exitCode !== null ? ` · 退出码 ${exec.exitCode}` : ''}</span>
    </div>
    {exec.command ? <pre className="group-exec-card__cmd">{exec.command}</pre> : null}
    {exec.outputPreview ? <pre className="group-exec-card__out">{exec.outputPreview}</pre> : null}
    {isPending && canApprove ? <div className="group-exec-card__actions">
      <button type="button" className="group-chat__btn is-primary" disabled={busy} onClick={() => void act('run')}>运行</button>
      <button type="button" className="group-chat__btn" disabled={busy} onClick={() => void act('skip')}>跳过</button>
    </div> : null}
  </div>
}

export function GroupTabStrip({ snapshot, activeAgentSessionId, onSelectView, onAddAgent }: {
  snapshot: GroupSnapshot
  activeAgentSessionId: string | null
  onSelectView(agentSessionId: string | null): void
  onAddAgent(): void
}): ReactElement {
  const stateByAgent = useMemo(() => new Map(snapshot.agentStates.map(item => [item.agentId, item])), [snapshot.agentStates])
  return <div className="group-tabs" role="tablist" aria-label="群聊与成员视图切换">
    <button type="button" role="tab" aria-selected={activeAgentSessionId === null}
      className={'group-tabs__item' + (activeAgentSessionId === null ? ' is-active' : '')}
      onClick={() => onSelectView(null)}>
      群聊（{snapshot.agents.length}）
    </button>
    {snapshot.agents.map(agent => {
      const state = stateByAgent.get(agent.id)
      const pending = state?.pendingExecutions.length ?? 0
      return <button key={agent.id} type="button" role="tab" aria-selected={activeAgentSessionId === agent.sessionId}
        className={'group-tabs__item' + (activeAgentSessionId === agent.sessionId ? ' is-active' : '')}
        title={`${agent.name} · ${platformById(agent.platformId)?.label ?? agent.platformId}（完整会话视图）`}
        onClick={() => onSelectView(agent.sessionId)}>
        <span className="group-tabs__dot" style={{ backgroundColor: agent.color }} aria-hidden="true" />
        <span>{agent.name}</span>
        {state?.taskRunning ? <span className="group-tabs__live" aria-label="生成中" /> : null}
        {pending > 0 ? <span className="group-tabs__badge">{pending}</span> : null}
      </button>
    })}
    <span className="group-tabs__spacer" />
    <button type="button" className="group-tabs__add" onClick={onAddAgent}>+ 添加 Agent</button>
  </div>
}

export default function GroupChatView({
  snapshot,
  projects,
  standaloneSessions,
  theme,
  onSelectAgentView,
  onGroupArchived,
  addAgentOpen,
  onCloseAddAgent
}: {
  snapshot: GroupSnapshot
  projects: WorkspaceProject[]
  standaloneSessions: ManagedSessionSummary[]
  theme: AppTheme
  onSelectAgentView(sessionId: string): void
  onGroupArchived(): void
  addAgentOpen: boolean
  onCloseAddAgent(): void
}): ReactElement {
  const { group, agents, agentStates, messages, deliveries } = snapshot
  const [rosterOpen, setRosterOpen] = useState(true)
  const [draft, setDraft] = useState('')
  const [caret, setCaret] = useState(0)
  const [selectedTargetIds, setSelectedTargetIds] = useState<string[]>([])
  const [targetAll, setTargetAll] = useState(false)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [agentDialog, setAgentDialog] = useState<{ open: boolean; editing: GroupAgent | null }>({ open: false, editing: null })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages.length])

  const stateByAgent = useMemo(() => new Map(agentStates.map(item => [item.agentId, item])), [agentStates])
  const agentById = useMemo(() => new Map(agents.map(item => [item.id, item])), [agents])

  const activeDeliveries = useMemo(
    () => deliveries.filter(item => item.status === 'queued' || item.status === 'waiting' || item.status === 'sending' || item.status === 'working'),
    [deliveries]
  )

  const mention = useMemo(() => groupMentionQuery(draft, caret), [draft, caret])
  const mentionOptions = useMemo(() => {
    if (!mention) return []
    const items: Array<{ key: string; label: string; insert: string; color?: string; meta: string }> = [
      { key: '__all__', label: '全体', insert: '全体 ', meta: `${group.allOrder === 'parallel' ? '并行' : '串行'}` },
      ...agents.map(agent => ({
        key: agent.id,
        label: agent.name,
        insert: agent.name + ' ',
        color: agent.color,
        meta: (platformById(agent.platformId)?.label ?? agent.platformId) + (agent.muted ? ' · 静音' : '')
      }))
    ]
    if (!mention.query) return items
    return items.filter(item => (item.label + ' ' + item.meta).toLowerCase().includes(mention.query))
  }, [mention, agents, group.allOrder])

  useEffect(() => { setMentionIndex(0) }, [mention?.query])

  const insertMention = (insertText: string): void => {
    if (!mention) return
    const next = draft.slice(0, mention.start) + '@' + insertText + draft.slice(mention.end)
    const nextCaret = mention.start + 1 + insertText.length
    setDraft(next)
    setCaret(nextCaret)
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(nextCaret, nextCaret)
    })
  }

  const send = async (): Promise<void> => {
    if (sending || !draft.trim()) return
    setSending(true)
    setError('')
    try {
      await window.api.sendGroupMessage(group.id, {
        text: draft,
        targetAll,
        targetAgentIds: targetAll ? [] : selectedTargetIds
      })
      setDraft('')
      setCaret(0)
      setSelectedTargetIds([])
      setTargetAll(false)
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setSending(false)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (mention && mentionOptions.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setMentionIndex(index => (index + 1) % mentionOptions.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setMentionIndex(index => (index - 1 + mentionOptions.length) % mentionOptions.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        insertMention(mentionOptions[Math.min(mentionIndex, mentionOptions.length - 1)].insert)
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

  const toggleTarget = (agentId: string): void => {
    setTargetAll(false)
    setSelectedTargetIds(current => current.includes(agentId) ? current.filter(id => id !== agentId) : [...current, agentId])
  }

  const runAction = async (action: () => Promise<unknown>): Promise<void> => {
    setError('')
    try { await action() } catch (cause) { setError(cleanError(cause)) }
  }

  const pendingExecs = useMemo(
    () => agentStates.flatMap(state => state.pendingExecutions.map(exec => ({ state, exec }))),
    [agentStates]
  )

  return <div className="group-chat" data-color-mode={theme}>
    <div className="group-chat__main">
      <header className="group-chat__header">
        <h2 className="group-chat__title">{group.title}</h2>
        <span className="group-chat__pill">{MODE_LABELS[group.dispatchMode]}</span>
        <span className="group-chat__pill">@全体：{group.allOrder === 'parallel' ? '并行' : '串行'}</span>
        {group.dispatchMode === 'auto_relay' ? <span className="group-chat__pill">接力 {snapshot.relayCount}/{group.maxRelayTurns}</span> : null}
        <span className="group-chat__header-spacer" />
        <button type="button" className="group-chat__btn" onClick={() => void runAction(() => window.api.updateGroup(group.id, { paused: !group.paused }))}>
          {group.paused ? '恢复派发' : '暂停接力'}
        </button>
        {activeDeliveries.length > 0 ? <button type="button" className="group-chat__btn is-danger" onClick={() => void runAction(() => window.api.stopAllInGroup(group.id))}>停止全部</button> : null}
        <button type="button" className="group-chat__btn" onClick={() => setSettingsOpen(true)}>群设置</button>
        <button type="button" className="group-chat__btn" onClick={() => setRosterOpen(open => !open)}>{rosterOpen ? '隐藏成员' : `成员 (${agents.length})`}</button>
      </header>

      <div className="group-chat__timeline" ref={listRef}>
        {agents.length === 0 ? <div className="group-chat__empty">
          <h3>还没有群成员</h3>
          <p>每个加入群聊的 Agent 都是完整的 Web2Term 会话（拥有独立专注/原始视图、终端与全部工具）。同一个账号在本群内最多只能创建 1 个 Agent。</p>
          <button type="button" className="group-chat__btn is-primary" onClick={() => setAgentDialog({ open: true, editing: null })}>+ 添加第一个 Agent</button>
        </div> : null}

        {messages.map((message: GroupMessage) => {
          if (message.senderKind === 'system') {
            return <div key={message.id} className="group-msg group-msg--system" role="status">{message.text}</div>
          }
          const senderAgent = message.senderAgentId ? agentById.get(message.senderAgentId) : undefined
          const targetLabels = message.targetAll
            ? ['@全体']
            : message.targetAgentIds.map(id => '@' + (agentById.get(id)?.name ?? '已移出'))
          return <article key={message.id} className={`group-msg group-msg--${message.senderKind}`}>
            <div className="group-msg__meta">
              {message.senderKind !== 'user' ? <span className="group-msg__avatar" style={{ borderColor: message.senderColor || 'var(--accent)' }}>
                {message.senderName.slice(0, 1)}
              </span> : null}
              <span className="group-msg__name">{message.senderName}</span>
              {message.senderPlatformId ? <span>{platformById(message.senderPlatformId)?.label ?? message.senderPlatformId}</span> : null}
              {targetLabels.map(label => <span key={label} className="group-msg__tag">{label}</span>)}
              {message.syncCount > 0 ? <span>同步 {message.syncCount} 条未读</span> : null}
            </div>
            <div className="group-msg__bubble">
              {message.text ? <MDEditor.Markdown source={message.text} remarkPlugins={groupMarkdownPlugins} skipHtml /> : <span className="group-msg__status">
                {message.status === 'queued' ? '排队等待发送…' : message.status === 'sending' ? '正在发送到网页…' : message.status === 'working' ? '正在思考与回复…' : '（无内容）'}
              </span>}
              {message.error ? <div className="group-msg__error">
                <span>{message.error}</span>
                {message.senderKind === 'agent' && senderAgent ? <button type="button" className="group-chat__btn" onClick={() => void runAction(() => window.api.retryGroupMessage(group.id, message.id))}>重试</button> : null}
                {senderAgent ? <button type="button" className="group-chat__btn" onClick={() => onSelectAgentView(senderAgent.sessionId)}>打开视图</button> : null}
              </div> : null}
            </div>
            {senderAgent && message.executions.map(exec => <ExecutionCard key={exec.messageId} groupId={group.id} sessionId={senderAgent.sessionId} exec={exec}
              canApprove={stateByAgent.get(senderAgent.id)?.pendingExecutions.some(item => item.messageId === exec.messageId && item.canApprove) ?? false} onError={setError} />)}
          </article>
        })}

        {pendingExecs.length > 0 ? <div className="group-queue" role="region" aria-label="待确认执行请求">
          <strong>待确认的命令 / 文件请求（{pendingExecs.length}）</strong>
          {pendingExecs.map(({ state, exec }) => <div key={`${state.sessionId}:${exec.messageId}`}>
            <small>{agentById.get(state.agentId)?.name ?? 'Agent'}：</small>
            <ExecutionCard groupId={group.id} sessionId={state.sessionId} exec={exec} canApprove={!!exec.canApprove} onError={setError} />
          </div>)}
        </div> : null}
      </div>

      {activeDeliveries.length > 0 ? <div className="group-queue" aria-label="群聊派发队列">
        {activeDeliveries.map(item => <div key={item.id} className="group-queue__item">
          <span className="group-chat__pill">{item.agentName}</span>
          <span>{DELIVERY_STATUS_LABELS[item.status] ?? item.status}</span>
          <span className="group-queue__reason">{item.waitingReason || (item.kind === 'relay' ? `自动接力第 ${item.relayDepth} 棒` : '')}</span>
          <button type="button" className="group-chat__btn" onClick={() => void runAction(() => window.api.cancelGroupDelivery(group.id, item.id))}>取消</button>
        </div>)}
      </div> : null}

      {error ? <div className="group-chat__error-bar" role="alert">{error}</div> : null}

      <div className="group-composer">
        {mention && mentionOptions.length > 0 ? <div className="group-mention-menu" role="listbox" aria-label="点名成员">
          {mentionOptions.map((option, index) => <button key={option.key} type="button" role="option" aria-selected={index === mentionIndex}
            className={'group-mention-menu__item' + (index === mentionIndex ? ' is-active' : '')}
            onMouseDown={event => { event.preventDefault(); insertMention(option.insert) }}>
            {option.color ? <span className="group-tabs__dot" style={{ backgroundColor: option.color }} /> : <span>@</span>}
            <span>{option.label}</span>
            <small>{option.meta}</small>
          </button>)}
        </div> : null}

        <div className="group-composer__chips">
          <button type="button" className={'group-chip' + (targetAll ? ' is-selected' : '')} onClick={() => { setTargetAll(value => !value); setSelectedTargetIds([]) }}>@全体</button>
          {agents.map(agent => <button key={agent.id} type="button"
            className={'group-chip' + (!targetAll && selectedTargetIds.includes(agent.id) ? ' is-selected' : '')}
            onClick={() => toggleTarget(agent.id)}>
            <span className="group-tabs__dot" style={{ backgroundColor: agent.color }} />@{agent.name}
          </button>)}
        </div>

        <div className="group-composer__box">
          <textarea
            ref={inputRef}
            className="group-composer__input"
            value={draft}
            placeholder={agents.length ? '输入消息，输入 @ 点名成员（Enter 发送，Shift+Enter 换行）…' : '请先添加至少 1 个 Agent'}
            disabled={!agents.length}
            onChange={event => {
              const next = event.target.value
              setDraft(next)
              setCaret(event.target.selectionStart ?? next.length)
              if (next.length > draft.length && group.dispatchMode === 'auto_relay') {
                window.api.notifyGroupComposerTyping(group.id)
              }
            }}
            onClick={event => setCaret(event.currentTarget.selectionStart ?? draft.length)}
            onKeyUp={event => setCaret(event.currentTarget.selectionStart ?? draft.length)}
            onKeyDown={handleKeyDown}
          />
          <button type="button" className="group-chat__btn is-primary" disabled={sending || !draft.trim() || !agents.length} onClick={() => void send()}>
            {sending ? '发送中…' : '发送'}
          </button>
        </div>
      </div>
    </div>

    {rosterOpen ? <aside className="group-roster" aria-label="群成员列表">
      <div className="group-roster__head">
        <strong>成员（{agents.length}）</strong>
        <button type="button" className="group-chat__btn" onClick={() => setAgentDialog({ open: true, editing: null })}>+ 添加</button>
      </div>
      <div className="group-roster__list">
        {agents.map(agent => {
          const state: GroupAgentRuntimeState | undefined = stateByAgent.get(agent.id)
          const platformLabel = platformById(agent.platformId)?.label ?? agent.platformId
          return <section key={agent.id} className={'group-agent-card' + (agent.muted ? ' is-muted' : '')}>
            <div className="group-agent-card__top">
              <span className="group-msg__avatar" style={{ borderColor: agent.color }}>{agent.name.slice(0, 1)}</span>
              <span className="group-agent-card__name" title={agent.name}>{agent.name}</span>
            </div>
            <div className="group-agent-card__meta" title={`${platformLabel} · ${state?.accountLabel ?? agent.accountId}`}>
              {platformLabel} · {state?.accountLabel ?? agent.accountId}
            </div>
            <div className="group-agent-card__meta" title={state?.cwd || state?.target || '本机'}>
              {state?.target ?? '本机'}{state?.cwd ? ` · ${state.cwd}` : ''}
            </div>
            <div className="group-agent-card__status">
              <span className="group-chat__pill">{state?.taskRunning ? '生成中' : state?.loaded ? '已加载' : '未加载'}</span>
              {agent.muted ? <span className="group-chat__pill">已静音</span> : null}
              {state?.pendingExecutions.length ? <span className="group-chat__pill">待审批 {state.pendingExecutions.length}</span> : null}
              {state?.waitingReason ? <span className="group-chat__pill">{state.waitingReason}</span> : null}
            </div>
            <div className="group-agent-card__actions">
              <button type="button" onClick={() => onSelectAgentView(agent.sessionId)}>完整视图</button>
              <button type="button" onClick={() => void runAction(() => window.api.forceGroupAgentSpeak(group.id, agent.id))}>强制发言</button>
              <button type="button" onClick={() => void runAction(() => window.api.updateGroupAgent(agent.id, { muted: !agent.muted }))}>
                {agent.muted ? '取消静音' : '静音'}
              </button>
              <button type="button" onClick={() => setAgentDialog({ open: true, editing: agent })}>编辑</button>
              {state?.loaded ? <button type="button" onClick={() => void runAction(() => window.api.unloadGroupAgentPages(agent.id))}>释放内存</button> : null}
              <button type="button" className="is-danger" onClick={() => void runAction(() => window.api.removeGroupAgent(agent.id))}>移出</button>
            </div>
          </section>
        })}
      </div>
    </aside> : null}

    {agentDialog.open || addAgentOpen ? <GroupAgentDialog
      groupId={group.id}
      existingAgents={agents}
      standaloneSessions={standaloneSessions}
      editingAgent={agentDialog.editing}
      onClose={() => { setAgentDialog({ open: false, editing: null }); onCloseAddAgent() }}
      onSaved={() => { setAgentDialog({ open: false, editing: null }); onCloseAddAgent() }}
    /> : null}
    {settingsOpen ? <GroupSettingsDialog
      group={group}
      agents={agents}
      projects={projects}
      onClose={() => setSettingsOpen(false)}
      onSaved={() => setSettingsOpen(false)}
      onArchived={() => { setSettingsOpen(false); onGroupArchived() }}
    /> : null}
  </div>
}
