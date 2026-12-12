import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { configuration, verifyUpdate } from './sparkle.mjs'

function api(path, method = 'GET', body) {
  const args = ['api', `repos/naledao/Web2Term/${path}`, '--method', method]
  if (body) args.push('--input', '-')
  return JSON.parse(execFileSync('gh', args, { input: JSON.stringify(body), encoding: 'utf8' }))
}

export function metadata(bytes) {
  if (!bytes.length) throw new Error('Empty Mac release asset')
  return { size: bytes.length, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }
}

export function checkAssets(release, expected, config, commit, draft) {
  if (release.tag_name !== config.tag || release.target_commitish !== commit ||
      release.draft !== draft || release.prerelease !== false || release.assets.length !== expected.size) {
    throw new Error('Unexpected Mac release, commit, state or number of assets')
  }
  for (const [name, { size, digest }] of expected) {
    const asset = release.assets.find(entry => entry.name === name)
    const url = `https://github.com/${config.repo}/releases/download/${config.tag}/${name}`
    if (asset?.state !== 'uploaded' || asset.size !== size || asset.digest !== digest ||
        (!draft && asset.browser_download_url !== url)) {
      throw new Error(`Check upload of ${name} before proceeding`)
    }
  }
}

function publish(env) {
  const config = configuration(env)
  const { COMMIT: commit, ISSUE: issue, NOTES: notes } = env
  if (env.REHEARSAL !== 'false' || env.GITHUB_REPOSITORY !== config.repo || !notes?.trim() ||
      !/^[a-f0-9]{40}$/.test(commit) || !/^[1-9]\d*$/.test(issue)) {
    throw new Error('Expected an approved production release')
  }

  const { installer, dmg, feed, tag, version, build, repo } = config
  const image = readFileSync(dmg)
  const xml = readFileSync(feed)
  verifyUpdate(config, image, xml)
  const imageMetadata = metadata(image)
  const blockmap = installer + '.blockmap'
  const packages = new Map([
    [dmg, imageMetadata], [installer, imageMetadata], ['Web2Term.dmg', imageMetadata],
    [blockmap, metadata(readFileSync(blockmap))]
  ])
  // Keep both existing installer names byte-identical to the signed update.
  linkSync(dmg, installer)
  linkSync(dmg, 'Web2Term.dmg')

  const migration = '如果设置页没有显示 Mac 构建号（包括 0.2.0 和 0.2.1），请先退出应用，下载本页的 Web2Term.dmg，' +
    '将 Web2Term.app 拖到“应用程序”并替换一次。之后可在应用内下载和安装签名更新。'
  const draft = api('releases', 'POST', {
    tag_name: tag, target_commitish: commit, draft: true, prerelease: false,
    name: `Web2Term for macOS v${version}`,
    body: `${notes.trim()}\n\n${migration}\n\nMac 构建 ${build} · 发版申请 #${issue} · [源代码](https://github.com/${repo}/commit/${commit})\n`
  })
  const path = `releases/${draft.id}`
  checkAssets(draft, new Map(), config, commit, true)
  const upload = names => execFileSync('gh', ['release', 'upload', tag, '--repo', repo, ...names], { stdio: 'inherit' })
  upload([...packages.keys()])
  checkAssets(api(path), packages, config, commit, true)
  upload([feed])
  const all = new Map([...packages, [feed, metadata(xml)]])
  checkAssets(api(path), all, config, commit, true)

  // A failed upload leaves an unpublished draft. Never edit a previous release.
  const published = api(path, 'PATCH', { draft: false, make_latest: 'false' })
  checkAssets(published, all, config, commit, false)
  if (api(`git/ref/tags/${tag}`).object.sha !== commit) throw new Error('Mac tag does not point at the reviewed SHA')
  console.log(published.html_url)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.chdir('release')
  publish(process.env)
}
