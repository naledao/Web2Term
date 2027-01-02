import {
  COMMUNITY_STICKER_FAVORITE_MAX,
  COMMUNITY_STICKER_RECENT_MAX,
  sanitizeStoredStickers,
  type CommunityStickerCategory,
  type CommunityStickerItem
} from '@shared/community-stickers'

export const HOT_STICKER_KEYWORDS = [
  '滑稽',
  '猫',
  '程序员',
  '罗翔',
  '猫和老鼠',
  '黑神话',
  '原神',
  '奥特曼',
  '白色小人',
  '狗'
] as const

export function recentStickersStorageKey(accountKey: string): string {
  return `community-chat:recent-stickers:${accountKey}`
}

export function favoriteStickersStorageKey(accountKey: string): string {
  return `community-chat:favorite-stickers:${accountKey}`
}

export function pickerTabStorageKey(accountKey: string): string {
  return `community-chat:picker-tab:${accountKey}`
}

export function readStoredStickers(storageKey: string, maxItems: number): CommunityStickerItem[] {
  try {
    return sanitizeStoredStickers(JSON.parse(localStorage.getItem(storageKey) ?? '[]'), maxItems)
  } catch {
    return []
  }
}

export function writeStoredStickers(storageKey: string, items: CommunityStickerItem[]): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(items))
  } catch {
    // Local storage quota or availability should never block sending stickers.
  }
}

export function pushRecentSticker(
  current: CommunityStickerItem[],
  item: CommunityStickerItem
): CommunityStickerItem[] {
  return sanitizeStoredStickers([item, ...current.filter(entry => entry.url !== item.url)], COMMUNITY_STICKER_RECENT_MAX)
}

export function isStickerFavorited(favorites: CommunityStickerItem[], url: string): boolean {
  return favorites.some(item => item.url === url)
}

export function toggleFavoriteSticker(
  current: CommunityStickerItem[],
  item: CommunityStickerItem
): { next: CommunityStickerItem[]; favorited: boolean } {
  const exists = current.some(entry => entry.url === item.url)
  if (exists) {
    return {
      next: current.filter(entry => entry.url !== item.url),
      favorited: false
    }
  }
  return {
    next: sanitizeStoredStickers([item, ...current], COMMUNITY_STICKER_FAVORITE_MAX),
    favorited: true
  }
}

export function filterStickerCategories(
  categories: CommunityStickerCategory[],
  rawQuery: string
): CommunityStickerCategory[] {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return categories
  return categories.filter(cat => {
    const haystack = `${cat.title} ${cat.number} ${cat.slug}`.toLowerCase()
    return tokens.every(token => haystack.includes(token))
  })
}
