export const MAC_RELEASES = 'https://github.com/naledao/Web2Term/releases'

export interface MacRelease {
  version: string
  build: number
  feed: string
  url: string
  size: number
}

function* releaseAssets(data: unknown): Generator<{ version: string; assets: Map<string, number> }> {
  if (!Array.isArray(data)) throw new Error('GitHub 返回的版本列表格式不正确。')
  for (const release of data) {
    if (typeof release?.tag_name !== 'string' || typeof release.draft !== 'boolean' ||
        typeof release.prerelease !== 'boolean' || !Array.isArray(release.assets)) {
      throw new Error('GitHub 返回的 Release 信息不完整。')
    }
    if (release.draft || release.prerelease) continue
    const match = /^mac-v((?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2})$/.exec(release.tag_name)
    if (!match) continue
    const assets = new Map<string, number>()
    for (const asset of release.assets) {
      if (asset?.state === 'uploaded' && typeof asset.name === 'string' && Number.isSafeInteger(asset.size) && asset.size > 0) {
        assets.set(asset.name, asset.size)
      }
    }
    if (assets.has('Web2Term.dmg')) yield { version: match[1], assets }
  }
}

function compareVersions(left: string, right: string): number {
  const installed = right.split('.').map(Number)
  return left.split('.').map((part, i) => Number(part) - installed[i]).find(value => value !== 0) ?? 0
}

export function macReleasePage(data: unknown): MacRelease[] {
  const results: MacRelease[] = []
  for (const { version, assets } of releaseAssets(data)) {
    for (const name of assets.keys()) {
      const match = /^appcast-([1-9]\d*)\.xml$/.exec(name)
      if (!match || !Number.isSafeInteger(Number(match[1]))) continue
      const dmg = `Web2Term-Setup-${version}-${match[1]}.dmg`
      const size = assets.get(dmg)
      if (!size) continue
      // Construct both URLs from the same tag, never follow a URL supplied by the API.
      const base = `${MAC_RELEASES}/download/mac-v${version}`
      results.push({ version, build: Number(match[1]), feed: `${base}/${name}`, url: `${base}/${dmg}`, size })
    }
  }
  return results
}

export function latestMacRelease(releases: MacRelease[], version: string, build: number): MacRelease | undefined {
  return releases.filter(release => release.build > build && compareVersions(release.version, version) >= 0)
    .sort((a, b) => compareVersions(b.version, a.version) || b.build - a.build)[0]
}
