import assert from 'node:assert/strict'
import test from 'node:test'
import {
  COMPOSER_AUTO_MAX_HEIGHT,
  COMPOSER_MIN_HEIGHT,
  clampManualComposerHeight,
  computeComposerMaxHeight,
  resolveComposerHeight,
  shouldResetManualComposerHeight
} from '../src/renderer/src/components/chat/composerResize.ts'

test('auto-grow expands smoothly with content and caps at auto max height', () => {
  assert.deepEqual(
    resolveComposerHeight({ contentHeight: 38, manualHeight: null, maxHeight: 360 }),
    { height: COMPOSER_MIN_HEIGHT, scrollable: false }
  )
  assert.deepEqual(
    resolveComposerHeight({ contentHeight: 62, manualHeight: null, maxHeight: 360 }),
    { height: 62, scrollable: false }
  )
  assert.deepEqual(
    resolveComposerHeight({ contentHeight: 260, manualHeight: null, maxHeight: 360 }),
    { height: COMPOSER_AUTO_MAX_HEIGHT, scrollable: true }
  )
})

test('auto-grow respects a smaller viewport maxHeight than the default auto cap', () => {
  assert.deepEqual(
    resolveComposerHeight({ contentHeight: 160, manualHeight: null, maxHeight: 110 }),
    { height: 110, scrollable: true }
  )
})

test('manual height allows expanding beyond auto cap up to viewport maxHeight', () => {
  assert.deepEqual(
    resolveComposerHeight({ contentHeight: 42, manualHeight: 280, maxHeight: 360 }),
    { height: 280, scrollable: false }
  )
  assert.deepEqual(
    resolveComposerHeight({ contentHeight: 320, manualHeight: 280, maxHeight: 360 }),
    { height: 280, scrollable: true }
  )
  assert.deepEqual(
    resolveComposerHeight({ contentHeight: 100, manualHeight: 500, maxHeight: 300 }),
    { height: 300, scrollable: false }
  )
})

test('computeComposerMaxHeight preserves message list height and window ratio', () => {
  assert.equal(
    computeComposerMaxHeight({ chatHeight: 700, headerHeight: 64, composerChromeHeight: 52 }),
    420
  )
  assert.equal(
    computeComposerMaxHeight({ chatHeight: 320, headerHeight: 64, composerChromeHeight: 80 }),
    56
  )
  assert.equal(
    computeComposerMaxHeight({ chatHeight: 180, headerHeight: 64, composerChromeHeight: 80 }),
    COMPOSER_MIN_HEIGHT
  )
  assert.equal(
    computeComposerMaxHeight({ chatHeight: 0, headerHeight: 0, composerChromeHeight: 0 }),
    COMPOSER_AUTO_MAX_HEIGHT
  )
})

test('clampManualComposerHeight and reset snap behave predictably', () => {
  assert.equal(clampManualComposerHeight(10, 300), COMPOSER_MIN_HEIGHT)
  assert.equal(clampManualComposerHeight(450, 300), 300)
  assert.equal(clampManualComposerHeight(148.6, 300), 149)

  assert.equal(shouldResetManualComposerHeight(null, 42), false)
  assert.equal(shouldResetManualComposerHeight(44, 42), true)
  assert.equal(shouldResetManualComposerHeight(44, 84), false)
  assert.equal(shouldResetManualComposerHeight(120, 42), false)
})
