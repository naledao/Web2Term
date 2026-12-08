import type { TerminalLine } from '../shared/types'
import { appendTerminalText, TerminalTranscriptBuffer } from './terminal-transcript-buffer'

const ESC = '\x1b'
const BRACKETED_PASTE_PARAMETER = '?2004'
const SHELL_COMMAND_RE = /(?:^|[~./\w:[\]@()-]+)\s*[$#]\s+\S/
const MAX_LINES = 500
type AnsiState = 'text' | 'escape' | 'csi' | 'osc' | 'osc-escape'

/** Line-based display and manual input for one SSH shell channel. */
export class SshPtyTranscript {
  private readonly transcript = new TerminalTranscriptBuffer(MAX_LINES)
  private buffer = ''
  private bufferTruncated = false
  private partial: TerminalLine | null = null
  private manualInputPending = false
  private waitingForPrompt = false
  private bracketedPaste = false
  private ansiState: AnsiState = 'text'
  private pasteParameterMatched = 0

  constructor(
    private readonly homeDir: () => string,
    private readonly onPromptCwd: (cwd: string) => void
  ) {}

  snapshot(): TerminalLine[] {
    return this.transcript.snapshot()
  }

  get hasUnconfirmedCommand(): boolean { return this.waitingForPrompt }

  resetStream(clearOutput = false): void {
    if (clearOutput) this.transcript.clear()
    this.buffer = ''
    this.bufferTruncated = false
    this.partial = null
    this.manualInputPending = false
    this.waitingForPrompt = false
    this.bracketedPaste = false
    this.ansiState = 'text'
    this.pasteParameterMatched = 0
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
      if (normalized.trim()) this.waitingForPrompt = true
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

  consume(chunk: string): void {
    const text = this.stripAnsi(chunk)
    if (text === '') return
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
    if (this.buffer === '') return
    if (this.updatePromptCwd(this.buffer) && !this.bufferTruncated) this.waitingForPrompt = false
    const partial = this.transcript.append({ kind: 'output', text: this.buffer,
      ...(this.bufferTruncated ? { truncated: true } : {}) }, this.partial)
    this.partial = this.transcript.includes(partial) ? partial : null
  }

  private appendBuffer(text: string): void {
    const length = this.buffer.length + text.length
    this.buffer = appendTerminalText(this.buffer, text)
    this.bufferTruncated ||= this.buffer.length < length
  }

  private complete(): void {
    const text = this.buffer
    this.updatePromptCwd(text)
    const line = this.partial
    this.partial = null
    if (!this.bufferTruncated && text.trim() === '') return
    const echo = this.manualInputPending && SHELL_COMMAND_RE.test(text)
    if (echo || !line) this.manualInputPending = false
    const complete: TerminalLine = echo ? { kind: 'command', text, inputEcho: true } : { kind: 'output', text }
    if (this.bufferTruncated) complete.truncated = true
    this.transcript.append(complete, line)
  }

  /** Keep control-sequence state across packets without storing the control payload. */
  private stripAnsi(text: string): string {
    if (this.ansiState === 'text' && !text.includes(ESC)) return text

    const visible: string[] = []
    let start = 0
    for (let index = 0; index < text.length; index++) {
      const char = text[index]
      switch (this.ansiState) {
        case 'text':
          if (char !== ESC) continue
          if (start < index) visible.push(text.slice(start, index))
          this.ansiState = 'escape'
          continue
        case 'escape':
          if (char === ESC) continue
          if (char === '[') {
            this.ansiState = 'csi'
            this.pasteParameterMatched = 0
            continue
          }
          if (char === ']') {
            this.ansiState = 'osc'
            continue
          }
          start = char >= '@' && char <= '_' ? index + 1 : index
          break
        case 'csi':
          if (char >= ' ' && char <= '?') {
            this.pasteParameterMatched = char === BRACKETED_PASTE_PARAMETER[this.pasteParameterMatched]
              ? this.pasteParameterMatched + 1 : -1
            continue
          }
          if (char === ESC) {
            this.ansiState = 'escape'
            continue
          }
          if (this.pasteParameterMatched === BRACKETED_PASTE_PARAMETER.length && (char === 'h' || char === 'l')) {
            this.bracketedPaste = char === 'h'
          }
          start = char >= '@' && char <= '~' ? index + 1 : index
          break
        case 'osc':
        case 'osc-escape':
          if (char === '\x07' || (this.ansiState === 'osc-escape' && char === '\\') || char === '\x18' || char === '\x1a') {
            start = index + 1
            break
          }
          this.ansiState = char === ESC ? 'osc-escape' : 'osc'
          continue
      }
      this.ansiState = 'text'
    }
    if (this.ansiState === 'text' && start < text.length) visible.push(text.slice(start))
    return visible.join('')
  }

  private updatePromptCwd(text: string): boolean {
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
    return !!match
  }
}
