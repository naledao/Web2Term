import { posix, win32 } from 'node:path'
import type { ScheduledTaskTarget } from '../shared/scheduled-tasks'

function directoryKey(value: string): string {
  if (value.startsWith('portable:')) return posix.normalize(value).toLowerCase()
  if (/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value)) {
    const normalized = win32.normalize(value)
    return (normalized.replace(/[\\/]+$/, '') || normalized).toLowerCase()
  }
  return posix.normalize(value).replace(/\/+$/, '') || '/'
}
export function sameScheduledTarget(a: ScheduledTaskTarget, b: ScheduledTaskTarget): boolean {
  return !!a.cwd && !!b.cwd && a.machineId === b.machineId && a.transport === b.transport && a.key === b.key &&
    a.sshEndpoint === b.sshEndpoint && directoryKey(a.cwd) === directoryKey(b.cwd)
}

export function needsScheduledDirectoryRebind(saved: ScheduledTaskTarget, current: ScheduledTaskTarget): boolean {
  return !!current.cwd && saved.machineId === current.machineId && saved.transport === current.transport &&
    saved.key === current.key && saved.sshEndpoint === current.sshEndpoint && !sameScheduledTarget(saved, current)
}

export function needsScheduledSshRebind(saved: ScheduledTaskTarget, current: ScheduledTaskTarget): boolean {
  if (saved.transport !== 'ssh' || current.transport !== 'ssh' || !current.sshEndpoint ||
      saved.sshEndpoint === current.sshEndpoint) return false
  // SSH targets persist their saved host ID and the address at the time of binding.
  try {
    const [savedHostId] = JSON.parse(saved.key) as [string, string]
    const [currentHostId] = JSON.parse(current.key) as [string, string]
    return typeof savedHostId === 'string' && savedHostId !== '' && savedHostId === currentHostId
  } catch {
    return false
  }
}
