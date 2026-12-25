import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, JSX, RefObject } from 'react'
import type { MountedTerminalSummary } from '@shared/mounted-terminals'
import type { ExecutionRecord } from '@shared/types'
import { terminalCommandHistory } from '../terminal-command-history'
import TerminalActionsMenu from './TerminalActionsMenu'
import type { TerminalActionId } from './TerminalActionsMenu'
import TerminalTranscript from './TerminalTranscript'
import TerminalCommandInput from './TerminalCommandInput'
import CurrentExecutionCard from './CurrentExecutionCard'
import type { CommandPreviewTarget } from './CurrentExecutionCard'
import './MountedTerminalPane.css'

export const MOUNTED_STATUS_LABELS: Record<MountedTerminalSummary['status'], string> = {
  connecting: '连接中',
  connected: '已连接',
  ready: '已就绪',
  closing: '断开中',
  disconnected: '未连接',
  error: '连接错误'
}

export default function MountedTerminalPane({
  sessionId,
  terminal,
  visible,
  embedded = false,
  actionsContainerRef,
  actionsVisible = true,
  error,
  currentExecution,
  pendingExecutions,
  onPreviewCommand,
  onRunExecution,
  onSkipExecution,
  onError
}: {
  sessionId: string
  terminal: MountedTerminalSummary
  visible: boolean
  embedded?: boolean
  actionsContainerRef?: RefObject<HTMLElement | null>
  actionsVisible?: boolean
  error?: string
  currentExecution: ExecutionRecord | null
  pendingExecutions: ExecutionRecord[]
  onPreviewCommand(preview: CommandPreviewTarget): void
  onRunExecution(messageId: string): void
  onSkipExecution(messageId: string): void
  onError(message: string): void
}): JSX.Element {
  const localContainerRef = useRef<HTMLElement>(null)
  const [cwdDraft, setCwdDraft] = useState(terminal.cwd)
  const [editingCwd, setEditingCwd] = useState(false)
  const [busy, setBusy] = useState(false)
  const history = useMemo(
    () => terminalCommandHistory(sessionId, `mounted:${terminal.id}:${terminal.kind}:${terminal.shellKind}`),
    [sessionId, terminal.id, terminal.kind, terminal.shellKind]
  )

  useEffect(() => {
    if (!editingCwd) setCwdDraft(terminal.cwd)
  }, [terminal.cwd, editingCwd])

  const runAction = async (fn: () => Promise<unknown>): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await fn()
    } catch (error) {
      onError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '操作失败。')
    } finally {
      setBusy(false)
    }
  }

  const submitCwd = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const next = cwdDraft.trim()
    setEditingCwd(false)
    if (!next || next === terminal.cwd) return
    await runAction(() => window.api.setMountedTerminalCwd(terminal.id, next))
  }

  const submitInput = async (command: string): Promise<void> => {
    if (!command.trim()) return
    await runAction(() => window.api.sendMountedTerminalInput(terminal.id, command))
  }

  const connected = terminal.kind === 'local' || terminal.status === 'connected' || terminal.status === 'ready'

  const handleAction = (action: TerminalActionId): void => {
    if (action === 'interrupt') {
      void runAction(() => window.api.interruptMountedTerminal(terminal.id))
    } else if (action === 'reconnect') {
      void runAction(() => window.api.reconnectMountedTerminal(terminal.id))
    } else if (action === 'reset') {
      void runAction(() => window.api.resetMountedTerminal(terminal.id))
    } else if (action === 'close' && terminal.kind === 'web2term') {
      void runAction(() => window.api.closeWeb2termMountedTerminal(terminal.id))
    } else if (action === 'edit-directory' || action === 'directory') {
      setCwdDraft(terminal.cwd)
      setEditingCwd(true)
    }
  }

  const emptyMessage = terminal.kind === 'local'
    ? 'AI 可控本机终端已就绪；AI 通过 "terminal": "' + terminal.id + '" 在此处执行命令。'
    : terminal.message || (terminal.status === 'connecting' ? '正在连接…' : '终端未连接，请通过“终端操作 → 重新连接”恢复会话。')

  return (
    <section
      ref={localContainerRef}
      className={embedded ? 'mounted-terminal-pane mounted-terminal-pane--embedded' : 'terminal-pane panel__view mounted-terminal-pane'}
      hidden={!visible}
      aria-label={`AI 终端 ${terminal.id}`}
    >
      <div className="terminal-pane__meta mounted-terminal-pane__meta">
        <div className="terminal-pane__location">
          <div className="terminal-pane__title-row">
            <span className="mounted-terminal-badge" title="AI 可通过 JSON 中的 terminal 字段直接调度此终端">
              {terminal.id} · AI
            </span>
            <span className="terminal-pane__id" title={terminal.target}>
              {terminal.label}
            </span>
            <span className={`mounted-terminal-status mounted-terminal-status--${terminal.status}`}>
              {MOUNTED_STATUS_LABELS[terminal.status]}
            </span>
            {terminal.running ? <span className="badge">执行中</span> : null}
          </div>
          {editingCwd ? (
            <form className="terminal-pane__cwd-form" onSubmit={event => void submitCwd(event)}>
              <input
                className="terminal-pane__cwd-input"
                type="text"
                value={cwdDraft}
                spellCheck={false}
                autoFocus
                aria-label="终端目录"
                placeholder="工作目录"
                onFocus={event => event.currentTarget.select()}
                onChange={event => setCwdDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    setEditingCwd(false)
                    setCwdDraft(terminal.cwd)
                  }
                }}
                onBlur={event => {
                  if (event.currentTarget.form?.contains(event.relatedTarget as Node | null)) return
                  setEditingCwd(false)
                  setCwdDraft(terminal.cwd)
                }}
              />
            </form>
          ) : (
            <span
              className="terminal-pane__directory terminal-pane__directory--editable"
              title={[terminal.cwd, '双击编辑目录'].filter(Boolean).join('\n')}
              onDoubleClick={() => {
                setCwdDraft(terminal.cwd)
                setEditingCwd(true)
              }}
            >
              {terminal.cwd || '等待确定工作目录…'}
            </span>
          )}
        </div>
        <TerminalActionsMenu
          containerRef={actionsContainerRef ?? localContainerRef}
          visible={visible && actionsVisible}
          mode={terminal.kind}
          tabScoped
          hideClose={terminal.kind !== 'web2term'}
          hideDirectoryPicker
          allowEditDirectory
          connected={connected}
          reconnecting={terminal.status === 'connecting'}
          resetDisabled={busy || terminal.status === 'connecting'}
          closeDisabled={busy || terminal.status === 'closing'}
          closing={terminal.status === 'closing'}
          uploading={false}
          removeDisabled={busy}
          onAction={handleAction}
          onRemove={() => void runAction(() => window.api.removeMountedTerminal(terminal.id))}
        />
      </div>

      {error ? <p className="terminal-actions__error" role="alert">{error}</p> : null}

      {currentExecution ? (
        <CurrentExecutionCard
          record={currentExecution}
          language={terminal.shellKind === 'posix' ? 'shell' : 'powershell'}
          onPreview={onPreviewCommand}
        />
      ) : null}

      {pendingExecutions.length > 0 ? (
        <div className="pending">
          {pendingExecutions.map((record) => (
            <div key={record.messageId} className="pending__item">
              <span className={record.status === 'blocked' ? 'badge badge--warn' : 'badge'}>
                {terminal.id} · {record.kind === 'read_files' ? '待读取' : record.status === 'blocked' ? '需确认' : '待执行'}
              </span>
              <code className="pending__command" title={record.description ? `${record.description}\n\n${record.command}` : record.command}>
                {record.command || '(空命令)'}
              </code>
              <span className="panel__spacer" />
              <button type="button" className="panel__sync" onClick={() => onRunExecution(record.messageId)}>
                {record.kind === 'read_files' ? '读取' : '运行'}
              </button>
              <button type="button" className="panel__sync" onClick={() => onSkipExecution(record.messageId)}>
                跳过
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <TerminalTranscript
        lines={terminal.lines}
        posix={terminal.shellKind === 'posix'}
        visible={visible}
        emptyMessage={emptyMessage}
      />

      <TerminalCommandInput
        history={history}
        historyLines={terminal.lines}
        posix={terminal.shellKind === 'posix'}
        remote={terminal.kind !== 'local'}
        disabled={!connected}
        label={`向 AI 终端 ${terminal.id} 输入命令`}
        placeholder={!connected ? '尚未连接' : '输入或粘贴命令，回车发送，Shift+回车换行'}
        onSubmit={text => void submitInput(text)}
        onInterrupt={() => void runAction(() => window.api.interruptMountedTerminal(terminal.id))}
      />
    </section>
  )
}
