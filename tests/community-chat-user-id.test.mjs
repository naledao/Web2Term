import assert from 'node:assert/strict'
import test from 'node:test'
import { formatShortUserId } from '../src/renderer/src/components/chat/userId.ts'

test('shortens standard usr_ publicId to usr_ plus 6 chars', () => {
  assert.equal(
    formatShortUserId('usr_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'),
    'usr_9f8a7b'
  )
})

test('preserves already-short IDs and trims whitespace', () => {
  assert.equal(formatShortUserId('  usr_1234  '), 'usr_1234')
  assert.equal(formatShortUserId('usr_abcdef'), 'usr_abcdef')
  assert.equal(formatShortUserId('   '), '')
})

test('truncates non-standard long IDs to the same 10-char budget', () => {
  assert.equal(formatShortUserId('custom_account_987654321'), 'custom_acc')
})
