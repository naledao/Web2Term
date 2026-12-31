import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import type { ExecutionRecord, ExecutionStatus } from '@shared/types'
import type { CommandLanguage } from './CommandViewer'

export const STATUS_LABEL: Record<ExecutionStatus, string> = {
  pending: '待执行',
  blocked: '需确认',
  running: '执行中',
  interrupted: '已中断',
  done: '完成',
  failed: '失败',
  timeout: '超时',
  skipped: '已跳过'
}

/** Statuses where a click can still start the command. */
export const RUNNABLE: ReadonlySet<ExecutionStatus> = new Set<ExecutionStatus>(['pending', 'blocked'])

export function canRetryFiles(record: ExecutionRecord): boolean {
  return record.kind === 'read_files' && (record.status === 'done' || record.status === 'failed') &&
    (record.deliveryStatus === 'pending' || record.deliveryStatus === 'failed')
}

export function executionLabel(record: ExecutionRecord): string {
  if (record.kind !== 'read_files') return STATUS_LABEL[record.status]
  if (record.status === 'running') return '读取中'
  const delivery = record.deliveryStatus
  if (delivery === 'uploading') return '发送中'
  if (delivery === 'sent') return record.status === 'failed' ? '部分读取失败，已回传' : '已发送'
  if (delivery === 'unknown') return '提交待确认'
  if (delivery === 'cancelled') return '已取消回传'
  if (canRetryFiles(record)) return delivery === 'failed' ? '回传失败' : '等待回传'
  return STATUS_LABEL[record.status]
}

/**
 * Colour a status badge by what it means rather than by which status it is.
 *
 * `blocked` is amber like a warning because that is all it is in auto mode — the
 * audit list warns, it does not stop anything.
 */
export function statusTone(status: ExecutionStatus): string {
  if (status === 'running') return 'badge badge--running'
  if (status === 'done') return 'badge badge--ok'
  if (status === 'failed' || status === 'timeout') return 'badge badge--bad'
  if (status === 'interrupted') return 'badge badge--warn'
  if (status === 'blocked') return 'badge badge--warn'
  return 'badge'
}

/**
 * Choose the step to display above a terminal's scrollback:
 * running wins, then the newest runnable/retryable command, then the latest record.
 */
export function selectCurrentExecution(records: readonly ExecutionRecord[]): ExecutionRecord | null {
  const running = records.find(record => record.status === 'running')
  if (running) return running
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const record = records[i]
    if (RUNNABLE.has(record.status) || canRetryFiles(record)) return record
  }
  return records.length > 0 ? records[records.length - 1] : null
}

export interface CommandPreviewTarget {
  command: string
  description: string
  language: CommandLanguage
}

export function executionTimeoutLabel(record: ExecutionRecord, now: number): { text: string; title?: string } {
  if (record.kind === 'read_files') return { text: '文件读取' }
  if (record.background) return { text: '后台任务 · 软件监控' }
  if (record.status === 'running' && record.startedAt !== null && record.timeoutSeconds > 0) {
    const remaining = Math.max(0, Math.ceil((record.startedAt + record.timeoutSeconds * 1000 - now) / 1000))
    return remaining > 0
      ? { text: `${remaining}s 后超时`, title: `总超时 ${record.timeoutSeconds}s，剩余 ${remaining}s` }
      : { text: '即将超时', title: `已达到超时阈值 ${record.timeoutSeconds}s，等待命令终止` }
  }
  return { text: `超时 ${record.timeoutSeconds}s` }
}

export default function CurrentExecutionCard({
  record,
  language,
  onPreview
}: {
  record: ExecutionRecord
  language: CommandLanguage
  onPreview(preview: CommandPreviewTarget): void
}): JSX.Element {
  const showCountdown = record.kind !== 'read_files' && !record.background &&
    record.status === 'running' && record.startedAt !== null && record.timeoutSeconds > 0
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!showCountdown) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [showCountdown, record.messageId, record.startedAt, record.timeoutSeconds])
  const timeoutInfo = executionTimeoutLabel(record, now)

  return (
    <div className="current">
      <div className="current__head">
        <span className={statusTone(record.status)}>
          {executionLabel(record)}
        </span>
        {record.targetLabel ? (
          <span className="mounted-terminal-badge" title={`执行目标：${record.targetLabel}`}>
            {record.targetLabel}
          </span>
        ) : null}
        <span
          className="current__desc"
          title={record.description || undefined}
        >
          {record.description || '（模型没有给出说明）'}
        </span>
        <span className="current__code" title={timeoutInfo.title}>
          {timeoutInfo.text}
        </span>
        {record.exitCode !== null ? (
          <span className="current__code">退出码 {record.exitCode}</span>
        ) : null}
      </div>
      <div className="current__command-wrap">
        <button
          type="button"
          className="current__expand"
          title="查看完整指令"
          aria-label="查看完整指令"
          aria-haspopup="dialog"
          onClick={() => onPreview({
            command: record.command,
            description: record.description,
            language
          })}
        >
          <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
            <path d="M2.5 7.5h15M5.5 5.5h.01M8 5.5h.01" />
          </svg>
        </button>
        <pre className="current__command">{record.command || '（空命令）'}</pre>
      </div>
    </div>
  )
}
