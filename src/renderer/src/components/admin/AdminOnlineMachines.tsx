import {
  useCallback, useEffect, useMemo, useRef, useState,
  type DragEvent, type FormEvent
} from 'react'
import {
  ONLINE_MACHINE_DEVICE_QUERY_MAX_CHARS,
  ONLINE_MACHINE_DEVICE_QUERY_PATTERN,
  type AdminOnlineMachineSnapshot,
  type AdminOnlineMachinesPage,
  type OnlineMachineOS,
  type OnlineMachineSourceFilter
} from '../../../../shared/admin'
import AdminRefresh from './AdminRefresh'
import {
  buildComparisonCsv,
  buildSnapshotsCsv,
  computeSnapshotDiff,
  DAY_MS,
  deviceOsValue,
  downloadCsvFile,
  filterCompareEntries,
  fmtBeijingDateTime,
  fmtBeijingInput,
  fmtBeijingShortDateTime,
  fmtBeijingTime,
  formatCountdown,
  formatOsCountsSummary,
  HOUR_MS,
  machineOsFullLabel,
  machineOsShortLabel,
  mergeCompareDeviceOs,
  ONLINE_EXPORT_CHUNK_SIZE,
  ONLINE_EXPORT_MAX_ROWS,
  ONLINE_PAGE_SIZE,
  ONLINE_SERIES_LIMIT,
  parseBeijingInput,
  resolveOnlineTimeRange,
  resolveOsCounts,
  snapshotsExportFilename,
  type CompareDiffScope,
  type CompareTab,
  type OnlineOsFilter,
  type OnlineRangeKey
} from './online-machines-utils'
import './AdminOnlineMachines.css'

const RANGE_OPTIONS: { key: OnlineRangeKey; label: string }[] = [
  { key: '24h', label: '近 24 小时' },
  { key: '7d', label: '近 7 天' },
  { key: '30d', label: '近 30 天' },
  { key: 'all', label: '全部' },
  { key: 'custom', label: '自定义' }
]

interface NoticeState {
  tone: 'error' | 'ok' | 'info'
  text: string
}

interface CompareSlotState {
  snapshot: AdminOnlineMachineSnapshot
  loading: boolean
}

interface DevicesModalState {
  title: string
  subtitle: string
  ids: string[]
  deviceOs?: Record<string, OnlineMachineOS>
  emptyText: string
}

function sourceLabel(source: AdminOnlineMachineSnapshot['source']): string {
  return source === 'manual' ? '手动采集' : '定时采集'
}

function OsTag({ os, count }: { os: OnlineMachineOS; count?: number }) {
  return (
    <span className={`admin-online__os-tag is-${os}`} title={machineOsFullLabel(os)}>
      {machineOsShortLabel(os)}{count !== undefined ? ` ${count.toLocaleString('zh-CN')}` : ''}
    </span>
  )
}

export default function AdminOnlineMachines({ active }: { active: boolean }) {
  const alive = useRef(true)
  const loadSeq = useRef(0)
  const tableSeq = useRef(0)
  const uniqueSeq = useRef(0)
  const uniqueDefaultsApplied = useRef(false)
  const slotSeq = useRef<{ a: number; b: number }>({ a: 0, b: 0 })
  const clockOffsetRef = useRef(0)
  const draggingRef = useRef<AdminOnlineMachineSnapshot | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const modalFilterRef = useRef<HTMLInputElement>(null)
  const chartBoxRef = useRef<HTMLDivElement>(null)

  const [blocked, setBlocked] = useState('')
  const [notice, setNotice] = useState<NoticeState | null>(null)
  const [loading, setLoading] = useState(false)
  const [snapshotting, setSnapshotting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [chartLoadingId, setChartLoadingId] = useState<string | null>(null)

  const [range, setRange] = useState<OnlineRangeKey>('24h')
  const [source, setSource] = useState<OnlineMachineSourceFilter>('all')
  const [queryDraft, setQueryDraft] = useState('')
  const [query, setQuery] = useState('')
  const [customFromDraft, setCustomFromDraft] = useState('')
  const [customToDraft, setCustomToDraft] = useState('')
  const [customFrom, setCustomFrom] = useState<number | null>(null)
  const [customTo, setCustomTo] = useState<number | null>(null)
  const [page, setPage] = useState(1)

  const [seriesData, setSeriesData] = useState<AdminOnlineMachinesPage | null>(null)
  const [tableData, setTableData] = useState<AdminOnlineMachinesPage | null>(null)
  const [lastLoadedAt, setLastLoadedAt] = useState(0)
  const [tickNow, setTickNow] = useState(() => Date.now())
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const [chartSize, setChartSize] = useState({ width: 800, height: 256 })

  // Cumulative unique devices query
  const [uniqueStartInput, setUniqueStartInput] = useState('')
  const [uniqueEndInput, setUniqueEndInput] = useState('')
  const [uniqueLoading, setUniqueLoading] = useState(false)
  const [uniqueResult, setUniqueResult] = useState<{ text: string; isError: boolean }>({ text: '— 台', isError: false })

  // Device IDs modal
  const [modal, setModal] = useState<DevicesModalState | null>(null)
  const [modalFilter, setModalFilter] = useState('')
  const [modalOsFilter, setModalOsFilter] = useState<OnlineOsFilter>('all')

  // Two-snapshot comparison floating window
  const [compareOpen, setCompareOpen] = useState(false)
  const [compareAutoOpen, setCompareAutoOpen] = useState(false)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverSlot, setDragOverSlot] = useState<'a' | 'b' | null>(null)
  const [slotA, setSlotA] = useState<CompareSlotState | null>(null)
  const [slotB, setSlotB] = useState<CompareSlotState | null>(null)
  const [compareTab, setCompareTab] = useState<CompareTab>('diff')
  const [compareDiffScope, setCompareDiffScope] = useState<CompareDiffScope>('all')
  const [compareFilter, setCompareFilter] = useState('')

  // Copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const handleFailure = useCallback((result: { loginRequired?: boolean; forbidden?: boolean; message: string }) => {
    if (result.loginRequired || result.forbidden) {
      setBlocked(result.message)
      setModal(null)
      setCompareOpen(false)
      setCompareAutoOpen(false)
      return true
    }
    return false
  }, [])

  const copyText = useCallback(async (text: string, key: string) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const area = document.createElement('textarea')
        area.value = text
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        area.remove()
      }
      if (!alive.current) return
      setCopiedKey(key)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        if (alive.current) setCopiedKey(current => current === key ? null : current)
      }, 1400)
    } catch {
      if (alive.current) setNotice({ tone: 'error', text: '复制失败，请手动选中复制。' })
    }
  }, [])

  const buildFilterArgs = useCallback((override?: {
    range?: OnlineRangeKey
    source?: OnlineMachineSourceFilter
    query?: string
    customFrom?: number | null
    customTo?: number | null
  }) => {
    const nowMs = Date.now() + clockOffsetRef.current
    const targetRange = override?.range ?? range
    const targetSource = override?.source ?? source
    const targetQuery = override?.query ?? query
    const targetFrom = override?.customFrom !== undefined ? override.customFrom : customFrom
    const targetTo = override?.customTo !== undefined ? override.customTo : customTo
    const { from, to } = resolveOnlineTimeRange(targetRange, nowMs, targetFrom, targetTo)
    return {
      ...(from !== null ? { from } : {}),
      ...(to !== null ? { to } : {}),
      ...(targetSource !== 'all' ? { source: targetSource } : {}),
      ...(targetQuery ? { q: targetQuery } : {})
    }
  }, [range, source, query, customFrom, customTo])

  const loadData = useCallback(async (options?: {
    silent?: boolean
    page?: number
    range?: OnlineRangeKey
    source?: OnlineMachineSourceFilter
    query?: string
    customFrom?: number | null
    customTo?: number | null
  }) => {
    const revision = ++loadSeq.current
    const targetPage = options?.page ?? page
    const silent = options?.silent === true
    if (!silent) setLoading(true)
    const filters = buildFilterArgs(options)
    try {
      const [seriesRes, tableRes] = await Promise.all([
        window.api.listAdminOnlineMachines({
          ...filters,
          limit: ONLINE_SERIES_LIMIT,
          offset: 0,
          includeDeviceIds: false
        }),
        window.api.listAdminOnlineMachines({
          ...filters,
          limit: ONLINE_PAGE_SIZE,
          offset: (targetPage - 1) * ONLINE_PAGE_SIZE,
          includeDeviceIds: true
        })
      ])
      if (!alive.current || revision !== loadSeq.current) return
      for (const res of [seriesRes, tableRes]) {
        if (!res.ok) {
          if (!handleFailure(res) && !silent) setNotice({ tone: 'error', text: res.message })
          return
        }
      }
      if (!seriesRes.ok || !tableRes.ok) return
      clockOffsetRef.current = seriesRes.value.serverNow - Date.now()
      const loadedAt = Date.now()
      setBlocked('')
      setSeriesData(seriesRes.value)
      setTableData(tableRes.value)
      setLastLoadedAt(loadedAt)
      setTickNow(loadedAt)
      setActiveIndex(null)
      if (!uniqueDefaultsApplied.current) {
        uniqueDefaultsApplied.current = true
        setUniqueStartInput(current => current || fmtBeijingInput(Math.max(0, seriesRes.value.serverNow - DAY_MS)))
        setUniqueEndInput(current => current || fmtBeijingInput(seriesRes.value.serverNow))
      }
      if (!silent) setNotice(null)
      if (tableRes.value.items.length === 0 && tableRes.value.total > 0 && targetPage > 1) {
        const clampedPage = Math.max(1, Math.ceil(tableRes.value.total / ONLINE_PAGE_SIZE))
        setPage(clampedPage)
        void loadTablePage(clampedPage)
      }
    } catch {
      if (alive.current && revision === loadSeq.current && !silent) {
        setNotice({ tone: 'error', text: '无法连接到后端接口，请检查网络或服务状态。' })
      }
    } finally {
      if (alive.current && revision === loadSeq.current && !silent) setLoading(false)
    }
  }, [page, buildFilterArgs, handleFailure])

  const loadTablePage = useCallback(async (targetPage: number) => {
    const revision = ++tableSeq.current
    const filters = buildFilterArgs()
    try {
      const res = await window.api.listAdminOnlineMachines({
        ...filters,
        limit: ONLINE_PAGE_SIZE,
        offset: (targetPage - 1) * ONLINE_PAGE_SIZE,
        includeDeviceIds: true
      })
      if (!alive.current || revision !== tableSeq.current) return
      if (!res.ok) {
        if (!handleFailure(res)) setNotice({ tone: 'error', text: res.message })
        return
      }
      setTableData(res.value)
    } catch {
      if (alive.current && revision === tableSeq.current) {
        setNotice({ tone: 'error', text: '读取列表失败，请检查网络连接。' })
      }
    }
  }, [buildFilterArgs, handleFailure])

  // StrictMode remounts in development: set the flag on every mount.
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  // Refresh when entering the section (at most once per 30s).
  useEffect(() => {
    if (active && !blocked && Date.now() - lastLoadedAt > 30_000) {
      void loadData({ silent: lastLoadedAt > 0 })
    }
  }, [active, blocked, lastLoadedAt, loadData])

  // Countdown tick (1s) and silent auto-refresh (30s) while visible & active.
  useEffect(() => {
    if (!active || blocked) return
    const countdownTimer = window.setInterval(() => {
      setTickNow(Date.now())
    }, 1000)
    const refreshTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadData({ silent: true })
      }
    }, 30_000)
    return () => {
      window.clearInterval(countdownTimer)
      window.clearInterval(refreshTimer)
    }
  }, [active, blocked, loadData])

  // Keep SVG units matched to container CSS pixels.
  useEffect(() => {
    const node = chartBoxRef.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) {
        setChartSize({ width: Math.round(width), height: Math.round(height) })
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [seriesData])

  // Focus filter input and handle Escape inside the device IDs modal.
  useEffect(() => {
    if (!modal) return
    modalFilterRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setModal(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [modal])

  const points = useMemo(() => {
    const list = seriesData?.items ?? []
    return [...list].sort((a, b) => a.sampledAt - b.sampledAt)
  }, [seriesData])

  const effectiveActiveIndex = points.length > 0
    ? Math.max(0, Math.min(points.length - 1, activeIndex ?? points.length - 1))
    : null
  const activePoint = effectiveActiveIndex !== null ? points[effectiveActiveIndex] : null

  const findCachedSnapshot = useCallback((id: string): AdminOnlineMachineSnapshot | null => {
    const tableHit = tableData?.items.find(item => item.id === id && Array.isArray(item.deviceIds))
    if (tableHit) return tableHit
    return seriesData?.items.find(item => item.id === id) ?? null
  }, [tableData, seriesData])

  const openSnapshotModal = useCallback((snapshot: AdminOnlineMachineSnapshot) => {
    const ids = Array.isArray(snapshot.deviceIds) ? snapshot.deviceIds : []
    const counts = resolveOsCounts(ids, snapshot.deviceOs, snapshot.osCounts)
    const osText = ids.length > 0 ? ` · ${formatOsCountsSummary(counts, ' / ')}` : ''
    const emptyText = snapshot.onlineCount > 0
      ? '该快照保存于设备 ID 采集上线之前，未包含设备 ID 明细。'
      : '该时刻在线设备数为 0。'
    setModalFilter('')
    setModalOsFilter('all')
    setModal({
      title: `快照 #${snapshot.id} 在线设备 ID`,
      subtitle: `${fmtBeijingDateTime(snapshot.sampledAt)} · ${snapshot.onlineCount.toLocaleString('zh-CN')} 台${osText} · ${sourceLabel(snapshot.source)}`,
      ids,
      deviceOs: snapshot.deviceOs,
      emptyText
    })
  }, [])

  const openLiveDevicesModal = useCallback(() => {
    const data = seriesData ?? tableData
    if (!data) return
    const ids = data.currentDeviceIds
    const counts = resolveOsCounts(ids, data.currentDeviceOs, data.currentOsCounts)
    const osText = data.currentOnline > 0 ? `（${formatOsCountsSummary(counts, ' / ')}）` : ''
    setModalFilter('')
    setModalOsFilter('all')
    setModal({
      title: '当前实时在线设备 ID',
      subtitle: `共 ${data.currentOnline.toLocaleString('zh-CN')} 台${osText} · 桌面端 /ws/client-presence 实时连接`,
      ids,
      deviceOs: data.currentDeviceOs,
      emptyText: '当前没有在线桌面设备'
    })
  }, [seriesData, tableData])

  const openChartDevicesModal = useCallback(async () => {
    if (!activePoint) return
    const cached = findCachedSnapshot(activePoint.id)
    if (cached && Array.isArray(cached.deviceIds)) {
      openSnapshotModal(cached)
      return
    }
    setChartLoadingId(activePoint.id)
    try {
      const res = await window.api.getAdminOnlineMachineSnapshot(activePoint.id)
      if (!alive.current) return
      if (!res.ok) {
        if (!handleFailure(res)) setNotice({ tone: 'error', text: res.message })
        return
      }
      openSnapshotModal(res.value)
    } catch {
      if (alive.current) setNotice({ tone: 'error', text: '读取快照设备 ID 失败，请检查网络连接。' })
    } finally {
      if (alive.current) setChartLoadingId(current => current === activePoint.id ? null : current)
    }
  }, [activePoint, findCachedSnapshot, handleFailure, openSnapshotModal])

  const assignCompareSlot = useCallback(async (slotKey: 'a' | 'b', snapshot: AdminOnlineMachineSnapshot) => {
    const cached = findCachedSnapshot(snapshot.id)
    const initial = cached ?? snapshot
    const seq = ++slotSeq.current[slotKey]
    const setSlot = slotKey === 'a' ? setSlotA : setSlotB

    setCompareOpen(true)
    setCompareAutoOpen(false)

    if (Array.isArray(initial.deviceIds)) {
      setSlot({ snapshot: initial, loading: false })
      return
    }
    setSlot({ snapshot: initial, loading: true })
    try {
      const res = await window.api.getAdminOnlineMachineSnapshot(snapshot.id)
      if (!alive.current || slotSeq.current[slotKey] !== seq) return
      if (!res.ok) {
        setSlot(null)
        if (!handleFailure(res)) setNotice({ tone: 'error', text: res.message })
        return
      }
      setSlot({ snapshot: res.value, loading: false })
    } catch {
      if (alive.current && slotSeq.current[slotKey] === seq) {
        setSlot(null)
        setNotice({ tone: 'error', text: '读取快照明细失败，请检查网络连接。' })
      }
    }
  }, [findCachedSnapshot, handleFailure])

  const addSnapshotToCompare = useCallback((snapshot: AdminOnlineMachineSnapshot) => {
    if (!slotA) void assignCompareSlot('a', snapshot)
    else void assignCompareSlot('b', snapshot)
  }, [slotA, assignCompareSlot])

  const clearCompareSlot = useCallback((slotKey: 'a' | 'b') => {
    slotSeq.current[slotKey]++
    if (slotKey === 'a') setSlotA(null)
    else setSlotB(null)
  }, [])

  const swapCompareSlots = useCallback(() => {
    slotSeq.current.a++
    slotSeq.current.b++
    setSlotA(slotB)
    setSlotB(slotA)
  }, [slotA, slotB])

  const clearAllCompareSlots = useCallback(() => {
    slotSeq.current.a++
    slotSeq.current.b++
    setSlotA(null)
    setSlotB(null)
  }, [])

  const startSnapshotDrag = (event: DragEvent<HTMLElement>, snapshot: AdminOnlineMachineSnapshot) => {
    draggingRef.current = snapshot
    setDraggingId(snapshot.id)
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('text/plain', snapshot.id)
    if (!compareOpen) setCompareAutoOpen(true)
  }

  const endSnapshotDrag = () => {
    draggingRef.current = null
    setDraggingId(null)
    setDragOverSlot(null)
    setCompareAutoOpen(false)
  }

  const handleSlotDrop = (event: DragEvent<HTMLDivElement>, slotKey: 'a' | 'b') => {
    event.preventDefault()
    setDragOverSlot(null)
    setCompareAutoOpen(false)
    let snap = draggingRef.current
    if (!snap) {
      const rawId = event.dataTransfer.getData('text/plain').trim()
      if (/^[1-9]\d{0,18}$/.test(rawId)) {
        snap = findCachedSnapshot(rawId) ?? { id: rawId, sampledAt: 0, onlineCount: 0, source: 'auto', createdAt: 0 }
      }
    }
    if (snap) void assignCompareSlot(slotKey, snap)
  }

  const handleUniqueQuery = async (event: FormEvent) => {
    event.preventDefault()
    const rawStart = uniqueStartInput.trim()
    const from = rawStart ? parseBeijingInput(rawStart) : null
    if (rawStart && from === null) {
      setUniqueResult({ text: '请选择有效的开始时间。', isError: true })
      return
    }
    const to = parseBeijingInput(uniqueEndInput)
    if (to === null) {
      setUniqueResult({ text: '请选择有效的结束时间。', isError: true })
      return
    }
    if (from !== null && from > to) {
      setUniqueResult({ text: '开始时间不能晚于结束时间。', isError: true })
      return
    }
    const revision = ++uniqueSeq.current
    setUniqueLoading(true)
    setUniqueResult({ text: '正在统计…', isError: false })
    try {
      const res = await window.api.countAdminOnlineUniqueDevices({
        ...(from !== null ? { from } : {}),
        to
      })
      if (!alive.current || revision !== uniqueSeq.current) return
      if (!res.ok) {
        if (!handleFailure(res)) setUniqueResult({ text: res.message, isError: true })
        return
      }
      const countText = res.value.uniqueDeviceCount.toLocaleString('zh-CN')
      const osSuffix = res.value.osCounts && res.value.uniqueDeviceCount > 0
        ? `（${formatOsCountsSummary(res.value.osCounts)}）`
        : ''
      const rangeLabel = from !== null
        ? `${fmtBeijingDateTime(from)} 至 ${fmtBeijingDateTime(to)}`
        : `截至 ${fmtBeijingDateTime(to)}`
      setUniqueResult({ text: `${rangeLabel}，共记录到 ${countText} 台设备${osSuffix}。`, isError: false })
    } catch {
      if (alive.current && revision === uniqueSeq.current) {
        setUniqueResult({ text: '网络请求失败，请稍后重试。', isError: true })
      }
    } finally {
      if (alive.current && revision === uniqueSeq.current) setUniqueLoading(false)
    }
  }

  const applyDeviceQuery = () => {
    const trimmed = queryDraft.trim()
    if (trimmed && (trimmed.length > ONLINE_MACHINE_DEVICE_QUERY_MAX_CHARS || !ONLINE_MACHINE_DEVICE_QUERY_PATTERN.test(trimmed))) {
      setNotice({ tone: 'error', text: '设备 ID 只能包含十六进制字符和连字符（最多 36 位）。' })
      return
    }
    setQuery(trimmed)
    setPage(1)
    void loadData({ query: trimmed, page: 1 })
  }

  const selectRange = (nextRange: OnlineRangeKey) => {
    setRange(nextRange)
    setPage(1)
    if (nextRange === 'custom') {
      const nowMs = Date.now() + clockOffsetRef.current
      const fromText = customFromDraft || fmtBeijingInput(nowMs - DAY_MS)
      const toText = customToDraft || fmtBeijingInput(nowMs)
      setCustomFromDraft(fromText)
      setCustomToDraft(toText)
      setCustomFrom(parseBeijingInput(fromText))
      setCustomTo(parseBeijingInput(toText))
    } else {
      void loadData({ range: nextRange, page: 1 })
    }
  }

  const applyCustomRange = () => {
    const from = customFromDraft ? parseBeijingInput(customFromDraft) : null
    const to = customToDraft ? parseBeijingInput(customToDraft) : null
    if ((customFromDraft && from === null) || (customToDraft && to === null)) {
      setNotice({ tone: 'error', text: '请输入有效的北京时间区间。' })
      return
    }
    if (from !== null && to !== null && from > to) {
      setNotice({ tone: 'error', text: '开始时间不能晚于结束时间。' })
      return
    }
    setCustomFrom(from)
    setCustomTo(to)
    setPage(1)
    void loadData({ range: 'custom', customFrom: from, customTo: to, page: 1 })
  }

  const handleSourceChange = (nextSource: OnlineMachineSourceFilter) => {
    setSource(nextSource)
    setPage(1)
    void loadData({ source: nextSource, page: 1 })
  }

  const handleCreateSnapshot = async () => {
    if (snapshotting) return
    setSnapshotting(true)
    try {
      const res = await window.api.createAdminOnlineMachineSnapshot()
      if (!alive.current) return
      if (!res.ok) {
        if (!handleFailure(res)) setNotice({ tone: 'error', text: res.message })
        return
      }
      setPage(1)
      await loadData({ silent: true, page: 1 })
      if (!alive.current) return
      setNotice({
        tone: 'ok',
        text: `已保存快照：${fmtBeijingDateTime(res.value.sampledAt)} · ${res.value.onlineCount.toLocaleString('zh-CN')} 台在线。`
      })
    } catch {
      if (alive.current) setNotice({ tone: 'error', text: '采集失败，请检查网络连接。' })
    } finally {
      if (alive.current) setSnapshotting(false)
    }
  }

  const handleDeleteRow = async (row: AdminOnlineMachineSnapshot) => {
    if (deletingId) return
    const confirmed = await window.api.confirmAdminAction(
      `确定删除 ${fmtBeijingDateTime(row.sampledAt)}（${row.onlineCount.toLocaleString('zh-CN')} 台）这条记录吗？`,
      '删除记录'
    )
    if (!confirmed || !alive.current) return
    setDeletingId(row.id)
    try {
      const res = await window.api.deleteAdminOnlineMachineSnapshot(row.id)
      if (!alive.current) return
      if (!res.ok) {
        if (!handleFailure(res)) setNotice({ tone: 'error', text: res.message })
        return
      }
      if (slotA?.snapshot.id === row.id) clearCompareSlot('a')
      if (slotB?.snapshot.id === row.id) clearCompareSlot('b')
      await loadData({ silent: true })
      if (alive.current) setNotice({ tone: 'ok', text: `已删除记录 #${row.id}。` })
    } catch {
      if (alive.current) setNotice({ tone: 'error', text: '删除失败，请检查网络连接。' })
    } finally {
      if (alive.current) setDeletingId(current => current === row.id ? null : current)
    }
  }

  const handleExportCsv = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const filters = buildFilterArgs()
      const collected: AdminOnlineMachineSnapshot[] = []
      let offset = 0
      let total = Infinity
      while (offset < total && offset < ONLINE_EXPORT_MAX_ROWS) {
        const limit = Math.min(ONLINE_EXPORT_CHUNK_SIZE, ONLINE_EXPORT_MAX_ROWS - offset)
        const res = await window.api.listAdminOnlineMachines({
          ...filters,
          limit,
          offset,
          includeDeviceIds: true
        })
        if (!alive.current) return
        if (!res.ok) {
          if (!handleFailure(res)) setNotice({ tone: 'error', text: res.message })
          return
        }
        total = res.value.total
        if (res.value.items.length === 0) break
        collected.push(...res.value.items)
        offset += res.value.items.length
      }
      if (collected.length === 0) {
        setNotice({ tone: 'info', text: '当前筛选结果为空，无需导出。' })
        return
      }
      downloadCsvFile(snapshotsExportFilename(Date.now() + clockOffsetRef.current), buildSnapshotsCsv(collected))
      if (total > ONLINE_EXPORT_MAX_ROWS) {
        setNotice({ tone: 'info', text: `当前筛选共 ${total.toLocaleString('zh-CN')} 条记录，已导出前 ${ONLINE_EXPORT_MAX_ROWS.toLocaleString('zh-CN')} 条。` })
      }
    } catch {
      if (alive.current) setNotice({ tone: 'error', text: '导出失败，请检查网络连接。' })
    } finally {
      if (alive.current) setExporting(false)
    }
  }

  const compareDiff = useMemo(() => {
    if (!slotA || !slotB || slotA.loading || slotB.loading) return null
    return computeSnapshotDiff(slotA.snapshot.deviceIds ?? [], slotB.snapshot.deviceIds ?? [])
  }, [slotA, slotB])

  const compareDeviceOs = useMemo(
    () => mergeCompareDeviceOs(slotA?.snapshot ?? null, slotB?.snapshot ?? null),
    [slotA, slotB]
  )

  const compareEntries = useMemo(
    () => filterCompareEntries(compareDiff, compareTab, compareDiffScope, compareFilter),
    [compareDiff, compareTab, compareDiffScope, compareFilter]
  )

  const compareWarnings = useMemo(() => {
    const warnings: string[] = []
    if (slotA && !slotA.loading && slotA.snapshot.onlineCount > 0 && !(slotA.snapshot.deviceIds?.length)) {
      warnings.push(`时间点 A（#${slotA.snapshot.id}）为升级前历史记录，不含设备 ID`)
    }
    if (slotB && !slotB.loading && slotB.snapshot.onlineCount > 0 && !(slotB.snapshot.deviceIds?.length)) {
      warnings.push(`时间点 B（#${slotB.snapshot.id}）为升级前历史记录，不含设备 ID`)
    }
    if (slotA && slotB && slotA.snapshot.id === slotB.snapshot.id) {
      warnings.push('当前两个槽位为同一条快照')
    }
    return warnings
  }, [slotA, slotB])

  const modalOsCounts = useMemo(
    () => modal ? resolveOsCounts(modal.ids, modal.deviceOs) : { windows: 0, macos: 0, unknown: 0 },
    [modal]
  )

  const modalFilteredIds = useMemo(() => {
    if (!modal) return []
    const needle = modalFilter.trim().toLowerCase()
    return modal.ids.filter(id => {
      if (modalOsFilter !== 'all' && deviceOsValue(modal.deviceOs, id) !== modalOsFilter) return false
      return !needle || id.toLowerCase().includes(needle)
    })
  }, [modal, modalFilter, modalOsFilter])

  const handleExportCompareCsv = () => {
    if (!compareDiff || !slotA || !slotB) return
    const csv = buildComparisonCsv(slotA.snapshot, slotB.snapshot, compareDiff, compareDeviceOs)
    downloadCsvFile(`web2term-compare-${slotA.snapshot.id}-vs-${slotB.snapshot.id}.csv`, csv)
  }

  if (blocked) {
    return (
      <section className="admin-page admin-page--blocked" role="alert">
        <h1>无法读取在线统计</h1>
        <p>{blocked}</p>
        <button type="button" className="admin-btn" onClick={() => { setBlocked(''); void loadData() }}>重试</button>
      </section>
    )
  }

  const currentOnline = seriesData?.currentOnline ?? 0
  const currentOsCounts = useMemo(
    () => resolveOsCounts(seriesData?.currentDeviceIds, seriesData?.currentDeviceOs, seriesData?.currentOsCounts),
    [seriesData]
  )
  const hasKnownOsSeries = useMemo(
    () => points.some(p => (p.osCounts?.windows ?? 0) > 0 || (p.osCounts?.macos ?? 0) > 0),
    [points]
  )
  const activePointOsCounts = activePoint
    ? resolveOsCounts(activePoint.deviceIds, activePoint.deviceOs, activePoint.osCounts)
    : null
  const activePointOsTotal = activePointOsCounts
    ? activePointOsCounts.windows + activePointOsCounts.macos + activePointOsCounts.unknown
    : 0
  const summary = seriesData?.summary ?? { count: 0, peak: 0, peakAt: null, min: 0, avg: 0 }
  const tableItems = tableData?.items ?? []
  const total = tableData?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / ONLINE_PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const peakForBar = Math.max(1, tableData?.summary.peak ?? 1)
  const compareFilledCount = (slotA ? 1 : 0) + (slotB ? 1 : 0)
  const compareVisible = compareOpen || compareAutoOpen

  // Chart geometry
  const chartWidth = Math.max(320, chartSize.width)
  const chartHeight = Math.max(220, chartSize.height)
  const maxVal = Math.max(1, ...points.map(p => p.onlineCount))
  const yStep = Math.max(1, Math.ceil(maxVal / 4))
  const yMax = Math.ceil(maxVal / yStep) * yStep
  const yTicks: number[] = []
  for (let v = 0; v <= yMax; v += yStep) yTicks.push(v)
  const padLeft = Math.max(36, String(yMax).length * 8 + 14)
  const padRight = 18
  const padTop = 16
  const padBottom = 32
  const plotW = Math.max(40, chartWidth - padLeft - padRight)
  const plotH = Math.max(40, chartHeight - padTop - padBottom)
  const minT = points.length > 0 ? points[0].sampledAt : 0
  const maxT = points.length > 0 ? points[points.length - 1].sampledAt : 0
  const spanT = maxT - minT
  const xOf = (idx: number) => points.length <= 1 || spanT === 0
    ? padLeft + plotW / 2
    : padLeft + ((points[idx].sampledAt - minT) / spanT) * plotW
  const yOf = (val: number) => padTop + plotH - (val / yMax) * plotH
  const coords = points.map((p, idx) => `${xOf(idx).toFixed(1)},${yOf(p.onlineCount).toFixed(1)}`)
  const baselineY = (padTop + plotH).toFixed(1)
  const areaPath = points.length > 1
    ? `M${xOf(0).toFixed(1)},${baselineY} L${coords.join(' L')} L${xOf(points.length - 1).toFixed(1)},${baselineY} Z`
    : ''
  const winCoords = hasKnownOsSeries
    ? points.map((p, idx) => `${xOf(idx).toFixed(1)},${yOf(p.osCounts?.windows ?? 0).toFixed(1)}`)
    : []
  const macCoords = hasKnownOsSeries
    ? points.map((p, idx) => `${xOf(idx).toFixed(1)},${yOf(p.osCounts?.macos ?? 0).toFixed(1)}`)
    : []
  const xLabelIndices: number[] = []
  const xLabelCount = Math.min(points.length, 5)
  for (let i = 0; i < xLabelCount; i++) {
    const idx = xLabelCount === 1 ? 0 : Math.round((i * (points.length - 1)) / (xLabelCount - 1))
    if (!xLabelIndices.includes(idx)) xLabelIndices.push(idx)
  }

  const pickNearestPoint = (clientX: number, svg: SVGSVGElement) => {
    if (points.length === 0) return
    const rect = svg.getBoundingClientRect()
    const svgX = ((clientX - rect.left) / Math.max(1, rect.width)) * chartWidth
    let best = 0
    let bestDist = Infinity
    for (let i = 0; i < points.length; i++) {
      const dist = Math.abs(xOf(i) - svgX)
      if (dist < bestDist) {
        bestDist = dist
        best = i
      }
    }
    setActiveIndex(best)
  }

  const renderCompareSlot = (slotKey: 'a' | 'b', slot: CompareSlotState | null) => {
    const label = slotKey === 'a' ? '时间点 A' : '时间点 B'
    const isOver = dragOverSlot === slotKey
    return (
      <div
        className={`admin-online-compare__slot${slot ? ' is-filled' : ''}${isOver ? ' is-drag-over' : ''}`}
        onDragEnter={event => { event.preventDefault(); setDragOverSlot(slotKey) }}
        onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDragOverSlot(slotKey) }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOverSlot(current => current === slotKey ? null : current) }}
        onDrop={event => handleSlotDrop(event, slotKey)}
      >
        <div className="admin-online-compare__slot-top">
          <span className="admin-online-compare__slot-label">{label}</span>
          {slot && (
            <button type="button" className="admin-btn admin-btn--small" onClick={() => clearCompareSlot(slotKey)}>
              移除
            </button>
          )}
        </div>
        {slot ? (
          <>
            <div className="admin-online-compare__slot-time admin-mono">{fmtBeijingDateTime(slot.snapshot.sampledAt)}</div>
            <div className="admin-online-compare__slot-meta">
              {slot.loading
                ? `#${slot.snapshot.id} · 正在加载设备 ID…`
                : `#${slot.snapshot.id} · ${slot.snapshot.onlineCount.toLocaleString('zh-CN')} 台（${slot.snapshot.deviceIds?.length ?? 0} 个 ID${(slot.snapshot.deviceIds?.length ?? 0) > 0 ? ` · ${formatOsCountsSummary(resolveOsCounts(slot.snapshot.deviceIds, slot.snapshot.deviceOs, slot.snapshot.osCounts), ' / ')}` : ''}）`}
            </div>
          </>
        ) : (
          <div className="admin-online-compare__slot-placeholder">将快照时间点拖入此处</div>
        )}
      </div>
    )
  }

  return (
    <section className="admin-page admin-online">
      <header className="admin-page__header">
        <div>
          <h1>在线机器统计</h1>
          <button
            type="button"
            className={`admin-online__live-pill${currentOnline > 0 ? ' is-online' : ''}`}
            title="点击查看当前在线设备 ID"
            disabled={!seriesData && !tableData}
            onClick={openLiveDevicesModal}
          >
            <span className="admin-online__live-dot" aria-hidden="true" />
            <span>
              {seriesData
                ? `当前在线 ${currentOnline.toLocaleString('zh-CN')} 台${currentOnline > 0 && (currentOsCounts.windows > 0 || currentOsCounts.macos > 0) ? ` · ${formatOsCountsSummary(currentOsCounts, ' / ')}` : ''}`
                : '当前在线 — 台'}
            </span>
          </button>
        </div>
        <AdminRefresh loading={loading} onClick={() => void loadData()} />
      </header>

      <div className="admin-online__scroll">
        {/* KPI cards */}
        <section className="admin-online__kpis" aria-label="关键指标">
          <article className="admin-online__kpi">
            <span className="admin-online__kpi-label">当前在线机器（实时）</span>
            <div className="admin-online__kpi-row">
              <strong className="admin-online__kpi-value">{seriesData ? currentOnline.toLocaleString('zh-CN') : '—'}</strong>
              <button
                type="button"
                className="admin-online__link"
                disabled={!seriesData && !tableData}
                onClick={openLiveDevicesModal}
              >
                {seriesData ? `查看设备 ID (${currentOnline.toLocaleString('zh-CN')})` : '查看设备 ID'}
              </button>
            </div>
            {seriesData && (
              <div className="admin-online__os-row">
                <OsTag os="windows" count={currentOsCounts.windows} />
                <OsTag os="macos" count={currentOsCounts.macos} />
                {currentOsCounts.unknown > 0 && <OsTag os="unknown" count={currentOsCounts.unknown} />}
              </div>
            )}
            <span className="admin-online__kpi-sub">
              {lastLoadedAt ? `更新于 ${fmtBeijingTime(lastLoadedAt)} · 每 30 秒自动刷新` : '桌面端 /ws/client-presence 连接'}
            </span>
          </article>

          <article className="admin-online__kpi">
            <span className="admin-online__kpi-label">统计区间峰值</span>
            <strong className="admin-online__kpi-value">{summary.count > 0 ? summary.peak.toLocaleString('zh-CN') : '—'}</strong>
            <span className="admin-online__kpi-sub">
              {summary.count > 0
                ? (summary.peakAt !== null ? `发生于 ${fmtBeijingDateTime(summary.peakAt)}` : '—')
                : (seriesData ? '当前筛选区间暂无记录' : '暂无峰值记录')}
            </span>
          </article>

          <article className="admin-online__kpi">
            <span className="admin-online__kpi-label">统计区间均值</span>
            <strong className="admin-online__kpi-value">{summary.count > 0 ? summary.avg.toFixed(1) : '—'}</strong>
            <span className="admin-online__kpi-sub">
              {summary.count > 0
                ? `最低 ${summary.min.toLocaleString('zh-CN')} 台 · 共 ${summary.count.toLocaleString('zh-CN')} 条记录`
                : '共 0 条记录'}
            </span>
          </article>

          <article className="admin-online__kpi">
            <span className="admin-online__kpi-label">下次自动统计</span>
            <strong className="admin-online__kpi-value">{seriesData ? fmtBeijingTime(seriesData.nextSampleAt) : '—'}</strong>
            <span className="admin-online__kpi-sub">
              {seriesData
                ? formatCountdown(seriesData.nextSampleAt, tickNow + clockOffsetRef.current)
                : '每 30 分钟整点/半点保存'}
            </span>
          </article>
        </section>

        {/* Cumulative distinct devices */}
        <section className="admin-online__panel" aria-labelledby="online-unique-heading">
          <div className="admin-online__panel-head">
            <h2 id="online-unique-heading">累计上线设备</h2>
            <form className="admin-online__unique-form" onSubmit={event => void handleUniqueQuery(event)}>
              <label htmlFor="online-unique-start">开始时间</label>
              <input
                id="online-unique-start"
                type="datetime-local"
                aria-label="开始时间（北京时间）"
                value={uniqueStartInput}
                onChange={event => setUniqueStartInput(event.target.value)}
              />
              <label htmlFor="online-unique-end">结束时间</label>
              <input
                id="online-unique-end"
                type="datetime-local"
                aria-label="结束时间（北京时间）"
                required
                value={uniqueEndInput}
                onChange={event => setUniqueEndInput(event.target.value)}
              />
              <span>（北京时间）</span>
              <button type="submit" className="admin-btn" disabled={uniqueLoading}>
                {uniqueLoading ? '统计中…' : '查询'}
              </button>
            </form>
          </div>
          <div className="admin-online__unique-readout">
            <output
              htmlFor="online-unique-start online-unique-end"
              role="status"
              className={uniqueResult.isError ? 'is-error' : undefined}
            >
              {uniqueResult.text}
            </output>
            <span className="admin-online__kpi-sub">统计所选时间区间（北京时间，含起止时刻）内的自动和手动快照；留空开始时间则统计截止时间及之前的全部记录。同一设备 ID 只计一次。</span>
          </div>
        </section>

        {/* Filters & trend chart */}
        <section className="admin-online__panel" aria-label="筛选与趋势">
          <div className="admin-online__toolbar">
            <div className="admin-online__toolbar-group">
              <div className="admin-tabs" role="group" aria-label="时间范围">
                {RANGE_OPTIONS.map(option => (
                  <button
                    key={option.key}
                    type="button"
                    aria-pressed={range === option.key}
                    className={range === option.key ? 'is-selected' : ''}
                    onClick={() => selectRange(option.key)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <select
                aria-label="采集来源筛选"
                value={source}
                onChange={event => handleSourceChange(event.target.value as OnlineMachineSourceFilter)}
              >
                <option value="all">全部来源</option>
                <option value="auto">仅定时（30分钟）</option>
                <option value="manual">仅手动采集</option>
              </select>
              <div className="admin-online__search">
                <input
                  type="search"
                  className="admin-mono"
                  maxLength={ONLINE_MACHINE_DEVICE_QUERY_MAX_CHARS}
                  placeholder="按设备 ID 片段筛选…"
                  aria-label="按设备 ID 片段筛选"
                  value={queryDraft}
                  onChange={event => {
                    const next = event.target.value
                    setQueryDraft(next)
                    if (next.trim() === '' && query !== '') {
                      setQuery('')
                      setPage(1)
                      void loadData({ query: '', page: 1 })
                    }
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      applyDeviceQuery()
                    }
                  }}
                />
                <button type="button" className="admin-btn" onClick={applyDeviceQuery}>筛选</button>
              </div>
            </div>

            <div className="admin-online__toolbar-group">
              <button
                type="button"
                className={`admin-btn${compareOpen || compareFilledCount > 0 ? ' admin-btn--primary' : ''}`}
                onClick={() => { setCompareOpen(open => !open); setCompareAutoOpen(false) }}
              >
                快照对比 ({compareFilledCount}/2)
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--primary"
                disabled={snapshotting}
                onClick={() => void handleCreateSnapshot()}
              >
                {snapshotting ? '采集中…' : '立即采集快照'}
              </button>
              <button
                type="button"
                className="admin-btn"
                disabled={exporting}
                onClick={() => void handleExportCsv()}
              >
                {exporting ? '导出中…' : '导出 CSV'}
              </button>
            </div>
          </div>

          {range === 'custom' && (
            <div className="admin-online__custom-range">
              <span>北京时间区间：</span>
              <input
                type="datetime-local"
                aria-label="开始时间"
                value={customFromDraft}
                onChange={event => setCustomFromDraft(event.target.value)}
              />
              <span>至</span>
              <input
                type="datetime-local"
                aria-label="结束时间"
                value={customToDraft}
                onChange={event => setCustomToDraft(event.target.value)}
              />
              <button type="button" className="admin-btn" onClick={applyCustomRange}>应用筛选</button>
            </div>
          )}

          {notice && (
            <p className={`admin-online__notice is-${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
              {notice.text}
            </p>
          )}

          <div className="admin-online__panel-head">
            <h2>在线机器数量变化趋势</h2>
            <div className="admin-online__readout-wrap">
              <div className="admin-online__readout">
                {activePoint ? (
                  <>
                    <span>{fmtBeijingDateTime(activePoint.sampledAt)} · </span>
                    <strong>{activePoint.onlineCount.toLocaleString('zh-CN')} 台在线</strong>
                    {activePointOsCounts && activePointOsTotal > 0 && (
                      <span>（{formatOsCountsSummary(activePointOsCounts, ' / ')}）</span>
                    )}
                    <span> · {sourceLabel(activePoint.source)}</span>
                  </>
                ) : (
                  seriesData ? '暂无数据' : '等待数据加载…'
                )}
              </div>
              {activePoint && (
                <>
                  <button
                    type="button"
                    className="admin-btn admin-btn--small"
                    disabled={chartLoadingId === activePoint.id}
                    onClick={() => void openChartDevicesModal()}
                  >
                    {chartLoadingId === activePoint.id ? '读取中…' : '查看该时刻设备 ID'}
                  </button>
                  <button
                    type="button"
                    className="admin-btn admin-btn--small admin-online__drag-btn"
                    draggable
                    title="点击加入或按住拖拽到对比窗口"
                    onClick={() => addSnapshotToCompare(activePoint)}
                    onDragStart={event => startSnapshotDrag(event, activePoint)}
                    onDragEnd={endSnapshotDrag}
                  >
                    拖入/加入对比
                  </button>
                </>
              )}
            </div>
          </div>

          {hasKnownOsSeries && points.length > 0 && (
            <div className="admin-online__chart-legend" aria-label="趋势图图例">
              <span><i className="is-total" aria-hidden="true" />总计</span>
              <span><i className="is-windows" aria-hidden="true" />Windows</span>
              <span><i className="is-macos" aria-hidden="true" />macOS</span>
            </div>
          )}
          <div ref={chartBoxRef} className="admin-online__chart-box">
            {points.length === 0 ? (
              <div className="admin-online__chart-empty">
                {!seriesData
                  ? (loading ? '正在加载趋势数据…' : '等待数据加载…')
                  : query
                    ? `没有包含设备 ID “${query}” 的快照记录。`
                    : '当前时间范围内暂无采样数据。系统会在每个整点与半点自动记录在线机器数与设备 ID，也可点击「立即采集快照」立即写入一条测试记录。'}
              </div>
            ) : (
              <svg
                viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                role="img"
                aria-label="在线机器数量趋势图"
                tabIndex={0}
                onKeyDown={event => {
                  if (effectiveActiveIndex === null) return
                  if (event.key === 'ArrowLeft') {
                    event.preventDefault()
                    setActiveIndex(Math.max(0, effectiveActiveIndex - 1))
                  } else if (event.key === 'ArrowRight') {
                    event.preventDefault()
                    setActiveIndex(Math.min(points.length - 1, effectiveActiveIndex + 1))
                  } else if (event.key === 'Home') {
                    event.preventDefault()
                    setActiveIndex(0)
                  } else if (event.key === 'End') {
                    event.preventDefault()
                    setActiveIndex(points.length - 1)
                  }
                }}
              >
                <defs>
                  <linearGradient id="adminOnlineAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.26" />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
                  </linearGradient>
                </defs>
                {yTicks.map(v => {
                  const y = yOf(v)
                  return (
                    <g key={v}>
                      <line
                        x1={padLeft}
                        x2={chartWidth - padRight}
                        y1={y}
                        y2={y}
                        stroke="var(--line)"
                        strokeWidth={v === 0 ? 1.2 : 1}
                        strokeDasharray={v === 0 ? undefined : '3 3'}
                      />
                      <text x={padLeft - 8} y={y} dy="0.35em" textAnchor="end" fill="var(--muted)" fontSize={11}>
                        {v}
                      </text>
                    </g>
                  )
                })}
                {xLabelIndices.map(idx => (
                  <text
                    key={`x-${points[idx].id}`}
                    x={xOf(idx)}
                    y={chartHeight - 10}
                    textAnchor={idx === 0 && points.length > 1 ? 'start' : idx === points.length - 1 && points.length > 1 ? 'end' : 'middle'}
                    fill="var(--muted)"
                    fontSize={11}
                  >
                    {spanT > 36 * HOUR_MS
                      ? fmtBeijingShortDateTime(points[idx].sampledAt)
                      : fmtBeijingTime(points[idx].sampledAt).slice(0, 5)}
                  </text>
                ))}
                {points.length > 1 && (
                  <>
                    <path d={areaPath} fill="url(#adminOnlineAreaGrad)" />
                    <polyline
                      points={coords.join(' ')}
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth={2.2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                    {hasKnownOsSeries && (
                      <>
                        <polyline
                          points={winCoords.join(' ')}
                          fill="none"
                          stroke="var(--ok)"
                          strokeWidth={1.6}
                          strokeDasharray="4 3"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                        <polyline
                          points={macCoords.join(' ')}
                          fill="none"
                          stroke="var(--workbench-secondary)"
                          strokeWidth={1.6}
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                      </>
                    )}
                  </>
                )}
                {effectiveActiveIndex !== null && (
                  <line
                    x1={xOf(effectiveActiveIndex)}
                    x2={xOf(effectiveActiveIndex)}
                    y1={padTop}
                    y2={padTop + plotH}
                    stroke="var(--muted)"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />
                )}
                {points.length <= 160 && points.map((p, idx) => (
                  <circle
                    key={p.id}
                    cx={xOf(idx)}
                    cy={yOf(p.onlineCount)}
                    r={points.length <= 48 ? 3.2 : 2.2}
                    fill={p.source === 'manual' ? 'var(--busy)' : 'var(--accent)'}
                    stroke="var(--panel)"
                    strokeWidth={1.2}
                  />
                ))}
                {activePoint && effectiveActiveIndex !== null && (
                  <>
                    <circle
                      cx={xOf(effectiveActiveIndex)}
                      cy={yOf(activePoint.onlineCount)}
                      r={5.2}
                      fill={activePoint.source === 'manual' ? 'var(--busy)' : 'var(--accent)'}
                      stroke="var(--panel)"
                      strokeWidth={2}
                    />
                    {hasKnownOsSeries && (
                      <>
                        <circle
                          cx={xOf(effectiveActiveIndex)}
                          cy={yOf(activePoint.osCounts?.windows ?? 0)}
                          r={3.8}
                          fill="var(--ok)"
                          stroke="var(--panel)"
                          strokeWidth={1.5}
                        />
                        <circle
                          cx={xOf(effectiveActiveIndex)}
                          cy={yOf(activePoint.osCounts?.macos ?? 0)}
                          r={3.8}
                          fill="var(--workbench-secondary)"
                          stroke="var(--panel)"
                          strokeWidth={1.5}
                        />
                      </>
                    )}
                  </>
                )}
                <rect
                  x={padLeft}
                  y={padTop}
                  width={plotW}
                  height={plotH}
                  fill="transparent"
                  style={{ cursor: 'crosshair' }}
                  onPointerMove={event => {
                    const svg = event.currentTarget.ownerSVGElement
                    if (svg) pickNearestPoint(event.clientX, svg)
                  }}
                  onClick={event => {
                    const svg = event.currentTarget.ownerSVGElement
                    if (svg) pickNearestPoint(event.clientX, svg)
                  }}
                />
              </svg>
            )}
          </div>
        </section>

        {/* History table */}
        <section className="admin-online__panel" aria-label="历史采样明细">
          <div className="admin-online__panel-head">
            <h2>历史采样记录</h2>
            <span className="admin-online__table-meta">共 {total.toLocaleString('zh-CN')} 条记录</span>
          </div>
          <div className="admin-online__table-wrap">
            <table className="admin-online__table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>统计时间（北京时间）</th>
                  <th>在线机器数</th>
                  <th>在线设备 ID</th>
                  <th>采集方式</th>
                  <th>记录写入时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {tableItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="admin-online__table-empty">
                      {loading ? '正在加载…' : '暂无符合条件的记录'}
                    </td>
                  </tr>
                ) : tableItems.map(row => {
                  const devIds = Array.isArray(row.deviceIds) ? row.deviceIds : []
                  const rowOsCounts = resolveOsCounts(devIds, row.deviceOs, row.osCounts)
                  const rowOsTotal = rowOsCounts.windows + rowOsCounts.macos + rowOsCounts.unknown
                  const pct = row.onlineCount === 0 ? 0 : Math.max(4, Math.min(100, Math.round((row.onlineCount / peakForBar) * 100)))
                  return (
                    <tr
                      key={row.id}
                      draggable
                      className={draggingId === row.id ? 'is-dragging' : undefined}
                      onDragStart={event => startSnapshotDrag(event, row)}
                      onDragEnd={endSnapshotDrag}
                    >
                      <td className="admin-mono">#{row.id}</td>
                      <td className="admin-mono">
                        <span className="admin-online__grip" title="拖拽此时间点到右侧对比窗口" aria-hidden="true">⋮⋮</span>
                        <span>{fmtBeijingDateTime(row.sampledAt)}</span>
                      </td>
                      <td>
                        <div className="admin-online__count-wrap">
                          <span className="admin-online__count-cell">
                            <strong>{row.onlineCount.toLocaleString('zh-CN')} 台</strong>
                            <span className="admin-online__bar-track" aria-hidden="true">
                              <span className="admin-online__bar-fill" style={{ width: `${pct}%` }} />
                            </span>
                          </span>
                          {rowOsTotal > 0 && (
                            <div className="admin-online__os-row">
                              {rowOsCounts.windows > 0 && <OsTag os="windows" count={rowOsCounts.windows} />}
                              {rowOsCounts.macos > 0 && <OsTag os="macos" count={rowOsCounts.macos} />}
                              {rowOsCounts.unknown > 0 && <OsTag os="unknown" count={rowOsCounts.unknown} />}
                            </div>
                          )}
                        </div>
                      </td>
                      <td>
                        {devIds.length > 0 ? (
                          <div className="admin-online__devices-cell">
                            {devIds.slice(0, 2).map(did => {
                              const os = deviceOsValue(row.deviceOs, did)
                              return (
                                <span key={did} className="admin-online__device-chip" title={`${did} · ${machineOsFullLabel(os)}`}>
                                  <OsTag os={os} />
                                  <span className="admin-online__device-chip-id admin-mono">{did}</span>
                                </span>
                              )
                            })}
                            <button type="button" className="admin-btn admin-btn--small" onClick={() => openSnapshotModal(row)}>
                              {devIds.length > 2 ? `查看全部 (${devIds.length})` : '详情'}
                            </button>
                          </div>
                        ) : row.onlineCount > 0 ? (
                          <span className="admin-muted">未记录（升级前数据）</span>
                        ) : (
                          <span className="admin-muted">—</span>
                        )}
                      </td>
                      <td>
                        <span className={`admin-online__source-tag ${row.source === 'manual' ? 'is-manual' : 'is-auto'}`}>
                          {sourceLabel(row.source)}
                        </span>
                      </td>
                      <td className="admin-mono admin-muted">{fmtBeijingDateTime(row.createdAt)}</td>
                      <td>
                        <span className="admin-online__row-actions">
                          <button type="button" className="admin-online__ghost-accent" onClick={() => addSnapshotToCompare(row)}>
                            对比
                          </button>
                          <button
                            type="button"
                            className="admin-online__ghost-danger"
                            disabled={deletingId === row.id}
                            onClick={() => void handleDeleteRow(row)}
                          >
                            删除
                          </button>
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="admin-online__pager">
            <span>第 {safePage} / {totalPages} 页</span>
            <div className="admin-online__pager-buttons">
              <button
                type="button"
                className="admin-btn admin-btn--small"
                disabled={safePage <= 1}
                onClick={() => {
                  const next = Math.max(1, safePage - 1)
                  setPage(next)
                  void loadTablePage(next)
                }}
              >
                上一页
              </button>
              <button
                type="button"
                className="admin-btn admin-btn--small"
                disabled={safePage >= totalPages}
                onClick={() => {
                  const next = Math.min(totalPages, safePage + 1)
                  setPage(next)
                  void loadTablePage(next)
                }}
              >
                下一页
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Floating two-snapshot comparison panel */}
      {compareVisible && (
        <aside className={`admin-online-compare${compareAutoOpen ? ' is-drop-ready' : ''}`} aria-label="双时间点快照对比">
          <div className="admin-online-compare__head">
            <div>
              <h3>双时间点快照对比</h3>
              <p>将表格行或趋势图时刻拖入下方两个槽位</p>
            </div>
            <div className="admin-online-compare__head-actions">
              <button type="button" className="admin-btn admin-btn--small" disabled={!slotA && !slotB} onClick={swapCompareSlots}>互换</button>
              <button type="button" className="admin-btn admin-btn--small" disabled={!slotA && !slotB} onClick={clearAllCompareSlots}>清空</button>
              <button type="button" className="admin-btn admin-btn--small" onClick={() => { setCompareOpen(false); setCompareAutoOpen(false) }}>收起</button>
            </div>
          </div>
          <div className="admin-online-compare__slots">
            {renderCompareSlot('a', slotA)}
            {renderCompareSlot('b', slotB)}
          </div>
          {compareWarnings.length > 0 && (
            <p className="admin-online-compare__warning">提示：{compareWarnings.join('；')}。</p>
          )}
          {compareDiff && (
            <div className="admin-online-compare__controls">
              <div className="admin-online-compare__tabs-row">
                <div className="admin-tabs" role="tablist" aria-label="对比维度">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={compareTab === 'diff'}
                    className={compareTab === 'diff' ? 'is-selected' : ''}
                    onClick={() => setCompareTab('diff')}
                  >
                    不同 ID ({compareDiff.onlyA.length + compareDiff.onlyB.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={compareTab === 'same'}
                    className={compareTab === 'same' ? 'is-selected' : ''}
                    onClick={() => setCompareTab('same')}
                  >
                    相同 ID ({compareDiff.same.length})
                  </button>
                </div>
                {compareTab === 'diff' && (
                  <div className="admin-online-compare__subfilters">
                    <button type="button" className={compareDiffScope === 'all' ? 'is-active' : undefined} onClick={() => setCompareDiffScope('all')}>
                      全部 ({compareDiff.onlyA.length + compareDiff.onlyB.length})
                    </button>
                    <button type="button" className={compareDiffScope === 'onlyA' ? 'is-active' : undefined} onClick={() => setCompareDiffScope('onlyA')}>
                      仅时间点 A ({compareDiff.onlyA.length})
                    </button>
                    <button type="button" className={compareDiffScope === 'onlyB' ? 'is-active' : undefined} onClick={() => setCompareDiffScope('onlyB')}>
                      仅时间点 B ({compareDiff.onlyB.length})
                    </button>
                  </div>
                )}
              </div>
              <div className="admin-online-compare__search-row">
                <input
                  type="search"
                  className="admin-mono"
                  placeholder="在对比结果中筛选设备 ID…"
                  aria-label="在对比结果中筛选设备 ID"
                  value={compareFilter}
                  onChange={event => setCompareFilter(event.target.value)}
                />
                <button
                  type="button"
                  className="admin-btn admin-btn--small"
                  disabled={compareEntries.length === 0}
                  onClick={() => void copyText(compareEntries.map(e => e.id).join('\n'), 'compare-all')}
                >
                  {copiedKey === 'compare-all' ? '已复制' : '复制结果'}
                </button>
                <button type="button" className="admin-btn admin-btn--small" onClick={handleExportCompareCsv}>
                  导出对比
                </button>
              </div>
            </div>
          )}
          <div className="admin-online-compare__body">
            {!slotA || !slotB ? (
              <div className="admin-online-empty-box">请拖入两个快照时间点（也可点击表格或图表上的“对比”），即可统计相同与不同的设备 ID。</div>
            ) : (slotA.loading || slotB.loading) ? (
              <div className="admin-online-empty-box">正在加载快照设备明细…</div>
            ) : compareEntries.length === 0 ? (
              <div className="admin-online-empty-box">
                {compareFilter.trim()
                  ? '没有匹配的设备 ID'
                  : compareTab === 'same'
                    ? '这两个时间点没有同时在线的相同设备 ID'
                    : '这两个时间点的在线设备 ID 完全一致，没有差异'}
              </div>
            ) : compareEntries.map(entry => {
              const rowKey = `cmp-${entry.kind}-${entry.id}`
              return (
                <div key={rowKey} className="admin-online-device-row">
                  <div className="admin-online-device-row__left">
                    <OsTag os={deviceOsValue(compareDeviceOs, entry.id)} />
                    <span className="admin-online-device-row__id admin-mono">{entry.id}</span>
                    <span className={`admin-online-compare__diff-badge ${entry.kind === 'same' ? 'is-same' : entry.kind === 'onlyA' ? 'is-only-a' : 'is-only-b'}`}>
                      {entry.kind === 'same' ? 'A & B 相同' : entry.kind === 'onlyA' ? '仅在时间点 A' : '仅在时间点 B'}
                    </span>
                  </div>
                  <button type="button" className="admin-btn admin-btn--small" onClick={() => void copyText(entry.id, rowKey)}>
                    {copiedKey === rowKey ? '已复制' : '复制'}
                  </button>
                </div>
              )
            })}
          </div>
        </aside>
      )}

      {/* Device IDs modal */}
      {modal && (
        <div
          className="admin-online-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-online-modal-title"
          onClick={event => { if (event.target === event.currentTarget) setModal(null) }}
        >
          <div className="admin-online-modal__card">
            <div className="admin-online-modal__head">
              <div>
                <h3 id="admin-online-modal-title">{modal.title}</h3>
                <p>{modal.subtitle}</p>
              </div>
              <button type="button" className="admin-btn" onClick={() => setModal(null)}>关闭</button>
            </div>
            <div className="admin-online-modal__tools">
              <div className="admin-tabs admin-online-modal__os-tabs" role="group" aria-label="按系统筛选">
                {([
                  ['all', `全部 (${modal.ids.length})`],
                  ['windows', `Win (${modalOsCounts.windows})`],
                  ['macos', `Mac (${modalOsCounts.macos})`],
                  ...(modalOsCounts.unknown > 0 || modalOsFilter === 'unknown' ? [['unknown', `未知 (${modalOsCounts.unknown})`]] : [])
                ] as [OnlineOsFilter, string][]).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={modalOsFilter === key}
                    className={modalOsFilter === key ? 'is-selected' : ''}
                    onClick={() => setModalOsFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                ref={modalFilterRef}
                type="search"
                className="admin-mono"
                placeholder="在当前列表内筛选设备 ID…"
                aria-label="在当前列表内筛选设备 ID"
                value={modalFilter}
                onChange={event => setModalFilter(event.target.value)}
              />
              <button
                type="button"
                className="admin-btn admin-btn--primary"
                disabled={modalFilteredIds.length === 0}
                onClick={() => void copyText(modalFilteredIds.join('\n'), 'modal-all')}
              >
                {copiedKey === 'modal-all' ? '已复制' : '复制全部 ID'}
              </button>
            </div>
            <div className="admin-online-modal__body">
              {modalFilteredIds.length === 0 ? (
                <div className="admin-online-empty-box">
                  {modal.ids.length === 0 ? modal.emptyText : '没有匹配的设备 ID'}
                </div>
              ) : modalFilteredIds.map(id => {
                const rowKey = `modal-${id}`
                return (
                  <div key={id} className="admin-online-device-row">
                    <div className="admin-online-device-row__left">
                      <OsTag os={deviceOsValue(modal.deviceOs, id)} />
                      <span className="admin-online-device-row__id admin-mono">{id}</span>
                    </div>
                    <button type="button" className="admin-btn admin-btn--small" onClick={() => void copyText(id, rowKey)}>
                      {copiedKey === rowKey ? '已复制' : '复制'}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
