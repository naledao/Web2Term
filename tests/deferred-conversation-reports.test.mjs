// User-run only: node --test tests/deferred-conversation-reports.test.mjs
// Actual ChatGptEmbed deferral/replay methods with synthetic page, timers and handlers.
// No Electron, real page, shell, app profile or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

function embedClass(globals = {}) {
  const path = '../src/main/embed.ts'
  const ast = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true)
  const declaration = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'ChatGptEmbed')
  const names = [
    'DEFERRED_CONVERSATION_REPORT_TIMEOUT_MS',
    'MAX_DEFERRED_CONVERSATION_REPORTS',
    'isNewChatPath',
    'releaseRejectedComputerRequest',
    'clearPendingConversationReports',
    'deferConversationReport',
    'flushPendingConversationReports',
    'handlePageReport',
    'allowedPagePath',
    'conversationIdAtPath',
    'conversationIdAtUrl',
    'taskActionSource',
    'captureCurrentConversation',
    'isDotPage',
    'resetTaskPrompt',
    'startNewChatForGroup'
  ]
  const body = names.map(name => {
    const member = declaration.members.find(node => node.name?.getText(ast) === name)
    assert.ok(member, `Missing member: ${name}`)
    return member.getText(ast)
  }).join('\n')
  return new Function(...Object.keys(globals), compile(`class ChatGptEmbed { ${body} }`) + '\nreturn ChatGptEmbed')(...Object.values(globals))
}

const CONVERSATION_ID = '1' + 'A'.repeat(32)
const NEW_CHAT_URL = 'https://aistudio.google.com/prompts/new_chat'
const SAVED_CHAT_URL = `https://aistudio.google.com/prompts/${CONVERSATION_ID}`
const LIBRARY_URL = 'https://aistudio.google.com/library'
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)) }

function createHarness(options = {}) {
  let now = 1_000
  const timers = new Map()
  let nextTimerId = 1
  const scripts = []
  const events = {
    commands: [],
    projectNotes: [],
    toolPrompts: [],
    mail: [],
    scheduled: [],
    computer: [],
    conversations: [],
    completed: [],
    taskCompleted: [],
    handoffEnded: 0,
    interceptors: []
  }
  const Subject = embedClass({
    INTERCEPTOR_LOG_TAG: '[cmd-terminal] ',
    writeReplyDiagnostic: () => null,
    writePromptDiagnostic() {},
    cleanAiStudioConversationTitle: title => title,
    normalizePlatformConversationTitle: (_platformId, title) => String(title ?? '').trim(),
    isChatgptDotUrl: () => false,
    normalizeGroupTurnToken: () => undefined,
    fileReadingPlatform: id => id !== 'aistudio',
    parseReadFilesRequest: input => {
      if (!input || input.type !== 'read_files' || !Array.isArray(input.files) || input.files.length === 0) return null
      return { type: 'read_files', files: input.files, description: String(input.description ?? '') }
    },
    Date: { now: () => now },
    setTimeout(callback, delay) {
      const handle = { id: nextTimerId++, callback, delay, cleared: false, unref() {} }
      timers.set(handle.id, handle)
      return handle
    },
    clearTimeout(handle) {
      if (!handle) return
      handle.cleared = true
      timers.delete(handle.id)
    }
  })

  let currentUrl = options.url ?? NEW_CHAT_URL
  const contents = {
    id: 6,
    isDestroyed: () => false,
    getURL: () => currentUrl,
    getTitle: () => '系统操作指南',
    executeJavaScript: async code => { scripts.push(code) }
  }
  const embed = Object.assign(new Subject(), {
    platform: {
      id: options.platformId ?? 'aistudio',
      label: 'AI Studio',
      homeUrl: NEW_CHAT_URL,
      allowedOriginPattern: /^https:\/\/aistudio\.google\.com(\/|$)/i,
      conversationIdFromPath: pathname => {
        const match = /^(?:\/u\/\d+)?\/prompts\/([A-Za-z0-9_-]{33})\/?$/.exec(pathname)
        return match ? match[1] : null
      },
      conversationUrl: id => `https://aistudio.google.com/prompts/${id}`,
      ephemeralChat: { pathPattern: '^(?:/u/\\d+)?/prompts/new_chat/?$' },
      page: {
        computerUseRequests: true,
        newChatPathPattern: '^(?:/u/\\d+)?/prompts/new_chat/?$'
      }
    },
    interceptorOnDot: false,
    ephemeralConversationId: null,
    sampleEphemeralChat: options.sampleEphemeralChat ?? null,
    computerUseRecognitionEnabled: true,
    computerPageEpoch: 'epoch-1',
    taskPromptGeneration: 0,
    userSubmissions: new Set(['user:1']),
    interceptor: { enabled: true, promptInjectionEnabled: true, pendingQuestion: null, taskStartedAt: 100, taskFinishedAt: null },
    pendingConversationReports: null,
    pendingConversationReportTimer: null,
    lastCaptured: '',
    liveContents: () => contents,
    getInterceptorStatus: () => ({ ...embed.interceptor }),
    installInterceptor: async () => {},
    completeTask(error) {
      embed.resetTaskPrompt()
      if (error) embed.interceptor.taskError = error
      if (embed.interceptor.taskStartedAt !== null && embed.interceptor.taskFinishedAt === null) {
        embed.interceptor.taskFinishedAt = now
      }
      events.completed.push(error ?? '')
      embed.handlers.onInterceptor(embed.getInterceptorStatus())
    },
    handlers: {
      onCommand: value => events.commands.push(value),
      onProjectNotesRead: value => events.projectNotes.push(value),
      onToolPromptRead: value => events.toolPrompts.push(value),
      onMailNotification: value => events.mail.push(value),
      onScheduledTask: value => events.scheduled.push(value),
      onComputerRequest: value => {
        events.computer.push(value)
        return options.acceptComputer ?? true
      },
      onTaskCompleted: (messageId, source) => {
        events.taskCompleted.push({ messageId, source })
        return options.acceptTaskCompleted ?? true
      },
      shouldEndGroupHandoffTask: messageId => options.shouldEndGroupHandoffTask?.(messageId) ?? false,
      onGroupHandoffTaskEnded: () => { events.handoffEnded++ },
      onConversation: value => events.conversations.push(value),
      onInterceptor: value => events.interceptors.push(value)
    }
  })

  return {
    embed,
    contents,
    events,
    scripts,
    timers,
    setUrl(url) { currentUrl = url },
    advance(ms) { now += ms },
    fireTimers() {
      for (const handle of [...timers.values()]) {
        timers.delete(handle.id)
        if (!handle.cleared) handle.callback()
      }
    },
    report(payload) {
      embed.handlePageReport('[cmd-terminal] ' + JSON.stringify(payload))
    }
  }
}

test('group new-chat reset waits for navigation and rejects a failed or redirected load', async () => {
  const h = createHarness({ url: SAVED_CHAT_URL })
  let publishCount = 0
  h.embed.platformHomeUrl = () => NEW_CHAT_URL
  h.embed.publishState = () => { publishCount++ }
  h.contents.loadURL = async () => { throw new Error('fake load failure') }
  assert.equal(await h.embed.startNewChatForGroup(), false)
  assert.equal(publishCount, 0)

  h.contents.loadURL = async () => { h.setUrl(LIBRARY_URL) }
  assert.equal(await h.embed.startNewChatForGroup(), false)
  assert.equal(publishCount, 0)

  let finishLoad
  h.contents.loadURL = url => new Promise(resolve => {
    finishLoad = () => { h.setUrl(url); resolve() }
  })
  const result = h.embed.startNewChatForGroup()
  await Promise.resolve()
  assert.equal(publishCount, 0)
  finishLoad()
  assert.equal(await result, true)
  assert.equal(publishCount, 1)
})

function basePayload(event, overrides = {}) {
  return {
    event,
    messageId: 'turn-1',
    rawJson: JSON.stringify({ type: 'read_project_notes', version: 'abc' }),
    live: true,
    taskPromptGeneration: 0,
    computerPageEpoch: 'epoch-1',
    sourceSubmissionId: 'user:1',
    pagePath: '/prompts/new_chat',
    ...overrides
  }
}

test('defers early new-chat project-notes/tool/mail/scheduled reports and replays them once saved', () => {
  const h = createHarness()
  h.report(basePayload('project-notes-read'))
  h.report(basePayload('tool-prompt-read', { messageId: 'turn-2', rawJson: JSON.stringify({ type: 'read_tool_prompt', tools: ['read_files'] }) }))
  h.report(basePayload('mail-notification', { messageId: 'turn-3', rawJson: JSON.stringify({ type: 'send_email' }) }))
  h.report(basePayload('scheduled-task', { messageId: 'turn-4', rawJson: JSON.stringify({ type: 'scheduled_task' }) }))
  assert.equal(h.events.projectNotes.length, 0)
  assert.equal(h.events.toolPrompts.length, 0)
  assert.equal(h.events.mail.length, 0)
  assert.equal(h.events.scheduled.length, 0)
  assert.equal(h.timers.size, 1)

  h.setUrl(SAVED_CHAT_URL + '?save')
  h.embed.captureCurrentConversation()
  assert.equal(h.events.conversations.length, 1)
  assert.equal(h.events.projectNotes.length, 1)
  assert.equal(h.events.projectNotes[0].conversationId, CONVERSATION_ID)
  assert.equal(h.events.toolPrompts[0].conversationId, CONVERSATION_ID)
  assert.equal(h.events.mail[0].conversationId, CONVERSATION_ID)
  assert.equal(h.events.scheduled[0].conversationId, CONVERSATION_ID)
  assert.equal(h.timers.size, 0)

  h.embed.flushPendingConversationReports()
  assert.equal(h.events.projectNotes.length, 1)
})

test('does not prematurely release a deferred computer-request and releases it if rejected or expired', () => {
  const accepted = createHarness({ acceptComputer: true })
  accepted.report(basePayload('computer-request', {
    messageId: 'computer:1',
    rawJson: JSON.stringify({ type: 'computer' }),
    computerOutcome: 'candidate',
    computerIssue: null
  }))
  assert.equal(accepted.scripts.length, 0)
  accepted.setUrl(SAVED_CHAT_URL)
  accepted.embed.captureCurrentConversation()
  assert.equal(accepted.events.computer.length, 1)
  assert.equal(accepted.events.computer[0].pagePath, `/prompts/${CONVERSATION_ID}`)
  assert.equal(accepted.scripts.length, 0)

  const rejected = createHarness({ acceptComputer: false })
  rejected.report(basePayload('computer-request', {
    messageId: 'computer:2',
    rawJson: JSON.stringify({ type: 'computer' }),
    computerOutcome: 'candidate',
    computerIssue: null
  }))
  assert.equal(rejected.scripts.length, 0)
  rejected.setUrl(SAVED_CHAT_URL)
  rejected.embed.captureCurrentConversation()
  assert.equal(rejected.events.computer.length, 1)
  assert.equal(rejected.scripts.length, 1)
  assert.match(rejected.scripts[0], /releaseRejectedComputer\("computer:2"\)/)

  const expired = createHarness()
  expired.report(basePayload('computer-request', {
    messageId: 'computer:3',
    rawJson: JSON.stringify({ type: 'computer' }),
    computerOutcome: 'candidate',
    computerIssue: null
  }))
  expired.advance(60_000)
  expired.fireTimers()
  assert.equal(expired.events.computer.length, 0)
  assert.equal(expired.scripts.length, 1)
  assert.match(expired.scripts[0], /releaseRejectedComputer\("computer:3"\)/)
  assert.equal(expired.events.completed.length, 1)
})

test('drops deferred reports when leaving new chat, changing epoch/generation, or timing out', () => {
  const left = createHarness()
  left.report(basePayload('project-notes-read'))
  left.setUrl(LIBRARY_URL)
  left.embed.flushPendingConversationReports()
  left.setUrl(SAVED_CHAT_URL)
  left.embed.captureCurrentConversation()
  assert.equal(left.events.projectNotes.length, 0)
  assert.equal(left.timers.size, 0)

  const rotated = createHarness()
  rotated.report(basePayload('project-notes-read'))
  rotated.embed.computerPageEpoch = 'epoch-2'
  rotated.setUrl(SAVED_CHAT_URL)
  rotated.embed.captureCurrentConversation()
  assert.equal(rotated.events.projectNotes.length, 0)

  const reset = createHarness()
  reset.report(basePayload('project-notes-read'))
  reset.embed.resetTaskPrompt()
  reset.setUrl(SAVED_CHAT_URL)
  reset.embed.captureCurrentConversation()
  assert.equal(reset.events.projectNotes.length, 0)

  const nonNewChat = createHarness({ url: LIBRARY_URL })
  nonNewChat.report(basePayload('project-notes-read', { pagePath: '/library' }))
  assert.equal(nonNewChat.timers.size, 0)
  assert.equal(nonNewChat.events.projectNotes.length, 0)
})

test('replays when the URL switches from new_chat to a saved prompt while sampleEphemeralChat runs', async () => {
  let h
  h = createHarness({
    sampleEphemeralChat: async () => {
      h.setUrl(SAVED_CHAT_URL)
    }
  })
  h.report(basePayload('project-notes-read'))
  await settle()
  assert.equal(h.events.projectNotes.length, 1)
  assert.equal(h.events.projectNotes[0].conversationId, CONVERSATION_ID)
})

test('defers early new-chat task-finished with sourceSubmissionId until conversation id resolves', () => {
  const h = createHarness()
  h.report({
    event: 'task-finished',
    messageId: 'turn-done-1',
    live: true,
    completed: true,
    taskPromptGeneration: 0,
    computerPageEpoch: 'epoch-1',
    sourceSubmissionId: 'user:group:1',
    pagePath: '/prompts/new_chat'
  })
  assert.equal(h.events.taskCompleted.length, 0)
  assert.equal(h.events.completed.length, 0)
  assert.equal(h.embed.taskPromptGeneration, 0)
  assert.equal(h.embed.interceptor.taskFinishedAt, null)
  assert.equal(h.timers.size, 1)

  h.setUrl(SAVED_CHAT_URL)
  h.embed.captureCurrentConversation()
  assert.equal(h.events.taskCompleted.length, 1)
  assert.equal(h.events.taskCompleted[0].messageId, 'turn-done-1')
  assert.deepEqual(h.events.taskCompleted[0].source, {
    sourceSubmissionId: 'user:group:1',
    taskPromptGeneration: 0,
    pagePath: `/prompts/${CONVERSATION_ID}`
  })
  assert.equal(h.events.completed.length, 1)
  assert.equal(h.embed.taskPromptGeneration, 1)
  assert.equal(h.embed.interceptor.taskFinishedAt, 1_000)
  assert.equal(h.timers.size, 0)
})

test('does not defer task-finished without sourceSubmissionId, and times out stalled new-chat task-finished', () => {
  const missing = createHarness()
  missing.report({
    event: 'task-finished',
    messageId: 'turn-no-source',
    live: true,
    completed: true,
    taskPromptGeneration: 0,
    computerPageEpoch: 'epoch-1',
    pagePath: '/prompts/new_chat'
  })
  assert.equal(missing.timers.size, 0)
  assert.equal(missing.events.taskCompleted.length, 0)
  assert.equal(missing.embed.taskPromptGeneration, 1)
  assert.equal(missing.embed.interceptor.taskFinishedAt, null)

  const expired = createHarness()
  expired.report({
    event: 'task-finished',
    messageId: 'turn-timeout',
    live: true,
    completed: true,
    taskPromptGeneration: 0,
    computerPageEpoch: 'epoch-1',
    sourceSubmissionId: 'user:1',
    pagePath: '/prompts/new_chat'
  })
  assert.equal(expired.timers.size, 1)
  expired.advance(60_000)
  expired.fireTimers()
  assert.equal(expired.events.taskCompleted.length, 0)
  assert.equal(expired.events.completed.length, 1)
  assert.equal(expired.embed.interceptor.taskFinishedAt, 61_000)
})

test('finishes a new-chat group handoff reply immediately even when completed is true', () => {
  let handoffId = 'turn-handoff-1'
  const h = createHarness({
    shouldEndGroupHandoffTask: messageId => {
      if (messageId !== handoffId) return false
      handoffId = null
      return true
    }
  })
  h.report({
    event: 'task-finished',
    messageId: 'turn-handoff-1',
    live: true,
    completed: true,
    taskPromptGeneration: 0,
    computerPageEpoch: 'epoch-1',
    sourceSubmissionId: 'user:group:1',
    pagePath: '/prompts/new_chat'
  })
  assert.equal(h.timers.size, 0)
  assert.equal(h.events.handoffEnded, 1)
  assert.equal(h.events.taskCompleted.length, 0)
  assert.equal(h.events.completed.length, 1)
  assert.equal(h.embed.taskPromptGeneration, 1)
  assert.equal(h.embed.interceptor.taskFinishedAt, 1_000)
  assert.deepEqual(h.scripts, ['window.__cmdTerminalInterceptor?.finishIdleTask?.(0) ?? false'])
})

test('defers early new-chat command with sourceSubmissionId and replays it once saved', () => {
  const h = createHarness()
  h.report({
    event: 'command',
    messageId: 'turn-cmd-1',
    command: 'Write-Output ok',
    description: '检查环境',
    timeoutSeconds: 30,
    rawJson: JSON.stringify({ command: 'Write-Output ok', description: '检查环境', timeout_seconds: 30 }),
    live: true,
    taskPromptGeneration: 0,
    computerPageEpoch: 'epoch-1',
    sourceSubmissionId: 'user:1',
    pagePath: '/prompts/new_chat'
  })
  assert.equal(h.events.commands.length, 0)
  assert.equal(h.timers.size, 1)

  h.setUrl(SAVED_CHAT_URL + '?save')
  h.embed.captureCurrentConversation()
  assert.equal(h.events.commands.length, 1)
  assert.equal(h.events.commands[0].messageId, 'turn-cmd-1')
  assert.equal(h.events.commands[0].command, 'Write-Output ok')
  assert.equal(h.events.commands[0].description, '检查环境')
  assert.equal(h.events.commands[0].timeoutSeconds, 30)
  assert.equal(h.events.commands[0].live, true)
  assert.deepEqual(h.events.commands[0].taskSource, {
    sourceSubmissionId: 'user:1',
    taskPromptGeneration: 0,
    pagePath: `/prompts/${CONVERSATION_ID}`
  })
  assert.equal(h.timers.size, 0)

  h.embed.flushPendingConversationReports()
  assert.equal(h.events.commands.length, 1)
})

test('defers early new-chat command while sampleEphemeralChat leaves the URL on new_chat', async () => {
  const h = createHarness({ sampleEphemeralChat: async () => {} })
  h.report({
    event: 'command',
    messageId: 'turn-cmd-sample',
    command: 'Get-Location',
    description: '查看目录',
    timeoutSeconds: 15,
    live: true,
    taskPromptGeneration: 0,
    computerPageEpoch: 'epoch-1',
    sourceSubmissionId: 'user:1',
    pagePath: '/prompts/new_chat'
  })
  await settle()
  assert.equal(h.events.commands.length, 0)
  assert.equal(h.timers.size, 1)

  h.setUrl(SAVED_CHAT_URL)
  h.embed.captureCurrentConversation()
  assert.equal(h.events.commands.length, 1)
  assert.equal(h.events.commands[0].messageId, 'turn-cmd-sample')
  assert.equal(h.events.commands[0].taskSource.pagePath, `/prompts/${CONVERSATION_ID}`)
  assert.equal(h.timers.size, 0)
})

test('defers early new-chat read-files only on file-reading platforms and skips invalid commands', () => {
  const supported = createHarness({ platformId: 'gemini' })
  supported.report({
    event: 'read-files',
    messageId: 'turn-files-1',
    files: [{ path: 'C:\\demo.txt' }],
    description: '读取文件',
    live: true,
    taskPromptGeneration: 0,
    computerPageEpoch: 'epoch-1',
    sourceSubmissionId: 'user:1',
    pagePath: '/prompts/new_chat'
  })
  assert.equal(supported.events.commands.length, 0)
  assert.equal(supported.timers.size, 1)
  supported.setUrl(SAVED_CHAT_URL)
  supported.embed.captureCurrentConversation()
  assert.equal(supported.events.commands.length, 1)
  assert.equal(supported.events.commands[0].type, 'read_files')
  assert.deepEqual(supported.events.commands[0].taskSource, {
    sourceSubmissionId: 'user:1',
    taskPromptGeneration: 0,
    pagePath: `/prompts/${CONVERSATION_ID}`
  })
  assert.equal(supported.timers.size, 0)

  const unsupported = createHarness({ platformId: 'aistudio' })
  unsupported.report({
    event: 'read-files',
    messageId: 'turn-files-2',
    files: [{ path: 'C:\\demo.txt' }],
    description: '读取文件',
    live: true,
    taskPromptGeneration: 0,
    computerPageEpoch: 'epoch-1',
    sourceSubmissionId: 'user:1',
    pagePath: '/prompts/new_chat'
  })
  assert.equal(unsupported.timers.size, 0)
  assert.equal(unsupported.events.commands.length, 0)

  const cases = [
    { name: 'non-live', patch: { live: false } },
    { name: 'missing-epoch', patch: { computerPageEpoch: undefined } },
    { name: 'wrong-epoch', patch: { computerPageEpoch: 'epoch-2' } },
    { name: 'wrong-generation', patch: { taskPromptGeneration: 1 } },
    { name: 'wrong-path', patch: { pagePath: '/library' } },
    { name: 'invalid-source', patch: { sourceSubmissionId: 'forged' } },
    { name: 'blank-message-id', patch: { messageId: '   ' } },
    { name: 'non-string-command', patch: { command: 123 } },
    { name: 'recognition-off', patch: {}, setup: h => { h.embed.computerUseRecognitionEnabled = false } },
    { name: 'not-new-chat', patch: { pagePath: '/library' }, url: LIBRARY_URL }
  ]
  for (const item of cases) {
    const h = createHarness(item.url ? { url: item.url } : {})
    item.setup?.(h)
    h.report({
      event: 'command',
      messageId: 'turn-bad',
      command: 'echo hi',
      description: '',
      timeoutSeconds: 10,
      live: true,
      taskPromptGeneration: 0,
      computerPageEpoch: 'epoch-1',
      sourceSubmissionId: 'user:1',
      pagePath: '/prompts/new_chat',
      ...item.patch
    })
    assert.equal(h.timers.size, 0, item.name)
    assert.equal(h.events.commands.length, 0, item.name)
  }

  const replayed = createHarness()
  replayed.embed.handlePageReport('[cmd-terminal] ' + JSON.stringify({
    event: 'command',
    messageId: 'turn-replayed-unresolved',
    command: 'echo hi',
    description: '',
    timeoutSeconds: 10,
    live: true,
    taskPromptGeneration: 0,
    computerPageEpoch: 'epoch-1',
    sourceSubmissionId: 'user:1',
    pagePath: '/prompts/new_chat'
  }), true, '/prompts/new_chat')
  assert.equal(replayed.timers.size, 0)
  assert.equal(replayed.events.commands.length, 0)
})

function loadSendPageFiles(globals = {}, questionRoutes = {}) {
  const logs = []
  const exports = {}
  const source = readFileSync(new URL('../src/main/page-files.ts', import.meta.url), 'utf8')
  const deps = {
    electron: { BrowserWindow: { getFocusedWindow: () => null } },
    'node:fs': {
      mkdirSync() {},
      appendFileSync(_path, line) { logs.push(JSON.parse(line.slice(line.indexOf('{')))) }
    },
    'node:os': { tmpdir: () => 'C:\\temp' },
    'node:path': { join: (...parts) => parts.join('\\') },
    '../shared/deepseek-question': { isQuestionChatHome: () => false, selectionQuestionConversation: () => null, ...questionRoutes },
    '../shared/platforms': { isEphemeralConversation: () => false, platformById: () => undefined }
  }
  const names = Object.keys(globals)
  new Function('exports', 'require', ...names, compile(source))(exports, name => {
    assert.ok(Object.hasOwn(deps, name), `Unexpected dependency: ${name}`)
    return deps[name]
  }, ...names.map(name => globals[name]))
  return { sendPageFiles: exports.sendPageFiles, logs }
}

function pageFilesFixture({ initialUrl, afterBeginUrl, projectNotes, ownerCurrentAfterBegin = true }) {
  let url = initialUrl
  let ownerCurrent = true
  const listeners = new Map()
  const contents = {
    isDestroyed: () => false,
    getURL: () => url,
    debugger: {
      isAttached: () => false,
      attach() {},
      detach() {},
      on(event, fn) { listeners.set(event, fn) },
      removeListener(event) { listeners.delete(event) },
      sendCommand: async method => {
        if (method === 'Network.enable') {
          if (afterBeginUrl) url = afterBeginUrl
          ownerCurrent = ownerCurrentAfterBegin
        }
        return {}
      }
    },
    executeJavaScript: async code => {
      if (code.includes('beginProjectNotesSend') || code.includes('beginFileSend')) return 'ok'
      if (code.includes('refreshFileInput')) return false
      if (code.includes('releaseFileSend')) return true
      return null
    }
  }
  const attachments = [{ fileName: 'project-notes.md', mimeType: 'text/markdown', sizeBytes: 12 }]
  return {
    contents,
    attachments,
    isCurrent: () => ownerCurrent,
    options: projectNotes ? { projectNotes: { path: `/prompts/${CONVERSATION_ID}`, epoch: 'epoch-1', generation: 0 }, caption: 'notes' } : {}
  }
}

test('sendPageFiles keeps AI Studio uploads alive when ?save is removed mid-upload and rejects real changes', async () => {
  const { sendPageFiles, logs } = loadSendPageFiles()
  const controller = new AbortController()
  const savedWithQuery = `${SAVED_CHAT_URL}?save`

  const projectNoteOk = pageFilesFixture({ initialUrl: savedWithQuery, afterBeginUrl: SAVED_CHAT_URL, projectNotes: true })
  assert.equal(await sendPageFiles(projectNoteOk.contents, 'aistudio', projectNoteOk.attachments, 'tok-1',
    projectNoteOk.isCurrent, controller.signal, projectNoteOk.options), 'upload-failed')
  assert.equal(logs.findLast(entry => entry.event === 'finish')?.reason, 'file-input-refresh-failed')

  const normalSaveOk = pageFilesFixture({ initialUrl: savedWithQuery, afterBeginUrl: SAVED_CHAT_URL, projectNotes: false })
  assert.equal(await sendPageFiles(normalSaveOk.contents, 'aistudio', normalSaveOk.attachments, 'tok-2',
    normalSaveOk.isCurrent, controller.signal, normalSaveOk.options), 'upload-failed')
  assert.equal(logs.findLast(entry => entry.event === 'finish')?.reason, 'file-input-refresh-failed')

  const otherQuery = pageFilesFixture({ initialUrl: `${SAVED_CHAT_URL}?project=1`, afterBeginUrl: `${SAVED_CHAT_URL}?project=2`, projectNotes: false })
  assert.equal(await sendPageFiles(otherQuery.contents, 'aistudio', otherQuery.attachments, 'tok-3',
    otherQuery.isCurrent, controller.signal, otherQuery.options), 'cancelled')
  const queryDiag = logs.findLast(entry => entry.event === 'finish')
  assert.equal(queryDiag?.reason, 'context-changed')
  assert.equal(queryDiag?.ownerCurrent, true)
  assert.equal(queryDiag?.aborted, false)
  assert.equal(queryDiag?.urlMatches, false)
  assert.equal(queryDiag?.route, 'query-changed')
  assert.equal(queryDiag?.sameOrigin, true)

  const otherPath = pageFilesFixture({ initialUrl: savedWithQuery, afterBeginUrl: LIBRARY_URL, projectNotes: true })
  assert.equal(await sendPageFiles(otherPath.contents, 'aistudio', otherPath.attachments, 'tok-4',
    otherPath.isCurrent, controller.signal, otherPath.options), 'cancelled')
  const pathDiag = logs.findLast(entry => entry.event === 'finish')
  assert.equal(pathDiag?.route, 'changed')
  assert.equal(pathDiag?.urlMatches, false)
  assert.equal('url' in pathDiag, false)
})

test('the first group attachment waits for its receipt after a new conversation binds', async () => {
  const home = 'https://chat.deepseek.com/'
  const conversation = home + 'a/chat/s/new-chat'
  for (const changeToOtherConversation of [false, true]) {
    let now = 1_000, url = home, confirmations = 0
    const { sendPageFiles, logs } = loadSendPageFiles({
      Date: class extends Date { static now() { return now } },
      setTimeout(fn, ms) {
        if (ms <= 250) { now += ms; queueMicrotask(fn) }
      },
      clearTimeout() {}
    }, {
      isQuestionChatHome: (_platform, target) => target === home,
      selectionQuestionConversation: (_platform, target) => target.startsWith(home + 'a/chat/s/') ? { id: target.split('/').at(-1) } : null
    })
    const contents = {
      getURL: () => url,
      isDestroyed: () => false,
      debugger: {
        isAttached: () => false, attach() {}, on() {}, removeListener() {},
        sendCommand: async method => method === 'DOM.getDocument' ? { root: { nodeId: 1 } } : { nodeId: 2 }
      },
      executeJavaScript: async code => {
        if (code.includes('beginFocusFileSend')) return 'ok'
        if (code.includes('submitFileSend')) url = conversation
        if (code.includes('fileSendStatus')) {
          if (url === home) return { status: 'ready', namesSeen: true }
          if (++confirmations === 1) {
            if (changeToOtherConversation) url = home + 'a/chat/s/other-chat'
            return { status: 'confirming' }
          }
          return { status: 'sent' }
        }
        return true
      }
    }
    const files = [{ path: '/tmp/context.md', fileName: 'context.md', mimeType: 'text/markdown', sizeBytes: 10 }]
    const result = await sendPageFiles(contents, 'deepseek', files, 'first-group-send', () => url === home,
      new AbortController().signal, { userText: '群聊消息', group: true, allowNewConversation: true, confirmationCurrent: () => true })
    assert.equal(result, changeToOtherConversation ? 'unknown' : 'ok')
    assert.equal(confirmations, changeToOtherConversation ? 1 : 2)
    assert.equal(logs.findLast(entry => entry.event === 'finish')?.reason,
      changeToOtherConversation ? 'page-changed-after-submit' : 'message-confirmed')
  }
})

test('sendPageFiles waits out a brief Claude /new bounce after accepting the new conversation', async () => {
  for (const mode of ['bounce-back', 'stay-home', 'other-chat']) {
    let now = 1_000_000
    const home = 'https://claude.ai/new'
    const chatA = 'https://claude.ai/chat/109efdbb-03f1-3a06-8076-ca96cb397b66'
    const chatB = 'https://claude.ai/chat/209efdbb-03f1-3a06-8076-ca96cb397b66'
    let url = home
    let confirmations = 0
    const { sendPageFiles, logs } = loadSendPageFiles({
      Date: class extends Date { static now() { return now } },
      setTimeout(fn, ms) {
        if (ms <= 250) { now += ms; queueMicrotask(fn) }
      },
      clearTimeout() {}
    }, {
      isQuestionChatHome: (_platform, target) => target === home,
      selectionQuestionConversation: (_platform, target) => target.startsWith('https://claude.ai/chat/') ? { id: target.split('/').at(-1) } : null
    })
    const contents = {
      getURL: () => url,
      isDestroyed: () => false,
      debugger: {
        isAttached: () => false, attach() {}, on() {}, removeListener() {},
        sendCommand: async method => method === 'DOM.getDocument' ? { root: { nodeId: 1 } } : { nodeId: 2 }
      },
      executeJavaScript: async code => {
        if (code.includes('beginFocusFileSend')) return 'ok'
        if (code.includes('submitFileSend')) url = chatA
        if (code.includes('fileSendStatus')) {
          if (url === home && confirmations === 0) return { status: 'ready', namesSeen: true }
          confirmations += 1
          if (confirmations === 1) {
            url = mode === 'other-chat' ? chatB : home
            return { status: 'confirming', newTurnSeen: true, turnFilesSeen: true, captionSeen: true, draftCleared: false }
          }
          if (mode === 'bounce-back' && confirmations === 2) {
            url = chatA
            return { status: 'confirming', newTurnSeen: true, turnFilesSeen: true, captionSeen: true, draftCleared: false }
          }
          if (mode === 'stay-home') {
            now += 1600
            return { status: 'sent' }
          }
          return { status: 'sent' }
        }
        return true
      }
    }
    const files = [{ path: '/tmp/group-context-4-6.md', fileName: 'group-context-4-6.md', mimeType: 'text/markdown', sizeBytes: 542 }]
    const result = await sendPageFiles(contents, 'claude', files, 'claude-bounce-' + mode, () => url === home,
      new AbortController().signal, { userText: '群聊消息', group: true, allowNewConversation: true, confirmationCurrent: () => true })
    assert.equal(result, mode === 'bounce-back' ? 'ok' : 'unknown', mode)
    assert.equal(logs.findLast(entry => entry.event === 'finish')?.reason,
      mode === 'bounce-back' ? 'message-confirmed' : 'page-changed-after-submit', mode)
  }
})

test('sendPageFiles waits beyond 120s for slow uploads, handles ready at the deadline, and times out at 300s', async () => {
  async function runUploadAt(readyAtMs, jumpToDeadlineOnReadyCheck = false) {
    let now = 1_000_000
    const start = now
    const fakeDate = class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])) }
      static now() { return now }
    }
    const fakeSetTimeout = (fn, ms = 0) => {
      if (ms === 5000) return { unref() {} }
      now += ms
      queueMicrotask(fn)
      return { unref() {} }
    }
    const fakeClearTimeout = () => {}
    const { sendPageFiles, logs } = loadSendPageFiles({
      Date: fakeDate,
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout
    })
    let submitted = false
    const contents = {
      isDestroyed: () => false,
      getURL: () => SAVED_CHAT_URL,
      debugger: {
        isAttached: () => false,
        attach() {},
        detach() {},
        on() {},
        removeListener() {},
        sendCommand: async method => method === 'DOM.getDocument' ? { root: { nodeId: 1 } }
          : method === 'DOM.querySelector' ? { nodeId: 2 } : {}
      },
      executeJavaScript: async code => {
        if (code.includes('beginFileSend')) return 'ok'
        if (code.includes('refreshFileInput')) return true
        if (code.includes('fileSelectionApplied')) return true
        if (code.includes('fileSendStatus')) {
          if (submitted) return { status: 'sent' }
          const elapsed = now - start
          if (elapsed >= readyAtMs) {
            if (jumpToDeadlineOnReadyCheck && elapsed >= readyAtMs + 1000) now = start + 300_000
            return { status: 'ready', namesSeen: true }
          }
          return { status: 'uploading', namesSeen: false }
        }
        if (code.includes('attachmentDiagnostics')) return {}
        if (code.includes('prepareFileSendCaption')) return true
        if (code.includes('submitFileSend')) { submitted = true; return true }
        if (code.includes('releaseFileSend')) return true
        return null
      }
    }
    const attachments = [{ path: '/tmp/large.bin', fileName: 'large.bin', mimeType: 'application/octet-stream', sizeBytes: 1024 }]
    const outcome = await sendPageFiles(contents, 'chatgpt', attachments, 'tok-slow', () => true, new AbortController().signal)
    return { outcome, finish: logs.findLast(entry => entry.event === 'finish'), elapsedMs: now - start }
  }

  const slowOk = await runUploadAt(180_000)
  assert.equal(slowOk.outcome, 'ok')
  assert.equal(slowOk.finish?.reason, 'message-confirmed')
  assert.ok(slowOk.elapsedMs >= 181_000)

  const boundaryOk = await runUploadAt(298_500, true)
  assert.equal(boundaryOk.outcome, 'ok')
  assert.equal(boundaryOk.finish?.reason, 'message-confirmed')

  const timedOut = await runUploadAt(305_000)
  assert.equal(timedOut.outcome, 'upload-failed')
  assert.equal(timedOut.finish?.reason, 'upload-ready-timeout')
  assert.ok(timedOut.elapsedMs >= 300_000 && timedOut.elapsedMs < 305_000)
})
