import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, ClipboardEvent, CSSProperties, DragEvent, JSX, KeyboardEvent, MouseEvent, PointerEvent } from 'react'
import type { WindowAppearance } from '@shared/appearance'
import {
  COMMUNITY_CHAT_MAX_ATTACHMENTS,
  COMMUNITY_CHAT_MAX_CHARS,
  COMMUNITY_CHAT_MAX_DELETE_REASON,
  COMMUNITY_CHAT_MAX_FILE_BYTES,
  messageMentionsUser
} from '@shared/community-chat'
import type {
  CommunityChatAttachment,
  CommunityChatConnectionStatus,
  CommunityChatMember,
  CommunityChatMessage,
  CommunityChatRoom,
  CommunityChatUploadDraft
} from '@shared/community-chat'
import {
  COMMUNITY_STICKER_FAVORITE_MAX,
  COMMUNITY_STICKER_RECENT_MAX,
  attachmentToStickerItem,
  findPrimaryStickerAttachment,
  isStickerOnlyMessage,
  stickerToAttachment,
  type CommunityStickerItem
} from '@shared/community-stickers'
import WorkspaceIcon from '../WorkspaceIcon'
import BackendLoginForm from '../BackendLoginForm'
import { useBackendAccount } from '../account/useBackendAccount'
import EmojiPicker from './EmojiPicker'
import MentionPicker from './MentionPicker'
import type { MentionPickerOption } from './MentionPicker'
import {
  COMPOSER_AUTO_MAX_HEIGHT,
  COMPOSER_MIN_HEIGHT,
  clampManualComposerHeight,
  computeComposerMaxHeight,
  resolveComposerHeight,
  shouldResetManualComposerHeight
} from './composerResize'
import {
  MENTION_ALL_TOKEN,
  buildDraftMentionToken,
  extractDraftMentions,
  findActiveMentionTrigger,
  insertMentionIntoDraft,
  matchesMentionAllQuery,
  mergeMentionCandidates,
  segmentMessageContent
} from './mention'
import type { ActiveMentionTrigger, DraftMentionEntry } from './mention'
import { applyModeration } from './messageModeration'
import {
  favoriteStickersStorageKey,
  isStickerFavorited,
  pushRecentSticker,
  readStoredStickers,
  recentStickersStorageKey,
  toggleFavoriteSticker,
  writeStoredStickers
} from './stickers'
import { formatShortUserId } from './userId'
import './CommunityChatApp.css'

const PAGE_LIMIT = 50

interface StagedFile {
  id: string
  file: File
  isImage: boolean
  previewUrl: string | null
  status: 'uploading' | 'ready' | 'error'
  progress: number
  phase: 'uploading' | 'processing'
  uploaded: CommunityChatAttachment | null
  error?: string
}

interface ContextMenuState {
  x: number
  y: number
  messageId: number
}

function formatTime(ms: number): string {
  const date = new Date(ms)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) {
    return date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
  }
  return date.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function mergeMessages(prev: CommunityChatMessage[], incoming: CommunityChatMessage[]): CommunityChatMessage[] {
  if (!incoming.length) return prev
  const map = new Map<number, CommunityChatMessage>()
  for (const item of prev) map.set(item.id, item)
  for (const item of incoming) map.set(item.id, item)
  return [...map.values()].sort((a, b) => a.id - b.id)
}

function Avatar({
  nickname,
  avatarUrl,
  onPreview
}: {
  nickname: string
  avatarUrl: string | null
  onPreview?: (url: string, name: string) => void
}): JSX.Element {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [avatarUrl])
  const initial = [...(nickname.trim() || '?')][0]?.toUpperCase() ?? '?'
  const hasImage = !failed && Boolean(avatarUrl && /^https?:\/\//i.test(avatarUrl))
  if (hasImage && onPreview && avatarUrl) {
    const label = `${nickname || '用户'} 的头像`
    return (
      <button
        type="button"
        className="cchat__avatar cchat__avatar--clickable"
        title={`点击预览：${label}`}
        aria-label={`预览 ${label}`}
        onClick={() => onPreview(avatarUrl, label)}
      >
        <img src={avatarUrl} alt={label} onError={() => setFailed(true)} />
      </button>
    )
  }
  return (
    <span className="cchat__avatar" aria-hidden="true">
      {hasImage && avatarUrl
        ? <img src={avatarUrl} alt="" onError={() => setFailed(true)} />
        : initial}
    </span>
  )
}

export default function CommunityChatApp({
  theme,
  appearance
}: {
  theme: 'light' | 'dark'
  appearance: WindowAppearance
}): JSX.Element {
  const { auth, error: authError, refresh: refreshAuth } = useBackendAccount()
  const [forceLogin, setForceLogin] = useState(false)
  const [loginBusy, setLoginBusy] = useState(false)

  const [room, setRoom] = useState<CommunityChatRoom | null>(null)
  const [uploadsEnabled, setUploadsEnabled] = useState(false)
  const [onlineUsers, setOnlineUsers] = useState(0)
  const [connectionStatus, setConnectionStatus] = useState<CommunityChatConnectionStatus>('disconnected')

  const [messages, setMessages] = useState<CommunityChatMessage[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [nextBeforeId, setNextBeforeId] = useState<number | null>(null)
  const [initialLoading, setInitialLoading] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState('')
  const [unreadBelow, setUnreadBelow] = useState(0)
  const [unreadMentionIds, setUnreadMentionIds] = useState<number[]>([])

  const [draft, setDraft] = useState('')
  const [trackedMentions, setTrackedMentions] = useState<DraftMentionEntry[]>([])
  const [mentionTrigger, setMentionTrigger] = useState<ActiveMentionTrigger | null>(null)
  const [mentionMembers, setMentionMembers] = useState<CommunityChatMember[]>([])
  const [mentionLoading, setMentionLoading] = useState(false)
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0)
  const [stagedFiles, setStagedFiles] = useState<StagedFile[]>([])
  const [reply, setReply] = useState<{ id: number; nickname: string } | null>(null)
  const replyTarget = reply && messages.find(item => item.id === reply.id)
  const [sending, setSending] = useState(false)
  const [manualComposerHeight, setManualComposerHeight] = useState<number | null>(null)
  const [composerResizing, setComposerResizing] = useState(false)
  const [composerHeightDisplay, setComposerHeightDisplay] = useState(COMPOSER_MIN_HEIGHT)
  const [composerMaxHeight, setComposerMaxHeight] = useState(COMPOSER_AUTO_MAX_HEIGHT)
  const composerInputId = useId()

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const menuMessage = contextMenu && messages.find(item => item.id === contextMenu.messageId)
  const [pendingAction, setPendingAction] = useState<{ id: number; restore: boolean } | null>(null)
  const pendingMessage = pendingAction && messages.find(item => item.id === pendingAction.id && item.deleted === pendingAction.restore)
  const [deleteReason, setDeleteReason] = useState('')
  const [moderating, setModerating] = useState(false)
  const [moderationError, setModerationError] = useState('')
  const [previewImage, setPreviewImage] = useState<{ url: string; name: string } | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const [profileNickname, setProfileNickname] = useState('')
  const [profileBusy, setProfileBusy] = useState(false)
  const [avatarUploadProgress, setAvatarUploadProgress] = useState<{ percent: number; phase: 'uploading' | 'processing' } | null>(null)
  const [profileError, setProfileError] = useState('')
  const [profileNotice, setProfileNotice] = useState('')
  const [highlightedMessageId, setHighlightedMessageId] = useState<number | null>(null)
  const [jumpingMessageId, setJumpingMessageId] = useState<number | null>(null)
  const [copiedIdKey, setCopiedIdKey] = useState<string | null>(null)
  const [favoriteStickers, setFavoriteStickers] = useState<CommunityStickerItem[]>([])
  const [recentStickers, setRecentStickers] = useState<CommunityStickerItem[]>([])

  const chatRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const listContentRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const manualComposerHeightRef = useRef<number | null>(null)
  const composerDragRef = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null)
  const pendingScrollAdjustRef = useRef<{ prevHeight: number; prevTop: number } | null>(null)
  const shouldScrollToBottomRef = useRef(false)
  const stickToBottomRef = useRef(true)
  const expectedScrollTopRef = useRef<number | null>(null)
  const smoothScrollTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const copiedIdTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastSyncAtRef = useRef(0)
  const messagesRef = useRef<CommunityChatMessage[]>([])
  const hasMoreRef = useRef(false)
  const nextBeforeIdRef = useRef<number | null>(null)
  const stagedFilesRef = useRef<StagedFile[]>([])
  const uploadEpochRef = useRef(0)
  const mentionFetchSeqRef = useRef(0)
  const handleJumpToMessageRef = useRef<(targetId: number) => Promise<void>>(async () => {})
  const initialFocusMessageIdRef = useRef<number | null>((() => {
    const raw = new URLSearchParams(window.location.search).get('focusMessageId')
    if (!raw || !/^[1-9]\d{0,15}$/.test(raw)) return null
    const id = Number(raw)
    return Number.isSafeInteger(id) && id > 0 ? id : null
  })())

  messagesRef.current = messages
  hasMoreRef.current = hasMore
  nextBeforeIdRef.current = nextBeforeId
  stagedFilesRef.current = stagedFiles
  manualComposerHeightRef.current = manualComposerHeight

  const signedIn = auth?.status === 'signed-in' && !forceLogin
  const currentUser = signedIn ? auth.user : null
  const isAdmin = currentUser?.role === 'ADMIN'
  const accountKey = signedIn ? `${auth?.backendUrl ?? ''}|${currentUser?.publicId ?? ''}` : ''

  const isNearBottom = useCallback((): boolean => {
    const el = listRef.current
    if (!el) return true
    return el.scrollHeight - el.scrollTop - el.clientHeight < 96
  }, [])

  const clearSmoothScroll = useCallback((): void => {
    if (smoothScrollTimerRef.current !== undefined) {
      clearTimeout(smoothScrollTimerRef.current)
      smoothScrollTimerRef.current = undefined
    }
  }, [])

  const pinToBottom = useCallback((): void => {
    const el = listRef.current
    if (!el) return
    clearSmoothScroll()
    el.scrollTop = el.scrollHeight
    expectedScrollTopRef.current = el.scrollTop
    setUnreadBelow(0)
  }, [clearSmoothScroll])

  const scrollToBottom = useCallback((smooth = false): void => {
    const el = listRef.current
    if (!el) return
    stickToBottomRef.current = true
    if (smooth) {
      clearSmoothScroll()
      expectedScrollTopRef.current = null
      smoothScrollTimerRef.current = setTimeout(() => {
        smoothScrollTimerRef.current = undefined
        if (stickToBottomRef.current) {
          pinToBottom()
          pruneVisibleUnreadMentions()
        }
      }, 800)
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
      setUnreadBelow(0)
      return
    }
    pinToBottom()
  }, [clearSmoothScroll, pinToBottom])

  const markLatestRead = useCallback((list: CommunityChatMessage[]): void => {
    const latest = list[list.length - 1]
    if (!latest) return
    void window.api.markCommunityChatRead(latest.id)
  }, [])

  const pruneVisibleUnreadMentions = useCallback((): void => {
    const container = listRef.current
    if (!container) return
    const viewRect = container.getBoundingClientRect()
    if (viewRect.height <= 0) return
    setUnreadMentionIds(prev => {
      if (prev.length === 0) return prev
      let changed = false
      const next = prev.filter(id => {
        const el = container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
        if (!el) return true
        const rect = el.getBoundingClientRect()
        const visible = rect.bottom > viewRect.top + 8 && rect.top < viewRect.bottom - 8
        if (visible) {
          changed = true
          return false
        }
        return true
      })
      return changed ? next : prev
    })
  }, [])

  const handleAuthFailure = useCallback((message: string): void => {
    setForceLogin(true)
    setError(message)
  }, [])

  const loadInitial = useCallback(async (): Promise<void> => {
    if (!signedIn) return
    setInitialLoading(true)
    setError('')
    try {
      const [overviewRes, pageRes, badge] = await Promise.all([
        window.api.getCommunityChatRoom(),
        window.api.listCommunityChatMessages({ limit: PAGE_LIMIT }),
        window.api.getCommunityChatBadge()
      ])
      setConnectionStatus(badge.connectionStatus)
      if (!overviewRes.ok) {
        if (overviewRes.loginRequired) handleAuthFailure(overviewRes.message)
        else setError(overviewRes.message)
        return
      }
      if (!pageRes.ok) {
        if (pageRes.loginRequired) handleAuthFailure(pageRes.message)
        else setError(pageRes.message)
        return
      }
      setRoom(overviewRes.value.room)
      setUploadsEnabled(overviewRes.value.uploadsEnabled)
      setOnlineUsers(pageRes.value.onlineUsers)
      lastSyncAtRef.current = pageRes.value.serverTime
      setMessages(pageRes.value.items)
      setHasMore(pageRes.value.hasMore)
      setNextBeforeId(pageRes.value.nextBeforeId)
      setUnreadBelow(0)
      const pendingFocus = initialFocusMessageIdRef.current
      if (pendingFocus !== null) {
        initialFocusMessageIdRef.current = null
        setUnreadMentionIds(overviewRes.value.unreadMentionMessageIds.filter(id => id !== pendingFocus))
        stickToBottomRef.current = false
        shouldScrollToBottomRef.current = false
        markLatestRead(pageRes.value.items)
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            void handleJumpToMessageRef.current(pendingFocus)
          })
        })
      } else {
        setUnreadMentionIds(overviewRes.value.unreadMentionMessageIds)
        stickToBottomRef.current = true
        shouldScrollToBottomRef.current = true
        markLatestRead(pageRes.value.items)
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            pruneVisibleUnreadMentions()
          })
        })
      }
    } catch {
      setError('加载群聊失败，请重试。')
    } finally {
      setInitialLoading(false)
    }
  }, [signedIn, handleAuthFailure, markLatestRead, pruneVisibleUnreadMentions])

  const loadOlder = useCallback(async (): Promise<void> => {
    if (!signedIn || loadingOlder || !hasMore || !nextBeforeId) return
    const el = listRef.current
    const snapshot = el ? { prevHeight: el.scrollHeight, prevTop: el.scrollTop } : null
    setLoadingOlder(true)
    try {
      const res = await window.api.listCommunityChatMessages({ beforeId: nextBeforeId, limit: PAGE_LIMIT })
      if (!res.ok) {
        if (res.loginRequired) handleAuthFailure(res.message)
        else setError(res.message)
        return
      }
      if (snapshot) pendingScrollAdjustRef.current = snapshot
      setMessages(prev => mergeMessages(res.value.items, prev))
      setHasMore(res.value.hasMore)
      setNextBeforeId(res.value.nextBeforeId)
      setOnlineUsers(res.value.onlineUsers)
    } catch {
      setError('加载历史消息失败，请重试。')
    } finally {
      setLoadingOlder(false)
    }
  }, [signedIn, loadingOlder, hasMore, nextBeforeId, handleAuthFailure])

  const syncAfterReconnect = useCallback(async (): Promise<void> => {
    if (!signedIn) return
    const list = messagesRef.current
    const latestId = list.length ? list[list.length - 1].id : 0
    if (latestId === 0) {
      void loadInitial()
      return
    }
    const deletedSince = Math.max(0, lastSyncAtRef.current - 5_000)
    const res = await window.api.syncCommunityChatMessages({
      afterId: latestId,
      deletedSince,
      limit: 100
    })
    if (!res.ok) {
      if (res.loginRequired) handleAuthFailure(res.message)
      return
    }
    lastSyncAtRef.current = res.value.serverTime
    setOnlineUsers(res.value.onlineUsers)
    if (res.value.hasMore) {
      void loadInitial()
      return
    }
    const stick = stickToBottomRef.current || isNearBottom()
    setMessages(prev => applyModeration(mergeMessages(prev, res.value.items), res.value))
    if (res.value.deletedIds.length > 0) {
      const deletedSet = new Set(res.value.deletedIds)
      setUnreadMentionIds(prev => prev.filter(id => !deletedSet.has(id)))
    }
    if (res.value.items.length > 0) {
      if (stick) {
        stickToBottomRef.current = true
        shouldScrollToBottomRef.current = true
        markLatestRead(res.value.items)
      } else {
        setUnreadBelow(n => n + res.value.items.length)
        const mentioned = res.value.items
          .filter(item => messageMentionsUser(item, currentUser?.publicId))
          .map(item => item.id)
        if (mentioned.length > 0) {
          setUnreadMentionIds(prev => [...new Set([...prev, ...mentioned])].sort((a, b) => a - b))
        }
      }
    }
  }, [signedIn, currentUser?.publicId, loadInitial, handleAuthFailure, isNearBottom, markLatestRead])

  // Clear local forceLogin once auth state becomes signed-in again.
  useEffect(() => {
    if (auth?.status === 'signed-in') setForceLogin(false)
  }, [auth?.status, auth?.backendUrl, auth?.expiresAt])

  // Reload whenever signed-in account changes.
  useEffect(() => {
    setFavoriteStickers(accountKey ? readStoredStickers(favoriteStickersStorageKey(accountKey), COMMUNITY_STICKER_FAVORITE_MAX) : [])
    setRecentStickers(accountKey ? readStoredStickers(recentStickersStorageKey(accountKey), COMMUNITY_STICKER_RECENT_MAX) : [])
    uploadEpochRef.current += 1
    for (const item of stagedFilesRef.current) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
    }
    setStagedFiles([])
    setReply(null)
    setContextMenu(null)
    setPendingAction(null)
    setUnreadMentionIds([])
    setTrackedMentions([])
    setMentionTrigger(null)
    setMentionMembers([])
    if (!signedIn) {
      setMessages([])
      setRoom(null)
      setHasMore(false)
      setNextBeforeId(null)
      return
    }
    void loadInitial()
  }, [signedIn, accountKey, loadInitial])

  // Subscribe to real-time main-process WebSocket push events.
  useEffect(() => {
    if (!signedIn) return
    return window.api.onCommunityChatEvent(event => {
      switch (event.type) {
        case 'connection.status':
          setConnectionStatus(event.status)
          if (event.status === 'auth-required') {
            handleAuthFailure('登录已失效，请重新登录。')
          }
          break
        case 'presence.update':
          setOnlineUsers(event.onlineUsers)
          break
        case 'message.created': {
          const stick = stickToBottomRef.current || isNearBottom()
          const fromSelf = event.message.sender.publicId === currentUser?.publicId
          const mentionsMe = messageMentionsUser(event.message, currentUser?.publicId)
          setMessages(prev => mergeMessages(prev, [event.message]))
          if (stick || fromSelf) {
            stickToBottomRef.current = true
            shouldScrollToBottomRef.current = true
            if (document.hasFocus()) {
              void window.api.markCommunityChatRead(event.message.id)
            } else if (mentionsMe) {
              setUnreadMentionIds(prev => (prev.includes(event.message.id) ? prev : [...prev, event.message.id]))
            }
          } else {
            setUnreadBelow(n => n + 1)
            if (mentionsMe) {
              setUnreadMentionIds(prev => (prev.includes(event.message.id) ? prev : [...prev, event.message.id]))
            }
          }
          break
        }
        case 'message.deleted':
          setMessages(prev => applyModeration(prev, { deletedIds: [event.messageId], deletedAt: event.deletedAt }))
          setUnreadMentionIds(prev => prev.filter(id => id !== event.messageId))
          break
        case 'message.restored':
          setMessages(prev => applyModeration(prev, { restored: [event.message] }))
          break
        case 'profile.updated':
          setMessages(prev => {
            let changed = false
            const next = prev.map(item => {
              if (item.sender.publicId !== event.publicId) return item
              changed = true
              return {
                ...item,
                sender: {
                  ...item.sender,
                  nickname: event.nickname,
                  avatarUrl: event.avatarUrl
                }
              }
            })
            return changed ? next : prev
          })
          break
        case 'upload.progress': {
          const idSet = new Set(event.uploadIds)
          setStagedFiles(prev => {
            let changed = false
            const next = prev.map(entry => {
              if (!idSet.has(entry.id) || entry.status !== 'uploading') return entry
              if (entry.progress === event.percent && entry.phase === event.phase) return entry
              changed = true
              return { ...entry, progress: event.percent, phase: event.phase }
            })
            return changed ? next : prev
          })
          break
        }
        case 'resync.needed':
          void syncAfterReconnect()
          break
        case 'badge.updated':
          setOnlineUsers(event.badge.onlineUsers)
          setConnectionStatus(event.badge.connectionStatus)
          break
        case 'window.activated':
          if (event.focusMessageId) {
            setUnreadMentionIds(prev => prev.filter(id => id !== event.focusMessageId))
            if (messagesRef.current.length === 0) {
              initialFocusMessageIdRef.current = event.focusMessageId
            } else {
              markLatestRead(messagesRef.current)
              void handleJumpToMessageRef.current(event.focusMessageId)
            }
          } else {
            stickToBottomRef.current = true
            pinToBottom()
            markLatestRead(messagesRef.current)
            requestAnimationFrame(() => pruneVisibleUnreadMentions())
          }
          break
      }
    })
  }, [signedIn, currentUser?.publicId, handleAuthFailure, isNearBottom, markLatestRead, pinToBottom, pruneVisibleUnreadMentions, syncAfterReconnect])

  // Mark messages read when focusing the chat window.
  useEffect(() => {
    if (!signedIn) return
    const onFocus = (): void => {
      if (stickToBottomRef.current) {
        pinToBottom()
        markLatestRead(messagesRef.current)
      } else if (isNearBottom()) {
        markLatestRead(messagesRef.current)
      }
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [signedIn, isNearBottom, markLatestRead, pinToBottom])

  // Keep pinned to bottom when async images, fonts, or window geometry change list height.
  useEffect(() => {
    if (!signedIn) return
    const viewport = listRef.current
    const content = listContentRef.current
    if (!viewport || !content) return
    const observer = new ResizeObserver(() => {
      if (pendingScrollAdjustRef.current || smoothScrollTimerRef.current !== undefined) return
      if (stickToBottomRef.current) pinToBottom()
    })
    observer.observe(viewport)
    observer.observe(content)
    return () => observer.disconnect()
  }, [signedIn, pinToBottom])

  // Keep scroll anchored when prepending older messages or stick to bottom for new ones.
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    if (pendingScrollAdjustRef.current) {
      const { prevHeight, prevTop } = pendingScrollAdjustRef.current
      pendingScrollAdjustRef.current = null
      el.scrollTop = prevTop + (el.scrollHeight - prevHeight)
      expectedScrollTopRef.current = el.scrollTop
      return
    }
    if (shouldScrollToBottomRef.current) {
      shouldScrollToBottomRef.current = false
      pinToBottom()
    }
  }, [messages, pinToBottom])

  // Close context menu or preview on Escape / outside click.
  useEffect(() => {
    if (!contextMenu && !previewImage) return
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setContextMenu(null)
        setPreviewImage(null)
      }
    }
    const onPointerDown = (): void => setContextMenu(null)
    window.addEventListener('keydown', onKeyDown)
    if (contextMenu) window.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (contextMenu) window.removeEventListener('mousedown', onPointerDown)
    }
  }, [contextMenu, previewImage])

  // Clean up object URLs and timers on unmount.
  useEffect(() => {
    return () => {
      clearTimeout(highlightTimerRef.current)
      clearTimeout(copiedIdTimerRef.current)
      clearSmoothScroll()
      for (const item of stagedFilesRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
      }
    }
  }, [clearSmoothScroll])

  const scrollAndHighlightMessage = useCallback((messageId: number): boolean => {
    const container = listRef.current
    if (!container) return false
    const target = container.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`)
    if (!target) return false
    clearSmoothScroll()
    stickToBottomRef.current = false
    expectedScrollTopRef.current = null
    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    clearTimeout(highlightTimerRef.current)
    setHighlightedMessageId(null)
    requestAnimationFrame(() => {
      setHighlightedMessageId(messageId)
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedMessageId(curr => (curr === messageId ? null : curr))
      }, 2_200)
    })
    return true
  }, [])

  const handleJumpToMessage = useCallback(async (targetId: number): Promise<void> => {
    if (jumpingMessageId !== null) return
    if (scrollAndHighlightMessage(targetId)) return

    // Original message is older than the currently loaded window: load older pages until found.
    setJumpingMessageId(targetId)
    setError('')
    try {
      let cursor = nextBeforeIdRef.current
      let more = hasMoreRef.current
      let found = false
      const collected: CommunityChatMessage[] = []
      const maxPages = 10

      for (let page = 0; page < maxPages && more && cursor; page++) {
        const res = await window.api.listCommunityChatMessages({ beforeId: cursor, limit: PAGE_LIMIT })
        if (!res.ok) {
          if (res.loginRequired) handleAuthFailure(res.message)
          else setError(res.message)
          return
        }
        collected.push(...res.value.items)
        more = res.value.hasMore
        cursor = res.value.nextBeforeId
        if (res.value.items.some(item => item.id === targetId)) {
          found = true
          break
        }
        if (res.value.items.length === 0 || res.value.items[0].id < targetId) {
          break
        }
      }

      if (collected.length > 0) {
        setMessages(prev => mergeMessages(collected, prev))
        setHasMore(more)
        setNextBeforeId(cursor)
      }

      if (found) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            scrollAndHighlightMessage(targetId)
          })
        })
      } else {
        setError('未在近期历史中找到对应的原始消息，可继续向上滚动加载更多历史。')
      }
    } catch {
      setError('定位原始消息失败，请重试。')
    } finally {
      setJumpingMessageId(null)
    }
  }, [jumpingMessageId, scrollAndHighlightMessage, handleAuthFailure])
  handleJumpToMessageRef.current = handleJumpToMessage

  const handleListScroll = (): void => {
    const el = listRef.current
    if (!el) return
    if (contextMenu) setContextMenu(null)
    if (expectedScrollTopRef.current !== null && Math.abs(el.scrollTop - expectedScrollTopRef.current) < 2) {
      return
    }
    expectedScrollTopRef.current = null
    const near = isNearBottom()
    if (smoothScrollTimerRef.current !== undefined) {
      if (near) {
        clearSmoothScroll()
        stickToBottomRef.current = true
        setUnreadBelow(0)
        markLatestRead(messagesRef.current)
        pruneVisibleUnreadMentions()
      }
      return
    }
    stickToBottomRef.current = near
    pruneVisibleUnreadMentions()
    if (el.scrollTop < 100 && hasMore && !loadingOlder) {
      void loadOlder()
    }
    if (near) {
      setUnreadBelow(0)
      markLatestRead(messagesRef.current)
    }
  }

  const uploadStagedBatch = useCallback(async (items: StagedFile[]): Promise<void> => {
    if (!items.length) return
    const epoch = uploadEpochRef.current
    const ids = new Set(items.map(item => item.id))
    try {
      const drafts: CommunityChatUploadDraft[] = await Promise.all(
        items.map(async item => ({
          uploadId: item.id,
          name: item.file.name || `paste-${Date.now()}.png`,
          mimeType: item.file.type || 'application/octet-stream',
          data: new Uint8Array(await item.file.arrayBuffer())
        }))
      )
      const uploadRes = await window.api.uploadCommunityChatAttachments(drafts)
      if (uploadEpochRef.current !== epoch) return
      if (!uploadRes.ok) {
        if (uploadRes.loginRequired) {
          handleAuthFailure(uploadRes.message)
          return
        }
        setError(uploadRes.message)
        setStagedFiles(prev =>
          prev.map(entry =>
            ids.has(entry.id)
              ? { ...entry, status: 'error', uploaded: null, error: uploadRes.message }
              : entry
          )
        )
        return
      }
      const byId = new Map<string, CommunityChatAttachment>()
      items.forEach((item, index) => {
        const uploaded = uploadRes.value[index]
        if (uploaded) byId.set(item.id, uploaded)
      })
      setStagedFiles(prev =>
        prev.map(entry => {
          const uploaded = byId.get(entry.id)
          if (!uploaded) return entry
          return { ...entry, status: 'ready', progress: 100, phase: 'uploading', uploaded, error: undefined }
        })
      )
    } catch {
      if (uploadEpochRef.current !== epoch) return
      setStagedFiles(prev =>
        prev.map(entry =>
          ids.has(entry.id)
            ? { ...entry, status: 'error', uploaded: null, error: '上传失败，请重试。' }
            : entry
        )
      )
    }
  }, [handleAuthFailure])

  const stageFiles = useCallback((incoming: File[]): void => {
    if (!incoming.length) return
    setError('')
    if (!uploadsEnabled) {
      setError('后端尚未配置文件上传服务，无法上传附件。')
      return
    }
    const existingCount = stagedFilesRef.current.length
    const added: StagedFile[] = []
    for (const file of incoming) {
      if (existingCount + added.length >= COMMUNITY_CHAT_MAX_ATTACHMENTS) {
        setError(`单条消息最多添加 ${COMMUNITY_CHAT_MAX_ATTACHMENTS} 个附件。`)
        break
      }
      if (file.size <= 0) {
        setError(`文件「${file.name || '未命名'}」为空，无法上传。`)
        continue
      }
      if (file.size > COMMUNITY_CHAT_MAX_FILE_BYTES) {
        setError(`文件「${file.name}」超过 20MB 限制。`)
        continue
      }
      const isImage = file.type.startsWith('image/') && file.type !== 'image/svg+xml'
      added.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        isImage,
        previewUrl: isImage ? URL.createObjectURL(file) : null,
        status: 'uploading',
        progress: 0,
        phase: 'uploading',
        uploaded: null
      })
    }
    if (!added.length) return
    setStagedFiles(prev => [...prev, ...added])
    void uploadStagedBatch(added)
  }, [uploadsEnabled, uploadStagedBatch])

  const retryStagedFile = (item: StagedFile): void => {
    if (item.status === 'uploading') return
    const nextItem: StagedFile = { ...item, status: 'uploading', progress: 0, phase: 'uploading', error: undefined }
    setStagedFiles(prev => prev.map(entry => (entry.id === item.id ? nextItem : entry)))
    void uploadStagedBatch([nextItem])
  }

  const removeStagedFile = (id: string): void => {
    setStagedFiles(prev => {
      const target = prev.find(item => item.id === id)
      if (target?.previewUrl) {
        setPreviewImage(curr => (curr?.url === target.previewUrl ? null : curr))
        URL.revokeObjectURL(target.previewUrl)
      }
      return prev.filter(item => item.id !== id)
    })
  }

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files ? Array.from(event.target.files) : []
    event.target.value = ''
    stageFiles(files)
  }

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!uploadsEnabled) return
    const items = event.clipboardData?.items
    if (!items) return
    const pastedFiles: File[] = []
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile()
        if (file) pastedFiles.push(file)
      }
    }
    if (pastedFiles.length > 0) {
      event.preventDefault()
      stageFiles(pastedFiles)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    if (!uploadsEnabled) return
    const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : []
    stageFiles(files)
  }

  const draftChars = [...draft.trim()].length
  const overLimit = draftChars > COMMUNITY_CHAT_MAX_CHARS
  const uploadingItems = stagedFiles.filter(item => item.status === 'uploading')
  const hasUploading = uploadingItems.length > 0
  const uploadAvgPercent = hasUploading
    ? Math.round(uploadingItems.reduce((sum, item) => sum + item.progress, 0) / uploadingItems.length)
    : 0
  const hasUploadError = stagedFiles.some(item => item.status === 'error')
  const canSend = signedIn && !sending && !overLimit && !hasUploading && !hasUploadError && (draftChars > 0 || stagedFiles.length > 0)

  const handleSend = async (): Promise<void> => {
    if (!canSend) return
    const uploadedAttachments = stagedFiles
      .map(item => item.uploaded)
      .filter((att): att is CommunityChatAttachment => att !== null)
    if (uploadedAttachments.length !== stagedFiles.length) return

    setSending(true)
    setError('')
    try {
      const { mentionPublicIds, mentionAll } = extractDraftMentions(draft, trackedMentions, isAdmin)
      const sendRes = await window.api.sendCommunityChatMessage({
        content: draft,
        attachments: uploadedAttachments,
        replyToId: reply?.id ?? null,
        ...(mentionPublicIds.length > 0 ? { mentionPublicIds } : {}),
        ...(mentionAll ? { mentionAll: true } : {})
      })
      if (!sendRes.ok) {
        if (sendRes.loginRequired) handleAuthFailure(sendRes.message)
        else setError(sendRes.message)
        return
      }
      setDraft('')
      setTrackedMentions([])
      setMentionTrigger(null)
      setReply(null)
      for (const item of stagedFiles) {
        if (item.previewUrl) {
          setPreviewImage(curr => (curr?.url === item.previewUrl ? null : curr))
          URL.revokeObjectURL(item.previewUrl)
        }
      }
      setStagedFiles([])
      setMessages(prev => mergeMessages(prev, [sendRes.value]))
      stickToBottomRef.current = true
      shouldScrollToBottomRef.current = true
      textareaRef.current?.focus()
    } catch {
      setError('发送消息失败，请重试。')
    } finally {
      setSending(false)
    }
  }

  const insertEmoji = (symbol: string): void => {
    const input = textareaRef.current
    if (!input || input.disabled) return
    input.focus()
    // Use the native editing history so Ctrl+Z also works after picking an emoji.
    if (!document.execCommand('insertText', false, symbol)) {
      input.setRangeText(symbol, input.selectionStart, input.selectionEnd, 'end')
    }
    setDraft(input.value)
  }

  const recordRecentSticker = useCallback((sticker: CommunityStickerItem): void => {
    setRecentStickers(prev => {
      const next = pushRecentSticker(prev, sticker)
      if (accountKey) writeStoredStickers(recentStickersStorageKey(accountKey), next)
      return next
    })
  }, [accountKey])

  const handleToggleFavoriteSticker = useCallback((sticker: CommunityStickerItem): void => {
    setFavoriteStickers(prev => {
      const { next } = toggleFavoriteSticker(prev, sticker)
      if (accountKey) writeStoredStickers(favoriteStickersStorageKey(accountKey), next)
      return next
    })
  }, [accountKey])

  const handleSendSticker = useCallback(async (sticker: CommunityStickerItem): Promise<void> => {
    if (!signedIn || sending) return
    setSending(true)
    setError('')
    try {
      const sendRes = await window.api.sendCommunityChatMessage({
        content: '',
        attachments: [stickerToAttachment(sticker)],
        replyToId: reply?.id ?? null
      })
      if (!sendRes.ok) {
        if (sendRes.loginRequired) handleAuthFailure(sendRes.message)
        else setError(sendRes.message)
        return
      }
      setReply(null)
      recordRecentSticker(sticker)
      setMessages(prev => mergeMessages(prev, [sendRes.value]))
      stickToBottomRef.current = true
      shouldScrollToBottomRef.current = true
    } catch {
      setError('发送表情包失败，请重试。')
    } finally {
      setSending(false)
    }
  }, [signedIn, sending, reply?.id, handleAuthFailure, recordRecentSticker])

  const mentionOptions = useMemo<MentionPickerOption[]>(() => {
    if (!mentionTrigger) return []
    const items: MentionPickerOption[] = []
    if (isAdmin && matchesMentionAllQuery(mentionTrigger.query)) {
      items.push({ kind: 'all' })
    }
    const candidates = mergeMentionCandidates(
      mentionMembers,
      messages,
      mentionTrigger.query,
      currentUser?.publicId,
      20
    )
    for (const member of candidates) {
      items.push({ kind: 'member', member })
    }
    return items
  }, [mentionTrigger, isAdmin, mentionMembers, messages, currentUser?.publicId])

  useEffect(() => {
    if (!signedIn || !mentionTrigger) return
    const query = mentionTrigger.query
    const seq = ++mentionFetchSeqRef.current
    setMentionLoading(true)
    const delay = query ? 140 : 0
    const timer = setTimeout(() => {
      void window.api.listCommunityChatMembers({ query, limit: 20 }).then(res => {
        if (mentionFetchSeqRef.current !== seq) return
        setMentionLoading(false)
        if (res.ok) setMentionMembers(res.value.items)
      }).catch(() => {
        if (mentionFetchSeqRef.current === seq) setMentionLoading(false)
      })
    }, delay)
    return () => clearTimeout(timer)
  }, [signedIn, mentionTrigger?.query, Boolean(mentionTrigger)])

  useEffect(() => {
    setMentionActiveIndex(prev => {
      if (mentionOptions.length === 0) return 0
      return Math.min(prev, mentionOptions.length - 1)
    })
  }, [mentionOptions.length])

  const updateMentionTriggerFromInput = useCallback((value: string, caret: number | null): void => {
    if (caret === null) {
      setMentionTrigger(null)
      return
    }
    const next = findActiveMentionTrigger(value, caret)
    setMentionTrigger(prev => {
      if (!next) return prev ? null : prev
      if (prev && prev.start === next.start && prev.end === next.end && prev.query === next.query) return prev
      return next
    })
    if (next) setMentionActiveIndex(0)
  }, [])

  const applyMentionInsertion = useCallback((
    publicId: string | null,
    nickname: string,
    replaceRange?: { start: number; end: number }
  ): void => {
    const input = textareaRef.current
    const currentDraft = input ? input.value : draft
    const start = replaceRange ? replaceRange.start : (input?.selectionStart ?? currentDraft.length)
    const end = replaceRange ? replaceRange.end : (input?.selectionEnd ?? currentDraft.length)
    const token = publicId === null
      ? MENTION_ALL_TOKEN
      : buildDraftMentionToken(publicId, nickname, trackedMentions)
    const { nextDraft, nextCaret } = insertMentionIntoDraft(currentDraft, start, end, token)
    setDraft(nextDraft)
    if (publicId !== null) {
      setTrackedMentions(prev => {
        if (prev.some(item => item.publicId === publicId && item.token === token)) return prev
        return [...prev, { publicId, token }]
      })
    }
    setMentionTrigger(null)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(nextCaret, nextCaret)
    })
  }, [draft, trackedMentions])

  const selectMentionOption = useCallback((option: MentionPickerOption): void => {
    const range = mentionTrigger ? { start: mentionTrigger.start, end: mentionTrigger.end } : undefined
    if (option.kind === 'all') {
      applyMentionInsertion(null, '所有人', range)
    } else {
      applyMentionInsertion(option.member.publicId, option.member.nickname, range)
    }
  }, [mentionTrigger, applyMentionInsertion])

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (mentionTrigger && !event.nativeEvent.isComposing) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMentionTrigger(null)
        return
      }
      if (mentionOptions.length > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setMentionActiveIndex(prev => (prev + 1) % mentionOptions.length)
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setMentionActiveIndex(prev => (prev - 1 + mentionOptions.length) % mentionOptions.length)
          return
        }
        if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
          event.preventDefault()
          const chosen = mentionOptions[mentionActiveIndex] ?? mentionOptions[0]
          if (chosen) selectMentionOption(chosen)
          return
        }
      } else if (mentionLoading && ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab')) {
        event.preventDefault()
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void handleSend()
    }
  }

  const getMaxComposerHeight = useCallback((): number => {
    const chatEl = chatRef.current
    if (!chatEl) return COMPOSER_AUTO_MAX_HEIGHT
    const headerHeight = headerRef.current?.getBoundingClientRect().height ?? 0
    const composerEl = composerRef.current
    const textareaEl = textareaRef.current
    const composerChromeHeight =
      composerEl && textareaEl
        ? Math.max(0, composerEl.getBoundingClientRect().height - textareaEl.getBoundingClientRect().height)
        : 0
    return computeComposerMaxHeight({
      chatHeight: chatEl.clientHeight,
      headerHeight,
      composerChromeHeight
    })
  }, [])

  const measureTextareaContentHeight = (el: HTMLTextAreaElement): number => {
    const prevHeight = el.style.height
    const prevOverflowY = el.style.overflowY
    const prevScrollTop = el.scrollTop
    el.style.overflowY = 'hidden'
    el.style.height = '0px'
    const borderHeight = Math.max(0, el.offsetHeight - el.clientHeight)
    const contentHeight = Math.ceil(el.scrollHeight + borderHeight)
    el.style.height = prevHeight
    el.style.overflowY = prevOverflowY
    el.scrollTop = prevScrollTop
    return contentHeight
  }

  const syncTextareaHeight = useCallback((): void => {
    const el = textareaRef.current
    if (!el) return
    const maxHeight = getMaxComposerHeight()
    const prevScrollTop = el.scrollTop
    el.style.overflowY = 'hidden'
    el.style.height = '0px'
    const borderHeight = Math.max(0, el.offsetHeight - el.clientHeight)
    const contentHeight = Math.ceil(el.scrollHeight + borderHeight)
    const resolved = resolveComposerHeight({
      contentHeight,
      manualHeight: manualComposerHeightRef.current,
      maxHeight
    })
    el.style.height = `${resolved.height}px`
    el.style.overflowY = resolved.scrollable ? 'auto' : 'hidden'
    if (resolved.scrollable) el.scrollTop = prevScrollTop
    setComposerMaxHeight(prev => (prev === maxHeight ? prev : maxHeight))
    setComposerHeightDisplay(prev => (prev === resolved.height ? prev : resolved.height))
  }, [getMaxComposerHeight])

  useLayoutEffect(() => {
    if (!signedIn) return
    syncTextareaHeight()
  }, [signedIn, draft, manualComposerHeight, appearance.largeText, Boolean(reply), stagedFiles.length, syncTextareaHeight])

  useEffect(() => {
    if (!signedIn) return
    const chatEl = chatRef.current
    if (!chatEl) return
    const observer = new ResizeObserver(() => {
      syncTextareaHeight()
    })
    observer.observe(chatEl)
    return () => observer.disconnect()
  }, [signedIn, syncTextareaHeight])

  const startComposerResize = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    const startHeight = textareaRef.current?.getBoundingClientRect().height ?? composerHeightDisplay
    composerDragRef.current = { pointerId: event.pointerId, startY: event.clientY, startHeight }
    event.currentTarget.setPointerCapture(event.pointerId)
    setComposerResizing(true)
  }

  const moveComposerResize = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = composerDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const next = clampManualComposerHeight(drag.startHeight + (drag.startY - event.clientY), getMaxComposerHeight())
    manualComposerHeightRef.current = next
    setManualComposerHeight(next)
  }

  const finishComposerResize = (event: PointerEvent<HTMLDivElement>): void => {
    if (composerDragRef.current?.pointerId !== event.pointerId) return
    composerDragRef.current = null
    setComposerResizing(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const textarea = textareaRef.current
    if (textarea && shouldResetManualComposerHeight(manualComposerHeightRef.current, measureTextareaContentHeight(textarea))) {
      manualComposerHeightRef.current = null
      setManualComposerHeight(null)
    }
  }

  const resetComposerHeight = (): void => {
    manualComposerHeightRef.current = null
    setManualComposerHeight(null)
  }

  const resizeComposerWithKeyboard = (event: KeyboardEvent<HTMLDivElement>): void => {
    const maxHeight = getMaxComposerHeight()
    const step = event.shiftKey ? 48 : 20
    const current = textareaRef.current?.getBoundingClientRect().height ?? composerHeightDisplay
    let next: number | null
    if (event.key === 'ArrowUp') next = clampManualComposerHeight(current + step, maxHeight)
    else if (event.key === 'ArrowDown') next = clampManualComposerHeight(current - step, maxHeight)
    else if (event.key === 'Home') next = COMPOSER_MIN_HEIGHT
    else if (event.key === 'End') next = maxHeight
    else if (event.key === 'Enter' || event.key === 'Backspace' || event.key === '0') next = null
    else return
    event.preventDefault()
    event.stopPropagation()
    const textarea = textareaRef.current
    if (next !== null && textarea && shouldResetManualComposerHeight(next, measureTextareaContentHeight(textarea))) {
      next = null
    }
    manualComposerHeightRef.current = next
    setManualComposerHeight(next)
  }

  const handleMessageContextMenu = (event: MouseEvent<HTMLElement>, message: CommunityChatMessage): void => {
    event.preventDefault()
    const hasSticker = Boolean(findPrimaryStickerAttachment(message))
    const menuWidth = 176
    const menuHeight = (isAdmin ? 172 : 124) + (hasSticker ? 72 : 0)
    const x = Math.min(event.clientX, window.innerWidth - menuWidth - 8)
    const y = Math.min(event.clientY, window.innerHeight - menuHeight - 8)
    setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), messageId: message.id })
  }

  useEffect(() => {
    if (pendingAction && !pendingMessage) setPendingAction(null)
  }, [pendingAction, pendingMessage])

  const handleConfirmModeration = async (): Promise<void> => {
    if (!isAdmin || !pendingMessage || moderating) return
    setModerating(true)
    setModerationError('')
    try {
      const res = pendingMessage.deleted
        ? await window.api.restoreCommunityChatMessage(pendingMessage.id)
        : await window.api.deleteCommunityChatMessage({
            messageId: pendingMessage.id,
            reason: deleteReason.trim() || undefined
          })
      if (!res.ok) {
        if (res.loginRequired) handleAuthFailure(res.message)
        else setModerationError(res.message)
        return
      }
      const result = res.value
      setMessages(prev => {
        // A push may already have applied this action or a subsequent reversal.
        const current = prev.find(item => item.id === pendingMessage.id)
        if (current?.deleted !== pendingMessage.deleted || current.deletedAt !== pendingMessage.deletedAt) return prev
        return applyModeration(prev, 'messageId' in result
          ? { deletedIds: [result.messageId], deletedAt: result.deletedAt }
          : { restored: [result] })
      })
      setPendingAction(null)
      setDeleteReason('')
    } catch {
      setModerationError(pendingMessage.deleted ? '恢复消息失败，请重试。' : '删除消息失败，请重试。')
    } finally {
      setModerating(false)
    }
  }

  const openProfileModal = (): void => {
    setProfileNickname(currentUser?.nickname ?? '')
    setProfileError('')
    setProfileNotice('')
    setProfileOpen(true)
  }

  const copyUserId = useCallback(async (publicId: string, key: string): Promise<void> => {
    if (!publicId) return
    try {
      await navigator.clipboard.writeText(publicId)
      setCopiedIdKey(key)
      clearTimeout(copiedIdTimerRef.current)
      copiedIdTimerRef.current = setTimeout(() => {
        setCopiedIdKey(curr => (curr === key ? null : curr))
      }, 1500)
    } catch {
      setError('复制用户 ID 失败，请重试。')
    }
  }, [])

  const handleSaveProfileNickname = async (): Promise<void> => {
    if (!currentUser || profileBusy) return
    const trimmed = profileNickname.trim()
    if (!trimmed || [...trimmed].length > 32) {
      setProfileError('昵称需为 1～32 个字符。')
      return
    }
    setProfileBusy(true)
    setProfileError('')
    setProfileNotice('')
    try {
      const res = await window.api.updateBackendProfile({ nickname: trimmed })
      if (!res.ok) setProfileError(res.message)
      else setProfileNotice('昵称已更新')
    } catch {
      setProfileError('保存昵称失败，请重试。')
    } finally {
      setProfileBusy(false)
    }
  }

  const handleAvatarUpload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !currentUser || profileBusy) return
    if (file.size > 5 * 1024 * 1024) {
      setProfileError('头像图片不能超过 5MB。')
      return
    }
    setProfileBusy(true)
    setAvatarUploadProgress({ percent: 0, phase: 'uploading' })
    setProfileError('')
    setProfileNotice('')
    const unsubscribe = window.api.onBackendAvatarUploadProgress(progress => {
      setAvatarUploadProgress(progress)
    })
    try {
      const data = new Uint8Array(await file.arrayBuffer())
      const res = await window.api.uploadBackendAvatar({
        name: file.name || 'avatar.png',
        mimeType: file.type || 'image/png',
        data
      })
      if (!res.ok) setProfileError(res.message)
      else setProfileNotice('头像已更新')
    } catch {
      setProfileError('上传头像失败，请重试。')
    } finally {
      unsubscribe()
      setAvatarUploadProgress(null)
      setProfileBusy(false)
    }
  }

  const handleClearAvatar = async (): Promise<void> => {
    if (!currentUser || profileBusy) return
    setProfileBusy(true)
    setProfileError('')
    setProfileNotice('')
    try {
      const res = await window.api.updateBackendProfile({ clearAvatar: true })
      if (!res.ok) setProfileError(res.message)
      else setProfileNotice('已移除头像')
    } catch {
      setProfileError('移除头像失败，请重试。')
    } finally {
      setProfileBusy(false)
    }
  }

  const statusText =
    connectionStatus === 'connected'
      ? `${onlineUsers} 人在线`
      : connectionStatus === 'connecting'
        ? '连接中…'
        : '未连接'

  return (
    <div
      ref={chatRef}
      className={composerResizing ? 'cchat cchat--resizing-composer' : 'cchat'}
      data-theme={theme}
      data-palette={appearance.palette}
      data-large-text={appearance.largeText || undefined}
      style={{ '--workbench-transparency': `${appearance.transparency}%` } as CSSProperties}
    >
      <header ref={headerRef} className="cchat__header">
        <div className="cchat__title-group">
          <span className="cchat__title-icon" aria-hidden="true">
            <WorkspaceIcon name="Users" size={18} />
          </span>
          <div className="cchat__title-text">
            <h1>
              <span className="cchat__title-name">{room?.name || 'Web2Term 交流群'}</span>
              <span className="cchat__beta-badge" title="交流群处于 Beta 测试阶段，功能与体验仍在持续完善中">Beta</span>
              {isAdmin ? <span className="cchat__admin-badge">管理员</span> : null}
            </h1>
            <p>{room?.description || '所有 Web2Term 登录用户的实时交流空间'}</p>
          </div>
        </div>
        <div className="cchat__header-right">
          {signedIn ? (
            <>
              <button
                type="button"
                className="cchat__profile-btn"
                title="编辑昵称与头像"
                onClick={openProfileModal}
              >
                <Avatar nickname={currentUser?.nickname ?? ''} avatarUrl={currentUser?.avatarUrl ?? null} />
                <span>资料</span>
              </button>
              <span className="cchat__status-pill" title="实时连接状态与在线人数">
                <span className={`cchat__dot cchat__dot--${connectionStatus === 'auth-required' ? 'disconnected' : connectionStatus}`} />
                {statusText}
              </span>
              <button
                type="button"
                className="cchat__icon-btn"
                title="刷新消息"
                aria-label="刷新消息"
                disabled={initialLoading}
                onClick={() => void loadInitial()}
              >
                <WorkspaceIcon name="RefreshCw" size={15} />
              </button>
            </>
          ) : null}
        </div>
      </header>

      {!signedIn ? (
        <div className="cchat__gate">
          <div className="cchat__gate-card">
            <h2>
              <span>登录 Web2Term 交流群</span>
              <span className="cchat__beta-badge" title="交流群处于 Beta 测试阶段，功能与体验仍在持续完善中">Beta</span>
            </h2>
            <p>{forceLogin || auth?.status === 'expired' ? '登录已失效，请重新登录。' : (authError || '登录后即可参与群聊、接收实时消息。')}</p>
            {auth ? (
              <BackendLoginForm
                backendUrl={auth.backendUrl}
                initialEmail={auth.user?.email}
                open
                disabled={loginBusy}
                onBusyChange={setLoginBusy}
                onSignedIn={() => {
                  setForceLogin(false)
                  setError('')
                  void refreshAuth()
                }}
              />
            ) : (
              <div>
                <button type="button" className="cchat__history-btn" onClick={() => void refreshAuth()}>
                  重新读取登录状态
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="cchat__body">
            {error ? (
              <div className="cchat__banner" role="alert">
                <span>{error}</span>
                <button type="button" onClick={() => setError('')}>关闭</button>
              </div>
            ) : null}

            <div
              className="cchat__list"
              ref={listRef}
              onScroll={handleListScroll}
              onWheel={clearSmoothScroll}
              onPointerDown={clearSmoothScroll}
              onTouchStart={clearSmoothScroll}
            >
              <div className="cchat__list-content" ref={listContentRef}>
              {hasMore ? (
                <div className="cchat__history-bar">
                  <button
                    type="button"
                    className="cchat__history-btn"
                    disabled={loadingOlder}
                    onClick={() => void loadOlder()}
                  >
                    {loadingOlder ? '正在加载更早消息…' : '向上滚动或点击加载更早消息'}
                  </button>
                </div>
              ) : messages.length > 0 ? (
                <div className="cchat__history-bar">
                  <span className="cchat__history-end">已经到顶，没有更多历史消息了</span>
                </div>
              ) : null}

              {initialLoading && messages.length === 0 ? (
                <div className="cchat__empty">正在加载群聊消息…</div>
              ) : messages.length === 0 ? (
                <div className="cchat__empty">还没有消息，发第一条打个招呼吧。</div>
              ) : (
                messages.map(msg => {
                  const isSelf = msg.sender.publicId === currentUser?.publicId
                  const senderIsAdmin = msg.sender.role === 'ADMIN'
                  const mentionsMe = messageMentionsUser(msg, currentUser?.publicId)
                  const shortUserId = formatShortUserId(msg.sender.publicId)
                  const copyKey = `msg-${msg.id}`
                  const idCopied = copiedIdKey === copyKey
                  const segments = msg.content
                    ? segmentMessageContent(msg.content, msg.mentions, msg.mentionAll, currentUser?.publicId, msg.sender.publicId)
                    : []
                  const stickerOnly = isStickerOnlyMessage(msg)
                  return (
                    <div
                      key={msg.id}
                      data-message-id={msg.id}
                      className={`cchat__row${isSelf ? ' cchat__row--self' : ''}${mentionsMe ? ' cchat__row--mention-me' : ''}${highlightedMessageId === msg.id ? ' cchat__row--highlight' : ''}`}
                    >
                      <Avatar
                        nickname={msg.sender.nickname}
                        avatarUrl={msg.sender.avatarUrl}
                        onPreview={(url, name) => setPreviewImage({ url, name })}
                      />
                      <div className="cchat__msg-col">
                        <div className="cchat__meta">
                          <span className="cchat__sender" title={msg.sender.nickname}>{msg.sender.nickname}</span>
                          {shortUserId ? (
                            <button
                              type="button"
                              className={`cchat__sender-id${idCopied ? ' cchat__sender-id--copied' : ''}`}
                              title={idCopied ? '已复制完整用户 ID' : `用户 ID：${msg.sender.publicId}（点击复制）`}
                              aria-label={`复制用户 ID ${msg.sender.publicId}`}
                              onClick={() => void copyUserId(msg.sender.publicId, copyKey)}
                            >
                              {idCopied ? '已复制' : shortUserId}
                            </button>
                          ) : null}
                          {senderIsAdmin ? <span className="cchat__admin-badge">管理员</span> : null}
                          <time dateTime={new Date(msg.createdAt).toISOString()}>{formatTime(msg.createdAt)}</time>
                        </div>
                        <div
                          className={`cchat__bubble${msg.deleted ? ' cchat__bubble--deleted' : ''}${stickerOnly ? (msg.replyTo ? ' cchat__bubble--sticker-reply' : ' cchat__bubble--sticker') : ''}`}
                          title={msg.deleted ? (isAdmin ? '右键回复或恢复消息' : '右键回复消息') : undefined}
                          onContextMenu={event => handleMessageContextMenu(event, msg)}
                        >
                          {msg.deleted ? (
                            '该消息已被管理员删除'
                          ) : (
                            <>
                              {msg.replyTo ? (
                                <button
                                  type="button"
                                  className={`cchat__reply-quote${msg.replyTo.deleted ? ' cchat__reply-quote--deleted' : ''}`}
                                  title="点击定位到原始消息"
                                  disabled={jumpingMessageId !== null}
                                  onClick={() => void handleJumpToMessage(msg.replyTo!.id)}
                                >
                                  <strong>{msg.replyTo.senderNickname}</strong>
                                  <span>
                                    {jumpingMessageId === msg.replyTo.id
                                      ? '正在定位…'
                                      : msg.replyTo.deleted
                                        ? '原消息已被管理员删除'
                                        : (msg.replyTo.content || `[${msg.replyTo.attachmentCount} 个附件]`)}
                                  </span>
                                </button>
                              ) : null}
                              {segments.length > 0 ? (
                                <p className="cchat__text">
                                  {segments.map((seg, index) => {
                                    if (seg.type === 'link') {
                                      return <a key={index} href={seg.text} target="_blank" rel="noreferrer">{seg.text}</a>
                                    }
                                    if (seg.type === 'mention') {
                                      const targetNick = msg.mentions?.find(item => item.publicId === seg.publicId)?.nickname
                                      const canMentionBack = Boolean(seg.publicId && seg.publicId !== currentUser?.publicId && targetNick)
                                      const mentionCopyKey = `mention-${msg.id}-${index}`
                                      const mentionCopied = copiedIdKey === mentionCopyKey
                                      const title = seg.isAll
                                        ? '提及了群内所有人'
                                        : canMentionBack
                                          ? `用户 ID：${seg.publicId}（点击 @ TA）`
                                          : mentionCopied
                                            ? '已复制用户 ID'
                                            : `用户 ID：${seg.publicId}（点击复制）`
                                      return (
                                        <button
                                          key={index}
                                          type="button"
                                          className={`cchat__mention${seg.isSelf ? ' cchat__mention--me' : ''}${mentionCopied ? ' cchat__mention--copied' : ''}`}
                                          title={title}
                                          onClick={() => {
                                            if (seg.isAll) return
                                            if (canMentionBack && seg.publicId && targetNick) {
                                              applyMentionInsertion(seg.publicId, targetNick)
                                            } else if (seg.publicId) {
                                              void copyUserId(seg.publicId, mentionCopyKey)
                                            }
                                          }}
                                        >
                                          {seg.text}
                                        </button>
                                      )
                                    }
                                    return <span key={index}>{seg.text}</span>
                                  })}
                                </p>
                              ) : null}
                              {msg.attachments.length > 0 ? (
                                <div className={`cchat__attachments${stickerOnly ? ' cchat__attachments--sticker' : ''}`}>
                                  {msg.attachments.map((att, index) =>
                                    att.kind === 'image' ? (
                                      <button
                                        key={`${att.url}-${index}`}
                                        type="button"
                                        className={stickerOnly ? 'cchat__sticker-msg-btn' : 'cchat__img-btn'}
                                        title={`点击查看大图：${att.name}`}
                                        onClick={() => setPreviewImage({ url: att.url, name: att.name })}
                                      >
                                        <img src={att.url} alt={att.name} />
                                      </button>
                                    ) : (
                                      <a
                                        key={`${att.url}-${index}`}
                                        className="cchat__file-card"
                                        href={att.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        title={att.name}
                                      >
                                        <WorkspaceIcon name="Paperclip" size={14} />
                                        <span className="cchat__file-name">{att.name}</span>
                                        <span className="cchat__file-size">{formatBytes(att.size)}</span>
                                      </a>
                                    )
                                  )}
                                </div>
                              ) : null}
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })
              )}
              </div>
            </div>

            {unreadMentionIds.length > 0 || unreadBelow > 0 ? (
              <div className="cchat__floating-jumps">
                {unreadMentionIds.length > 0 ? (
                  <div className="cchat__jump-mention">
                    <button
                      type="button"
                      className="cchat__jump-mention-btn"
                      disabled={jumpingMessageId !== null}
                      onClick={() => {
                        const [targetId, ...rest] = unreadMentionIds
                        setUnreadMentionIds(rest)
                        if (targetId !== undefined) void handleJumpToMessage(targetId)
                      }}
                    >
                      @ 有人提到了你{unreadMentionIds.length > 1 ? ` (${unreadMentionIds.length})` : ''}
                    </button>
                    <button
                      type="button"
                      className="cchat__jump-mention-close"
                      title="忽略提醒"
                      aria-label="忽略提及提醒"
                      onClick={() => setUnreadMentionIds([])}
                    >
                      ×
                    </button>
                  </div>
                ) : null}
                {unreadBelow > 0 ? (
                  <button
                    type="button"
                    className="cchat__jump-bottom"
                    onClick={() => {
                      scrollToBottom(true)
                      markLatestRead(messagesRef.current)
                      requestAnimationFrame(() => pruneVisibleUnreadMentions())
                    }}
                  >
                    ↓ {unreadBelow} 条新消息
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          <div
            ref={composerRef}
            className="cchat__composer"
            onDragOver={event => event.preventDefault()}
            onDrop={handleDrop}
          >
            {mentionTrigger ? (
              <MentionPicker
                options={mentionOptions}
                activeIndex={mentionActiveIndex}
                loading={mentionLoading}
                query={mentionTrigger.query}
                onHover={setMentionActiveIndex}
                onSelect={selectMentionOption}
              />
            ) : null}
            <div
              className="cchat__composer-resizer"
              role="separator"
              tabIndex={0}
              aria-orientation="horizontal"
              aria-label="调整输入框高度"
              aria-controls={composerInputId}
              aria-valuemin={COMPOSER_MIN_HEIGHT}
              aria-valuemax={composerMaxHeight}
              aria-valuenow={composerHeightDisplay}
              title="上下拖动调整输入框高度，双击恢复自动高度"
              onPointerDown={startComposerResize}
              onPointerMove={moveComposerResize}
              onPointerUp={finishComposerResize}
              onPointerCancel={finishComposerResize}
              onLostPointerCapture={finishComposerResize}
              onDoubleClick={resetComposerHeight}
              onKeyDown={resizeComposerWithKeyboard}
            />
            {reply ? (
              <div className="cchat__reply-bar">
                <span>
                  回复 <strong>{replyTarget?.sender.nickname ?? reply.nickname}</strong>：
                  {!replyTarget ? '原消息未加载' : replyTarget.deleted
                    ? '原消息已被管理员删除'
                    : (replyTarget.content || (isStickerOnlyMessage(replyTarget) ? '[表情包]' : `[${replyTarget.attachments.length} 个附件]`))}
                </span>
                <button type="button" aria-label="取消回复" onClick={() => setReply(null)}>×</button>
              </div>
            ) : null}

            {stagedFiles.length > 0 ? (
              <div className="cchat__staged">
                {stagedFiles.map(item => (
                  <div
                    key={item.id}
                    className={`cchat__staged-item cchat__staged-item--${item.status}`}
                    title={item.error || (item.previewUrl ? `点击预览：${item.file.name}` : item.file.name)}
                  >
                    {item.previewUrl ? (
                      <button
                        type="button"
                        className="cchat__staged-preview-btn"
                        aria-label={`预览 ${item.file.name}`}
                        onClick={() => setPreviewImage({ url: item.previewUrl!, name: item.file.name })}
                      >
                        <img className="cchat__staged-thumb" src={item.previewUrl} alt={item.file.name} />
                        <span className="cchat__staged-name">{item.file.name}</span>
                      </button>
                    ) : (
                      <>
                        <WorkspaceIcon name="Paperclip" size={14} />
                        <span className="cchat__staged-name">{item.file.name}</span>
                      </>
                    )}
                    {item.status === 'uploading' ? (
                      <span className="cchat__staged-status cchat__staged-status--uploading">
                        上传中 {item.progress}%
                      </span>
                    ) : item.status === 'ready' ? (
                      <span className="cchat__staged-status cchat__staged-status--ready" title="已预上传，可直接发送">
                        <WorkspaceIcon name="Check" size={12} />
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="cchat__staged-retry"
                        title={item.error || '上传失败，点击重试'}
                        onClick={() => retryStagedFile(item)}
                      >
                        重试
                      </button>
                    )}
                    <button
                      type="button"
                      className="cchat__staged-remove"
                      aria-label={`移除 ${item.file.name}`}
                      onClick={() => removeStagedFile(item.id)}
                    >
                      ×
                    </button>
                    {item.status === 'uploading' ? (
                      <span
                        className={`cchat__staged-bar${item.phase === 'processing' ? ' cchat__staged-bar--processing' : ''}`}
                        style={{ width: `${Math.max(4, item.progress)}%` }}
                        aria-hidden="true"
                      />
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            <div className="cchat__input-row">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={handleFileInputChange}
              />
              <button
                type="button"
                className="cchat__icon-btn"
                title={uploadsEnabled ? `添加图片或文件（最多 ${COMMUNITY_CHAT_MAX_ATTACHMENTS} 个，支持粘贴截图）` : '后端尚未配置文件上传服务'}
                aria-label="添加附件"
                disabled={!uploadsEnabled || sending || stagedFiles.length >= COMMUNITY_CHAT_MAX_ATTACHMENTS}
                onClick={() => fileInputRef.current?.click()}
              >
                <WorkspaceIcon name="Paperclip" size={16} />
              </button>
              <EmojiPicker
                key={accountKey}
                accountKey={accountKey}
                container={chatRef}
                disabled={sending}
                favoriteStickers={favoriteStickers}
                recentStickers={recentStickers}
                onPick={insertEmoji}
                onPickSticker={sticker => void handleSendSticker(sticker)}
                onToggleFavoriteSticker={handleToggleFavoriteSticker}
              />
              <textarea
                id={composerInputId}
                ref={textareaRef}
                className="cchat__textarea"
                rows={1}
                disabled={sending}
                value={draft}
                placeholder={uploadsEnabled ? '发条消息吧…（输入 @ 可提及成员，Enter 发送，支持粘贴或拖入图片/文件）' : '发条消息吧…（输入 @ 可提及成员，Enter 发送，Shift+Enter 换行）'}
                onChange={event => {
                  const nextVal = event.target.value
                  setDraft(nextVal)
                  updateMentionTriggerFromInput(nextVal, event.target.selectionStart)
                }}
                onClick={event => updateMentionTriggerFromInput(event.currentTarget.value, event.currentTarget.selectionStart)}
                onKeyUp={event => {
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
                    updateMentionTriggerFromInput(event.currentTarget.value, event.currentTarget.selectionStart)
                  }
                }}
                onBlur={() => setMentionTrigger(null)}
                onKeyDown={handleComposerKeyDown}
                onPaste={handlePaste}
              />
              <button
                type="button"
                className="cchat__send-btn"
                disabled={!canSend}
                title={hasUploading ? '请等待附件预上传完成' : hasUploadError ? '请重试或移除上传失败的附件' : undefined}
                onClick={() => void handleSend()}
              >
                {sending ? '发送中…' : hasUploading ? `上传 ${uploadAvgPercent}%` : '发送'}
              </button>
            </div>

            <div className="cchat__composer-foot">
              <span>{isAdmin ? '右键可回复、删除或恢复消息' : '右键可复制或回复，已删除的消息也可回复'}</span>
              <span className={overLimit ? 'cchat__over' : ''}>{draftChars} / {COMMUNITY_CHAT_MAX_CHARS}</span>
            </div>
          </div>
        </>
      )}

      {contextMenu && menuMessage ? (
        <div
          className="cchat__menu"
          role="menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onMouseDown={event => event.stopPropagation()}
        >
          {!menuMessage.deleted && menuMessage.content ? (
            <button
              type="button"
              role="menuitem"
              className="cchat__menu-item"
              onClick={() => {
                void navigator.clipboard.writeText(menuMessage.content)
                setContextMenu(null)
              }}
            >
              <WorkspaceIcon name="Copy" size={14} />
              复制文本
            </button>
          ) : null}
          {(() => {
            const stickerAtt = findPrimaryStickerAttachment(menuMessage)
            const stickerItem = stickerAtt ? attachmentToStickerItem(stickerAtt) : null
            if (!stickerItem) return null
            const favorited = isStickerFavorited(favoriteStickers, stickerItem.url)
            return (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="cchat__menu-item"
                  disabled={sending}
                  onClick={() => {
                    setContextMenu(null)
                    void handleSendSticker(stickerItem)
                  }}
                >
                  <WorkspaceIcon name="Smile" size={14} />
                  再发一张
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="cchat__menu-item"
                  onClick={() => {
                    handleToggleFavoriteSticker(stickerItem)
                    setContextMenu(null)
                  }}
                >
                  <WorkspaceIcon name="Heart" size={14} />
                  {favorited ? '取消收藏表情' : '添加到收藏表情'}
                </button>
              </>
            )
          })()}
          <button
            type="button"
            role="menuitem"
            className="cchat__menu-item"
            onClick={() => {
              setReply({ id: menuMessage.id, nickname: menuMessage.sender.nickname })
              setContextMenu(null)
              textareaRef.current?.focus()
            }}
          >
            <WorkspaceIcon name="MessageSquare" size={14} />
            回复消息
          </button>
          {menuMessage.sender.publicId !== currentUser?.publicId ? (
            <button
              type="button"
              role="menuitem"
              className="cchat__menu-item"
              onClick={() => {
                setContextMenu(null)
                applyMentionInsertion(menuMessage.sender.publicId, menuMessage.sender.nickname)
              }}
            >
              <span className="cchat__menu-at" aria-hidden="true">@</span>
              @ TA
            </button>
          ) : null}
          {isAdmin ? (
            <>
              <div className="cchat__menu-sep" />
              <button
                type="button"
                role="menuitem"
                className={menuMessage.deleted ? 'cchat__menu-item' : 'cchat__menu-item cchat__menu-item--danger'}
                onClick={() => {
                  setPendingAction({ id: menuMessage.id, restore: menuMessage.deleted })
                  setModerationError('')
                  setDeleteReason('')
                  setContextMenu(null)
                }}
              >
                <WorkspaceIcon name={menuMessage.deleted ? 'RefreshCw' : 'X'} size={14} />
                {menuMessage.deleted ? '恢复消息' : '删除消息'}
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {isAdmin && pendingMessage ? (
        <div
          className="cchat__modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cchat-moderation-title"
          onClick={event => {
            if (event.target === event.currentTarget && !moderating) setPendingAction(null)
          }}
        >
          <div className="cchat__modal">
            <h3 id="cchat-moderation-title">{pendingMessage.deleted ? '确认恢复这条群聊消息？' : '确认删除这条群聊消息？'}</h3>
            <p className="cchat__modal-preview">
              <strong>{pendingMessage.sender.nickname}：</strong>
              {pendingMessage.deleted
                ? `${formatTime(pendingMessage.createdAt)} 发送的消息。恢复后，所有群成员都能再次看到原文、附件和引用内容。`
                : (pendingMessage.content || (isStickerOnlyMessage(pendingMessage) ? '[表情包]' : `[${pendingMessage.attachments.length} 个附件]`))}
            </p>
            {!pendingMessage.deleted && (
              <input
                type="text"
                maxLength={COMMUNITY_CHAT_MAX_DELETE_REASON}
                value={deleteReason}
                disabled={moderating}
                placeholder="可选：填写删除原因（仅后端审计记录）"
                onChange={event => setDeleteReason(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) void handleConfirmModeration()
                }}
              />
            )}
            {moderationError && <p className="cchat__profile-error" role="alert">{moderationError}</p>}
            <div className="cchat__modal-actions">
              <button type="button" disabled={moderating} onClick={() => setPendingAction(null)}>取消</button>
              <button type="button" className={pendingMessage.deleted ? 'cchat__btn-restore' : 'cchat__btn-danger'} disabled={moderating} onClick={() => void handleConfirmModeration()}>
                {pendingMessage.deleted ? (moderating ? '恢复中…' : '确认恢复') : (moderating ? '删除中…' : '确认删除')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {profileOpen && currentUser ? (
        <div
          className="cchat__modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cchat-profile-title"
          onClick={event => {
            if (event.target === event.currentTarget && !profileBusy) setProfileOpen(false)
          }}
        >
          <div className="cchat__modal">
            <h3 id="cchat-profile-title">个人资料</h3>
            <div className="cchat__profile-avatar-row">
              <div className="cchat__profile-avatar-lg">
                <Avatar
                  key={currentUser.avatarUrl ?? currentUser.publicId}
                  nickname={currentUser.nickname}
                  avatarUrl={currentUser.avatarUrl}
                  onPreview={(url, name) => setPreviewImage({ url, name })}
                />
              </div>
              <div className="cchat__profile-avatar-actions">
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  hidden
                  onChange={event => void handleAvatarUpload(event)}
                />
                <div className="cchat__profile-btn-row">
                  <button type="button" disabled={profileBusy} onClick={() => avatarInputRef.current?.click()}>
                    {avatarUploadProgress
                      ? `上传中 ${avatarUploadProgress.percent}%`
                      : profileBusy ? '处理中…' : '上传头像'}
                  </button>
                  {currentUser.avatarUrl ? (
                    <button type="button" disabled={profileBusy} onClick={() => void handleClearAvatar()}>
                      移除
                    </button>
                  ) : null}
                </div>
                {avatarUploadProgress ? (
                  <div className="cchat__profile-progress" aria-label="头像上传进度">
                    <div
                      className={`cchat__profile-progress-fill${avatarUploadProgress.phase === 'processing' ? ' is-processing' : ''}`}
                      style={{ width: `${Math.max(4, avatarUploadProgress.percent)}%` }}
                    />
                  </div>
                ) : null}
                <small>支持 PNG、JPG、WebP、GIF，不超过 5MB</small>
              </div>
            </div>
            {currentUser.publicId ? (
              <div className="cchat__profile-field">
                <span>用户 ID</span>
                <div className="cchat__profile-id-row">
                  <code className="cchat__profile-id-value" title={currentUser.publicId}>
                    {currentUser.publicId}
                  </code>
                  <button
                    type="button"
                    className={`cchat__profile-copy-btn${copiedIdKey === 'profile' ? ' cchat__profile-copy-btn--copied' : ''}`}
                    onClick={() => void copyUserId(currentUser.publicId, 'profile')}
                  >
                    {copiedIdKey === 'profile' ? '已复制' : '复制'}
                  </button>
                </div>
              </div>
            ) : null}
            <label className="cchat__profile-field">
              <span>昵称（1～32 字）</span>
              <input
                type="text"
                maxLength={32}
                disabled={profileBusy}
                value={profileNickname}
                placeholder="输入你在群聊中的昵称"
                onChange={event => { setProfileNickname(event.target.value); setProfileError(''); setProfileNotice('') }}
                onKeyDown={event => { if (event.key === 'Enter') void handleSaveProfileNickname() }}
              />
            </label>
            {profileError ? <p className="cchat__profile-error" role="alert">{profileError}</p> : null}
            {profileNotice ? <p className="cchat__profile-notice" role="status">{profileNotice}</p> : null}
            <div className="cchat__modal-actions">
              <button type="button" disabled={profileBusy} onClick={() => setProfileOpen(false)}>关闭</button>
              <button
                type="button"
                className="cchat__send-btn"
                disabled={profileBusy || !profileNickname.trim() || profileNickname.trim() === currentUser.nickname.trim()}
                onClick={() => void handleSaveProfileNickname()}
              >
                保存昵称
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {previewImage ? (
        <div
          className="cchat__lightbox"
          role="dialog"
          aria-label="图片预览"
          onClick={event => {
            if (event.target === event.currentTarget) setPreviewImage(null)
          }}
        >
          <button
            type="button"
            className="cchat__lightbox-close"
            aria-label="关闭预览"
            onClick={() => setPreviewImage(null)}
          >
            ×
          </button>
          <img src={previewImage.url} alt={previewImage.name} />
        </div>
      ) : null}
    </div>
  )
}
