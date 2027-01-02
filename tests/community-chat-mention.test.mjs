import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildDraftMentionToken,
  extractDraftMentions,
  findActiveMentionTrigger,
  insertMentionIntoDraft,
  matchesMentionAllQuery,
  mergeMentionCandidates,
  segmentMessageContent
} from '../src/renderer/src/components/chat/mention.ts'
import { messageMentionsUser } from '../src/shared/community-chat.ts'

test('findActiveMentionTrigger activates on valid @ boundaries and ignores emails', () => {
  assert.deepEqual(findActiveMentionTrigger('@', 1), { start: 0, end: 1, query: '' })
  assert.deepEqual(findActiveMentionTrigger('你好 @泥巴', 6), { start: 3, end: 6, query: '泥巴' })
  assert.deepEqual(findActiveMentionTrigger('你好@usr_a4', 9), { start: 2, end: 9, query: 'usr_a4' })
  assert.equal(findActiveMentionTrigger('foo@qq.com', 10), null)
  assert.equal(findActiveMentionTrigger('@泥巴 晚上好', 7), null)
})

test('buildDraftMentionToken disambiguates duplicate display nicknames with short user ID', () => {
  const first = buildDraftMentionToken('usr_aaaaaa1111111111', '11***@qq.com', [])
  assert.equal(first, '@11***@qq.com')
  const second = buildDraftMentionToken('usr_bbbbbb2222222222', '11***@qq.com', [
    { publicId: 'usr_aaaaaa1111111111', token: first }
  ])
  assert.equal(second, '@11***@qq.com(usr_bbbbbb)')
  // Picking the same user again reuses their existing token.
  assert.equal(
    buildDraftMentionToken('usr_aaaaaa1111111111', '11***@qq.com', [
      { publicId: 'usr_aaaaaa1111111111', token: first }
    ]),
    '@11***@qq.com'
  )
})

test('insertMentionIntoDraft and extractDraftMentions track edits and admin @all cleanly', () => {
  const inserted = insertMentionIntoDraft('问一下 @泥', 4, 6, '@泥巴')
  assert.equal(inserted.nextDraft, '问一下 @泥巴 ')
  assert.equal(inserted.nextCaret, 8)

  const tracked = [
    { publicId: 'usr_a86c93000000', token: '@泥巴' },
    { publicId: 'usr_ea5154000000', token: '@ni***@163.com' }
  ]
  assert.deepEqual(extractDraftMentions('@泥巴 @所有人 测试', tracked, true), {
    mentionPublicIds: ['usr_a86c93000000'],
    mentionAll: true
  })
  // Non-admins never emit mentionAll even if they type @所有人.
  assert.deepEqual(extractDraftMentions('@泥巴 @所有人 测试', tracked, false), {
    mentionPublicIds: ['usr_a86c93000000'],
    mentionAll: false
  })
  // Deleting the mention text drops it from outbound mentions.
  assert.deepEqual(extractDraftMentions('普通消息', tracked, true), {
    mentionPublicIds: [],
    mentionAll: false
  })
  // Prefix nickname collision, disambiguated duplicate removal, email, and URLs must not false-match.
  const collisionTracked = [
    { publicId: 'usr_aaaa00000000', token: '@小王' },
    { publicId: 'usr_bbbb00000000', token: '@小王子' },
    { publicId: 'usr_cccc00000000', token: '@11***@qq.com' },
    { publicId: 'usr_dddd00000000', token: '@11***@qq.com(usr_dddd00)' },
    { publicId: 'usr_eeee00000000', token: '@qq' }
  ]
  assert.deepEqual(
    extractDraftMentions('@小王子 @11***@qq.com(usr_dddd00) foo@qq.com https://example.com/@小王/@所有人', collisionTracked, true),
    {
      mentionPublicIds: ['usr_bbbb00000000', 'usr_dddd00000000'],
      mentionAll: false
    }
  )
})

test('segmentMessageContent highlights structured mentions including masked-email nicknames without breaking URLs', () => {
  const segments = segmentMessageContent(
    '@11***@qq.com 请看 https://example.com/@ignored 和 @所有人',
    [{ publicId: 'usr_a464cf000000', nickname: '11***@qq.com' }],
    true,
    'usr_a464cf000000',
    'usr_admin0000000'
  )
  assert.deepEqual(segments, [
    { type: 'mention', text: '@11***@qq.com', publicId: 'usr_a464cf000000', isAll: false, isSelf: true },
    { type: 'text', text: ' 请看 ' },
    { type: 'link', text: 'https://example.com/@ignored' },
    { type: 'text', text: ' 和 ' },
    { type: 'mention', text: '@所有人', publicId: null, isAll: true, isSelf: true }
  ])

  // Sender's own @all is not highlighted as targeting self, and short nickname does not split longer @tokens.
  const ownAllAndBoundary = segmentMessageContent(
    '@所有人 @ab @abc',
    [{ publicId: 'usr_ab0000000000', nickname: 'ab' }],
    true,
    'usr_admin0000000',
    'usr_admin0000000'
  )
  assert.deepEqual(ownAllAndBoundary, [
    { type: 'mention', text: '@所有人', publicId: null, isAll: true, isSelf: false },
    { type: 'text', text: ' ' },
    { type: 'mention', text: '@ab', publicId: 'usr_ab0000000000', isAll: false, isSelf: false },
    { type: 'text', text: ' @abc' }
  ])
})

test('mergeMentionCandidates merges remote online members with local speakers and excludes self', () => {
  const remote = [
    { publicId: 'usr_self000000', nickname: '自己', avatarUrl: null, role: 'USER', online: true },
    { publicId: 'usr_online0001', nickname: '泥巴', avatarUrl: null, role: 'ADMIN', online: true }
  ]
  const msgs = [
    {
      id: 1,
      roomId: 'lobby',
      sender: { publicId: 'usr_local00002', nickname: '11***@qq.com', avatarUrl: null, role: 'USER' },
      content: 'hi',
      attachments: [],
      createdAt: 1,
      deleted: false
    }
  ]
  const all = mergeMentionCandidates(remote, msgs, '', 'usr_self000000')
  assert.deepEqual(all.map(m => m.publicId), ['usr_online0001', 'usr_local00002'])
  assert.equal(matchesMentionAllQuery('all'), true)
  assert.equal(matchesMentionAllQuery('所有'), true)
  assert.equal(matchesMentionAllQuery('泥巴'), false)
})

test('messageMentionsUser matches direct mentions and @all while ignoring self and deleted messages', () => {
  const base = {
    sender: { publicId: 'usr_admin', nickname: 'Admin', avatarUrl: null, role: 'ADMIN' },
    deleted: false,
    mentions: [{ publicId: 'usr_me', nickname: 'Me' }],
    mentionAll: false
  }
  assert.equal(messageMentionsUser(base, 'usr_me'), true)
  assert.equal(messageMentionsUser(base, 'usr_other'), false)
  assert.equal(messageMentionsUser({ ...base, mentionAll: true }, 'usr_other'), true)
  assert.equal(messageMentionsUser({ ...base, mentionAll: true }, 'usr_admin'), false)
  assert.equal(messageMentionsUser({ ...base, deleted: true }, 'usr_me'), false)
})
