import type { GroupAllOrder } from '@shared/group-chat'

export interface GroupDraftFile {
  id: string
  file: File
}

export interface GroupComposerDraftState {
  text: string
  files: GroupDraftFile[]
  selectedIds: string[]
  everyone: boolean
  dispatchOrderOverride: GroupAllOrder | null
}

export const groupComposerDrafts = new Map<string, GroupComposerDraftState>()
const groupDraftRevisions = new Map<string, number>()
const sendingGroupIds = new Set<string>()
const sendingListeners = new Map<string, Set<() => void>>()
const groupSendErrors = new Map<string, string>()

function notifyGroupComposerListeners(groupId: string): void {
  const listeners = sendingListeners.get(groupId)
  if (listeners) for (const listener of listeners) listener()
}

export function getGroupSendError(groupId: string): string {
  return groupSendErrors.get(groupId) ?? ''
}

export function consumeGroupSendError(groupId: string): string {
  const message = groupSendErrors.get(groupId) ?? ''
  if (message) groupSendErrors.delete(groupId)
  return message
}

export function setGroupSendError(groupId: string, message: string): void {
  if (message) groupSendErrors.set(groupId, message)
  else groupSendErrors.delete(groupId)
  notifyGroupComposerListeners(groupId)
}

export function nextGroupDraftRevision(groupId: string): number {
  const next = (groupDraftRevisions.get(groupId) ?? 0) + 1
  groupDraftRevisions.set(groupId, next)
  return next
}

export function getGroupDraftRevision(groupId: string): number {
  return groupDraftRevisions.get(groupId) ?? 0
}

export function isGroupComposerSending(groupId: string): boolean {
  return sendingGroupIds.has(groupId)
}

export function setGroupComposerSending(groupId: string, sending: boolean): void {
  if (sending) sendingGroupIds.add(groupId)
  else sendingGroupIds.delete(groupId)
  notifyGroupComposerListeners(groupId)
}

export function subscribeGroupComposerSending(groupId: string, listener: () => void): () => void {
  const listeners = sendingListeners.get(groupId) ?? new Set<() => void>()
  listeners.add(listener)
  sendingListeners.set(groupId, listeners)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) sendingListeners.delete(groupId)
  }
}

export function hasAnyGroupComposerDraft(): boolean {
  for (const draft of groupComposerDrafts.values()) {
    if (draft.text.trim() || draft.files.length > 0) return true
  }
  return sendingGroupIds.size > 0
}

interface CachedGroupImage {
  dataUrl: string
  approxBytes: number
  groupId: string
}

const GROUP_IMAGE_CACHE_MAX = 40
const GROUP_IMAGE_CACHE_MAX_BYTES = 64 * 1024 * 1024
const GROUP_IMAGE_SINGLE_MAX_BYTES = 16 * 1024 * 1024

const groupImageCache = new Map<string, CachedGroupImage>()
const groupImageCacheEpochs = new Map<string, number>()
let groupImageCacheBytes = 0
const inFlightGroupImageReads = new Map<string, Promise<string | null>>()

export function getCachedGroupImage(id: string): string | null {
  const entry = groupImageCache.get(id)
  if (!entry) return null
  // Refresh recency for true LRU eviction.
  groupImageCache.delete(id)
  groupImageCache.set(id, entry)
  return entry.dataUrl
}

function cacheGroupImage(groupId: string, id: string, dataUrl: string): void {
  // JS UTF-16 string storage approximates 2 bytes per code unit.
  const approxBytes = dataUrl.length * 2
  if (approxBytes > GROUP_IMAGE_SINGLE_MAX_BYTES) return
  const existing = groupImageCache.get(id)
  if (existing) {
    groupImageCacheBytes -= existing.approxBytes
    groupImageCache.delete(id)
  }
  groupImageCache.set(id, { dataUrl, approxBytes, groupId })
  groupImageCacheBytes += approxBytes
  while (groupImageCache.size > GROUP_IMAGE_CACHE_MAX || groupImageCacheBytes > GROUP_IMAGE_CACHE_MAX_BYTES) {
    const oldestKey = groupImageCache.keys().next().value
    if (oldestKey === undefined) break
    const oldest = groupImageCache.get(oldestKey)
    if (oldest) groupImageCacheBytes -= oldest.approxBytes
    groupImageCache.delete(oldestKey)
  }
}

export function loadGroupImage(groupId: string, attachmentId: string): Promise<string | null> {
  const cached = getCachedGroupImage(attachmentId)
  if (cached) return Promise.resolve(cached)
  const pending = inFlightGroupImageReads.get(attachmentId)
  if (pending) return pending
  const startEpoch = groupImageCacheEpochs.get(groupId) ?? 0
  const request = window.api.readGroupAttachment(attachmentId).then(value => {
    if (value && (groupImageCacheEpochs.get(groupId) ?? 0) === startEpoch) {
      cacheGroupImage(groupId, attachmentId, value)
    }
    return value
  }).finally(() => {
    inFlightGroupImageReads.delete(attachmentId)
  })
  inFlightGroupImageReads.set(attachmentId, request)
  return request
}

export function clearGroupImageCache(groupId: string): void {
  groupImageCacheEpochs.set(groupId, (groupImageCacheEpochs.get(groupId) ?? 0) + 1)
  for (const [id, entry] of groupImageCache.entries()) {
    if (entry.groupId !== groupId) continue
    groupImageCacheBytes -= entry.approxBytes
    groupImageCache.delete(id)
  }
  if (groupImageCacheBytes < 0) groupImageCacheBytes = 0
}

export function clearGroupDraftAndCache(groupId: string): void {
  nextGroupDraftRevision(groupId)
  groupComposerDrafts.delete(groupId)
  groupSendErrors.delete(groupId)
  clearGroupImageCache(groupId)
  notifyGroupComposerListeners(groupId)
}
