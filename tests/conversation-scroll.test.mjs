// Isolated offline tests for conversation scroll positioning: no Electron, network, or user data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

function createHarness({ scrollHeight = 1200, clientHeight = 400, scrollTop = 800, messages = [], reducedMotion = false } = {}) {
  const storage = new Map()
  const listeners = new Map()
  const timers = new Map()
  const rafs = new Map()
  let nextTimerId = 1
  let nextRafId = 1
  let resizeCallback = null
  const scrollToCalls = []
  const awayEvents = []
  const scrollEvents = []

  const messageElements = messages.map(item => ({
    dataset: { messageId: item.id },
    getBoundingClientRect: () => ({
      top: item.top - element.scrollTop,
      bottom: item.top + item.height - element.scrollTop,
      height: item.height
    })
  }))

  let currentScrollTop = scrollTop
  const element = {
    scrollHeight,
    clientHeight,
    get scrollTop() {
      return currentScrollTop
    },
    set scrollTop(value) {
      const maxTop = Math.max(0, element.scrollHeight - element.clientHeight)
      currentScrollTop = Math.min(Math.max(0, value), maxTop)
      scrollEvents.push(currentScrollTop)
    },
    getBoundingClientRect: () => ({ top: 0, bottom: element.clientHeight, height: element.clientHeight }),
    querySelectorAll: selector => (selector === '[data-message-id]' ? messageElements : []),
    addEventListener: (type, handler) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(handler)
    },
    removeEventListener: (type, handler) => {
      listeners.get(type)?.delete(handler)
    },
    scrollTo: options => {
      scrollToCalls.push(options)
    }
  }

  const content = {}
  const emit = type => {
    for (const handler of Array.from(listeners.get(type) ?? [])) handler()
  }
  const flushRafs = () => {
    const entries = Array.from(rafs.entries())
    rafs.clear()
    for (const [, fn] of entries) fn()
  }
  const runTimers = () => {
    const entries = Array.from(timers.entries())
    timers.clear()
    for (const [, fn] of entries) fn()
  }
  const triggerResize = () => {
    resizeCallback?.()
  }
  const setMessage = (id, top, height) => {
    const found = messageElements.find(item => item.dataset.messageId === id)
    if (found) {
      found.getBoundingClientRect = () => ({
        top: top - element.scrollTop,
        bottom: top + height - element.scrollTop,
        height
      })
    }
  }

  const windowObj = {
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) }
    },
    matchMedia: query => ({ matches: query.includes('prefers-reduced-motion') ? reducedMotion : false }),
    requestAnimationFrame: fn => {
      const id = nextRafId++
      rafs.set(id, fn)
      return id
    },
    cancelAnimationFrame: id => {
      rafs.delete(id)
    },
    setTimeout: fn => {
      const id = nextTimerId++
      timers.set(id, fn)
      return id
    },
    clearTimeout: id => {
      timers.delete(id)
    }
  }

  const source = readFileSync(new URL('../src/renderer/src/conversation-scroll.ts', import.meta.url), 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const exports = {}
  const module = { exports }
  new Script(output, { filename: 'conversation-scroll.ts' }).runInNewContext({
    exports,
    module,
    window: windowObj,
    ResizeObserver: class {
      constructor(callback) { resizeCallback = callback }
      observe() {}
      disconnect() { resizeCallback = null }
    },
    Math,
    Map,
    Array,
    JSON,
    Number
  })

  const controller = module.exports.attachConversationScroll(element, content, 'group:test', away => awayEvents.push(away))
  const getSnapshot = () => JSON.parse(storage.get('conversation.scroll.v1.group:test') ?? 'null')

  return {
    element,
    controller,
    emit,
    flushRafs,
    runTimers,
    triggerResize,
    setMessage,
    scrollToCalls,
    awayEvents,
    scrollEvents,
    getSnapshot,
    listenerCount: type => listeners.get(type)?.size ?? 0
  }
}

test('scrollToMessage smooth-scrolls upward, ignores resize snap-back mid-animation, and settles on anchor', () => {
  const h = createHarness({
    scrollHeight: 1600,
    clientHeight: 400,
    scrollTop: 1200,
    messages: [
      { id: 'm1', top: 300, height: 100 },
      { id: 'm2', top: 1450, height: 80 }
    ]
  })
  assert.equal(h.controller.scrollToMessage('m1'), true)
  // preferredOffset = min(96, max(24, (400 - 100) / 3)) = 96 -> nextTop = 300 - 96 = 204
  assert.equal(h.scrollToCalls.length, 1)
  assert.equal(h.scrollToCalls[0].top, 204)
  assert.equal(h.scrollToCalls[0].behavior, 'smooth')
  assert.equal(h.getSnapshot().stickToBottom, false)
  assert.equal(h.getSnapshot().anchorId, 'm1')
  assert.equal(h.getSnapshot().anchorOffset, 96)

  // Intermediate animation frame and streaming ResizeObserver tick must not snap back to bottom.
  h.element.scrollTop = 900
  h.emit('scroll')
  h.element.scrollHeight = 1800
  h.setMessage('m1', 340, 100)
  h.triggerResize()
  h.flushRafs()
  assert.equal(h.element.scrollTop, 900)
  assert.equal(h.getSnapshot().anchorId, 'm1')

  // Settling on scrollend realigns cleanly to m1's anchor after the earlier resize.
  h.emit('scrollend')
  assert.equal(h.element.scrollTop, 244)
  assert.equal(h.awayEvents.at(-1), true)
  assert.equal(h.listenerCount('wheel'), 0)
  h.controller.dispose()
})

test('user wheel input cancels programmatic lock so manual scroll position wins', () => {
  const h = createHarness({
    scrollHeight: 1600,
    clientHeight: 400,
    messages: [
      { id: 'm1', top: 300, height: 100 },
      { id: 'm2', top: 1450, height: 80 }
    ]
  })
  assert.equal(h.controller.scrollToMessage('m1'), true)
  h.emit('wheel')
  assert.equal(h.listenerCount('wheel'), 0)

  h.element.scrollTop = 760
  h.emit('scroll')
  h.flushRafs()
  assert.equal(h.getSnapshot().scrollTop, 760)
  assert.equal(h.getSnapshot().stickToBottom, false)
  h.controller.dispose()
})

test('scrollToMessage returns false for missing messages and respects reduced motion', () => {
  const h = createHarness({
    scrollHeight: 1600,
    clientHeight: 400,
    reducedMotion: true,
    messages: [{ id: 'm1', top: 300, height: 100 }]
  })
  assert.equal(h.controller.scrollToMessage('missing'), false)
  assert.equal(h.scrollToCalls.length, 0)

  assert.equal(h.controller.scrollToMessage('m1'), true)
  assert.equal(h.scrollToCalls.length, 0)
  assert.equal(h.element.scrollTop, 204)
  assert.equal(h.awayEvents.at(-1), true)
  h.controller.dispose()
})

test('scrollToMessage keeps stickToBottom when target is at bottom and toBottom cancels pending scroll', () => {
  const h = createHarness({
    scrollHeight: 1200,
    clientHeight: 400,
    messages: [
      { id: 'm1', top: 200, height: 100 },
      { id: 'm2', top: 1050, height: 120 }
    ]
  })
  assert.equal(h.controller.scrollToMessage('m2'), true)
  assert.equal(h.getSnapshot().stickToBottom, true)
  assert.equal(h.scrollToCalls.length, 0)

  // Queued resize frame before scrollToMessage must not overwrite target scrollTop.
  h.triggerResize()
  assert.equal(h.controller.scrollToMessage('m1'), true)
  assert.equal(h.scrollToCalls.at(-1).top, 104)
  h.flushRafs()
  assert.equal(h.element.scrollTop, 800)

  h.controller.toBottom()
  assert.equal(h.listenerCount('wheel'), 0)
  assert.equal(h.getSnapshot().stickToBottom, true)
  h.controller.dispose()
})
