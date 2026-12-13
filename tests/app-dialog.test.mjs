// User-run via npm run test:theme. The window and IPC objects are local fakes.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import ts from 'typescript'
import { paletteTheme } from '../src/shared/appearance.ts'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const code = ts.transpileModule(readFileSync(join(src, 'main/app-dialog.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

function fixture() {
  const windows = []
  const display = { workArea: { width: 1280, height: 800, x: 0, y: 0 } }
  class FakeWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      ipc: new EventEmitter(), mainFrame: {}, setWindowOpenHandler() {},
      send: (...args) => this.messages.push(args)
    })
    messages = []
    constructor(options) { super(); this.options = options; if (options) windows.push(this) }
    getBounds() { return display.workArea }
    setBounds(bounds) { this.bounds = bounds }
    isVisible() { return !!this.visible }
    isDestroyed() { return !!this.destroyed }
    show() { this.visible = true }
    destroy() { this.destroyed = true; this.emit('closed') }
    async loadFile() {
      this.webContents.emit('did-finish-load')
      this.send('fit', 340)
    }
    send(action, value, senderFrame = this.webContents.mainFrame) {
      this.webContents.ipc.emit('app-dialog:' + action, { senderFrame }, value)
    }
  }
  const exports = {}
  const modules = {
    electron: { BrowserWindow: FakeWindow, screen: { getDisplayMatching: () => display } },
    'node:path': { join }, '../shared/appearance': { paletteTheme }
  }
  new Script(code).runInNewContext({
    exports, __dirname: src, console, setTimeout, clearTimeout,
    require(name) { assert.ok(name in modules); return modules[name] }
  })
  const appearance = { palette: 'forge', largeText: false, reduceTransparency: true }
  const dialogs = new exports.AppDialogs(() => appearance)
  const owner = new FakeWindow()
  const ask = signal => dialogs.show(owner, { message: '标题', detail: '说明', buttons: ['取消', '继续'] }, signal)
  return { windows, dialogs, appearance, owner, ask }
}

test('only the active dialog main frame may answer and an open dialog receives palette changes', async () => {
  const f = fixture()
  const first = f.ask(), next = f.ask()
  await setImmediate()
  assert.equal(f.windows.length, 1)
  const popup = f.windows[0]
  assert.equal(popup.options.frame, false)
  assert.equal(popup.options.parent, f.owner)
  assert.equal(popup.options.webPreferences.sandbox, true)
  assert.equal(popup.messages[0][2].palette, 'forge')
  f.appearance.palette = 'pulse'
  f.dialogs.syncAppearance()
  assert.equal(popup.messages.at(-1)[1].theme, 'dark')
  assert.equal(popup.messages.at(-1)[1].palette, 'pulse')
  popup.send('choose', 1, {})
  popup.send('choose', 42)
  assert.equal(popup.isDestroyed(), false)
  popup.send('choose', 1)
  assert.equal(await first, 1)
  await setImmediate()
  assert.equal(f.windows.length, 2)
  f.windows[1].destroy()
  assert.equal(await next, 0)
})

test('aborting a request, losing the renderer or closing the owner cancels the dialog', async () => {
  for (const reason of ['abort', 'crash', 'closed']) {
    const f = fixture(), controller = new AbortController()
    const pending = f.ask(controller.signal)
    await setImmediate()
    if (reason === 'abort') controller.abort()
    if (reason === 'crash') f.windows[0].webContents.emit('render-process-gone')
    if (reason === 'closed') f.owner.destroy()
    assert.equal(await pending, 0)
    assert.ok(f.windows[0].isDestroyed())
  }
})

test('desktop prompts do not fall back to native message boxes', () => {
  const nativePrompt = /\b(?:showMessageBox(?:Sync)?|showErrorBox|window\.(?:confirm|alert|prompt))\s*\(/
  for (const file of readdirSync(src, { recursive: true })) {
    if (!/\.[jt]sx?$/.test(file)) continue
    let content = readFileSync(join(src, file), 'utf8')
    // Pre-whenReady portable identity failure cannot open BrowserWindow without initializing a default profile.
    if (file.replaceAll('\\', '/') === 'main/index.ts') {
      const stripped = content.replace(
        /try\s*\{\s*configureAppIdentity\(\)\s*\}\s*catch\s*\(error\)\s*\{[\s\S]*?\n\}/,
        ''
      )
      assert.notEqual(stripped, content)
      content = stripped
    }
    assert.doesNotMatch(content, nativePrompt, file)
  }
})
