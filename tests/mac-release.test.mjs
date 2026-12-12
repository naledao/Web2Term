import test from 'node:test'
import assert from 'node:assert/strict'
import { latestMacRelease, macReleasePage } from '../src/main/mac-release.ts'

const alias = { name: 'Web2Term.dmg', size: 123456, state: 'uploaded' }

function release(version, build, extra = {}) {
  return { tag_name: `mac-v${version}`, draft: false, prerelease: false, assets: [
    alias,
    { name: `appcast-${build}.xml`, state: 'uploaded', size: 750 },
    { name: `Web2Term-Setup-${version}-${build}.dmg`, state: 'uploaded', size: 123456 }
  ], ...extra }
}

test('same product version updates once by Mac build; both version axes reject downgrades', () => {
  const list = macReleasePage([release('0.1.270', 101), release('0.1.269', 105), release('0.1.271', 99)])
  assert.equal(latestMacRelease(list, '0.1.270', 100).build, 101)
  assert.equal(latestMacRelease(list, '0.1.270', 101), undefined)
  assert.equal(latestMacRelease(list, '0.1.270', 102), undefined)
})

test('prefer the highest numeric Mac version, then the highest eligible build on that tag', () => {
  const list = macReleasePage([release('0.2.9', 105), release('0.2.10', 103), release('0.2.10', 104)])
  assert.equal(latestMacRelease(list, '0.2.8', 100).build, 104)
})

test('ignore Windows-only releases, drafts, previews and incomplete pairs, including a retry on one release', () => {
  const stable = release('0.1.270', 100)
  stable.assets.push(...release('0.1.270', 101).assets.slice(1), release('0.1.270', 102).assets[2])
  const interrupted = release('0.1.271', 103)
  interrupted.assets[2].state = 'starter'
  const list = macReleasePage([release('0.1.276', 108, { tag_name: 'v0.1.276' }),
    release('0.1.275', 107, { assets: release('0.1.275', 107).assets.slice(1) }),
    release('0.1.274', 106, { assets: [alias] }),
    release('0.1.273', 105, { draft: true }), release('0.1.272', 104, { prerelease: true }), interrupted, stable])
  const next = latestMacRelease(list, '0.1.269', 98)
  assert.equal(next.build, 101)
  assert.equal(next.feed, 'https://github.com/naledao/Web2Term/releases/download/mac-v0.1.270/appcast-101.xml')
  assert.equal(next.url, 'https://github.com/naledao/Web2Term/releases/download/mac-v0.1.270/Web2Term-Setup-0.1.270-101.dmg')
  assert.equal(next.size, 123456)
})

test('do not combine assets across tags or mistake a failed API response for no updates', () => {
  const split = release('0.1.270', 101)
  const dmg = split.assets.pop()
  assert.deepEqual(macReleasePage([split, release('0.1.271', 101, { assets: [alias, dmg] })]), [])
  assert.throws(() => macReleasePage({ message: 'rate limited' }))
  assert.throws(() => macReleasePage([{ tag_name: 'mac-v0.1.270' }]))
})
