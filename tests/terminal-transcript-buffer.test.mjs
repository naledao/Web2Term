// User-run offline regression: node --test tests/terminal-transcript-buffer.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { terminalTranscriptModule } from './fixtures/terminal-transcript-module.mjs'

const { TerminalTranscriptBuffer, MAX_TERMINAL_LINE_CHARS, MAX_TERMINAL_TRANSCRIPT_CHARS } = terminalTranscriptModule

test('8 Mi code units of streaming output stay within one bounded record', () => {
  const transcript = new TerminalTranscriptBuffer()
  const chunk = ('x'.repeat(1023) + '\n').repeat(128)
  for (let i = 0; i < 64; i++) transcript.appendOutput(chunk)
  const snapshot = transcript.snapshot()
  assert.equal(snapshot.length, 1)
  assert.equal(snapshot[0].text, chunk)
  assert.equal(snapshot[0].truncated, true)

  for (let i = 0; i < 100; i++) transcript.appendOutput('y'.repeat(1024))
  const latest = transcript.snapshot()[0]
  assert.ok(latest.text.length <= MAX_TERMINAL_LINE_CHARS)
  assert.ok(latest.text.endsWith('y'.repeat(1024)))
  assert.equal(latest.truncated, true)
  assert.equal(snapshot[0].text, chunk)
})

test('an oversized first write keeps the latest text without splitting a surrogate pair', () => {
  const transcript = new TerminalTranscriptBuffer()
  const tail = 'y'.repeat(MAX_TERMINAL_LINE_CHARS - 1)
  transcript.appendOutput('x'.repeat(MAX_TERMINAL_LINE_CHARS) + '🙂' + tail)
  const [record] = transcript.snapshot()
  assert.equal(record.truncated, true)
  assert.equal(record.text, tail)
})

test('the aggregate budget evicts the oldest records and clear resets both limits and notices', () => {
  const transcript = new TerminalTranscriptBuffer()
  for (let i = 0; i < 10; i++) {
    transcript.append({ kind: 'command', text: `command-${i}` })
    transcript.appendOutput('x'.repeat(MAX_TERMINAL_LINE_CHARS - 1) + i)
  }

  const snapshot = transcript.snapshot()
  assert.ok(snapshot.reduce((size, line) => size + line.text.length, 0) <= MAX_TERMINAL_TRANSCRIPT_CHARS)
  assert.equal(snapshot[0].historyTruncated, true)
  assert.ok(!snapshot.some(line => line.text === 'command-0'))
  assert.ok(snapshot.at(-1).text.endsWith('9'))

  transcript.clear()
  transcript.appendOutput('new terminal')
  assert.equal(transcript.snapshot()[0].text, 'new terminal')
  assert.equal(transcript.snapshot()[0].historyTruncated, undefined)
  assert.equal(transcript.snapshot()[0].truncated, undefined)
})
