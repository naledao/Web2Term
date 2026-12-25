import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, JSX, RefObject } from 'react'
import type { MountedTerminalSummary, MountedTerminalsState } from '@shared/mounted-terminals'
import type { ExecutionRecord, TerminalLine, TerminalState } from '@shared/types'
import { terminalCommandHistory } from '../terminal-command-history'
import type { TerminalCommandHistory } from '../terminal-command-history'
import CurrentExecutionCard, { canRetryFiles, executionLabel } from './CurrentExecutionCard'
import type { CommandPreviewTarget } from './CurrentExecutionCard'
import SshTerminalLocation from './SshTerminalLocation'
import TerminalActionsMenu from './TerminalActionsMenu'
import type { TerminalActionId } from './TerminalActionsMenu'
import TerminalCommandInput from './TerminalCommandInput'
import TerminalTranscript from './TerminalTranscript'
import './AiTerminalPane.css'

export const MOUNTED_STATUS_LABELS: Record<MountedTerminalSummary['status'], string> = {
  connecting: '连接中',
  connected: '已连接',
  ready: '已就绪',
  closing: '断开中',
  disconnected: '未连接',
  error: '连接错误'
}

export interface AiTerminalHeaderDisplay {
  title: string
  titleTooltip?: string
  emptyMessage: string
  inputPlaceholder: string
}

export function formatAiTerminalDisplay(options: {
  mode: 'local' | 'ssh' | 'web2term'
  connected: boolean
  reconnecting?: boolean
  label?: string
  shellLabel?: string
  target?: string
  message?: string
  transport?: TerminalState['transport']
}): AiTerminalHeaderDisplay {
  const { mode, connected, reconnecting = false, label, shellLabel, target, message, transport } = options
  if (mode === 'ssh') {
    return {
      title: label || 'SSH',
      titleTooltip: target || undefined,
      emptyMessage: message || (connected
        ? '还没有输出。在下面直接输入命令，或让模型在这里执行。'
        : reconnecting
          ? '正在连接…'
          : '终端未连接，请通过“终端操作 → 重新连接”恢复会话。'),
      inputPlaceholder: connected ? '输入或粘贴命令，回车发送，Shift+回车换行' : '尚未连接'
    }
  }
  if (mode === 'web2term') {
    const deviceName = transport?.deviceName || label || '设备'
    const tooltip = [
      transport?.deviceId,
      transport?.message || message,
      transport?.logPath && '日志：' + transport.logPath
    ].filter(Boolean).join('\n') || undefined
    return {
      title: 'web2term · ' + deviceName,
      titleTooltip: tooltip,
      emptyMessage: transport?.message || message || '正在连接设备…',
      inputPlaceholder: !connected
        ? (transport?.message || message || '正在连接设备…')
        : '输入或粘贴命令，回车执行，Shift+回车换行'
    }
  }
  return {
    title: '本机' + (shellLabel ? ' · ' + shellLabel : ''),
    titleTooltip: undefined,
    emptyMessage: '还没有输出。在下面直接输入命令，或让模型在这里执行。',
    inputPlaceholder: '输入或粘贴命令，回车执行，Shift+回车换行'
  }
}

export interface AiTerminalPaneProps {
  terminalId: string
  isPrimary: boolean
  showTerminalBadge: boolean
  mode: 'local' | 'ssh' | 'web2term'
  title: string
  titleTooltip?: string
  status?: MountedTerminalSummary['status']
  running?: boolean
  cwd: string
  ptyCwd?: string
  message?: string
  connected: boolean
  reconnecting: boolean
  closing?: boolean
  resetDisabled: boolean
  closeDisabled: boolean
  uploading?: boolean
  removeDisabled?: boolean
  posix: boolean
  remote: boolean
  /** Whether this terminal tab is selected in the AI terminal switcher (controls `hidden`). */
  active: boolean
  /** Whether the terminal pane is currently visible on screen (scrolls transcript & manages popovers). */
  visible: boolean
  actionsVisible: boolean
  panelId?: string
  labelledBy?: string
  actionsContainerRef?: RefObject<HTMLElement | null>
  actionsTriggerRef?: RefObject<HTMLButtonElement | null>
  error?: string
  useSshDirectoryPicker?: boolean
  hideDirectoryPicker?: boolean
  allowEditDirectory?: boolean
  directoryEditable?: boolean
  hideClose?: boolean
  showCommandInput?: boolean
  sendDelaySeconds?: number
  lines?: readonly TerminalLine[]
  emptyMessage: string
  inputLabel: string
  inputPlaceholder: string
  commandHistory: TerminalCommandHistory
  currentExecution: ExecutionRecord | null
  pendingExecutions: readonly ExecutionRecord[]
  onPreviewCommand: (preview: CommandPreviewTarget) => void
  onRunExecution: (messageId: string) => void
  onSkipExecution: (messageId: string) => void
  onChangeCwd: (path: string) => void | Promise<void>
  onSubmitCommand: (text: string) => void | Promise<void>
  onInterrupt: () => void | Promise<void>
  onAction: (action: TerminalActionId) => void
  onRemove?: () => void
  onSendDelayChange?: (seconds: number) => Promise<void>
}

/**
 * Unified AI terminal pane rendered for both the primary terminal (`t1`)
 * and every additional mounted AI terminal (`t2`, `t3`, ...).
 */
export default function AiTerminalPane({
  terminalId,
  isPrimary,
  showTerminalBadge,
  mode,
  title,
  titleTooltip,
  status,
  running = false,
  cwd,
  ptyCwd,
  message,
  connected,
  reconnecting,
  closing = false,
  resetDisabled,
  closeDisabled,
  uploading = false,
  removeDisabled = false,
  posix,
  remote,
  active,
  visible,
  actionsVisible,
  panelId,
  labelledBy,
  actionsContainerRef,
  actionsTriggerRef,
  error,
  useSshDirectoryPicker = false,
  hideDirectoryPicker = false,
  allowEditDirectory = false,
  directoryEditable,
  hideClose = false,
  showCommandInput = true,
  sendDelaySeconds,
  lines,
  emptyMessage,
  inputLabel,
  inputPlaceholder,
  commandHistory,
  currentExecution,
  pendingExecutions,
  onPreviewCommand,
  onRunExecution,
  onSkipExecution,
  onChangeCwd,
  onSubmitCommand,
  onInterrupt,
  onAction,
  onRemove,
  onSendDelayChange
}: AiTerminalPaneProps): JSX.Element {
  const localContainerRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)
  const [cwdDraft, setCwdDraft] = useState<string | null>(null)
  const [sshCwdEditing, setSshCwdEditing] = useState(false)
  const canEditDirectory = directoryEditable ?? (mode === 'local' || connected)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!active || !visible || !actionsVisible || !connected || mode !== 'ssh' || !useSshDirectoryPicker) {
      setSshCwdEditing(false)
    }
  }, [active, visible, actionsVisible, connected, mode, useSshDirectoryPicker, terminalId])

  useEffect(() => {
    if (!active || !visible || !actionsVisible || !canEditDirectory || (mode === 'ssh' && useSshDirectoryPicker)) {
      setCwdDraft(null)
    }
  }, [active, visible, actionsVisible, canEditDirectory, mode, useSshDirectoryPicker, terminalId])

  useEffect(() => {
    setCwdDraft(null)
    setSshCwdEditing(false)
  }, [terminalId])

  const submitCwd = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const target = (cwdDraft ?? '').trim()
    // Close before awaiting so the input's blur handler cannot race with submit.
    setCwdDraft(null)
    if (target === '' || target === cwd) return
    void onChangeCwd(target)
  }

  const pickLocalDirectory = async (): Promise<void> => {
    try {
      const chosen = await window.api.selectDirectory()
      if (!chosen || !mountedRef.current) return
      await onChangeCwd(chosen)
    } catch {
      /* leave the current directory untouched when selection fails */
    }
  }

  const handleMenuAction = (action: TerminalActionId): void => {
    if (action === 'directory') {
      if (mode === 'ssh' && useSshDirectoryPicker) {
        if (!canEditDirectory) return
        setSshCwdEditing(true)
      } else if (mode === 'local') {
        void pickLocalDirectory()
      } else {
        if (!canEditDirectory) return
        setCwdDraft(cwd)
      }
      return
    }
    if (action === 'edit-directory') {
      if (!canEditDirectory) return
      setCwdDraft(cwd)
      return
    }
    onAction(action)
  }

  const terminalBadge = showTerminalBadge ? (
    <span
      className="mounted-terminal-badge"
      title={isPrimary ? '当前对话的主终端 t1' : 'AI 可通过 JSON 中的 terminal 字段直接调度此终端'}
    >
      {terminalId} · AI
    </span>
  ) : null

  const statusTrailing = showTerminalBadge && status ? (
    <>
      <span className={`mounted-terminal-status mounted-terminal-status--${status}`}>
        {MOUNTED_STATUS_LABELS[status]}
      </span>
      {running ? <span className="badge">执行中</span> : null}
    </>
  ) : null

  const ptyHint = mode === 'ssh' && ptyCwd && ptyCwd !== cwd ? '手动交互终端目录：' + ptyCwd : ''
  const directoryText = mode === 'ssh' && !connected
    ? (message || '尚未连接')
    : (cwd || '等待确定工作目录…')
  const directoryTooltip = mode === 'ssh'
    ? (connected ? [cwd, ptyHint, canEditDirectory ? '双击编辑目录' : ''].filter(Boolean).join('\n') : message)
    : [cwd, canEditDirectory ? '双击编辑目录' : ''].filter(Boolean).join('\n')

  const titleEl = <span className="terminal-pane__id" title={titleTooltip}>{title}</span>

  return (
    <div
      ref={localContainerRef}
      id={showTerminalBadge ? panelId : undefined}
      className="ai-terminal-body"
      data-terminal-id={terminalId}
      data-terminal-secondary={!isPrimary || undefined}
      role={showTerminalBadge ? 'tabpanel' : undefined}
      aria-labelledby={showTerminalBadge ? labelledBy : undefined}
      aria-label={showTerminalBadge && !labelledBy ? `AI 终端 ${terminalId}` : undefined}
      hidden={!active}
    >
      <div className="terminal-pane__meta">
        <div className="terminal-pane__location">
          {mode === 'ssh' && useSshDirectoryPicker ? (
            <SshTerminalLocation
              name={title}
              target={titleTooltip}
              cwd={cwd}
              ptyCwd={ptyCwd}
              message={message}
              connected={connected}
              canEdit={connected}
              editing={sshCwdEditing}
              badge={terminalBadge}
              trailing={statusTrailing}
              onEdit={setSshCwdEditing}
              onPick={(path) => void onChangeCwd(path)}
            />
          ) : (
            <>
              {terminalBadge || statusTrailing ? (
                <div className="terminal-pane__title-row">
                  {terminalBadge}
                  {titleEl}
                  {statusTrailing}
                </div>
              ) : titleEl}
              {cwdDraft !== null ? (
                <form className="terminal-pane__cwd-form" onSubmit={submitCwd}>
                  <input
                    className="terminal-pane__cwd-input"
                    value={cwdDraft}
                    spellCheck={false}
                    autoFocus
                    aria-label="终端目录"
                    placeholder="工作目录"
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => setCwdDraft(event.target.value)}
                    onBlur={(event) => {
                      if (event.currentTarget.form?.contains(event.relatedTarget as Node | null)) return
                      setCwdDraft(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setCwdDraft(null)
                    }}
                  />
                </form>
              ) : (
                <span
                  className={canEditDirectory ? 'terminal-pane__directory terminal-pane__directory--editable' : 'terminal-pane__directory'}
                  title={directoryTooltip || undefined}
                  onDoubleClick={() => {
                    if (canEditDirectory) setCwdDraft(cwd)
                  }}
                >
                  {directoryText}
                </span>
              )}
            </>
          )}
        </div>
        <TerminalActionsMenu
          containerRef={actionsContainerRef ?? localContainerRef}
          triggerRef={actionsTriggerRef}
          visible={visible && actionsVisible}
          mode={mode}
          tabScoped={!isPrimary}
          hideClose={hideClose}
          hideDirectoryPicker={hideDirectoryPicker}
          allowEditDirectory={allowEditDirectory}
          connected={mode === 'web2term' ? canEditDirectory : connected}
          reconnecting={reconnecting}
          resetDisabled={resetDisabled}
          closeDisabled={closeDisabled}
          closing={closing}
          uploading={uploading}
          removeDisabled={removeDisabled}
          sendDelaySeconds={sendDelaySeconds}
          onAction={handleMenuAction}
          onRemove={onRemove}
          onSendDelayChange={onSendDelayChange}
        />
      </div>

      {error ? <p className="terminal-actions__error" role="alert">{error}</p> : null}

      {currentExecution ? (
        <CurrentExecutionCard
          record={currentExecution}
          language={posix ? 'shell' : 'powershell'}
          onPreview={onPreviewCommand}
        />
      ) : null}

      {pendingExecutions.length > 0 ? (
        <div className="pending">
          {pendingExecutions.map((record) => (
            <div key={record.messageId} className="pending__item">
              <span className={record.status === 'blocked' ? 'badge badge--warn' : 'badge'}>
                {executionLabel(record)}
              </span>
              {record.targetLabel ? (
                <span className="mounted-terminal-badge" title={`执行目标：${record.targetLabel}`}>
                  {record.targetLabel}
                </span>
              ) : null}
              <code
                className="pending__command"
                title={
                  record.description
                    ? `${record.description}\n\n${record.command}`
                    : record.command
                }
              >
                {record.command || '(空命令)'}
              </code>
              <span className="panel__spacer" />
              <button
                type="button"
                className="panel__sync"
                onClick={() => onRunExecution(record.messageId)}
              >
                {canRetryFiles(record) ? '重试回传' : record.kind === 'read_files' ? '读取' : '运行'}
              </button>
              <button
                type="button"
                className="panel__sync"
                onClick={() => onSkipExecution(record.messageId)}
              >
                跳过
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <TerminalTranscript
        lines={lines}
        posix={posix}
        visible={visible}
        emptyMessage={emptyMessage}
      />

      {showCommandInput ? (
        <TerminalCommandInput
          history={commandHistory}
          historyLines={lines}
          posix={posix}
          remote={remote}
          disabled={mode === 'local' ? false : !connected}
          label={inputLabel}
          placeholder={inputPlaceholder}
          onSubmit={(text) => void onSubmitCommand(text)}
          onInterrupt={() => void onInterrupt()}
        />
      ) : null}
    </div>
  )
}

function formatIpcError(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : '操作失败。'
}

/**
 * Data & IPC adapter binding a mounted extra AI terminal (`t2+`) to `AiTerminalPane`.
 * Renders zero extra UI of its own so mounted terminals always share the exact same
 * frontend presentation as the primary terminal.
 */
export function MountedAiTerminalPane({
  sessionId,
  terminal,
  active,
  visible,
  panelId,
  labelledBy,
  actionsContainerRef,
  actionsVisible,
  error,
  currentExecution,
  pendingExecutions,
  onPreviewCommand,
  onRunExecution,
  onSkipExecution,
  onMountedTerminalsChanged
}: {
  sessionId: string
  terminal: MountedTerminalSummary
  active: boolean
  visible: boolean
  panelId?: string
  labelledBy?: string
  actionsContainerRef?: RefObject<HTMLElement | null>
  actionsVisible: boolean
  error?: string
  currentExecution: ExecutionRecord | null
  pendingExecutions: readonly ExecutionRecord[]
  onPreviewCommand: (preview: CommandPreviewTarget) => void
  onRunExecution: (messageId: string) => void
  onSkipExecution: (messageId: string) => void
  onMountedTerminalsChanged?: (state: MountedTerminalsState) => void
}): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const mountedRef = useRef(true)
  const history = useMemo(
    () => terminalCommandHistory(sessionId, `mounted:${terminal.id}:${terminal.kind}:${terminal.shellKind}`),
    [sessionId, terminal.id, terminal.kind, terminal.shellKind]
  )

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const runLifecycleAction = async (fn: () => Promise<MountedTerminalsState | void>): Promise<void> => {
    if (busy) return
    setActionError('')
    setBusy(true)
    try {
      const next = await fn()
      if (mountedRef.current && next) onMountedTerminalsChanged?.(next)
    } catch (err) {
      if (mountedRef.current) setActionError(formatIpcError(err))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const runDirectAction = async (fn: () => Promise<MountedTerminalsState | void>): Promise<void> => {
    setActionError('')
    try {
      const next = await fn()
      if (mountedRef.current && next) onMountedTerminalsChanged?.(next)
    } catch (err) {
      if (mountedRef.current) setActionError(formatIpcError(err))
    }
  }

  const handleSendDelayChange = useCallback(async (seconds: number): Promise<void> => {
    const next = await window.api.setMountedTerminalSendDelay(terminal.id, seconds)
    if (!next.terminals.some(item => item.id === terminal.id)) {
      throw new Error('保存失败，当前终端不可用。')
    }
    if (mountedRef.current) onMountedTerminalsChanged?.(next)
  }, [terminal.id, onMountedTerminalsChanged])

  const connected = terminal.kind === 'local'
    ? true
    : terminal.kind === 'ssh'
      ? terminal.status === 'connected'
      : terminal.alive
  const reconnecting = terminal.status === 'connecting'
  const closing = terminal.kind === 'web2term' && terminal.status === 'closing'
  const resetDisabled = busy || (terminal.kind === 'web2term'
    ? terminal.status === 'connecting' || terminal.status === 'closing'
    : terminal.kind === 'ssh' && terminal.status === 'connecting')
  const closeDisabled = busy || (terminal.kind === 'web2term'
    && (!terminal.transport?.canClose || terminal.status === 'closing'))
  const posix = terminal.kind === 'ssh' || terminal.shellKind === 'posix'
  const remote = terminal.kind !== 'local'

  const display = formatAiTerminalDisplay({
    mode: terminal.kind,
    connected,
    reconnecting,
    label: terminal.kind === 'ssh' ? (terminal.ssh?.name || terminal.label) : terminal.label,
    shellLabel: terminal.shellLabel,
    target: terminal.ssh?.target || terminal.target,
    message: terminal.message,
    transport: terminal.transport
  })

  const handleAction = (action: TerminalActionId): void => {
    if (action === 'interrupt') {
      void runDirectAction(() => window.api.interruptMountedTerminal(terminal.id))
    } else if (action === 'reconnect') {
      void runLifecycleAction(() => window.api.reconnectMountedTerminal(terminal.id))
    } else if (action === 'reset') {
      void runLifecycleAction(() => window.api.resetMountedTerminal(terminal.id))
    } else if (action === 'close' && terminal.kind === 'web2term') {
      void runLifecycleAction(() => window.api.closeWeb2termMountedTerminal(terminal.id))
    }
  }

  return (
    <AiTerminalPane
      terminalId={terminal.id}
      isPrimary={false}
      showTerminalBadge
      mode={terminal.kind}
      title={display.title}
      titleTooltip={display.titleTooltip}
      status={terminal.status}
      running={terminal.running}
      cwd={terminal.cwd}
      ptyCwd={terminal.ssh?.ptyCwd}
      message={terminal.message}
      connected={connected}
      reconnecting={reconnecting}
      closing={closing}
      resetDisabled={resetDisabled}
      closeDisabled={closeDisabled}
      removeDisabled={busy}
      posix={posix}
      remote={remote}
      active={active}
      visible={visible}
      panelId={panelId}
      labelledBy={labelledBy}
      actionsVisible={actionsVisible}
      actionsContainerRef={actionsContainerRef}
      error={actionError || error}
      hideClose={terminal.kind !== 'web2term'}
      hideDirectoryPicker={terminal.kind === 'ssh'}
      allowEditDirectory={terminal.kind === 'ssh'}
      sendDelaySeconds={terminal.sendDelaySeconds}
      lines={terminal.lines}
      emptyMessage={display.emptyMessage}
      inputLabel={`向 AI 终端 ${terminal.id} 输入命令`}
      inputPlaceholder={display.inputPlaceholder}
      commandHistory={history}
      currentExecution={currentExecution}
      pendingExecutions={pendingExecutions}
      onPreviewCommand={onPreviewCommand}
      onRunExecution={onRunExecution}
      onSkipExecution={onSkipExecution}
      onChangeCwd={(path) => void runDirectAction(() => window.api.setMountedTerminalCwd(terminal.id, path))}
      onSubmitCommand={(text) => {
        if (terminal.kind !== 'ssh' && !text.trim()) return
        void runDirectAction(() => window.api.sendMountedTerminalInput(terminal.id, text))
      }}
      onInterrupt={() => void runDirectAction(() => window.api.interruptMountedTerminal(terminal.id))}
      onAction={handleAction}
      onRemove={() => void runLifecycleAction(() => window.api.removeMountedTerminal(terminal.id))}
      onSendDelayChange={handleSendDelayChange}
    />
  )
}
