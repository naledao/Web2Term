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
  new Script(source, { filename: target }).runInNewContext({ exports, process, Buffer, TextDecoder, URL, AbortController, AbortSignal,
    require(name) {
      if (name.startsWith('node:')) return nativeRequire(name)
      assert.ok(name.startsWith('.'), 'Unexpected runtime dependency: ' + name)
      return load(resolve(dirname(target), name + '.ts'))
    } })
  return exports
}

const { reviewComposerInput, reviewRevisions, reviewRepairIds, validReviewReport } = load('src/shared/focus-review.ts')
const { buildFocusTurnTimeline } = load('src/shared/focus-history.ts')
const { reviewComparisons, FocusReviewGit, prepareReviewRepair, applyReviewRepair } = load('src/main/focus-review-git.ts')
const { ConversationReview, reviewReply } = load('src/main/focus-review.ts')
const { parseReviewCommand } = load('src/main/focus-review-command.ts')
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
  assert.equal(reviewReply('{"turn":"old","type":"review_report"}', 'new'), null)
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

test('review protection ends with the report and an explicit repair grants one patch', async t => {
  const { cwd, head, initial, git } = repository(t)
  const owner = { sessionId: 'workspace', platformId: 'gemini', conversationId: 'existing-chat' }
  const store = new Map()
  const service = new ConversationReview({ getSetting: key => store.get(key), setSetting: (key, value) => store.set(key, value) }, owner.sessionId)
  const payloads = [], answers = [], reports = [], observations = [], commands = []
  const location = { comparison: 'C1', side: 'new', path: 'main.js', from: 2, to: 2 }
  const start = await service.prepare(owner, head, true, cwd)
  assert.ok(start.prompt.includes(head))
  assert.ok(start.prompt.includes('"command"'))
  assert.ok(!start.prompt.includes('review_tools'))
  assert.ok(!start.prompt.includes('export const result'))
  assert.equal(service.turn(owner, start.token), null)
  service.arm(start)
  assert.equal(service.protected(owner), true)
  assert.equal(service.acknowledge({ ...owner, conversationId: 'other-chat' }, start.token, head, 'turn-other'), false)
  assert.equal(service.acknowledge(owner, start.token, head, 'turn-review'), true)
  const respond = async (turn, id, result) => {
    assert.equal(service.turn(owner, turn.token), turn)
    const command = typeof result.command === 'string' ? { messageId: id, command: result.command,
      description: '', timeoutSeconds: 30, live: true, background: result.background } : undefined
    await service.reply(turn, id, JSON.stringify({ ...result, turn: turn.token }), {
      current: () => service.turn(owner, turn.token) === turn,
      finish: (answer, report) => { answers.push(answer); reports.push(report) },
      observe: request => update => observations.push({ request, ...update }),
      command: async (_request, _signal, _current, run) => {
        const result = await run()
        commands.push(result)
        payloads.push(result.output)
        return 'ok'
      },
      send: async text => { payloads.push(text); return 'sent' },
      cwd: () => cwd
    }, command)
  }
  await respond(start, 'unauthorized-patch', { type: 'repair_patch', patch })
  assert.equal(git('status', '--porcelain'), '')
  await respond(start, 'blocked-write', { command: 'git reset --hard ' + initial })
  await respond(start, 'blocked-background', { command: 'git show --stat ' + head, background: true })
  assert.ok(commands.every(result => result.rejected))
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(git('rev-parse', 'HEAD'), head)
  await respond(start, 'assistant-changes', { command: 'git show --stat ' + head })
  await respond(start, 'assistant-diff', { command: 'git diff ' + initial + ' ' + head + ' -- main.js' })
  await respond(start, 'assistant-search', { command: 'rg -n -F "const helper" caller.js' })
  assert.match(commands.at(-2).output, /\+export const result = helper\(1\)/)
  assert.match(commands.at(-1).output, /caller\.js:1:export const helper/)
  await respond(start, 'assistant-report', { type: 'review_report', summary: '发现一个调用回归。', findings: [
    { priority: 'P3', title: '检查调用方边界', trigger: '调用 helper', impact: '可能产生空结果', suggestion: '复核输入边界',
      location: { ...location, path: 'caller.js', from: 1, to: 1 } },
    { priority: 'P1', title: '无效的调用参数', trigger: '正常路径调用 helper', impact: '结果恒为 false', suggestion: '保留有效输入', location },
    { priority: 'P2', title: '位置尚不明确', trigger: '重复调用', impact: '可能重复处理', suggestion: '检查相关分支' }
  ] })
  assert.match(answers[0], /\[P1\] F01/)
  assert.match(answers[0], /\[P3\] F03[\s\S]+待核实/)
  const report = reports[0]
  assert.equal(validReviewReport(plain(report)), true)
  assert.equal(report.comparisons[0].head, head)
  assert.deepEqual(plain(report.findings.map(item => [item.id, item.priority, !!item.evidenceGap, item.repairAvailable])),
    [['F01', 'P1', false, true], ['F02', 'P2', true, false], ['F03', 'P3', true, false]])
  assert.match(report.findings[1].evidenceGap, /缺少有效/)
  assert.match(report.findings[2].evidenceGap, /未与已读取的变更行对应/)
  const restored = plain({ status: 'answered', executionIds: [], segments: [{
    cycle: 0, sourceMessageId: 'assistant-report', settled: true, parts: [], answer: answers[0], reviewReport: report
  }] })
  const [block] = buildFocusTurnTimeline(restored, new Map(), owner.platformId, new Map([['assistant-report', '原网页渲染内容']]))
  assert.deepEqual(plain(block.answer.reviewReport), plain(report))
  assert.equal(block.answer.text, answers[0])
  assert.equal(await service.source(report, 'F02', cwd), null)
  writeFileSync(join(cwd, 'caller.js'), '// worktree draft\n')
  assert.match((await service.source(report, 'F03', cwd))[0].text, /const helper/)
  git('restore', '--', 'caller.js')
  await assert.rejects(service.prepare(owner, '修复 F03', false, cwd), /无法直接修复/)
  assert.ok(payloads.some(item => item.includes('caller.js')))
  assert.equal(observations.length, 0)
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(service.working(owner), false)
  assert.equal(service.protected(owner), false)
  assert.equal(service.turn(owner, start.token), null)
  assert.equal(await service.prepare(owner, '请用电脑操作观察记事本窗口', false, cwd), null)
  assert.equal(await service.prepare(owner, '这是新的普通消息', false, cwd), null)
  const follow = await service.prepare(owner, 'F01 怎么修', false, cwd)
  assert.equal(follow.phase, 'question')

  const fix = await service.prepare(owner, '修复 F01', false, cwd)
  service.arm(fix)
  assert.equal(service.acknowledge(owner, fix.token, '修复 F01', 'turn-repair'), true)
  await respond(fix, 'repair-inspect', { command: 'git show ' + head + ':main.js | Select-Object -Skip 1 -First 1' })
  assert.match(commands.at(-1).output, /^2\texport const result/)
  await respond(fix, 'repair-patch', { type: 'repair_patch', patch })
  assert.equal(fix.phase, 'verification')
  assert.match(readFileSync(join(cwd, 'main.js'), 'utf8'), /helper\(2\)/)
  const guard = new ConversationReview({ getSetting: key => store.get(key), setSetting: () => {} }, owner.sessionId)
  assert.equal(guard.protected(owner), false)
  assert.equal(guard.isFollowUp(owner, 'F01 怎么修'), true)
  assert.equal(await guard.prepare(owner, '请运行下一项普通任务', false, cwd), null)
  assert.equal(guard.turn(owner, fix.token), null)
  service.stop(owner)
  assert.equal(service.turn(owner, fix.token), null)
  assert.equal(git('rev-parse', 'HEAD'), head)
})

test('an unconfirmed review send releases its reservation and cannot grant late authority', async t => {
  const { cwd, head } = repository(t)
  const owner = { sessionId: 'workspace', platformId: 'chatgpt', conversationId: 'existing-chat' }
  const service = new ConversationReview({ getSetting: () => null, setSetting: () => {} }, owner.sessionId)
  const turn = await service.prepare(owner, head, true, cwd)
  assert.equal(service.arm(turn), true)
  service.sendFinished(turn, 'stuck')
  assert.equal(service.protected(owner), false)
  assert.equal(service.acknowledge(owner, turn.token, head), false)
})

test('review command arguments never grant general shell or repository access', async t => {
  const { cwd, head } = repository(t)
  const reader = new FocusReviewGit(cwd, await reviewComparisons(cwd, [head]))
  for (const command of [
    'git show --stat ' + head + ' ; git reset --hard',
    'git show ' + head + ':main.js | Out-File changed.txt',
    'git show ' + head + ':../notes',
    'git show --ext-diff ' + head,
    'git show HEAD:main.js',
    'git show ' + head + ':main.js | sed -n "1,161p"'
  ]) assert.throws(() => parseReviewCommand(command, reader), undefined, command)
  assert.deepEqual(plain(parseReviewCommand('git show ' + head + ':main.js | sed -n "2p"', reader)),
    { op: 'read', comparison: 'C1', side: 'new', path: 'main.js', from: 2, to: 2 })
})

// The migration and Git review share the same send/acknowledgement boundary.
const { projectNotesVersion } = load('src/main/terminal-notes.ts')

test('project notes use a versioned read request and a verbatim, disposable Markdown attachment', async () => {
  const types = load('src/shared/types.ts')
  const { stageProjectNotes } = load('src/main/focus-attachments.ts')
  const body = '# 项目约定\r\n\r\n  unique-note-marker🧪  \n'
  const version = projectNotesVersion('P', body)
  assert.notEqual(version, projectNotesVersion('Q', body))
  assert.notEqual(version, projectNotesVersion('P', body + '!'))
  for (const platform of ['chatgpt', 'deepseek', 'claude', 'gemini', 'aistudio']) {
    const parts = types.buildTerminalPromptParts({ ...types.FALLBACK_ENVIRONMENT, extraNotes: body, projectNotesVersion: version }, '', platform)
    assert.equal(parts.projectNotesVersion, version)
    for (const prompt of [parts.prefix, parts.basePrompt]) {
      assert.ok(prompt.includes(version) && prompt.includes('read_project_notes'))
      assert.ok(!prompt.includes('unique-note-marker'))
    }
  }
  assert.equal(types.buildTerminalPromptParts({ ...types.FALLBACK_ENVIRONMENT, extraNotes: body, projectNotesVersion: version }).projectNotesVersion, undefined)
  assert.equal(types.buildTerminalPromptParts({ ...types.FALLBACK_ENVIRONMENT, extraNotes: body, projectNotesVersion: undefined }, '', 'chatgpt').projectNotesVersion, undefined)
  const staged = await stageProjectNotes(body)
  try {
    assert.equal(staged.attachment.fileName, 'project-notes.md')
    assert.equal(staged.attachment.mimeType, 'text/markdown')
    assert.deepEqual(readFileSync(staged.attachment.path), Buffer.from(body))
  } finally { await staged.cleanup() }
  assert.throws(() => readFileSync(staged.attachment.path), { code: 'ENOENT' })
})

test('project note requests check the version before queuing and before uploading', async () => {
  const source = ts.createSourceFile('session-runtime.ts', readFileSync(join(root, 'src/main/session-runtime.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
  const method = source.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === 'SessionRuntime').members.find(n => n.name?.getText(source) === 'replyProjectNotes')
  const code = ts.transpileModule(`class Runtime { ${method.getText(source)} }; Runtime`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const Runtime = new Script(code).runInNewContext({ Buffer, projectNotesVersion, randomUUID: nativeRequire('node:crypto').randomUUID,
    projectNotesHint: load('src/shared/types.ts').projectNotesHint, stageProjectNotes: load('src/main/focus-attachments.ts').stageProjectNotes })
  const runtime = new Runtime(), signal = new AbortController().signal, body = '附件中的唯一标记', version = projectNotesVersion('A', body)
  const notes = { projectId: 'A', text: body, projectAttachment: true }, sent = [], receipts = []
  Object.assign(runtime, { environment: { projectNotesVersion: version }, promptInjectionEnabled: true, currentNotes: () => notes,
    tryRestoreGeminiPreferredModel: async () => ({ ok: true }),
    queueSend: job => ({ completion: job.execute(signal) }), enqueueTaskResult: async text => { receipts.push(text); return 'ok' },
    embed: { sendFileResult: async ({ text, attachments }, token, owns) => { assert.ok(owns()); assert.ok(!text.includes(body));
      sent.push(readFileSync(attachments[0].path, 'utf8')); return 'ok' } } })
  const read = patch => runtime.replyProjectNotes({ type: 'read_project_notes', version, ...patch }, { platformId: 'gemini', conversationId: 'C' }, 'M', signal, () => true)
  assert.equal((await read({})).ok, true)
  assert.equal((await read({ version: projectNotesVersion('B', body) })).ok, false)
  assert.equal((await read({ path: '../another-project' })).ok, false)
  assert.ok(receipts.every(text => !text.includes(body)))
  runtime.queueSend = job => { runtime.environment.projectNotesVersion = projectNotesVersion('B', body); return { completion: job.execute(signal) } }
  assert.equal((await read({})).delivery, 'blocked')
  runtime.environment.projectNotesVersion = version
  runtime.queueSend = job => ({ completion: job.execute(signal) })
  runtime.embed.sendFileResult = async (_result, _token, _owns, _signal, _messageId, _projectNotes, onFailureReason) => {
    onFailureReason?.('upload-network-error')
    return 'upload-failed'
  }
  const netFailure = await read({})
  assert.equal(netFailure.ok, false)
  assert.equal(netFailure.delivery, 'failed')
  assert.match(netFailure.message, /附件上传请求失败（连接中断或服务端报错）/)
  assert.deepEqual(sent, [body])
})

test('project migration writes verified lines to the selected project once and rejects unbound replies', async t => {
  const { prepareProjectRules, projectRuleStep } = load('src/main/project-rule-migration.ts')
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'web2term-project-rules-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'AGENTS.md'), '# Rules\r\n- Preserve original data.\r\n')
  const owner = { sessionId: 'mac', platformId: 'gemini', conversationId: 'conversation' }
  const target = { projectId: 'P02', directory, text: '仅在附件中出现的唯一说明', accountLinkKey: 'local' }
  const skill = () => prepareProjectRules(owner, '迁移项目约束', target)
  const service = new ConversationReview({ getSetting: () => null, setSetting: () => assert.fail('unexpected Git context') }, owner.sessionId)
  const access = { target: () => target, save: (content, expected) => { assert.equal(target.text, expected); target.text = content }, confirm: () => assert.fail('unexpected conflict') }
  const turn = await skill()
  assert.equal(service.turn(owner, turn.token), null)
  assert.equal(service.arm(turn), true)
  assert.equal(service.acknowledge({ ...owner, conversationId: 'other' }, turn.token, turn.text), false)
  assert.equal(service.acknowledge(owner, turn.token, turn.text), true)
  const receipts = []
  const handlers = { current: () => service.turn(owner, turn.token) === turn, migration: access,
    readNotes: async request => { assert.equal(request.version, projectNotesVersion(target.projectId, target.text)); return { ok: true, delivery: 'sent', message: 'project-notes.md' } },
    command: () => assert.fail('unexpected shell execution'), observe() {}, finish: text => receipts.push(text),
    send: async text => { receipts.push(text); return 'sent' } }
  const item = { path: 'AGENTS.md', from: 2, to: 2 }
  const receive = (id, body) => service.reply(turn, id, JSON.stringify({ ...body, turn: turn.token }), handlers)
  await receive('list', { type: 'rules_list', path: '.' })
  assert.deepEqual(JSON.parse(receipts.at(-1)).entries, ['AGENTS.md'])
  await receive('read', { type: 'rules_read', path: item.path })
  assert.deepEqual(JSON.parse(receipts.at(-1)).lines, ['1: # Rules', '2: - Preserve original data.'])
  assert.ok(!turn.prompt.includes(target.text))
  await receive('before-attachment', { type: 'rules_save', rules: [item] })
  assert.match(receipts.at(-1), /read_project_notes/)
  assert.ok(!receipts.at(-1).includes(target.text))
  await receive('attachment', { type: 'read_project_notes', version: projectNotesVersion(target.projectId, target.text) })
  await receive('save', { type: 'rules_save', rules: [item, item] })
  assert.match(receipts.at(-1), /新增 1 条.*跳过 1 条/)
  assert.equal(target.text, '仅在附件中出现的唯一说明\n\n- Preserve original data.\n（来源：`AGENTS.md:2-2`）')
  assert.equal(service.turn(owner, turn.token), null)
  const again = await skill()
  again.readVersion = projectNotesVersion(target.projectId, target.text)
  const step = (body, api = access) => projectRuleStep(again, { ...body, turn: again.token }, api, () => true)
  await assert.rejects(step({ type: 'rules_save', rules: [item] }), /未在本次整理中读取/)
  await step({ type: 'rules_read', path: item.path })
  assert.match((await step({ type: 'rules_save', rules: [item] }, { ...access, save: () => assert.fail('duplicate save') })).finish, /无变更/)
  await assert.rejects(step({ type: 'rules_read', path: '../AGENTS.md' }), /相对文档路径/)
  target.projectId = 'other'
  await assert.rejects(step({ type: 'rules_save', rules: [item] }), /项目、目录或账号关联已变化/)
})

test('migration rechecks the note and source before replacing a user-confirmed conflicting rule', async t => {
  const { prepareProjectRules, projectRuleStep } = load('src/main/project-rule-migration.ts')
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'web2term-project-conflict-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'Rules.md')
  writeFileSync(path, 'Use format B.\n')
  const target = { projectId: 'P', directory, text: 'Use format A.', accountLinkKey: 'local' }
  const turn = await prepareProjectRules({ sessionId: 's', conversationId: 'c', platformId: 'gemini' }, '迁移', target)
  const access = { target: () => target, confirm: async () => false, save: text => { target.text = text } }
  const step = body => projectRuleStep(turn, { ...body, turn: turn.token }, access, () => true)
  const read = { type: 'rules_read', path: 'Rules.md' }
  const save = { type: 'rules_save', rules: [{ path: read.path, from: 1, to: 1, conflictsWith: target.text }] }
  await step(read)
  turn.readVersion = projectNotesVersion(target.projectId, target.text)
  assert.match((await step(save)).finish, /无变更/)
  access.confirm = async () => { target.text += '\nConcurrent edit.'; return true }
  const changed = (await step(save)).send
  assert.match(changed, /read_project_notes/)
  assert.doesNotMatch(changed, /Concurrent edit/)
  turn.readVersion = projectNotesVersion(target.projectId, target.text)
  assert.equal(target.text, 'Use format A.\nConcurrent edit.')
  access.confirm = async () => true
  assert.match((await step(save)).finish, /替换 1 条/)
  assert.equal(target.text, 'Use format B.\n（来源：`Rules.md:1-1`）\nConcurrent edit.')
  turn.target.text = target.text
  turn.readVersion = projectNotesVersion(target.projectId, target.text)
  writeFileSync(path, 'Updated source text.\n')
  await assert.rejects(step(save), /文件 .* 发生变化|文件 .*发生变化/)
})

test('restored project migration displays its local result after the tool cards', () => {
  const call = (id, cycle, status) => ({ tool: 'project_rules', sourceMessageId: id, cycle, status })
  const saved = '已保存到项目补充说明。新增 41 条，替换 0 条，跳过 0 条。'
  const noChange = '项目说明无变更。新增 0 条，替换 0 条，跳过 41 条。'
  const failure = '文件 Rules.md 在读取后发生变化，请重新迁移。'
  for (const [receipt, status] of [[saved, 'done'], [noChange, 'done'], [failure, 'failed']]) {
    const restored = { status: 'answered', executionIds: [], toolCalls: [call('read', 0, 'done'), call('save', 1, status)],
      segments: [{ cycle: 0, sourceMessageId: 'read', settled: true, parts: [], answer: '' },
        { cycle: 1, sourceMessageId: 'save', settled: true, parts: [], answer: receipt }] }
    const raw = new Map([['read', '{"type":"rules_read"}'], ['save', '{"type":"rules_save"}']])
    const blocks = buildFocusTurnTimeline(restored, new Map(), 'gemini', raw)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].process.toolCalls.length, 2)
    assert.equal(blocks[0].answer.text, receipt)
    restored.status = 'working'
    assert.equal(buildFocusTurnTimeline(restored, new Map(), 'gemini', raw)[0].answer, null)
  }
})

test('generalized organizer supports direct text, removals, and no-directory sessions with validation', async () => {
  const { prepareProjectRules, projectRuleStep } = load('src/main/project-rule-migration.ts')
  const owner = { sessionId: 'ws', platformId: 'deepseek', conversationId: 'chat' }
  const target = {
    projectId: 'P03',
    directory: null,
    text: '- Use pnpm.\n（来源：`README.md:1-1`）\n\n- Old rule to keep.',
    accountLinkKey: 'local'
  }
  const turn = await prepareProjectRules(owner, '整理刚才对话里的约束并去掉旧条款', target)
  assert.match(turn.prompt, /整理项目约束/)
  assert.match(turn.prompt, /read_project_notes/)
  assert.match(turn.prompt, /不是项目目录里的文件/)
  assert.doesNotMatch(turn.prompt, /W2T_RULES_/)
  assert.doesNotMatch(turn.prompt, /"turn"\s*:/)
  assert.ok(!turn.prompt.includes(target.text))
  const confirms = []
  let decision = false
  const access = {
    target: () => target,
    save: (text, expected) => { assert.equal(target.text, expected); target.text = text },
    confirm: async (oldRule, newRule, kind) => { confirms.push([kind, oldRule, newRule]); return decision }
  }
  const step = body => projectRuleStep(turn, body, access, () => true)
  const listReply = await step({ type: 'rules_list', path: '.' })
  assert.match(JSON.parse(listReply.send).error, /未绑定可读取的本机项目目录/)
  const readReply = await step({ type: 'rules_read', path: 'AGENTS.md', start: 1 })
  assert.match(JSON.parse(readReply.send).error, /未绑定可读取的本机项目目录/)
  assert.match((await step({ type: 'rules_save', rules: [{ text: '- New conversation rule.' }] })).send, /read_project_notes/)
  turn.readVersion = projectNotesVersion(target.projectId, target.text)
  await assert.rejects(step({ type: 'rules_save', rules: [{ text: '- Mix', path: 'a.md', from: 1, to: 1 }] }), /格式无效/)
  await assert.rejects(step({ type: 'rules_save', rules: [{ remove: '- Use pnpm.', conflictsWith: '- Use pnpm.' }] }), /格式无效/)
  await assert.rejects(step({ type: 'rules_save', rules: [{ text: 'x'.repeat(65 * 1024) }] }), /64 KiB/)

  const declined = await step({ type: 'rules_save', rules: [
    { text: '- New conversation rule.' },
    { text: '- New conversation rule.' },
    { text: '- Use pnpm 10.', conflictsWith: '- Use pnpm.' },
    { remove: '- Old rule to keep.' }
  ] })
  assert.match(declined.finish, /新增 1 条.*替换 0 条.*跳过 3 条/)
  assert.deepEqual(confirms.map(entry => entry[0]), ['conflict', 'remove'])
  assert.equal(target.text, '- Use pnpm.\n（来源：`README.md:1-1`）\n\n- Old rule to keep.\n\n- New conversation rule.')

  turn.target.text = target.text
  turn.readVersion = projectNotesVersion(target.projectId, target.text)
  decision = true
  confirms.length = 0
  const applied = await step({ type: 'rules_save', rules: [
    { text: '- Use pnpm 10.', conflictsWith: '- Use pnpm.' },
    { remove: '- Old rule to keep.' }
  ] })
  assert.match(applied.finish, /新增 0 条.*替换 1 条.*移除 1 条.*跳过 0 条/)
  assert.equal(target.text, '- Use pnpm 10.\n\n- New conversation rule.')
})

test('generalized organizer replace mode requires read and confirm for non-empty notes and writes empty notes directly', async () => {
  const { prepareProjectRules, projectRuleStep } = load('src/main/project-rule-migration.ts')
  const owner = { sessionId: 'ws', platformId: 'chatgpt', conversationId: 'chat' }
  const target = { projectId: 'P04', directory: null, text: '', accountLinkKey: 'local' }
  let confirmCalls = 0
  let decision = false
  const access = {
    target: () => target,
    save: (text, expected) => { assert.equal(target.text, expected); target.text = text },
    confirm: async (oldRule, newRule, kind) => {
      confirmCalls++
      assert.equal(kind, 'replace')
      assert.ok(oldRule)
      return decision
    }
  }
  const initial = await prepareProjectRules(owner, '整理成主题结构', target)
  const initialSave = await projectRuleStep(initial, { type: 'rules_save', turn: initial.token, mode: 'replace', content: '# 构建\n- 运行 npm run build\n' }, access, () => true)
  assert.match(initialSave.finish, /更新项目补充说明/)
  assert.equal(confirmCalls, 0)
  assert.equal(target.text, '# 构建\n- 运行 npm run build')

  const reorganize = await prepareProjectRules(owner, '合并归类', target)
  const step = body => projectRuleStep(reorganize, { ...body, turn: reorganize.token }, access, () => true)
  await assert.rejects(step({ type: 'rules_save', mode: 'replace', content: 'x', rules: [] }), /无效/)
  assert.match((await step({ type: 'rules_save', mode: 'replace', content: '# 精简版\n- A' })).send, /read_project_notes/)
  reorganize.readVersion = projectNotesVersion(target.projectId, target.text)
  await assert.rejects(step({ type: 'rules_save', mode: 'replace', content: 'bad\0text' }), /无效/)
  await assert.rejects(step({ type: 'rules_save', mode: 'replace', content: 'a'.repeat(65 * 1024) }), /64 KiB/)

  const declined = await step({ type: 'rules_save', mode: 'replace', content: '# 精简版\n- A' })
  assert.match(declined.finish, /保留现有/)
  assert.equal(confirmCalls, 1)
  assert.equal(target.text, '# 构建\n- 运行 npm run build')

  const concurrent = { ...access, confirm: async () => { target.text += '\n- Concurrent'; return true } }
  const refresh = await projectRuleStep(reorganize, { type: 'rules_save', turn: reorganize.token, mode: 'replace', content: '# 精简版\n- A' }, concurrent, () => true)
  assert.match(refresh.send, /read_project_notes/)
  assert.equal(target.text, '# 构建\n- 运行 npm run build\n- Concurrent')

  reorganize.readVersion = projectNotesVersion(target.projectId, target.text)
  decision = true
  const cleared = await step({ type: 'rules_save', mode: 'replace', content: '   ' })
  assert.match(cleared.finish, /清空项目补充说明/)
  assert.equal(target.text, '')

  // Existing chats may still carry a stale W2T_RULES_* turn field; it is ignored without blocking the save.
  reorganize.target.text = target.text
  reorganize.readVersion = undefined
  const legacySaved = await projectRuleStep(reorganize, {
    type: 'rules_save',
    turn: 'W2T_RULES_13f31d6ee7ed4e0a861f298f137b7e20',
    mode: 'replace',
    content: '# 恢复整理\n- 对话即所得'
  }, access, () => true)
  assert.match(legacySaved.finish, /更新项目补充说明/)
  assert.equal(target.text, '# 恢复整理\n- 对话即所得')
})

test('interceptor detects standalone live rules requests with or without turn and ignores quoted examples', () => {
  const source = readFileSync(join(root, 'src/main/injected/send-interceptor.js'), 'utf8')
  const grab = pattern => {
    const match = pattern.exec(source)
    assert.ok(match, 'missing helper: ' + pattern)
    return match[0]
  }
  const reported = []
  const settledCalls = []
  const api = new Script([
    grab(/const balancedObjects = [\s\S]*?\n  \}/),
    grab(/const looksLikeProjectRulesReply = [^\n]+/),
    grab(/const looksLikeStandaloneProjectRulesReply = [^\n]+/),
    grab(/const checkProjectRulesRequest = [\s\S]*?\n  \}/),
    '({ checkProjectRulesRequest })'
  ].join('\n')).runInNewContext({
    state: { enabled: true, promptInjectionEnabled: true, awaitingReplySince: 1, taskPromptGeneration: 2, lastCommandMessageId: null, replyActionDetected: false },
    mailSourceSubmissionId: 'user:1',
    location: { pathname: '/a/chat/s/1' },
    computerPageEpoch: 'epoch-1',
    readMailNotificationText: node => node.text,
    settleAssistantReply: (id, text, cb) => settledCalls.push({ id, text, cb }),
    setReplyWaiting: () => {},
    report: payload => reported.push(payload)
  })
  const standalone = JSON.stringify({ type: 'rules_save', turn: 'W2T_RULES_13f31d6ee7ed4e0a861f298f137b7e20', mode: 'replace', content: '# 项目约束\n- 简洁 {ok}' })
  assert.equal(api.checkProjectRulesRequest({ text: standalone }, 'm1', standalone), true)
  assert.equal(reported.length, 1)
  assert.equal(reported[0].event, 'project-rules-request')
  assert.equal(reported[0].rawJson, standalone)

  const fenced = '```json\n' + JSON.stringify({ type: 'rules_save', rules: [{ text: '- 新条款' }] }) + '\n```'
  assert.equal(api.checkProjectRulesRequest({ text: fenced }, 'm2', fenced), true)
  assert.equal(reported.length, 2)

  const quoted = '示例说明：你可以输出 ' + JSON.stringify({ type: 'rules_save', rules: [] }) + ' 来结束。'
  assert.equal(api.checkProjectRulesRequest({ text: quoted }, 'm3', quoted), false)
  assert.equal(reported.length, 2)

  const partial = '{"type":"rules_save","mode":"replace","content":"streaming'
  assert.equal(api.checkProjectRulesRequest({ text: partial }, 'm4', partial, false), true)
  assert.equal(settledCalls.length, 1)
  settledCalls[0].cb({ text: partial })
  assert.equal(reported.length, 3)
  assert.equal(reported[2].rawJson, '{"type":"rules_save","invalid":true}')
})
