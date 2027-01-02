import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX, KeyboardEvent, MouseEvent, RefObject, UIEvent, WheelEvent } from 'react'
import { Popover } from '@base-ui/react/popover'
import {
  CHINESE_BQB_REPO_URL,
  COMMUNITY_STICKER_DEFAULT_LIMIT,
  type CommunityStickerCatalogSummary,
  type CommunityStickerCategory,
  type CommunityStickerItem
} from '@shared/community-stickers'
import WorkspaceIcon from '../WorkspaceIcon'
import { emojiGroups, emojiLabel, recentEmoji, searchEmoji } from './emoji'
import {
  HOT_STICKER_KEYWORDS,
  filterStickerCategories,
  isStickerFavorited,
  pickerTabStorageKey
} from './stickers'

type EmojiGroup = keyof typeof emojiGroups
type PickerTab = 'emoji' | 'favorites' | 'search' | `category:${string}`

interface CategoryFeedState {
  items: CommunityStickerItem[]
  total: number
  hasMore: boolean
  loading: boolean
  error: string
  stale?: boolean
}

const emojiGroupNames = Object.keys(emojiGroups) as EmojiGroup[]

function readRecentEmoji(key: string): string[] {
  try {
    return recentEmoji(JSON.parse(localStorage.getItem(key) ?? '[]'))
  } catch {
    return []
  }
}

function readSavedTab(key: string): PickerTab {
  try {
    const value = localStorage.getItem(key)
    if (value === 'emoji' || value === 'favorites' || value === 'search') return value
    if (value && value.startsWith('category:') && value.length > 'category:'.length) {
      return value as PickerTab
    }
  } catch {
    // Ignore unavailable storage.
  }
  return 'emoji'
}

function writeSavedTab(key: string, tab: PickerTab): void {
  try {
    localStorage.setItem(key, tab)
  } catch {
    // Ignore unavailable storage.
  }
}

function StickerThumbImage({
  thumbUrl,
  fallbackUrl,
  alt
}: {
  thumbUrl: string
  fallbackUrl: string
  alt: string
}): JSX.Element {
  const [src, setSrc] = useState(thumbUrl)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setSrc(thumbUrl)
    setFailed(false)
  }, [thumbUrl, fallbackUrl])

  if (failed) {
    return <span className="cchat__sticker-broken" aria-hidden="true">图</span>
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (src !== fallbackUrl) {
          setSrc(fallbackUrl)
        } else {
          setFailed(true)
        }
      }}
    />
  )
}

function CategoryCoverThumb({ category }: { category: CommunityStickerCategory }): JSX.Element {
  const [src, setSrc] = useState(category.coverThumbUrl)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setSrc(category.coverThumbUrl)
    setFailed(false)
  }, [category.coverThumbUrl, category.coverUrl])

  if (failed) {
    const initial = [...(category.title.trim() || '?')][0] ?? '?'
    return <span className="cchat__sticker-dock-fallback" aria-hidden="true">{initial}</span>
  }

  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => {
        if (src !== category.coverUrl) {
          setSrc(category.coverUrl)
        } else {
          setFailed(true)
        }
      }}
    />
  )
}

export default function EmojiPicker({
  accountKey,
  container,
  disabled,
  favoriteStickers,
  recentStickers,
  onPick,
  onPickSticker,
  onToggleFavoriteSticker
}: {
  accountKey: string
  container: RefObject<HTMLDivElement | null>
  disabled: boolean
  favoriteStickers: CommunityStickerItem[]
  recentStickers: CommunityStickerItem[]
  onPick: (symbol: string) => void
  onPickSticker: (sticker: CommunityStickerItem) => void
  onToggleFavoriteSticker: (sticker: CommunityStickerItem) => void
}): JSX.Element {
  const emojiRecentKey = `community-chat:recent-emoji:${accountKey}`
  const tabStorageKey = pickerTabStorageKey(accountKey)

  const [open, setOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<PickerTab>(() => readSavedTab(tabStorageKey))

  // Emoji tab state
  const [recentEmojis, setRecentEmojis] = useState(() => readRecentEmoji(emojiRecentKey))
  const [emojiGroup, setEmojiGroup] = useState<EmojiGroup>('表情')
  const [emojiQuery, setEmojiQuery] = useState('')
  const emojiGridRef = useRef<HTMLDivElement>(null)

  // Sticker catalog & feeds state
  const [catalog, setCatalog] = useState<CommunityStickerCatalogSummary | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const [categoryFeeds, setCategoryFeeds] = useState<Record<string, CategoryFeedState>>({})

  // Sticker search state
  const [stickerQuery, setStickerQuery] = useState('')
  const [searchFeed, setSearchFeed] = useState<CategoryFeedState>({
    items: [],
    total: 0,
    hasMore: false,
    loading: false,
    error: ''
  })

  const dockRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchSeqRef = useRef(0)
  const categoryFeedsRef = useRef(categoryFeeds)
  categoryFeedsRef.current = categoryFeeds

  const activeCategorySlug = activeTab.startsWith('category:') ? activeTab.slice('category:'.length) : null
  const activeCategory = activeCategorySlug
    ? catalog?.categories.find(cat => cat.slug === activeCategorySlug) ?? null
    : null

  const selectTab = useCallback((nextTab: PickerTab): void => {
    setActiveTab(nextTab)
    writeSavedTab(tabStorageKey, nextTab)
  }, [tabStorageKey])

  const loadCatalog = useCallback(async (forceRefresh = false): Promise<void> => {
    setCatalogLoading(true)
    setCatalogError('')
    try {
      const res = forceRefresh
        ? await window.api.refreshCommunityStickers()
        : await window.api.getCommunityStickerCategories()
      if (!res.ok) {
        setCatalogError(res.message)
        return
      }
      setCatalog(res.value)
      if (forceRefresh) {
        setCategoryFeeds({})
      }
    } catch {
      setCatalogError('加载表情包目录失败，请重试。')
    } finally {
      setCatalogLoading(false)
    }
  }, [])

  const loadCategoryPage = useCallback(async (slug: string, append: boolean): Promise<void> => {
    const existing = categoryFeedsRef.current[slug]
    if (existing?.loading) return
    if (append && existing && !existing.hasMore) return
    const offset = append && existing ? existing.items.length : 0

    setCategoryFeeds(prev => ({
      ...prev,
      [slug]: {
        items: append ? (prev[slug]?.items ?? []) : [],
        total: prev[slug]?.total ?? 0,
        hasMore: prev[slug]?.hasMore ?? false,
        loading: true,
        error: '',
        stale: prev[slug]?.stale
      }
    }))

    try {
      const res = await window.api.listCommunityStickers({
        categorySlug: slug,
        offset,
        limit: COMMUNITY_STICKER_DEFAULT_LIMIT
      })
      if (!res.ok) {
        setCategoryFeeds(prev => ({
          ...prev,
          [slug]: {
            items: prev[slug]?.items ?? [],
            total: prev[slug]?.total ?? 0,
            hasMore: prev[slug]?.hasMore ?? false,
            loading: false,
            error: res.message,
            stale: prev[slug]?.stale
          }
        }))
        return
      }
      setCategoryFeeds(prev => {
        const currentItems = append ? (prev[slug]?.items ?? []) : []
        const seen = new Set(currentItems.map(item => item.url))
        const merged = [...currentItems]
        for (const item of res.value.items) {
          if (!seen.has(item.url)) {
            seen.add(item.url)
            merged.push(item)
          }
        }
        return {
          ...prev,
          [slug]: {
            items: merged,
            total: res.value.total,
            hasMore: res.value.hasMore,
            loading: false,
            error: '',
            stale: res.value.stale
          }
        }
      })
    } catch {
      setCategoryFeeds(prev => ({
        ...prev,
        [slug]: {
          items: prev[slug]?.items ?? [],
          total: prev[slug]?.total ?? 0,
          hasMore: prev[slug]?.hasMore ?? false,
          loading: false,
          error: '加载该专辑表情包失败，请重试。',
          stale: prev[slug]?.stale
        }
      }))
    }
  }, [])

  const runStickerSearch = useCallback(async (rawQuery: string, append: boolean, offset = 0): Promise<void> => {
    const trimmed = rawQuery.trim()
    const seq = ++searchSeqRef.current
    if (!trimmed) {
      setSearchFeed({ items: [], total: 0, hasMore: false, loading: false, error: '' })
      return
    }
    setSearchFeed(prev => ({
      items: append ? prev.items : [],
      total: append ? prev.total : 0,
      hasMore: append ? prev.hasMore : false,
      loading: true,
      error: '',
      stale: prev.stale
    }))
    try {
      const res = await window.api.listCommunityStickers({
        query: trimmed,
        offset,
        limit: COMMUNITY_STICKER_DEFAULT_LIMIT
      })
      if (searchSeqRef.current !== seq) return
      if (!res.ok) {
        setSearchFeed(prev => ({
          ...prev,
          loading: false,
          error: res.message
        }))
        return
      }
      setSearchFeed(prev => {
        const currentItems = append ? prev.items : []
        const seen = new Set(currentItems.map(item => item.url))
        const merged = [...currentItems]
        for (const item of res.value.items) {
          if (!seen.has(item.url)) {
            seen.add(item.url)
            merged.push(item)
          }
        }
        return {
          items: merged,
          total: res.value.total,
          hasMore: res.value.hasMore,
          loading: false,
          error: '',
          stale: res.value.stale
        }
      })
    } catch {
      if (searchSeqRef.current !== seq) return
      setSearchFeed(prev => ({
        ...prev,
        loading: false,
        error: '搜索表情包失败，请重试。'
      }))
    }
  }, [])

  // Fetch sticker categories once when popover opens.
  useEffect(() => {
    if (!open || catalog || catalogLoading) return
    void loadCatalog(false)
  }, [open, catalog, catalogLoading, loadCatalog])

  // If saved category slug no longer exists after catalog loads, fall back to search/square tab.
  useEffect(() => {
    if (!open || !catalog || !activeCategorySlug) return
    if (!catalog.categories.some(cat => cat.slug === activeCategorySlug)) {
      selectTab('search')
    }
  }, [open, catalog, activeCategorySlug, selectTab])

  // Load items when switching to a category tab.
  useEffect(() => {
    if (!open || !activeCategorySlug) return
    const existing = categoryFeedsRef.current[activeCategorySlug]
    if (!existing) {
      void loadCategoryPage(activeCategorySlug, false)
    }
  }, [open, activeCategorySlug, loadCategoryPage])

  // Scroll active album cover into view in the WeChat-style bottom dock.
  useEffect(() => {
    if (!open || !activeCategorySlug) return
    const dock = dockRef.current
    if (!dock) return
    const target = dock.querySelector<HTMLElement>(`[data-sticker-slug="${CSS.escape(activeCategorySlug)}"]`)
    target?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [open, activeCategorySlug, catalog])

  // Focus search input when switching to the search tab.
  useEffect(() => {
    if (!open || activeTab !== 'search') return
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open, activeTab])

  // Debounced sticker search.
  useEffect(() => {
    if (!open || activeTab !== 'search') return
    const trimmed = stickerQuery.trim()
    if (!trimmed) {
      searchSeqRef.current += 1
      setSearchFeed({ items: [], total: 0, hasMore: false, loading: false, error: '' })
      return
    }
    const timer = setTimeout(() => {
      void runStickerSearch(trimmed, false, 0)
    }, 180)
    return () => clearTimeout(timer)
  }, [open, activeTab, stickerQuery, runStickerSearch])

  // Emoji helpers
  const searchingEmoji = Boolean(emojiQuery.trim())
  const emojiSymbols = searchingEmoji ? searchEmoji(emojiQuery) : Object.keys(emojiGroups[emojiGroup])

  function pickEmoji(symbol: string): void {
    if (disabled) return
    setOpen(false)
    onPick(symbol)
    const next = recentEmoji([symbol, ...recentEmojis])
    setRecentEmojis(next)
    try {
      localStorage.setItem(emojiRecentKey, JSON.stringify(next))
    } catch {
      // Ignore storage errors.
    }
  }

  function pickSticker(sticker: CommunityStickerItem): void {
    if (disabled) return
    setOpen(false)
    onPickSticker(sticker)
  }

  function handleToggleFavoriteClick(event: MouseEvent<HTMLButtonElement>, sticker: CommunityStickerItem): void {
    event.preventDefault()
    event.stopPropagation()
    onToggleFavoriteSticker(sticker)
  }

  function renderEmojiButton(symbol: string): JSX.Element {
    const label = emojiLabel(symbol)
    return (
      <button type="button" key={symbol} title={label} aria-label={label} onClick={() => pickEmoji(symbol)}>
        {symbol}
      </button>
    )
  }

  function navigateEmojiGrid(event: KeyboardEvent<HTMLDivElement>): void {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -9, ArrowDown: 9 }
    if (!(event.key in offsets)) return
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    event.preventDefault()
    buttons[index + offsets[event.key]]?.focus()
  }

  function handleDockWheel(event: WheelEvent<HTMLDivElement>): void {
    const el = dockRef.current
    if (!el || el.scrollWidth <= el.clientWidth) return
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      event.preventDefault()
      el.scrollLeft += event.deltaY
    }
  }

  function nudgeDock(direction: -1 | 1): void {
    dockRef.current?.scrollBy({ left: direction * 180, behavior: 'smooth' })
  }

  function handleStickerGridScroll(event: UIEvent<HTMLDivElement>): void {
    const el = event.currentTarget
    if (el.scrollHeight - el.scrollTop - el.clientHeight > 120) return
    if (activeTab === 'search') {
      const trimmed = stickerQuery.trim()
      if (trimmed && !searchFeed.loading && searchFeed.hasMore) {
        void runStickerSearch(trimmed, true, searchFeed.items.length)
      }
    } else if (activeCategorySlug) {
      const feed = categoryFeeds[activeCategorySlug]
      if (feed && !feed.loading && feed.hasMore) {
        void loadCategoryPage(activeCategorySlug, true)
      }
    }
  }

  function renderStickerTile(sticker: CommunityStickerItem, keyPrefix: string): JSX.Element {
    const favorited = isStickerFavorited(favoriteStickers, sticker.url)
    const tip = sticker.categoryTitle && !sticker.label.includes(sticker.categoryTitle)
      ? `${sticker.label}（${sticker.categoryTitle}）`
      : sticker.label
    return (
      <div
        key={`${keyPrefix}-${sticker.url}`}
        className="cchat__sticker-card"
        title={`点击发送：${tip}`}
      >
        <button
          type="button"
          className="cchat__sticker-tile"
          disabled={disabled}
          aria-label={`发送表情包 ${sticker.label}`}
          onClick={() => pickSticker(sticker)}
        >
          <StickerThumbImage
            thumbUrl={sticker.thumbUrl}
            fallbackUrl={sticker.url}
            alt={sticker.label}
          />
          {sticker.animated ? <span className="cchat__sticker-gif">GIF</span> : null}
        </button>
        <button
          type="button"
          className={`cchat__sticker-fav${favorited ? ' cchat__sticker-fav--active' : ''}`}
          title={favorited ? '移出收藏表情' : '添加到收藏表情'}
          aria-label={favorited ? `移出收藏 ${sticker.label}` : `收藏 ${sticker.label}`}
          aria-pressed={favorited}
          onClick={event => handleToggleFavoriteClick(event, sticker)}
        >
          <WorkspaceIcon name="Heart" size={12} />
        </button>
      </div>
    )
  }

  const activeCategoryFeed = activeCategorySlug ? categoryFeeds[activeCategorySlug] : undefined
  const searchingStickers = Boolean(stickerQuery.trim())
  const matchedCategories = searchingStickers && catalog
    ? filterStickerCategories(catalog.categories, stickerQuery).slice(0, 6)
    : []

  return (
    <Popover.Root
      modal={false}
      open={open}
      onOpenChange={next => {
        if (next) setEmojiQuery('')
        setOpen(next)
      }}
    >
      <Popover.Trigger className="cchat__icon-btn" title="表情与表情包" aria-label="表情与表情包" disabled={disabled}>
        <WorkspaceIcon name="Smile" size={18} />
      </Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Positioner
          className="cchat__emoji-positioner"
          positionMethod="fixed"
          side="top"
          align="start"
          sideOffset={10}
          collisionPadding={10}
        >
          <Popover.Popup className="cchat__picker" aria-label="选择表情或表情包">
            <div className="cchat__picker-body">
              {activeTab === 'emoji' ? (
                <div className="cchat__emoji-pane">
                  <label className="cchat__emoji-search">
                    <WorkspaceIcon name="Search" size={15} />
                    <input
                      type="search"
                      aria-label="搜索 Emoji"
                      placeholder="搜索默认 Emoji"
                      value={emojiQuery}
                      onChange={event => setEmojiQuery(event.target.value)}
                      onKeyDown={event => {
                        if (event.nativeEvent.isComposing || !emojiSymbols.length) return
                        if (event.key === 'ArrowDown') {
                          event.preventDefault()
                          emojiGridRef.current?.querySelector('button')?.focus()
                        } else if (event.key === 'Enter' && searchingEmoji) {
                          event.preventDefault()
                          pickEmoji(emojiSymbols[0])
                        }
                      }}
                    />
                  </label>
                  {!searchingEmoji && recentEmojis.length > 0 ? (
                    <div className="cchat__emoji-recent">
                      <div className="cchat__emoji-heading">最近使用</div>
                      <div className="cchat__emoji-grid cchat__emoji-grid--compact" onKeyDown={navigateEmojiGrid}>
                        {recentEmojis.map(renderEmojiButton)}
                      </div>
                    </div>
                  ) : null}
                  {!searchingEmoji ? (
                    <div className="cchat__emoji-groups" role="group" aria-label="Emoji 分类">
                      {emojiGroupNames.map(name => (
                        <button
                          key={name}
                          type="button"
                          aria-pressed={emojiGroup === name}
                          onClick={() => setEmojiGroup(name)}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {emojiSymbols.length ? (
                    <div
                      className="cchat__emoji-grid"
                      ref={emojiGridRef}
                      key={searchingEmoji ? emojiQuery : emojiGroup}
                      onKeyDown={navigateEmojiGrid}
                    >
                      {emojiSymbols.map(renderEmojiButton)}
                    </div>
                  ) : (
                    <div className="cchat__emoji-empty" role="status">没有找到表情，试试“笑”或“点赞”</div>
                  )}
                </div>
              ) : activeTab === 'favorites' ? (
                <div className="cchat__sticker-pane">
                  <div className="cchat__sticker-header">
                    <span className="cchat__sticker-title">收藏与常用表情</span>
                    <button
                      type="button"
                      className="cchat__sticker-action"
                      onClick={() => selectTab('search')}
                    >
                      去表情广场
                    </button>
                  </div>
                  <div className="cchat__sticker-scroll">
                    {favoriteStickers.length === 0 && recentStickers.length === 0 ? (
                      <div className="cchat__sticker-empty">
                        <p>还没有收藏或最近发送过的表情包</p>
                        <small>点下方专辑或搜索发图，也可右键群聊里的表情包收藏到这里</small>
                        <button
                          type="button"
                          className="cchat__sticker-pill-btn"
                          onClick={() => selectTab('search')}
                        >
                          浏览 ChineseBQB 表情包
                        </button>
                      </div>
                    ) : (
                      <>
                        {favoriteStickers.length > 0 ? (
                          <section className="cchat__sticker-section">
                            <div className="cchat__sticker-section-title">
                              添加的单个表情（{favoriteStickers.length}）
                            </div>
                            <div className="cchat__sticker-grid">
                              {favoriteStickers.map(item => renderStickerTile(item, 'fav'))}
                            </div>
                          </section>
                        ) : null}
                        {recentStickers.length > 0 ? (
                          <section className="cchat__sticker-section">
                            <div className="cchat__sticker-section-title">
                              最近使用（{recentStickers.length}）
                            </div>
                            <div className="cchat__sticker-grid">
                              {recentStickers.map(item => renderStickerTile(item, 'recent'))}
                            </div>
                          </section>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              ) : activeTab === 'search' ? (
                <div className="cchat__sticker-pane">
                  <div className="cchat__sticker-search-row">
                    <label className="cchat__emoji-search cchat__sticker-search-box">
                      <WorkspaceIcon name="Search" size={15} />
                      <input
                        ref={searchInputRef}
                        type="search"
                        aria-label="搜索表情包"
                        placeholder={catalog ? `搜索 ${catalog.total} 张表情包（如：滑稽、猫、罗翔）` : '搜索表情包（如：滑稽、猫、罗翔）'}
                        value={stickerQuery}
                        onChange={event => setStickerQuery(event.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="cchat__sticker-refresh"
                      title="刷新表情包目录缓存"
                      aria-label="刷新表情包目录"
                      disabled={catalogLoading}
                      onClick={() => void loadCatalog(true)}
                    >
                      <WorkspaceIcon name="RefreshCw" size={14} />
                    </button>
                  </div>

                  <div className="cchat__sticker-scroll" onScroll={handleStickerGridScroll}>
                    {searchingStickers ? (
                      <>
                        {matchedCategories.length > 0 ? (
                          <div className="cchat__sticker-section">
                            <div className="cchat__sticker-section-title">匹配专辑</div>
                            <div className="cchat__sticker-chips">
                              {matchedCategories.map(cat => (
                                <button
                                  key={cat.slug}
                                  type="button"
                                  className="cchat__sticker-chip"
                                  onClick={() => selectTab(`category:${cat.slug}`)}
                                >
                                  {cat.title}（{cat.count}）
                                </button>
                              ))}
                            </div>
                          </div>
                        ) : null}
                        {searchFeed.error ? (
                          <div className="cchat__sticker-empty">
                            <p>{searchFeed.error}</p>
                            <button
                              type="button"
                              className="cchat__sticker-pill-btn"
                              onClick={() => void runStickerSearch(stickerQuery, false, 0)}
                            >
                              重试
                            </button>
                          </div>
                        ) : searchFeed.loading && searchFeed.items.length === 0 ? (
                          <div className="cchat__sticker-empty">正在搜索表情包…</div>
                        ) : searchFeed.items.length === 0 ? (
                          <div className="cchat__sticker-empty">
                            <p>没有找到「{stickerQuery.trim()}」相关的表情包</p>
                            <small>可换个关键词，或直接点下方专辑浏览</small>
                          </div>
                        ) : (
                          <>
                            <div className="cchat__sticker-section-title">
                              找到 {searchFeed.total} 张表情包{searchFeed.stale ? '（离线缓存）' : ''}
                            </div>
                            <div className="cchat__sticker-grid">
                              {searchFeed.items.map(item => renderStickerTile(item, 'search'))}
                            </div>
                            {searchFeed.hasMore ? (
                              <div className="cchat__sticker-more">
                                <button
                                  type="button"
                                  className="cchat__sticker-pill-btn"
                                  disabled={searchFeed.loading}
                                  onClick={() => void runStickerSearch(stickerQuery, true, searchFeed.items.length)}
                                >
                                  {searchFeed.loading ? '正在加载…' : '加载更多'}
                                </button>
                              </div>
                            ) : null}
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="cchat__sticker-section-title">热门搜索</div>
                        <div className="cchat__sticker-chips">
                          {HOT_STICKER_KEYWORDS.map(keyword => (
                            <button
                              key={keyword}
                              type="button"
                              className="cchat__sticker-chip"
                              onClick={() => setStickerQuery(keyword)}
                            >
                              {keyword}
                            </button>
                          ))}
                        </div>

                        <div className="cchat__sticker-section-title cchat__sticker-section-title--row">
                          <span>
                            全部表情专辑{catalog ? `（${catalog.categories.length} 个 · ${catalog.total} 张）` : ''}
                            {catalog?.stale ? ' · 离线缓存' : ''}
                          </span>
                          <a
                            className="cchat__sticker-source"
                            href={CHINESE_BQB_REPO_URL}
                            target="_blank"
                            rel="noreferrer"
                            title="表情包素材来自开源项目 ChineseBQB"
                          >
                            ChineseBQB
                          </a>
                        </div>

                        {catalogError && !catalog ? (
                          <div className="cchat__sticker-empty">
                            <p>{catalogError}</p>
                            <button
                              type="button"
                              className="cchat__sticker-pill-btn"
                              onClick={() => void loadCatalog(false)}
                            >
                              重试加载
                            </button>
                          </div>
                        ) : catalogLoading && !catalog ? (
                          <div className="cchat__sticker-empty">正在加载表情包目录…</div>
                        ) : catalog ? (
                          <div className="cchat__sticker-albums">
                            {catalog.categories.map(cat => (
                              <button
                                key={cat.slug}
                                type="button"
                                className="cchat__sticker-album"
                                title={`${cat.title}（${cat.count} 张）`}
                                onClick={() => selectTab(`category:${cat.slug}`)}
                              >
                                <span className="cchat__sticker-album-cover">
                                  <CategoryCoverThumb category={cat} />
                                </span>
                                <span className="cchat__sticker-album-meta">
                                  <span className="cchat__sticker-album-title">{cat.title}</span>
                                  <span className="cchat__sticker-album-count">{cat.count} 张</span>
                                </span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="cchat__sticker-pane">
                  <div className="cchat__sticker-header">
                    <span className="cchat__sticker-title">
                      {activeCategory ? `${activeCategory.title}（${activeCategory.count}）` : '表情专辑'}
                      {activeCategoryFeed?.stale ? ' · 离线缓存' : ''}
                    </span>
                    <button
                      type="button"
                      className="cchat__sticker-action"
                      onClick={() => selectTab('search')}
                    >
                      搜图 / 全部分类
                    </button>
                  </div>
                  <div className="cchat__sticker-scroll" onScroll={handleStickerGridScroll}>
                    {!activeCategoryFeed || (activeCategoryFeed.loading && activeCategoryFeed.items.length === 0) ? (
                      <div className="cchat__sticker-empty">正在加载专辑表情包…</div>
                    ) : activeCategoryFeed.error && activeCategoryFeed.items.length === 0 ? (
                      <div className="cchat__sticker-empty">
                        <p>{activeCategoryFeed.error}</p>
                        {activeCategorySlug ? (
                          <button
                            type="button"
                            className="cchat__sticker-pill-btn"
                            onClick={() => void loadCategoryPage(activeCategorySlug, false)}
                          >
                            重试
                          </button>
                        ) : null}
                      </div>
                    ) : activeCategoryFeed.items.length === 0 ? (
                      <div className="cchat__sticker-empty">该专辑暂无可用表情包</div>
                    ) : (
                      <>
                        <div className="cchat__sticker-grid">
                          {activeCategoryFeed.items.map(item => renderStickerTile(item, activeCategorySlug ?? 'cat'))}
                        </div>
                        {activeCategoryFeed.hasMore && activeCategorySlug ? (
                          <div className="cchat__sticker-more">
                            <button
                              type="button"
                              className="cchat__sticker-pill-btn"
                              disabled={activeCategoryFeed.loading}
                              onClick={() => void loadCategoryPage(activeCategorySlug, true)}
                            >
                              {activeCategoryFeed.loading ? '正在加载…' : '加载更多'}
                            </button>
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="cchat__picker-dock" role="tablist" aria-label="表情与表情包分组">
              <div className="cchat__picker-dock-fixed">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'search'}
                  className={`cchat__picker-dock-btn${activeTab === 'search' ? ' is-active' : ''}`}
                  title="搜索与全部表情包（ChineseBQB）"
                  aria-label="搜索表情包"
                  onClick={() => selectTab('search')}
                >
                  <WorkspaceIcon name="Search" size={16} />
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'emoji'}
                  className={`cchat__picker-dock-btn${activeTab === 'emoji' ? ' is-active' : ''}`}
                  title="默认 Emoji"
                  aria-label="默认 Emoji"
                  onClick={() => selectTab('emoji')}
                >
                  <WorkspaceIcon name="Smile" size={17} />
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'favorites'}
                  className={`cchat__picker-dock-btn${activeTab === 'favorites' ? ' is-active' : ''}`}
                  title="收藏与常用表情包"
                  aria-label="收藏与常用表情包"
                  onClick={() => selectTab('favorites')}
                >
                  <WorkspaceIcon name="Heart" size={16} />
                </button>
              </div>

              <div className="cchat__picker-dock-scroll" ref={dockRef} onWheel={handleDockWheel}>
                {catalog?.categories.map(cat => {
                  const tabId: PickerTab = `category:${cat.slug}`
                  const active = activeTab === tabId
                  return (
                    <button
                      key={cat.slug}
                      type="button"
                      role="tab"
                      data-sticker-slug={cat.slug}
                      aria-selected={active}
                      className={`cchat__picker-dock-btn cchat__picker-dock-album${active ? ' is-active' : ''}`}
                      title={`${cat.title}（${cat.count} 张）`}
                      aria-label={`${cat.title} 表情专辑`}
                      onClick={() => selectTab(tabId)}
                    >
                      <CategoryCoverThumb category={cat} />
                    </button>
                  )
                })}
              </div>

              {catalog && catalog.categories.length > 6 ? (
                <div className="cchat__picker-dock-nav">
                  <button
                    type="button"
                    className="cchat__picker-dock-arrow"
                    title="向左滚动专辑"
                    aria-label="向左滚动专辑"
                    onClick={() => nudgeDock(-1)}
                  >
                    <WorkspaceIcon name="ChevronLeft" size={14} />
                  </button>
                  <button
                    type="button"
                    className="cchat__picker-dock-arrow"
                    title="向右滚动专辑"
                    aria-label="向右滚动专辑"
                    onClick={() => nudgeDock(1)}
                  >
                    <WorkspaceIcon name="ChevronRight" size={14} />
                  </button>
                </div>
              ) : null}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
