// User-run offline regressions: node --test tests/ssh-monitor.test.mjs
// No SSH server, Python interpreter or Electron process needed.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const read = name => readFileSync(new URL('../src/main/' + name, import.meta.url), 'utf8')
const sampler = read('ssh-monitor/sampler.py')
const compiled = new Script(ts.transpileModule(read('ssh-monitor.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)

function fixture() {
  const exports = {}, timers = new Set(), channels = []
  compiled.runInNewContext({
    exports, Buffer, Error,
    require(name) {
      assert.equal(name, './ssh-monitor/sampler.py?raw')
      return { default: sampler }
    },
    setTimeout(callback) { timers.add(callback); return callback },
    clearTimeout(callback) { timers.delete(callback) }
  })
  const client = { exec(command, open) {
    const stream = Object.assign(new EventEmitter(), {
      command, stderr: Object.assign(new EventEmitter(), { resume() {} }), writes: [], closed: false,
      open() { open(null, stream) },
      write(data) { this.writes.push(data) },
      end() { this.ended = true },
      close() { this.closed = true; this.emit('close') },
      reply(text) { this.emit('data', Buffer.from(text)) }
    })
    channels.push(stream)
  } }
  return { monitor: new exports.SshMonitor(), parse: exports.parseMonitorSample, timers, client, channels }
}

const data = {
  cpu: 33.1, cores: 32, memoryTotal: 8000, memoryUsed: 2000, processCount: 400, nvidiaError: false,
  gpus: [
    { id: 'GPU 0', name: 'A100', util: 0, used: 100, total: 200 },
    { id: 'AMD 1', name: 'AMD', util: 95, used: null, total: null }
  ],
  processes: [{ pid: 4, name: 'worker', cpu: 202.5, rss: 900, vram: null }]
}
const frame = 'W2T-MON ' + JSON.stringify(data) + '\n'

test('one channel, one read at a time, handles a login banner and fragmented frames', async () => {
  const { monitor, client, channels, timers } = fixture()
  const first = monitor.read(client, 'run')
  const [channel] = channels
  channel.open()
  assert.ok(channel.command.includes('read(' + Buffer.byteLength(sampler) + ')'))
  assert.deepEqual(channel.writes, [sampler + 'next\n'])
  await assert.rejects(monitor.read(client, 'run'), /正在读取/)
  channel.reply('welcome!\n' + frame.slice(0, 4))
  channel.reply(frame.slice(4, -1))
  channel.reply('\n')
  assert.deepEqual(JSON.parse(JSON.stringify(await first)), data)
  const second = monitor.read(client, 'run')
  assert.equal(channels.length, 1)
  assert.equal(channel.writes[1], 'next\n')
  channel.reply(frame)
  await second
  assert.equal(timers.size, 1)
  ;[...timers][0]()
  assert.ok(channel.closed && channel.ended)
  assert.equal(timers.size, 0)
})

test('replacing a pending request closes a late channel and ignores stale stops', async () => {
  const { monitor, client, channels } = fixture()
  const first = monitor.read(client, 'old')
  const next = monitor.read(client, 'new')
  await assert.rejects(first, /已停止/)
  channels[0].open()
  assert.ok(channels[0].closed)
  assert.deepEqual(channels[0].writes, [])
  channels[1].open()
  monitor.stop('old')
  assert.equal(channels[1].closed, false)
  monitor.stop()
  await assert.rejects(next, /已停止/)
  assert.ok(channels[1].closed)
})

test('timeouts, unavailable Python and invalid frames end only the monitor', async () => {
  for (const [act, message] of [
    [(_channel, timers) => [...timers][0](), /超时/],
    [channel => channel.emit('close', 127), /python3/],
    [channel => channel.emit('close', 72), /Linux/],
    [channel => channel.reply('W2T-MON {bad}\n'), /无效/],
    [channel => channel.reply('x'.repeat(128 * 1024 + 1)), /无效/]
  ]) {
    const { monitor, client, channels, timers } = fixture()
    const result = monitor.read(client, 'test')
    channels[0].open()
    act(channels[0], timers)
    await assert.rejects(result, message)
    assert.equal(timers.size, 0)
    assert.ok(channels[0].closed)
  }
})

test('remote input is bounded, excludes extra fields and preserves unavailable readings', () => {
  const { parse } = fixture()
  const result = parse(JSON.stringify({ ...data, extra: 'ignored', cpu: null,
    processes: [{ ...data.processes[0], name: 'foo\nbar', cmd: 'ignored' }] }))
  assert.equal(result.cpu, null)
  assert.equal(result.extra, undefined)
  assert.equal(result.processes[0].cmd, undefined)
  assert.equal(result.processes[0].name, 'foo bar')
  for (const invalid of [{ cpu: 101 }, { memoryUsed: 8001 }, { processes: Array(61).fill(data.processes[0]) },
    { gpus: [{ ...data.gpus[0], util: '0' }] }]) {
    assert.throws(() => parse(JSON.stringify({ ...data, ...invalid })))
  }
})
