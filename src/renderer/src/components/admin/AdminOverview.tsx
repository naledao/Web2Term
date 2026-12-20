import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react'
import type { AdminDailyCount, AdminStats } from '../../../../shared/admin'
import { RELEASE_NOTE_PLATFORM_LABELS } from '../../../../shared/release-notes'
import MacIcon from '../MacIcon'
import AdminRefresh from './AdminRefresh'
import VersionReach, { beijingDay } from './VersionReach'

export type AdminJump =
  | { section: 'feedback'; status?: number | null }
  | { section: 'release-notes'; status?: number | null; noteId?: string }
  | { section: 'users'; enabled?: boolean | null }
  | { section: 'machines' }
  | { section: 'online-machines' }

const time = (value: number): string => new Date(value).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
const percent = (part: number, total: number): string => total ? `${Math.round((part / total) * 1000) / 10}%` : '—'

interface Tile { label: string; value: number | null; hint?: string; jump?: AdminJump; tone?: 'attention' }

function TileGroup({ title, icon, tiles, onJump }: {
  title: string; icon?: ComponentProps<typeof MacIcon>['name']; tiles: Tile[]; onJump(jump: AdminJump): void
}) {
  return <section className="admin-overview__group" aria-label={title}>
    <h2>{icon && <MacIcon name={icon} size={16} />}{title}</h2>
    <div className="admin-overview__tiles">{tiles.map(tile => {
      const body = <><span className="admin-tile__label">{tile.label}</span><strong className="admin-tile__value">{tile.value?.toLocaleString('zh-CN') ?? '—'}</strong>
        {tile.hint && <span className={`admin-tile__hint${tile.value === null ? ' is-unavailable' : ''}`}>{tile.hint}</span>}
        {icon && tile.jump && <MacIcon name="ChevronRight" size={13} />}</>
      return tile.jump
        ? <button key={tile.label} type="button" className={`admin-tile is-link${tile.tone === 'attention' && (tile.value ?? 0) > 0 ? ' is-attention' : ''}`} onClick={() => onJump(tile.jump!)}>{body}</button>
        : <div key={tile.label} className="admin-tile" title={tile.hint}>{body}</div>
    })}</div>
  </section>
}

function DailyBars({ data, releases }: { data: AdminDailyCount[]; releases?: AdminStats['machines']['noteReach'] }) {
  const mac = releases !== undefined
  const releaseDays = new Map<string, string[]>()
  for (const note of releases ?? []) {
    const day = beijingDay(note.publishedAt)
    releaseDays.set(day, [...(releaseDays.get(day) ?? []), `${RELEASE_NOTE_PLATFORM_LABELS[note.platform]} v${note.version}`])
  }
  const [hover, setHover] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const plot = useRef<HTMLDivElement>(null)
  const [{ width, height }, setSize] = useState({ width: 720, height: 180 })
  // Match SVG units to CSS pixels so a wide window doesn't magnify the labels or bars.
  useEffect(() => {
    if (!mac || !plot.current) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width && height) setSize({ width, height })
    })
    observer.observe(plot.current)
    return () => observer.disconnect()
  }, [mac])

  const max = Math.max(1, ...data.map(item => item.count))
  const step = Math.ceil(max / 3)
  const scaleMax = Math.ceil(max / step) * step
  const ticks = Array.from({ length: scaleMax / step + 1 }, (_, index) => index * step)
  const left = mac ? Math.max(28, String(scaleMax).length * 8 + 10) : 32
  const right = mac ? 18 : 8, top = 12, bottom = mac ? 39 : 26
  const plotWidth = width - left - right, plotHeight = height - top - bottom
  const slot = plotWidth / Math.max(1, data.length)
  const barWidth = mac ? Math.min(data.length <= 7 ? 44 : 28, slot * 0.66) : Math.max(2, slot - 2)
  const y = (value: number): number => top + plotHeight - (value / scaleMax) * plotHeight
  const bar = (index: number, value: number): string => {
    const x = left + index * slot + (slot - barWidth) / 2
    const h = Math.max(0, (value / scaleMax) * plotHeight)
    if (h <= 0) return ''
    const r = Math.min(4, barWidth / 2, h)
    const base = top + plotHeight
    return `M${x},${base}V${base - h + r}Q${x},${base - h} ${x + r},${base - h}H${x + barWidth - r}Q${x + barWidth},${base - h} ${x + barWidth},${base - h + r}V${base}Z`
  }
  const cursor = hover ?? focused ?? (mac ? data.length - 1 : null)
  const active = cursor !== null ? data[cursor] : null
  const center = (index: number): number => left + (index + 0.5) * slot
  const dateLabels = new Set(Array.from({ length: 5 }, (_, i) => Math.round(i * (data.length - 1) / 4)))
  const showDate = (index: number): boolean => mac ? dateLabels.has(index) : index % 7 === data.length % 7 || index === data.length - 1
  return <figure className="admin-chart">
    <div className="admin-chart__plot" ref={plot}>
      <svg viewBox={`0 0 ${width} ${height}`} role={mac ? 'group' : 'img'} aria-label={`近 ${data.length} 天每日首次阅读的机器数`} onMouseLeave={() => setHover(null)}>
        {ticks.map(value => <g key={value}>
          <line x1={left} x2={width - right} y1={y(value)} y2={y(value)} className={value === 0 ? 'admin-chart__baseline' : 'admin-chart__grid'} />
          <text x={left - 6} y={y(value)} dy="0.32em" textAnchor="end" className="admin-chart__tick">{value}</text>
        </g>)}
        {data.map((item, index) => <g key={item.date}>
          <path d={bar(index, item.count)} className={`admin-chart__bar${cursor === index ? ' is-active' : ''}`} />
          {releaseDays.has(item.date) && <circle cx={center(index)} cy={height - bottom + 10} r={3} fill="var(--ok)" />}
        </g>)}
        {data.map((item, index) => showDate(index)
          ? <text key={`label-${item.date}`} x={center(index)} y={height - 8} textAnchor="middle" className="admin-chart__tick">{item.date.slice(5)}</text> : null)}
        {data.map((item, index) => <rect key={`hit-${item.date}`} x={left + index * slot} y={top} width={slot} height={plotHeight + (mac ? 16 : 0)}
          fill="transparent" onMouseEnter={() => setHover(index)} tabIndex={!mac || index === (focused ?? data.length - 1) ? 0 : -1}
          onFocus={() => { setHover(null); setFocused(index) }} onBlur={() => setFocused(null)}
          onKeyDown={event => {
            if (!mac || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
            event.preventDefault()
            const next = event.key === 'ArrowLeft' ? event.currentTarget.previousElementSibling : event.currentTarget.nextElementSibling
            if (next instanceof SVGRectElement) next.focus()
          }}
          aria-label={`${item.date}：首次阅读 ${item.count} 台 ${releaseDays.get(item.date)?.join('、') ?? ''}`} />)}
      </svg>
      {!mac && active && cursor !== null ? <div className="admin-chart__tooltip" role="status"
        style={{ left: `${center(cursor) / width * 100}%` }}>
        <span>{active.date}</span><strong>{active.count} 台</strong>
      </div> : null}
    </div>
    {mac && active && <div className="admin-trend__readout">
      <span>{active.date.slice(5)}　首次阅读 <strong>{active.count.toLocaleString('zh-CN')} 台</strong></span>
      {data.some(day => releaseDays.has(day.date)) && <span className="admin-trend__marker">
        {releaseDays.has(active.date) ? `发布 ${releaseDays.get(active.date)!.join('、')}` : `最近 ${releases.length} 条说明的发布日`}
      </span>}
    </div>}
    <details className="admin-chart__table">
      <summary>查看数据表</summary>
      <table><thead><tr><th>日期</th>{mac && <th>近期发布</th>}<th>{mac ? '首次阅读（台）' : '新增机器'}</th></tr></thead>
        <tbody>{data.map(item => <tr key={item.date}><td>{item.date}</td>{mac && <td>{releaseDays.get(item.date)?.join('、')}</td>}<td>{item.count}</td></tr>)}</tbody></table>
    </details>
  </figure>
}

export default function AdminOverview({ active, mac, onJump }: { active: boolean; mac: boolean; onJump(jump: AdminJump): void }) {
  const alive = useRef(true)
  const request = useRef(0)
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [blocked, setBlocked] = useState('')
  const [loadedAt, setLoadedAt] = useState(0)

  const load = useCallback(async (): Promise<void> => {
    const revision = ++request.current
    setLoading(true); setError('')
    try {
      const result = await window.api.getAdminStats()
      if (!alive.current || revision !== request.current) return
      if (!result.ok) {
        if (result.loginRequired || result.forbidden) setBlocked(result.message)
        else setError(result.message)
        return
      }
      setBlocked(''); setStats(result.value); setLoadedAt(Date.now())
    } catch { if (alive.current && revision === request.current) setError('读取统计失败，请重试。') }
    finally { if (alive.current && revision === request.current) setLoading(false) }
  }, [])

  // StrictMode remounts in development: set the flag on every mount, not only at creation.
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // Refresh whenever the overview is shown again, at most once every 30 seconds.
  useEffect(() => { if (active && Date.now() - loadedAt > 30_000) void load() }, [active, load, loadedAt])

  if (blocked) {
    return <section className="admin-page admin-page--blocked" role="alert">
      <h1>无法读取概览</h1><p>{blocked}</p>
      <button type="button" className="admin-btn" onClick={() => { setBlocked(''); void load() }}>重试</button>
    </section>
  }

  return <section className="admin-page admin-overview">
    <header className="admin-page__header">
      <div><h1>{mac ? '运营概览' : '概览'}</h1>
        {stats && <button type="button" className={`admin-overview__online${mac ? '' : ' admin-overview__online-btn'}`}
          data-online={stats.onlineDesktopDevices !== null && stats.onlineDesktopDevices > 0 || undefined}
          title={stats.onlineDesktopDevices === null ? '当前后端版本不支持此统计' : '查看在线机器统计'}
          onClick={() => onJump({ section: 'online-machines' })}>
          {stats.onlineDesktopDevices === null ? '在线设备 —' : `${stats.onlineDesktopDevices.toLocaleString('zh-CN')} 台在线`}
        </button>}
        <p className="admin-muted">{loadedAt ? `更新于 ${new Date(loadedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '后端运行情况一览'}</p></div>
      <AdminRefresh loading={loading} onClick={() => void load()} />
    </header>
    {error ? <div className="admin-error" role="alert">{error}<button type="button" className="admin-btn admin-btn--small" onClick={() => void load()}>重试</button></div> : null}
    {!stats ? (!error ? <p className="admin-empty" role="status">正在加载…</p> : null) : <div className="admin-overview__scroll">
      {mac ? <>
        <TrendOverview stats={stats} onJump={onJump} />
        <VersionReach machines={stats.machines} onJump={onJump} />
        <details className="admin-overview__more"><summary>全部统计</summary>
          <OverviewMetrics stats={stats} mac onJump={onJump} />
        </details>
      </> : <>
        <OverviewMetrics stats={stats} mac={false} onJump={onJump} />
        <MachineReports machines={stats.machines} />
      </>}
    </div>}
  </section>
}

function TrendOverview({ stats, onJump }: { stats: AdminStats; onJump(jump: AdminJump): void }) {
  const [period, setPeriod] = useState<7 | 30>(30)
  const { machines, users, releaseNotes, feedback } = stats
  const days = machines.dailyNew.slice(-period)
  const total = days.reduce((sum, day) => sum + day.count, 0)
  return <>
    <div className="admin-trend">
      <section className="admin-trend__main">
        <div className="admin-report-heading">
          <h2>首次阅读更新说明的机器</h2>
          <div className="admin-tabs" role="group" aria-label="首读统计周期">
            {([7, 30] as const).map(value => <button key={value} type="button" aria-pressed={period === value}
              className={period === value ? 'is-selected' : ''} onClick={() => setPeriod(value)}>{value} 天</button>)}
          </div>
        </div>
        {days.length ? <>
          <div className="admin-trend__total"><strong>{total.toLocaleString('zh-CN')}</strong> 台
            <span>{days[0].date.slice(5)} 至 {days[days.length - 1].date.slice(5)} · 北京时间</span>
          </div>
          <DailyBars key={period} data={days} releases={machines.noteReach} />
        </> : <p className="admin-empty">暂无每日首读数据</p>}
      </section>
      <aside className="admin-trend__summary" aria-label="运营摘要">
        <button type="button" onClick={() => onJump({ section: 'machines' })}>
          <span>读过更新说明 <MacIcon name="ChevronRight" /></span><strong>{machines.total.toLocaleString('zh-CN')} 台</strong>
          <span>近 7 天 {machines.read7d} 台 · 近 30 天 {machines.read30d} 台</span>
        </button>
        <button type="button" onClick={() => onJump({ section: 'users', enabled: null })}>
          <span>用户总数 <MacIcon name="ChevronRight" /></span><strong>{users.total.toLocaleString('zh-CN')}</strong>
          <span>近 7 天新增 {users.new7d} 人 · 上线 {users.online7d} 人</span>
        </button>
        <button type="button" onClick={() => onJump({ section: 'release-notes', status: 1 })}>
          <span>已发布更新说明 <MacIcon name="ChevronRight" /></span><strong>{releaseNotes.published.toLocaleString('zh-CN')} 条</strong>
          <span>预约 {releaseNotes.scheduled} 份 · 草稿 {releaseNotes.drafts} 份</span>
        </button>
      </aside>
    </div>
    {(feedback.pending > 0 || feedback.inProgress > 0 || releaseNotes.drafts > 0) && <div className="admin-trend__queue">
      {feedback.pending > 0 && <button type="button" onClick={() => onJump({ section: 'feedback', status: 0 })}><MacIcon name="MessageSquare" />待处理反馈 {feedback.pending} 条</button>}
      {feedback.inProgress > 0 && <button type="button" onClick={() => onJump({ section: 'feedback', status: 1 })}><MacIcon name="MessageSquare" />处理中 {feedback.inProgress} 条</button>}
      {releaseNotes.drafts > 0 && <button type="button" onClick={() => onJump({ section: 'release-notes', status: 0 })}><MacIcon name="SquarePen" />更新说明草稿 {releaseNotes.drafts} 份</button>}
    </div>}
  </>
}

function OverviewMetrics({ stats, mac, onJump }: { stats: AdminStats; mac: boolean; onJump(jump: AdminJump): void }) {
  const onlineDevices: Tile = {
    label: mac ? '在线桌面设备' : '在线设备', value: stats.onlineDesktopDevices,
    jump: { section: 'online-machines' },
    hint: stats.onlineDesktopDevices === null ? '当前后端版本不支持此统计' : '正在运行并连接到后端的 Web2Term 桌面设备'
  }

  return (
    <div className="admin-overview__metrics">
      <TileGroup title="反馈" icon={mac ? 'MessageSquare' : undefined} onJump={onJump} tiles={[
        { label: '待处理', value: stats.feedback.pending, jump: { section: 'feedback', status: 0 }, tone: 'attention' },
        { label: '处理中', value: stats.feedback.inProgress, jump: { section: 'feedback', status: 1 } },
        { label: '近 7 天新增', value: stats.feedback.new7d, jump: { section: 'feedback', status: null } },
        { label: '累计', value: stats.feedback.total, jump: { section: 'feedback', status: null } }
      ]} />
      <TileGroup title="用户" icon={mac ? 'UserRound' : undefined} onJump={onJump} tiles={[
        { label: '用户总数', value: stats.users.total, jump: { section: 'users', enabled: null } },
        { label: '近 7 天新增', value: stats.users.new7d },
        { label: '近 7 天上线', value: stats.users.online7d, hint: '按最近上线时间统计' },
        { label: '已禁用', value: stats.users.disabled, jump: { section: 'users', enabled: false } },
        ...(mac ? [] : [onlineDevices])
      ]} />
      <TileGroup title="更新说明" icon={mac ? 'FileText' : undefined} onJump={onJump} tiles={[
        { label: '已发布', value: stats.releaseNotes.published, jump: { section: 'release-notes', status: 1 } },
        { label: '预约中', value: stats.releaseNotes.scheduled, jump: { section: 'release-notes', status: 1 } },
        { label: '草稿', value: stats.releaseNotes.drafts, jump: { section: 'release-notes', status: 0 } },
        { label: '已下线', value: stats.releaseNotes.offline, jump: { section: 'release-notes', status: 2 } }
      ]} />
      <TileGroup title={mac ? '客户端' : '机器（看过更新说明的客户端）'} icon={mac ? 'Monitor' : undefined} onJump={onJump} tiles={[
        { label: mac ? '已读机器总数' : '机器总数', value: stats.machines.total, jump: { section: 'machines' } },
        { label: '近 7 天看过', value: stats.machines.read7d, jump: { section: 'machines' } },
        { label: '近 30 天看过', value: stats.machines.read30d, jump: { section: 'machines' } },
        ...(mac ? [onlineDevices] : [])
      ]} />
    </div>
  )
}

function MachineReports({ machines }: { machines: AdminStats['machines'] }) {
  return (
    <div className="admin-overview__reports">
      <section className="admin-overview__group admin-overview__trend">
        <h2>近 30 天每日新增机器</h2>
        <p className="admin-muted admin-overview__note">按每台机器第一次阅读更新说明的日期（北京时间）统计。</p>
        <DailyBars data={machines.dailyNew} />
      </section>
      <section className="admin-overview__group admin-overview__coverage">
        <h2>最近更新说明的阅读覆盖</h2>
        {machines.noteReach.length ? <table className="admin-reach">
          <thead><tr><th>版本</th><th>平台</th><th>标题</th><th>发布日期</th><th>已读机器</th><th className="admin-reach__bar-head">覆盖率</th></tr></thead>
          <tbody>{machines.noteReach.map(item => <tr key={item.id}>
            <td title={`v${item.version}`}>v{item.version}</td><td>{RELEASE_NOTE_PLATFORM_LABELS[item.platform]}</td><td className="admin-reach__title" title={item.title}>{item.title}</td><td>{time(item.publishedAt)}</td>
            <td>{item.readCount.toLocaleString('zh-CN')}</td>
            <td><span className="admin-reach__bar"><span style={{ width: `${machines.total ? Math.min(100, (item.readCount / machines.total) * 100) : 0}%` }} /></span>
              <span className="admin-reach__pct">{percent(item.readCount, machines.total)}</span></td>
          </tr>)}</tbody>
        </table> : <p className="admin-empty">还没有已发布的更新说明</p>}
      </section>
    </div>
  )
}
