// User-run only: npm run test:theme
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { paletteCss } from '../build/palette-css.ts'
import { MAC_PALETTES, paletteTheme, resolvedPalette } from '../src/shared/mac-appearance.ts'

const renderer = fileURLToPath(new URL('../src/renderer/src/', import.meta.url))
const read = file => readFileSync(join(renderer, file), 'utf8')
const palettes = new Map()
postcss.parse(read('assets/mac-palette.css')).walkRules(rule => {
  const id = rule.selector.match(/\[data-palette='([^']+)'\]/)?.[1]
  if (!id) return
  assert.ok(!palettes.has(id), 'Duplicate palette ' + id)
  const colors = new Map()
  rule.walkDecls(decl => colors.set(decl.prop, decl.value))
  palettes.set(id, colors)
})

test('every registered palette defines all workspace and preview colors', () => {
  assert.deepEqual(new Set(palettes.keys()), new Set(MAC_PALETTES))
  for (const [id, colors] of palettes) {
    for (const name of ['--bg', '--bg-chrome', '--bg-elevated', '--border', '--text', '--text-muted',
      '--accent', '--accent-soft', '--ok', '--busy', '--workbench-secondary', '--workbench-paper',
      '--workbench-side', '--workbench-tint']) {
      assert.ok(colors.get(name), id + ' needs ' + name)
    }
  }
})

test('each Mac theme ships a distinct panorama and a reading surface', () => {
  const scenes = new Set()
  for (const [id, colors] of palettes) {
    const scene = colors.get('--panorama')?.match(/^url\('\.\/([\w-]+\.webp)'\)$/)?.[1]
    assert.ok(scene && colors.get('--reading-paper'), id)
    const image = readFileSync(join(renderer, 'assets', scene))
    assert.equal(image.toString('ascii', 8, 12), 'WEBP', id)
    scenes.add(scene)
  }
  assert.equal(scenes.size, MAC_PALETTES.length)
})

test('Mac panorama has an isolated layer only on translucent workspaces', () => {
  const css = postcss.parse(read('assets/mac-appearance.css'))
  const panoramaRules = []
  css.walkDecls('background', declaration => {
    if (declaration.value.includes('var(--panorama)')) panoramaRules.push(declaration.parent)
  })
  assert.equal(panoramaRules.length, 1)
  const [layer] = panoramaRules
  assert.equal(layer.selector, '&::before')
  assert.equal(layer.parent.selector, '.workspace[data-palette][data-theme]:not([data-solid])')
  assert.equal(layer.parent.parent.params, '(prefers-reduced-transparency: no-preference)')
  const declarations = rule => new Map(rule.nodes.filter(node => node.type === 'decl').map(({ prop, value }) => [prop, value]))
  assert.equal(declarations(layer.parent).get('isolation'), 'isolate')
  assert.equal(declarations(layer.parent).get('position'), 'relative')
  assert.equal(declarations(layer).get('z-index'), '-1')
  assert.equal(declarations(layer).get('pointer-events'), 'none')
  assert.equal(declarations(layer).get('transform'), 'translateZ(0)')
})

test('system appearance follows brightness and explicit palettes take precedence', () => {
  assert.equal(resolvedPalette('system', 'light'), 'mist')
  assert.equal(resolvedPalette('system', 'dark'), 'orbit')
  for (const id of MAC_PALETTES) {
    assert.equal(resolvedPalette(id, 'light'), id)
    assert.equal(resolvedPalette(id, 'dark'), id)
  }
})

test('SSH task charts use distinct palette roles even when brightness does not change', () => {
  const tones = new Map()
  postcss.parse(read('components/SshTaskManager.css')).walkDecls('--tone', decl => {
    const id = decl.parent.selector.match(/\[data-tone='([^']+)'\]/)?.[1]
    tones.set(id, decl.value)
  })
  const roles = { cpu: '--accent', ram: '--workbench-secondary', gpu: '--ok', vram: '--busy' }
  for (const [metric, role] of Object.entries(roles)) {
    assert.equal(tones.get(metric), 'var(' + role + ')')
    for (const [from, to] of [['mist', 'forge'], ['orbit', 'pulse']]) {
      assert.equal(paletteTheme(from), paletteTheme(to))
      assert.notEqual(palettes.get(from).get(role), palettes.get(to).get(role), metric)
    }
  }
})

async function warnings(file, css) {
  const result = await postcss([paletteCss(renderer)]).process(css, { from: join(renderer, file) })
  return result.warnings().map(warning => warning.toString())
}

test('the palette check flags fixed colors in component and shared stylesheets', async () => {
  const css = '.new-panel { --tone: #9c75d8; background: rgb(12 34 56); color: var(--text); box-shadow: 0 0 2px #0004 }'
  for (const file of ['components/NewPanel.css', 'assets/main.css']) {
    assert.equal((await warnings(file, css)).length, 2)
  }
  assert.deepEqual(await warnings('assets/mac-palette.css', css), [])
})

test('renderer styles pass the palette check, including lazy-loaded components', async () => {
  const issues = []
  for (const file of readdirSync(renderer, { recursive: true })) {
    if (file.endsWith('.css')) issues.push(...await warnings(file, read(file)))
  }
  assert.deepEqual(issues, [])
})
