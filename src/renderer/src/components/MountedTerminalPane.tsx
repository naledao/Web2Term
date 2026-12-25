import { useEffect, useMemo, useState } from 'react'
import type { FormEvent, JSX } from 'react'
import type { MountedTerminalSummary } from '@shared/mounted-terminals'
import type { ExecutionRecord } from '@shared/types'
import { terminalCommandHistory } from '../terminal-command-history'
import TerminalTranscript from './TerminalTranscript'
import TerminalCommandInput from './TerminalCommandInput'
import './MountedTerminalPane.css'

const STATUS_LABELS: Record<MountedTerminalSummary['status'], string> = {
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
  error,
  pendingExecutions,
  onRunExecution,
  onSkipExecution,
  onError
}: {
  sessionId: string
  terminal: MountedTerminalSummary
  visible: boolean
  error?: string
  pendingExecutions: ExecutionRecord[]
  onRunExecution(messageId: string): void
  onSkipExecution(messageId: string): void
  onError(message: string): void
}): JSX.Element {
  const [cwdDraft, setCwdDraft] = useState(terminal.cwd)
  const [editingCwd, setEditingCwd] = useState(false)
  const [roleDraft, setRoleDraft] = useState(terminal.role)
  const [editingRole, setEditingRole] = useState(false)
  const [busy, setBusy] = useState(false)
  const history = useMemo(
    () => terminalCommandHistory(sessionId, `mounted:${terminal.id}:${terminal.kind}:${terminal.shellKind}`),
    [sessionId, terminal.id, terminal.kind, terminal.shellKind]
  )

  useEffect(() => {
    if (!editingCwd) setCwdDraft(terminal.cwd)
  }, [terminal.cwd, editingCwd])

  useEffect(() => {
    if (!editingRole) setRoleDraft(terminal.role)
  }, [terminal.role, editingRole])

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

  const submitRole = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const next = roleDraft.trim()
    setEditingRole(false)
    if (next === terminal.role) return
    await runAction(() => window.api.setMountedTerminalRole(terminal.id, next))
  }

  const submitInput = async (command: string): Promise<void> => {
    if (!command.trim()) return
    await runAction(() => window.api.sendMountedTerminalInput(terminal.id, command))
  }

  const emptyMessage = terminal.kind === 'local'
    ? 'AI 可控本机终端已就绪；AI 通过 "terminal": "' + terminal.id + '" 在此处执行命令。'
    : terminal.message || (terminal.status === 'connecting' ? '正在连接…' : '终端未连接，点击“重新连接”恢复会话。')

  return (
    <section className="terminal-pane panel__view mounted-terminal-pane" hidden={!visible} aria-label={`AI 终端 ${terminal.id}`}>
      <div className="terminal-pane__meta mounted-terminal-pane__meta">
        <div className="mounted-terminal-pane__head">
          <span className="mounted-terminal-badge" title="AI 可通过 JSON 中的 terminal 字段直接调度此终端">
            {terminal.id} · AI
          </span>
          <span className="mounted-terminal-pane__label" title={terminal.target}>
            {terminal.label}
          </span>
          <span className={`mounted-terminal-status mounted-terminal-status--${terminal.status}`}>
            {STATUS_LABELS[terminal.status]}
          </span>
          {terminal.running ? <span className="badge">执行中</span> : null}
          <span className="panel__spacer" />
          {terminal.kind !== 'local' ? (
            <button type="button" className="panel__sync" disabled={busy || terminal.status === 'connecting'}
              onClick={() => void runAction(() => window.api.reconnectMountedTerminal(terminal.id))}>
              重新连接
            </button>
          ) : null}
          <button type="button" className="panel__sync" disabled={busy}
            onClick={() => void runAction(() => window.api.interruptMountedTerminal(terminal.id))}>
            中断
          </button>
          <button type="button" className="panel__sync" disabled={busy}
            onClick={() => void runAction(() => window.api.resetMountedTerminal(terminal.id))}>
            重置
          </button>
          {terminal.kind === 'web2term' ? (
            <button type="button" className="panel__sync" disabled={busy}
              onClick={() => void runAction(() => window.api.closeWeb2termMountedTerminal(terminal.id))}>
              关闭设备
            </button>
          ) : null}
          <button type="button" className="panel__sync" disabled={busy}
            title="移除后 AI 将无法继续访问此终端"
            onClick={() => void runAction(() => window.api.removeMountedTerminal(terminal.id))}>
            移除
          </button>
        </div>

        <div className="mounted-terminal-pane__sub">
          {editingRole ? (
            <form className="mounted-terminal-pane__inline-form" onSubmit={event => void submitRole(event)}>
              <input
                type="text"
                value={roleDraft}
                maxLength={64}
                autoFocus
                placeholder="给 AI 看的角色说明，如：后端API"
                onChange={event => setRoleDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    setEditingRole(false)
                    setRoleDraft(terminal.role)
                  }
                }}
                onBlur={event => {
                  if (event.currentTarget.form?.contains(event.relatedTarget as Node | null)) return
                  setEditingRole(false)
                  setRoleDraft(terminal.role)
                }}
              />
              <button type="submit" className="panel__sync" onMouseDown={event => event.preventDefault()}>保存</button>
            </form>
          ) : (
            <button type="button" className="mounted-terminal-pane__chip"
              title="点击编辑发送给 AI 的角色说明（与 SSH 主机昵称相互独立，不泄露主机名和地址）"
              onClick={() => setEditingRole(true)}>
              角色：{terminal.role || '未设置（点击备注）'}
            </button>
          )}

          {editingCwd ? (
            <form className="mounted-terminal-pane__inline-form mounted-terminal-pane__cwd-form" onSubmit={event => void submitCwd(event)}>
              <input
                type="text"
                value={cwdDraft}
                autoFocus
                placeholder="工作目录"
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
              <button type="submit" className="panel__sync" onMouseDown={event => event.preventDefault()}>切换</button>
            </form>
          ) : (
            <button type="button" className="mounted-terminal-pane__chip mounted-terminal-pane__cwd"
              title={terminal.cwd || '点击切换目录'}
              onClick={() => setEditingCwd(true)}>
              目录：{terminal.cwd || '未知'}
            </button>
          )}
        </div>
      </div>

      {error ? <p className="terminal-actions__error" role="alert">{error}</p> : null}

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
        disabled={terminal.kind !== 'local' && terminal.status !== 'connected' && terminal.status !== 'ready'}
        label={`向 AI 终端 ${terminal.id} 输入命令`}
        placeholder={terminal.kind === 'ssh' ? '向此 SSH 终端发送命令…' : '向此 AI 终端发送命令…'}
        onSubmit={text => void submitInput(text)}
        onInterrupt={() => void runAction(() => window.api.interruptMountedTerminal(terminal.id))}
      />
    </section>
  )
}
