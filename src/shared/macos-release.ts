// The website and the Mac app must agree on both the version and the exact tag.
// GitHub's repository-wide /latest endpoint is reserved for Windows.
export interface MacRelease {
  version: string
  url: string
}

export function compareMacVersions(left: string, right: string): number {
  const a = left.split(".").map(Number)
  const b = right.split(".").map(Number)
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

function isUploadedDmg(asset: unknown): boolean {
  if (!asset || typeof asset !== "object") return false
  return "name" in asset && asset.name === "Web2Term.dmg" &&
    "state" in asset && asset.state === "uploaded" &&
    "size" in asset && typeof asset.size === "number" && Number.isSafeInteger(asset.size) && asset.size > 0
}

export async function findMacRelease(
  fetchPage: (url: string) => Promise<unknown>,
  { allowLegacy = false } = {}
): Promise<MacRelease | undefined> {
  let latest: MacRelease | undefined
  let legacy: MacRelease | undefined
  for (let page = 1; ; page++) {
    const releases = await fetchPage(`https://api.github.com/repos/naledao/Web2Term/releases?per_page=100&page=${page}`)
    if (!Array.isArray(releases)) throw new Error("GitHub 发布列表格式错误")
    for (const release of releases) {
      if (release?.draft !== false || release.prerelease !== false || typeof release.tag_name !== "string") continue
      const match = /^(mac-v|v)((?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2})$/.exec(release.tag_name)
      if (!match || (match[1] === "v" && !allowLegacy)) continue
      if (!Array.isArray(release.assets) || !release.assets.some(isUploadedDmg)) continue
      const version = match[2]
      const url = `https://github.com/naledao/Web2Term/releases/download/${release.tag_name}/Web2Term.dmg`
      if (match[1] === "mac-v") {
        if (!latest || compareMacVersions(version, latest.version) > 0) latest = { version, url }
      } else if (!legacy || compareMacVersions(version, legacy.version) > 0) {
        legacy = { version, url }
      }
    }
    // Only the website can fall back to a shared DMG before the first Mac release.
    if (releases.length < 100) return latest ?? legacy
  }
}
