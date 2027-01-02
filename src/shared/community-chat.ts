export const COMMUNITY_CHAT_ROOM_ID = 'lobby'
export const COMMUNITY_CHAT_MAX_CHARS = 2000
export const COMMUNITY_CHAT_MAX_ATTACHMENTS = 6
export const COMMUNITY_CHAT_MAX_FILE_BYTES = 20 * 1024 * 1024
export const COMMUNITY_CHAT_MAX_DELETE_REASON = 200
export const COMMUNITY_CHAT_MAX_MENTIONS = 10

export type CommunityChatAttachmentKind = 'image' | 'file'

export interface CommunityChatAttachment {
  url: string
  name: string
  mimeType: string
  size: number
  kind: CommunityChatAttachmentKind
}

export interface CommunityChatMention {
  publicId: string
  nickname: string
}

export interface CommunityChatMember {
  publicId: string
  nickname: string
  avatarUrl: string | null
  role: string
  online: boolean
}

export interface CommunityChatMembersQuery {
  query?: string
  limit?: number
}

export interface CommunityChatMembersResponse {
  items: CommunityChatMember[]
  onlineUsers: number
  serverTime: number
}

export interface CommunityChatSender {
  publicId: string
  nickname: string
  avatarUrl: string | null
  role: string
}

export interface CommunityChatReplyPreview {
  id: number
  senderNickname: string
  content: string
  attachmentCount: number
  deleted: boolean
}

export interface CommunityChatMessage {
  id: number
  roomId: string
  sender: CommunityChatSender
  content: string
  attachments: CommunityChatAttachment[]
  mentions?: CommunityChatMention[]
  mentionAll?: boolean
  replyTo?: CommunityChatReplyPreview
  createdAt: number
  deleted: boolean
  deletedAt?: number
}

export interface CommunityChatRoom {
  id: string
  name: string
  description: string
  createdAt: number
}

export interface CommunityChatRoomOverview {
  room: CommunityChatRoom
  onlineUsers: number
  lastReadMessageId: number
  unreadCount: number
  unreadMentionCount: number
  unreadMentionMessageIds: number[]
  uploadsEnabled: boolean
  serverTime: number
}

export interface CommunityChatMessagesQuery {
  beforeId?: number
  limit?: number
}

export interface CommunityChatMessagesPage {
  items: CommunityChatMessage[]
  hasMore: boolean
  nextBeforeId: number | null
  onlineUsers: number
  serverTime: number
}

export interface CommunityChatSyncQuery {
  afterId: number
  deletedSince: number
  limit?: number
}

export interface CommunityChatSyncResponse {
  items: CommunityChatMessage[]
  deletedIds: number[]
  restored: CommunityChatMessage[]
  hasMore: boolean
  onlineUsers: number
  serverTime: number
}

export interface CommunityChatUploadDraft {
  uploadId?: string
  name: string
  mimeType: string
  data: Uint8Array
}

export interface CommunityChatSendDraft {
  content: string
  attachments?: CommunityChatAttachment[]
  replyToId?: number | null
  mentionPublicIds?: string[]
  mentionAll?: boolean
}

export interface CommunityChatDeleteRequest {
  messageId: number
  reason?: string
}

export interface CommunityChatDeleteResponse {
  messageId: number
  roomId: string
  deletedAt: number
  alreadyDeleted: boolean
}

export type CommunityChatConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'auth-required'

export interface CommunityChatBadgeState {
  unreadCount: number
  unreadMentionCount: number
  onlineUsers: number
  connectionStatus: CommunityChatConnectionStatus
}

export type CommunityChatPushEvent =
  | { type: 'connection.status'; status: CommunityChatConnectionStatus }
  | { type: 'presence.update'; roomId: string; onlineUsers: number }
  | { type: 'message.created'; message: CommunityChatMessage }
  | { type: 'message.restored'; message: CommunityChatMessage }
  | { type: 'message.deleted'; roomId: string; messageId: number; deletedAt: number }
  | { type: 'profile.updated'; publicId: string; nickname: string; avatarUrl: string | null }
  | { type: 'upload.progress'; uploadIds: string[]; loaded: number; total: number; percent: number; phase: 'uploading' | 'processing' }
  | { type: 'resync.needed'; reason: 'reconnected' }
  | { type: 'badge.updated'; badge: CommunityChatBadgeState }
  | { type: 'window.activated'; focusMessageId?: number }

export type CommunityChatResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; loginRequired?: boolean; forbidden?: boolean }

export function messageMentionsUser(
  message: Pick<CommunityChatMessage, 'mentions' | 'mentionAll' | 'deleted' | 'sender'>,
  publicId: string | null | undefined
): boolean {
  if (!publicId || message.deleted || message.sender.publicId === publicId) return false
  if (message.mentionAll) return true
  return Boolean(message.mentions?.some(item => item.publicId === publicId))
}
