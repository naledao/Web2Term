import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import { appcast, checkHistory, configuration, verifyUpdate } from '../.github/scripts/macos/sparkle.mjs'
import { checkAssets, metadata } from '../.github/scripts/macos/publish.mjs'
import { pruneMacReleases } from '../.github/scripts/macos/retention.mjs'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const env = {
  VERSION: '0.2.2', MAC_BUILD: '101', UPDATE_REPO: 'naledao/Web2Term', REHEARSAL: 'false',
  SIGNING_ENV: 'macos-sparkle',
  SPARKLE_PUBLIC_KEY: Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64')
}
const config = configuration(env)
const dmg = Buffer.from('sample disk image')
const signature = data => sign(null, data, privateKey).toString('base64')
const content = appcast(config, dmg.length, signature(dmg))

// Match the trailer written by Sparkle 2.10.1 sign_update --disable-signing-warning.
function signed(xml) {
  return Buffer.concat([xml, Buffer.from(`<!-- sparkle-signatures:\nedSignature: ${signature(xml)}\nlength: ${xml.length}\n-->\n`)])
}

test('refuse missing, unsafe or shared configuration and production endpoints in rehearsals', () => {
  for (const change of [
    { SPARKLE_PUBLIC_KEY: '' }, { SPARKLE_PUBLIC_KEY: env.SPARKLE_PUBLIC_KEY + '\n' },
    { OTHER_PUBLIC_KEY: env.SPARKLE_PUBLIC_KEY }, { MAC_BUILD: '01' }, { MAC_BUILD: '9007199254740992' },
    { VERSION: '0.2.2-rc' }, { UPDATE_REPO: 'other/test' }, { SIGNING_ENV: 'macos-sparkle-test' }
  ]) assert.throws(() => configuration({ ...env, ...change }))
  const rehearsal = { ...env, ISSUE: '28', REHEARSAL: 'true', SIGNING_ENV: 'macos-sparkle-test' }
  for (const repo of ['naledao/web2term', 'naledao/Web2Term', 'other/name?query', '']) {
    assert.throws(() => configuration({ ...rehearsal, UPDATE_REPO: repo }))
  }
  const isolated = configuration({ ...rehearsal, UPDATE_REPO: 'example/test' })
  assert.equal(isolated.url, 'https://github.com/example/test/releases/download/mac-v0.2.2/Web2Term-Setup-0.2.2-101.dmg')
  assert.throws(() => verifyUpdate(isolated, dmg, signed(content)))
})

test('require valid signatures on both the exact feed and exact image', () => {
  const feed = signed(content)
  assert.equal(config.feed, 'appcast-101.xml')
  assert.equal(config.url, 'https://github.com/naledao/Web2Term/releases/download/mac-v0.2.2/Web2Term-Setup-0.2.2-101.dmg')
  verifyUpdate(config, dmg, feed)
  const modified = Buffer.from(feed)
  modified[10] ^= 1
  assert.throws(() => verifyUpdate(config, dmg, modified), /Appcast/)
  assert.throws(() => verifyUpdate(config, Buffer.alloc(dmg.length), feed), /DMG/)
  assert.throws(() => verifyUpdate(config, dmg, content), /trailer/)
  assert.throws(() => verifyUpdate(config, dmg, Buffer.concat([feed, Buffer.from('extra')])), /trailer/)
})

test('reject even correctly signed feeds pointing at a different build, URL, version or size', () => {
  for (const change of [{ build: '102' }, { version: '0.2.3' }, { url: 'https://example.org/other.dmg' }]) {
    const wrong = appcast({ ...config, ...change }, dmg.length, signature(dmg))
    assert.throws(() => verifyUpdate(config, dmg, signed(wrong)), /does not match/)
  }
  assert.throws(() => verifyUpdate(config, dmg, signed(appcast(config, 1, signature(dmg)))), /does not match/)
})

test('protect Mac build ordering across partial releases and continuity of the signing key', async () => {
  const previous = { tag_name: 'mac-v0.2.1', draft: false, prerelease: false,
    assets: [{ name: 'appcast-100.xml', size: 1000, state: 'uploaded' }] }
  const windows = { ...previous, tag_name: 'v9.9.9', assets: [{ name: 'appcast-999.xml' }] }
  const download = url => {
    assert.equal(url, 'https://github.com/naledao/Web2Term/releases/download/mac-v0.2.1/appcast-100.xml')
    return new Response(signed(content))
  }
  await checkHistory(config, [windows, previous], download)
  const otherKey = generateKeyPairSync('ed25519').publicKey
  await assert.rejects(checkHistory({ ...config, key: otherKey }, [previous], download), /Appcast/)
  for (const name of ['appcast-101.xml', 'Web2Term-Setup-0.2.1-102.dmg']) {
    await assert.rejects(checkHistory(config, [{ ...previous, draft: true, assets: [{ name }] }], download), /increase/)
  }
})

test('block the feed on failed or altered uploads and verify the final download URL', () => {
  const expected = new Map([[config.dmg, metadata(dmg)]])
  const asset = { name: config.dmg, state: 'uploaded', ...metadata(dmg), browser_download_url: config.url }
  const draft = { tag_name: config.tag, target_commitish: 'reviewed', draft: true, prerelease: false, assets: [asset] }
  checkAssets(draft, expected, config, 'reviewed', true)
  for (const change of [{ digest: 'sha256:wrong' }, { state: 'starter' }, { size: 1 }, { name: config.feed }]) {
    assert.throws(() => checkAssets({ ...draft, assets: [{ ...asset, ...change }] }, expected, config, 'reviewed', true))
  }
  assert.throws(() => checkAssets(draft, expected, config, 'other', true))
  assert.throws(() => checkAssets(draft, expected, config, 'reviewed', false))
  const published = { ...draft, draft: false }
  checkAssets(published, expected, config, 'reviewed', false)
  assert.throws(() => checkAssets({ ...published, assets: [{ ...asset, browser_download_url: 'other' }] },
    expected, config, 'reviewed', false))
})

function stable(id, tag_name, extra = {}) {
  return { id, tag_name, draft: false, prerelease: false,
    assets: [{ name: 'Web2Term.dmg', state: 'uploaded', size: 1024 }], ...extra }
}

test('retain three stable Mac versions in numeric order and ignore other channels', () => {
  const releases = [
    stable(1, 'v0.1.265'), stable(2, 'mac-v0.2.10'), stable(3, 'mac-v0.2.6'),
    stable(4, 'mac-v0.2.9'), stable(5, 'mac-v0.2.11', { draft: true }),
    stable(6, 'mac-v0.3.0', { prerelease: true }), stable(7, 'mac-v0.2.11-rc.1'),
    stable(8, 'mac-v0.2.8'), stable(9, 'mac-v0.2.7'), stable(10, 'mac-v0.2.03')
  ]
  const calls = []
  pruneMacReleases(releases, 'mac-v0.2.10', (id, method) => {
    calls.push([id, method])
    return releases.find(release => release.id === id)
  })
  assert.deepEqual(calls, [[9, 'GET'], [9, 'DELETE'], [3, 'GET'], [3, 'DELETE']])
})

test('skip cleanup at three and refuse an incomplete, stale or changed release list', () => {
  const three = [stable(1, 'mac-v0.2.0'), stable(2, 'mac-v0.2.1'), stable(3, 'mac-v0.2.2')]
  const current = stable(4, 'mac-v0.2.3')
  const four = [...three, current]
  const noRequest = () => assert.fail('unexpected GitHub request')
  pruneMacReleases(three, 'mac-v0.2.2', noRequest)
  assert.throws(() => pruneMacReleases(four, 'mac-v0.2.2', noRequest), /newly published/)
  assert.throws(() => pruneMacReleases([...four, current], current.tag_name, noRequest), /consistent/)
  assert.throws(() => pruneMacReleases([...three, { ...current, assets: [] }], current.tag_name, noRequest), /installers/)
  for (const change of [{ draft: true }, { prerelease: true }, { tag_name: 'v0.2.0' }, { id: 4 }]) {
    assert.throws(() => pruneMacReleases(four, current.tag_name, (id, method) => {
      assert.equal(method, 'GET')
      return { ...three[0], ...change }
    }), /changed/)
  }
})
