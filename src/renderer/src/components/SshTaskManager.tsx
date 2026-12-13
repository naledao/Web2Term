import { memo, useEffect, useState } from 'react'
import type { SshStatus } from '@shared/types'
import type { SshGpu, SshMonitorSample, SshProcess } from '@shared/ssh-monitor'
import './SshTaskManager.css'

interface Props {
  sessionId: string
  hostId: string
  connectionId: string
  name: string
  target: string
  status: SshStatus
  visible: boolean
}

interface Reading {
  at: number
  run: string
  sample: SshMonitorSample
}

const WINDOW_MS = 60_000

function size(bytes: number | null): string {
  if (bytes === null) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let i = 0
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++ }
  return `${Number(bytes.toFixed(i > 0 && bytes < 100 ? 1 : 0))} ${units[i]}`
}

function percent(value: number | null): string {
  return value === null ? '—' : `${Number(value.toFixed(1))}%`
}

function ratio(used: number | null, total: number | null): number | null {
  return used === null || !total ? null : Math.min(100, used / total * 100)
}

/** A common time and percentage scale keeps devices comparable. Never join
 * points across a missing reading, a pause or a suspended SSH channel. */
function Metric({ title, detail, history, value, tone }: {
  title: string
  detail: string
  history: Reading[]
  value: (sample: SshMonitorSample) => number | null
  tone: 'cpu' | 'ram' | 'gpu' | 'vram'
}) {
  const last = history[history.length - 1]
  const current = value(last.sample)
  const segments: string[][] = []
  let line: string[] | null = null
  let run = ''
  for (const point of history) {
    const amount = value(point.sample)
    if (amount === null) { line = null; continue }
    if (line === null || run !== point.run) {
      line = []
      segments.push(line)
      run = point.run
    }
    const x = 180 - (last.at - point.at) * 180 / WINDOW_MS
    line.push(`${x.toFixed(1)},${(43 - amount * 0.4).toFixed(1)}`)
  }
  return <div className="ssh-metric" data-tone={tone}>
    <div className="ssh-metric__value"><span>{title}</span><strong>{percent(current)}</strong></div>
    <div className="ssh-metric__detail" title={detail}>{detail}</div>
    <svg viewBox="0 0 180 46" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 3H180 M0 23H180 M0 43H180" stroke="var(--border)" fill="none" strokeDasharray="2 3" />
      {segments.map((points, index) => {
        const firstX = points[0].split(',')[0]
        const lastX = points[points.length - 1].split(',')[0]
        return <g key={index}>
          <polygon points={`${firstX},44 ${points.join(' ')} ${lastX},44`} fill="currentColor" opacity=".13" />
          <polyline points={points.join(' ')} stroke="currentColor" fill="none" strokeWidth="1.7" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </g>
      })}
      {current !== null ? <circle cx="180" cy={43 - current * 0.4} r="2.4" fill="currentColor" /> : null}
    </svg>
  </div>
}

function GpuMetrics({ card, history }: { card: SshGpu; history: Reading[] }) {
  const get = (sample: SshMonitorSample) => sample.gpus.find(item => item.id === card.id && item.name === card.name)
  const peak = Math.max(...history.map(point => get(point.sample)?.util ?? 0))
  return <div className="ssh-monitor__device">
    <div className="ssh-monitor__device-name"><strong>{card.id}</strong><span title={card.name}>{card.name}</span></div>
    <div className="ssh-monitor__pair">
      <Metric title="GPU" tone="gpu" history={history} value={sample => get(sample)?.util ?? null}
        detail={card.util === null ? '驱动未报告利用率' : `峰值 ${percent(peak)}`} />
      <Metric title="显存" tone="vram" history={history} value={sample => {
        const gpu = get(sample)
        return gpu ? ratio(gpu.used, gpu.total) : null
      }} detail={card.used === null && !card.total ? '未报告独立显存' : `${size(card.used)} / ${size(card.total)}`} />
    </div>
  </div>
}

type SortKey = 'cpu' | 'rss' | 'vram'
const columns: Record<SortKey, string> = { cpu: 'CPU', rss: '内存', vram: '显存' }
function Processes({ sample }: { sample: SshMonitorSample }) {
  const [sort, setSort] = useState<SortKey>('cpu')
  const nvidia = sample.gpus.some(gpu => gpu.id.startsWith('GPU '))
  const heading = (key: SortKey) => <th scope="col" aria-sort={sort === key ? 'descending' : 'none'}>
    <button type="button" onClick={() => setSort(key)} title={`按${columns[key]}占用从高到低排列`}>
      {columns[key]}{sort === key ? ' ↓' : ''}
    </button>
  </th>
  const score = (row: SshProcess) => row[sort] ?? -1
  const rows = sample.processes.filter(row => row[sort] !== null)
    .sort((a, b) => score(b) - score(a) || (b.rss ?? 0) - (a.rss ?? 0) || a.pid - b.pid).slice(0, 20)
  return <section className="ssh-processes" aria-label="进程排行">
    <div className="ssh-monitor__section"><strong>进程 · {sample.processCount}</strong><span>{columns[sort]}占用前 20</span></div>
    <p>单个逻辑核满载为 100%，内存按 RSS 统计。{nvidia ? '显存只统计 NVIDIA 计算进程，多卡合计。' : ''}</p>
    <table>
      <thead><tr><th scope="col">进程名</th><th scope="col">PID</th>{heading('cpu')}{heading('rss')}
        {nvidia || sort === 'vram' ? heading('vram') : null}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.pid}>
        <td title={row.name}>{row.name}</td><td>{row.pid}</td>
        <td data-active={sort === 'cpu'}>{percent(row.cpu)}</td>
        <td data-active={sort === 'rss'}>{size(row.rss)}</td>
        {nvidia || sort === 'vram' ? <td data-active={sort === 'vram'}>{size(row.vram)}</td> : null}
      </tr>)}</tbody>
    </table>
    {!rows.length && !(sort === 'vram' && sample.nvidiaError) ? <p>{sort === 'vram' ? '未检测到可读取显存占用的 NVIDIA 计算进程。' : '没有可读取的进程数据。'}</p> : null}
  </section>
}

function SshTaskManager({ sessionId, hostId, connectionId, name, target, status, visible }: Props) {
  const [foreground, setForeground] = useState(!document.hidden)
  const [period, setPeriod] = useState(2000)
  const [paused, setPaused] = useState(false)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [history, setHistory] = useState<Reading[]>([])
  const [waiting, setWaiting] = useState(true)

  useEffect(() => {
    const change = () => setForeground(!document.hidden)
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])

  useEffect(() => {
    if (status !== 'connected') {
      setHistory([])
      setError('')
      setPaused(false)
      return
    }
    if (!visible || !foreground || paused) return
    let cancelled = false
    const request = { sessionId, hostId, connectionId, monitorId: crypto.randomUUID() }
    setError('')
    setWaiting(true)
    const poll = async (): Promise<void> => {
      const started = performance.now()
      try {
        const result = await window.api.readSshMonitor(request)
        if (cancelled) return
        if ('error' in result) { setError(result.error); return }
        const reading = { at: Date.now(), run: request.monitorId, sample: result.sample }
        setHistory(previous => [...previous.filter(point => point.at <= reading.at && point.at >= reading.at - WINDOW_MS).slice(-60), reading])
        setWaiting(false)
        timer = window.setTimeout(poll, Math.max(250, period - (performance.now() - started)))
      } catch {
        if (!cancelled) setError('无法读取远程资源，请检查 SSH 连接。')
      }
    }
    let timer = window.setTimeout(poll, 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      window.api.stopSshMonitor(request)
    }
  }, [sessionId, hostId, connectionId, status, visible, foreground, paused, period, retry])

  const latest = history.at(-1)
  const sample = latest?.sample
  const connected = status === 'connected'
  const live = connected && !error && !paused && !waiting
  const state = !connected ? (status === 'connecting' ? '连接中' : '已断开')
    : error ? '已停止' : paused ? '已暂停' : waiting ? '采集中' : '实时'
  return <section className="ssh-monitor panel__view" hidden={!visible} aria-label="SSH 任务管理器">
    <header className="ssh-monitor__header">
      <div className="ssh-monitor__host">
        <strong title={target}>{name || target}</strong>
        <span data-live={live}>{state}{latest ? ` · ${new Date(latest.at).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}</span>
      </div>
      <select aria-label="刷新间隔" value={period} onChange={event => setPeriod(Number(event.target.value))} disabled={!connected || !!error}>
        <option value={1000}>1 秒</option><option value={2000}>2 秒</option><option value={5000}>5 秒</option>
      </select>
      {error ? <button type="button" onClick={() => { setHistory([]); setError(''); setWaiting(true); setRetry(value => value + 1) }}>重试</button>
        : <button type="button" disabled={!connected || !sample} onClick={() => setPaused(value => !value)}>{paused ? '继续' : '暂停'}</button>}
    </header>
    {!connected ? <p className="ssh-monitor__notice" role="status">{status === 'connecting'
      ? '正在连接 SSH 主机，连接后将自动刷新。' : 'SSH 已断开，请在终端操作中重新连接。'}</p> : <>
      {error ? <p className="ssh-monitor__notice" role="alert">{error}{sample ? ' 当前显示上次采集的数据。' : ''}</p> : null}
      {!sample && !error ? <p className="ssh-monitor__notice" role="status">正在读取远程主机的资源占用…</p> : null}
      {sample ? <div className="ssh-monitor__scroll">
        <div className="ssh-monitor__section"><strong>资源占用</strong><span>最近 60 秒</span></div>
        <div className="ssh-monitor__devices">
          <div className="ssh-monitor__pair">
            <Metric title="CPU" tone="cpu" detail={`${sample.cores} 个逻辑核`} history={history} value={s => s.cpu} />
            <Metric title="内存" tone="ram" detail={`${size(sample.memoryUsed)} / ${size(sample.memoryTotal)}`} history={history}
              value={s => ratio(s.memoryUsed, s.memoryTotal)} />
          </div>
          {sample.gpus.map(card => <GpuMetrics key={card.id} card={card} history={history} />)}
        </div>
        {sample.nvidiaError ? <p className="ssh-monitor__notice">nvidia-smi 查询失败或超时，请检查远端 NVIDIA 驱动。</p>
          : !sample.gpus.length ? <p className="ssh-monitor__notice">未检测到可读取的 GPU。支持 NVIDIA（nvidia-smi）和 AMD（amdgpu）。</p> : null}
        <Processes sample={sample} />
      </div> : null}
    </>}
  </section>
}

export default memo(SshTaskManager)
