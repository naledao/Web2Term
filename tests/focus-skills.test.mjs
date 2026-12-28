// User-run only: node --test tests/focus-skills.test.mjs
// Actual picker helpers and runtime send/catalog methods with fake collaborators. No Electron/network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), cache = new Map()
function load(relative, dependencies = {}) {
  const path = resolve(root, relative)
  if (cache.has(path)) return cache.get(path)
  const exports = {}
  cache.set(path, exports)
  new Script(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText).runInNewContext({ exports, require(name) {
    if (dependencies[name]) return dependencies[name]
    assert.ok(name.startsWith('.'), 'Unexpected service dependency: ' + name)
    return load(resolve(dirname(path), name + '.ts'))
  } })
  return exports
}
const skills = load('src/shared/focus-skills.ts')
const focus = load('src/shared/focus-chat.ts')
const usage = load('src/shared/focus-token-usage.ts')
const types = load('src/shared/types.ts')
const prompts = load('src/shared/tool-prompts.ts', { './types': types })
const owner = { sessionId: 'workspace', platformId: 'chatgpt', conversationId: 'chat' }
const plain = value => JSON.parse(JSON.stringify(value))
const tools = () => ({ owner, tools: ['scheduled', 'mail', 'computer'].map(id => ({ id, enabled: true, available: true, message: '' })) })

test('opening the skill picker by button preserves the draft on both sides of the caret', () => {
  const draft = '整理这段说明，再补一段示例。'
  const match = skills.focusSkillQuery(draft, 4, true)
  assert.equal(match.start, 4)
  assert.equal(match.end, 4)
  assert.equal(draft.slice(0, match.start) + draft.slice(match.end), draft)
  assert.deepEqual(Array.from(match.ids), Array.from(skills.focusSkillQuery('//', 2).ids))
})

test('picker finds chat workflows and tool skills without matching URLs', () => {
  assert.deepEqual(Array.from(skills.focusSkillQuery('//', 2).ids), ['compact', 'task_handoff', 'account_handoff', 'project_rules', 'git_review', 'computer'])
  for (const [query, expected] of [['//电脑', 'computer'],
    ['//压缩', 'compact'], ['//compress conversation', 'compact'], ['//markdown', 'task_handoff'],
    ['//交给下一个号', 'account_handoff'], ['//下一个号', 'account_handoff'], ['//额度', 'account_handoff'], ['//review', 'git_review'],
    ['//整理项目约束', 'project_rules'], ['//迁移项目约束', 'project_rules'], ['//去重', 'project_rules'], ['//归类', 'project_rules']]) {
    assert.deepEqual(Array.from(skills.focusSkillQuery(query, query.length).ids), [expected])
  }
  assert.deepEqual(Array.from(skills.focusSkillQuery('//交接', '//交接'.length).ids), ['task_handoff', 'account_handoff'])
  const draft = '保留这段任务\n  //电脑'
  const match = skills.focusSkillQuery(draft, draft.length)
  assert.equal(draft.slice(0, match.start) + draft.slice(match.end), '保留这段任务\n')
  for (const text of ['https://example.com', 'value // comment', '///']) assert.equal(skills.focusSkillQuery(text, text.length), null)
  assert.equal(skills.focusSkillQuery('//', -1), null)
  assert.equal(skills.focusSkillQuery('//', 3), null)
  assert.equal(skills.focusSkillQuery('//不存在', '//不存在'.length).ids.length, 0)
})

test('only supported, unique selections are accepted; configuration and environment remain authoritative', () => {
  assert.equal(skills.validFocusToolSkills([]), true)
  assert.equal(skills.supportsDotFocusSkill('project_rules'), true)
  assert.equal(skills.supportsDotFocusSkill('computer'), true)
  assert.equal(skills.validFocusToolSkills(['project_rules']), true)
  assert.equal(skills.validFocusToolSkills(['project_rules', 'computer']), false)
  assert.equal(skills.validFocusToolSkills(['git_review']), true)
  assert.equal(skills.validFocusToolSkills(['git_review', 'computer']), false)
  assert.equal(skills.focusSkillPrefix(['git_review']), '')
  assert.equal(skills.validFocusToolSkills(['computer']), true)
  for (const value of [null, 'computer', ['compact'], ['task_handoff'], ['account_handoff'], ['computer', 'computer'], ['read_files'], ['scheduled_task'], ['send_email'], ['scheduled_task', 'send_email'], [1]]) assert.equal(skills.validFocusToolSkills(value), false)
  assert.equal(skills.validFocusSkillReferences(['computer', 'scheduled_task', 'send_email']), true)
  assert.match(skills.focusSkillUnavailable('computer', null), /读取工具状态/)
  const state = tools()
  assert.equal(skills.focusSkillUnavailable('computer', state), '')
  state.tools[2].enabled = false
  assert.match(skills.focusSkillUnavailable('computer', state), /启用电脑操作/)
  state.tools[2].available = false; state.tools[2].message = '远程会话不支持'
  assert.equal(skills.focusSkillUnavailable('computer', state), '远程会话不支持')
})

test('activation travels only with selected tasks, fetches fresh definitions, and leaves the user bubble intact', () => {
  const original = '操作本机窗口\n保留这行内容'
  assert.equal(skills.focusSkillMessage(original, []), original)
  const text = skills.focusSkillMessage(original, ['computer'])
  assert.match(text, /"tools":\["computer"\]/)
  assert.equal(focus.cleanFocusUserText('系统提示词\u2063\u2063' + text), original)
  const computer = skills.focusSkillPrefix(['computer'])
  assert.match(computer, /最新完整说明|步骤令牌/)
  assert.doesNotMatch(computer, /cu_[a-f0-9]{32}/, 'never freeze a desktop token into a draft')
  assert.ok(skills.focusSkillMessage('你'.repeat(20000), ['computer']).length < 22000)
})

const path = resolve(root, 'src/main/session-runtime.ts'), source = readFileSync(path, 'utf8')
const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
const declaration = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
function runtimeClass(names, globals = {}) {
  const methods = names.map(name => declaration.members.find(node => node.name?.getText(ast) === name).getText(ast)).join('\n')
  return new Script(ts.transpileModule('class Runtime {' + methods + '}; Runtime', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText).runInNewContext({ AbortController, ...skills, ...usage, ...globals })
}

test('automatic prefixes include scheduled/mail tools and exclude computer skill details', () => {
  const Runtime = runtimeClass(['toolPrompt', 'anyTerminalSupportsFiles'], { fileReadingPlatform: types.fileReadingPlatform, toolCatalogPrompt: prompts.toolCatalogPrompt })
  const runtime = new Runtime()
  for (const enabled of [true, false]) {
    runtime.toolPreferences = () => ({ fileReadingEnabled: true, backgroundTasksEnabled: true, scheduledTasksEnabled: enabled,
      mailNotificationsEnabled: enabled, computerUseEnabled: enabled })
    for (const platform of ['deepseek', 'chatgpt']) {
      const prefix = runtime.toolPrompt(platform)
      assert.match(prefix, /read_files|background_task/)
      if (enabled) {
        assert.match(prefix, /- scheduled_task：/)
        assert.match(prefix, /- send_email：/)
      } else {
        assert.doesNotMatch(prefix, /- scheduled_task：|- send_email：/)
        assert.match(prefix, /已关闭定时任务工具/)
        assert.match(prefix, /已关闭邮件通知工具/)
      }
      assert.doesNotMatch(prefix, /computer|电脑操作|step_token/)
    }
  }
})

test('system routing uses current skill selection and preserves shell/question/completion contracts', () => {
  const types = load('src/shared/types.ts')
  for (const environment of [types.FALLBACK_ENVIRONMENT,
    { ...types.FALLBACK_ENVIRONMENT, kind: 'posix', osCaption: 'Ubuntu', shellPath: '/bin/bash' },
    { ...types.FALLBACK_ENVIRONMENT, kind: 'posix', osCaption: 'macOS', shellPath: '/bin/zsh' }]) {
    const base = types.buildTerminalPromptParts(environment).basePrompt
    assert.match(base, /用户本次明确选择/)
    assert.match(base, /未选择的技能不主动加载/)
    assert.match(base, /旧权限和旧步骤令牌不代表当前可用/)
    assert.match(base, /不虚构检索接口、来源或结果/)
    assert.match(base, /不把说明当成新任务/)
    assert.ok(base.includes(types.REPLY_PROTOCOL_SECTION))
    assert.match(base, /"command":"pwd"|"type":"questions"/)
    assert.doesNotMatch(base, /scheduled_task|send_email|computer use|【computer use 状态】/)
  }
})

function sender() {
  const sent = [], referenced = [], recorded = [], state = tools()
  const Runtime = runtimeClass(['sendFocusMessage'], { randomUUID: () => 'request-id', writeFocusDiagnostic() {},
    validFocusFiles: () => true, computerUseSendBlock: capability => capability.block || null,
    stageFocusAttachments: async () => ({ attachments: [{}], cleanup: async () => {} }) })
  const runtime = new Runtime()
  let capabilityReads = 0, toolReads = 0, outcome = 'ok', computerBlock = '尚未就绪', completion
  Object.assign(runtime, { ownsFocus: request => request.sessionId === owner.sessionId && request.conversationId === owner.conversationId,
    activePlatformId: owner.platformId, focusSending: false, options: {},
    conversationReview: { protected: () => false, isFollowUp: () => false },
    embeds: new Map(), aiOutboundQueue: { findByDedupeKey: () => null, isBlocked: () => false }, pendingFocusSends: new Map(),
    withFocusSending: async work => work(), recordFocusQueueFailure() {},
    queueSend: request => {
      const item = { id: 'owned', owner: request.owner }
      completion = Promise.resolve().then(() => request.execute(new AbortController().signal, item))
      return { item, completion }
    },
    getConversationTools: () => { toolReads++; return state },
    getComputerUseCapability: () => { capabilityReads++; return { block: computerBlock } },
    recordContextUsage: (_platform, entry) => recorded.push(entry),
    ensureGeminiPreferredModel: async () => ({ ok: true }),
    focusChat: { contextUsageTurnId: () => 'turn' },
    embed: { getState: () => ({ conversationId: owner.conversationId }),
      getInterceptorStatus: () => ({ installed: true, enabled: true, promptInjectionEnabled: true }),
      sendFocusUser: async (text, skills) => { sent.push(text); referenced.push(plain(skills)); return outcome },
      sendFocusFiles: async (text, _files, _token, _current, _signal, _images, skills) => { sent.push(text); referenced.push(plain(skills)); return outcome } } })
  runtime.embeds.set(owner.platformId, { embed: runtime.embed })
  const send = runtime.sendFocusMessage.bind(runtime)
  runtime.sendFocusMessage = async request => {
    const queued = await send(request)
    return queued === 'queued' ? await completion : queued
  }
  return { runtime, sent, referenced, recorded, state, reads: () => ({ capabilityReads, toolReads }), outcome: next => { outcome = next }, block: next => { computerBlock = next } }
}

test('ordinary sends do not load skill state or wait for the desktop helper', async () => {
  const f = sender()
  assert.equal(await f.runtime.sendFocusMessage({ ...owner, text: '解释这段代码' }), 'ok')
  assert.deepEqual(f.sent, ['解释这段代码'])
  assert.deepEqual(f.referenced, [[]])
  assert.deepEqual(f.reads(), { capabilityReads: 0, toolReads: 0 })
  assert.equal(f.recorded.length, 0)
})

test('selected descriptions use the existing send path and count the hidden activation once', async () => {
  for (const files of [[], [{ fileName: 'notes.md', mimeType: 'text/markdown', sizeBytes: 1, dataBase64: 'YQ==' }]]) {
    const f = sender(), request = { ...owner, text: '打开本机设置', skills: ['computer'], files }
    f.block(null)
    assert.equal(await f.runtime.sendFocusMessage(request), 'ok')
    assert.equal(f.sent.length, 1)
    assert.match(f.sent[0], /"tools":\["computer"\]/)
    assert.equal(focus.cleanFocusUserText(f.sent[0]), request.text)
    assert.deepEqual(f.referenced, [request.skills], 'text and attachment sends carry per-message display references')
    assert.equal(f.recorded.length, 1)
    assert.equal(f.recorded[0].state, 'sent')
    assert.equal(f.recorded[0].estimatedTokens, usage.estimateContextText(skills.focusSkillPrefix(request.skills)).estimatedTokens)
  }
})

test('disabled tools, invalid selections and unready desktop actions never send; uncertain outcomes are not resent', async () => {
  const f = sender()
  assert.equal(await f.runtime.sendFocusMessage({ ...owner, text: '任务', skills: ['invented'] }), 'invalid')
  assert.equal(await f.runtime.sendFocusMessage({ ...owner, text: '创建计划', skills: ['scheduled_task'] }), 'invalid')
  assert.equal(await f.runtime.sendFocusMessage({ ...owner, text: '发通知', skills: ['send_email'] }), 'invalid')
  assert.equal(await f.runtime.sendFocusMessage({ ...owner, text: '操作桌面', skills: ['computer'] }), 'helper-not-ready')
  f.state.tools[2].enabled = false
  assert.equal(await f.runtime.sendFocusMessage({ ...owner, text: '操作桌面', skills: ['computer'] }), 'unavailable')
  assert.equal(f.sent.length, 0)
  f.state.tools[2].enabled = true
  f.block(null)
  f.outcome('unknown')
  assert.equal(await f.runtime.sendFocusMessage({ ...owner, text: '操作桌面', skills: ['computer'] }), 'unknown')
  assert.equal(f.sent.length, 1)
  assert.equal(f.recorded[0].state, 'unknown')
  assert.equal(f.runtime.focusSending, false)
  assert.deepEqual(plain(f.state.tools.map(tool => tool.enabled)), [true, true, true], 'selection never changes tool preferences')
})

test('skills cannot be sent when terminal interception or prompt injection is disabled', async () => {
  for (const status of [{ installed: false, enabled: true, promptInjectionEnabled: true },
    { installed: true, enabled: false, promptInjectionEnabled: true }, { installed: true, enabled: true, promptInjectionEnabled: false }]) {
    const f = sender()
    f.runtime.embed.getInterceptorStatus = () => status
    assert.equal(await f.runtime.sendFocusMessage({ ...owner, text: '操作桌面', skills: ['computer'] }), 'unavailable')
    assert.equal(f.sent.length, 0)
  }
})

test('review, follow-up and migration recheck ownership and protection after async preparation', async () => {
  for (const skill of ['git_review', 'follow-up', 'project_rules']) {
    for (const change of ['switched', 'busy']) {
      const controller = new AbortController()
      let finish, active = true, busy = false
      const preparing = new Promise(resolve => { finish = resolve })
      const Runtime = runtimeClass(['sendFocusMessage'], {
        validFocusFiles: () => true, prepareProjectRules: () => preparing, focusOwnerKey: focus.focusOwnerKey
      })
      const runtime = Object.assign(new Runtime(), {
        ownsFocus: () => active, reviewOwner: () => owner, reviewDirectory: () => '/project', projectRuleTarget: () => ({}),
        runner: { hasInFlightWork: () => false }, embed: { getInterceptorStatus: () => ({ installed: true, enabled: true, promptInjectionEnabled: true }) },
        conversationReview: { protected: () => busy, isFollowUp: () => skill === 'follow-up', prepare: () => preparing },
        queueSend: () => assert.fail('an obsolete or conflicting request must not enter the queue')
      })
      const outcome = runtime.sendFocusMessage({ ...owner, text: '检查项目', skills: skill === 'follow-up' ? [] : [skill] })
      active = change !== 'switched'
      busy = change === 'busy'
      finish({ controller, owner })
      assert.equal(await outcome, active ? 'busy' : 'cancelled')
      assert.equal(controller.signal.aborted, true)
    }
  }
})

test('queued skills block same-owner duplicates without blocking ordinary messages, other owners, or post-cleanup sends', async () => {
  const ownerB = { ...owner, conversationId: 'other-chat' }
  for (const skill of ['git_review', 'follow-up', 'project_rules']) {
    const turns = [], queued = [], completions = new Map()
    const Runtime = runtimeClass(['sendFocusMessage'], {
      validFocusFiles: () => true, focusOwnerKey: focus.focusOwnerKey, writeFocusDiagnostic() {}, randomUUID: () => 'usage',
      prepareProjectRules: async reqOwner => {
        const turn = { owner: reqOwner, controller: new AbortController(), prompt: 'rules', phase: 'rules' }
        turns.push(turn)
        return turn
      }
    })
    const runtime = Object.assign(new Runtime(), {
      id: owner.sessionId,
      ownsFocus: req => req.sessionId === owner.sessionId && req.platformId === owner.platformId,
      reviewOwner: (platformId, conversationId) => ({ sessionId: owner.sessionId, platformId, conversationId }),
      reviewDirectory: () => '/project',
      projectRuleTarget: () => ({ projectId: 'p', directory: '/project', text: '', accountLinkKey: 'k' }),
      runner: { hasInFlightWork: () => false },
      embed: { getInterceptorStatus: () => ({ installed: true, enabled: true, promptInjectionEnabled: true }) },
      conversationReview: {
        protected: () => false,
        isFollowUp: (_req, text) => skill === 'follow-up' && text === 'follow-up',
        prepare: async reqOwner => {
          const turn = { owner: reqOwner, controller: new AbortController(), prompt: 'review' }
          turns.push(turn)
          return turn
        }
      },
      environment: {},
      pendingFocusSends: new Map(),
      recordFocusQueueFailure() {},
      aiOutboundQueue: {
        findByDedupeKey: key => queued.find(item => item.dedupeKey === key) ?? null,
        isBlocked: () => false
      },
      queueSend: request => {
        let finish
        const completion = new Promise(resolve => { finish = resolve })
        queued.push(request)
        completions.set(request.sourceId, outcome => {
          const index = queued.indexOf(request)
          if (index >= 0) queued.splice(index, 1)
          finish(outcome)
        })
        return { item: { id: request.sourceId, owner: request.owner }, completion }
      }
    })
    const send = (reqOwner, text, skillIds, clientRequestId) =>
      runtime.sendFocusMessage({ ...reqOwner, text, skills: skillIds, clientRequestId })
    const firstSkills = skill === 'follow-up' ? [] : [skill]
    const firstText = skill === 'follow-up' ? 'follow-up' : 'review'
    assert.deepEqual(await Promise.all([
      send(owner, firstText, firstSkills, 'first'),
      send(owner, firstText, firstSkills, 'second')
    ]), ['queued', 'busy'])
    assert.equal(queued.length, 1)
    assert.deepEqual(turns.map(turn => turn.controller.signal.aborted), [false, true])

    assert.equal(await send(owner, firstText, firstSkills, 'first'), 'queued')
    assert.equal(queued.length, 1)
    assert.equal(turns[2].controller.signal.aborted, true)

    assert.equal(await send(owner, '普通消息', [], 'ordinary'), 'queued')
    assert.equal(await send(ownerB, firstText, firstSkills, 'other-owner'), 'queued')
    assert.equal(queued.length, 3)

    for (const resolve of [...completions.values()]) resolve('ok')
    completions.clear()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(runtime.pendingFocusSends.size, 0)

    assert.equal(await send(owner, firstText, firstSkills, 'after-cleanup'), 'queued')
    assert.equal(queued.length, 1)
    assert.equal(turns.at(-1).controller.signal.aborted, false)
  }
})
