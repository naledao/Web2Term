import { spawnSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const production = 'naledao/Web2Term'
export const versionPattern = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/

export function configuration(env) {
  const { VERSION: version, MAC_BUILD: build, UPDATE_REPO: repo, REHEARSAL: mode } = env
  if (!versionPattern.test(version) || !/^[1-9]\d*$/.test(build) || !Number.isSafeInteger(Number(build))) {
    throw new Error('Invalid Mac version or build number')
  }
  if (mode === 'true') {
    if (env.ISSUE !== '28' || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repo) ||
        repo.toLowerCase() === production.toLowerCase() || env.SIGNING_ENV !== 'macos-sparkle-test') {
      throw new Error('Rehearsal requires issue 28, an isolated test repository and test signing environment')
    }
  } else if (mode !== 'false' || repo !== production || env.SIGNING_ENV !== 'macos-sparkle') {
    throw new Error('Unexpected production signing configuration')
  }
  const raw = Buffer.from(env.SPARKLE_PUBLIC_KEY ?? '', 'base64')
  if (raw.length !== 32 || raw.toString('base64') !== env.SPARKLE_PUBLIC_KEY ||
      env.SPARKLE_PUBLIC_KEY === env.OTHER_PUBLIC_KEY) {
    throw new Error('Configure distinct, canonical 32-byte Sparkle public keys for release and rehearsal')
  }
  const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') } })
  const tag = `mac-v${version}`
  const installer = `Web2Term-Setup-${version}.dmg`
  const dmg = `Web2Term-Setup-${version}-${build}.dmg`
  const url = `https://github.com/${repo}/releases/download/${tag}/${dmg}`
  return { version, build, repo, key, tag, installer, dmg, url, feed: `appcast-${build}.xml` }
}

// Keep the feed deterministic. Verification compares the entire signed payload,
// including the one enclosure, against the selected release and actual DMG.
export function appcast({ version, build, url }, length, signature) {
  return Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>Web2Term macOS</title>
    <item>
      <title>Web2Term ${version} (${build})</title>
      <sparkle:version>${build}</sparkle:version>
      <sparkle:shortVersionString>${version}</sparkle:shortVersionString>
      <enclosure url="${url}" length="${length}" type="application/octet-stream" sparkle:edSignature="${signature}" />
    </item>
  </channel>
</rss>
`)
}

function checkSignature(key, bytes, signature, name) {
  const decoded = Buffer.from(signature ?? '', 'base64')
  if (decoded.length !== 64 || decoded.toString('base64') !== signature || !verify(null, bytes, key, decoded)) {
    throw new Error(`${name} failed verification with the configured Sparkle public key`)
  }
}

// Sparkle 2.10.1 common_cli/Signing.swift appends a signature comment to
// the original bytes. Never parse and reserialize XML before verifying.
export function verifiedContent(key, xml) {
  const offset = xml.lastIndexOf('<!-- sparkle-signatures:')
  const block = /^<!-- sparkle-signatures:\nedSignature: ([A-Za-z0-9+/]{86}==)\nlength: (\d+)\n-->\n$/
    .exec(xml.subarray(offset).toString('utf8'))
  if (!block || offset <= 0 || block[2] !== String(offset)) throw new Error('Invalid signed appcast trailer')
  const content = xml.subarray(0, offset)
  checkSignature(key, content, block[1], 'Appcast')
  return content
}

export function verifyUpdate(config, dmg, xml) {
  const content = verifiedContent(config.key, xml)
  const signature = /sparkle:edSignature="([^"]+)"/.exec(content.toString('utf8'))?.[1]
  checkSignature(config.key, dmg, signature, 'DMG')
  if (!dmg.length || !content.equals(appcast(config, dmg.length, signature))) {
    throw new Error('Signed appcast does not match this release, build, URL or DMG size')
  }
}

export async function checkHistory(config, releases, download = fetch) {
  let previous
  for (const release of releases) {
    if (!release.tag_name.startsWith('mac-v') || !versionPattern.test(release.tag_name.slice(5))) continue
    for (const asset of release.assets) {
      const match = /^(?:appcast-([1-9]\d*)\.xml|Web2Term-Setup-\d+\.\d+\.\d+-([1-9]\d*)\.dmg)$/.exec(asset.name)
      if (!match) continue
      const build = Number(match[1] ?? match[2])
      if (build >= Number(config.build)) throw new Error('MAC_BUILD must increase, including over partial uploads')
      if (match[1] && !release.draft && !release.prerelease && asset.state === 'uploaded' && asset.size > 0 &&
          (!previous || build > previous.build)) {
        previous = { build, tag: release.tag_name, name: asset.name }
      }
    }
  }
  // Detect accidental rotation even if BOTH configured keys were replaced.
  if (previous) {
    const response = await download(`https://github.com/${production}/releases/download/${previous.tag}/${previous.name}`,
      { signal: AbortSignal.timeout(30000) })
    if (!response.ok) throw new Error('Could not retrieve the previous signed Mac appcast')
    verifiedContent(config.key, Buffer.from(await response.arrayBuffer()))
  }
}

// A single-job rerun must sign the same bytes for the same update channel
// and public key that were checked on the inspection runner.
function packageFingerprint(config) {
  const hash = createHash('sha256').update(config.url).update(config.key.export({ format: 'der', type: 'spki' }))
  const source = join('release', config.installer)
  for (const file of [source, source + '.blockmap']) {
    const stat = lstatSync(file)
    if (!stat.isFile() || !stat.size) throw new Error('Expected nonempty regular package files')
    hash.update(createHash('sha256').update(readFileSync(file)).digest())
  }
  return hash.digest('hex')
}

function sign(config) {
  if (packageFingerprint(config) !== process.env.INSPECTED_PACKAGE) throw new Error('Package or signing configuration changed after inspection')
  const secret = process.env.SPARKLE_PRIVATE_KEY?.trim()
  delete process.env.SPARKLE_PRIVATE_KEY
  if (!secret || !process.env.SPARKLE_SDK) throw new Error('Missing Sparkle signing key or SDK')

  // sign_update may echo malformed key input on failure. Discard diagnostics
  // and accept only a verified signature from stdout. No secret in argv or files.
  function signFile(path) {
    const result = spawnSync(join(process.env.SPARKLE_SDK, 'bin/sign_update'),
      ['--ed-key-file', '-', '--disable-signing-warning', '-p', path],
      { input: secret + '\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })
    if (result.status !== 0) throw new Error('Sparkle sign_update failed')
    return result.stdout.trim()
  }

  const source = join('release', config.installer)
  const target = join('release', config.dmg)
  const feed = join('release', config.feed)
  renameSync(source, target)
  const signature = signFile(target)
  const dmg = readFileSync(target)
  checkSignature(config.key, dmg, signature, 'DMG')
  writeFileSync(feed, appcast(config, dmg.length, signature), { flag: 'wx' })
  signFile(feed)
  verifyUpdate(config, dmg, readFileSync(feed))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = configuration(process.env)
  switch (process.argv[2]) {
    case 'config': break
    case 'history': await checkHistory(config, JSON.parse(readFileSync(0, 'utf8')).flat()); break
    case 'fingerprint': console.log(packageFingerprint(config)); break
    case 'sign': sign(config); break
    default: throw new Error('Expected config, history, fingerprint or sign')
  }
}
