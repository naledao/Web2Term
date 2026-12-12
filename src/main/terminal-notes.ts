import { createHash } from 'node:crypto'
import { platform } from 'node:os'
import { posix, win32 } from 'node:path'
import { TERMINAL_NOTE_BYTE_LIMIT } from '../shared/account-terminal-notes'

export interface TerminalNoteAccount {
  backendUrl: string
  accountId: string
}

export interface TerminalNoteLink {
  ownerKey: string
  noteId: string
  revision: number
  remoteRevision: number | null
  pendingContent: string | null
  sendingContent: string | null
}

export function terminalNoteContentError(content: string, requireNonEmpty = false): string | null {
  if ((requireNonEmpty && !content.trim()) || content.includes('\0')) return '补充说明正文无效。'
  if (Buffer.byteLength(content, 'utf8') > TERMINAL_NOTE_BYTE_LIMIT) return '补充说明不能超过 64 KiB。'
  return null
}

/** Use the shell's absolute cwd; Windows aliases share a key, POSIX case remains significant. */
export function normalizeTerminalNotesDirectory(scope: 'local' | 'ssh', directory: string, dialect?: 'windows' | 'posix'): string {
  const macLocal = scope === 'local' && platform() === 'darwin' && directory.startsWith('/')
  const value = macLocal ? directory : directory.trim()
  if (!value) return ''
  const windowsPath = /^(?:[a-z]:[\\/]|\\\\)/i.test(value)
  if (macLocal || (scope === 'ssh' && dialect !== 'windows' && !windowsPath)) {
    if (!posix.isAbsolute(value)) return ''
    return posix.normalize(value).replace(/\/+$/, '') || '/'
  }
  // A drive-relative path or a bare \folder cannot identify a unique Windows directory.
  if (!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value)) return ''
  const normalized = win32.normalize(value)
  const root = win32.parse(normalized).root
  return (normalized === root ? root : normalized.replace(/[\\/]+$/, '')).toLowerCase()
}

export function projectAttachmentEnabled(projectId: string | null | undefined): boolean {
  return Boolean(projectId) && platform() === 'darwin'
}

export function projectNotesVersion(projectId: string, text: string): string {
  return createHash('sha256').update(projectId).update('\0').update(text).digest('hex').slice(0, 24)
}
