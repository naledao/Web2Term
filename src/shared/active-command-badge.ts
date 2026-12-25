import { PRIMARY_TERMINAL_ID } from './mounted-terminals'
import type { MountedTerminalsState, MountedTerminalSummary } from './mounted-terminals'
import type { ExecutionRecord } from './types'

export const MAX_ACTIVE_COMMAND_BADGES = 4

export interface ActiveCommandBadgeItem {
  terminalId: string
  label: string
  status: string
  tone: 'running' | 'waiting'
  description: string
}

export interface ActiveCommandBadgeState {
  items: ActiveCommandBadgeItem[]
  extraCount: number
}

export const EMPTY_ACTIVE_COMMAND_BADGES: ActiveCommandBadgeState = {
  items: [],
  extraCount: 0
}

function canRetryFileDelivery(record: ExecutionRecord): boolean {
  return record.kind === 'read_files' &&
    (record.status === 'done' || record.status === 'failed') &&
    (record.deliveryStatus === 'pending' || record.deliveryStatus === 'failed')
}

function isWaitingExecution(record: ExecutionRecord): boolean {
  return record.status === 'pending' || record.status === 'blocked' || canRetryFileDelivery(record)
}

function compactDescription(value: string): string {
  const singleLine = value.replace(/\s+/g, ' ').trim()
  return singleLine.length > 80 ? `${singleLine.slice(0, 79)}…` : singleLine
}

function formatBadgeLabel(
  terminalId: string,
  record: ExecutionRecord,
  summary: MountedTerminalSummary | undefined,
  multiTerminal: boolean
): string {
  if (!multiTerminal) {
    if (summary?.label) return summary.label
    if (record.targetLabel) return record.targetLabel
    return terminalId
  }
  if (record.targetLabel) return record.targetLabel
  if (summary) {
    return summary.role ? `${summary.id} · ${summary.role} · ${summary.label}` : `${summary.id} · ${summary.label}`
  }
  return terminalId
}

function formatBadgeStatus(record: ExecutionRecord): { status: string; tone: 'running' | 'waiting' } {
  if (record.status === 'running') {
    return { status: record.kind === 'read_files' ? '读取中' : '执行中', tone: 'running' }
  }
  if (record.status === 'blocked') {
    return { status: '需确认', tone: 'waiting' }
  }
  if (canRetryFileDelivery(record)) {
    return { status: record.deliveryStatus === 'failed' ? '回传失败' : '等待回传', tone: 'waiting' }
  }
  return { status: record.kind === 'read_files' ? '待读取' : '待执行', tone: 'waiting' }
}

/**
 * Summarize which terminals currently have running or waiting commands for the
 * compact badge rendered over the embedded chat page.
 *
 * Raw command text, paths, and outputs are intentionally excluded.
 */
export function buildActiveCommandBadges(
  records: readonly ExecutionRecord[],
  mountedState: Pick<MountedTerminalsState, 'terminals' | 'multiTerminal'>
): ActiveCommandBadgeState {
  if (!records.length) return EMPTY_ACTIVE_COMMAND_BADGES

  const byTerminal = new Map<string, ExecutionRecord>()
  for (const record of records) {
    if (record.status !== 'running' && !isWaitingExecution(record)) continue
    const terminalId = record.terminalId?.trim() || PRIMARY_TERMINAL_ID
    const existing = byTerminal.get(terminalId)
    if (!existing) {
      byTerminal.set(terminalId, record)
      continue
    }
    if (record.status === 'running') {
      byTerminal.set(terminalId, record)
    } else if (existing.status !== 'running') {
      byTerminal.set(terminalId, record)
    }
  }

  if (byTerminal.size === 0) return EMPTY_ACTIVE_COMMAND_BADGES

  const summaries = new Map(mountedState.terminals.map(item => [item.id, item]))
  const orderedIds = [
    ...mountedState.terminals.map(item => item.id).filter(id => byTerminal.has(id)),
    ...[...byTerminal.keys()].filter(id => !summaries.has(id))
  ]

  const allItems: ActiveCommandBadgeItem[] = orderedIds.map(terminalId => {
    const record = byTerminal.get(terminalId)!
    const { status, tone } = formatBadgeStatus(record)
    return {
      terminalId,
      label: formatBadgeLabel(terminalId, record, summaries.get(terminalId), mountedState.multiTerminal),
      status,
      tone,
      description: compactDescription(record.description || '')
    }
  })

  allItems.sort((a, b) => {
    if (a.tone === b.tone) return 0
    return a.tone === 'running' ? -1 : 1
  })

  return {
    items: allItems.slice(0, MAX_ACTIVE_COMMAND_BADGES),
    extraCount: Math.max(0, allItems.length - MAX_ACTIVE_COMMAND_BADGES)
  }
}
