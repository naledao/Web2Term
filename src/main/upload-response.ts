export interface SoftwareUploadResponse {
  status: number
  bodyText: string
}

export interface UploadProgress {
  phase: 'uploading' | 'processing'
  loaded: number
  total: number
  percent: number
}

// The first hop counts the multipart request. The second counts only file bytes.
// Leave the last 2% for the file service response and any profile update.
export function requestProgress(loaded: number, total: number): UploadProgress {
  return {
    phase: loaded >= total ? 'processing' : 'uploading',
    loaded,
    total,
    percent: Math.floor(50 * loaded / total)
  }
}

/** Accept both the original JSON response and incremental NDJSON from ?stream=1. */
export function createUploadReader(
  status: number,
  contentType: string,
  maxBytes: number,
  onProgress: (progress: UploadProgress) => void
): { push(chunk: Uint8Array): void; end(): SoftwareUploadResponse } {
  const streaming = status === 200 && contentType.split(';')[0].trim().toLowerCase() === 'application/x-ndjson'
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let pending = ''
  let result: SoftwareUploadResponse | undefined
  let previous = 50

  function readLine(line: string): void {
    if (!line.trim()) return
    if (result) throw new Error('Unexpected data after upload result')
    const event = JSON.parse(line)
    if (event.type === 'progress') {
      const { loaded, total } = event
      if (!Number.isSafeInteger(loaded) || !Number.isSafeInteger(total) || loaded < 0 || total <= 0 || loaded > total) {
        throw new Error('Invalid upload progress')
      }
      const percent = 50 + Math.floor(48 * loaded / total)
      if (percent > previous) {
        previous = percent
        onProgress({ phase: 'processing', loaded, total, percent })
      }
    } else if (event.type === 'done' && (Array.isArray(event.attachments) || event.user)) {
      result = { status, bodyText: JSON.stringify(event.user ?? { attachments: event.attachments }) }
    } else if (event.type === 'error' && Number.isInteger(event.status) && event.status >= 400 && event.status <= 599) {
      result = { status: event.status, bodyText: line }
    } else {
      throw new Error('Invalid upload event')
    }
  }

  return {
    push(chunk) {
      bytes += chunk.byteLength
      if (bytes > maxBytes) throw new Error('Upload response too large')
      pending += decoder.decode(chunk, { stream: true })
      if (!streaming) return
      let newline: number
      while ((newline = pending.indexOf('\n')) !== -1) {
        readLine(pending.slice(0, newline))
        pending = pending.slice(newline + 1)
      }
    },
    end() {
      pending += decoder.decode()
      if (!streaming) return { status, bodyText: pending }
      readLine(pending)
      if (!result) throw new Error('Incomplete upload response')
      return result
    }
  }
}
