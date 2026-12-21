import { appendFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const MAX_LOG_BYTES = 2 * 1024 * 1024
let currentLog: { path: string; bytes: number } | null = null

export interface NavUrlSummary {
  origin?: string
  pathname?: string
  searchKeys?: string[]
  hasHash?: boolean
  empty?: true
  invalid?: true
}

/** Strip query values, hash payloads, and credentials; keep only route shape metadata. */
export function describeNavUrl(rawUrl: string): NavUrlSummary {
  if (!rawUrl) return { empty: true }
  try {
    const parsed = new URL(rawUrl)
    const searchKeys = Array.from(new Set(parsed.searchParams.keys())).slice(0, 20)
    return {
      origin: parsed.origin,
      pathname: parsed.pathname.slice(0, 300),
      ...(searchKeys.length ? { searchKeys } : {}),
      ...(parsed.hash ? { hasHash: true } : {})
    }
  } catch {
    return { invalid: true }
  }
}

/** Keep only short function + basename:line:col frames without user directory paths. */
function callerFrames(): string[] {
  const stack = new Error().stack
  if (!stack) return []
  return stack
    .split('\n')
    .slice(2)
    .map(line => line.trim())
    .filter(line => !line.includes('nav-diag-log') && !line.includes('recordNavDiag'))
    .slice(0, 6)
    .map(line => {
      const match = /^at\s+(?:([^\s(]+)\s+\()?(.+?):(\d+):(\d+)\)?$/.exec(line)
      if (!match) return line.slice(0, 120)
      const fn = match[1] ? match[1] + ' ' : ''
      return `${fn}(${basename(match[2])}:${match[3]}:${match[4]})`.slice(0, 120)
    })
}

/** Temporary metadata-only navigation trace for diagnosing Claude new-chat conversationId bounces. */
export function writeNavDiagnostic(
  platformId: string,
  event: string,
  details: Record<string, unknown> = {},
  includeStack = false
): void {
  if (platformId !== 'claude') return
  try {
    const now = new Date().toISOString()
    const payload = {
      event,
      ...details,
      ...(includeStack ? { callers: callerFrames() } : {})
    }
    const line = `${now} ${JSON.stringify(payload)}\n`
    const bytes = Buffer.byteLength(line, 'utf8')
    if (!currentLog || currentLog.bytes + bytes > MAX_LOG_BYTES) {
      const directory = join(tmpdir(), 'gpt-login-diag')
      mkdirSync(directory, { recursive: true })
      const fileName = `claude-nav-${now.replace(/[:.]/g, '-')}-${process.pid}.log`
      currentLog = { path: join(directory, fileName), bytes: 0 }
    }
    appendFileSync(currentLog.path, line, 'utf8')
    currentLog.bytes += bytes
  } catch {
    // Diagnostic logging must never interfere with navigation or sending.
  }
}
