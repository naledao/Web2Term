// User-run only: node --test tests/session-title-lock.test.mjs
// Exercises normalizePlatformConversationTitle, ChatGptEmbed title helpers, and
// SessionRuntime.embedHandlers title auto-locking against synthetic navigation/title events.
// No Electron, browser profile, network, shell, or application storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

function loadModule(path, dependencies = {}) {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  new Script(code).runInNewContext({
    exports,
    module: { exports },
    require: (name) => {
      if (Object.hasOwn(dependencies, name)) return dependencies[name]
      throw new Error(`Unexpected dependency: ${name}`)
    }
  })
  return exports
}

const focusChat = loadModule('../src/shared/focus-chat.ts', {
  './focus-smart-ui': {},
  './focus-citations': {},
  './focus-file-links': {},
  './focus-review': {},
  './platform-accounts': { DEFAULT_PLATFORM_ACCOUNT_ID: 'default' }
})
const { cleanGeminiConversationTitle, cleanAiStudioConversationTitle, normalizePlatformConversationTitle } = focusChat

test('filters generic product shells, placeholders, raw URLs and truncated prompt headers', () => {
  assert.equal(cleanGeminiConversationTitle('Google Gemini'), '')
  assert.equal(cleanGeminiConversationTitle(' Gemini '), '')
  assert.equal(cleanGeminiConversationTitle('排查构建 - Google Gemini'), '排查构建 - Google Gemini')

  const rejected = [
    ['gemini', 'Google Gemini', 'Gemini'],
    ['gemini', 'Gemini', 'Gemini'],
    ['gemini', 'New chat - Google Gemini', 'Gemini'],
    ['gemini', '新对话 - Google Gemini', 'Gemini'],
    ['gemini', 'gemini.google.com/app/60848b04e4dc1e6b', 'Gemini'],
    ['gemini', 'https://gemini.google.com/app/60848b04e4dc1e6b', 'Gemini'],
    ['gemini', '【角色】协助用户完成当前目标。 - Google Gemini', 'Gemini'],
    ['chatgpt', 'ChatGPT', 'ChatGPT'],
    ['chatgpt', 'ChatGPT - New chat', 'ChatGPT'],
    ['chatgpt', 'New chat', 'ChatGPT'],
    ['chatgpt', 'Just a moment...', 'ChatGPT'],
    ['chatgpt', 'chatgpt.com/c/12345678-1234-1234-1234-1234567890ab', 'ChatGPT'],
    ['deepseek', 'DeepSeek', 'DeepSeek'],
    ['deepseek', 'DeepSeek - Into the Unknown', 'DeepSeek'],
    ['deepseek', 'DeepSeek - 探索未至之境', 'DeepSeek'],
    ['claude', 'Claude', 'Claude'],
    ['claude', 'New chat | Claude', 'Claude'],
    ['aistudio', 'Google AI Studio', 'AI Studio'],
    ['aistudio', 'Untitled prompt | Google AI Studio', 'AI Studio'],
    ['aistudio', 'Loading...', 'AI Studio']
  ]
  for (const [platformId, raw, label] of rejected) {
    assert.equal(normalizePlatformConversationTitle(platformId, raw, label), '', `${platformId}:${raw}`)
  }

  assert.equal(normalizePlatformConversationTitle('gemini', '排查 Web2Term 额度问题 - Google Gemini', 'Gemini'), '排查 Web2Term 额度问题 - Google Gemini')
  assert.equal(normalizePlatformConversationTitle('gemini', '【角色】前缀\u2063\u2063排查构建 - Google Gemini', 'Gemini'), '排查构建')
  assert.equal(normalizePlatformConversationTitle('chatgpt', 'ChatGPT - API 接入排查', 'ChatGPT'), 'ChatGPT - API 接入排查')
  assert.equal(normalizePlatformConversationTitle('aistudio', '重构构建脚本 | Google AI Studio', 'AI Studio'), '重构构建脚本')
})

function buildRuntimeHarness(platform = { id: 'gemini', label: 'Gemini', homeUrl: 'https://gemini.google.com/app', allowedOriginPattern: /^https:\/\/gemini\.google\.com(\/|$)/i }) {
  const runtimeSourceText = readFileSync(new URL('../src/main/session-runtime.ts', import.meta.url), 'utf8')
  const source = ts.createSourceFile('session-runtime.ts', runtimeSourceText, ts.ScriptTarget.ES2022, true)
  const runtimeClass = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'SessionRuntime')
  const embedHandlers = runtimeClass.members.find(node => node.name?.getText(source) === 'embedHandlers')
  const constants = source.statements
    .filter(node => ts.isVariableStatement(node) && /CLAUDE_NEW_CHAT_BOUNCE_/.test(node.getText(source)))
    .map(node => node.getText(source))
    .join('\n')

  const Runtime = new Script(ts.transpileModule(`${constants}\nclass Actual { ${embedHandlers.getText(source)} }; Actual`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({
    URL,
    Date,
    setTimeout,
    clearTimeout,
    IpcChannels: { embedState: 'embedState', interceptorEvent: 'interceptorEvent' },
    supportsPlatformAccounts: () => false,
    platformConversationLocation: () => null,
    isRestorableUrl: url => /^https:\/\//.test(url),
    supportsFocusView: () => true,
    normalizePlatformConversationTitle
  })

  const dbTitles = new Map()
  let summaryChanges = 0
  let currentEmbedState = { url: platform.homeUrl, title: '', isLoading: false, canGoBack: false, canGoForward: false, conversationId: null, botCheckSince: null }
  const embed = {
    getState: () => currentEmbedState,
    refreshInjectionPlan() {},
    resetTaskPrompt() {},
    getInterceptorStatus: () => ({ taskError: undefined }),
    armCommandBaseline: async () => {},
    recordNavDiag() {}
  }
  const entry = { platform, embed, conversationId: null, url: platform.homeUrl, title: '' }
  const runtime = Object.assign(new Runtime(), {
    disposed: false,
    activePlatformId: platform.id,
    embeds: new Map([[platform.id, entry]]),
    aiOutboundQueue: { bindUnassigned() {} },
    conversationTools: { bind() {} },
    focusChat: { context() {}, flush() {} },
    runner: { getAutomation: () => ({ mode: 'manual' }) },
    options: {
      store: {
        conversationTitle: id => dbTitles.get(id) ?? '',
        upsert: row => {
          const existing = dbTitles.get(row.id) ?? ''
          dbTitles.set(row.id, row.title?.trim() ? row.title : existing)
        },
        upsertMany: rows => {
          for (const row of rows) {
            const existing = dbTitles.get(row.id) ?? ''
            dbTitles.set(row.id, row.title?.trim() ? row.title : existing)
          }
        }
      },
      onSummaryChanged: () => { summaryChanges += 1 }
    },
    send() {},
    decorateEmbedState: state => state,
    interruptTaskControl() {},
    syncAutonomousTask() {},
    syncActiveCommandBadge() {},
    refreshComputerUseCapabilities() {},
    currentConversationProject: () => null,
    flushContextUsage() {},
    flushDeferredCommands() {},
    flushPendingGoal() {},
    flushPendingConversationMessages() {},
    broadcastConversations() {}
  })
  const handlers = runtime.embedHandlers(entry)
  const emitState = patch => {
    currentEmbedState = { ...currentEmbedState, ...patch }
    handlers.onState(currentEmbedState)
  }
  return { entry, handlers, dbTitles, emitState, summaryChanges: () => summaryChanges }
}

test('auto-locks the first meaningful title per conversation and ignores later page title drift and reloads', () => {
  const h = buildRuntimeHarness()
  const convId = 'conv-1111'
  const convUrl = `https://gemini.google.com/app/${convId}`

  // Initial navigation has generic product title and raw URL: must not lock.
  h.emitState({ url: convUrl, conversationId: convId, title: 'gemini.google.com/app/conv-1111' })
  assert.equal(h.entry.title, '')

  h.emitState({ url: convUrl, conversationId: convId, title: 'Google Gemini' })
  assert.equal(h.entry.title, '')

  h.emitState({ url: convUrl, conversationId: convId, title: '新对话 - Google Gemini' })
  assert.equal(h.entry.title, '')

  // First meaningful title arrives -> locked!
  h.emitState({ url: convUrl, conversationId: convId, title: '排查登录问题 - Google Gemini' })
  assert.equal(h.entry.title, '排查登录问题 - Google Gemini')
  h.handlers.onConversation({ id: convId, url: convUrl, title: '排查登录问题 - Google Gemini' })
  assert.equal(h.dbTitles.get(convId), '排查登录问题 - Google Gemini')

  // Later page-title-updated drift, generic shell reload, and sidebar sync must NOT overwrite the locked title.
  h.emitState({ url: convUrl, conversationId: convId, title: '当前回复的另一段内容 - Google Gemini' })
  assert.equal(h.entry.title, '排查登录问题 - Google Gemini')
  h.handlers.onConversation({ id: convId, url: convUrl, title: '当前回复的另一段内容 - Google Gemini' })
  assert.equal(h.dbTitles.get(convId), '排查登录问题 - Google Gemini')

  h.emitState({ url: convUrl, conversationId: convId, title: 'Google Gemini' })
  assert.equal(h.entry.title, '排查登录问题 - Google Gemini')

  h.handlers.onSynced([{ id: convId, url: convUrl, title: '被网页改写的标题' }])
  assert.equal(h.entry.title, '排查登录问题 - Google Gemini')
  assert.equal(h.dbTitles.get(convId), '排查登录问题 - Google Gemini')
})

test('switching conversations ignores stale SPA title from the previous chat and locks the new chat title', () => {
  const h = buildRuntimeHarness({
    id: 'chatgpt',
    label: 'ChatGPT',
    homeUrl: 'https://chatgpt.com/',
    allowedOriginPattern: /^https:\/\/chatgpt\.com(\/|$)/i
  })

  // Conversation A locks its title, then drifts its DOM title before switch.
  h.emitState({ url: 'https://chatgpt.com/c/conv-a', conversationId: 'conv-a', title: '对话 A 初始标题' })
  assert.equal(h.entry.title, '对话 A 初始标题')
  h.handlers.onConversation({ id: 'conv-a', url: 'https://chatgpt.com/c/conv-a', title: '对话 A 初始标题' })

  h.emitState({ url: 'https://chatgpt.com/c/conv-a', conversationId: 'conv-a', title: '对话 A 漂移标题' })
  assert.equal(h.entry.title, '对话 A 初始标题')

  // SPA switches to Conversation B while document.title is still Conversation A's last DOM title.
  h.emitState({ url: 'https://chatgpt.com/c/conv-b', conversationId: 'conv-b', title: '对话 A 漂移标题' })
  assert.equal(h.entry.title, '')
  h.handlers.onConversation({ id: 'conv-b', url: 'https://chatgpt.com/c/conv-b', title: '对话 A 漂移标题' })
  assert.equal(h.dbTitles.get('conv-b'), '')

  // Conversation B's real title arrives -> locked to B's title.
  h.emitState({ url: 'https://chatgpt.com/c/conv-b', conversationId: 'conv-b', title: '对话 B 真实标题' })
  assert.equal(h.entry.title, '对话 B 真实标题')
  h.handlers.onConversation({ id: 'conv-b', url: 'https://chatgpt.com/c/conv-b', title: '对话 B 真实标题' })
  assert.equal(h.dbTitles.get('conv-b'), '对话 B 真实标题')

  // Subsequent drift on B is ignored.
  h.emitState({ url: 'https://chatgpt.com/c/conv-b', conversationId: 'conv-b', title: '对话 B 漂移标题' })
  assert.equal(h.entry.title, '对话 B 真实标题')

  // Switching back to A immediately restores A's locked title from the store.
  h.emitState({ url: 'https://chatgpt.com/c/conv-a', conversationId: 'conv-a', title: '对话 B 漂移标题' })
  assert.equal(h.entry.title, '对话 A 初始标题')
})

test('sidebar sync fills an unlocked conversation title when page title stayed generic', () => {
  const h = buildRuntimeHarness()
  const convId = 'conv-2222'
  const convUrl = `https://gemini.google.com/app/${convId}`

  h.emitState({ url: convUrl, conversationId: convId, title: 'Google Gemini' })
  assert.equal(h.entry.title, '')

  h.handlers.onSynced([{ id: convId, url: convUrl, title: '侧边栏同步到的正式标题' }])
  assert.equal(h.entry.title, '侧边栏同步到的正式标题')
  assert.equal(h.dbTitles.get(convId), '侧边栏同步到的正式标题')

  // Later page title changes cannot overwrite it.
  h.emitState({ url: convUrl, conversationId: convId, title: '后续漂移标题 - Google Gemini' })
  assert.equal(h.entry.title, '侧边栏同步到的正式标题')
})

test('ChatGptEmbed.getState and captureCurrentConversation normalize generic and injected titles', () => {
  const embedSource = readFileSync(new URL('../src/main/embed.ts', import.meta.url), 'utf8')
  const ast = ts.createSourceFile('embed.ts', embedSource, ts.ScriptTarget.ES2022, true)
  const declaration = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'ChatGptEmbed')
  const members = ['getState', 'captureCurrentConversation', 'isDotPage'].map(name =>
    declaration.members.find(node => node.name?.getText(ast) === name).getText(ast)
  ).join('\n')
  const Embed = new Script(ts.transpileModule(`class Embed { ${members} }; Embed`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText).runInNewContext({
    cleanAiStudioConversationTitle,
    normalizePlatformConversationTitle,
    isChatgptDotUrl: () => false
  })

  let pageUrl = 'https://gemini.google.com/app/abc123'
  let pageTitle = 'Google Gemini'
  const captured = []
  const instance = Object.assign(new Embed(), {
    platform: {
      id: 'gemini',
      label: 'Gemini',
      conversationUrl: id => `https://gemini.google.com/app/${id}`
    },
    botCheckSince: null,
    usageLimit: null,
    humanVerification: null,
    lastCaptured: '',
    handlers: { onConversation: conv => captured.push(conv) },
    liveContents: () => ({
      getURL: () => pageUrl,
      getTitle: () => pageTitle,
      isLoading: () => false,
      navigationHistory: { canGoBack: () => false, canGoForward: () => false }
    }),
    conversationIdAtUrl: url => /\/app\/([^/?#]+)/.exec(url)?.[1] ?? null,
    getLoginRequired: () => null,
    flushPendingConversationReports() {}
  })

  assert.equal(instance.getState().title, '')
  instance.captureCurrentConversation()
  assert.equal(captured.at(-1).title, '')

  pageTitle = '排查构建 - Google Gemini'
  assert.equal(instance.getState().title, '排查构建 - Google Gemini')
  instance.captureCurrentConversation()
  assert.equal(captured.at(-1).title, '排查构建 - Google Gemini')
})
