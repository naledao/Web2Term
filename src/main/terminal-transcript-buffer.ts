import type { TerminalLine } from '../shared/types'
import { MAX_TERMINAL_COMMAND_HISTORY_CHARS } from '../shared/terminal-limits'

// Count UTF-16 code units, matching String.length and the renderer's output window.
export const MAX_TERMINAL_LINE_CHARS = 128 * 1024
export const MAX_TERMINAL_TRANSCRIPT_CHARS = 512 * 1024
const STREAM_TAIL_CHARS = MAX_TERMINAL_LINE_CHARS * 3 / 4

function retainTextTail(text: string, limit: number): string {
  let start = text.length - limit
  if (start <= 0) return text
  const first = text.charCodeAt(start)
  const preceding = text.charCodeAt(start - 1)
  if (first >= 0xdc00 && first <= 0xdfff && preceding >= 0xd800 && preceding <= 0xdbff) start++
  // A sliced string can keep the backing storage of the oversized input alive.
  return Buffer.from(text.slice(start), 'utf16le').toString('utf16le')
}

export function appendTerminalText(previous: string, text: string): string {
  if (text.length > MAX_TERMINAL_LINE_CHARS) return retainTextTail(text, MAX_TERMINAL_LINE_CHARS)
  const combined = previous + text
  if (combined.length <= MAX_TERMINAL_LINE_CHARS) return combined
  // Leave room for subsequent small writes so sustained output doesn't copy a full line on each write.
  return retainTextTail(combined, Math.max(STREAM_TAIL_CHARS, text.length))
}

/** Bounded display history for one terminal. Callers still own full command results. */
export class TerminalTranscriptBuffer {
  private readonly lines: TerminalLine[] = []
  private characters = 0
  private historyTruncated = false

  constructor(private readonly maxLines = 400) {}

  snapshot(): TerminalLine[] {
    const lines = this.lines.slice()
    if (this.historyTruncated && lines.length > 0) lines[0] = { ...lines[0], historyTruncated: true }
    return lines
  }

  clear(): void {
    this.lines.length = 0
    this.characters = 0
    this.historyTruncated = false
  }

  includes(line: TerminalLine): boolean {
    return this.lines.lastIndexOf(line) !== -1
  }

  /** Replace a live PTY line in place in the transcript, or append it if it has been evicted. */
  append(line: TerminalLine, previous: TerminalLine | null = null): TerminalLine {
    const recallable = line.kind === 'command' && !line.inputEcho
    const original = recallable ? line.text.replace(/\r\n?/g, '\n') : line.text
    const text = retainTextTail(original, recallable ? MAX_TERMINAL_COMMAND_HISTORY_CHARS : MAX_TERMINAL_LINE_CHARS)
    const stored = { ...line, text, ...(text.length < original.length ? { truncated: true } : {}) }
    const index = previous ? this.lines.lastIndexOf(previous) : -1
    if (index === -1) {
      this.lines.push(stored)
    } else {
      this.characters -= this.lines[index].text.length
      this.lines[index] = stored
    }
    this.characters += stored.text.length

    let remove = 0
    while (this.lines.length - remove > this.maxLines || this.characters > MAX_TERMINAL_TRANSCRIPT_CHARS) {
      this.characters -= this.lines[remove].text.length
      remove++
    }
    if (remove > 0) {
      this.lines.splice(0, remove)
      this.historyTruncated = true
    }
    return stored
  }

  appendOutput(text: string, merge = true): void {
    const last = this.lines.at(-1)
    if (!merge || last?.kind !== 'output') {
      this.append({ kind: 'output', text })
      return
    }
    const combined = appendTerminalText(last.text, text)
    const truncated = last.truncated || combined.length < last.text.length + text.length
    this.append({ kind: 'output', text: combined, ...(truncated ? { truncated: true } : {}) }, last)
  }
}
