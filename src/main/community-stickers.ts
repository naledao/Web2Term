import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  COMMUNITY_CHAT_MAX_FILE_BYTES,
  type CommunityChatResult
} from '../shared/community-chat'
import {
  CHINESE_BQB_BASE_URL,
  COMMUNITY_STICKER_DEFAULT_LIMIT,
  COMMUNITY_STICKER_MAX_LIMIT,
  buildStickerAssetUrl,
  isCommunityStickerThumbUrl,
  isCommunityStickerUrl,
  isValidStickerSlug,
  sanitizeStoredStickers,
  stickerMimeTypeFromPath,
  type CommunityStickerCatalogSummary,
  type CommunityStickerCategory,
  type CommunityStickerItem,
  type CommunityStickerListQuery,
  type CommunityStickerPage
} from '../shared/community-stickers'

const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 15_000
const INDEX_MAX_BYTES = 4 * 1024 * 1024
const CATEGORY_MAX_BYTES = 4 * 1024 * 1024
const SEARCH_MAX_BYTES = 16 * 1024 * 1024

interface CachedEntry<T> {
  fetchedAt: number
  data: T
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPosInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function parseStickerItem(
  raw: unknown,
  fallbackCategory?: { slug: string; title: string }
): CommunityStickerItem | null {
  const row = asObject(raw)
  const src = typeof row.src === 'string' ? row.src.trim() : ''
  const url = buildStickerAssetUrl(src, 'media/')
  if (!url) return null
  const mimeType = stickerMimeTypeFromPath(src)
  if (!mimeType) return null

  const thumbRaw = typeof row.thumb === 'string' ? row.thumb.trim() : ''
  const thumbUrl = buildStickerAssetUrl(thumbRaw, 'thumbs/') ?? url

  const bytes = isPosInt(row.bytes) && row.bytes <= COMMUNITY_CHAT_MAX_FILE_BYTES ? row.bytes : 0
  if (bytes <= 0) return null

  const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim().slice(0, 64) : src.slice('media/'.length, 'media/'.length + 24)
  const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim().slice(0, 255) : src.slice('media/'.length)
  const label = typeof row.label === 'string' && row.label.trim() ? row.label.trim().slice(0, 128) : name.slice(0, 128)
  const width = isNonNegInt(row.width) ? row.width : 0
  const height = isNonNegInt(row.height) ? row.height : 0
  const animated = typeof row.animated === 'boolean' ? row.animated : mimeType === 'image/gif'
  const categorySlug = typeof row.category === 'string' && isValidStickerSlug(row.category)
    ? row.category
    : fallbackCategory?.slug
  const categoryTitle = typeof row.categoryTitle === 'string' && row.categoryTitle.trim()
    ? row.categoryTitle.trim().slice(0, 64)
    : fallbackCategory?.title

  return {
    id,
    name,
    label,
    url,
    thumbUrl,
    mimeType,
    bytes,
    width,
    height,
    animated,
    ...(categorySlug ? { categorySlug } : {}),
    ...(categoryTitle ? { categoryTitle } : {})
  }
}

export function parseStickerCatalogIndex(raw: unknown): CommunityStickerCatalogSummary | null {
  const root = asObject(raw)
  if (!Array.isArray(root.categories)) return null
  const seen = new Set<string>()
  const categories: CommunityStickerCategory[] = []
  for (const entry of root.categories) {
    const row = asObject(entry)
    const slug = typeof row.slug === 'string' ? row.slug.trim() : ''
    if (!isValidStickerSlug(slug) || seen.has(slug)) continue
    const title = typeof row.title === 'string' ? row.title.trim().slice(0, 64) : ''
    if (!title) continue
    const count = isNonNegInt(row.count) ? row.count : 0
    if (count <= 0) continue
    const cover = asObject(row.cover)
    const coverSrc = typeof cover.src === 'string' ? cover.src.trim() : ''
    const coverUrl = buildStickerAssetUrl(coverSrc, 'media/')
    const coverThumbRaw = typeof cover.thumb === 'string' ? cover.thumb.trim() : ''
    const coverThumbUrl = buildStickerAssetUrl(coverThumbRaw, 'thumbs/') ?? coverUrl
    if (!coverUrl || !coverThumbUrl) continue
    seen.add(slug)
    categories.push({
      slug,
      number: typeof row.number === 'string' ? row.number.trim().slice(0, 16) : '',
      title,
      count,
      coverUrl,
      coverThumbUrl,
      coverAnimated: Boolean(cover.animated)
    })
  }
  const total = isNonNegInt(root.total) ? root.total : categories.reduce((sum, item) => sum + item.count, 0)
  const animated = isNonNegInt(root.animated) ? root.animated : 0
  return { total, animated, categories }
}

export function parseStickerItemList(
  raw: unknown,
  fallbackCategory?: { slug: string; title: string }
): CommunityStickerItem[] | null {
  if (!Array.isArray(raw)) return null
  const seen = new Set<string>()
  const items: CommunityStickerItem[] = []
  for (const entry of raw) {
    const parsed = parseStickerItem(entry, fallbackCategory)
    if (!parsed || seen.has(parsed.url)) continue
    seen.add(parsed.url)
    items.push(parsed)
  }
  return items
}

export function searchStickerItems(items: CommunityStickerItem[], rawQuery: string): CommunityStickerItem[] {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return items

  const scored: Array<{ item: CommunityStickerItem; score: number; index: number }> = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const label = item.label.toLowerCase()
    const name = item.name.toLowerCase()
    const category = (item.categoryTitle ?? '').toLowerCase()
    const combined = `${label} ${name} ${category}`

    let matchedAll = true
    let allInLabel = true
    for (const token of tokens) {
      if (!combined.includes(token)) {
        matchedAll = false
        break
      }
      if (!label.includes(token)) {
        allInLabel = false
      }
    }
    if (!matchedAll) continue

    const joined = tokens.join(' ')
    let score = 1
    if (label === joined) score = 5
    else if (label.startsWith(joined)) score = 4
    else if (allInLabel) score = 3
    else if (tokens.some(token => label.includes(token))) score = 2
    scored.push({ item, score, index })
  }

  scored.sort((a, b) => (b.score - a.score) || (a.index - b.index))
  return scored.map(entry => entry.item)
}

function validateCachedCatalogSummary(raw: unknown): CommunityStickerCatalogSummary | null {
  const root = asObject(raw)
  if (!Array.isArray(root.categories)) return null
  const seen = new Set<string>()
  const categories: CommunityStickerCategory[] = []
  for (const entry of root.categories) {
    const row = asObject(entry)
    const slug = typeof row.slug === 'string' ? row.slug.trim() : ''
    if (!isValidStickerSlug(slug) || seen.has(slug)) continue
    const title = typeof row.title === 'string' ? row.title.trim().slice(0, 64) : ''
    if (!title) continue
    const count = isNonNegInt(row.count) ? row.count : 0
    if (count <= 0) continue
    const coverUrl = typeof row.coverUrl === 'string' ? row.coverUrl.trim() : ''
    const coverThumbUrl = typeof row.coverThumbUrl === 'string' ? row.coverThumbUrl.trim() : ''
    if (!isCommunityStickerUrl(coverUrl) || !isCommunityStickerThumbUrl(coverThumbUrl)) continue
    seen.add(slug)
    categories.push({
      slug,
      number: typeof row.number === 'string' ? row.number.trim().slice(0, 16) : '',
      title,
      count,
      coverUrl,
      coverThumbUrl,
      coverAnimated: Boolean(row.coverAnimated)
    })
  }
  if (categories.length === 0) return null
  const total = isNonNegInt(root.total) ? root.total : categories.reduce((sum, item) => sum + item.count, 0)
  const animated = isNonNegInt(root.animated) ? root.animated : 0
  return { total, animated, categories }
}

function validateCachedStickerList(raw: unknown): CommunityStickerItem[] | null {
  if (!Array.isArray(raw)) return null
  const items = sanitizeStoredStickers(raw, raw.length)
  return items.length > 0 ? items : null
}

async function readTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return response.text()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        throw new Error('表情包数据体积超出限制')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

export class CommunityStickerService {
  private readonly cacheDir: string
  private readonly request: typeof fetch
  private readonly now: () => number
  private indexCache: CachedEntry<CommunityStickerCatalogSummary> | null = null
  private searchCache: CachedEntry<CommunityStickerItem[]> | null = null
  private readonly categoryCache = new Map<string, CachedEntry<CommunityStickerItem[]>>()
  private readonly inflight = new Map<string, Promise<unknown>>()
  private readonly ttlMs: number

  constructor(
    cacheDir: string,
    request: typeof fetch = fetch,
    now: () => number = Date.now,
    ttlMs = CACHE_TTL_MS
  ) {
    this.cacheDir = cacheDir
    this.request = request
    this.now = now
    this.ttlMs = ttlMs
  }

  private isFresh(fetchedAt: number): boolean {
    return this.now() - fetchedAt < this.ttlMs
  }

  private cachePath(name: string): string {
    return join(this.cacheDir, name)
  }

  private async readDiskCache<T>(
    fileName: string,
    validate: (raw: unknown) => T | null
  ): Promise<CachedEntry<T> | null> {
    try {
      const text = await readFile(this.cachePath(fileName), 'utf8')
      const parsed = asObject(JSON.parse(text))
      if (!isNonNegInt(parsed.fetchedAt)) return null
      const data = validate(parsed.data)
      if (data === null) return null
      return { fetchedAt: parsed.fetchedAt, data }
    } catch {
      return null
    }
  }

  private async writeDiskCache<T>(fileName: string, entry: CachedEntry<T>): Promise<void> {
    try {
      await mkdir(this.cacheDir, { recursive: true })
      const target = this.cachePath(fileName)
      const temp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
      await writeFile(temp, JSON.stringify(entry), 'utf8')
      await rename(temp, target)
    } catch {
      // Disk caching is best-effort; memory cache still serves this session.
    }
  }

  private async fetchJSON(url: string, maxBytes: number): Promise<unknown> {
    const response = await this.request(url, {
      method: 'GET',
      redirect: 'follow',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    const text = await readTextWithLimit(response, maxBytes)
    return JSON.parse(text)
  }

  private runSingleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key)
    if (existing) return existing as Promise<T>
    const pending = fn().finally(() => {
      if (this.inflight.get(key) === pending) {
        this.inflight.delete(key)
      }
    })
    this.inflight.set(key, pending)
    return pending
  }

  private async loadIndex(forceRefresh = false): Promise<{ summary: CommunityStickerCatalogSummary; stale: boolean }> {
    if (!forceRefresh && this.indexCache && this.isFresh(this.indexCache.fetchedAt)) {
      return { summary: this.indexCache.data, stale: false }
    }

    const key = forceRefresh ? 'index:refresh' : 'index'
    return this.runSingleFlight(key, async () => {
      let fallback = this.indexCache
      if (!fallback) {
        fallback = await this.readDiskCache('index.json', validateCachedCatalogSummary)
        if (fallback) this.indexCache = fallback
      }
      if (!forceRefresh && fallback && this.isFresh(fallback.fetchedAt)) {
        return { summary: fallback.data, stale: false }
      }

      try {
        const raw = await this.fetchJSON(`${CHINESE_BQB_BASE_URL}catalog/index.json`, INDEX_MAX_BYTES)
        const parsed = parseStickerCatalogIndex(raw)
        if (!parsed || parsed.categories.length === 0) {
          throw new Error('表情包目录格式异常')
        }
        const entry: CachedEntry<CommunityStickerCatalogSummary> = { fetchedAt: this.now(), data: parsed }
        this.indexCache = entry
        await this.writeDiskCache('index.json', entry)
        return { summary: parsed, stale: false }
      } catch {
        if (fallback) {
          return { summary: fallback.data, stale: true }
        }
        throw new Error('加载表情包目录失败，请检查网络或代理设置后重试。')
      }
    })
  }

  private async loadCategoryItems(slug: string, forceRefresh = false): Promise<{ items: CommunityStickerItem[]; stale: boolean }> {
    const cached = this.categoryCache.get(slug) ?? null
    if (!forceRefresh && cached && this.isFresh(cached.fetchedAt)) {
      return { items: cached.data, stale: false }
    }

    const key = forceRefresh ? `cat:${slug}:refresh` : `cat:${slug}`
    return this.runSingleFlight(key, async () => {
      const categoryMeta = this.indexCache?.data.categories.find(item => item.slug === slug)
      const fallbackMeta = categoryMeta ? { slug: categoryMeta.slug, title: categoryMeta.title } : { slug, title: '' }
      const fileName = `cat-${slug}.json`
      const validator = (raw: unknown): CommunityStickerItem[] | null => parseStickerItemList(raw, fallbackMeta)

      let fallback = this.categoryCache.get(slug) ?? null
      if (!fallback) {
        fallback = await this.readDiskCache(fileName, validateCachedStickerList)
        if (fallback) this.categoryCache.set(slug, fallback)
      }
      if (!forceRefresh && fallback && this.isFresh(fallback.fetchedAt)) {
        return { items: fallback.data, stale: false }
      }

      try {
        const raw = await this.fetchJSON(`${CHINESE_BQB_BASE_URL}catalog/${slug}.json`, CATEGORY_MAX_BYTES)
        const parsed = validator(raw)
        if (!parsed) throw new Error('表情包分类数据格式异常')
        const entry: CachedEntry<CommunityStickerItem[]> = { fetchedAt: this.now(), data: parsed }
        this.categoryCache.set(slug, entry)
        await this.writeDiskCache(fileName, entry)
        return { items: parsed, stale: false }
      } catch {
        if (fallback) {
          return { items: fallback.data, stale: true }
        }
        throw new Error('加载该分类表情包失败，请稍后重试。')
      }
    })
  }

  private async loadSearchIndex(forceRefresh = false): Promise<{ items: CommunityStickerItem[]; stale: boolean }> {
    if (!forceRefresh && this.searchCache && this.isFresh(this.searchCache.fetchedAt)) {
      return { items: this.searchCache.data, stale: false }
    }

    const key = forceRefresh ? 'search:refresh' : 'search'
    return this.runSingleFlight(key, async () => {
      let fallback = this.searchCache
      if (!fallback) {
        fallback = await this.readDiskCache('search.json', validateCachedStickerList)
        if (fallback) this.searchCache = fallback
      }
      if (!forceRefresh && fallback && this.isFresh(fallback.fetchedAt)) {
        return { items: fallback.data, stale: false }
      }

      try {
        const raw = await this.fetchJSON(`${CHINESE_BQB_BASE_URL}catalog/search.json`, SEARCH_MAX_BYTES)
        const parsed = parseStickerItemList(raw)
        if (!parsed) throw new Error('表情包搜索索引格式异常')
        const entry: CachedEntry<CommunityStickerItem[]> = { fetchedAt: this.now(), data: parsed }
        this.searchCache = entry
        await this.writeDiskCache('search.json', entry)
        return { items: parsed, stale: false }
      } catch {
        if (fallback) {
          return { items: fallback.data, stale: true }
        }
        throw new Error('加载表情包搜索索引失败，请检查网络或代理设置后重试。')
      }
    })
  }

  async getCategories(forceRefresh = false): Promise<CommunityChatResult<CommunityStickerCatalogSummary>> {
    try {
      const { summary, stale } = await this.loadIndex(forceRefresh)
      return { ok: true, value: stale ? { ...summary, stale: true } : summary }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : '加载表情包目录失败，请重试。'
      }
    }
  }

  async listStickers(query: CommunityStickerListQuery = {}): Promise<CommunityChatResult<CommunityStickerPage>> {
    try {
      const offset = isNonNegInt(query.offset) ? query.offset : 0
      const rawLimit = isPosInt(query.limit) ? query.limit : COMMUNITY_STICKER_DEFAULT_LIMIT
      const limit = Math.min(rawLimit, COMMUNITY_STICKER_MAX_LIMIT)
      const searchText = typeof query.query === 'string' ? query.query.trim() : ''

      if (searchText) {
        const { items: allItems, stale } = await this.loadSearchIndex(false)
        const matched = searchStickerItems(allItems, searchText)
        const pageItems = matched.slice(offset, offset + limit)
        return {
          ok: true,
          value: {
            items: pageItems,
            total: matched.length,
            offset,
            hasMore: offset + pageItems.length < matched.length,
            ...(stale ? { stale: true } : {})
          }
        }
      }

      let slug = typeof query.categorySlug === 'string' ? query.categorySlug.trim() : ''
      if (slug) {
        if (!isValidStickerSlug(slug)) {
          return { ok: false, message: '无效的表情包分类。' }
        }
      } else {
        const { summary } = await this.loadIndex(false)
        const first = summary.categories[0]
        if (!first) {
          return { ok: true, value: { items: [], total: 0, offset: 0, hasMore: false } }
        }
        slug = first.slug
      }

      const { items, stale } = await this.loadCategoryItems(slug, false)
      const pageItems = items.slice(offset, offset + limit)
      return {
        ok: true,
        value: {
          items: pageItems,
          total: items.length,
          offset,
          hasMore: offset + pageItems.length < items.length,
          ...(stale ? { stale: true } : {})
        }
      }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : '加载表情包失败，请重试。'
      }
    }
  }

  async refresh(): Promise<CommunityChatResult<CommunityStickerCatalogSummary>> {
    // Mark in-memory category & search caches stale so subsequent loads re-fetch,
    // while keeping them available as fallback if the network fails.
    if (this.searchCache) {
      this.searchCache = { fetchedAt: 0, data: this.searchCache.data }
    }
    for (const [slug, entry] of this.categoryCache) {
      this.categoryCache.set(slug, { fetchedAt: 0, data: entry.data })
    }
    return this.getCategories(true)
  }
}
