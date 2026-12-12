import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { configuration, versionPattern } from './sparkle.mjs'

function stableMac(release) {
  return release.draft === false && release.prerelease === false &&
    typeof release.tag_name === 'string' && release.tag_name.startsWith('mac-v') &&
    versionPattern.test(release.tag_name.slice(5))
}

// The GitHub list mixes platforms and can put Windows Latest first. Match
// the Mac client's numeric ordering, including 0.2.10 after 0.2.9.
export function pruneMacReleases(releases, publishedTag, request) {
  const mac = releases.filter(stableMac).map(release => ({
    ...release, version: release.tag_name.slice(5).split('.').map(Number)
  })).sort(({ version: a }, { version: b }) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])

  if (mac[0]?.tag_name !== publishedTag || new Set(mac.map(r => r.tag_name)).size !== mac.length ||
      new Set(mac.map(r => r.id)).size !== mac.length || mac.some(r => !Number.isSafeInteger(r.id) || r.id <= 0)) {
    throw new Error('Expected the newly published Mac version first and a consistent release list')
  }
  if (mac.length <= 3) return
  for (const release of mac.slice(0, 3)) {
    if (!release.assets.some(a => a.name === 'Web2Term.dmg' && a.state === 'uploaded' && a.size > 0)) {
      throw new Error('Keep older downloads until all three retained Mac releases have installers')
    }
  }
  for (const { id, tag_name } of mac.slice(3)) {
    // Bind the deletion to this Release ID. A reused tag must never target a
    // replacement release. Do not touch refs/tags or the shared Windows DMG.
    const current = request(id, 'GET')
    if (!stableMac(current) || current.id !== id || current.tag_name !== tag_name) {
      throw new Error(`Mac release ${tag_name} changed during cleanup`)
    }
    request(id, 'DELETE')
    console.log(`Removed Release ${tag_name} and its assets, retained Git tag`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { repo, tag } = configuration(process.env)
  if (process.env.REHEARSAL !== 'false' || process.env.GITHUB_REPOSITORY !== repo ||
      process.env.GITHUB_REF !== 'refs/heads/main' || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch') {
    throw new Error('Mac cleanup is restricted to production releases from main')
  }
  const pages = JSON.parse(readFileSync(0, 'utf8'))
  pruneMacReleases(pages.flat(), tag, (id, method) => {
    const data = execFileSync('gh', ['api', '--method', method, `repos/${repo}/releases/${id}`], { encoding: 'utf8' })
    if (method === 'GET') return JSON.parse(data)
  })
}
