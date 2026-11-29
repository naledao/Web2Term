// User-run only: node --test tests/focus-review.test.mjs
// Uses a temporary Git repository and synthetic model replies. No Electron or network.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const nativeRequire = createRequire(import.meta.url), modules = new Map()
function load(path) {
  const target = resolve(root, path)
  if (modules.has(target)) return modules.get(target)
  const exports = {}
  modules.set(target, exports)
  const source = ts.transpileModule(readFileSync(target, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText
  new Script(source, { filename: target }).runInNewContext({ exports, process, Buffer, TextDecoder, URL, AbortController,
    require(name) {
      if (name.startsWith('node:')) return nativeRequire(name)
      assert.ok(name.startsWith('.'), 'Unexpected runtime dependency: ' + name)
      return load(resolve(dirname(target), name + '.ts'))
    } })
  return exports
}

const { reviewComposerInput, reviewRevisions, reviewRepairIds } = load('src/shared/focus-review.ts')
const { reviewComparisons, FocusReviewGit, prepareReviewRepair, applyReviewRepair } = load('src/main/focus-review-git.ts')
const { ConversationReview, reviewReply, reviewTool } = load('src/main/focus-review.ts')
const plain = x => JSON.parse(JSON.stringify(x))
const patch = ['diff --git a/main.js b/main.js', '--- a/main.js', '+++ b/main.js',
  '@@ -1,2 +1,2 @@', " import { helper } from './caller.js'", '-export const result = helper(1)',
  '+export const result = helper(2)', ''].join('\n')

function repository(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'web2term-review-test-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Review Test', '-c', 'user.email=review@example.invalid',
    '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-b', 'main')
  writeFileSync(join(cwd, 'main.js'), "import { helper } from './caller.js'\nexport const result = helper(2)\n")
  writeFileSync(join(cwd, 'caller.js'), 'export const helper = value => value > 1\n')
  writeFileSync(join(cwd, '.env'), 'SEARCH_ONLY_TEST_VALUE=local\n')
  git('add', '--', 'main.js', 'caller.js', '.env')
  git('commit', '-m', 'Initial')
  const initial = git('rev-parse', 'HEAD')
  writeFileSync(join(cwd, 'main.js'), "import { helper } from './caller.js'\nexport const result = helper(1)\n")
  git('add', '--', 'main.js')
  git('commit', '-m', 'Change the caller input')
  return { cwd, head: git('rev-parse', 'HEAD'), initial, git }
}

test('composer accepts explicit SHA input and repair actions, while model output only accepts the current bound turn', () => {
  assert.equal(reviewComposerInput(' /review aabbccdd，ddeeff00'), 'aabbccdd，ddeeff00')
  assert.equal(reviewComposerInput('解释 /review'), null)
  assert.deepEqual(plain(reviewRevisions('aabbccdd，\nDDEEFF00 aabbccdd')), ['aabbccdd', 'ddeeff00'])
  assert.throws(() => reviewRevisions('HEAD --all'), /无效/)
  assert.deepEqual(plain(reviewRepairIds('修复 F01、f03')), ['F01', 'F03'])
  assert.equal(reviewRepairIds('修复 F01 要注意什么'), null)
  assert.equal(reviewTool({ op: 'read', comparison: 'C1', side: 'new', path: '../settings', from: 1, to: 3 }), null)
  assert.equal(reviewTool({ op: 'command', comparison: 'C1' }), null)
  assert.equal(reviewReply('{"turn":"old","type":"review_tools"}', 'new'), null)
  assert.equal(reviewReply('引用\n{"turn":"new"}', 'new'), null)
  assert.equal(reviewReply('{"turn":"new","type":"review_report"}', 'new').type, 'review_report')
})

test('Git readers compare committed content and search unchanged callers without reading worktree drafts', async t => {
  const { cwd, head, initial, git } = repository(t)
  const signal = new AbortController().signal
  const comparisons = await reviewComparisons(cwd, [head.slice(0, 10), initial, head])
  assert.equal(comparisons.length, 2)
  assert.equal(comparisons[0].base, initial)
  assert.equal(comparisons[1].base, null)

  const reader = new FocusReviewGit(cwd, comparisons)
  writeFileSync(join(cwd, 'caller.js'), '// uncommitted draft\n')
  const changes = await reader.query({ op: 'changes', comparison: 'C1', cursor: 0 }, signal)
  assert.equal(changes.value.items[0].path, 'main.js')
  const diff = await reader.query({ op: 'diff', comparison: 'C1', file: changes.value.items[0].id, cursor: 0 }, signal)
  assert.ok(diff.value.items[0].text.includes('+export const result = helper(1)'))
  assert.ok(diff.evidence.some(item => item.side === 'new' && item.path === 'main.js' && item.from === 2))
  const search = await reader.query({ op: 'search', comparison: 'C1', side: 'new', query: 'const helper', path: '', cursor: 0 }, signal)
  assert.equal(search.value.items[0].path, 'caller.js')
  const read = await reader.query({ op: 'read', comparison: 'C1', side: 'new', path: 'caller.js', from: 1, to: 3 }, signal)
  assert.match(read.value.items[0].text, /value > 1/)
  const protectedSearch = await reader.query({ op: 'search', comparison: 'C1', side: 'new', query: 'SEARCH_ONLY_TEST_VALUE', path: '', cursor: 0 }, signal)
  assert.equal(protectedSearch.value.items.length, 0)
  const rootChanges = await reader.query({ op: 'changes', comparison: 'C2', cursor: 0 }, signal)
  assert.ok(rootChanges.value.items.some(item => item.path === 'main.js' && item.status === 'A'))
  assert.equal(git('rev-parse', 'HEAD'), head)
})

test('repair patch validation refuses changed baselines and out-of-scope or newly created files', async t => {
  const { cwd, head } = repository(t)
  const signal = new AbortController().signal
  const reader = new FocusReviewGit(cwd, await reviewComparisons(cwd, [head]))
  const baseline = await prepareReviewRepair(reader, ['main.js'], [head], signal)
  const before = readFileSync(join(cwd, 'main.js'), 'utf8')
  const failWrite = () => assert.fail('A rejected repair must never reach the write boundary')
  await assert.rejects(applyReviewRepair(reader, baseline, patch.replaceAll('main.js', 'caller.js'), signal, failWrite), /未授权/)
  await assert.rejects(applyReviewRepair(reader, baseline, patch.replace('--- a/main.js', '--- /dev/null'), signal, failWrite), /已有文本/)
  writeFileSync(join(cwd, 'main.js'), before + '// edited concurrently\n')
  await assert.rejects(applyReviewRepair(reader, baseline, patch, signal, failWrite), /本地改动|基线/)
})

test('the same conversation stays read-only until a confirmed repair turn grants one patch', async t => {
  const { cwd, head, git } = repository(t)
  const owner = { sessionId: 'workspace', platformId: 'gemini', conversationId: 'existing-chat' }
  const store = new Map()
  const service = new ConversationReview({ getSetting: key => store.get(key), setSetting: (key, value) => store.set(key, value) }, owner.sessionId)
  const payloads = [], answers = [], observations = []
  const location = { comparison: 'C1', side: 'new', path: 'main.js', from: 2, to: 2 }
  const start = await service.prepare(owner, head, true, cwd)
  assert.ok(start.prompt.includes(head))
  assert.ok(!start.prompt.includes('export const result'))
  assert.equal(service.turn(owner, start.token), null)
  service.arm(start)
  assert.equal(service.protected(owner), true)
  assert.equal(service.acknowledge({ ...owner, conversationId: 'other-chat' }, start.token, head, 'turn-other'), false)
  assert.equal(service.acknowledge(owner, start.token, head, 'turn-review'), true)
  const respond = async (turn, id, result) => {
    assert.equal(service.turn(owner, turn.token), turn)
    await service.reply(turn, id, JSON.stringify({ ...result, turn: turn.token }), {
      current: () => service.turn(owner, turn.token) === turn,
      finish: answer => answers.push(answer),
      observe: request => update => observations.push({ request, ...update }),
      send: async text => { payloads.push(text); return 'sent' },
      cwd: () => cwd
    })
  }
  await respond(start, 'unauthorized-patch', { type: 'repair_patch', patch })
  assert.equal(git('status', '--porcelain'), '')
  await respond(start, 'assistant-changes', { type: 'review_tools', calls: [{ op: 'changes', comparison: 'C1' }] })
  await respond(start, 'assistant-diff', { type: 'review_tools', calls: [
    { op: 'diff', comparison: 'C1', file: 'D1' },
    { op: 'search', comparison: 'C1', side: 'new', query: 'const helper' }
  ] })
  await respond(start, 'assistant-report', { type: 'review_report', summary: '发现一个调用回归。', findings: [{
    priority: 'P1', title: '无效的调用参数', trigger: '正常路径调用 helper', impact: '结果恒为 false', suggestion: '保留有效输入', location
  }] })
  assert.match(answers[0], /\[P1\] F01/)
  assert.ok(payloads.some(item => item.includes('caller.js')))
  assert.equal(observations.filter(item => item.status === 'done').length, 2)
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(service.working(owner), false)
  const follow = await service.prepare(owner, 'F01 怎么修', false, cwd)
  assert.equal(follow.phase, 'question')

  const fix = await service.prepare(owner, '修复 F01', false, cwd)
  service.arm(fix)
  assert.equal(service.acknowledge(owner, fix.token, '修复 F01', 'turn-repair'), true)
  await respond(fix, 'repair-inspect', { type: 'review_tools', calls: [{ op: 'read', comparison: 'FIX', side: 'new', path: 'main.js', from: 1, to: 2 }] })
  await respond(fix, 'repair-patch', { type: 'repair_patch', patch })
  assert.equal(fix.phase, 'verification')
  assert.match(readFileSync(join(cwd, 'main.js'), 'utf8'), /helper\(2\)/)
  const guard = new ConversationReview({ getSetting: key => store.get(key), setSetting: () => {} }, owner.sessionId)
  assert.equal(guard.protected(owner), true)
  assert.equal(guard.turn(owner, fix.token), null)
  service.stop(owner)
  assert.equal(service.turn(owner, fix.token), null)
  assert.equal(git('rev-parse', 'HEAD'), head)
})
