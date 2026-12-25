// Isolated offline tests only: no Electron, user database, shell, or network.
// Run with Node.js 22.12+ using: node --test tests/group-agent-assistant.test.mjs
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script, createContext } from 'node:vm'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
}).outputText

function loadModule(relativePath, deps = {}, globals = {}) {
  const exports = {}
  const module = { exports }
  const code = compile(readFileSync(new URL(relativePath, import.meta.url), 'utf8'))
  new Script(code, { filename: relativePath }).runInNewContext({
    exports,
    module,
    Date,
    Math,
    Map,
    Set,
    JSON,
    Number,
    String,
    Array,
    Object,
    Error,
    RegExp,
    URL,
    ...globals,
    require(name) {
      if (Object.hasOwn(deps, name)) return deps[name]
      throw new Error('Unexpected test dependency: ' + name)
    }
  })
  return module.exports
}

const groupChat = loadModule('../src/shared/group-chat.ts')
const assistant = loadModule('../src/shared/group-agent-assistant.ts', {
  './group-chat': groupChat
})

test('pickDefaultAssistantPlatformId picks a different platform', () => {
  assert.notEqual(assistant.pickDefaultAssistantPlatformId('chatgpt'), 'chatgpt')
  assert.equal(assistant.pickDefaultAssistantPlatformId('claude'), 'chatgpt')
  assert.equal(assistant.pickDefaultAssistantPlatformId('gemini'), 'chatgpt')
  assert.equal(assistant.pickDefaultAssistantPlatformId('deepseek'), 'chatgpt')
  assert.equal(assistant.pickDefaultAssistantPlatformId('unknown'), 'chatgpt')
})

test('buildAgentAssistantInitialPrompt includes group context and excludes self in edit mode', () => {
  const prompt = assistant.buildAgentAssistantInitialPrompt('让职责更聚焦并发安全', {
    groupId: 'g1',
    groupTitle: '知识库优化',
    dispatchMode: 'auto_relay',
    mode: 'edit',
    existingAgents: [
      { id: 'a1', name: '后端开发', platformId: 'chatgpt', rolePrompt: '负责接口与数据库设计' },
      { id: 'a2', name: '代码审查', platformId: 'gemini', rolePrompt: '负责找缺陷与边界风险' }
    ],
    currentAgent: {
      id: 'a1',
      name: '后端开发',
      rolePrompt: '原职责说明',
      platformId: 'chatgpt'
    },
    includeGroupContext: true
  })

  assert.match(prompt, /<agent_draft>/)
  assert.match(prompt, /```xml\n<agent_draft>\n<name>Agent名称<\/name>[\s\S]+<\/agent_draft>\n```/)
  assert.match(prompt, /群名：知识库优化/)
  assert.match(prompt, /自动接力/)
  assert.match(prompt, /代码审查（gemini）/)
  assert.doesNotMatch(prompt, /- 后端开发（chatgpt）：/)
  assert.match(prompt, /原名称：后端开发/)
  assert.match(prompt, /原职责说明/)
  assert.match(prompt, /【用户需求】\n让职责更聚焦并发安全/)
})

test('buildAgentAssistantInitialPrompt omits group context when disabled', () => {
  const prompt = assistant.buildAgentAssistantInitialPrompt('做 SQL 审计', {
    groupId: 'g1',
    groupTitle: '私密项目群',
    dispatchMode: 'mention',
    mode: 'create',
    existingAgents: [
      { id: 'a1', name: '秘密成员', platformId: 'claude', rolePrompt: '内部信息' }
    ],
    includeGroupContext: false
  })

  assert.doesNotMatch(prompt, /私密项目群/)
  assert.doesNotMatch(prompt, /秘密成员/)
  assert.match(prompt, /【用户需求】\n做 SQL 审计/)
})

test('buildAgentAssistantFollowUpPrompt preserves user text and tag reminder', () => {
  const prompt = assistant.buildAgentAssistantFollowUpPrompt('名字改成再短一点')
  assert.match(prompt, /^名字改成再短一点/)
  assert.match(prompt, /<agent_draft>/)
  assert.match(prompt, /xml.*Markdown 代码块/)
})

test('parseAgentDraftFromReply extracts structured draft and cleans prose', () => {
  const reply = [
    '我建议聚焦于边界缺陷与回归风险：',
    '',
    '<agent_draft>',
    '<name>@审查官\n</name>',
    '<role_prompt>',
    '你是代码审查官。\r\n重点检查边界条件与并发问题。',
    '</role_prompt>',
    '</agent_draft>',
    '',
    '如果还需要更严格的评审清单，可以继续告诉我。'
  ].join('\n')

  const parsed = assistant.parseAgentDraftFromReply(reply)
  assert.deepEqual({ ...parsed.draft }, {
    name: '审查官',
    rolePrompt: '你是代码审查官。\n重点检查边界条件与并发问题。'
  })
  assert.equal(parsed.displayText, '我建议聚焦于边界缺陷与回归风险：\n\n如果还需要更严格的评审清单，可以继续告诉我。')
})

test('parseAgentDraftFromReply supports fenced block and picks the last valid draft', () => {
  const reply = [
    '初版：',
    '<agent_draft><name>旧名</name><role_prompt>旧提示词</role_prompt></agent_draft>',
    '调整后：',
    '```xml',
    '<agent_draft>',
    '<name>新名字</name>',
    '<role_prompt>新提示词</role_prompt>',
    '</agent_draft>',
    '```'
  ].join('\n')

  const parsed = assistant.parseAgentDraftFromReply(reply)
  assert.deepEqual({ ...parsed.draft }, { name: '新名字', rolePrompt: '新提示词' })
  assert.doesNotMatch(parsed.displayText, /新提示词/)
})

test('parseAgentDraftFromReply removes the outer fence and preserves code in the role prompt', () => {
  const rolePrompt = ['检查前先给出示例：', '```text', '示例', '```'].join('\n')
  const reply = ['可直接使用。', '````xml', '<agent_draft><name>审查员</name>', '<role_prompt>', rolePrompt,
    '</role_prompt></agent_draft>', '````'].join('\n')
  assert.deepEqual({ ...assistant.parseAgentDraftFromReply(reply).draft }, { name: '审查员', rolePrompt })
  assert.equal(assistant.parseAgentDraftFromReply(reply).displayText, '可直接使用。')
})

test('parseAgentDraftFromReply supports partial draft and fallback without wrapper', () => {
  const partial = assistant.parseAgentDraftFromReply('仅改提示词：\n<agent_draft><role_prompt>只关注性能指标。</role_prompt></agent_draft>')
  assert.deepEqual({ ...partial.draft }, { name: '', rolePrompt: '只关注性能指标。' })
  assert.equal(partial.displayText, '仅改提示词：')

  const unwrapped = assistant.parseAgentDraftFromReply('建议如下：\n<name>性能顾问</name>\n<role_prompt>专注慢查询与内存占用。</role_prompt>')
  assert.deepEqual({ ...unwrapped.draft }, { name: '性能顾问', rolePrompt: '专注慢查询与内存占用。' })
})

test('parseAgentDraftFromReply returns null draft for clarifying questions', () => {
  const reply = '你希望这个 Agent 偏重只读审查，还是可以直接修改代码？'
  const parsed = assistant.parseAgentDraftFromReply(reply)
  assert.equal(parsed.draft, null)
  assert.equal(parsed.displayText, reply)
})

test('parseAgentDraftFromReply enforces max length limits', () => {
  const longName = '甲'.repeat(50)
  const longRole = '乙'.repeat(4500)
  const parsed = assistant.parseAgentDraftFromReply(`<agent_draft><name>${longName}</name><role_prompt>${longRole}</role_prompt></agent_draft>`)
  assert.equal(parsed.draft.name.length, groupChat.GROUP_AGENT_NAME_MAX)
  assert.equal(parsed.draft.rolePrompt.length, groupChat.GROUP_ROLE_PROMPT_MAX)
})

test('validateDraftNameForGroup detects reserved and duplicate names while excluding self', () => {
  const existing = [
    { id: 'a1', name: '代码审查' },
    { id: 'a2', name: 'Architect' }
  ]
  assert.match(assistant.validateDraftNameForGroup('全体', existing) ?? '', /保留/)
  assert.match(assistant.validateDraftNameForGroup('ALL', existing) ?? '', /保留/)
  assert.match(assistant.validateDraftNameForGroup('architect', existing) ?? '', /重名/)
  assert.equal(assistant.validateDraftNameForGroup('Architect', existing, 'a2'), null)
  assert.equal(assistant.validateDraftNameForGroup('数据库顾问', existing), null)
})

const fakePlatform = {
  id: 'test', label: '测试平台', homeUrl: 'https://assistant.invalid/prompts/new_chat',
  page: { newChatPathPattern: '^(?:/u/1)?/prompts/new_chat$' },
  conversationIdFromPath: path => /^(?:\/u\/1)?\/prompts\/(new-thread|other-thread)\/?$/.exec(path)?.[1] ?? null
}
const context = { mode: 'create', includeGroupContext: false }
const turn = '<agent_draft><name>审查员</name><role_prompt>检查回归风险。</role_prompt></agent_draft>'
const drain = () => new Promise(resolve => setImmediate(resolve))

function deferred() {
  let resolve, reject
  const promise = new Promise((complete, fail) => { resolve = complete; reject = fail })
  return { promise, resolve, reject }
}

function assistantSession() {
  let now = 0, poll, sequence = 0, state, snapshot = {}, contents
  let startSend = () => 'ok'
  let clearDraft = () => 'ok'
  let sendBlock = null
  let beforeSnapshot = () => {}
  const sends = [], clears = [], cancels = [], configurations = []
  class Contents extends EventEmitter {
    location = new URL('about:blank')
    setUserAgent() {}
    setWindowOpenHandler() {}
    setBackgroundThrottling() {}
    isDestroyed() { return false }
    getURL() { return this.location.href }
    async loadURL(url) { this.location = new URL(url) }
  }
  class View {
    webContents = new Contents()
    constructor() { contents = this.webContents }
    setBackgroundColor() {}
    setBounds() {}
    setVisible() {}
  }
  const bridge = {
    configure(options) { configurations.push(options) },
    async agentAssistantSnapshot(origin, pathname, marker) {
      await beforeSnapshot()
      if (origin !== contents.location.origin || pathname !== contents.location.pathname) return null
      const { answer, replyError, ...base } = snapshot
      return { path: pathname, ready: true, nativeDraft: false, generating: 'idle', userMarker: '', hasHistory: false, ...base,
        ...(marker && marker === base.userMarker ? { answer, replyError } : {}) }
    },
    clearAgentAssistantDraft(...args) {
      clears.push(args)
      return clearDraft(...args)
    },
    userSendBlock() { return sendBlock },
    sendAgentAssistant(...args) {
      sends.push(args)
      return startSend(...args)
    },
    cancelScopedUser(token) { cancels.push(token) }
  }
  const { GroupAgentAssistantService } = loadModule('../src/main/group-agent-assistant.ts', {
    electron: { WebContentsView: View },
    'node:crypto': { randomUUID: () => (++sequence).toString(16).padStart(32, '0') },
    '../shared/deepseek-question': {},
    '../shared/focus-chat': { focusInterceptorPage: (_id, page) => page },
    '../shared/group-agent-assistant': assistant,
    '../shared/platform-accounts': { supportsPlatformAccounts: () => false, DEFAULT_PLATFORM_ACCOUNT_ID: 'default' },
    '../shared/platforms': { platformById: () => fakePlatform },
    './embed': { prepareChatBrowserIdentity() {} },
    './embed-permissions': { blockPlatformWebNotifications() {} },
    './platform-accounts': {},
    './question-chat-page': {
      async questionPageCall(page, source) {
        return new Script(source).runInNewContext({ location: page.location, window: { __cmdTerminalInterceptor: bridge } })
      }
    },
    './injected/send-interceptor.js?raw': { default: '' },
    './injected/theme.js?raw': { default: '' }
  }, { Date: { now: () => now }, setInterval(fn) { poll = fn; return 1 }, clearInterval() { poll = undefined }, setTimeout(fn) { queueMicrotask(fn); return 1 }, clearTimeout() {} })

  const parent = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, getContentSize: () => [1440, 900], contentView: { addChildView() {}, removeChildView() {} }
  })
  const owner = new Contents()
  const service = new GroupAgentAssistantService({}, 'light', next => { state = next })
  const { id } = service.start(parent, owner, { platformId: 'test' })
  return {
    sends, clears, cancels, configurations, get state() { return state },
    navigate(path, pageSnapshot = {}, isSameDocument = false) {
      contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument })
      contents.location = new URL(path, contents.location)
      snapshot = pageSnapshot
    },
    snapshot(value) { snapshot = value },
    beforeSnapshot(value) { beforeSnapshot = value },
    startSend(value) { startSend = value },
    onClear(value) { clearDraft = value },
    setSendBlock(value) { sendBlock = value },
    send(text = '帮我起草') { return service.send(owner, { sessionId: id, text, context }) },
    stop() { service.stopWaiting(owner, id) },
    marker() { return /【(W2T_AGENT_[a-f0-9]{32})】/.exec(sends.at(-1)[0])[1] },
    async tick(ms = 0) { now += ms; poll?.(); await drain() }
  }
}

test('the assistant refuses history before the first send and rechecks the route after reading the page', async () => {
  const page = assistantSession()
  await page.tick()
  page.navigate('/prompts/other-thread')
  assert.equal((await page.send()).ok, false)
  assert.equal(page.sends.length, 0)

  page.navigate('/u/1/prompts/new_chat', { hasHistory: true })
  assert.equal((await page.send()).ok, false)
  assert.equal(page.sends.length, 0)

  page.snapshot({})
  const read = deferred()
  page.beforeSnapshot(() => read.promise)
  const pending = page.send()
  await drain()
  page.navigate('/prompts/other-thread')
  read.resolve()
  assert.equal((await pending).ok, false)
  assert.equal(page.sends.length, 0)
})

test('the assistant binds only the new thread with its prompt and accepts repeated answers on new user turns', async () => {
  const page = assistantSession()
  await page.tick()
  assert.equal((await page.send()).ok, true)
  const first = page.marker()
  page.navigate('/prompts/other-thread', { hasHistory: true, answer: '不相关的回答' }, true)
  await page.tick(3000)
  assert.equal(page.state.messages.length, 1)
  page.navigate('/prompts/new-thread', { hasHistory: true, userMarker: first, answer: turn })
  await page.tick()
  await page.tick(1500)
  assert.equal(page.state.messages.at(-1).draft.name, '审查员')
  assert.equal(page.state.status, 'ready')

  page.navigate('/prompts/other-thread')
  assert.equal((await page.send()).ok, false)
  assert.equal(page.sends.length, 1)
  page.navigate('/prompts/new-thread', { hasHistory: true, userMarker: first, answer: turn })
  assert.equal((await page.send('原样再发一遍')).ok, true)
  assert.notEqual(page.marker(), first)
  assert.equal(page.sends.at(-1)[4], false)
  page.snapshot({ hasHistory: true, userMarker: page.marker(), answer: turn })
  await page.tick()
  await page.tick(1500)
  assert.equal(page.state.messages.filter(message => message.role === 'assistant').length, 2)
  assert.equal(page.state.status, 'ready')
})

test('stopping while a send is unconfirmed cancels its token and drops the late result', async () => {
  const page = assistantSession()
  const outcome = deferred()
  await page.tick()
  page.startSend(() => outcome.promise)
  const pending = page.send()
  await drain()
  assert.equal(page.state.status, 'sending')
  page.stop()
  assert.equal(page.state.status, 'ready')
  assert.equal(page.cancels.at(-1), page.sends.at(-1)[3])
  outcome.resolve('ok')
  assert.equal((await pending).cancelled, true)
  await page.tick(2000)
  assert.equal(page.state.status, 'ready')
  assert.equal(page.state.messages.length, 0)
})

test('a full navigation after the first press keeps waiting for the owned reply error', async () => {
  const page = assistantSession()
  await page.tick()
  page.startSend(() => {
    page.navigate('/u/1/prompts/new-thread', {
      hasHistory: true, userMarker: page.marker(), replyError: { message: 'Permission denied' }
    })
    throw new Error('page reloaded')
  })
  const result = await page.send()
  assert.equal(result.ok, true)
  assert.equal(result.keepInput, true)
  await page.tick()
  assert.equal(page.state.status, 'error')
  assert.equal(page.state.error, 'Permission denied')
  assert.ok(page.configurations.length >= 2)
  assert.ok(page.configurations.every(config => !config.armBaseline))
})

test('the injected bridge checks the current user row for both dispatch and reply ownership', () => {
  const source = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
  const file = ts.createSourceFile('send-interceptor.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const find = (node, predicate) => predicate(node) ? node : ts.forEachChild(node, child => find(child, predicate))
  const method = name => find(file, node => ts.isMethodDeclaration(node) && node.name.getText(file) === name).getText(file)
  const boundary = find(file, node => ts.isVariableDeclaration(node) && node.name.getText(file) === 'agentAssistantBoundary')

  const marker = 'W2T_AGENT_' + 'a'.repeat(32)
  const userRow = (index, textContent) => ({ index, textContent,
    compareDocumentPosition: other => index < other.index ? 4 : 2 })
  const user = userRow(2, `【${marker}】需求`)
  const olderReply = { index: 1, text: turn }
  const currentReply = { index: 3, text: turn }
  const location = new URL(fakePlatform.homeUrl)
  let users = [userRow(0, '上一轮'), user], replies = [olderReply, currentReply], failure = null
  let draft = '遗留草稿', generating = 'idle', stopButton = null, hasAttachment = false, hasImage = false
  const sandbox = createContext({
    location, Node: { DOCUMENT_POSITION_FOLLOWING: 4 }, PAGE: { replyError: {} },
    fileUserTurns: () => users, queryAllMessages: () => [...users, ...replies],
    queryAllAssistant: () => replies, latestReplyNode: rows => rows.at(-1),
    isVisibleElement: () => true, isAssistantTurn: () => true,
    getComposer: () => ({}), focusGenerationState: () => generating,
    collapse: value => String(value || '').replace(/\s+/g, ' ').trim(),
    readComposer: () => draft,
    insertText: (_element, value) => { draft = value; return true },
    scopedUserSend: null, state: { programmatic: false, pendingQuestion: null }, fileSend: null,
    focusEditing: false, focusModeChanging: false, nativeEditRetry: null, safetyLeak: { busy: false },
    findStopButton: () => stopButton,
    draftAttachmentEvidence: () => hasAttachment, hasDraftImageAttachment: () => hasImage,
    groupDraft: null,
    latestReplyError: () => failure, focusSendFailureOf: () => null,
    readReplyMarkdown: node => node.text, readReplyText: node => node.text
  })
  sandbox.agentAssistantBoundary = new Script(boundary.initializer.getText(file)).runInContext(sandbox)
  const bridge = new Script(`({${method('sendAgentAssistant')}, ${method('clearAgentAssistantDraft')}, ${method('agentAssistantSnapshot')}})`).runInContext(sandbox)
  const snapshot = () => bridge.agentAssistantSnapshot(location.origin, location.pathname, marker)

  assert.equal(snapshot().nativeDraft, true)
  assert.equal(bridge.clearAgentAssistantDraft(location.origin, location.pathname, ''), 'conversation-changed')
  generating = 'active'
  assert.equal(bridge.clearAgentAssistantDraft(location.origin, location.pathname, marker), 'busy')
  generating = 'idle'
  stopButton = {}
  assert.equal(bridge.clearAgentAssistantDraft(location.origin, location.pathname, marker), 'busy')
  stopButton = null
  hasAttachment = true
  assert.equal(bridge.clearAgentAssistantDraft(location.origin, location.pathname, marker), 'busy')
  hasAttachment = false
  hasImage = true
  assert.equal(bridge.clearAgentAssistantDraft(location.origin, location.pathname, marker), 'busy')
  hasImage = false
  assert.equal(bridge.clearAgentAssistantDraft(location.origin, location.pathname, marker), 'ok')
  assert.equal(draft, '')
  assert.equal(snapshot().nativeDraft, false)

  assert.equal(snapshot().answer, turn)
  replies = [olderReply]
  assert.equal(snapshot().answer, '')
  failure = { node: currentReply, message: 'Permission denied' }
  assert.equal(snapshot().replyError.message, 'Permission denied')

  let canSubmit
  bridge.sendScopedUser = (...args) => { canSubmit = args.at(-1); return 'ok' }
  const send = previousMarker => bridge.sendAgentAssistant('下一轮', location.origin, location.pathname, 'token', true, previousMarker)
  assert.equal(send(''), 'conversation-changed')
  assert.equal(send(marker), 'ok')
  assert.equal(canSubmit(), true)
  users = [...users, userRow(4, '另一个对话中的用户消息')]
  assert.equal(canSubmit(), false)
  assert.equal(snapshot().replyError, undefined)
})

test('the assistant clears unsent composer text before sending and retries when a draft appears late', async () => {
  const page = assistantSession()
  await page.tick()
  page.snapshot({ nativeDraft: true })
  page.onClear(() => {
    if (page.clears.length >= 2) page.snapshot({ nativeDraft: false })
    return 'ok'
  })
  assert.equal((await page.send('重新发送')).ok, true)
  assert.equal(page.clears.length, 2)
  assert.equal(page.sends.length, 1)

  const stuck = assistantSession()
  await stuck.tick()
  stuck.snapshot({ nativeDraft: true })
  stuck.onClear(() => 'ok')
  const failed = await stuck.send('无法清空')
  assert.equal(failed.ok, false)
  assert.match(failed.error, /未能清空/)
  assert.equal(stuck.clears.length, 3)
  assert.equal(stuck.sends.length, 0)

  const race = assistantSession()
  await race.tick()
  let attempts = 0
  race.startSend(() => {
    attempts++
    if (attempts === 1) {
      race.snapshot({ nativeDraft: true })
      race.setSendBlock('text-draft')
      return 'busy'
    }
    race.setSendBlock(null)
    return 'ok'
  })
  race.onClear(() => {
    race.snapshot({ nativeDraft: false })
    return 'ok'
  })
  assert.equal((await race.send('竞态草稿')).ok, true)
  assert.equal(race.clears.length, 1)
  assert.equal(race.sends.length, 2)

  const history = assistantSession()
  await history.tick()
  history.snapshot({ nativeDraft: true, hasHistory: true })
  assert.equal((await history.send('不要清别的对话')).ok, false)
  assert.equal(history.clears.length, 0)

  const busy = assistantSession()
  await busy.tick()
  busy.snapshot({ nativeDraft: true, generating: 'active' })
  assert.equal((await busy.send('生成中不要清')).ok, false)
  assert.equal(busy.clears.length, 0)
})

function mountAssistantPanel(api) {
  const slots = []
  let cursor = 0, effects
  const useSlot = initialize => {
    const index = cursor++
    if (!(index in slots)) slots[index] = initialize()
    return index
  }
  const useEffect = (effect, deps) => {
    const slot = slots[useSlot(() => ({}))]
    if (slot.deps && deps.every((value, i) => Object.is(value, slot.deps[i]))) return
    effects.push(() => {
      slot.cleanup?.()
      slot.deps = deps
      slot.cleanup = effect()
    })
  }
  const jsx = (type, props) => ({ type, props })
  const { default: Panel } = loadModule('../src/renderer/src/components/GroupAgentAssistantPanel.tsx', {
    react: {
      useState(initial) {
        const index = useSlot(() => typeof initial === 'function' ? initial() : initial)
        return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next }]
      },
      useRef(initial) { return slots[useSlot(() => ({ current: initial }))] },
      useCallback: callback => callback, useMemo: calculate => calculate(),
      useEffect, useLayoutEffect: useEffect
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '@shared/platforms': { CHAT_PLATFORMS: [fakePlatform], platformById: () => fakePlatform },
    '@shared/platform-accounts': { DEFAULT_PLATFORM_ACCOUNT_ID: 'default', supportsPlatformAccounts: () => false },
    '@shared/group-chat': groupChat,
    '@shared/group-agent-assistant': assistant,
    './GroupAgentAssistantPanel.css': {}
  }, { window: { api } })
  const props = { groupId: 'group', groupTitle: '测试群聊', mode: 'create', targetPlatformId: 'claude', existingAgents: [] }
  return () => {
    cursor = 0
    effects = []
    const tree = Panel(props)
    effects.forEach(run => run())
    const elements = []
    const visit = item => {
      if (Array.isArray(item)) item.forEach(visit)
      else if (item?.props) { elements.push(item); visit(item.props.children) }
    }
    visit(tree)
    return elements
  }
}

test('a replaced assistant session ignores old success and error callbacks and preserves newly typed input', async () => {
  let session = 0
  const sends = []
  const render = mountAssistantPanel({
    async startGroupAgentAssistant() { return { id: String(++session), status: 'ready', messages: [] } },
    onGroupAgentAssistantState() { return () => {} },
    setGroupAgentAssistantViewport() {},
    closeGroupAgentAssistant() {},
    sendGroupAgentAssistantMessage(request) {
      const reply = deferred()
      sends.push({ ...reply, sessionId: request.sessionId })
      return reply.promise
    }
  })
  const button = label => render().find(item => item.type === 'button' && item.props.children === label).props
  const input = () => render().find(item => item.type === 'textarea').props
  render()
  render()
  await drain()
  input().onChange({ target: { value: '原请求' } })
  button('发送').onClick()
  button('新开对话').onClick()
  render()
  await drain()
  input().onChange({ target: { value: '新会话的请求' } })
  assert.equal(button('发送').disabled, false)
  button('发送').onClick()
  sends[0].resolve({ ok: true })
  await drain()
  assert.equal(input().value, '新会话的请求')
  assert.equal(button('发送中…').disabled, true)
  button('新开对话').onClick()
  render()
  await drain()
  sends[1].resolve({ ok: false, error: '旧会话已关闭' })
  await drain()
  assert.equal(render().some(item => item.props.role === 'alert'), false)
  assert.equal(button('发送').disabled, false)
  assert.deepEqual(sends.map(send => send.sessionId), ['1', '2'])
})

test('buildTeamDesignAssistantInitialPrompt and follow-up include count, dispatch mode, and no private account info', () => {
  const prompt = assistant.buildTeamDesignAssistantInitialPrompt('构建一个支持离线同步的桌面记账工具', {
    groupId: 'g1',
    groupTitle: '记账工具群',
    dispatchMode: 'auto_relay',
    mode: 'team_design',
    existingAgents: [],
    teamDesign: {
      expectedCount: 4,
      availablePlatforms: [
        { id: 'claude', label: 'Claude' },
        { id: 'chatgpt', label: 'ChatGPT' },
        { id: 'gemini', label: 'Gemini' }
      ]
    },
    includeGroupContext: true
  })
  assert.match(prompt, /<team_draft>/)
  assert.match(prompt, /严格按预期输出 4 个角色/)
  assert.match(prompt, /自动接力协作规则/)
  assert.match(prompt, /【交接】@成员名/)
  assert.match(prompt, /【汇总】@成员名/)
  assert.match(prompt, /群名：记账工具群/)
  assert.match(prompt, /claude \| chatgpt \| gemini/)
  assert.match(prompt, /不要猜测或提及用户的账号或额度/)
  assert.match(prompt, /【群聊任务目标】\n构建一个支持离线同步的桌面记账工具/)

  const mentionPrompt = assistant.buildTeamDesignAssistantInitialPrompt('做一次方案讨论', {
    groupId: 'g2',
    groupTitle: '',
    dispatchMode: 'mention',
    mode: 'team_design',
    existingAgents: [],
    teamDesign: { expectedCount: 2 },
    includeGroupContext: true
  })
  assert.doesNotMatch(mentionPrompt, /自动接力协作规则/)
  assert.match(mentionPrompt, /仅 @点名/)

  const followUp = assistant.buildTeamDesignAssistantFollowUpPrompt('把测试和评审合并成一个人', 3)
  assert.match(followUp, /^把测试和评审合并成一个人/)
  assert.match(followUp, /当前预期人数：3/)
  assert.match(followUp, /不要只输出改动部分/)
})

test('parseTeamDraftFromReply handles fences, nested code, child tags, invalid platforms, duplicates, and truncation', () => {
  const nestedPrompt = ['你是开发工程师。示例：', '```text', 'hello', '```'].join('\n')
  const reply = [
    '初版方案：',
    '<team_draft><member name="旧角色"><role_prompt>旧职责</role_prompt></member></team_draft>',
    '正式方案如下：',
    '````xml',
    '<team_draft>',
    '<member name="@架构师\n" platform="CLAUDE">',
    '<reason>负责整体方案</reason>',
    '<role_prompt>你是架构师，不写业务代码。</role_prompt>',
    '</member>',
    '<member platform="invalid-site">',
    '<name>开发工程师</name>',
    '<reason>负责实现</reason>',
    `<role_prompt>${nestedPrompt}</role_prompt>`,
    '</member>',
    '<member name="架构师" platform="gemini">',
    '<reason>故意保留重名给 UI 告警</reason>',
    '<role_prompt>你是重复名测试。</role_prompt>',
    '</member>',
    '</team_draft>',
    '````',
    '需要调整请继续说明。'
  ].join('\n')

  const parsed = assistant.parseTeamDraftFromReply(reply)
  assert.equal(parsed.truncated, false)
  assert.equal(parsed.teamDraft.length, 3)
  assert.equal(parsed.teamDraft[0].name, '架构师')
  assert.equal(parsed.teamDraft[0].platformId, 'claude')
  assert.equal(parsed.teamDraft[0].reason, '负责整体方案')
  assert.equal(parsed.teamDraft[1].name, '开发工程师')
  assert.equal(parsed.teamDraft[1].platformId, undefined)
  assert.equal(parsed.teamDraft[1].rolePrompt, nestedPrompt)
  assert.equal(parsed.teamDraft[2].name, '架构师')
  assert.equal(parsed.teamDraft[2].platformId, 'gemini')
  assert.doesNotMatch(parsed.displayText, /你是架构师/)
  assert.match(parsed.displayText, /正式方案如下：/)
  assert.match(parsed.displayText, /需要调整请继续说明。/)

  const clarifying = assistant.parseTeamDraftFromReply('你希望这个团队偏重调研，还是直接落地写代码？')
  assert.equal(clarifying.teamDraft, null)
  assert.equal(clarifying.displayText, '你希望这个团队偏重调研，还是直接落地写代码？')

  const oversized = Array.from({ length: 15 }, (_, i) =>
    `<member name="角色${i + 1}"><role_prompt>职责 ${i + 1}</role_prompt></member>`
  ).join('\n')
  const truncated = assistant.parseTeamDraftFromReply(`<team_draft>${oversized}</team_draft>`)
  assert.equal(truncated.truncated, true)
  assert.equal(truncated.teamDraft.length, groupChat.GROUP_MAX_BATCH_ADD_AGENTS)
})

test('assignDefaultSlotsForTeam prioritizes suggested free quota accounts and spreads across platforms', () => {
  const accounts = {
    claude: [{ id: 'c1', label: 'C1', hasQuota: true }],
    chatgpt: [
      { id: 'g1', label: 'G1', hasQuota: true },
      { id: 'g2', label: 'G2', hasQuota: true }
    ],
    gemini: [{ id: 'm1', label: 'M1', hasQuota: false }],
    deepseek: [{ id: 'd1', label: 'D1', hasQuota: true }],
    aistudio: [{ id: 'a1', label: 'A1', hasQuota: true }]
  }
  const labels = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', deepseek: 'DeepSeek', aistudio: 'AI Studio' }
  const assigned = assistant.assignDefaultSlotsForTeam(
    [
      { platformId: 'claude' },
      { platformId: 'claude' },
      { platformId: 'gemini' },
      { platformId: 'chatgpt' }
    ],
    accounts,
    [],
    ['chatgpt', 'claude', 'gemini', 'deepseek', 'aistudio'],
    labels
  )
  assert.deepEqual(
    assigned.map(item => `${item.platformId}:${item.accountId}`),
    ['claude:c1', 'chatgpt:g1', 'deepseek:d1', 'chatgpt:g2']
  )
  assert.equal(assigned[0].fallbackNote, null)
  assert.match(assigned[1].fallbackNote, /Claude.*ChatGPT/)
  assert.match(assigned[2].fallbackNote, /Gemini.*DeepSeek/)
  assert.equal(assigned[3].fallbackNote, null)

  // Single exhausted account still resolves without throwing.
  const single = assistant.assignDefaultSlotsForTeam(
    [{ platformId: 'gemini' }, { platformId: 'gemini' }],
    { gemini: [{ id: 'only', label: '唯一账号', hasQuota: false }] },
    [],
    ['gemini'],
    labels
  )
  assert.deepEqual(single.map(item => `${item.platformId}:${item.accountId}`), ['gemini:only', 'gemini:only'])
})

test('validateTeamDraft flags blocking name errors and auto_relay broken handoff references including Chinese quotes', () => {
  const targets = assistant.findRolePromptHandoffTargets(
    '完成代码后写「【交接】@代码评审」；并行完成后写「【汇总】@任务协调员 @测试员」；模板示例「【交接】@成员名」'
  )
  assert.deepEqual([...targets], ['代码评审', '任务协调员', '测试员'])

  const result = assistant.validateTeamDraft([
    {
      key: 'k1', selected: true, name: '开发', rolePrompt: '完成后写「【交接】@不存在的角色」',
      platformId: 'chatgpt', accountId: 'acc1', hasQuota: false
    },
    {
      key: 'k2', selected: true, name: '开发', rolePrompt: '审查代码',
      platformId: 'chatgpt', accountId: 'acc1', hasQuota: true
    },
    {
      key: 'k3', selected: true, name: '全体', rolePrompt: '',
      platformId: 'claude', accountId: 'c1', hasQuota: true
    },
    {
      key: 'k4', selected: false, name: '', rolePrompt: '',
      platformId: 'claude', accountId: 'c1', hasQuota: true
    }
  ], 4, 'auto_relay', [])

  assert.equal(result.selectedCount, 3)
  assert.equal(result.hasBlockingErrors, true)
  assert.match(result.blockingErrorsByKey.k1, /重名/)
  assert.match(result.blockingErrorsByKey.k2, /重名/)
  assert.match(result.blockingErrorsByKey.k3, /保留/)
  assert.equal(result.blockingErrorsByKey.k4, undefined)
  assert.ok(result.warningsByKey.k1.some(w => /无额度/.test(w)))
  assert.ok(result.warningsByKey.k1.some(w => /共用同一账号/.test(w)))
  assert.ok(result.warningsByKey.k1.some(w => /@不存在的角色/.test(w)))
  assert.ok(result.teamWarnings.some(w => /目标 4 位.*已选 3 位/.test(w)))
})

test('GroupAgentAssistantService parses <team_draft> responses in team_design mode', async () => {
  let now = 0, teamPoll, teamSeq = 0, teamState, capturedPrompt = ''
  let teamSnap = { path: '/prompts/new_chat', ready: true, nativeDraft: false, generating: 'idle', userMarker: '', hasHistory: false }
  const teamReply = [
    '已为你设计 2 位协作角色：',
    '```xml',
    '<team_draft>',
    '<member name="架构师" platform="claude"><reason>方案设计</reason><role_prompt>你是架构师。完成后写「【交接】@开发」。</role_prompt></member>',
    '<member name="开发" platform="chatgpt"><reason>代码实现</reason><role_prompt>你是开发工程师。</role_prompt></member>',
    '</team_draft>',
    '```'
  ].join('\n')
  class TeamContents extends EventEmitter {
    location = new URL(fakePlatform.homeUrl)
    setUserAgent() {}
    setWindowOpenHandler() {}
    setBackgroundThrottling() {}
    isDestroyed() { return false }
    getURL() { return this.location.href }
    async loadURL(url) { this.location = new URL(url) }
  }
  const bridge = {
    configure() {},
    async agentAssistantSnapshot(_o, p, marker) {
      return { ...teamSnap, path: p, ...(marker && marker === teamSnap.userMarker ? { answer: teamReply } : {}) }
    },
    clearAgentAssistantDraft() { return 'ok' },
    userSendBlock() { return null },
    sendAgentAssistant(text) { capturedPrompt = text; return 'ok' },
    cancelScopedUser() {}
  }
  class TeamView {
    webContents = new TeamContents()
    setBackgroundColor() {}
    setBounds() {}
    setVisible() {}
  }
  const { GroupAgentAssistantService } = loadModule('../src/main/group-agent-assistant.ts', {
    electron: { WebContentsView: TeamView },
    'node:crypto': { randomUUID: () => (++teamSeq).toString(16).padStart(32, '0') },
    '../shared/deepseek-question': {},
    '../shared/focus-chat': { focusInterceptorPage: (_id, p) => p },
    '../shared/group-agent-assistant': assistant,
    '../shared/platform-accounts': { supportsPlatformAccounts: () => false, DEFAULT_PLATFORM_ACCOUNT_ID: 'default' },
    '../shared/platforms': { platformById: () => fakePlatform },
    './embed': { prepareChatBrowserIdentity() {} },
    './embed-permissions': { blockPlatformWebNotifications() {} },
    './platform-accounts': {},
    './question-chat-page': {
      async questionPageCall(p, source) {
        return new Script(source).runInNewContext({ location: p.location, window: { __cmdTerminalInterceptor: bridge } })
      }
    },
    './injected/send-interceptor.js?raw': { default: '' },
    './injected/theme.js?raw': { default: '' }
  }, { Date: { now: () => now }, setInterval(fn) { teamPoll = fn; return 1 }, clearInterval() { teamPoll = undefined }, setTimeout(fn) { queueMicrotask(fn); return 1 }, clearTimeout() {} })

  const parent = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, getContentSize: () => [1440, 900], contentView: { addChildView() {}, removeChildView() {} }
  })
  const owner = new TeamContents()
  const svc = new GroupAgentAssistantService({}, 'light', next => { teamState = next })
  const { id } = svc.start(parent, owner, { groupId: 'g1', platformId: 'test', accountId: 'default', mode: 'team_design' })
  teamPoll()
  await drain()
  const serviceContext = {
    groupId: 'g1',
    groupTitle: '新项目群',
    dispatchMode: 'auto_relay',
    mode: 'team_design',
    existingAgents: [],
    teamDesign: { expectedCount: 2, availablePlatforms: [{ id: 'claude', label: 'Claude' }, { id: 'chatgpt', label: 'ChatGPT' }] },
    includeGroupContext: true
  }
  const res = await svc.send(owner, { sessionId: id, text: '构建桌面工具', context: serviceContext })
  assert.equal(res.ok, true)
  assert.match(capturedPrompt, /<team_draft>/)
  assert.match(capturedPrompt, /自动接力协作规则/)
  const marker = /【(W2T_AGENT_[a-f0-9]{32})】/.exec(capturedPrompt)[1]
  teamSnap = { ...teamSnap, hasHistory: true, userMarker: marker }
  teamPoll()
  await drain()
  now += 1500
  teamPoll()
  await drain()
  assert.equal(teamState.status, 'ready')
  const assistantMsg = teamState.messages.at(-1)
  assert.equal(assistantMsg.role, 'assistant')
  assert.equal(assistantMsg.displayText, '已为你设计 2 位协作角色：')
  assert.equal(assistantMsg.teamDraft.length, 2)
  assert.equal(assistantMsg.teamDraftTruncated, undefined)
  assert.equal(assistantMsg.teamDraft[0].name, '架构师')
  assert.equal(assistantMsg.teamDraft[0].platformId, 'claude')
  assert.equal(assistantMsg.teamDraft[1].name, '开发')
  assert.equal(assistantMsg.teamDraft[1].platformId, 'chatgpt')

  // Verify teamDraftTruncated is forwarded when >12 members are returned.
  const oversized = Array.from({ length: 14 }, (_, i) =>
    `<member name="角色${i + 1}"><role_prompt>职责${i + 1}</role_prompt></member>`
  ).join('\n')
  const origSnapshot = bridge.agentAssistantSnapshot
  bridge.agentAssistantSnapshot = async (_o, p, marker) => ({
    ...teamSnap, path: p, ...(marker && marker === teamSnap.userMarker ? { answer: `<team_draft>${oversized}</team_draft>` } : {})
  })
  const res2 = await svc.send(owner, { sessionId: id, text: '生成 14 个', context: serviceContext })
  assert.equal(res2.ok, true)
  const marker2 = /【(W2T_AGENT_[a-f0-9]{32})】/.exec(capturedPrompt)[1]
  teamSnap = { ...teamSnap, hasHistory: true, userMarker: marker2 }
  teamPoll()
  await drain()
  now += 1500
  teamPoll()
  await drain()
  const truncatedMsg = teamState.messages.at(-1)
  assert.equal(truncatedMsg.teamDraft.length, groupChat.GROUP_MAX_BATCH_ADD_AGENTS)
  assert.equal(truncatedMsg.teamDraftTruncated, true)
  bridge.agentAssistantSnapshot = origSnapshot
})

test('team_design helpers cover conjunctions, code masking, existing members, empty platforms, and slot fallbacks', () => {
  // Invalid availablePlatforms falls back cleanly to default platform IDs.
  const promptFallback = assistant.buildTeamDesignAssistantInitialPrompt('设计流程', {
    groupId: 'g1',
    groupTitle: '',
    dispatchMode: 'mention',
    mode: 'team_design',
    existingAgents: [],
    teamDesign: { expectedCount: 2, availablePlatforms: [{ id: 'unknown-site', label: 'Unknown' }] },
    includeGroupContext: true
  })
  assert.match(promptFallback, /chatgpt \| claude \| gemini \| deepseek \| aistudio/)

  // Conjunction stripping without breaking real member names ending in 和/及/与.
  assert.deepEqual(
    [...assistant.findRolePromptHandoffTargets('【交接】@开发和@测试')],
    ['开发', '测试']
  )
  assert.deepEqual(
    [...assistant.findRolePromptHandoffTargets('【交接】@开发及@审查 @部署与@监控')],
    ['开发', '审查', '部署', '监控']
  )
  assert.deepEqual(
    [...assistant.findRolePromptHandoffTargets('【交接】@总和@测试', ['总和', '测试'])],
    ['总和', '测试']
  )
  // Code blocks and inline code examples are ignored.
  const withCode = [
    '正文示例：`【交接】@假目标`',
    '```text',
    '【交接】@代码块成员',
    '```',
    '    【交接】@缩进成员',
    '真正交接：「【交接】@真目标」'
  ].join('\n')
  assert.deepEqual([...assistant.findRolePromptHandoffTargets(withCode)], ['真目标'])

  // parseTeamDraftFromReply extra branches: unclosed block, trailing invalid block, <platform> child tag, length clamp, empty member.
  assert.equal(assistant.parseTeamDraftFromReply('<team_draft><member name="A"><role_prompt>x</role_prompt>').teamDraft, null)
  const fallbackValid = [
    '<team_draft><member name="有效"><platform>deepseek</platform><role_prompt>' + '甲'.repeat(4500) + '</role_prompt></member></team_draft>',
    '<team_draft><member></member></team_draft>'
  ].join('\n')
  const parsedFallback = assistant.parseTeamDraftFromReply(fallbackValid)
  assert.equal(parsedFallback.teamDraft.length, 1)
  assert.equal(parsedFallback.teamDraft[0].name, '有效')
  assert.equal(parsedFallback.teamDraft[0].platformId, 'deepseek')
  assert.equal(parsedFallback.teamDraft[0].rolePrompt.length, groupChat.GROUP_ROLE_PROMPT_MAX)

  // validateTeamDraft accepts handoffs to existingAgents and case-insensitive targets, warns on unchecked target and >5 members.
  const mixed = assistant.validateTeamDraft([
    { key: 'a', selected: true, name: '开发', rolePrompt: '【交接】@既存成员 @qa', platformId: 'chatgpt', accountId: '1' },
    { key: 'b', selected: true, name: 'QA', rolePrompt: '【交接】@已取消', platformId: 'claude', accountId: '2' },
    { key: 'c', selected: false, name: '已取消', rolePrompt: '', platformId: 'gemini', accountId: '3' },
    { key: 'd', selected: true, name: 'M3', rolePrompt: '', platformId: 'gemini', accountId: '3' },
    { key: 'e', selected: true, name: 'M4', rolePrompt: '', platformId: 'deepseek', accountId: '4' },
    { key: 'f', selected: true, name: 'M5', rolePrompt: '', platformId: 'aistudio', accountId: '5' },
    { key: 'g', selected: true, name: 'M6', rolePrompt: '', platformId: 'chatgpt', accountId: '6' }
  ], 6, 'auto_relay', [{ id: 'e1', name: '既存成员' }])
  assert.equal(mixed.hasBlockingErrors, false)
  assert.equal(mixed.warningsByKey.a, undefined)
  assert.ok(mixed.warningsByKey.b.some(w => /@已取消/.test(w)))
  assert.ok(mixed.teamWarnings.some(w => /超过 5 位/.test(w)))

  const mentionMode = assistant.validateTeamDraft([
    { key: 'a', selected: true, name: '开发', rolePrompt: '【交接】@不存在', platformId: 'chatgpt', accountId: '1' }
  ], 1, 'mention', [])
  assert.equal(mentionMode.warningsByKey.a, undefined)

  // assignDefaultSlotsForTeam: existing occupied slot, Tier 3/4 reuse, unspecified platformId, empty map -> 'default'.
  const reused = assistant.assignDefaultSlotsForTeam(
    [{}, { platformId: 'claude' }, { platformId: 'gemini' }],
    {
      claude: [{ id: 'c1', label: 'C1', hasQuota: true }],
      chatgpt: [{ id: 'g1', label: 'G1', hasQuota: true }]
    },
    [{ platformId: 'chatgpt', accountId: 'g1' }],
    ['chatgpt', 'claude', 'gemini'],
    { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini' }
  )
  assert.deepEqual(
    reused.map(item => `${item.platformId}:${item.accountId}`),
    ['claude:c1', 'claude:c1', 'chatgpt:g1']
  )
  assert.equal(reused[0].fallbackNote, null)
  assert.equal(reused[1].fallbackNote, null)
  assert.match(reused[2].fallbackNote, /Gemini.*ChatGPT/)

  const emptyAccounts = assistant.assignDefaultSlotsForTeam([{ platformId: 'claude' }], {}, [], ['claude'])
  assert.deepEqual(emptyAccounts.map(item => `${item.platformId}:${item.accountId}`), ['claude:default'])
})

test('team_design assistant panel drops stale externalSend while unavailable, gates actions when disabled, and skips applied badge when 0 added', async () => {
  const sends = []
  let onState = () => {}
  let appliedCount = 0
  let closed = 0
  const slots = []
  let cursor = 0, effects
  const useSlot = initialize => {
    const index = cursor++
    if (!(index in slots)) slots[index] = initialize()
    return index
  }
  const useEffect = (effect, deps) => {
    const slot = slots[useSlot(() => ({}))]
    if (slot.deps && deps.every((value, i) => Object.is(value, slot.deps[i]))) return
    effects.push(() => {
      slot.cleanup?.()
      slot.deps = deps
      slot.cleanup = effect()
    })
  }
  const jsx = (type, props) => ({ type, props })
  const { default: Panel } = loadModule('../src/renderer/src/components/GroupAgentAssistantPanel.tsx', {
    react: {
      useState(initial) {
        const index = useSlot(() => typeof initial === 'function' ? initial() : initial)
        return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next }]
      },
      useRef(initial) { return slots[useSlot(() => ({ current: initial }))] },
      useCallback: callback => callback, useMemo: calculate => calculate(),
      useEffect, useLayoutEffect: useEffect
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '@shared/platforms': { CHAT_PLATFORMS: [fakePlatform], platformById: () => fakePlatform },
    '@shared/platform-accounts': { DEFAULT_PLATFORM_ACCOUNT_ID: 'default', supportsPlatformAccounts: () => false },
    '@shared/group-chat': groupChat,
    '@shared/group-agent-assistant': assistant,
    './GroupAgentAssistantPanel.css': {}
  }, {
    window: {
      api: {
        async startGroupAgentAssistant() { return { id: 's1', status: 'loading', messages: [] } },
        onGroupAgentAssistantState(listener) { onState = listener; return () => {} },
        setGroupAgentAssistantViewport() {},
        closeGroupAgentAssistant() {},
        sendGroupAgentAssistantMessage(req) { sends.push(req); return Promise.resolve({ ok: true }) }
      }
    }
  })
  const props = {
    groupId: 'g1', groupTitle: '群', groupDispatchMode: 'mention', mode: 'team_design',
    targetPlatformId: '', existingAgents: [], editingAgentId: null, currentName: '', currentRolePrompt: '',
    expectedTeamCount: 2, hasTeamDrafts: true, externalSend: null, actionsDisabled: false,
    onApplyTeamDraft: () => appliedCount,
    onClose: () => { closed++ }
  }
  const render = () => {
    cursor = 0
    effects = []
    const tree = Panel(props)
    effects.forEach(run => run())
    const elements = []
    const visit = item => {
      if (Array.isArray(item)) item.forEach(visit)
      else if (item?.props) { elements.push(item); visit(item.props.children) }
    }
    visit(tree)
    return elements
  }

  render()
  render()
  await drain()
  // Trigger externalSend while session is still loading -> must be dropped, not replayed on ready.
  props.externalSend = { id: 1, text: '过早触发的任务' }
  render()
  onState({
    id: 's1', status: 'ready', messages: [{
      id: 'm1', role: 'assistant', text: '', displayText: '方案', draft: null,
      teamDraft: [{ name: '架构师', rolePrompt: '设计', reason: '' }], teamDraftTruncated: true, createdAt: 1
    }]
  })
  render()
  await drain()
  assert.equal(sends.length, 0)
  // Truncation notice is rendered.
  assert.ok(render().some(el => String(el.props?.children ?? '').includes('超过单批上限')))
  // Returning 0 added items does not show an "已追加到左侧" badge.
  render().find(el => el.type === 'button' && el.props.children === '追加未重名角色').props.onClick()
  assert.equal(render().some(el => el.props?.children === '已追加到左侧'), false)
  // actionsDisabled disables close & apply buttons and blocks click handler.
  props.actionsDisabled = true
  const disabledNodes = render()
  assert.equal(disabledNodes.find(el => el.props?.['aria-label'] === '收起 AI 助手').props.disabled, true)
  assert.equal(disabledNodes.find(el => el.type === 'button' && el.props.children === '替换左侧方案').props.disabled, true)
  disabledNodes.find(el => el.type === 'button' && el.props.children === '替换左侧方案').props.onClick()
  assert.equal(closed, 0)
  assert.equal(render().some(el => el.props?.children === '已写入左侧方案'), false)
  // Ready session receives a fresh externalSend id.
  props.actionsDisabled = false
  props.externalSend = { id: 2, text: '正式任务' }
  render()
  await drain()
  assert.equal(sends.length, 1)
  assert.equal(sends[0].text, '正式任务')
})
