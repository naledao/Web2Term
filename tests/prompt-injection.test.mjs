// User-run only: node --test tests/prompt-injection.test.mjs
// Actual injection planner, real terminal prompt builder and ledger persistence with in-memory SQLite.
// No Electron, real page, shell or network.
import { normalizeGroupTurnToken } from '../src/shared/group-chat.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Script } from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'
import { progressVmModules } from './fixtures/progress-vm-modules.mjs'
import { taskContextModule } from './fixtures/task-context-module.mjs'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
function load(path, dependencies = {}) {
  const exports = {}
  new Script(compile(readFileSync(new URL(path, import.meta.url), 'utf8'))).runInNewContext({
    exports, structuredClone, require(name) {
      const value = dependencies[name] ?? progressVmModules[name]
      assert.ok(value, 'Unexpected test dependency: ' + name)
      return value
    }
  })
  return exports
}
function methods(path, name, names, globals = {}) {
  const ast = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
  const declaration = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === name)
  const body = names.map(name => declaration.members.find(node => node.name?.getText(ast) === name).getText(ast)).join('\n')
  return new Script(compile(`class Subject { ${body} }; Subject`)).runInNewContext({ structuredClone, ...globals })
}

const injection = load('../src/shared/prompt-injection.ts')
const files = load('../src/shared/file-requests.ts')
const background = load('../src/shared/background-tasks.ts', { './autonomous-task': taskContextModule })
const types = load('../src/shared/types.ts', { './file-requests': files, './background-tasks': background })
const { ConversationTools } = load('../src/main/conversation-tools.ts', {
  '../shared/conversation-tools': load('../src/shared/conversation-tools.ts'),
  '../shared/platform-accounts': load('../src/shared/platform-accounts.ts'),
  './computer-use-settings': load('../src/main/computer-use-settings.ts'),
  '../shared/prompt-injection': injection
})
const Store = methods('../src/main/db.ts', 'ConversationStore', ['getSetting', 'setSetting', 'setSettings'])
const { planInjection, commitInjection, addInjectionTraffic, noteInjectionViolation, parseInjectionLedger, splitPromptSections } = injection
const Embed = methods('../src/main/embed.ts', 'ChatGptEmbed', [
  'planPrefix', 'confirmInjection', 'handlePageReport', 'conversationIdAtUrl', 'conversationIdAtPath', 'sendTaskResult'
], {
  randomUUID, URL, withReplyProtocol: types.withReplyProtocol,
  REPLY_PROTOCOL_VERSION: types.REPLY_PROTOCOL_VERSION, replyProtocolReminderFor: types.replyProtocolReminderFor,
  INTERCEPTOR_LOG_TAG: '[cmd-terminal] ', normalizeGroupTurnToken,
  console: { info() {}, warn() {} }, writeReplyDiagnostic() {}, writePromptDiagnostic() {}
})

const linux = { ...types.FALLBACK_ENVIRONMENT, kind: 'posix', osCaption: 'Ubuntu 24.04', shellPath: '/bin/bash', workingDirectory: '/srv/app', detected: true }
const tools = '【工具目录】\n以下只列出当前对话可用工具的摘要，不含调用格式：\n- read_files：读取文件。'
const prefix = (env = linux, toolPrompt = tools) => types.buildTerminalPromptParts(env, toolPrompt).prefix
const sent = (ledger, plan) => commitInjection(ledger, plan, 1)
const plain = value => JSON.parse(JSON.stringify(value))

function resultLedgerFixture() {
  let ledger = sent(null, planInjection(null, prefix(), 'deepseek')), conversationId = 'chat-a'
  const commits = [], usage = []
  const embed = Object.assign(new Embed(), {
    platform: { id: 'deepseek', conversationIdFromPath: path => path.slice(1) || null }, taskPromptGeneration: 7, taskPromptInjected: true,
    interceptor: { prefix: prefix(), enabled: true, promptInjectionEnabled: true, injectedCount: 0, taskStartedAt: 100, taskFinishedAt: null },
    liveContents: () => ({ getURL: () => 'https://example.test/' + (conversationId ?? '') }), getInterceptorStatus: () => ({}),
    contextUsage: { confirmedUsage: value => usage.push(value) },
    handlers: {
      planInjection: full => planInjection(ledger, full, 'deepseek'),
      onInjectionSent(_id, plan) { assert.ok(plan); commits.push(plan); ledger = commitInjection(ledger, plan, 200); embed.planPrefix('https://example.test/' + conversationId) },
      onRawSent(chars) { ledger = addInjectionTraffic(ledger, chars) }, onPromptInjected() {}, onInterceptor() {}
    }
  })
  return { embed, commits, usage, ledger: () => ledger,
    due() { ledger = addInjectionTraffic(ledger, injection.injectionBudget('deepseek')); return this.plan() },
    plan() { const text = embed.planPrefix('https://example.test/' + (conversationId ?? '')); return { text, token: embed.injectionPlanToken } },
    navigate(id) { conversationId = id },
    report(payload) { embed.handlePageReport('[cmd-terminal] ' + JSON.stringify({ taskPromptGeneration: 7, ...payload })) }
  }
}

test('desktop text reminders and Gemini command recovery have separate send flags', async () => {
  for (const id of ['gemini', 'deepseek', 'chatgpt']) {
    const { embed } = resultLedgerFixture()
    embed.contextUsage = undefined
    const sends = []
    Object.assign(embed.platform, { id, homeUrl: 'https://example.test' })
    const contents = embed.liveContents()
    embed.liveContents = () => ({
      ...contents, isDestroyed: () => false,
      executeJavaScript: script => new Script(script).runInNewContext({ window: { __cmdTerminalInterceptor: {
        sendComputerResult(_text, options) { sends.push(options); return 'ok' }
      } } })
    })
    for (const flags of [{ computerResult: true }, { commandResult: true }]) {
      assert.equal(await embed.sendTaskResult('result', 'chat-a', new AbortController().signal, undefined, flags), 'ok')
    }
    assert.equal(sends[0].computerResult, true)
    assert.equal(sends[0].includeToolReminder, id === 'gemini')
    assert.equal(sends[0].commandResult, undefined)
    assert.equal(sends[1].commandResult === true, id === 'gemini')
    assert.ok(sends[1].computerResultToken)
  }
})

test('mid-task result confirmation commits the full refresh before counting its result body', () => {
  const f = resultLedgerFixture(), due = f.due(), before = f.ledger()
  assert.equal(f.embed.injectionPlan.reason, 'budget')
  f.report({ event: 'injected', prefixLength: due.text.length, injectionPlanToken: due.token, promptInjected: true })
  f.report({ event: 'send-failed' })
  assert.equal(f.ledger(), before, 'preparation or failure cannot reset the ledger')
  f.report({ event: 'sent-raw', promptInjected: true, injectionPlanToken: due.token, textLength: 99, pagePath: '/chat-a',
    contextUsage: { id: 'result-prefix', estimatedTokens: 123, characters: due.text.length + 2 } })
  assert.equal(f.commits.length, 1); assert.equal(f.commits[0].mode, 'full')
  assert.equal(f.ledger().charsSinceFull, 99)
  assert.equal(f.ledger().fullAt, 200)
  assert.equal(f.usage.length, 1)
  assert.equal(f.embed.taskPromptGeneration, 7)
  assert.equal(f.embed.interceptor.taskStartedAt, 100)
  assert.equal(f.embed.interceptor.taskFinishedAt, null)
  f.embed.confirmInjection({ event: 'sent-raw', promptInjected: true, injectionPlanToken: due.token })
  assert.equal(f.commits.length, 1, 'a repeated acknowledgement cannot recommit the same full plan')
})

test('equal-length replans keep the exact submitted sections until acknowledgement', () => {
  const f = resultLedgerFixture(), due = f.due()
  const original = f.embed.injectionPlan
  f.embed.interceptor.prefix = prefix(linux, tools.replace('读取文件。', '读取目录。'))
  const newer = f.plan()
  assert.equal(newer.text.length, due.text.length)
  assert.notEqual(newer.token, due.token)
  f.report({ event: 'sent-raw', promptInjected: true, injectionPlanToken: due.token, textLength: 15 })
  assert.deepEqual(plain(f.commits[0].sections), plain(original.sections))
  assert.equal(f.embed.injectionPlan.reason, 'changed', 'the newer tool section remains due after sending the old plan')
  assert.equal(f.ledger().charsSinceFull, 15)
})

test('stale task, conversation and unknown plan acknowledgements cannot reset the injection ledger', () => {
  for (const change of ['task', 'conversation', 'unknown']) {
    const f = resultLedgerFixture(), due = f.due(), before = f.ledger()
    if (change === 'task') f.embed.taskPromptGeneration++
    if (change === 'conversation') f.navigate('chat-b')
    f.report({ event: 'sent-raw', promptInjected: true, injectionPlanToken: change === 'unknown' ? 'missing-plan' : due.token,
      textLength: 0, pagePath: '/chat-a' })
    assert.equal(f.commits.length, 0, change)
    assert.equal(f.ledger(), before, change)
  }
})

test('an initial human send can commit its draft plan after the site creates the conversation', () => {
  const f = resultLedgerFixture()
  f.navigate(null); const draft = f.due()
  f.navigate('new-chat')
  f.report({ event: 'sent', promptInjected: true, injectionPlanToken: draft.token })
  assert.equal(f.commits.length, 1)
  assert.equal(f.ledger().charsSinceFull, 0)
})

test('the real prompt splits into its headed sections and keeps inline markers inside them', () => {
  const sections = splitPromptSections(prefix())
  const keys = sections.map(section => section.key)
  for (const heading of ['【角色】', '【任务路由】', '【工作协议】', '【需要执行时】', '【执行环境】', '【工具目录】']) assert.ok(keys.includes(heading), heading)
  assert.ok(!keys.includes('【上一条命令执行结果】'), 'an inline marker does not start a section')
  assert.equal(new Set(keys).size, keys.length, 'repeated headings get distinct keys')
  const completion = sections.filter(section => section.heading === '【任务完成】')
  assert.equal(completion.length, 1, 'standalone markers inside examples are not section headings')
  assert.equal(completion[0].text, types.REPLY_PROTOCOL_SECTION)
  const answers = [...completion[0].text.matchAll(/```text\n([\s\S]*?)\n```/g)].map(match => match[1])
  assert.deepEqual(answers, ['【任务完成】\n早上好。', '【任务完成】\n当前目录有 README.md 和 package.json。'])
  assert.match(completion[0].text, /普通问答.*必须用此格式/)
  assert.match(completion[0].text, /请求工具.*questions.*等待必要结果.*尚未核实.*不写完成标记/)
  const examples = [...prefix().matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]))
  assert.deepEqual(examples, [
    { command: 'pwd', description: '查看当前目录', timeout_seconds: 30 },
    { type: 'questions', questions: [{ question: '需要确认的问题', options: ['选项A', '选项B'] }] }
  ])
  const askSection = sections.find(section => section.heading === '【判断与确认】').text
  assert.match(askSection, /提问时单独发一个 JSON 代码块/)
  assert.match(askSection, /questions 含 1–20 项/)
  assert.match(askSection, /JSON 中换行写 \\n/)
  assert.match(types.REPLY_PROTOCOL_REMINDER, /^【回复约定】结合上下文判断目标。涉及实现或修复时按本轮授权直接动手。/)
})

test('truncated role and reminder prefixes are still recognized as injected conversation titles', () => {
  const focus = load('../src/shared/focus-chat.ts')
  for (const text of [types.TERMINAL_PROMPT_ROLE_SECTION, types.REPLY_PROTOCOL_REMINDER, '本对话此前注入的环境与工具约定继续有效。']) {
    assert.equal(focus.cleanGeminiConversationTitle(text.slice(0, 26) + ' - Google Gemini'), '')
    assert.equal(focus.cleanAiStudioConversationTitle(text.slice(0, 26) + ' | Google AI Studio'), '')
  }
})

test('routing updates include platform guidance once and retain the short reply contract', () => {
  for (const [platform, marker] of [['deepseek', '「智能搜索」'], ['gemini', 'Gemini 搜索']]) {
    const full = types.buildTerminalPrefix(linux, tools, platform)
    const ledger = sent(null, planInjection(null, prefix(), platform))
    const delta = planInjection(ledger, full, platform)
    assert.deepEqual(plain(delta.changed), ['【任务路由】'])
    const transmitted = types.withReplyProtocol(delta.prefix, platform)
    assert.equal(transmitted.split(marker).length, 2)
    assert.ok(transmitted.endsWith(types.REPLY_PROTOCOL_REMINDER))
    const embed = Object.assign(new Embed(), { platform: { id: platform }, interceptor: { prefix: full },
      handlers: { planInjection: () => delta } })
    assert.equal(embed.planPrefix('unused'), transmitted)
    assert.equal(embed.prefixReplyProtocolLength, types.REPLY_PROTOCOL_REMINDER.length)
    const next = sent(ledger, { ...delta, prefix: transmitted })
    assert.equal(next.charsSinceFull, transmitted.length)
    const anchor = planInjection(next, full, platform)
    assert.equal(anchor.mode, 'none')
    const anchorEmbed = Object.assign(new Embed(), { platform: { id: platform }, interceptor: { prefix: full },
      handlers: { planInjection: () => anchor } })
    const anchorTransmitted = anchorEmbed.planPrefix('unused')
    assert.ok(anchorTransmitted.endsWith(types.replyProtocolReminderFor(platform)))
    assert.equal(anchorEmbed.prefixReplyProtocolLength, types.replyProtocolReminderFor(platform).length)
  }
})

test('full prompts keep shell-specific rules, private connection data and user notes separate', () => {
  const notes = '本项目只读。\n保留此行。'
  const prompt = env => types.buildTerminalPrompt({ ...env, extraNotes: notes, remoteName: 'private-name', remoteTarget: 'private-target' }, tools)
  const win51 = prompt({ ...types.FALLBACK_ENVIRONMENT, powerShellVersion: '5.1' })
  const win7 = prompt({ ...types.FALLBACK_ENVIRONMENT, powerShellExe: 'pwsh.exe', powerShellVersion: '7.4' })
  const ubuntu = prompt(linux)
  const mac = prompt({ ...linux, osCaption: 'macOS', shellPath: '/bin/zsh' })
  for (const text of [win51, win7, ubuntu, mac]) {
    assert.doesNotMatch(text, /private-name|private-target/)
    assert.ok(text.endsWith(notes))
    assert.match(text, /持久、非交互/)
    assert.match(text, /勿用 exit/)
    assert.equal(splitPromptSections(text).filter(s => s.heading === '【执行环境】').length, 1)
  }
  assert.match(win51, /不支持 &&\/\|\|/)
  assert.match(win51, /WriteAllText.*UTF8Encoding/)
  assert.doesNotMatch(win7, /不支持 &&|PowerShell 5\.1/)
  for (const text of [win51, win7]) assert.match(text, /保留原编码、BOM、换行及末尾换行/)
  assert.match(ubuntu, /包管理按发行版/)
  assert.doesNotMatch(ubuntu, /Homebrew|WriteAllText/)
  assert.match(mac, /BSD[\s\S]*command -v brew[\s\S]*zsh 通配符/)
  assert.doesNotMatch(mac, /包管理按发行版|WriteAllText/)
})

test('fenced examples keep headings through nested, shorter and mismatched fence lines', () => {
  for (const fence of ['````', '~~~~']) {
    const text = ['【任务完成】', fence + 'text', '【角色】', fence.slice(0, 3), '【任务完成】',
      fence[0] === '`' ? '~~~~' : '````', '【工具目录】', fence + ' extra', '【等待】', fence,
      '【执行环境】', 'current', '【执行环境】', 'other'].join('\n')
    const sections = splitPromptSections(text)
    assert.deepEqual(plain(sections.map(section => section.key)), ['【任务完成】', '【执行环境】', '【执行环境】#2'])
    assert.ok(sections[0].text.includes('【等待】'))
  }
})

test('the actual embed plan carries one reply contract and commits its exact transmitted size', () => {
  const original = types.buildTerminalPrefix(linux, tools, 'deepseek')
  const updated = types.buildTerminalPrefix(linux, tools + '\n- send_email：发送邮件。', 'deepseek')
  const reminder = types.replyProtocolReminderFor('deepseek')
  const first = planInjection(null, original, 'deepseek'), ledger = sent(null, first)
  const plans = [first, planInjection(ledger, original, 'deepseek'),
    planInjection(ledger, updated, 'deepseek'),
    planInjection(noteInjectionViolation(ledger), original, 'deepseek')]
  assert.deepEqual(plans.map(plan => plan.mode), ['full', 'none', 'delta', 'reminder'])
  for (const plan of plans) {
    const embed = Object.assign(new Embed(), { platform: { id: 'deepseek' }, interceptor: { prefix: original },
      handlers: { planInjection: () => plan } })
    const actual = embed.planPrefix('unused')
    assert.equal(embed.injectionPlan.prefix, actual)
    const full = actual.includes(types.REPLY_PROTOCOL_SECTION)
    assert.equal(actual.includes(reminder), !full)
    assert.equal(actual.split(full ? types.REPLY_PROTOCOL_SECTION : reminder).length, 2)
    assert.equal(actual.split('「智能搜索」').length, 2)
    if (plan.mode !== 'full') {
      assert.equal(sent(ledger, embed.injectionPlan).charsSinceFull - ledger.charsSinceFull, actual.length)
    }
    if (plan.mode === 'delta') assert.ok(actual.includes('send_email') && !actual.includes('【执行环境】'))
  }
})

test('Gemini gets its execution guidance in full prompts, saved-conversation updates and short reminders', () => {
  const guidance = 'Gemini 搜索或原生工具额度用尽时仍照常提交'
  for (const environment of [linux, types.FALLBACK_ENVIRONMENT]) {
    const parts = types.buildTerminalPromptParts(environment, tools, 'gemini')
    assert.ok(parts.basePrompt.includes(guidance))
    assert.ok(parts.prefix.includes(guidance))
    assert.ok(!types.buildTerminalPromptParts(environment, tools, 'chatgpt').prefix.includes(guidance))
  }
  const full = types.buildTerminalPromptParts(linux, tools, 'gemini').prefix
  const oldLedger = sent(null, planInjection(null, prefix(), 'gemini'))
  const updated = planInjection(oldLedger, full, 'gemini')
  assert.equal(updated.mode, 'delta')
  assert.ok(updated.prefix.includes(guidance))
  const ledger = sent(null, planInjection(null, full, 'gemini'))
  const embed = Object.assign(new Embed(), { platform: { id: 'gemini' }, interceptor: { prefix: full },
    handlers: { planInjection: () => planInjection(ledger, full, 'gemini') } })
  const reminder = types.replyProtocolReminderFor('gemini')
  assert.ok(embed.planPrefix('unused').endsWith(reminder))
  assert.ok(reminder.includes(guidance))
  assert.ok(!types.replyProtocolReminderFor('deepseek').includes(guidance))
})

test('DeepSeek carries its own concise search, anti-loop and file guidance in prompt routing and reminders', () => {
  const guidance = '「智能搜索」'
  const full = types.buildTerminalPromptParts(linux, tools, 'deepseek').prefix
  const updated = planInjection(sent(null, planInjection(null, prefix(), 'deepseek')), full, 'deepseek')
  assert.equal(updated.mode, 'delta')
  const reminder = types.replyProtocolReminderFor('deepseek')
  const routingSection = splitPromptSections(full).find(section => section.heading === '【任务路由】').text
  assert.ok(reminder.length < routingSection.length, 'per-turn reminder stays shorter than full routing')
  for (const text of [full, updated.prefix, reminder]) {
    assert.ok(text.includes(guidance))
    assert.match(text, /schema 报错.*单个 command.*核实/)
    assert.match(text, /每轮最多 2 次.*(?:可执行线索|有线索).*(?:连续|连) 2 次无新信息/)
    assert.match(text, /最小只读检查.*最小可行值/)
    assert.match(text, /勿反复权衡等价方案或是否合并脚本/)
    assert.match(text, /read_files.*普通文件/)
    assert.match(text, /首个合法请求.*(?:立即输出|即发) Web2Term JSON.*读取失败.*不列手动命令/)
  }
  assert.ok(!types.replyProtocolReminderFor('chatgpt').includes(guidance))
  assert.ok(!types.replyProtocolReminderFor('gemini').includes(guidance))
  assert.ok(!types.buildTerminalPromptParts(linux, tools, 'chatgpt').prefix.includes(guidance))
  assert.ok(!types.buildTerminalPromptParts(linux, tools, 'gemini').prefix.includes(guidance))
})

test('multi-terminal short reminders are counted accurately by confirmed sent reports', () => {
  const traffic = []
  const multiReminder = types.replyProtocolReminderFor('deepseek', true)
  const embed = Object.assign(new Embed(), {
    platform: { id: 'deepseek', conversationIdFromPath: path => path.split('/').at(-1) }, taskPromptGeneration: 1, taskPromptInjected: true,
    interceptor: { enabled: true, promptInjectionEnabled: true, multiTerminal: true, injectedCount: 0, taskStartedAt: 100, taskFinishedAt: null },
    liveContents: () => ({ getURL: () => 'https://chat.deepseek.com/a/chat/s/chat-a' }),
    getInterceptorStatus: () => ({}), handlers: { onContextTraffic: chars => traffic.push(chars), onPromptInjected() {}, onInterceptor() {} }
  })
  embed.handlePageReport('[cmd-terminal] ' + JSON.stringify({ event: 'sent', taskPromptGeneration: 1, promptInjected: false,
    replyProtocolKind: 'short', replyProtocolVersion: types.REPLY_PROTOCOL_VERSION, replyProtocolLength: multiReminder.length }))
  assert.deepEqual(traffic, [multiReminder.length])
})

test('confirmed short reminders count context once while planned prefixes commit their own full size', () => {
  const traffic = [], committed = []
  const ledger = sent(null, planInjection(null, prefix(), 'deepseek'))
  const plan = planInjection(ledger, prefix(), 'deepseek')
  const actual = { ...plan, prefix: types.withReplyProtocol(plan.prefix, 'deepseek') }
  const deepseekReminder = types.replyProtocolReminderFor('deepseek')
  const embed = Object.assign(new Embed(), {
    platform: { id: 'deepseek', conversationIdFromPath: path => path.split('/').at(-1) }, taskPromptGeneration: 1, taskPromptInjected: true,
    injectionPlan: actual, pushedPrefix: actual.prefix,
    interceptor: { enabled: true, promptInjectionEnabled: true, injectedCount: 0, taskStartedAt: 100, taskFinishedAt: null },
    conversationIdAtUrl: () => 'chat-a', liveContents: () => ({ getURL: () => 'https://chat.deepseek.com/a/chat/s/chat-a' }),
    getInterceptorStatus: () => ({}), handlers: {
      onContextTraffic: chars => traffic.push(chars), onInjectionSent: (_id, plan) => committed.push(plan),
      onPromptInjected() {}, onInterceptor() {}
    }
  })
  const report = payload => embed.handlePageReport('[cmd-terminal] ' + JSON.stringify({ taskPromptGeneration: 1, ...payload }))
  const reminder = { promptInjected: false, replyProtocolKind: 'short', replyProtocolVersion: types.REPLY_PROTOCOL_VERSION,
    replyProtocolLength: deepseekReminder.length }
  report({ event: 'injected', prefixLength: deepseekReminder.length, ...reminder })
  report({ event: 'sent', ...reminder })
  assert.deepEqual(traffic, [deepseekReminder.length])
  assert.equal(committed.length, 0)
  assert.equal(embed.taskPromptGeneration, 1)
  report({ event: 'injected', prefixLength: actual.prefix.length, ...reminder, promptInjected: true })
  report({ event: 'sent', ...reminder, promptInjected: true })
  assert.equal(committed[0].prefix, actual.prefix)
  assert.equal(sent(ledger, committed[0]).charsSinceFull - ledger.charsSinceFull, actual.prefix.length)
  assert.deepEqual(traffic, [deepseekReminder.length], 'the planned prefix already includes its short contract')
})

test('Gemini counts the platform reminder on confirmed result sends without consuming the full refresh', () => {
  const traffic = [], rawSent = []
  const embed = Object.assign(new Embed(), { platform: { id: 'gemini' }, taskPromptGeneration: 1,
    interceptor: { enabled: true, promptInjectionEnabled: true, taskStartedAt: 100, taskFinishedAt: null },
    handlers: { onContextTraffic: count => traffic.push(count), onRawSent: count => rawSent.push(count), onInterceptor() {} },
    liveContents: () => null, getInterceptorStatus: () => ({}) })
  const reminder = types.replyProtocolReminderFor('gemini')
  embed.handlePageReport('[cmd-terminal] ' + JSON.stringify({ event: 'sent-raw', taskPromptGeneration: 1,
    promptInjected: false, replyProtocolKind: 'short', replyProtocolVersion: types.REPLY_PROTOCOL_VERSION,
    replyProtocolLength: reminder.length, textLength: 30 }))
  assert.deepEqual(traffic, [reminder.length])
  assert.deepEqual(rawSent, [30])
})

test('a new conversation gets the full prompt, an unchanged one only the anchor, and the anchor commits no sections', () => {
  const first = planInjection(null, prefix(), 'chatgpt')
  assert.equal(first.mode, 'full'); assert.equal(first.reason, 'no-ledger'); assert.equal(first.prefix, prefix())
  const ledger = sent(null, first)
  const next = planInjection(ledger, prefix(), 'chatgpt')
  assert.equal(next.mode, 'none'); assert.equal(next.reason, 'unchanged')
  assert.ok(next.prefix.length < 60 && next.prefix.endsWith('\n\n'), 'the anchor is one short line before the separator')
  assert.ok(!next.prefix.includes('【终端助手】'), 'anchor stays neutral for both ordinary Q&A and terminal tasks')
  const after = sent(ledger, next)
  assert.deepEqual(plain(after.sections), plain(ledger.sections))
  assert.equal(after.charsSinceFull, next.prefix.length); assert.equal(after.sendsSinceFull, 1)
})

test('a changed tool catalog or note sends only those sections and names a removed one', () => {
  const ledger = sent(null, planInjection(null, prefix(), 'deepseek'))
  const changedTools = planInjection(ledger, prefix(linux, tools + '\n- send_email：发送邮件。'), 'deepseek')
  assert.equal(changedTools.mode, 'delta'); assert.deepEqual(plain(changedTools.changed), ['【工具目录】'])
  assert.ok(changedTools.prefix.startsWith('【提示词更新】') && changedTools.prefix.includes('send_email'))
  assert.ok(!changedTools.prefix.includes('【工作协议】'), 'unchanged sections stay out of the delta')
  assert.ok(changedTools.prefix.length < prefix().length / 3)

  const noted = sent(ledger, planInjection(ledger, prefix({ ...linux, extraNotes: '用 pnpm' }), 'deepseek'))
  const withoutNotes = planInjection(noted, prefix(), 'deepseek')
  assert.equal(withoutNotes.mode, 'delta'); assert.deepEqual(plain(withoutNotes.removed), ['【用户补充】'])
  assert.ok(withoutNotes.prefix.includes('以下分段已不再适用：【用户补充】'))
})

test('a different machine resends its machine sections but not the shared reply contract', () => {
  const ledger = sent(null, planInjection(null, prefix(), 'chatgpt'))
  const windows = { ...types.FALLBACK_ENVIRONMENT, kind: 'windows', detected: true }
  const plan = planInjection(ledger, prefix(windows), 'chatgpt')
  assert.ok(['delta', 'full'].includes(plan.mode))
  if (plan.mode === 'delta') {
    assert.ok(plan.changed.includes('【执行环境】'))
    assert.deepEqual(plain(plan.removed), [], 'Windows and POSIX share aligned section headings')
    assert.ok(!plan.changed.includes('【角色】') && !plan.prefix.includes('【角色】'))
    assert.ok(!plan.changed.includes('【工作协议】') && !plan.prefix.includes('【工作协议】'))
  } else assert.equal(plan.reason, 'mostly-changed')
  const rewritten = planInjection(ledger, prefix(windows, tools.replace('读取文件', '读取任意文件'.repeat(2000))), 'chatgpt')
  assert.equal(rewritten.mode, 'full'); assert.equal(rewritten.reason, 'mostly-changed')
})

test('one violation resends the reply contract, a second one or a used-up budget resends everything', () => {
  const ledger = sent(null, planInjection(null, prefix(), 'chatgpt'))
  const reminder = planInjection(noteInjectionViolation(ledger), prefix(), 'chatgpt')
  assert.equal(reminder.mode, 'reminder')
  assert.ok(reminder.prefix.startsWith('【约定提醒】') && reminder.prefix.includes('【需要执行时】') && reminder.prefix.includes('"command"'))
  const completion = splitPromptSections(prefix()).find(section => section.heading === '【任务完成】')
  assert.ok(completion && reminder.prefix.includes(completion.text), 'the reminder retains the full completion contract, including when not to finish')
  assert.equal(sent(noteInjectionViolation(ledger), reminder).violations, 0, 'the reminder clears the violation')

  assert.equal(planInjection(noteInjectionViolation(noteInjectionViolation(ledger)), prefix(), 'chatgpt').reason, 'violations')
  for (const platformId of ['chatgpt', 'gemini', 'aistudio']) {
    assert.equal(injection.injectionBudget(platformId), 60_000)
    const belowBudget = addInjectionTraffic(ledger, 59_999)
    assert.equal(planInjection(belowBudget, prefix(), platformId).mode, 'none')
    const atBudget = addInjectionTraffic(belowBudget, 1)
    const refresh = planInjection(atBudget, prefix(), platformId)
    assert.equal(refresh.mode, 'full')
    assert.equal(refresh.reason, 'budget')
    assert.equal(sent(atBudget, refresh).charsSinceFull, 0)
  }
  assert.equal(addInjectionTraffic(ledger, -5), ledger)
})

test('ledgers survive a restart per conversation; a draft ledger lives in memory and moves to the new id', t => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  t.after(() => db.close())
  const store = Object.assign(new Store(), { db })
  const choices = new ConversationTools('workspace-a', store)
  const ledger = sent(null, planInjection(null, prefix(), 'chatgpt'))
  choices.setInjectionLedger('chatgpt', 'chat-a', ledger)
  assert.deepEqual(plain(new ConversationTools('workspace-b', store).injectionLedger('chatgpt', 'chat-a')), plain(ledger))
  assert.equal(choices.injectionLedger('deepseek', 'chat-a'), null, 'platforms do not share ledgers')

  choices.setInjectionLedger('chatgpt', null, ledger)
  assert.equal(new ConversationTools('workspace-a', store).injectionLedger('chatgpt', null), null, 'a draft is never persisted')
  choices.bind('chatgpt', null, 'chat-b')
  assert.deepEqual(plain(choices.injectionLedger('chatgpt', 'chat-b')), plain(ledger))
  assert.equal(choices.injectionLedger('chatgpt', null), null)

  choices.setInjectionLedger('chatgpt', null, ledger)
  choices.bind('chatgpt', 'chat-b', null)
  assert.equal(choices.injectionLedger('chatgpt', null), null, 'leaving for a new chat drops a stale draft')
  choices.setInjectionLedger('chatgpt', 'chat-a', null)
  assert.equal(choices.injectionLedger('chatgpt', 'chat-a'), null)
  assert.equal(parseInjectionLedger('{"v":2}'), null); assert.equal(parseInjectionLedger('not json'), null)
})
