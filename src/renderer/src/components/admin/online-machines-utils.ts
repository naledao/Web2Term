import { ONLINE_MACHINE_MAX_TIMESTAMP_MS, type AdminOnlineMachineSnapshot } from '../../../../shared/admin'

export const HOUR_MS = 3600 * 1000
export const DAY_MS = 24 * HOUR_MS
export const ONLINE_PAGE_SIZE = 50
export const ONLINE_SERIES_LIMIT = 5000
export const ONLINE_EXPORT_CHUNK_SIZE = 500
export const ONLINE_EXPORT_MAX_ROWS = 5000

export type OnlineRangeKey = '24h' | '7d' | '30d' | 'all' | 'custom'
export type CompareTab = 'diff' | 'same'
export type CompareDiffScope = 'all' | 'onlyA' | 'onlyB'

export interface CompareDiff {
  same: string[]
  onlyA: string[]
  onlyB: string[]
}

export interface CompareEntry {
  id: string
  kind: 'same' | 'onlyA' | 'onlyB'
}

function beijingParts(ms: number) {
  const shifted = new Date(ms + 8 * HOUR_MS)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return {
    y: shifted.getUTCFullYear(),
    m: pad(shifted.getUTCMonth() + 1),
    d: pad(shifted.getUTCDate()),
    hh: pad(shifted.getUTCHours()),
    mm: pad(shifted.getUTCMinutes()),
    ss: pad(shifted.getUTCSeconds())
  }
}

export function fmtBeijingDateTime(ms: number): string {
  const p = beijingParts(ms)
  return `${p.y}-${p.m}-${p.d} ${p.hh}:${p.mm}:${p.ss}`
}

export function fmtBeijingShortDateTime(ms: number): string {
  const p = beijingParts(ms)
  return `${p.m}-${p.d} ${p.hh}:${p.mm}`
}

export function fmtBeijingTime(ms: number): string {
  const p = beijingParts(ms)
  return `${p.hh}:${p.mm}:${p.ss}`
}

export function fmtBeijingInput(ms: number): string {
  const p = beijingParts(ms)
  return `${p.y}-${p.m}-${p.d}T${p.hh}:${p.mm}`
}

export function parseBeijingInput(value: string): number | null {
  const trimmed = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)) return null
  const normalized = trimmed.length === 16 ? `${trimmed}:00+08:00` : `${trimmed}+08:00`
  const parsed = Date.parse(normalized)
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= ONLINE_MACHINE_MAX_TIMESTAMP_MS ? parsed : null
}

export function resolveOnlineTimeRange(
  range: OnlineRangeKey,
  nowMs: number,
  customFrom: number | null,
  customTo: number | null
): { from: number | null; to: number | null } {
  if (range === '24h') return { from: Math.max(0, Math.floor(nowMs - DAY_MS)), to: null }
  if (range === '7d') return { from: Math.max(0, Math.floor(nowMs - 7 * DAY_MS)), to: null }
  if (range === '30d') return { from: Math.max(0, Math.floor(nowMs - 30 * DAY_MS)), to: null }
  if (range === 'custom') return { from: customFrom, to: customTo }
  return { from: null, to: null }
}

export function formatCountdown(nextSampleAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.ceil((nextSampleAt - nowMs) / 1000))
  const mm = String(Math.floor(diffSec / 60)).padStart(2, '0')
  const ss = String(diffSec % 60).padStart(2, '0')
  return diffSec === 0 ? '即将自动统计 · 每 30 分钟一次' : `剩余 ${mm} 分 ${ss} 秒 · 每 30 分钟保存`
}

export function computeSnapshotDiff(
  idsA: readonly string[],
  idsB: readonly string[]
): CompareDiff {
  const setA = new Set(idsA)
  const setB = new Set(idsB)
  const same: string[] = []
  const onlyA: string[] = []
  const onlyB: string[] = []
  const seenA = new Set<string>()
  for (const id of idsA) {
    if (seenA.has(id)) continue
    seenA.add(id)
    if (setB.has(id)) same.push(id)
    else onlyA.push(id)
  }
  const seenB = new Set<string>()
  for (const id of idsB) {
    if (seenB.has(id)) continue
    seenB.add(id)
    if (!setA.has(id)) onlyB.push(id)
  }
  return { same, onlyA, onlyB }
}

export function filterCompareEntries(
  diff: CompareDiff | null,
  tab: CompareTab,
  scope: CompareDiffScope,
  keyword: string
): CompareEntry[] {
  if (!diff) return []
  const entries: CompareEntry[] = []
  if (tab === 'same') {
    for (const id of diff.same) entries.push({ id, kind: 'same' })
  } else {
    if (scope === 'all' || scope === 'onlyA') {
      for (const id of diff.onlyA) entries.push({ id, kind: 'onlyA' })
    }
    if (scope === 'all' || scope === 'onlyB') {
      for (const id of diff.onlyB) entries.push({ id, kind: 'onlyB' })
    }
  }
  const needle = keyword.trim().toLowerCase()
  return needle ? entries.filter(item => item.id.toLowerCase().includes(needle)) : entries
}

export function encodeCsv(rows: readonly (readonly string[])[]): string {
  return '\uFEFF' + rows
    .map(row => row.map(value => `"${value.replace(/"/g, '""')}"`).join(','))
    .join('\r\n')
}

export function buildSnapshotsCsv(items: readonly AdminOnlineMachineSnapshot[]): string {
  const rows: string[][] = [['ID', '统计时间(北京时间)', '在线机器数', '在线设备ID', '采集方式', '写入时间(北京时间)']]
  for (const item of items) {
    const ids = Array.isArray(item.deviceIds) ? item.deviceIds.join('; ') : ''
    rows.push([
      item.id,
      fmtBeijingDateTime(item.sampledAt),
      String(item.onlineCount),
      ids,
      item.source === 'manual' ? '手动采集' : '定时采集',
      fmtBeijingDateTime(item.createdAt)
    ])
  }
  return encodeCsv(rows)
}

export function buildComparisonCsv(
  slotA: Pick<AdminOnlineMachineSnapshot, 'id' | 'sampledAt'>,
  slotB: Pick<AdminOnlineMachineSnapshot, 'id' | 'sampledAt'>,
  diff: CompareDiff
): string {
  const timeA = fmtBeijingDateTime(slotA.sampledAt)
  const timeB = fmtBeijingDateTime(slotB.sampledAt)
  const rows: string[][] = [['设备ID', '对比结论', `时间点A(${timeA})`, `时间点B(${timeB})`]]
  for (const id of diff.same) rows.push([id, '相同（A与B均在线）', '在线', '在线'])
  for (const id of diff.onlyA) rows.push([id, '不同（仅时间点A在线）', '在线', '离线'])
  for (const id of diff.onlyB) rows.push([id, '不同（仅时间点B在线）', '离线', '在线'])
  return encodeCsv(rows)
}

export function downloadCsvFile(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function snapshotsExportFilename(nowMs: number): string {
  const stamp = fmtBeijingDateTime(nowMs).replace(/[-: ]/g, '').slice(0, 14)
  return `web2term-online-machines-${stamp}.csv`
}
