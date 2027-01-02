import type { CommunityChatMessage, CommunityChatReplyPreview } from '@shared/community-chat'

// Match the backend's 120-code-point preview, including for unloaded originals.
function restoredPreview(message: CommunityChatMessage): CommunityChatReplyPreview {
  const chars = [...message.content]
  return {
    id: message.id,
    senderNickname: message.sender.nickname,
    content: chars.length > 120 ? chars.slice(0, 120).join('') + '…' : message.content,
    attachmentCount: message.attachments.length,
    deleted: false
  }
}

export function applyModeration(
  messages: CommunityChatMessage[],
  { deletedIds = [], deletedAt, restored = [] }: {
    deletedIds?: number[]
    deletedAt?: number
    restored?: CommunityChatMessage[]
  }
): CommunityChatMessage[] {
  if (!deletedIds.length && !restored.length) return messages
  const removed = new Set(deletedIds)
  const visible = new Map(restored.filter(item => !item.deleted).map(item => [item.id, item]))
  // Updating the loaded page in place preserves order, pagination and unread counts.
  return messages.map(item => {
    let next = visible.get(item.id) ?? item
    if (removed.has(item.id)) {
      const { mentions: _mentions, mentionAll: _mentionAll, ...rest } = item
      next = { ...rest, deleted: true, deletedAt: item.deletedAt ?? deletedAt, content: '', attachments: [] }
    }
    const quote = next.replyTo
    if (!quote) return next
    if (removed.has(quote.id)) {
      return { ...next, replyTo: { ...quote, deleted: true, content: '', attachmentCount: 0 } }
    }
    const original = visible.get(quote.id)
    return original ? { ...next, replyTo: restoredPreview(original) } : next
  })
}
