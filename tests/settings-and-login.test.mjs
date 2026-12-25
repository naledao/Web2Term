// User-run only: node --test tests/settings-and-login.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import * as jsxRuntime from 'react/jsx-runtime'
import ts from 'typescript'

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
const plain = value => JSON.parse(JSON.stringify(value))

function load(path, dependencies = {}, globals = {}) {
  const exports = {}
  new Script(ts.transpileModule(source(path), { compilerOptions }).outputText).runInNewContext({
    exports, URL, require: name => dependencies[name] ?? {}, ...globals
  })
  return exports
}

test('account entry distinguishes all five states and settings list only dirty pages', () => {
  const { accountEntryStatus } = load('../src/renderer/src/components/account/AccountEntry.tsx')
  const { unsavedSections } = load('../src/renderer/src/components/settings/SettingsDialog.tsx')
  assert.equal(accountEntryStatus(null, ''), 'loading')
  assert.equal(accountEntryStatus(null, 'cannot read'), 'error')
  for (const status of ['signed-in', 'expired', 'signed-out']) {
    assert.equal(accountEntryStatus({ status }, ''), status)
  }
  assert.deepEqual(plain(unsavedSections({
    general: { dirty: false, busy: true }, proxy: { dirty: true, busy: false }, mail: { dirty: true, busy: false }
  })), ['网络代理', '邮件通知'])
})

test('the workspace confirms a saved login once when opening and receiving focus', async () => {
  const account = { status: 'signed-in' }
  const profileRequests = []
  const listeners = new Map()
  const react = {
    ...localHooks(),
    useCallback: callback => callback,
    useEffect: effect => effect()
  }
  const { useBackendAccount } = load('../src/renderer/src/components/account/useBackendAccount.ts', { react }, {
    window: {
      api: {
        getBackendAuthState: async () => account,
        onBackendAuthChanged: () => () => {},
        async refreshBackendProfile() { profileRequests.push('confirm'); return account }
      },
      addEventListener: (event, listener) => listeners.set(event, listener)
    }
  })
  useBackendAccount()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(profileRequests.length, 1)
  listeners.get('focus')()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(profileRequests.length, 1)
})

function find(root, match) {
  if (Array.isArray(root)) return root.map(child => find(child, match)).find(Boolean)
  if (!root || typeof root !== 'object') return undefined
  if (match(root)) return root
  return find(root.props?.children, match)
}

function localHooks() {
  const storage = []
  let cursor = 0
  return {
    reset() { cursor = 0 },
    useState(initial) {
      const index = cursor++
      if (!(index in storage)) storage[index] = typeof initial === 'function' ? initial() : initial
      return [storage[index], value => { storage[index] = typeof value === 'function' ? value(storage[index]) : value }]
    },
    useRef(initial) {
      const index = cursor++
      return storage[index] ??= { current: initial }
    },
    useId() { return 'login' },
    useEffect() {}
  }
}

test('proxy validation preserves Chromium rules and rejects malformed addresses or unsupported SSH schemes', () => {
  const { normalizeConnectionProxy } = load('../src/shared/connection-proxy.ts')
  assert.equal(normalizeConnectionProxy(' 127.0.0.1:7897 ', 'chromium'), 'http://127.0.0.1:7897')
  assert.equal(normalizeConnectionProxy('socks5://proxy.example.invalid:1080', 'chromium'), 'socks5://proxy.example.invalid:1080')
  assert.equal(normalizeConnectionProxy('http=proxy.example.invalid:80;https=proxy.example.invalid:443', 'chromium'),
    'http=proxy.example.invalid:80;https=proxy.example.invalid:443')
  assert.equal(normalizeConnectionProxy('', 'ssh'), '')
  assert.throws(() => normalizeConnectionProxy('http://:7897', 'chromium'), /格式无效/)
  assert.throws(() => normalizeConnectionProxy('socks5://proxy.example.invalid:1080', 'ssh'), /SSH 代理/)
})

test('email submission advances to the code step, a wrong code preserves the email, and a retry may paste spaces', async () => {
  const hooks = localHooks()
  const calls = [], signedIn = []
  const urls = load('../src/shared/backend-url.ts')
  const { default: LoginForm } = load('../src/renderer/src/components/BackendLoginForm.tsx', {
    react: hooks,
    'react/jsx-runtime': jsxRuntime,
    '@shared/backend-url': urls
  }, {
    window: { api: {
      async sendBackendLoginCode(draft) {
        calls.push(['send', plain(draft)])
        return { ok: true, value: { resendAfterSeconds: 60 }, logPath: null }
      },
      async loginBackend(draft) {
        calls.push(['login', plain(draft)])
        return draft.code === '123456' ? { ok: true, value: { status: 'signed-in' }, logPath: null }
          : { ok: false, message: '验证码错误', logPath: null }
      }
    } },
    requestAnimationFrame: action => action()
  })
  const render = () => {
    hooks.reset()
    return LoginForm({ backendUrl: urls.DEFAULT_BACKEND_URL, open: true, disabled: false,
      onBusyChange() {}, onSignedIn: state => signedIn.push(state.status) })
  }
  const field = autoComplete => find(render(), element => element.type === 'input' && element.props.autoComplete === autoComplete)
  const submit = async () => {
    render().props.onSubmit({ preventDefault() {} })
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(field('one-time-code'), undefined)
  field('email').props.onChange({ target: { value: 'reader@example.invalid' } })
  await submit()
  assert.equal(calls[0][0], 'send')
  assert.equal(field('email'), undefined)
  field('one-time-code').props.onChange({ target: { value: '000000' } })
  await submit()
  assert.equal(field('one-time-code').props.value, '')
  assert.ok(find(render(), element => element.props.role === 'alert'))
  field('one-time-code').props.onChange({ target: { value: '12 34 56' } })
  await submit()
  assert.equal(calls[2][1].email, 'reader@example.invalid')
  assert.equal(calls[2][1].code, '123456')
  assert.deepEqual(signedIn, ['signed-in'])
})

test('an unresolved target blocks import and a deletion broadcast wins over an older account query', async () => {
  for (const failed of [false, true]) {
    const hooks = localHooks()
    const pending = Promise.withResolvers()
    let changed
    const { default: LoginImportSection } = load('../src/renderer/src/components/settings/LoginImportSection.tsx', {
      react: hooks, 'react/jsx-runtime': jsxRuntime,
      '@shared/types': { SESSION_COOKIE_NAME: 'test-cookie-name' },
      '@shared/platform-accounts': load('../src/shared/platform-accounts.ts'),
      './SettingsRow': { useSettingsActivity() {} },
      '../OperationBlockNotice': { default: () => null }
    }, { window: { api: {
      listPlatformAccounts: () => pending.promise,
      onPlatformAccountsChanged: callback => { changed = callback; return () => {} }
    } } })
    const render = () => { hooks.reset(); return LoginImportSection({ report() {} }) }
    const target = () => find(render(), node => node.props.title === '目标账号').props.description
    const blocked = () => find(render(), node => node.props.type === 'submit').props.disabled
    hooks.useEffect = effect => effect()
    const first = render()
    hooks.useEffect = () => {}
    find(first, node => node.type === 'textarea').props.onChange({ target: { value: 'placeholder' } })
    assert.match(target(), /正在确认/)
    assert.equal(blocked(), true)
    if (failed) pending.reject(new Error('account query failed'))
    else {
      changed('chatgpt', [{ id: 'default', label: '默认账号', cleanupPending: true }, { id: 'other', label: '工作号' }])
      pending.resolve([{ id: 'default', label: '默认账号' }])
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.match(target(), failed ? /无法确认可用账号/ : /工作号/)
    assert.equal(blocked(), failed)
  }
})

test('a rejected Cookie import retains the draft and a successful retry clears it', async () => {
  const hooks = localHooks()
  const calls = []
  let allowed = false
  const { default: LoginImportSection } = load('../src/renderer/src/components/settings/LoginImportSection.tsx', {
    react: hooks,
    'react/jsx-runtime': jsxRuntime,
    '@shared/types': { SESSION_COOKIE_NAME: 'test-cookie-name' },
    './SettingsRow': { useSettingsActivity() {} },
    '../OperationBlockNotice': { default: () => null }
  }, {
    window: { api: {
      async importSession(platform, draft) {
        calls.push([platform, draft.value])
        return { ok: allowed, signedIn: allowed, message: allowed ? '已导入' : '当前有任务，请稍后重试。' }
      }
    } }
  })
  const render = () => {
    hooks.reset()
    return LoginImportSection({ report() {}, session: { platformId: 'chatgpt', taskRunning: false } })
  }
  const form = () => find(render(), node => node.type === 'form')
  const input = () => find(render(), node => node.type === 'textarea')
  const submit = async () => {
    form().props.onSubmit({ preventDefault() {} })
    await new Promise(resolve => setImmediate(resolve))
  }
  input().props.onChange({ target: { value: 'test-cookie=placeholder' } })
  await submit()
  assert.equal(input().props.value, 'test-cookie=placeholder')
  assert.equal(find(render(), node => node.type === 'p' && node.props.role === 'status')?.props.children, '当前有任务，请稍后重试。')
  allowed = true
  await submit()
  assert.deepEqual(calls, [['chatgpt', 'test-cookie=placeholder'], ['chatgpt', 'test-cookie=placeholder']])
  assert.equal(input().props.value, '')
})

function importHandler(name, context) {
  const file = ts.createSourceFile('index.ts', source('../src/main/index.ts'), ts.ScriptTarget.Latest, true)
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'ipcMain.handle' &&
      node.arguments[0]?.getText(file) === `IpcChannels.${name}`) return node.arguments[1]
    return ts.forEachChild(node, visit)
  }
  const handler = visit(file)
  assert.ok(handler)
  return new Script(ts.transpileModule(`(${handler.getText(file)})`, { compilerOptions }).outputText).runInNewContext(context)
}

test('manual import works without a current conversation and non-main windows cannot preview or write', async () => {
  const main = {}, child = {}
  const calls = []
  const result = { ok: true, message: 'test', signedIn: false }
  const context = {
    isManagerEvent: event => event === main, runtimeForEvent: () => null,
    platformById: id => id ? { id } : null,
    store: null,
    supportsPlatformAccounts: () => false,
    fallbackPlatformAccountId: () => 'default',
    listPlatformAccounts: () => [],
    platformForAccount: (id) => ({ id }),
    previewSessionImport: () => { calls.push(['preview']); return result },
    importSessionToken: (platform, _draft, view) => { calls.push(['session', platform.id, view]); return result },
    importCookieSet: (platform, _draft, view) => { calls.push(['set', platform.id, view]); return result }
  }
  for (const [name, draft] of [
    ['embedPreviewSession', [{ name: 'test', value: 'placeholder' }]],
    ['embedImportSession', ['chatgpt', { name: 'test', value: 'placeholder' }]],
    ['embedImportCookieSet', ['gemini', 'test=placeholder']]
  ]) {
    const handler = importHandler(name, context)
    assert.equal((await handler(child, ...draft)).ok, false)
    assert.equal((await handler(main, ...draft)).ok, true)
  }
  assert.deepEqual(calls, [['preview'], ['session', 'chatgpt', null], ['set', 'gemini', null]])

  const fallbackCalls = []
  const fallbackHandler = importHandler('embedImportSession', {
    ...context,
    store: {},
    supportsPlatformAccounts: id => id === 'chatgpt',
    listPlatformAccounts: () => [{ id: 'acc-2', label: '工作号', hasQuota: true }],
    fallbackPlatformAccountId: accounts => accounts[0].id,
    platformForAccount: (id, accountId) => ({ id, partition: `${id}-${accountId}` }),
    importSessionToken: platform => { fallbackCalls.push(platform); return result }
  })
  assert.equal((await fallbackHandler(main, 'chatgpt', { name: 'test', value: 'placeholder' })).ok, true)
  assert.deepEqual(fallbackCalls, [{ id: 'chatgpt', partition: 'chatgpt-acc-2' }])
})

test('an import that would reload the active model page is rejected during a task', async () => {
  const active = { id: 'chatgpt' }
  const message = '有任务正在运行。任务结束后再导入，以免中断。'
  const runtime = { chatPlatform: active, embed: {}, hasModelPageWork: () => true }
  const handler = importHandler('embedImportSession', {
    isManagerEvent: () => true, runtimeForEvent: () => runtime, platformById: () => active,
    COOKIE_IMPORT_TASK_MESSAGE: message,
    importSessionToken() { assert.fail('must not write into a busy model page') }
  })
  const result = await handler({}, 'chatgpt', { name: 'test', value: 'placeholder' })
  assert.equal(result.ok, false)
  assert.equal(result.message, message)
})

test('a model choice from a previously active session cannot switch the current session', () => {
  const calls = []
  const active = {
    id: 'new-session',
    switchPlatform(id) { calls.push(id); return true }
  }
  const handler = importHandler('sessionSwitchPlatform', {
    runtimeForEvent: () => active,
    platformById: id => ({ id }),
    persistManagedSession() {}
  })
  assert.equal(handler({}, 'gemini', 'old-session'), false)
  assert.deepEqual(calls, [])
  assert.equal(handler({}, 'gemini', 'new-session'), true)
  assert.deepEqual(calls, ['gemini'])
})
