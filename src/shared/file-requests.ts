/** This contract is also validated in the injected script, which cannot import TS. */
export const MAX_READ_FILES = 3

export interface ReadFileSpec {
  path: string
}

export interface ReadFilesRequest {
  type: 'read_files'
  files: ReadFileSpec[]
  description: string
  /** Optional target terminal id when multiple AI terminals are mounted (`t1`, `t2`, ...). */
  terminalId?: string
}

export interface FileReadContext {
  scope: 'local' | 'ssh'
  hostId: string
  cwd: string
  /** Address, port and username of the actual SSH connection, bound to hostId. */
  endpoint?: string
  /** Local portable records keep the captured cwd and file locations separate from the original request JSON. */
  portablePaths?: {
    rootAtCapture: string
    files: Array<string | null>
  }
  /** Optional terminal routing metadata used to label multi-terminal read_files results. */
  terminalId?: string
  terminalRole?: string
  multiTerminal?: boolean
}

export interface StoredFileReadRequest extends ReadFilesRequest {
  context: FileReadContext
}

export type FileDeliveryStatus = 'pending' | 'uploading' | 'sent' | 'failed' | 'unknown' | 'cancelled'
export type FileSendOutcome = 'ok' | 'awaiting-conversation' | 'busy' | 'stuck' | 'no-composer' | 'insert-failed' | 'cancelled' | 'unsupported-file-type' | 'upload-failed' | 'attachment-approval-required' | 'not-submitted' | 'unknown'

export function parseReadFilesRequest(value: unknown): ReadFilesRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const request = value as Record<string, unknown>
  if (request.type !== 'read_files' || 'command' in request || 'questions' in request) return null
  if (!Array.isArray(request.files) || request.files.length < 1 || request.files.length > MAX_READ_FILES) return null
  if (typeof request.description !== 'string' || !request.description.trim() || request.description.length > 2000) return null
  const files: ReadFileSpec[] = []
  for (const raw of request.files) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const item = raw as Record<string, unknown>
    if (typeof item.path !== 'string' || !item.path.trim() || item.path.length > 4096 || /[\u0000-\u001f]/.test(item.path)) return null
    // Normalize older stored requests too: only the path survives, and every file
    // is uploaded in full regardless of legacy mode/range/encoding fields.
    files.push({ path: item.path.trim() })
  }
  const rawTerminal = 'terminal' in request ? request.terminal : request.terminalId
  if (rawTerminal !== undefined && (typeof rawTerminal !== 'string' || !rawTerminal.trim() || rawTerminal.trim().length > 32 || /[\u0000-\u001f]/.test(rawTerminal))) return null
  const terminalId = typeof rawTerminal === 'string' ? rawTerminal.trim() : undefined
  return { type: 'read_files', files, description: request.description.trim(), ...(terminalId ? { terminalId } : {}) }
}
