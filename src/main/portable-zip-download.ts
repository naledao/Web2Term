import { createHash, randomUUID } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { PortableZipDownloadState } from '../shared/types'
import { RELEASE_API_URL, updaterSession } from './updater'

interface PortableZipAsset {
  name: string
  url: string
  version: string
  size: number
  sha256: string
}

async function latestPortableZip(fetcher: Electron.Session): Promise<PortableZipAsset> {
  const response = await fetcher.fetch(RELEASE_API_URL, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20_000)
  })
  if (!response.ok) throw new Error(`读取 GitHub 发布信息失败（HTTP ${response.status}），请检查更新下载代理后重试。`)

  const release = await response.json() as {
    tag_name?: string
    assets?: { name: string; state: string; size: number; digest?: string | null }[]
  }
  const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name ?? '')?.[1]
  if (!version) throw new Error('GitHub 最新发布的版本号格式无效。')

  const name = `Web2Term-Portable-win-x64-${version}.zip`
  const asset = release.assets?.find(item => item.name === name && item.state === 'uploaded')
  if (!asset) throw new Error(`v${version} 的便携 ZIP 尚未发布，请稍后重试。`)

  const sha256 = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest ?? '')?.[1].toLowerCase()
  if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || !sha256) {
    throw new Error('GitHub 发布缺少有效的便携 ZIP 大小或 SHA-256，请稍后重试。')
  }
  const url = `https://github.com/naledao/Web2Term/releases/download/v${version}/${name}`
  return { name, url, version, size: asset.size, sha256 }
}

async function savePortableZip(fetcher: Electron.Session, asset: PortableZipAsset, target: string,
  onProgress: (percent: number) => void): Promise<void> {
  const partial = join(dirname(target), `.web2term-${randomUUID()}.part`)
  const output = await open(partial, 'wx')
  const hash = createHash('sha256')
  const sizeError = '便携 ZIP 的大小与 GitHub 发布记录不一致，请重试。'
  let received = 0
  let percent = 0
  const verify = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length
      if (received > asset.size) {
        done(new Error(sizeError))
        return
      }
      hash.update(chunk)
      const next = Math.min(99, Math.floor(received / asset.size * 100))
      if (next !== percent) {
        percent = next
        onProgress(percent)
      }
      done(null, chunk)
    }
  })

  try {
    try {
      const response = await fetcher.fetch(asset.url)
      if (!response.ok || !response.body) throw new Error(`下载便携 ZIP 失败（HTTP ${response.status}），请重试。`)
      await pipeline(Readable.fromWeb(response.body), verify, output.createWriteStream())
    } finally {
      await output.close()
    }
    if (received !== asset.size) throw new Error(sizeError)
    if (hash.digest('hex') !== asset.sha256) throw new Error('便携 ZIP 的 SHA-256 校验失败，请重试。')
    await rename(partial, target)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {})
    throw error
  }
}

export class PortableZipDownloader {
  private state: PortableZipDownloadState = { phase: 'idle' }

  constructor(private readonly onChanged: (state: PortableZipDownloadState) => void) {}

  getState(): PortableZipDownloadState {
    return this.state
  }

  async download(chooseTarget: (fileName: string) => Promise<string | undefined>): Promise<void> {
    const previous = this.state
    if (previous.phase === 'checking' || previous.phase === 'selecting' || previous.phase === 'downloading') return
    this.update({ phase: 'checking' })
    try {
      const fetcher = updaterSession()
      const asset = await latestPortableZip(fetcher)
      this.update({ phase: 'selecting' })
      const target = await chooseTarget(asset.name)
      if (!target) {
        this.update(previous.phase === 'done' ? previous : { phase: 'idle' })
        return
      }
      this.update({ phase: 'downloading', version: asset.version, percent: 0 })
      await savePortableZip(fetcher, asset, target,
        percent => this.update({ phase: 'downloading', version: asset.version, percent }))
      this.update({ phase: 'done', version: asset.version, path: target })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.update({ phase: 'error', message: `便携版下载未完成。${detail}` })
    }
  }

  private update(state: PortableZipDownloadState): void {
    this.state = state
    this.onChanged(state)
  }
}
