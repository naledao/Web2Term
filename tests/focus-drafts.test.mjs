// User-run offline regression with simulated renderer storage and draft IPC.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/renderer/src/focus-drafts.ts', import.meta.url), 'utf8')
const compiled = new Script(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)
const draftKey = 'focus-chat.draft.["session","claude",null]'
const skillsKey = 'focus-chat.skills.["session","claude",null]'
const sessionForKey = key => key === draftKey || key === skillsKey ? 'session' : null

function fixture() {
  const shared = new Map([[draftKey, 'saved draft']])
  const sessions = new Set(['session'])
  const pendingStorage = {}
  const localStorage = Object.create({
    getItem: key => pendingStorage[key] ?? null,
    setItem(key, value) {
      pendingStorage[key] = value
      Object.defineProperty(this, key, { enumerable: true, configurable: true, value })
    },
    removeItem(key) { delete pendingStorage[key]; delete this[key] }
  })
  const attempts = []
  let write = async (key, value) => { shared.set(key, value) }
  const restart = async () => {
    const exports = {}
    compiled.runInNewContext({ exports, localStorage, console: { error() {} }, window: { api: {
      async initializeFocusDrafts(entries) {
        for (const [key, value] of entries) if (sessions.has(sessionForKey(key)) && !shared.has(key)) shared.set(key, value)
        return { entries: [...shared], sessionIds: [...sessions] }
      },
      async writeFocusDraft(key, value) {
        attempts.push(value)
        if (!sessions.has(sessionForKey(key))) return false
        await write(key, value)
        return true
      }
    } }, require(name) {
      assert.equal(name, '@shared/focus-drafts')
      return { FOCUS_DRAFT_PREFIX: 'focus-chat.draft.', FOCUS_SKILLS_PREFIX: 'focus-chat.skills.',
        focusDraftSessionId: sessionForKey,
        validFocusDraftEntry: (key, value) => !!sessionForKey(key) && typeof value === 'string' }
    } })
    await exports.initializeFocusDrafts()
    return exports
  }
  return { shared, localStorage, sessions, attempts, restart, setWrite(handler) { write = handler }, restoreWrites() { write = async (key, value) => { shared.set(key, value) } } }
}

test('retries a draft that was saved locally when SQLite was full', async () => {
  const f = fixture()
  const page = await f.restart()
  f.setWrite(async () => { throw new Error('database is full') })
  await assert.rejects(page.writeFocusDraft(draftKey, 'latest draft'), /database is full/)
  assert.equal(f.shared.get(draftKey), 'saved draft')
  f.restoreWrites()

  const restarted = await f.restart()
  assert.equal(restarted.readFocusDraft(draftKey), 'latest draft')
  assert.equal(f.shared.get(draftKey), 'latest draft')
  await f.restart()
  assert.deepEqual(f.attempts, ['latest draft', 'latest draft'])
})

test('a recovered local edit leaves a different host’s newer shared draft intact', async () => {
  const f = fixture()
  const page = await f.restart()
  f.setWrite(async () => { throw new Error('database is full') })
  await assert.rejects(page.writeFocusDraft(draftKey, 'local text'))
  f.shared.set(draftKey, 'another host’s text')
  f.restoreWrites()

  const restarted = await f.restart()
  assert.equal(restarted.readFocusDraft(draftKey), 'local text')
  assert.equal(f.shared.get(draftKey), 'another host’s text')
  assert.deepEqual(f.attempts, ['local text'])
  await restarted.writeFocusDraft(draftKey, 'reconciled text')
  assert.equal(f.shared.get(draftKey), 'reconciled text')
})

test('a rejected later write uses the latest acknowledged value as its recovery base', async () => {
  const f = fixture()
  const page = await f.restart()
  let acknowledge
  f.setWrite((key, value) => {
    if (value !== 'first edit') return Promise.reject(new Error('database is full'))
    return new Promise(resolve => { acknowledge = () => { f.shared.set(key, value); resolve() } })
  })
  const first = page.writeFocusDraft(draftKey, 'first edit')
  const later = page.writeFocusDraft(draftKey, 'later edit')
  acknowledge()
  await assert.rejects(first)
  await assert.rejects(later)
  assert.equal(f.shared.get(draftKey), 'first edit')

  f.restoreWrites()
  const restarted = await f.restart()
  assert.equal(restarted.readFocusDraft(draftKey), 'later edit')
  assert.equal(f.shared.get(draftKey), 'later edit')
})

test('returning to a host discards cached text and pending skills for a session deleted elsewhere', async () => {
  const f = fixture()
  const page = await f.restart()
  f.setWrite(async () => { throw new Error('database is full') })
  await assert.rejects(page.writeFocusDraft(skillsKey, '["git_review"]'))
  f.localStorage.setItem(draftKey, 'legacy local text')
  f.sessions.delete('session')
  f.shared.clear()
  f.restoreWrites()

  const restarted = await f.restart()
  assert.equal(restarted.readFocusDraft(draftKey), '')
  assert.equal(restarted.readFocusDraft(skillsKey), '')
  assert.deepEqual(Object.keys(f.localStorage), [])
  assert.deepEqual(f.attempts, ['["git_review"]'])
  await restarted.writeFocusDraft(draftKey, 'late edit')
  assert.equal(restarted.readFocusDraft(draftKey), '')
  assert.deepEqual(Object.keys(f.localStorage), [])
  assert.equal(f.shared.size, 0)
})
