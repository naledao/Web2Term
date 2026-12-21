import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { formatTaskDuration } from '@shared/background-tasks'
import type { BackgroundTask, BackgroundTasksState, BackgroundTaskStatus } from '@shared/background-tasks'
import ConfirmDialog from './ConfirmDialog'
import './BackgroundTasksPane.css'

const STATUS_LABELS: Record<BackgroundTaskStatus, string> = {
  checking: '读取中', running: '运行中', completed: '已完成', failed: '失败', exited: '已结束', stopped: '已停止', unknown: '状态未知'
}
const LONG_RUNNING_NOTICE_MS = 6 * 60 * 60 * 1000
const STALE_OUTPUT_NOTICE_MS = 30 * 60 * 1000

function taskAttentionNotice(task: BackgroundTask, now: number): string | null {
  if (task.status !== 'running' || task.stopRequestedAt !== undefined || task.backgroundOptions?.kind === 'service') return null
  const lastOutputAt = task.lastOutputChangedAt ?? task.createdAt
  if (Number.isFinite(lastOutputAt) && now - lastOutputAt >= STALE_OUTPUT_NOTICE_MS) {
    return `已超过 ${formatTaskDuration(now - lastOutputAt)} 未产生新输出；如已卡住或无需继续运行，可核对日志后点「停止」。`
  }
  if (Number.isFinite(task.createdAt) && now - task.createdAt >= LONG_RUNNING_NOTICE_MS) {
    return `已运行 ${formatTaskDuration(now - task.createdAt)}；如无需继续运行，可核对日志后点「停止」。`
  }
  return null
}

const finished = (task: BackgroundTask): boolean => ['completed', 'failed', 'exited', 'stopped'].includes(task.status)
const timeLabel = (time: number): string => new Date(time).toLocaleString()
function taskStatusLabel(task: BackgroundTask): string {
  if (task.backgroundOptions?.kind === 'service' && task.status === 'completed') return '已结束'
  if (finished(task) || task.status !== 'running' || task.backgroundOptions?.kind !== 'service') return STATUS_LABELS[task.status]
  return task.startup?.state === 'ready' ? '已就绪 · 运行中' : task.startup?.state === 'timeout' ? '就绪未确认' : '启动中'
}

export default function BackgroundTasksPane({ sessionId, visible }: { sessionId: string; visible: boolean }): JSX.Element {
  const [state, setState] = useState<BackgroundTasksState | null>(null)
  const [loadError, setLoadError] = useState('')
  const [reload, setReload] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [showFinished, setShowFinished] = useState(false)
  const [selectedLog, setSelectedLog] = useState<'stdout' | 'stderr'>('stdout')
  const [followOutput, setFollowOutput] = useState(true)
  const [stoppingIds, setStoppingIds] = useState<Set<string>>(new Set())
  const [stopErrors, setStopErrors] = useState<Record<string, string>>({})
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set())
  const [deleteErrors, setDeleteErrors] = useState<Record<string, string>>({})
  const [pendingDelete, setPendingDelete] = useState<{ task: BackgroundTask; anchor: HTMLButtonElement | null } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const stopLocks = useRef(new Set<string>())
  const deleteLocks = useRef(new Set<string>())
  const stopScope = useRef({ active: true })
  const sectionRef = useRef<HTMLElement>(null)
  const outputRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const scope = { active: true }
    stopScope.current = scope
    setState(null)
    setSelectedId(null)
    setStoppingIds(new Set())
    setStopErrors({})
    setDeletingIds(new Set())
    setDeleteErrors({})
    setPendingDelete(null)
    return () => { scope.active = false }
  }, [sessionId])

  useEffect(() => {
    let cancelled = false
    let revision = 0
    setLoadError('')
    const off = window.api.onBackgroundTasksChanged((next, ownerId) => {
      if (ownerId !== sessionId || cancelled) return
      revision += 1
      setState(next)
      setLoadError('')
    })
    void window.api.getBackgroundTasks(sessionId).then(next => {
      if (!cancelled && revision === 0) setState(next)
    }).catch(() => {
      if (!cancelled && revision === 0) setLoadError('后台任务读取失败，请重试。')
    })
    return () => { cancelled = true; off() }
  }, [sessionId, reload])

  const tasks = useMemo(() => [...(state?.tasks ?? [])].sort((a, b) => b.createdAt - a.createdAt), [state])
  const selected = tasks.find(task => task.id === selectedId)
  const running = tasks.filter(task => !finished(task))
  const ended = tasks.filter(finished)
  const starting = running.filter(task => task.backgroundOptions?.kind === 'service' && task.startup?.state === 'starting')
  const output = selectedLog === 'stderr' ? selected?.errorOutput : selected?.output
  const truncated = selectedLog === 'stderr' ? selected?.errorOutputTruncated : selected?.outputTruncated
  const selectedAttention = selected ? taskAttentionNotice(selected, now) : null

  useEffect(() => {
    if (!visible) {
      setPendingDelete(null)
      return
    }
    if (pendingDelete && !tasks.some(task => task.id === pendingDelete.task.id)) setPendingDelete(null)
  }, [visible, tasks, pendingDelete])

  useEffect(() => {
    if (!visible || !running.length) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [visible, running.length])

  useEffect(() => {
    if (visible && followOutput && outputRef.current) outputRef.current.scrollTop = outputRef.current.scrollHeight
  }, [visible, followOutput, selectedId, selectedLog, output])

  const openTask = (task: BackgroundTask): void => {
    setSelectedId(task.id)
    setSelectedLog('stdout')
    setFollowOutput(true)
  }

  const stopTask = async (task: BackgroundTask): Promise<void> => {
    if (finished(task) || task.stopRequestedAt !== undefined || stopLocks.current.has(task.id)) return
    const scope = stopScope.current
    stopLocks.current.add(task.id)
    setStoppingIds(ids => new Set(ids).add(task.id))
    setStopErrors(errors => { const next = { ...errors }; delete next[task.id]; return next })
    try {
      const result = await window.api.stopBackgroundTask(sessionId, task.id)
      if (scope.active && !result.ok) setStopErrors(errors => ({ ...errors, [task.id]: result.message }))
    } catch {
      if (scope.active) setStopErrors(errors => ({ ...errors, [task.id]: '停止结果尚未确认，请查看任务状态后重试。' }))
    } finally {
      stopLocks.current.delete(task.id)
      if (scope.active) setStoppingIds(ids => { const next = new Set(ids); next.delete(task.id); return next })
    }
  }

  const deleteTask = async (task: BackgroundTask): Promise<void> => {
    if (deleteLocks.current.has(task.id)) return
    const scope = stopScope.current
    deleteLocks.current.add(task.id)
    setDeletingIds(ids => new Set(ids).add(task.id))
    setDeleteErrors(errors => { const next = { ...errors }; delete next[task.id]; return next })
    setStopErrors(errors => { const next = { ...errors }; delete next[task.id]; return next })
    try {
      const result = await window.api.deleteBackgroundTask(sessionId, task.id)
      if (!scope.active) return
      if (result.ok) {
        setPendingDelete(current => current?.task.id === task.id ? null : current)
        setSelectedId(current => current === task.id ? null : current)
      } else {
        setPendingDelete(null)
        setDeleteErrors(errors => ({ ...errors, [task.id]: result.message }))
      }
    } catch {
      if (scope.active) {
        setPendingDelete(null)
        setDeleteErrors(errors => ({ ...errors, [task.id]: '删除失败，请重试。' }))
      }
    } finally {
      deleteLocks.current.delete(task.id)
      if (scope.active) setDeletingIds(ids => { const next = new Set(ids); next.delete(task.id); return next })
    }
  }

  const requestDeleteTask = (task: BackgroundTask, anchor: HTMLButtonElement | null): void => {
    if (deleteLocks.current.has(task.id)) return
    if (finished(task)) {
      void deleteTask(task)
      return
    }
    setPendingDelete({ task, anchor })
  }

  return <section ref={sectionRef} className="background-tasks panel__view" hidden={!visible} aria-label="后台任务">
    <div className="background-tasks__heading">
      {selected ? <button type="button" className="background-tasks__button" onClick={() => setSelectedId(null)}>‹ 任务列表</button> : <strong>后台任务</strong>}
      <span className="background-tasks__count">{starting.length > 0 ? `${starting.length} 个启动中 · ` : ''}{running.length - starting.length} 个运行中 · {ended.length} 个已结束</span>
    </div>
    {loadError ? <div className="background-tasks__notice" role="alert">{loadError} <button type="button" className="background-tasks__button" onClick={() => setReload(value => value + 1)}>重试</button></div> : null}
    {selected ? <>
      <div className="background-tasks__detail">
        <div className="background-tasks__title"><strong>{selected.name}</strong><span className="background-tasks__status" data-status={selected.status} data-startup={selected.startup?.state}>{taskStatusLabel(selected)}</span></div>
        <div className="background-tasks__meta">PID {selected.pid} · {selected.targetLabel}{!finished(selected) && Number.isFinite(selected.createdAt) ? ` · 已运行 ${formatTaskDuration(now - selected.createdAt)}` : ''}{selected.exitCode !== null ? ` · 退出码 ${selected.exitCode}` : ''}</div>
        <div className="background-tasks__detail-actions">
          <StopTaskButton task={selected} pending={stoppingIds.has(selected.id)} onStop={stopTask} />
          <DeleteTaskButton task={selected} pending={deletingIds.has(selected.id)} onDelete={requestDeleteTask} />
        </div>
        <details className="background-tasks__info">
          <summary>任务信息与日志路径</summary>
          <dl>
            <dt>启动时间</dt><dd>{timeLabel(selected.createdAt)}</dd>
            <dt>最近读取</dt><dd>{selected.checkedAt === null ? '尚未读取' : timeLabel(selected.checkedAt)}</dd>
            <dt>最近输出变化</dt><dd>{selected.lastOutputChangedAt ? timeLabel(selected.lastOutputChangedAt) : '暂未产生输出'}</dd>
            {selected.backgroundOptions?.kind === 'service' ? <><dt>就绪等待上限</dt><dd>{selected.backgroundOptions.readiness?.timeout_seconds ?? 120} 秒，仅用于启动确认；服务运行不限时。</dd></> : null}
            {selected.startup?.url ? <><dt>服务地址</dt><dd>{selected.startup.url}</dd></> : null}
            {selected.startup?.evidence ? <><dt>启动确认依据</dt><dd>{selected.startup.evidence}</dd></> : null}
            <dt>{selected.stderrPath ? '标准输出' : '输出日志'}</dt><dd>{selected.logPath}</dd>
            {selected.stderrPath ? <><dt>错误输出</dt><dd>{selected.stderrPath}</dd></> : null}
            {selected.exitCodePath ? <><dt>退出码文件</dt><dd>{selected.exitCodePath}</dd></> : null}
            <dt>启动命令</dt><dd><pre>{selected.command}</pre></dd>
          </dl>
        </details>
      </div>
      {stopErrors[selected.id] ? <p className="background-tasks__stop-error" role="alert">{stopErrors[selected.id]}</p> : null}
      {deleteErrors[selected.id] ? <p className="background-tasks__stop-error" role="alert">{deleteErrors[selected.id]}</p> : null}
      {selectedAttention ? <p className="background-tasks__attention" role="status">{selectedAttention}</p> : null}
      {selected.message ? <p className="background-tasks__notice" role="status">{selected.message}</p> : null}
      {selected.creationDeliveryMessage ? <p className="background-tasks__notice" role="status">{selected.creationDeliveryMessage}</p> : null}
      {selected.readinessDeliveryMessage ? <p className="background-tasks__notice" role="status">{selected.readinessDeliveryMessage}</p> : null}
      {selected.timeoutDeliveryMessage && selected.startup?.state !== 'ready' ? <p className="background-tasks__notice" role="status">{selected.timeoutDeliveryMessage}</p> : null}
      {selected.deliveryMessage ? <p className="background-tasks__notice" role="status">{selected.deliveryMessage}</p> : null}
      <div className="background-tasks__log-tools" role="group" aria-label="日志视图">
        <button type="button" className="background-tasks__button" aria-pressed={selectedLog === 'stdout'} onClick={() => { setSelectedLog('stdout'); setFollowOutput(true) }}>{selected.stderrPath ? '标准输出' : '输出'}</button>
        {selected.stderrPath ? <button type="button" className="background-tasks__button" aria-pressed={selectedLog === 'stderr'} onClick={() => { setSelectedLog('stderr'); setFollowOutput(true) }}>错误输出</button> : null}
        <button type="button" className="background-tasks__button background-tasks__follow" aria-pressed={followOutput} onClick={() => setFollowOutput(value => !value)}>跟随输出</button>
      </div>
      {truncated ? <p className="background-tasks__notice">当前显示日志末尾 64 KiB，完整输出保留在上方日志文件中。</p> : null}
      <div ref={outputRef} className="background-tasks__output" tabIndex={0} aria-label={selectedLog === 'stderr' ? '后台错误输出' : '后台任务输出'} onScroll={event => {
        const element = event.currentTarget
        if (element.scrollHeight - element.clientHeight - element.scrollTop > 48) setFollowOutput(false)
      }}>
        {output ? <pre className="line">{output}</pre> : <p className="background-tasks__empty">{selected.status === 'checking' ? '正在读取输出…' : '暂时没有输出。'}</p>}
      </div>
    </> : <div className="background-tasks__list">
      {state === null && !loadError ? <p className="background-tasks__empty">正在读取后台任务…</p> : null}
      {running.map(task => <TaskRow key={task.id} task={task} now={now} onOpen={openTask} onStop={stopTask} onDelete={requestDeleteTask} pending={stoppingIds.has(task.id)} deleting={deletingIds.has(task.id)} error={stopErrors[task.id] || deleteErrors[task.id]} />)}
      {ended.length > 0 ? <>
        <button type="button" className="background-tasks__history" aria-expanded={showFinished} onClick={() => setShowFinished(value => !value)}>{showFinished ? '收起' : '查看'}已结束任务（{ended.length}）</button>
        {showFinished ? ended.map(task => <TaskRow key={task.id} task={task} now={now} onOpen={openTask} onStop={stopTask} onDelete={requestDeleteTask} pending={false} deleting={deletingIds.has(task.id)} error={deleteErrors[task.id]} />) : null}
      </> : null}
    </div>}
    <ConfirmDialog
      open={pendingDelete !== null}
      title="删除后台任务记录？"
      description="仅从列表中删除并停止监控与自动回传，不会向设备发送任何命令；原进程和日志文件会保留。"
      confirmLabel="删除记录"
      cancelLabel="取消"
      danger
      busy={pendingDelete !== null && deletingIds.has(pendingDelete.task.id)}
      anchor={pendingDelete?.anchor ?? null}
      containerRef={sectionRef}
      items={pendingDelete ? [
        { icon: null, label: '任务', value: pendingDelete.task.name },
        { icon: null, label: 'PID', value: String(pendingDelete.task.pid) },
        { icon: null, label: '目标', value: pendingDelete.task.targetLabel }
      ] : []}
      onConfirm={() => { if (pendingDelete) void deleteTask(pendingDelete.task) }}
      onCancel={() => { if (!pendingDelete || !deletingIds.has(pendingDelete.task.id)) setPendingDelete(null) }}
    />
  </section>
}

function TaskRow({ task, now, onOpen, onStop, onDelete, pending, deleting, error }: {
  task: BackgroundTask; now: number; onOpen: (task: BackgroundTask) => void; onStop: (task: BackgroundTask) => void
  onDelete: (task: BackgroundTask, anchor: HTMLButtonElement | null) => void; pending: boolean; deleting: boolean; error?: string
}): JSX.Element {
  const attention = taskAttentionNotice(task, now)
  return <article className="background-tasks__task">
    <button type="button" className="background-tasks__task-open" onClick={() => onOpen(task)} aria-label={`查看${task.name}的输出，PID ${task.pid}`}>
    <span className="background-tasks__title"><strong>{task.name}</strong></span>
    <span className="background-tasks__meta">PID {task.pid} · {task.targetLabel}{!finished(task) && Number.isFinite(task.createdAt) ? ` · 已运行 ${formatTaskDuration(now - task.createdAt)}` : ''}</span>
    <span className="background-tasks__meta">{timeLabel(task.createdAt)}</span>
    {attention ? <span className="background-tasks__row-attention">{attention}</span> : null}
    {task.message ? <span className="background-tasks__row-message">{task.message}</span> : null}
    {task.creationDeliveryMessage ? <span className="background-tasks__row-message">{task.creationDeliveryMessage}</span> : null}
    {task.readinessDeliveryMessage ? <span className="background-tasks__row-message">{task.readinessDeliveryMessage}</span> : null}
    {task.timeoutDeliveryMessage && task.startup?.state !== 'ready' ? <span className="background-tasks__row-message">{task.timeoutDeliveryMessage}</span> : null}
    {task.deliveryMessage ? <span className="background-tasks__row-message">{task.deliveryMessage}</span> : null}
    </button>
    <div className="background-tasks__task-actions">
      <span className="background-tasks__status" data-status={task.status} data-startup={task.startup?.state}>{taskStatusLabel(task)}</span>
      <div className="background-tasks__action-buttons">
        <StopTaskButton task={task} pending={pending} onStop={onStop} />
        <DeleteTaskButton task={task} pending={deleting} onDelete={onDelete} />
      </div>
    </div>
    {error ? <p className="background-tasks__stop-error" role="alert">{error}</p> : null}
  </article>
}

function StopTaskButton({ task, pending, onStop }: {
  task: BackgroundTask; pending: boolean; onStop: (task: BackgroundTask) => void
}): JSX.Element | null {
  if (finished(task)) return null
  const stopping = pending || task.stopInProgress || task.stopRequestedAt !== undefined
  return <button type="button" className="background-tasks__button background-tasks__stop" disabled={stopping}
    aria-label={`停止${task.name}，PID ${task.pid}`} onClick={() => onStop(task)}>{stopping ? '停止中…' : '停止'}</button>
}

function DeleteTaskButton({ task, pending, onDelete }: {
  task: BackgroundTask; pending: boolean; onDelete: (task: BackgroundTask, anchor: HTMLButtonElement | null) => void
}): JSX.Element {
  return <button type="button" className="background-tasks__button background-tasks__delete" disabled={pending}
    title="仅从列表移除，不终止进程、不发送任何命令"
    aria-label={`从列表中删除${task.name}，PID ${task.pid}（不向设备发送命令）`}
    onClick={event => onDelete(task, event.currentTarget)}>{pending ? '删除中…' : '删除'}</button>
}
