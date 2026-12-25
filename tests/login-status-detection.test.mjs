// Isolated offline regression tests for login/auth URL classification, precise busy/no-composer
// reporting in send-interceptor.js (especially DeepSeek /sign_in), and GroupManager login status.
// No Electron, browser session, user database, shell, or network.
// Run: node --experimental-sqlite --test tests/login-status-detection.test.mjs
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import ts from 'typescript'

const moduleCache = new Map()
function loadTs(relativePath, deps = {}) {
  const filePath = relativePath.startsWith('.')
    ? fileURLToPath(new URL(relativePath, import.meta.url))
    : relativePath
  if (Object.keys(deps).length === 0 && moduleCache.has(filePath)) return moduleCache.get(filePath)
  const source = readFileSync(filePath, 'utf8')
  const exports = {}
  const module = { exports }
  if (Object.keys(deps).length === 0) moduleCache.set(filePath, exports)
  new Script(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText, { filename: filePath }).runInNewContext({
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
    Promise,
    AbortController,
    AbortSignal,
    RegExp,
    Buffer,
    URL,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    structuredClone,
    process: { platform: 'win32', env: {} },
    require(name) {
      if (Object.hasOwn(deps, name)) return deps[name]
      if (name === 'node:crypto') return { createHash, randomUUID }
      if (name === 'node:fs') return { mkdirSync, rmSync, writeFileSync }
      if (name === 'node:os') return os
      if (name === 'node:path') return path
      if (name.startsWith('.')) {
        const candidate = path.resolve(path.dirname(filePath), name + '.ts')
        if (existsSync(candidate)) return loadTs(candidate, deps)
      }
      throw new Error(`Unexpected require(${name}) in ${filePath}`)
    }
  })
  return module.exports
}

const platforms = loadTs('../src/shared/platforms.ts')
const types = loadTs('../src/shared/types.ts')
const groupChat = loadTs('../src/shared/group-chat.ts')
const groupRoleSync = loadTs('../src/shared/group-role-sync.ts')
const platformAccounts = loadTs('../src/shared/platform-accounts.ts')
const coordinators = loadTs('../src/main/group-coordinators.ts')
const groupStoreMod = loadTs('../src/main/group-store.ts', { '../shared/group-chat': groupChat })
const groupManagerMod = loadTs('../src/main/group-manager.ts', {
  '../shared/group-chat': groupChat,
  '../shared/group-role-sync': groupRoleSync,
  '../shared/platform-accounts': platformAccounts,
  './group-store': groupStoreMod
})

const {
  CHATGPT_PLATFORM,
  CLAUDE_PLATFORM,
  DEEPSEEK_PAGE,
  DEEPSEEK_PLATFORM,
  GEMINI_PLATFORM,
  AISTUDIO_PLATFORM,
  classifyPageAuthUrl,
  isAuthPagePath
} = platforms
const { formatLoginRequiredSummary } = types
const { AccountSendCoordinator, ResourceLeaseCoordinator } = coordinators
const { GroupStore } = groupStoreMod
const { GroupManager } = groupManagerMod
const interceptorSource = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')

test('classifyPageAuthUrl detects login/auth routes across platforms and leaves normal chat URLs alone', () => {
  // DeepSeek /sign_in (underscore form)
  assert.equal(isAuthPagePath('/sign_in'), true)
  assert.equal(isAuthPagePath('/sign-in'), true)
  assert.equal(isAuthPagePath('/log-in'), true)
  assert.equal(isAuthPagePath('/login'), true)
  assert.deepEqual(
    structuredClone(classifyPageAuthUrl('https://chat.deepseek.com/sign_in', DEEPSEEK_PLATFORM.homeUrl)),
    { kind: 'login-required', host: 'chat.deepseek.com', path: '/sign_in' }
  )
  assert.equal(classifyPageAuthUrl('https://chat.deepseek.com/', DEEPSEEK_PLATFORM.homeUrl), null)
  assert.equal(classifyPageAuthUrl('https://chat.deepseek.com/a/chat/s/12345', DEEPSEEK_PLATFORM.homeUrl), null)

  // Claude /login and reauth=1
  assert.deepEqual(
    structuredClone(classifyPageAuthUrl('https://claude.ai/login?from=logout&reauth=1', CLAUDE_PLATFORM.homeUrl)),
    { kind: 'login-required', host: 'claude.ai', path: '/login' }
  )
  assert.equal(classifyPageAuthUrl('https://claude.ai/new', CLAUDE_PLATFORM.homeUrl), null)
  assert.equal(classifyPageAuthUrl('https://claude.ai/chat/fa4e73a6-92b9-4b7b-832c-2de7b09e48bd', CLAUDE_PLATFORM.homeUrl), null)

  // ChatGPT external auth host & same-origin auth path
  assert.deepEqual(
    structuredClone(classifyPageAuthUrl('https://auth.openai.com/log-in', CHATGPT_PLATFORM.homeUrl)),
    { kind: 'login-required', host: 'auth.openai.com', path: '/log-in' }
  )
  assert.deepEqual(
    structuredClone(classifyPageAuthUrl('https://chatgpt.com/auth/login', CHATGPT_PLATFORM.homeUrl)),
    { kind: 'login-required', host: 'chatgpt.com', path: '/auth/login' }
  )
  assert.equal(classifyPageAuthUrl('https://chatgpt.com/c/abc-123', CHATGPT_PLATFORM.homeUrl), null)
  assert.equal(classifyPageAuthUrl('https://chatgpt.com/codex', CHATGPT_PLATFORM.homeUrl), null)

  // Gemini & AI Studio Google auth redirect
  assert.deepEqual(
    structuredClone(classifyPageAuthUrl('https://accounts.google.com/v3/signin/identifier', GEMINI_PLATFORM.homeUrl)),
    { kind: 'login-required', host: 'accounts.google.com', path: '/v3/signin/identifier' }
  )
  assert.deepEqual(
    structuredClone(classifyPageAuthUrl('https://accounts.google.com/ServiceLogin', AISTUDIO_PLATFORM.homeUrl)),
    { kind: 'login-required', host: 'accounts.google.com', path: '/ServiceLogin' }
  )
  assert.equal(classifyPageAuthUrl('https://gemini.google.com/app', GEMINI_PLATFORM.homeUrl), null)
  assert.equal(classifyPageAuthUrl('https://aistudio.google.com/prompts/new_chat', AISTUDIO_PLATFORM.homeUrl), null)

  // Non-auth off-origin host vs blank
  assert.deepEqual(
    structuredClone(classifyPageAuthUrl('https://example.com/landing', DEEPSEEK_PLATFORM.homeUrl)),
    { kind: 'off-origin', host: 'example.com', path: '/landing' }
  )
  assert.equal(classifyPageAuthUrl('about:blank', DEEPSEEK_PLATFORM.homeUrl), null)
  assert.equal(classifyPageAuthUrl('', DEEPSEEK_PLATFORM.homeUrl), null)
  assert.equal(formatLoginRequiredSummary('DeepSeek'), 'DeepSeek 需要登录')
})

function bootDeepSeekInterceptor({ pathname = '/sign_in', hasComposer = false, stopActive = false } = {}) {
  const composerNode = hasComposer ? {
    tagName: 'TEXTAREA',
    nodeType: 1,
    isConnected: true,
    value: '',
    disabled: false,
    readOnly: false,
    parentElement: null,
    getClientRects: () => [{ width: 400, height: 60 }],
    getBoundingClientRect: () => ({ left: 100, top: 400, width: 400, height: 60, right: 500, bottom: 460 }),
    getAttribute: (name) => name === 'placeholder' ? '给 DeepSeek 发送消息' : null,
    hasAttribute: (name) => name === 'placeholder',
    matches: (sel) => sel.includes('textarea'),
    closest: (sel) => sel === 'form' ? formNode : null,
    contains: (node) => node === composerNode,
    querySelectorAll: () => [],
    querySelector: () => null
  } : null

  const primaryBtn = hasComposer ? {
    tagName: 'DIV',
    nodeType: 1,
    isConnected: true,
    getClientRects: () => [{ width: 32, height: 32 }],
    getBoundingClientRect: () => ({ left: 460, top: 410, width: 32, height: 32, right: 492, bottom: 442 }),
    getAttribute: () => null,
    hasAttribute: () => false,
    matches: (sel) => sel.includes('.ds-button--primary.ds-button--circle') && (!sel.includes(':has(') || stopActive),
    closest: () => null,
    querySelector: (sel) => sel === 'svg path' ? {
      getAttribute: (attr) => attr === 'd' ? (stopActive ? 'M2 4.88C2 3.68009' : 'M8.3125 0.980206') : null
    } : null,
    querySelectorAll: () => []
  } : null

  const formNode = hasComposer ? {
    tagName: 'DIV',
    nodeType: 1,
    isConnected: true,
    parentElement: null,
    textContent: '',
    getClientRects: () => [{ width: 420, height: 80 }],
    getBoundingClientRect: () => ({ left: 90, top: 390, width: 420, height: 80, right: 510, bottom: 470 }),
    getAttribute: () => null,
    contains: (node) => node === composerNode || node === primaryBtn,
    matches: () => false,
    closest: () => null,
    cloneNode: () => ({ textContent: '', querySelectorAll: () => [] }),
    querySelectorAll: (sel) => {
      if (sel.includes('textarea')) return [composerNode]
      if (sel.includes('button') || sel.includes('ds-button')) return [primaryBtn]
      return []
    },
    querySelector: (sel) => {
      if (sel.includes('textarea')) return composerNode
      if (sel.includes('ds-button--primary.ds-button--circle')) return primaryBtn
      return null
    }
  } : null
  if (composerNode) composerNode.parentElement = formNode

  const body = {
    tagName: 'BODY',
    nodeType: 1,
    isConnected: true,
    textContent: '',
    contains: (node) => node === composerNode || node === formNode || node === primaryBtn,
    querySelectorAll: (sel) => {
      if (hasComposer && sel.includes('textarea')) return [composerNode]
      if (hasComposer && sel.includes('ds-button--primary.ds-button--circle')) {
        if (sel.includes(':has(') && !stopActive) return []
        return [primaryBtn]
      }
      return []
    },
    querySelector: (sel) => body.querySelectorAll(sel)[0] ?? null
  }
  if (formNode) formNode.parentElement = body

  const win = {
    location: { origin: 'https://chat.deepseek.com', pathname, href: `https://chat.deepseek.com${pathname}`, search: '' },
    document: {
      visibilityState: 'visible',
      body,
      documentElement: body,
      activeElement: null,
      hasFocus: () => true,
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      querySelector: (sel) => body.querySelector(sel)
    },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    MutationObserver: class { observe() {} disconnect() {} },
    Event: class { constructor(type) { this.type = type } },
    KeyboardEvent: class {},
    MouseEvent: class {},
    InputEvent: class {},
    ClipboardEvent: class {},
    DataTransfer: class {},
    HTMLTextAreaElement: class {},
    HTMLInputElement: class {},
    HTMLElement: class {},
    Element: class {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    addEventListener() {},
    removeEventListener() {},
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    performance: { now: () => Date.now() },
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }
  }
  win.window = win
  win.self = win
  win.globalThis = win

  new Script(interceptorSource, { filename: 'send-interceptor.js' }).runInNewContext(win)
  win.__cmdTerminalInterceptor.configure({ page: DEEPSEEK_PAGE, enabled: true, promptInjectionEnabled: false })
  return win.__cmdTerminalInterceptor
}

test('DeepSeek beginFocusFileSend reports no-composer on /sign_in instead of opaque busy', () => {
  const api = bootDeepSeekInterceptor({ pathname: '/sign_in', hasComposer: false })
  const outcome = api.beginFocusFileSend('tok-1', [{ fileName: 'history.md', mimeType: 'text/markdown', sizeBytes: 120 }], 'hello', '/sign_in', [], true)
  assert.equal(outcome, 'no-composer')
  const diag = api.attachmentDiagnostics([])
  assert.equal(diag.composerFound, false)
  assert.equal(diag.lastBlockReason, 'no-composer')
})

test('DeepSeek beginFocusFileSend reports model-generating in lastBlockReason when generating', () => {
  const api = bootDeepSeekInterceptor({ pathname: '/', hasComposer: true, stopActive: true })
  const outcome = api.beginFocusFileSend('tok-2', [{ fileName: 'history.md', mimeType: 'text/markdown', sizeBytes: 120 }], 'hello', '/', [], true)
  assert.equal(outcome, 'busy')
  const diag = api.attachmentDiagnostics([])
  assert.equal(diag.composerFound, true)
  assert.equal(diag.stopFound, true)
  assert.equal(diag.lastBlockReason, 'model-generating')
})

function createGroupTestDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE managed_sessions (
      id TEXT PRIMARY KEY,
      group_id TEXT,
      archived_at INTEGER,
      updated_at INTEGER
    );
  `)
  return db
}

test('GroupManager propagates loginRequired state/count and surfaces precise login error when retries exhaust', async () => {
  const db = createGroupTestDb()
  const store = new GroupStore(db)
  const runtimes = new Map()
  let loginState = { host: 'chat.deepseek.com', path: '/sign_in' }
  const waitingHistory = []

  const manager = new GroupManager({
    store,
    accountSendCoordinator: new AccountSendCoordinator(),
    resourceLeaseCoordinator: new ResourceLeaseCoordinator(),
    getRuntime: id => runtimes.get(id) ?? null,
    listAccounts: () => [{ id: 'default', label: '默认账号' }],
    listProjectNames: () => new Map(),
    createMemberRuntime: ({ groupId = null, platformId, accountId, name, title, cwd }) => {
      const id = 'sess-' + randomUUID().slice(0, 8)
      const now = Date.now()
      const label = name || title || '技术支持'
      db.prepare(`INSERT INTO managed_sessions (id, group_id, archived_at, updated_at)
        VALUES (?, ?, NULL, ?)`).run(id, groupId, now)
      let boundGroupId = groupId
      const runtime = {
        id,
        getGroupId: () => boundGroupId,
        setGroupId(next) { boundGroupId = next },
        getTitle: () => label,
        getPlatformId: () => platformId,
        getAccountId: () => accountId,
        getConversationId: () => null,
        getKind: () => 'local',
        getTarget: () => '本机',
        getCwd: () => cwd || 'C:/work',
        getLocalCwd: () => cwd || 'C:/work',
        getSshHostId: () => '',
        getProjectId: () => null,
        isLoaded: () => true,
        isBusy: () => false,
        isTaskRunning: () => false,
        isDisposed: () => false,
        listPendingExecutions: () => [],
        canApproveGroupExecution: () => false,
        getPendingQuestion: () => null,
        getUsageLimit: () => null,
        getHumanVerification: () => null,
        getLoginRequired: () => loginState,
        ensureLoadedForGroup() {},
        async sendGroupTurn(req) {
          req.onWaitingReason?.('DeepSeek 页面需要登录，请切入成员视图完成登录后自动继续…')
          waitingHistory.push('DeepSeek 页面需要登录，请切入成员视图完成登录后自动继续…')
          req.onFailureReason?.('login-required')
          return 'busy'
        },
        async runExecutionFromGroup() {},
        async skipExecutionFromGroup() {},
        async answerQuestionFromGroup() { return {} },
        async cancelQuestionFromGroup() { return {} },
        async stopGroupGeneration() { return 'ok' },
        async resetForGroup() {},
        async unloadChatPages() {}
      }
      runtimes.set(id, runtime)
      return runtime
    },
    getLastSlotBounds: () => null,
    archiveMemberSession() {},
    unarchiveMemberSession() {},
    purgeArchivedMemberSession() {},
    onGroupsChanged() {},
    onGroupSnapshotChanged() {},
    onSessionsChanged() {}
  })

  const group = manager.createGroup({ title: '开发' })
  manager.addAgent(group.id, {
    name: '技术支持',
    platformId: 'deepseek',
    accountId: 'default',
    rolePrompt: '你是技术支持'
  })

  const summary = manager.listSummaries().find(item => item.id === group.id)
  assert.equal(summary.loginRequiredCount, 1)

  const snapBefore = manager.getSnapshot(group.id)
  assert.deepEqual(structuredClone(snapBefore.agentStates[0].loginRequired), { host: 'chat.deepseek.com', path: '/sign_in' })

  manager.sendUserMessage(group.id, { text: '@技术支持 检查服务状态' })
  await new Promise(resolve => setTimeout(resolve, 40))

  assert.equal(waitingHistory[0], 'DeepSeek 页面需要登录，请切入成员视图完成登录后自动继续…')
  const snapAfter = manager.getSnapshot(group.id)
  const reply = snapAfter.messages.find(m => m.senderKind === 'agent')
  assert.equal(reply.status, 'failed')
  assert.equal(reply.error, '目标页面需要登录，请切入该 Agent 原始网页完成登录后重试。')

  // Once logged in, loginRequired clears cleanly.
  loginState = null
  const summaryCleared = manager.listSummaries().find(item => item.id === group.id)
  assert.equal(summaryCleared.loginRequiredCount, 0)
  db.close()
})
