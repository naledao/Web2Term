// User-run only: node --test tests/focus-chat.test.mjs
// Exercises the actual turn reducer with an in-memory store. No Electron or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'

function load(relative, dependencies = {}) {
  const exports = {}
  const source = readFileSync(new URL(relative, import.meta.url), 'utf8')
  new Script(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({ exports, Date, require(name) {
    assert.ok(name in dependencies, 'Unexpected dependency: ' + name)
    return dependencies[name]
  } })
  return exports
}
const shared = load('../src/shared/focus-chat.ts')
const { FocusChat } = load('../src/main/focus-chat.ts', {
  'node:crypto': { randomUUID }, '../shared/focus-chat': shared
})
const clone = value => JSON.parse(JSON.stringify(value))
function fixture(sessionId = 'workspace-1') {
  const rows = new Map()
  const store = {
    blocked: false,
    writes: [],
    listFocusTurns(session, platform, conversation) {
      return [...rows.values()].filter(row => row.owner === JSON.stringify([session, platform, conversation])).map(row => clone(row.turn))
    },
    saveFocusTurn(session, platform, conversation, turn) {
      if (this.blocked) throw new Error('conversation not inserted yet')
      this.writes.push(turn.id)
      rows.set(turn.id, { owner: JSON.stringify([session, platform, conversation]), turn: clone(turn) })
    }
  }
  return { chat: new FocusChat(sessionId, store), store, rows }
}

test('skill references belong to one confirmed message and survive storage, edits and conversation switches', () => {
  const { chat, store } = fixture(), skills = ['scheduled_task', 'send_email']
  const id = chat.begin('chatgpt', 'chat-1', '激活说明\u2063\u2063创建计划并通知我', [], skills)
  skills.length = 0
  const original = chat.turns('chatgpt', 'chat-1').find(turn => turn.id === id)
  assert.equal(original.userText, '创建计划并通知我')
  assert.deepEqual(clone(original.userSkills), ['scheduled_task', 'send_email'], 'draft changes cannot alter a sent reference')
  const ordinary = chat.begin('chatgpt', 'chat-1', '定时任务是什么意思')
  assert.deepEqual(clone(chat.turns('chatgpt', 'chat-1').find(turn => turn.id === ordinary).userSkills), [], 'body mentions do not imply references')
  chat.begin('chatgpt', 'chat-2', '另一段对话', [], ['computer'])
  const restored = new FocusChat('workspace-1', store)
  assert.deepEqual(clone(restored.turns('chatgpt', 'chat-1').find(turn => turn.id === id).userSkills), ['scheduled_task', 'send_email'])
  const revised = restored.revise('chatgpt', 'chat-1', '修改后的计划', [id, ordinary], ['old-user'], original.userSkills)
  assert.deepEqual(clone(restored.turns('chatgpt', 'chat-1').find(turn => turn.id === revised).userSkills), ['scheduled_task', 'send_email'])
  assert.deepEqual(clone(restored.turns('chatgpt', 'chat-2')[0].userSkills), ['computer'])
  assert.equal(restored.turns('deepseek', 'chat-1').length, 0)
})

test('progress in a long conversation writes only the changed turn, while confirmed edits persist archived turns', () => {
  const { chat, store } = fixture()
  const ids = []
  for (let index = 0; index < 80; index++) {
    ids.push(chat.begin('chatgpt', 'chat-1', '第 ' + index + ' 轮'))
    chat.settled('chatgpt', 'answer-' + index, '已完成')
  }
  store.writes.length = 0
  chat.delivery('chatgpt', 'chat-1', 'unknown-command', 'sent')
  assert.equal(store.writes.length, 0)
  const current = chat.begin('chatgpt', 'chat-1', '新的长任务')
  chat.command('chatgpt', 'command', true)
  chat.delivery('chatgpt', 'chat-1', 'command', 'sent')
  assert.deepEqual([...new Set(store.writes)], [current])
  const before = chat.version('chatgpt', 'chat-1')
  store.writes.length = 0
  const replacement = chat.revise('chatgpt', 'chat-1', '修改消息', [ids.at(-1), current], ['old-message'])
  assert.ok(chat.version('chatgpt', 'chat-1') > before)
  assert.ok(store.writes.includes(ids.at(-1)))
  assert.ok(store.writes.includes(current))
  assert.ok(store.writes.includes(replacement))
})

test('failed writes remain dirty until storage is available and clean history is not rewritten on retry', () => {
  const { chat, store, rows } = fixture()
  chat.begin('deepseek', 'chat-1', '已完成的历史')
  chat.settled('deepseek', 'old-answer', '旧回答')
  store.writes.length = 0
  store.blocked = true
  const id = chat.begin('deepseek', 'chat-1', '尚未能落盘的新任务')
  chat.command('deepseek', 'new-command', true)
  assert.equal(store.writes.length, 0)
  store.blocked = false
  chat.flush()
  assert.deepEqual(store.writes, [id])
  assert.deepEqual(rows.get(id).turn.executionIds, ['new-command'])
  chat.flush()
  assert.deepEqual(store.writes, [id])
})
const page = (id, answer, parts = []) => ({ path: '/a/chat/s/chat-1', ready: true, nativeDraft: false,
  waiting: true, generating: 'active', reply: { sourceMessageId: id, answer, parts } })
const onlyTurn = chat => chat.turns('deepseek', 'chat-1')[0]

test('AI Studio resumes the same focus turn after a confirmed rerun', () => {
  const { chat } = fixture()
  const id = chat.begin('aistudio', 'studio-chat', '原提示词')
  chat.stop('aistudio')
  assert.equal(chat.turns('aistudio', 'studio-chat')[0].status, 'stopped')
  chat.rerunReply('aistudio')
  assert.equal(chat.turns('aistudio', 'studio-chat')[0].status, 'working')
  chat.settled('aistudio', 'turn-answer', '重新运行成功')
  const turns = chat.turns('aistudio', 'studio-chat')
  assert.equal(turns.length, 1)
  assert.equal(turns[0].id, id)
  assert.equal(turns[0].status, 'answered')
  assert.equal(turns[0].segments[0].answer, '重新运行成功')
})

test('AI Studio retry notices accept consecutive refusals and a nonnegative delay', () => {
  assert.equal(shared.validFocusReplyRetry({ refusals: 1, delayMs: 0 }), true)
  assert.equal(shared.validFocusReplyRetry({ refusals: 6, delayMs: 3000 }), true)
  for (const [refusals, delayMs] of [[0, 500], [1.5, 500], [1, -1], [1, Infinity], [1, '500']]) {
    assert.equal(shared.validFocusReplyRetry({ refusals, delayMs }), false)
  }
})

test('AI Studio titles drop the product title, suffix and injected prompt', () => {
  assert.equal(shared.cleanAiStudioConversationTitle(' Google AI Studio '), '')
  assert.equal(shared.cleanAiStudioConversationTitle('排查构建 | Google AI Studio'), '排查构建')
  assert.equal(shared.cleanAiStudioConversationTitle('【角色】协助用户完成当前目标。 | Google AI Studio'), '')
  assert.equal(shared.cleanAiStudioConversationTitle('【角色】前缀\u2063\u2063排查\n 构建 | Google AI Studio'), '排查 构建')
  assert.equal(shared.cleanAiStudioConversationTitle('Google AI Studio 的附件 | Google AI Studio'), 'Google AI Studio 的附件')
  assert.equal(shared.cleanGeminiConversationTitle('排查构建 - Google Gemini'), '排查构建 - Google Gemini')
  assert.equal(shared.cleanGeminiConversationTitle('【角色】前缀\u2063\u2063排查构建 - Google Gemini'), '排查构建')
})

test('Gemini progress stays with its response when the native panel disappears and the tool advances the cycle', () => {
  const { chat, store } = fixture()
  const turnId = chat.begin('gemini', 'chat-1', '检查布局')
  const live = { active: true, steps: [{ text: '读取文件', previous: false }] }
  const completed = { active: false, steps: [{ text: '读取文件', previous: true }, { text: '完成', previous: true }] }
  const token = chat.token('gemini')
  chat.snapshot('gemini', token, page('response-1', '', [shared.geminiProgressPart(live)]))
  chat.snapshot('gemini', token, page('response-1', ''))
  assert.deepEqual(clone(chat.turns('gemini', 'chat-1')[0].segments[0].parts[0].progress), live)
  chat.command('gemini', 'response-1', true)
  chat.rawSent('gemini')
  chat.snapshot('gemini', chat.token('gemini'), page('response-2', '最终答复'))
  chat.refreshGeminiProgress('other-chat', [{ sourceMessageId: 'response-1', progress: completed }])
  assert.deepEqual(clone(chat.turns('gemini', 'chat-1')[0].segments[0].parts[0].progress), live)
  chat.refreshGeminiProgress('chat-1', [{ sourceMessageId: 'response-1', progress: completed }])
  const reopened = new FocusChat('workspace-1', store).turns('gemini', 'chat-1').find(turn => turn.id === turnId)
  assert.deepEqual(clone(reopened.segments[0].parts[0].progress), completed)
  assert.equal(reopened.segments[1].parts.length, 0)
})

test('unexecuted malformed requests are persisted outside the shell queue with actionable recovery state', () => {
  const { chat, store } = fixture()
  chat.begin('deepseek', 'chat-1', '登录 GitHub')
  const failure = { messageId: 'bad-1', text: '{"command":"gh auth login","background":"true"}', parseErrorCode: 'invalid-background' }
  chat.parseFailed('deepseek', failure)
  chat.parseFailed('deepseek', failure)
  assert.equal(onlyTurn(chat).status, 'blocked')
  assert.equal(onlyTurn(chat).executionIds.length, 0)
  assert.equal(onlyTurn(chat).parseFailures.length, 1)
  const recovery = { messageId: 'bad-1', token: 1, generation: 0, status: 'sent', message: 'Waiting for corrected request' }
  chat.commandRecovery('deepseek', recovery)
  assert.equal(onlyTurn(chat).status, 'working')
  assert.equal(onlyTurn(chat).commandRecovery.status, 'sent')
  const restored = new FocusChat('workspace-1', store)
  const turn = onlyTurn(restored)
  assert.equal(turn.parseFailures[0].text, failure.text)
  assert.equal(turn.commandRecovery.status, 'blocked')
  assert.equal(turn.executionIds.length, 0)
})

test('valid corrected commands clear recovery notices while retaining the unexecuted request history', () => {
  const { chat } = fixture()
  chat.begin('deepseek', 'chat-1', '登录 GitHub')
  chat.parseFailed('deepseek', { messageId: 'bad-1', text: 'bad request', parseErrorCode: 'invalid-json' })
  chat.commandRecovery('deepseek', { messageId: 'bad-1', token: 1, generation: 0, status: 'failed', message: 'Correction failed' })
  assert.equal(onlyTurn(chat).status, 'blocked')
  chat.command('deepseek', 'correct-1', true)
  assert.equal(onlyTurn(chat).notice, undefined)
  assert.equal(onlyTurn(chat).commandRecovery, undefined)
  assert.equal(onlyTurn(chat).parseFailures.length, 1)
  assert.deepEqual([...onlyTurn(chat).executionIds], ['correct-1'])
})

test('hides only an explicit injected prefix and preserves genuine user wording', () => {
  assert.equal(shared.cleanFocusUserText('SYSTEM\u2063\u2063真正的问题\n第二行'), '真正的问题\n第二行')
  assert.equal(shared.cleanFocusUserText('SYSTEM\u0000\u0001真正的问题\n第二行'), '真正的问题\n第二行')
  assert.equal(shared.cleanFocusUserText('上一条命令执行结果是什么意思？'), '上一条命令执行结果是什么意思？')
  assert.equal(shared.cleanFocusAnswer('【任务完成】\n**完成**'), '**完成**')
  assert.equal(shared.cleanFocusAnswer('文中引用【任务完成】'), '文中引用【任务完成】')
})

test('question transport JSON becomes readable clarification text across native code-block wrappers', () => {
  const payload = JSON.stringify({ type: 'questions', questions: [
    { question: '希望创建哪种 CPU 性能监控任务？', options: ['后台持续监控', '监控三分钟'] },
    { question: '采样间隔是多少？' }
  ] })
  const expected = '1. 希望创建哪种 CPU 性能监控任务？\n2. 采样间隔是多少？'
  for (const text of [payload, '```json\n' + payload + '\n```', 'JSON\n\n```\n' + payload + '\n```',
    'JSON\r\n\r\n```JSON\r\n  ' + payload + '\r\n```', '~~~~json\n' + payload + '\n~~~~']) {
    assert.equal(shared.cleanFocusAnswer(text), expected)
    assert.equal(shared.cleanFocusUserText(text), text, 'user messages must never be rewritten as protocol')
  }
  assert.equal(shared.cleanFocusAnswer('{"type":"question","question":"监控多久？"}'), '1. 监控多久？')
})

test('execution and file-request protocols, including partial streamed blocks, stay out of focus answer text', () => {
  for (const payload of ['{"command":"Get-Date","description":"检查时间"}', '{"type":"read_files","files":[{"path":"sample.txt"}]}',
    '{"command":"Get-', '{"type":"questions","questions":[', '{"type":"questions","questions":[]}']) {
    assert.equal(shared.cleanFocusAnswer(payload), '')
    assert.equal(shared.cleanFocusAnswer('JSON\n\n```json\n' + payload + '\n```'), '')
  }
  assert.equal(shared.cleanFocusAnswer('```json\n{"type":"questions","questions":['), '')
})

test('computer requests and unfinished streamed blocks stay hidden even without a tool history record', () => {
  for (const action of ['observe', 'list_apps', 'list_windows']) {
    const payload = JSON.stringify({ type: 'computer', version: 1, action,
      step_token: 'cu_' + 'a'.repeat(32), description: '检查当前电脑状态' })
    for (const text of [payload, '```json\n' + payload + '\n```', 'JSON\n\n```\n' + payload + '\n```',
      'JSON\r\n\r\n```JSON\r\n' + payload + '\r\n```', '~~~~json\n' + payload + '\n~~~~']) {
      assert.equal(shared.cleanFocusAnswer(text), '')
      assert.equal(shared.cleanFocusUserText(text), text)
    }
  }
  assert.equal(shared.cleanFocusAnswer('{"version":1,"action":"observe","type":"computer"}'), '')
  for (const partial of ['{"type":"computer"', '{"type":"computer","version":1,"action":"list_',
    '{"type":"computer","version":1,"step_token":"cu_']) {
    for (const text of [partial, '```json\n' + partial, 'JSON\n\n```json\n' + partial + '\n```']) {
      assert.equal(shared.cleanFocusAnswer(text), '')
    }
  }
})

test('ordinary JSON, nested data and protocol examples inside prose retain their formatting', () => {
  for (const content of ['{"cpu":12.5,"memory":50}', '{"type":"report","questions":[]}',
    '{"example":{"type":"questions","questions":[]}}', '{"example":{"type":"computer","action":"observe"}}',
    '{"type":"computer_result","ok":true}']) {
    for (const text of [content, '```json\n' + content + '\n```']) assert.equal(shared.cleanFocusAnswer(text), text)
  }
  for (const text of ['下面是协议示例：\n\n```json\n{"type":"questions","questions":[]}\n```',
    '```json\n{"command":"Get-Date"}\n```\n\n以上只是格式说明。',
    '电脑操作协议示例：\n\n```json\n{"type":"computer","action":"observe"}\n```',
    '```json\n{"type":"computer","action":"observe"}\n```\n\n以上只是格式说明。']) assert.equal(shared.cleanFocusAnswer(text), text)
})

test('computer snapshots and settled replies are hidden on both focus platforms before a tool record arrives', () => {
  const payload = 'JSON\n\n```json\n{"type":"computer","version":1,"action":"list_windows"}\n```'
  for (const platform of ['chatgpt', 'deepseek']) {
    const { chat, store, rows } = fixture()
    const id = chat.begin(platform, 'chat-1', '检查窗口')
    chat.snapshot(platform, chat.token(platform), page('computer-reply', payload))
    assert.equal(chat.turns(platform, 'chat-1')[0].segments[0].answer, '')
    chat.settled(platform, 'computer-reply', payload)
    assert.equal(rows.get(id).turn.segments[0].answer, '')
    // Old versions may already have saved raw protocol text without a matching tool call.
    rows.get(id).turn.status = 'stopped'
    rows.get(id).turn.segments[0].answer = payload
    const restored = new FocusChat('workspace-1', store).turns(platform, 'chat-1')[0]
    assert.equal(shared.cleanFocusAnswer(restored.segments[0].answer), '')
    assert.equal(restored.status, 'stopped')
    assert.equal(restored.toolCalls, undefined)
  }
})

test('clarification snapshots and settled answers are normalized, including raw JSON kept by older versions', () => {
  const { chat, store, rows } = fixture()
  const payload = 'JSON\n\n```json\n{"type":"questions","questions":[{"question":"希望监控多久？"}]}\n```'
  const id = chat.begin('chatgpt', 'chat-1', '创建 CPU 监控任务')
  chat.snapshot('chatgpt', chat.token('chatgpt'), page('clarify', payload))
  assert.equal(chat.turns('chatgpt', 'chat-1')[0].segments[0].answer, '1. 希望监控多久？')
  chat.settled('chatgpt', 'clarify', payload)
  assert.equal(rows.get(id).turn.segments[0].answer, '1. 希望监控多久？')
  // Simulate the stopped historical turn in the reported screenshot.
  rows.get(id).turn.status = 'stopped'
  rows.get(id).turn.segments[0].answer = payload
  const restored = new FocusChat('workspace-1', store).turns('chatgpt', 'chat-1')[0]
  assert.equal(shared.cleanFocusAnswer(restored.segments[0].answer), '1. 希望监控多久？')
  assert.equal(restored.status, 'stopped', 'display normalization never restarts a task')
})

test('completion markers are hidden when formatted as a standalone heading or bold text', () => {
  for (const marker of ['【任务完成】', '**【任务完成】**', '__【任务完成】__', '## 【任务完成】', '### **【任务完成】**']) {
    assert.equal(shared.cleanFocusAnswer(marker + '\n\n已成功解压至 `/root/website-source-2/`。'),
      '已成功解压至 `/root/website-source-2/`。')
  }
  for (const text of ['文中引用【任务完成】', '> 【任务完成】\n引用说明', '`【任务完成】` 是协议标记',
    '```text\n【任务完成】\n```', '**【任务完成】是协议示例**']) {
    assert.equal(shared.cleanFocusAnswer(text), text)
  }
})

test('legacy Claude completion headings and their reply markers are hidden together', () => {
  const prefix = '### Claude responded: 【任务完成】\n\n【任务完成】\n\n'
  const body = '正文保留 **格式** 和引用的【任务完成】。'
  assert.equal(shared.cleanFocusAnswer(prefix + body, 'claude'), body)
  assert.equal(shared.cleanFocusAnswer(prefix, 'claude'), '')
  assert.equal(shared.cleanFocusAnswer(prefix + body, 'chatgpt'), prefix + body)
  for (const example of ['### Claude responded: An example', '> ### Claude responded: 【任务完成】',
    '### Claude responded: 【任务完成】\n\n这是一个例子。',
    '```markdown\n' + prefix + '```']) {
    assert.equal(shared.cleanFocusAnswer(example, 'claude'), example)
  }
})

test('Claude toolbar timestamps are removed from the end of a captured reply', () => {
  const body = '【任务完成】\n\n正文里引用 just now。\n\n```text\njust now\n```'
  for (const footer of ['just now', '2 minutes ago', 'about an hour ago', 'just nowjust now', '2 minutes ago 2 minutes ago']) {
    const captured = body + '\n\n' + footer
    assert.equal(shared.cleanFocusAnswer(captured, 'claude'), body.slice('【任务完成】\n\n'.length))
    assert.ok(shared.cleanFocusAnswer(captured, 'chatgpt').endsWith(footer))
    const listEnding = '- 改完后需要实际构建并部署验证一次。'
    assert.equal(shared.cleanFocusAnswer(`${listEnding}\n${footer}`, 'claude'), listEnding)
    assert.equal(shared.cleanFocusAnswer(`${listEnding}\n  ${footer}`, 'claude'), listEnding)
    assert.equal(shared.cleanFocusAnswer(`改完后需要实际构建并部署验证一次。 ${footer}`, 'claude'), '改完后需要实际构建并部署验证一次。')
  }
  for (const text of ['just now', '发生在 just now', '正文。\n\n> just now', '正文。\n> just now', '正文。\n\n`just now`',
    '正文。\n\n````text\n```\n\njust now', '正文。\n````text\njust now', '正文。\n\n> just nowjust now',
    '正文。\n\n```text\njust nowjust now\n```', '正文。\n\n```text\njust nowjust now']) {
    assert.equal(shared.cleanFocusAnswer(text, 'claude'), text)
  }
})

test('Claude promotion joined to a timestamp is removed as a reply footer', () => {
  const body = '保留 **回答正文**。'
  const promotion = 'Claude works directly with your codebase'
  for (const footer of [promotion + 'just now', promotion + 'just nowjust now', promotion + ' 4 minutes ago', promotion + '\r\nabout an hour ago']) {
    const captured = body + '\n\n' + footer
    assert.equal(shared.cleanFocusAnswer(captured, 'claude'), body)
    assert.equal(shared.cleanFocusAnswer(captured, 'chatgpt'), captured)
    assert.equal(shared.cleanFocusAnswer(body + '\n\n> ' + footer, 'claude'), body + '\n\n> ' + footer)
    const streamingCode = '~~~text\n' + captured
    assert.equal(shared.cleanFocusAnswer(streamingCode, 'claude'), streamingCode)
  }
  assert.equal(shared.cleanFocusAnswer(body + '\n\n' + promotion, 'claude'), body + '\n\n' + promotion)
})

test('Claude keeps the caption before the completion marker in the thinking process', () => {
  const caption = '比较数据库表与 Redis 有序集合两种方案'
  const repeatedCaption = caption + '\n\uF003\n' + caption
  const body = '建议使用 **数据库表**。'
  const completion = '\n\n【任务完成】\n\n' + body
  const captured = repeatedCaption + completion
  for (const prefix of [caption, repeatedCaption, caption + ' \uF003 ' + caption]) {
    const text = prefix + completion
    assert.equal(shared.cleanFocusAnswer(text, 'claude'), body)
    assert.equal(shared.cleanFocusAnswer(text, 'deepseek'), text)
    assert.deepEqual(clone(shared.focusReplyParts(text, 'claude')), [{ kind: 'reasoning', text: caption }])
  }
  for (const example of ['> ' + captured, '### ' + captured, '    ' + captured, '~~~text\n' + captured,
    '正文。\n\n' + captured, caption + '\n\n' + body, caption + '\n\uF003\n另一个标题' + completion]) {
    assert.equal(shared.cleanFocusAnswer(example, 'claude'), example)
    assert.equal(shared.focusReplyParts(example, 'claude').length, 0)
  }

  const { chat, store } = fixture()
  chat.begin('claude', 'chat-1', '热门搜索词应该保存在哪里？')
  const token = chat.token('claude')
  chat.settled('claude', 'answer', captured)
  chat.snapshot('claude', token, page('answer', body))
  const restarted = new FocusChat('workspace-1', store)
  const [segment] = restarted.turns('claude', 'chat-1')[0].segments
  assert.equal(segment.answer, body)
  assert.deepEqual(clone(segment.parts), [{ kind: 'reasoning', text: caption }])
})

test('multiple commands, internal deliveries and final prose belong to one human turn', () => {
  const { chat, rows } = fixture()
  const id = chat.begin('deepseek', 'chat-1', '修改聊天视图')
  chat.linkUser('deepseek', id, 'human-row')
  chat.snapshot('deepseek', chat.token('deepseek'), page('command-1', '', [{ kind: 'reasoning', text: '检查结构' }]))
  chat.command('deepseek', 'command-1', true)
  chat.delivery('deepseek', 'chat-1', 'command-1', 'sent')
  chat.rawSent('deepseek')
  chat.command('deepseek', 'command-2', true)
  chat.delivery('deepseek', 'chat-1', 'command-2', 'blocked')
  chat.delivery('deepseek', 'chat-1', 'command-2', 'sent')
  chat.rawSent('deepseek')
  chat.settled('deepseek', 'final', '【任务完成】\n新的视图已完成。')
  const turn = onlyTurn(chat)
  assert.equal(chat.turns('deepseek', 'chat-1').length, 1)
  assert.equal(turn.userMessageId, 'human-row')
  assert.deepEqual(Array.from(turn.executionIds), ['command-1', 'command-2'])
  assert.deepEqual(clone(turn.executionCycles), { 'command-1': 0, 'command-2': 1 })
  assert.equal(turn.segments.at(-1).answer, '新的视图已完成。')
  assert.equal(turn.status, 'answered')
  assert.equal(rows.get(id).owner, JSON.stringify(['workspace-1', 'deepseek', 'chat-1']))
  assert.equal(rows.get(id).turn.deliveries['command-2'], 'sent')
})

test('confirmed editing archives the replaced branch and preserves its execution records across restart', () => {
  const { chat, store, rows } = fixture()
  const first = chat.begin('chatgpt', 'chat-1', '第一轮')
  chat.linkUser('chatgpt', first, 'user-1')
  chat.settled('chatgpt', 'answer-1', '第一轮回复')
  const second = chat.begin('chatgpt', 'chat-1', '第二轮')
  chat.linkUser('chatgpt', second, 'user-2')
  chat.command('chatgpt', 'command-2', true)
  chat.rawSent('chatgpt')
  chat.settled('chatgpt', 'answer-2', '第二轮回复')
  const third = chat.begin('chatgpt', 'chat-1', '第三轮')
  chat.linkUser('chatgpt', third, 'user-3')
  chat.settled('chatgpt', 'answer-3', '第三轮回复')
  const oldToken = chat.token('chatgpt')
  const revision = chat.revise('chatgpt', 'chat-1', '改后的第二轮', [second, third], ['user-2', 'row-2', 'user-3', 'row-3'])
  chat.linkUser('chatgpt', revision, 'user-new')
  chat.snapshot('chatgpt', oldToken, page('answer-3', '旧快照不能成为新回复'))
  assert.deepEqual(Array.from(chat.turns('chatgpt', 'chat-1'), turn => turn.id), [first, revision])
  assert.equal(chat.ownsTurn('chatgpt', second), false, 'late attachment captures cannot resurrect the old turn')
  assert.equal(chat.turns('chatgpt', 'chat-1').at(-1).segments.length, 0)
  assert.ok(chat.supersededExecutionIds('chatgpt', 'chat-1').has('command-2'))
  assert.equal(rows.get(second).turn.executionIds[0], 'command-2', 'archived execution linkage is retained')
  const restarted = new FocusChat('workspace-1', store)
  assert.deepEqual(Array.from(restarted.turns('chatgpt', 'chat-1'), turn => turn.userText), ['第一轮', '改后的第二轮'])
  assert.deepEqual(Array.from(restarted.hiddenMessageIds('chatgpt', 'chat-1')).sort(), ['row-2', 'row-3', 'user-2', 'user-3'])
  assert.deepEqual(Array.from(restarted.hiddenMessageIds('chatgpt', 'chat-2')), [], 'another conversation stays independent')
})

test('a second edit inherits hidden rows from previous branches and allows a normal next turn', () => {
  const { chat, store } = fixture()
  const original = chat.begin('chatgpt', 'chat-1', '原消息')
  chat.settled('chatgpt', 'answer-old', '原回复')
  const first = chat.revise('chatgpt', 'chat-1', '第一次修改', [original], ['row-old'])
  chat.settled('chatgpt', 'answer-first', '第一次回复')
  const second = chat.revise('chatgpt', 'chat-1', '第二次修改', [first], ['row-first'])
  chat.settled('chatgpt', 'answer-second', '第二次回复')
  chat.begin('chatgpt', 'chat-1', '正常追问')
  const restarted = new FocusChat('workspace-1', store)
  assert.deepEqual(Array.from(restarted.turns('chatgpt', 'chat-1'), turn => turn.id), [second, chat.currentTurnId('chatgpt')])
  assert.deepEqual(Array.from(restarted.hiddenMessageIds('chatgpt', 'chat-1')).sort(), ['row-first', 'row-old'])
})

test('settled Markdown wins over a late stream while final reasoning can finish', () => {
  const { chat } = fixture()
  chat.begin('deepseek', 'chat-1', '说明结果')
  const token = chat.token('deepseek')
  chat.settled('deepseek', 'answer', '**最终正文**')
  chat.snapshot('deepseek', token, page('answer', '旧的片段', [{ kind: 'reasoning', text: '最后的思考' }]))
  assert.equal(onlyTurn(chat).segments[0].answer, '**最终正文**')
  assert.equal(onlyTurn(chat).segments[0].parts[0].text, '最后的思考')
  chat.snapshot('deepseek', token, page('older-history', '错误正文', [{ kind: 'reasoning', text: '错误的思考' }]))
  assert.equal(onlyTurn(chat).segments[0].parts[0].text, '最后的思考')
})

test('stale poll tokens and history commands cannot attach to another cycle or chat', () => {
  const { chat } = fixture()
  chat.begin('deepseek', 'chat-1', '第一轮')
  const token = chat.token('deepseek')
  chat.command('deepseek', 'old-history', false)
  assert.equal(onlyTurn(chat).executionIds.length, 0)
  chat.rawSent('deepseek')
  chat.snapshot('deepseek', token, page('stale', '不应出现'))
  assert.equal(onlyTurn(chat).segments.length, 0)
  chat.context('deepseek', 'chat-2')
  chat.snapshot('deepseek', token, page('stale', '不应串会话'))
  assert.equal(chat.turns('deepseek', 'chat-2').length, 0)
  chat.delivery('deepseek', 'chat-1', 'old-history', 'sent')
  assert.equal(typeof chat.begin('chatgpt', 'chat-1', '另一平台'), 'string')
})

test('home-to-conversation binding survives the conversation insert race', () => {
  const { chat, store, rows } = fixture()
  store.blocked = true
  const id = chat.begin('deepseek', null, '从首页开始')
  chat.linkUser('deepseek', id, 'human')
  chat.context('deepseek', 'chat-1')
  chat.flush()
  assert.equal(rows.size, 0)
  store.blocked = false
  chat.flush()
  assert.equal(rows.get(id).turn.userMessageId, 'human')
  assert.equal(rows.get(id).turn.userText, '从首页开始')
  assert.equal(chat.ownsTurn('deepseek', id), true)
  chat.context('deepseek', 'chat-2')
  assert.equal(chat.ownsTurn('deepseek', id), false)
})

test('end-task and restored history cannot be resurrected by late events', () => {
  const { chat, store } = fixture()
  chat.begin('deepseek', 'chat-1', '进行中的任务')
  chat.parseFailed('deepseek')
  assert.equal(onlyTurn(chat).notice, 'parse-failed')
  const token = chat.token('deepseek')
  chat.stop('deepseek')
  chat.rawSent('deepseek')
  chat.command('deepseek', 'late-command', true)
  chat.settled('deepseek', 'late-answer', '已结束后到达')
  chat.snapshot('deepseek', token, page('late', '旧片段'))
  assert.equal(onlyTurn(chat).status, 'stopped')
  assert.equal(onlyTurn(chat).segments.length, 0)
  chat.begin('deepseek', 'chat-1', '另一个任务')
  const restored = new FocusChat('workspace-1', store)
  assert.equal(restored.turns('deepseek', 'chat-1').at(-1).status, 'stopped')
  const anotherWorkspace = new FocusChat('workspace-2', store)
  assert.equal(anotherWorkspace.turns('deepseek', 'chat-1').length, 0)
})

test('one platform switch enables the focus view for all four platforms', () => {
  for (const id of ['deepseek', 'chatgpt', 'gemini', 'claude']) assert.equal(shared.supportsFocusView(id), true, id)
  for (const id of ['toString', '']) assert.equal(shared.supportsFocusView(id), false, id)
  assert.equal(shared.focusPlatformLabel('chatgpt'), 'ChatGPT')
  assert.equal(shared.focusPlatformLabel('gemini'), 'Gemini')
  assert.equal(shared.focusPlatformLabel('claude'), 'Claude')
  assert.equal(shared.focusPlatformLabels(), 'DeepSeek、ChatGPT、Gemini、Claude')
  const { chat } = fixture()
  assert.equal(chat.begin('toString', 'chat-1', '不应建立专注轮次'), undefined)
  assert.equal(chat.turns('toString', 'chat-1').length, 0)
  assert.equal(typeof chat.begin('claude', 'chat-1', 'Claude 专注轮次'), 'string')
})

test('after a restart the interrupted turn resumes once the task shows it is still running', () => {
  const { chat, store } = fixture()
  chat.begin('deepseek', 'chat-1', '进行中的任务')
  chat.command('deepseek', 'cmd-1', true)
  const restarted = new FocusChat('workspace-1', store)
  assert.equal(restarted.turns('deepseek', 'chat-1').at(-1).status, 'stopped', 'restored work is history until proven live')
  // A restored, non-live command is history and does not resume anything.
  restarted.command('deepseek', 'old-command', false)
  assert.equal(restarted.turns('deepseek', 'chat-1').at(-1).status, 'stopped')
  restarted.rawSent('deepseek')
  restarted.command('deepseek', 'cmd-2', true)
  const turn = restarted.turns('deepseek', 'chat-1').at(-1)
  assert.equal(turn.status, 'working')
  assert.deepEqual(turn.executionIds, ['cmd-1', 'cmd-2'])
  assert.ok(turn.executionCycles['cmd-2'] > turn.executionCycles['cmd-1'], 'resumed steps never share the old cycle')
  restarted.settled('deepseek', 'answer-1', '任务完成')
  assert.equal(restarted.turns('deepseek', 'chat-1').at(-1).status, 'answered')
})

test('a turn the user ended stays stopped across a restart, whatever the page does', () => {
  const { chat, store } = fixture()
  chat.begin('deepseek', 'chat-1', '进行中的任务')
  chat.stop('deepseek')
  const restarted = new FocusChat('workspace-1', store)
  restarted.turns('deepseek', 'chat-1')
  restarted.rawSent('deepseek')
  restarted.command('deepseek', 'cmd-1', true)
  assert.equal(restarted.turns('deepseek', 'chat-1').at(-1).status, 'stopped')
  assert.deepEqual(restarted.turns('deepseek', 'chat-1').at(-1).executionIds, [])
})

test('a re-rendered history answer replaces only the saved prose of that same answer', () => {
  const { chat, store } = fixture()
  chat.begin('chatgpt', 'chat-1', '画一张图')
  chat.settled('chatgpt', 'msg-chart', 'CPU内存0%25%50%1234')
  chat.begin('chatgpt', 'chat-1', '执行命令')
  chat.command('chatgpt', 'msg-command', true)
  const restarted = new FocusChat('workspace-1', store)
  restarted.refreshAnswer('chatgpt', 'chat-1', 'msg-chart', '> 📊 **图表**\n> - 1: 20%')
  restarted.refreshAnswer('chatgpt', 'chat-1', 'msg-command', '不应写入命令段')
  restarted.refreshAnswer('chatgpt', 'chat-1', 'msg-unknown', '无关回答')
  const turns = new FocusChat('workspace-1', store).turns('chatgpt', 'chat-1')
  assert.equal(turns[0].segments[0].answer, '> 📊 **图表**\n> - 1: 20%', 'saved, so it survives another restart')
  assert.equal(turns[1].segments[0].answer, '', 'a command segment stays a command')
  assert.equal(turns.length, 2)
})

test('a Claude search card is removed from saved prose even when the rendered text key changed', () => {
  const { chat, store } = fixture()
  const title = 'Searched the web, read 3 pages'
  const answer = '结论见[引用](https://example.com/citation)。'
  const legacy = `${title}Results[搜索结果](https://example.com/result)\n\n${answer}`
  chat.begin('claude', 'chat-1', '联网查资料')
  chat.settled('claude', 'text:before:100', legacy)
  chat.begin('claude', 'chat-1', '另一轮')
  chat.settled('claude', 'text:other:72', `普通回答。\n\n${answer}`)

  const restarted = new FocusChat('workspace-1', store)
  assert.equal(restarted.claudeHistoryAnswerId('chat-1', 'text:after:101', '截断的正文', title), 'text:after:101')
  const savedId = restarted.claudeHistoryAnswerId('chat-1', 'text:after:101', answer, title)
  assert.equal(savedId, 'text:before:100')
  restarted.refreshAnswer('claude', 'chat-1', savedId, answer)
  const turns = new FocusChat('workspace-1', store).turns('claude', 'chat-1')
  assert.equal(turns[0].segments[0].answer, answer)
  assert.equal(turns[0].segments[0].sourceMessageId, 'text:before:100')
  assert.equal(turns[1].segments[0].answer, `普通回答。\n\n${answer}`)
})

test('persisted file-upload status takes precedence over shell delivery state', () => {
  assert.equal(shared.focusDelivery({ kind: 'read_files', deliveryStatus: 'sent' }, 'pending'), 'sent')
  assert.equal(shared.focusDelivery({ kind: 'read_files', deliveryStatus: 'unknown' }, 'pending'), 'failed')
  assert.equal(shared.focusDelivery({ kind: 'read_files', deliveryStatus: 'cancelled' }, 'pending'), undefined)
  assert.equal(shared.focusDelivery({ kind: 'command' }, 'blocked'), 'blocked')
})

test('successful background startups release legacy pending delivery without inventing a sent result', () => {
  const record = { kind: 'command', background: true, status: 'done' }
  assert.equal(shared.focusDelivery(record, 'pending'), 'background')
  assert.equal(shared.focusDelivery(record), 'background')
  for (const delivery of ['sent', 'blocked', 'failed', 'superseded', 'background']) {
    assert.equal(shared.focusDelivery(record, delivery), delivery)
  }
  for (const status of ['pending', 'running', 'failed', 'interrupted', 'timeout', 'skipped']) {
    assert.equal(shared.focusDelivery({ ...record, status }, 'pending'), 'pending')
  }
  assert.equal(shared.focusDelivery({ ...record, background: false }, 'pending'), 'pending')
})

test('background handoff and its eventual final reply persist as one answered human turn', () => {
  const { chat, store } = fixture()
  chat.begin('deepseek', 'chat-1', '创建页面并启动服务')
  chat.command('deepseek', 'startup', true)
  chat.delivery('deepseek', 'chat-1', 'startup', 'background')
  chat.rawSent('deepseek')
  chat.settled('deepseek', 'created', '正在等待后台构建。')
  chat.rawSent('deepseek')
  chat.settled('deepseek', 'final', '【任务完成】\n页面已托管，访问验证通过。')
  const turn = onlyTurn(new FocusChat('workspace-1', store))
  assert.equal(turn.status, 'answered')
  assert.equal(turn.deliveries.startup, 'background')
  assert.deepEqual(Array.from(turn.segments, segment => segment.answer), ['', '正在等待后台构建。', '页面已托管，访问验证通过。'])
})

test('attachment payloads are bounded and cannot request arbitrary local file paths', () => {
  const file = { fileName: '截图.png', mimeType: 'image/png', sizeBytes: 3, dataBase64: 'YWJj' }
  assert.equal(shared.validFocusFiles([file]), true)
  assert.equal(shared.validFocusFiles([]), true)
  for (const fileName of ['../secret.txt', 'C:\\secret.txt', 'nested/file.txt', '\u0000image.png']) {
    assert.equal(shared.validFocusFiles([{ ...file, fileName }]), false)
  }
  assert.equal(shared.validFocusFiles(Array(4).fill(file)), false)
  assert.equal(shared.validFocusFiles([{ ...file, sizeBytes: shared.FOCUS_MAX_FILE_BYTES + 1 }]), false)
  assert.equal(shared.validFocusFiles([{ ...file, dataBase64: 'not base64' }]), false)
  assert.equal(shared.validFocusFiles([{ ...file, sizeBytes: 0, dataBase64: '' }]), false)
})

test('a file-only human turn persists attachment metadata without an internal result bubble', () => {
  const { chat, rows } = fixture()
  const files = [{ fileName: '资料.pdf', mimeType: 'application/pdf', sizeBytes: 1234 }]
  const id = chat.begin('deepseek', 'chat-1', '', files)
  chat.settled('deepseek', 'answer', '已阅读附件。')
  assert.equal(onlyTurn(chat).userText, '')
  assert.deepEqual(clone(onlyTurn(chat).userAttachments), files)
  assert.deepEqual(rows.get(id).turn.userAttachments, files)
  assert.equal(chat.turns('deepseek', 'chat-1').length, 1)
})

test('Claude Thinking status indicators are stripped from focus answers without hiding normal prose', () => {
  for (const status of ['Thinking', 'Thinking...', 'Thinking…', 'Thinkingrunning', 'Thinking running', '\n\n  Thinkingrunning\n\n']) {
    assert.equal(shared.cleanFocusAnswer(status, 'claude'), '')
    assert.equal(shared.focusReplyParts(status, 'claude').length, 0)
  }
  const withCompletion = 'Thinkingrunning\n\n【任务完成】\n\n建议保留 **现有架构**。'
  assert.equal(shared.cleanFocusAnswer(withCompletion, 'claude'), '建议保留 **现有架构**。')
  assert.equal(shared.focusReplyParts(withCompletion, 'claude').length, 0)

  const withCaptionAndCompletion = 'Thinking\n\n比较数据库表与缓存方案\n\n【任务完成】\n\n建议使用数据库表。'
  assert.equal(shared.cleanFocusAnswer(withCaptionAndCompletion, 'claude'), '建议使用数据库表。')
  assert.deepEqual(clone(shared.focusReplyParts(withCaptionAndCompletion, 'claude')), [{ kind: 'reasoning', text: '比较数据库表与缓存方案' }])

  assert.equal(shared.cleanFocusAnswer('Thinkingrunning\n\n这是当前项目的介绍。', 'claude'), '这是当前项目的介绍。')
  assert.equal(shared.cleanFocusAnswer('Thinkingrunning', 'chatgpt'), 'Thinkingrunning')

  for (const text of ['Thinking about the architecture first.', '> Thinkingrunning', '    Thinking', '```text\nThinking\n```', '第一段。\n\nThinking']) {
    assert.equal(shared.cleanFocusAnswer(text, 'claude'), text)
  }
})

test('Claude thinking captions ending with a single icon glyph strip cleanly without hiding non-completion prose', () => {
  const raw = 'Checking how the search joins and sorts rows\uF003\n\n【任务完成】\n\n**优化点**：示例。'
  assert.equal(shared.cleanFocusAnswer(raw, 'claude'), '**优化点**：示例。')
  assert.deepEqual(clone(shared.focusReplyParts(raw, 'claude')), [{ kind: 'reasoning', text: 'Checking how the search joins and sorts rows' }])

  const duplicated = 'Checking how the search joins and sorts rows\n\uF003\nChecking how the search joins and sorts rows\n\n【任务完成】\n\n正文。'
  assert.equal(shared.cleanFocusAnswer(duplicated, 'claude'), '正文。')
  assert.deepEqual(clone(shared.focusReplyParts(duplicated, 'claude')), [{ kind: 'reasoning', text: 'Checking how the search joins and sorts rows' }])

  const normalProse = 'Checking how the search joins and sorts rows\uF003\n\n正文内容。'
  assert.equal(shared.cleanFocusAnswer(normalProse, 'claude'), normalProse)
  assert.equal(shared.focusReplyParts(normalProse, 'claude').length, 0)
})

test('fallback plain-text settle upgrades to formatted Markdown once snapshot or history refresh recovers it', () => {
  const { chat, store } = fixture()
  chat.begin('claude', 'chat-1', '分析搜索性能')
  const token = chat.token('claude')
  chat.settled('claude', 'text:plain:100', '【任务完成】\n\n纯文本正文。', { fallback: true })
  assert.equal(onlyTurn(chat).segments[0].answer, '纯文本正文。')
  assert.equal(onlyTurn(chat).segments[0].fallback, true)

  const upgradedId = chat.snapshot('claude', token, page('text:markdown:108', '**优化点**：示例。\n\n- 第一条 `searchCategories`', [
    { kind: 'reasoning', text: 'Checking how the search joins and sorts rows' }
  ]))
  assert.equal(upgradedId, 'text:plain:100', 'keeps the original sourceMessageId bound to stored history')
  assert.equal(onlyTurn(chat).segments[0].sourceMessageId, 'text:plain:100')
  assert.equal(onlyTurn(chat).segments[0].answer, '**优化点**：示例。\n\n- 第一条 `searchCategories`')
  assert.equal(onlyTurn(chat).segments[0].fallback, undefined)
  assert.equal(onlyTurn(chat).segments[0].parts[0].text, 'Checking how the search joins and sorts rows')

  const second = chat.snapshot('claude', token, page('text:markdown:108', '不应覆盖已升级正文'))
  assert.equal(second, undefined)
  assert.equal(onlyTurn(chat).segments[0].answer, '**优化点**：示例。\n\n- 第一条 `searchCategories`')

  const { chat: restartedChat, store: secondStore } = fixture()
  restartedChat.begin('claude', 'chat-2', '再次检查')
  restartedChat.settled('claude', 'text:msg:50', '【任务完成】\n\n普通文本', { fallback: true })
  const reloaded = new FocusChat('workspace-1', secondStore)
  reloaded.refreshAnswer('claude', 'chat-2', 'text:msg:50', '**恢复后的 Markdown**')
  const reloadedTurn = reloaded.turns('claude', 'chat-2')[0]
  assert.equal(reloadedTurn.segments[0].answer, '**恢复后的 Markdown**')
  assert.equal(reloadedTurn.segments[0].fallback, undefined)
})

test('rawSent settles the leaving segment, records parse-failure cycles, and rejects stale segment ids across cycles', () => {
  const { chat } = fixture()
  chat.begin('gemini', 'chat-1', '查看项目结构')
  const firstToken = chat.token('gemini')
  chat.snapshot('gemini', firstToken, page('refusal-msg', '我只是一个语言模型'))
  assert.equal(onlyTurn(chat).segments[0].settled, false)

  chat.rawSent('gemini')
  assert.equal(onlyTurn(chat).segments[0].settled, true)
  assert.equal(onlyTurn(chat).status, 'working')

  const nextToken = chat.token('gemini')
  chat.snapshot('gemini', nextToken, page('refusal-msg', '旧节点不应回流到下一轮'))
  assert.equal(onlyTurn(chat).segments.length, 1)

  chat.parseFailed('gemini', { messageId: 'bad-cycle-1', text: '{"command":', parseErrorCode: 'invalid-json' })
  assert.equal(onlyTurn(chat).parseFailures[0].cycle, 1)
})

test('Claude settled progress upgrades to full expanded reasoning across snapshots and advanced cycles without downgrading', () => {
  const { chat, store } = fixture()
  const turnId = chat.begin('claude', 'chat-1', '分析并修改配置')
  const liveProgress = { active: true, steps: [{ text: 'Checking config', previous: false }] }
  const token = chat.token('claude')

  chat.snapshot('claude', token, page('text:turn:1', '', [shared.geminiProgressPart(liveProgress)]))
  assert.equal(chat.turns('claude', 'chat-1')[0].segments[0].parts[0].progress.active, true)

  chat.command('claude', 'text:turn:1', true)
  chat.rawSent('claude')
  chat.settled('claude', 'text:turn:2', '已完成最终修改。')

  const expanded = [{ kind: 'reasoning', text: 'Thought for 12s\n\nInspected the full config graph.' }]
  chat.refreshReasoning('claude', 'chat-1', 'text:turn:1', expanded)
  chat.snapshot('claude', chat.token('claude'), page('text:turn:2', '已完成最终修改。', [
    { kind: 'reasoning', text: 'Thought for 4s\n\nVerified final answer.' }
  ]))
  // A subsequent collapsed snapshot on a settled segment never downgrades full reasoning back to progress-only.
  chat.snapshot('claude', chat.token('claude'), page('text:turn:2', '已完成最终修改。', [
    shared.geminiProgressPart({ active: false, steps: [{ text: 'Thinking', previous: true }] })
  ]))

  const reloaded = new FocusChat('workspace-1', store).turns('claude', 'chat-1').find(turn => turn.id === turnId)
  assert.deepEqual(clone(reloaded.segments[0].parts), expanded)
  assert.deepEqual(clone(reloaded.segments[1].parts), [{ kind: 'reasoning', text: 'Thought for 4s\n\nVerified final answer.' }])
})

test('AI Studio keeps backfilled thoughts with their command after the final reply replaces it on the page', () => {
  const { chat, store } = fixture()
  const id = chat.begin('aistudio', 'chat-1', '查看系统配置')
  const reasoning = { kind: 'reasoning', text: '先读取系统配置，再整理结果。' }
  const source = { kind: 'search', text: '已有来源', url: 'https://example.com/' }
  chat.snapshot('aistudio', chat.token('aistudio'), page('command-1', '', [source]))
  chat.command('aistudio', 'command-1', true)
  chat.rawSent('aistudio')
  chat.settled('aistudio', 'answer-1', '配置如下。')
  chat.refreshReasoning('aistudio', 'chat-1', 'command-1', [reasoning])
  chat.refreshReasoning('aistudio', 'chat-1', 'answer-1', [{ kind: 'reasoning', text: '按部件列出结果。' }])
  chat.snapshot('aistudio', chat.token('aistudio'), page('answer-1', '配置如下。'))

  const restored = new FocusChat('workspace-1', store).turns('aistudio', 'chat-1').find(turn => turn.id === id)
  assert.deepEqual(restored.segments[0].parts, [reasoning, source])
  assert.equal(restored.segments[0].answer, '')
  assert.deepEqual(restored.segments[1].parts, [{ kind: 'reasoning', text: '按部件列出结果。' }])
  assert.equal(restored.segments[1].answer, '配置如下。')
})
