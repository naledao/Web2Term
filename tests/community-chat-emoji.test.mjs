import assert from 'node:assert/strict'
import test from 'node:test'
import { emojiGroups, emojiLabel, recentEmoji, searchEmoji } from '../src/renderer/src/components/chat/emoji.ts'

test('each picker entry has a label and represents one unique grapheme', () => {
  const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })
  const symbols = Object.values(emojiGroups).flatMap(group => Object.keys(group))
  assert.equal(new Set(symbols).size, symbols.length)
  for (const symbol of symbols) {
    assert.equal([...segmenter.segment(symbol)].length, 1, symbol)
    assert.notEqual(emojiLabel(symbol), symbol)
  }
})

test('search matches Chinese keywords, English aliases and complete emoji sequences', () => {
  assert.deepEqual(searchEmoji(' 点赞 '), ['👍'])
  assert.deepEqual(searchEmoji('bug'), ['🐛'])
  assert.deepEqual(searchEmoji('程序员'), ['👨‍💻', '👩‍💻'])
  assert.deepEqual(searchEmoji('❤️‍🔥'), ['❤️‍🔥'])
  assert.ok(searchEmoji('笑').includes('😂'))
  assert.deepEqual(searchEmoji('不存在的表情'), [])
})

test('recent picks ignore invalid data and keep the eight most recent distinct symbols', () => {
  assert.deepEqual(recentEmoji(null), [])
  assert.deepEqual(recentEmoji({}), [])
  assert.deepEqual(recentEmoji(['👩‍💻', 1, null, 'other', '👍', '👩‍💻', '❤️']), ['👩‍💻', '👍', '❤️'])
  const previous = ['😂', '❤️', '👍', '🙌', '🥳', '👋', '☕', '🚀']
  assert.deepEqual(recentEmoji(['👍', ...previous]), ['👍', '😂', '❤️', ...previous.slice(3)])
  assert.deepEqual(recentEmoji(['🐱', ...previous]), ['🐱', ...previous.slice(0, 7)])
})
