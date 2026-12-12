// User-run only: node --test tests/mac-appearance.test.mjs tests/startup-theme.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/shared/mac-appearance.ts', import.meta.url), 'utf8')
const api = {}
new Script(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText).runInNewContext({ exports: api })

function read(settings, theme) {
  return { ...api.readMacAppearance({ getSetting: key => settings[key] ?? null }, theme) }
}

test('existing profiles keep their light or dark preference without an appearance migration', () => {
  for (const [theme, palette] of [['light', 'mist'], ['dark', 'orbit']]) {
    assert.deepEqual(read({}, theme), { palette, reduceTransparency: false, largeText: false })
    assert.equal(read({ 'mac.palette': 'unknown' }, theme).palette, palette)
  }
})

test('each palette resolves to the expected embedded page theme and retains text and material settings', () => {
  for (const [palette, theme] of Object.entries({ orbit: 'dark', mist: 'light', forge: 'light', pulse: 'dark' })) {
    const value = read({ 'mac.palette': palette, 'mac.reduceTransparency': '1', 'mac.largeText': '1' }, 'light')
    assert.deepEqual(value, { palette, reduceTransparency: true, largeText: true })
    assert.equal(api.isMacAppearance(value), true)
    assert.equal(api.paletteTheme(value.palette), theme)
  }
})

test('system mode is explicit; incomplete or malformed IPC values are rejected', () => {
  const system = read({ 'mac.palette': 'system' }, 'dark')
  assert.equal(system.palette, 'system')
  assert.equal(api.isMacAppearance(system), true)
  for (const value of [null, 'mist', {}, { palette: 'mist' }, { ...system, palette: 'dark' },
    { ...system, largeText: 'false' }, { ...system, reduceTransparency: 1 }]) {
    assert.equal(api.isMacAppearance(value), false)
  }
})
