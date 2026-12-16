// User-run offline route regressions; no Electron, browser, shell or network.
// Run: node --test tests/chatgpt-conversation.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'
import { taskContextModule } from './fixtures/task-context-module.mjs'

function load(relative, dependencies) {
  const exports = {}
  const source = readFileSync(new URL(relative, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  new Script(compiled).runInNewContext({
    exports, URL,
    require(name) {
      assert.ok(name in dependencies, `unexpected dependency ${name}`)
      return dependencies[name]
    }
  })
  return exports
}
const fileRequests = load('../src/shared/file-requests.ts', {})
const backgroundTasks = load('../src/shared/background-tasks.ts', { './autonomous-task': taskContextModule })
const types = load('../src/shared/types.ts', { './file-requests': fileRequests, './background-tasks': backgroundTasks })
const { CHATGPT_PLATFORM } = load('../src/shared/platforms.ts', { './types': types })
const { selectionQuestionConversation } = load('../src/shared/deepseek-question.ts', { './types': types })
const id = '6ad1b11e-bec4-83e8-be6f-24834af50921'

test('ordinary and nested project/GPT conversations resolve to the same stable id', () => {
  for (const path of [`/c/${id}`, `/g/g-p-project-name/c/${id}`, `/g/g-custom-assistant/c/${id}`]) {
    assert.equal(CHATGPT_PLATFORM.conversationIdFromPath(path), id)
    assert.equal(types.conversationIdFromUrl(`https://chatgpt.com${path}?model=example#bottom`), id)
  }
})

test('encoded valid ids are supported and malformed encoding returns null', () => {
  assert.equal(CHATGPT_PLATFORM.conversationIdFromPath(`/g/g-p-project/c/%36${id.slice(1)}`), id)
  assert.equal(CHATGPT_PLATFORM.conversationIdFromPath('/g/g-p-project/c/%E0%A4'), null)
  assert.equal(types.conversationIdFromUrl('https://chatgpt.com/c/%E0%A4'), null)
})

test('project landing pages, unrelated paths and invalid ids do not become conversations', () => {
  for (const path of ['/g/g-p-project', '/g/g-p-project/project', '/g/g-p-project/c/new',
    '/g//c/' + id, '/somewhere/c/' + id, '/c/placeholder', '/']) {
    assert.equal(CHATGPT_PLATFORM.conversationIdFromPath(path), null)
  }
  assert.equal(types.conversationIdFromUrl(`https://example.test/g/g-p-project/c/${id}`), null)
})

test('Dot URLs use a separate persistent ID and never restore as ordinary chats', () => {
  const dot = `dot:${id}`
  assert.equal(types.conversationIdFromUrl(`https://chatgpt.com/dots/${id}?view=detail#message`), dot)
  assert.equal(CHATGPT_PLATFORM.conversationIdFromPath(`/dots/${id}/`), dot)
  assert.equal(CHATGPT_PLATFORM.conversationUrl(dot), `https://chatgpt.com/dots/${id}`)
  assert.equal(types.isSavedConversationId(dot), true)
  assert.equal(CHATGPT_PLATFORM.conversationIdFromPath(`/c/${dot}`), null)
  assert.equal(CHATGPT_PLATFORM.conversationIdFromPath('/dots/thread_key'), 'dot:thread_key')
  for (const path of ['/dots', '/dots/home', '/dots/%68ome/', '/dots/a%2Fb', '/dots/thread/detail']) {
    assert.equal(CHATGPT_PLATFORM.conversationIdFromPath(path), null)
  }
  assert.equal(types.conversationIdFromUrl(`https://auth.chatgpt.com/dots/${id}`), null)
})

test('the embedded Home command stays on the current ChatGPT surface', () => {
  const path = '../src/main/embed.ts'
  const ast = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const embed = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'ChatGptEmbed')
  const methods = embed.members.filter(member => ['command', 'isDotPage', 'platformHomeUrl'].includes(member.name?.getText(ast))).map(member => member.getText(ast))
  const script = ts.transpileModule(`({${methods.join(',')}})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const api = new Script(script).runInNewContext({ CHATGPT_DOT_HOME: types.CHATGPT_DOT_HOME, isChatgptDotUrl: types.isChatgptDotUrl })

  for (const [current, home] of [[`https://chatgpt.com/dots/${id}`, types.CHATGPT_DOT_HOME],
    ['https://chatgpt.com/dots/home', types.CHATGPT_DOT_HOME], [`https://chatgpt.com/c/${id}`, CHATGPT_PLATFORM.homeUrl]]) {
    const navigations = []
    const contents = { getURL: () => current, loadURL: async url => { navigations.push(url) } }
    assert.equal(api.command.call({ ...api, handlers: {}, platform: CHATGPT_PLATFORM, liveContents: () => contents }, 'home'), true)
    assert.deepEqual(navigations, [home])
  }
})

test('shared conversation lookup distinguishes Dot threads from the Dot homepage', () => {
  const path = '/dots/thread_key~opaque'
  const source = selectionQuestionConversation('chatgpt', `https://chatgpt.com${path}?view=detail`)
  assert.equal(source?.id, 'dot:thread_key~opaque')
  assert.equal(source?.path, path)
  assert.equal(selectionQuestionConversation('chatgpt', 'https://chatgpt.com/dots/home'), null)
})
