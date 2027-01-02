import assert from 'node:assert/strict'
import test from 'node:test'
import { applyModeration } from '../src/renderer/src/components/chat/messageModeration.ts'

const original = {
  id: 10, roomId: 'lobby', sender: { nickname: 'Alex' }, createdAt: 100,
  deleted: false, content: '原文😊', attachments: [{ name: 'a.png' }]
}
const reply = {
  ...original, id: 11, content: '回复', attachments: [],
  replyTo: { id: 10, senderNickname: 'Alex', content: original.content, attachmentCount: 1, deleted: false }
}

test('deleting and restoring keeps the original position and updates every quote', () => {
  const messages = [original, reply, { ...reply, id: 12 }]
  const deleted = applyModeration(messages, { deletedIds: [10], deletedAt: 200 })
  assert.equal(deleted[0].content, '')
  assert.deepEqual(deleted[0].attachments, [])
  assert.equal(deleted[0].deletedAt, 200)
  for (const item of deleted.slice(1)) {
    assert.deepEqual(item.replyTo, { ...reply.replyTo, content: '', attachmentCount: 0, deleted: true })
  }
  const restored = applyModeration(deleted, { restored: [original] })
  assert.deepEqual(restored, messages)
  assert.deepEqual(applyModeration(restored, { restored: [original] }), messages)
})

test('a restored original outside the loaded page only updates its preview, counting Unicode code points', () => {
  const deleted = applyModeration([reply], { deletedIds: [10] })
  const long = { ...original, content: '😊'.repeat(121) }
  const result = applyModeration(deleted, { restored: [long] })
  assert.deepEqual(result.map(item => item.id), [11])
  assert.deepEqual(result[0].replyTo, { ...reply.replyTo, content: '😊'.repeat(120) + '…' })
})

test('a re-deleted message stays hidden even if synchronizing a restored reply', () => {
  const result = applyModeration([original, reply], { deletedIds: [10], restored: [original, reply] })
  assert.equal(result[0].deleted, true)
  assert.equal(result[0].content, '')
  assert.equal(result[1].replyTo.deleted, true)
  assert.equal(result[1].replyTo.content, '')
  assert.equal(result[1].replyTo.attachmentCount, 0)
})
