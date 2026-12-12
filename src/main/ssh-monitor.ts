import type { Client, ClientChannel } from 'ssh2'
import type { SshMonitorSample } from '../shared/ssh-monitor'
import sampler from './ssh-monitor/sampler.py?raw'

// Keep the script out of ps and shell history. Only the byte count, computed
// from the bundled source, is interpolated. Subsequent stdin lines request one sample.
const command = `exec python3 -I -S -B -u -c 'import sys; sys.version_info >= (3, 6) or sys.exit(78); exec(sys.stdin.buffer.read(${Buffer.byteLength(sampler)}))'`
const MARKER = 'W2T-MON '
const INVALID = '远程主机返回了无效的资源数据。'
const CLOSED = '资源采集已停止。'
const EXIT_ERRORS: Record<number, string> = {
  72: '任务管理器目前只支持 Linux 主机。',
  73: '无法读取 Linux 系统信息，请检查 /proc 的挂载和访问权限。',
  78: '远程主机需要 Python 3.6 或更高版本。',
  126: '无法启动 python3，请检查远程主机上的执行权限。',
  127: '远程主机未找到 python3，请确认已安装 Python 3.6 或更高版本并加入 PATH。'
}

function metric(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) throw new Error(INVALID)
  return value
}

function optional(value: unknown, max?: number): number | null {
  return value === null ? null : metric(value, max)
}

function label(value: unknown): string {
  if (typeof value !== 'string' || value.length > 128) throw new Error(INVALID)
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
}

/** Only forward known, bounded fields from the untrusted remote stdout. */
export function parseMonitorSample(line: string): SshMonitorSample {
  const data = JSON.parse(line)
  if (!Array.isArray(data?.gpus) || data.gpus.length > 64 ||
      !Array.isArray(data.processes) || data.processes.length > 60 ||
      !Number.isSafeInteger(data.cores) || data.cores < 1 ||
      !Number.isSafeInteger(data.processCount) || data.memoryTotal <= 0) throw new Error(INVALID)
  return {
    cpu: optional(data.cpu, 100),
    cores: data.cores,
    memoryTotal: metric(data.memoryTotal),
    memoryUsed: metric(data.memoryUsed, data.memoryTotal),
    nvidiaError: data.nvidiaError === true,
    gpus: data.gpus.map((card: SshMonitorSample['gpus'][number]) => ({
      id: label(card.id), name: label(card.name), util: optional(card.util, 100),
      used: optional(card.used), total: optional(card.total)
    })),
    processCount: metric(data.processCount),
    processes: data.processes.map((row: SshMonitorSample['processes'][number]) => {
      if (!Number.isSafeInteger(row.pid) || row.pid < 1) throw new Error(INVALID)
      return { pid: row.pid, name: label(row.name), cpu: optional(row.cpu), rss: optional(row.rss), vram: optional(row.vram) }
    })
  }
}

interface Run {
  id: string
  stream?: ClientChannel
  timer?: NodeJS.Timeout
  pending?: {
    resolve: (sample: SshMonitorSample) => void
    reject: (error: Error) => void
    output: string
  }
}

function closeChannel(channel: ClientChannel): void {
  try { channel.end() } catch { /* transport already closed */ }
  try { channel.close() } catch { /* transport already closed */ }
}

/** One independent exec channel per SSH connection. No PTY or model transcript. */
export class SshMonitor {
  private active: Run | null = null

  read(client: Client, id: string): Promise<SshMonitorSample> {
    if (this.active?.id !== id) this.stop()
    const run: Run = this.active ?? { id }
    if (run.pending) return Promise.reject(new Error('正在读取远程资源。'))
    this.active = run
    return new Promise((resolve, reject) => {
      run.pending = { resolve, reject, output: '' }
      clearTimeout(run.timer)
      run.timer = setTimeout(() => this.finish(run, '读取远程资源超时，请重试。'), 12_000)
      const failed = (): void => this.finish(run, '无法打开 SSH 监控通道，请检查连接和通道数量限制。')
      try {
        if (run.stream) {
          run.stream.write('next\n')
          return
        }
        client.exec(command, (error, stream) => {
          if (error) return failed()
          stream.on('error', failed)
          stream.stderr.on('error', failed)
          stream.stderr.resume()
          if (this.active !== run) return closeChannel(stream)
          run.stream = stream
          stream.on('data', (chunk: Buffer) => this.receive(run, chunk))
          stream.on('close', (code?: number) => this.finish(run, EXIT_ERRORS[code ?? -1] ??
            '采集通道已关闭，请检查 SSH 连接和远端 Linux、Python 3 环境。'))
          try { stream.write(sampler + 'next\n') } catch { failed() }
        })
      } catch { failed() }
    })
  }

  stop(id?: string): void {
    if (this.active && (id === undefined || id === this.active.id)) this.finish(this.active, CLOSED)
  }

  private finish(run: Run, reason: string): void {
    if (this.active !== run) return
    this.active = null
    clearTimeout(run.timer)
    run.pending?.reject(new Error(reason))
    if (run.stream) closeChannel(run.stream)
  }

  private receive(run: Run, chunk: Buffer): void {
    const pending = run.pending
    if (this.active !== run) return
    if (!pending || pending.output.length + chunk.length > 128 * 1024) return this.finish(run, INVALID)
    // Python serializes non-ASCII as escapes. Ignore login banners before the frame.
    pending.output += chunk.toString('utf8')
    const start = pending.output.indexOf(MARKER)
    if (start < 0) return
    const end = pending.output.indexOf('\n', start)
    if (end < 0) return
    try {
      const sample = parseMonitorSample(pending.output.slice(start + MARKER.length, end))
      run.pending = undefined
      clearTimeout(run.timer)
      // A crashed or reloaded renderer may never send its close message.
      run.timer = setTimeout(() => this.finish(run, CLOSED), 15_000)
      pending.resolve(sample)
    } catch { this.finish(run, INVALID) }
  }
}
