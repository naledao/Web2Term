import type { TerminalLine } from '../shared/types'
import { appendTerminalText, TerminalTranscriptBuffer } from './terminal-transcript-buffer'

const ANSI_RE = /\u001B(?:\][^\u0007]*(?:\u0007|\u001B\\)|[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g
const SHELL_COMMAND_RE = /(?:^|[~./\w:[\]@()-]+)\s*[$#]\s+\S/
const MAX_LINES = 500

/** Line-based display and manual input for one SSH shell channel. */
export class SshPtyTranscript {
  private readonly transcript = new TerminalTranscriptBuffer(MAX_LINES)
  private buffer = ''
  private bufferTruncated = false
  private partial: TerminalLine | null = null
  private manualInputPending = false
  private bracketedPaste = false
  private pasteModeTail = ''

  constructor(
    private readonly homeDir: () => string,
    private readonly onPromptCwd: (cwd: string) => void
  ) {}

  snapshot(): TerminalLine[] {
    return this.transcript.snapshot()
  }

  resetStream(clearOutput = false): void {
    if (clearOutput) this.transcript.clear()
    this.buffer = ''
    this.bufferTruncated = false
    this.partial = null
    this.manualInputPending = false
    this.bracketedPaste = false
    this.pasteModeTail = ''
  }

  append(kind: TerminalLine['kind'], text: string): void {
    this.transcript.append({ kind, text })
    if (this.partial && !this.transcript.includes(this.partial)) this.partial = null
  }

  appendModelLine(line: TerminalLine): void {
    this.partial = null
    this.append(line.kind, line.text)
  }

  appendModelOutput(chunk: string): boolean {
    const text = chunk.replace(/\r/g, '')
    if (text === '') return false
    this.transcript.appendOutput(text, !this.partial)
    this.partial = null
    return true
  }

  send(text: string, write: (payload: string) => void): void {
    const normalized = text.replace(/\r\n?/g, '\n')
    // Match the shell's paste mode so multiline commands stay together.
    const payload = this.bracketedPaste && normalized.includes('\n')
      ? `\x1b[200~${normalized}\x1b[201~\r`
      : normalized.replace(/\n/g, '\r')
    this.manualInputPending = payload.trim() !== ''
    try {
      write(payload.endsWith('\r') ? payload : `${payload}\r`)
    } catch (error) {
      this.manualInputPending = false
      throw error
    }
  }

  interrupt(write: (payload: string) => void): void {
    this.manualInputPending = false
    this.partial = null
    write('\x03')
  }

  consume(text: string): void {
    // A bracketed-paste control sequence can span SSH packets.
    const modeText = this.pasteModeTail + text
    for (const match of modeText.matchAll(/\x1b\[\?2004([hl])/g)) {
      this.bracketedPaste = match[1] === 'h'
    }
    this.pasteModeTail = modeText.slice(-7)
    // A bare carriage return also ends a displayed line.
    let start = 0
    for (const match of text.matchAll(/\r\n|[\r\n]/g)) {
      this.appendBuffer(text.slice(start, match.index))
      this.complete()
      this.buffer = ''
      this.bufferTruncated = false
      start = match.index + match[0].length
    }
    this.appendBuffer(text.slice(start))

    // Show password prompts before a newline. Only the remote echo is displayed.
    const partialText = this.clean(this.buffer)
    if (partialText === '') return
    const partial = this.transcript.append({ kind: 'output', text: partialText,
      ...(this.bufferTruncated ? { truncated: true } : {}) }, this.partial)
    this.partial = this.transcript.includes(partial) ? partial : null
  }

  private appendBuffer(text: string): void {
    const length = this.buffer.length + text.length
    this.buffer = appendTerminalText(this.buffer, text)
    this.bufferTruncated ||= this.buffer.length < length
  }

  private complete(): void {
    const text = this.clean(this.buffer)
    const line = this.partial
    this.partial = null
    if (!this.bufferTruncated && text.trim() === '') return
    const echo = this.manualInputPending && SHELL_COMMAND_RE.test(text)
    if (echo || !line) this.manualInputPending = false
    const complete: TerminalLine = echo ? { kind: 'command', text, inputEcho: true } : { kind: 'output', text }
    if (this.bufferTruncated) complete.truncated = true
    this.transcript.append(complete, line)
  }

  private clean(raw: string): string {
    const text = raw.replace(ANSI_RE, '').replace(/\r/g, '')
    const match = /:([~][^\s$#]*|[^\s:$#][^\s$#]*)[$#]\s*$/.exec(text.trim())
    if (match) {
      const path = match[1]
      if (path.startsWith('~')) {
        const home = this.homeDir()
        if (home) this.onPromptCwd(home + path.slice(1))
      } else {
        this.onPromptCwd(path)
      }
    }
    return text
  }
}
