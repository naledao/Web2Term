import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

const nodeRequire = createRequire(import.meta.url)
function load(path, dependencies = {}) {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  new Function('exports', 'require', code)(exports, name => dependencies[name] ?? nodeRequire(name))
  return exports
}

const sharedChat = load('../src/shared/community-chat.ts')
const sharedStickers = load('../src/shared/community-stickers.ts', {
  './community-chat': sharedChat
})
const mainStickers = load('../src/main/community-stickers.ts', {
  '../shared/community-chat': sharedChat,
  '../shared/community-stickers': sharedStickers
})
const rendererStickers = load('../src/renderer/src/components/chat/stickers.ts', {
  '@shared/community-stickers': sharedStickers
})

const {
  CHINESE_BQB_BASE_URL,
  attachmentToStickerItem,
  buildStickerAssetUrl,
  deriveStickerThumbUrl,
  findPrimaryStickerAttachment,
  isCommunityStickerUrl,
  isStickerOnlyMessage,
  isValidStickerSlug,
  sanitizeStoredStickers,
  stickerMimeTypeFromPath,
  stickerToAttachment
} = sharedStickers
const {
  CommunityStickerService,
  parseStickerCatalogIndex,
  parseStickerItemList,
  searchStickerItems
} = mainStickers
const {
  filterStickerCategories,
  isStickerFavorited,
  pushRecentSticker,
  toggleFavoriteSticker
} = rendererStickers

const SAMPLE_HASH_1 = 'c72b8ff98fb24bb2f910a095100ceaecf2dd6531e61b3dbff558443f38b39801'
const SAMPLE_HASH_2 = '93632560e2f7fa35346a66cec0156df48e79d7406788e85a07bdce1518e36530'
const SAMPLE_HASH_3 = '3aecfad8a20030e916a804b3e881e140916a7583ed5a584db083eb5abb1d8c8d'

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  })
}

test('sticker URL validation, MIME mapping and message helpers reject unsafe paths', () => {
  assert.equal(stickerMimeTypeFromPath('media/a.gif'), 'image/gif')
  assert.equal(stickerMimeTypeFromPath('media/a.JPG'), 'image/jpeg')
  assert.equal(stickerMimeTypeFromPath('media/a.webp'), 'image/webp')
  assert.equal(stickerMimeTypeFromPath('media/a.svg'), null)
  assert.equal(stickerMimeTypeFromPath('media/noext'), null)

  assert.equal(isValidStickerSlug('bqb-112'), true)
  assert.equal(isValidStickerSlug('collection-0230fa1082ee'), true)
  assert.equal(isValidStickerSlug('../secret'), false)
  assert.equal(isValidStickerSlug('bqb/112'), false)

  const mediaUrl = buildStickerAssetUrl(`media/${SAMPLE_HASH_1}.gif`, 'media/')
  assert.equal(mediaUrl, `${CHINESE_BQB_BASE_URL}media/${SAMPLE_HASH_1}.gif`)
  assert.equal(buildStickerAssetUrl('media/../evil.gif', 'media/'), null)
  assert.equal(buildStickerAssetUrl('https://evil.test/a.gif', 'media/'), null)
  assert.equal(buildStickerAssetUrl('media/a.svg', 'media/'), null)

  assert.equal(isCommunityStickerUrl(mediaUrl), true)
  assert.equal(isCommunityStickerUrl(`${mediaUrl}?x=1`), false)
  assert.equal(isCommunityStickerUrl('https://example.com/a.gif'), false)
  assert.equal(deriveStickerThumbUrl(mediaUrl), `${CHINESE_BQB_BASE_URL}thumbs/${SAMPLE_HASH_1}.webp`)

  const attachment = {
    url: mediaUrl,
    name: '影之刃零00001-战败.gif',
    mimeType: 'image/gif',
    size: 12345,
    kind: 'image'
  }
  assert.equal(isStickerOnlyMessage({ content: '', attachments: [attachment], deleted: false }), true)
  assert.equal(isStickerOnlyMessage({ content: '哈哈', attachments: [attachment], deleted: false }), false)
  assert.equal(isStickerOnlyMessage({ content: '', attachments: [attachment], deleted: true }), false)
  assert.equal(
    isStickerOnlyMessage({
      content: '',
      attachments: [{ ...attachment, url: 'https://files.example.com/upload.png' }],
      deleted: false
    }),
    false
  )

  assert.deepEqual(findPrimaryStickerAttachment({ attachments: [attachment], deleted: false }), attachment)
  const reconstructed = attachmentToStickerItem(attachment)
  assert.ok(reconstructed)
  assert.equal(reconstructed.label, '影之刃零00001-战败')
  assert.equal(reconstructed.animated, true)
  assert.equal(reconstructed.thumbUrl, `${CHINESE_BQB_BASE_URL}thumbs/${SAMPLE_HASH_1}.webp`)
  assert.deepEqual(stickerToAttachment(reconstructed), attachment)
})

test('catalog and item parsers skip invalid, oversized, and duplicate entries', () => {
  const summary = parseStickerCatalogIndex({
    total: 10,
    animated: 3,
    categories: [
      {
        slug: 'bqb-112',
        number: '112',
        title: '影之刃零',
        count: 15,
        cover: { src: `media/${SAMPLE_HASH_1}.gif`, thumb: `thumbs/${SAMPLE_HASH_1}.webp`, animated: true }
      },
      {
        slug: '../bad',
        number: '999',
        title: '非法',
        count: 5,
        cover: { src: `media/${SAMPLE_HASH_1}.gif`, thumb: `thumbs/${SAMPLE_HASH_1}.webp`, animated: false }
      },
      {
        slug: 'bqb-empty',
        number: '0',
        title: '空分类',
        count: 0,
        cover: { src: `media/${SAMPLE_HASH_1}.gif`, thumb: `thumbs/${SAMPLE_HASH_1}.webp`, animated: false }
      }
    ]
  })
  assert.ok(summary)
  assert.equal(summary.categories.length, 1)
  assert.equal(summary.categories[0].slug, 'bqb-112')
  assert.equal(summary.categories[0].coverThumbUrl, `${CHINESE_BQB_BASE_URL}thumbs/${SAMPLE_HASH_1}.webp`)

  const items = parseStickerItemList([
    {
      id: '1',
      name: 'ok.gif',
      label: '滑稽笑',
      src: `media/${SAMPLE_HASH_1}.gif`,
      thumb: `thumbs/${SAMPLE_HASH_1}.webp`,
      bytes: 1024,
      width: 240,
      height: 240,
      animated: true
    },
    {
      id: 'dup',
      name: 'dup.gif',
      label: '重复',
      src: `media/${SAMPLE_HASH_1}.gif`,
      thumb: `thumbs/${SAMPLE_HASH_1}.webp`,
      bytes: 1024,
      animated: true
    },
    {
      id: 'too-big',
      name: 'huge.gif',
      label: '超大',
      src: `media/${SAMPLE_HASH_2}.gif`,
      thumb: `thumbs/${SAMPLE_HASH_2}.webp`,
      bytes: 25 * 1024 * 1024,
      animated: true
    },
    {
      id: 'svg',
      name: 'bad.svg',
      label: '矢量图',
      src: 'media/bad.svg',
      thumb: 'thumbs/bad.webp',
      bytes: 100,
      animated: false
    }
  ], { slug: 'bqb-001', title: '滑稽大佬' })
  assert.ok(items)
  assert.equal(items.length, 1)
  assert.equal(items[0].categorySlug, 'bqb-001')
  assert.equal(items[0].categoryTitle, '滑稽大佬')
})

test('searchStickerItems ranks exact and prefix matches above category-only matches', () => {
  const items = parseStickerItemList([
    {
      id: 'a',
      name: 'cat-001.jpg',
      label: '喵星人发呆',
      src: `media/${SAMPLE_HASH_1}.jpg`,
      thumb: `thumbs/${SAMPLE_HASH_1}.webp`,
      bytes: 1000,
      category: 'bqb-010',
      categoryTitle: '猫咪日常'
    },
    {
      id: 'b',
      name: 'cat-002.jpg',
      label: '猫',
      src: `media/${SAMPLE_HASH_2}.jpg`,
      thumb: `thumbs/${SAMPLE_HASH_2}.webp`,
      bytes: 1000,
      category: 'bqb-010',
      categoryTitle: '猫咪日常'
    },
    {
      id: 'c',
      name: 'cat-003.gif',
      label: '猫咪伸懒腰',
      src: `media/${SAMPLE_HASH_3}.gif`,
      thumb: `thumbs/${SAMPLE_HASH_3}.webp`,
      bytes: 1000,
      animated: true,
      category: 'bqb-010',
      categoryTitle: '猫咪日常'
    }
  ])
  assert.ok(items)

  const single = searchStickerItems(items, '猫')
  assert.deepEqual(single.map(item => item.id), ['b', 'c', 'a'])

  const multi = searchStickerItems(items, '猫咪 懒腰')
  assert.deepEqual(multi.map(item => item.id), ['c'])
})

test('CommunityStickerService caches index/category/search on disk and falls back to stale cache offline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web2term-stickers-'))
  try {
    let clock = 1_000_000
    let failNetwork = false
    const calls = []

    const fakeFetch = async (url) => {
      const href = String(url)
      calls.push(href)
      if (failNetwork) {
        throw new Error('network down')
      }
      if (href.endsWith('/catalog/index.json')) {
        return jsonResponse({
          total: 2,
          animated: 1,
          categories: [
            {
              slug: 'bqb-112',
              number: '112',
              title: '影之刃零',
              count: 2,
              cover: { src: `media/${SAMPLE_HASH_1}.gif`, thumb: `thumbs/${SAMPLE_HASH_1}.webp`, animated: true }
            }
          ]
        })
      }
      if (href.endsWith('/catalog/bqb-112.json')) {
        return jsonResponse([
          {
            id: '1',
            name: '01.gif',
            label: '影之刃零-战败',
            src: `media/${SAMPLE_HASH_1}.gif`,
            thumb: `thumbs/${SAMPLE_HASH_1}.webp`,
            bytes: 2048,
            width: 240,
            height: 240,
            animated: true
          },
          {
            id: '2',
            name: '02.jpg',
            label: '影之刃零-帅气',
            src: `media/${SAMPLE_HASH_2}.jpg`,
            thumb: `thumbs/${SAMPLE_HASH_2}.webp`,
            bytes: 1024,
            width: 300,
            height: 300,
            animated: false
          }
        ])
      }
      if (href.endsWith('/catalog/search.json')) {
        return jsonResponse([
          {
            id: '1',
            name: '01.gif',
            label: '影之刃零-战败',
            src: `media/${SAMPLE_HASH_1}.gif`,
            thumb: `thumbs/${SAMPLE_HASH_1}.webp`,
            bytes: 2048,
            animated: true,
            category: 'bqb-112',
            categoryTitle: '影之刃零'
          },
          {
            id: '2',
            name: '02.jpg',
            label: '打工人加班',
            src: `media/${SAMPLE_HASH_2}.jpg`,
            thumb: `thumbs/${SAMPLE_HASH_2}.webp`,
            bytes: 1024,
            animated: false,
            category: 'bqb-024',
            categoryTitle: '程序员'
          }
        ])
      }
      return jsonResponse({ error: 'not found' }, 404)
    }

    const svc1 = new CommunityStickerService(dir, fakeFetch, () => clock, 60_000)
    const cats1 = await svc1.getCategories()
    assert.equal(cats1.ok, true)
    assert.equal(cats1.value.categories.length, 1)
    assert.equal(cats1.value.stale, undefined)

    const page1 = await svc1.listStickers({ categorySlug: 'bqb-112', limit: 1, offset: 0 })
    assert.equal(page1.ok, true)
    assert.equal(page1.value.items.length, 1)
    assert.equal(page1.value.total, 2)
    assert.equal(page1.value.hasMore, true)

    const search1 = await svc1.listStickers({ query: '打工人' })
    assert.equal(search1.ok, true)
    assert.equal(search1.value.items.length, 1)
    assert.equal(search1.value.items[0].label, '打工人加班')
    assert.equal(calls.length, 3)

    // New service instance within TTL should read entirely from disk without hitting network.
    const svc2 = new CommunityStickerService(dir, fakeFetch, () => clock + 10_000, 60_000)
    const cats2 = await svc2.getCategories()
    const page2 = await svc2.listStickers({ categorySlug: 'bqb-112' })
    const search2 = await svc2.listStickers({ query: '战败' })
    assert.equal(cats2.ok, true)
    assert.equal(page2.ok, true)
    assert.equal(search2.ok, true)
    assert.equal(calls.length, 3)

    // After TTL expires while offline, service degrades gracefully to stale disk cache.
    failNetwork = true
    clock += 120_000
    const svc3 = new CommunityStickerService(dir, fakeFetch, () => clock, 60_000)
    const staleCats = await svc3.getCategories()
    assert.equal(staleCats.ok, true)
    assert.equal(staleCats.value.stale, true)
    assert.equal(staleCats.value.categories.length, 1)

    const staleSearch = await svc3.listStickers({ query: '打工人' })
    assert.equal(staleSearch.ok, true)
    assert.equal(staleSearch.value.stale, true)
    assert.equal(staleSearch.value.items.length, 1)

    // Invalid slug is rejected immediately without network fetch.
    const invalidSlug = await svc3.listStickers({ categorySlug: '../etc/passwd' })
    assert.equal(invalidSlug.ok, false)

    // Corrupted disk cache does not crash; cleanly returns error when offline.
    await writeFile(join(dir, 'index.json'), '{not-valid-json', 'utf8')
    const svc4 = new CommunityStickerService(dir, fakeFetch, () => clock, 60_000)
    const broken = await svc4.getCategories()
    assert.equal(broken.ok, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('recent, favorite and category filter helpers deduplicate and preserve order', () => {
  const itemA = {
    id: 'a',
    name: 'a.gif',
    label: 'A',
    url: `${CHINESE_BQB_BASE_URL}media/${SAMPLE_HASH_1}.gif`,
    thumbUrl: `${CHINESE_BQB_BASE_URL}thumbs/${SAMPLE_HASH_1}.webp`,
    mimeType: 'image/gif',
    bytes: 100,
    width: 100,
    height: 100,
    animated: true
  }
  const itemB = {
    ...itemA,
    id: 'b',
    name: 'b.jpg',
    label: 'B',
    url: `${CHINESE_BQB_BASE_URL}media/${SAMPLE_HASH_2}.jpg`,
    thumbUrl: `${CHINESE_BQB_BASE_URL}thumbs/${SAMPLE_HASH_2}.webp`,
    mimeType: 'image/jpeg',
    animated: false
  }

  let recent = pushRecentSticker([], itemA)
  recent = pushRecentSticker(recent, itemB)
  recent = pushRecentSticker(recent, itemA)
  assert.deepEqual(recent.map(item => item.id), ['a', 'b'])

  let favs = []
  let res = toggleFavoriteSticker(favs, itemA)
  assert.equal(res.favorited, true)
  favs = res.next
  assert.equal(isStickerFavorited(favs, itemA.url), true)

  res = toggleFavoriteSticker(favs, itemA)
  assert.equal(res.favorited, false)
  assert.equal(res.next.length, 0)

  const sanitized = sanitizeStoredStickers([itemA, { url: 'https://evil.com/x.gif' }, itemA, itemB], 10)
  assert.deepEqual(sanitized.map(item => item.id), ['a', 'b'])

  const filtered = filterStickerCategories([
    { slug: 'bqb-092', number: '092', title: '罗翔', count: 88, coverUrl: itemA.url, coverThumbUrl: itemA.thumbUrl, coverAnimated: false },
    { slug: 'bqb-095', number: '095', title: '原神', count: 117, coverUrl: itemB.url, coverThumbUrl: itemB.thumbUrl, coverAnimated: false }
  ], '罗翔')
  assert.deepEqual(filtered.map(cat => cat.slug), ['bqb-092'])
})
