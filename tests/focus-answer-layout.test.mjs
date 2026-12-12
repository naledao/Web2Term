// User-run only: node --test tests/focus-answer-layout.test.mjs
// The real turn renderer with synthetic state; no Electron, browser session or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const source = readFileSync(new URL('../src/renderer/src/components/FocusChatView.tsx', import.meta.url), 'utf8')
const file = ts.createSourceFile('FocusChatView.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
function findRenderer(node = file, name = 'renderTurn') {
  if (ts.isVariableDeclaration(node) && node.name.getText(file) === name) return node.initializer
  return ts.forEachChild(node, child => findRenderer(child, name))
}
const renderer = findRenderer()
assert.ok(renderer, 'Missing actual focus turn renderer')
const needsAction = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'executionNeedsAction')
const compiled = ts.transpileModule(
  needsAction.getText(file) + '\n' +
  'const renderToolCall = ' + findRenderer(file, 'renderToolCall').getText(file) +
  ';\nconst renderReasoning = ' + findRenderer(file, 'renderReasoning').getText(file) +
  ';\nexport const renderTurn = ' + renderer.getText(file),
  {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    fileName: 'render-turn.tsx'
  }
).outputText
const Markdown = ({ text }) => React.createElement('p', null, text)
const ProcessScroll = ({ children, scrollKey }) => React.createElement('div', { 'data-scroll-key': scrollKey }, children)
const FocusDetails = ({ children, summary, className, stateKey, defaultOpen }) => React.createElement('details', { className, open: defaultOpen, 'data-state-key': stateKey },
  React.createElement('summary', null, summary), children())
const focusExports = {}
new Script(ts.transpileModule(readFileSync(new URL('../src/shared/focus-chat.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({ exports: focusExports })
const historyExports = {}
new Script(ts.transpileModule(readFileSync(new URL('../src/shared/focus-history.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({ exports: historyExports, require: name => name === './focus-chat' ? focusExports : {} })

function fixture({ records = [], richAnswers = new Map() } = {}) {
  const exports = {}, copies = []
  new Script(compiled).runInNewContext({
    exports, require: createRequire(import.meta.url), Markdown, ProcessScroll, FocusDetails,
    buildFocusTurnTimeline: historyExports.buildFocusTurnTimeline, owner: { platformId: 'deepseek' },
    ownerKey: 'test-owner', viewOwnerKey: 'test-owner', EMPTY_RECORDS: [], sendFailure: null, lastTurn: null,
    OutputText: ({ text, className }) => React.createElement('pre', { className }, text),
    WorkspaceIcon: () => null, dotNeedsChoice: false, richAnswers, recordsById: new Map(records.map(record => [record.messageId, record])),
    cleanFocusAnswer: focusExports.cleanFocusAnswer,
    messagesById: new Map(), focusDelivery: focusExports.focusDelivery,
    userContent: (_id, text) => React.createElement('p', null, text),
    renderExecution: record => React.createElement('div', { 'data-execution': record.messageId }),
    modelIcon: null, modelLabel: 'DeepSeek', theme: 'light', state: null,
    editingId: null, copiedId: null, actionId: null,
    props: { onOpenTerminal() {} }, copy: (...args) => copies.push(args)
  })
  return { render: exports.renderTurn, copies }
}
const segment = (cycle, answer, parts = []) => ({ cycle, sourceMessageId: 'reply-' + cycle, answer, parts, settled: true })
const turn = segments => ({ id: 'turn-1', userMessageId: null, userText: '看看这个后台任务情况',
  status: 'working', segments, executionIds: [], executionCycles: {}, deliveries: {} })

function elements(node, ancestors = []) {
  if (Array.isArray(node)) return node.flatMap(child => elements(child, ancestors))
  if (!React.isValidElement(node)) return []
  if (node.type === FocusDetails) node = FocusDetails(node.props)
  return [{ node, ancestors }, ...elements(node.props.children, [...ancestors, node])]
}
const isProcess = node => node.props.className?.split(' ').includes('focus-process')
const inProcess = entry => entry.ancestors.some(isProcess)
const isCopy = ({ node }) => node.type === 'button' && React.Children.toArray(node.props.children).includes('复制回答')
const answersOf = tree => elements(tree).filter(({ node }) => node.props.className === 'focus-answer')
const answerTexts = tree => answersOf(tree).map(({ node }) => node.props.children.props.text)

test('tool-only cycles render their call and receipt without duplicating protocol text as a prose answer', () => {
  const current = turn([{ ...segment(0, '正在读取工具说明：read_files'), sourceMessageId: 'tool-message' }, segment(1, '文件工具说明已就绪。')])
  current.toolCalls = [{ id: 'read_tool_prompt:tool-message', sourceMessageId: 'tool-message', tool: 'read_tool_prompt',
    title: '读取工具说明', request: '读取文件', cycle: 0, status: 'done', delivery: 'sent', result: '已准备 1 项工具说明。', createdAt: 1, updatedAt: 2 }]
  const tree = fixture().render(current), all = elements(tree)
  assert.deepEqual(answerTexts(tree), ['文件工具说明已就绪。'])
  const card = all.find(({ node }) => node.props['data-tool-name'] === 'read_tool_prompt')
  assert.ok(card)
  assert.ok(inProcess(card))
  const html = renderToStaticMarkup(tree)
  assert.match(html, /读取工具说明/)
  assert.match(html, /调用完成/)
  assert.match(html, /结果已回传/)
  assert.doesNotMatch(html, /本轮没有额外执行步骤/)
})

test('a prose reply stays outside the process panel after a command and an empty result cycle', () => {
  const text = '站点启动失败的根本原因是数据库尚未初始化。'
  const current = turn([
    segment(0, text, [{ kind: 'reasoning', text: '检查任务状态' }]),
    segment(1, ''), segment(2, '')
  ])
  current.executionIds = ['command-1']
  current.executionCycles['command-1'] = 1
  current.deliveries['command-1'] = 'pending'
  const f = fixture({ records: [{ messageId: 'command-1', status: 'done' }] })
  const tree = f.render(current), all = elements(tree)

  assert.deepEqual(answerTexts(tree), [text])
  assert.equal(answersOf(tree)[0].node.props['data-question-answer'], 'reply-0')
  assert.ok(answersOf(tree).every(entry => !inProcess(entry)))
  assert.deepEqual(all.filter(entry => entry.node.type === Markdown && inProcess(entry)).map(entry => entry.node.props.text), ['检查任务状态'])
  assert.ok(inProcess(all.find(entry => entry.node.props['data-execution'] === 'command-1')))
  assert.match(renderToStaticMarkup(tree), /正在回传执行结果/)
})

test('earlier prose remains in the main conversation as the next reply streams or the turn stops', () => {
  const f = fixture(), current = turn([segment(0, '已有诊断结果')])
  assert.deepEqual(answerTexts(f.render(current)), ['已有诊断结果'])
  current.segments.push({ ...segment(1, ''), settled: false })
  assert.deepEqual(answerTexts(f.render(current)), ['已有诊断结果'])
  current.segments[1].answer = '下一步操作正在生成'
  for (const status of ['working', 'stopped', 'blocked', 'answered']) {
    current.status = status
    const tree = f.render(current)
    assert.deepEqual(answerTexts(tree), ['已有诊断结果', '下一步操作正在生成'], status)
    assert.ok(answersOf(tree).every(entry => !inProcess(entry)), status)
  }
})

test('a final DeepSeek answer is visible and old pending deliveries cannot override its completed state', () => {
  const final = '已创建 HTML 页面并交给 Spring Boot 托管，访问验证通过。'
  const current = { ...turn([segment(0, ''), segment(1, '等待后台构建。'), segment(2, final)]), status: 'answered',
    executionIds: ['startup'], executionCycles: { startup: 0 }, deliveries: { startup: 'pending' } }
  const f = fixture({ records: [{ messageId: 'startup', status: 'done' }] })
  const tree = f.render(current), html = renderToStaticMarkup(tree)
  assert.deepEqual(answerTexts(tree), ['等待后台构建。', final])
  assert.match(html, /已回复/)
  assert.doesNotMatch(html, /正在回传执行结果/)
  current.status = 'stopped'
  assert.match(renderToStaticMarkup(f.render(current)), /已停止/)
  assert.doesNotMatch(renderToStaticMarkup(f.render(current)), /正在回传执行结果/)
})

test('background handoff does not look like shell delivery while a real foreground result still does', () => {
  const current = { ...turn([segment(0, '')]), executionIds: ['startup'], executionCycles: { startup: 0 },
    deliveries: { startup: 'background' } }
  const f = fixture({ records: [{ messageId: 'startup', status: 'done' }] })
  const background = renderToStaticMarkup(f.render(current))
  assert.match(background, /正在处理/)
  assert.doesNotMatch(background, /正在回传执行结果/)
  current.deliveries.startup = 'pending'
  assert.match(renderToStaticMarkup(f.render(current)), /正在回传执行结果/)
})

test('each visible answer retains its source, rich content and place in the copied reply', () => {
  const rich = '完整图表与诊断结果'
  const f = fixture({ richAnswers: new Map([['reply-0', rich]]) })
  const current = { ...turn([segment(0, '旧图表'), segment(1, ''), segment(2, '最终操作说明')]), status: 'answered' }
  const tree = f.render(current)
  assert.deepEqual(answerTexts(tree), [rich, '最终操作说明'])
  assert.deepEqual(answersOf(tree).map(({ node }) => node.props['data-question-answer']), ['reply-0', 'reply-2'])
  const copy = elements(tree).find(isCopy)
  copy.node.props.onClick()
  assert.deepEqual(f.copies, [['turn-1', rich + '\n\n最终操作说明']])
  assert.match(renderToStaticMarkup(tree), /最终操作说明/)
})

test('rich refreshes never restore command JSON to empty execution segments or copied answers', () => {
  const command = 'JSON\n\n```json\n{"command":"unzip -n -q website-source-2.zip","description":"解压项目","timeout_seconds":30}\n```'
  const final = '已成功解压至 `/root/website-source-2/`。'
  const current = { ...turn([segment(0, ''), segment(1, ''), segment(2, final)]), status: 'answered' }
  current.executionIds = ['reply-0', 'reply-1']
  current.executionCycles = { 'reply-0': 0, 'reply-1': 1 }
  const f = fixture({ records: current.executionIds.map(messageId => ({ messageId, status: 'done' })),
    richAnswers: new Map([['reply-0', command], ['reply-1', command], ['reply-2', final]]) })
  const tree = f.render(current), all = elements(tree)
  assert.deepEqual(answerTexts(tree), [final])
  assert.doesNotMatch(renderToStaticMarkup(tree), /unzip|timeout_seconds|```json/)
  for (const id of current.executionIds) assert.ok(inProcess(all.find(entry => entry.node.props['data-execution'] === id)))
  all.find(isCopy).node.props.onClick()
  assert.deepEqual(f.copies, [['turn-1', final]])
})

test('known legacy command answers stay hidden while independent prose in the same cycle remains visible', () => {
  const command = '{"command":"pwd","description":"检查目录","timeout_seconds":30}'
  const current = turn([segment(0, command), { ...segment(1, '目录已确认。'), sourceMessageId: 'final-reply' }])
  current.executionIds = ['reply-0', 'execution-1']
  current.executionCycles = { 'execution-1': 1 }
  const f = fixture()
  assert.deepEqual(answerTexts(f.render(current)), ['目录已确认。'])
})

test('legacy computer JSON stays out of rendered and copied answers while its process card remains visible', () => {
  const request = action => 'JSON\n\n```json\n' + JSON.stringify({ type: 'computer', version: 1,
    action, step_token: 'cu_' + 'a'.repeat(32), description: '检查当前电脑状态' }) + '\n```'
  const final = '窗口检查完成。'
  const current = turn([segment(0, ''), segment(1, request('list_apps')), segment(2, request('list_windows')),
    segment(3, '旧版保存的回复'), segment(4, final)])
  current.toolCalls = [{ id: 'computer:reply-0', sourceMessageId: 'reply-0', tool: 'computer', title: '电脑操作',
    request: 'observe', cycle: 0, status: 'done', delivery: 'sent', result: '观察完成', createdAt: 1, updatedAt: 2 }]
  const f = fixture({ richAnswers: new Map([['reply-0', request('observe')], ['reply-3', request('list_apps')]]) })
  for (const status of ['working', 'stopped', 'blocked', 'answered']) {
    current.status = status
    const tree = f.render(current), html = renderToStaticMarkup(tree)
    assert.deepEqual(answerTexts(tree), [final], status)
    assert.doesNotMatch(html, /step_token|list_apps|list_windows|```json/)
    assert.ok(inProcess(elements(tree).find(({ node }) => node.props['data-tool-name'] === 'computer')))
    assert.match(html, /电脑操作/)
    if (status !== 'working') {
      elements(tree).find(isCopy).node.props.onClick()
      assert.deepEqual(f.copies.at(-1), ['turn-1', final])
    }
  }
})

test('an authoritative empty answer stays empty while prose with ordinary code examples remains visible', () => {
  const example = '配置示例：\n\n```json\n{"name":"example","scripts":{"dev":"vite"}}\n```\n\n运行 `npm run dev`。'
  const current = turn([segment(0, ''), segment(1, example)])
  const f = fixture({ richAnswers: new Map([['reply-0', '意外的富内容回填']]) })
  assert.deepEqual(answerTexts(f.render(current)), [example])
})

test('continuing within the same task after visible text starts a new process box below that text', () => {
  const refusal = '我只是一个语言模型，不具备这方面的信息或能力，因此没法帮到你。'
  const current = {
    ...turn([segment(0, ''), segment(1, ''), segment(2, refusal)]),
    status: 'working',
    executionIds: ['cmd-0', 'cmd-1'],
    executionCycles: { 'cmd-0': 0, 'cmd-1': 1 },
    deliveries: { 'cmd-0': 'sent', 'cmd-1': 'sent' }
  }
  const records = [
    { messageId: 'cmd-0', status: 'done' },
    { messageId: 'cmd-1', status: 'done' },
    { messageId: 'cmd-3', status: 'running' }
  ]
  const f = fixture({ records })
  const waitingTree = f.render(current)
  const waitingHtml = renderToStaticMarkup(waitingTree)
  const waitingProcesses = elements(waitingTree).filter(({ node }) => isProcess(node))
  assert.equal(waitingProcesses.length, 2)
  assert.equal(waitingProcesses[0].node.props['data-state-key'], 'process:turn-1')
  assert.equal(waitingProcesses[1].node.props['data-state-key'], 'process:turn-1:1')
  assert.ok(waitingHtml.indexOf('cmd-0') < waitingHtml.indexOf(refusal))
  assert.ok(waitingHtml.indexOf(refusal) < waitingHtml.indexOf('data-state-key="process:turn-1:1"'))
  assert.match(waitingHtml.slice(0, waitingHtml.indexOf(refusal)), /已回复/)
  assert.match(waitingHtml.slice(waitingHtml.indexOf(refusal)), /正在处理/)

  current.segments.push({ ...segment(3, ''), parts: [{ kind: 'reasoning', text: '继续排查接口' }] })
  current.executionIds.push('cmd-3')
  current.executionCycles['cmd-3'] = 3
  current.deliveries['cmd-3'] = 'pending'
  current.segments.push({ ...segment(4, '已定位并完成修改。') })
  current.status = 'answered'
  records[2].status = 'done'
  current.deliveries['cmd-3'] = 'sent'

  const doneTree = f.render(current)
  const doneHtml = renderToStaticMarkup(doneTree)
  const doneProcesses = elements(doneTree).filter(({ node }) => isProcess(node))
  assert.equal(doneProcesses.length, 2)
  assert.deepEqual(answerTexts(doneTree), [refusal, '已定位并完成修改。'])
  assert.ok(doneHtml.indexOf('cmd-1') < doneHtml.indexOf(refusal))
  assert.ok(doneHtml.indexOf(refusal) < doneHtml.indexOf('继续排查接口'))
  assert.ok(doneHtml.indexOf('继续排查接口') < doneHtml.indexOf('cmd-3'))
  assert.ok(doneHtml.indexOf('cmd-3') < doneHtml.indexOf('已定位并完成修改。'))
  assert.ok(!elements(doneProcesses[0].node).some(({ node }) => node.props['data-execution'] === 'cmd-3'))
  assert.ok(elements(doneProcesses[1].node).some(({ node }) => node.props['data-execution'] === 'cmd-3'))
})

test('parse failures after earlier prose stay in their later process box', () => {
  const current = {
    ...turn([segment(0, '先说明一下现状。')]),
    status: 'blocked',
    notice: 'parse-failed',
    parseFailures: [{ messageId: 'bad-2', text: '{"command":broken}', code: 'invalid-json', createdAt: 100, cycle: 1 }]
  }
  const tree = fixture().render(current)
  const processes = elements(tree).filter(({ node }) => isProcess(node))
  assert.equal(processes.length, 2)
  const html = renderToStaticMarkup(tree)
  assert.ok(html.indexOf('先说明一下现状。') < html.indexOf('指令格式错误'))
})

test('only delivered, successful processes collapse when the assistant has answered', () => {
  for (const [status, delivery, label, open] of [
    ['done', 'sent', '已回复', false],
    ['failed', 'sent', '执行异常', true],
    ['timeout', 'sent', '执行异常', true],
    ['done', 'blocked', '结果未确认回传', true],
    ['done', 'failed', '结果未确认回传', true]
  ]) {
    const current = { ...turn([segment(0, ''), segment(1, '回答')]), status: 'answered',
      executionIds: ['cmd'], executionCycles: { cmd: 0 }, deliveries: { cmd: delivery } }
    const tree = fixture({ records: [{ messageId: 'cmd', status }] }).render(current)
    const process = elements(tree).find(({ node }) => isProcess(node)).node
    assert.equal(process.props.open, open)
    const summary = renderToStaticMarkup(process.props.children[0])
    assert.ok(summary.includes(label), summary)
    assert.equal(summary.includes('✓'), !open)
    assert.deepEqual(answerTexts(tree), ['回答'])
  }
})
