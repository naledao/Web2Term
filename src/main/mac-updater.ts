import { app, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, createReadStream, createWriteStream, existsSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { compareMacVersions, findMacRelease } from '../shared/macos-release'
import type { UpdateStatus } from '../shared/types'
import { latestMacRelease, MAC_RELEASES, macReleasePage } from './mac-release'
import type { MacRelease } from './mac-release'

interface Bridge {
  build: string
  run(request: string, complete: (error: string) => void): void
}

interface Offer {
  release: MacRelease
  feed: Buffer
}

export interface MacUpdateHost {
  pendingBuild(): string | null
  savePendingBuild(build: string): void
  confirmAndSave(unsaved: boolean): Promise<boolean>
}

// Sparkle accepts HTTP(S) only. Give it the exact bytes fetched by the update
// partition over two private loopback paths per operation. Never forward arbitrary URLs.
async function runSparkle(bridge: Bridge, offer: Offer, file?: string): Promise<void> {
  const base = `/${randomUUID()}`
  const { release, feed } = offer
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === `${base}/appcast.xml`) {
      res.writeHead(200, { 'Content-Type': 'application/xml', 'Content-Length': feed.length })
      res.end(feed)
    } else if (file && req.method === 'GET' && req.url === `${base}/Web2Term.dmg`) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': release.size })
      void pipeline(createReadStream(file), res).catch(error => res.destroy(error))
    } else res.writeHead(404).end()
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('无法创建 Sparkle 本机连接。')
    const root = `http://127.0.0.1:${address.port}${base}`
    await new Promise<void>((resolve, reject) => {
      bridge.run(JSON.stringify({ ...release, build: String(release.build), install: !!file,
        feed: `${root}/appcast.xml`, localDmg: `${root}/Web2Term.dmg` }), error => error ? reject(new Error(error)) : resolve())
    })
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

function requireWritableApp(): void {
  const bundle = resolve(process.resourcesPath, '../..')
  if (bundle.includes('/AppTranslocation/')) {
    throw new Error('请先将 Web2Term 拖入“应用程序”，退出后从那里重新打开，再检查更新。')
  }
  try {
    accessSync(dirname(bundle), constants.W_OK)
    accessSync(bundle, constants.W_OK)
  } catch (cause) {
    throw new Error('当前 DMG 或应用目录不可写。请将 Web2Term 拖入“应用程序”后重新打开，或手动安装。', { cause })
  }
}

export class MacUpdater {
  private bridge?: Bridge
  private offer?: Offer
  private manualUrl?: string
  private readonly manual = existsSync(join(process.resourcesPath, 'manual-mac-updates'))
  private readonly file = join(app.getPath('userData'), 'Web2Term-update.dmg')
  private status: UpdateStatus = { phase: 'idle', version: '', percent: 0, message: '', mac: true }
  private proxyError?: Error
  private confirming = false

  constructor(private readonly network: Electron.Session, private readonly host: MacUpdateHost,
    private readonly broadcast: (status: UpdateStatus) => void) {
    app.once('will-quit', () => this.discardDownload())
  }

  private discardDownload(): void {
    try { rmSync(this.file, { force: true }) }
    catch (error) { console.warn('[mac-updater] 无法删除临时更新包', error) }
  }

  get state(): UpdateStatus { return { ...this.status } }

  private update(patch: Partial<UpdateStatus>): void {
    this.status = { ...this.status, ...patch }
    this.broadcast(this.state)
  }

  private fail(error: unknown): void {
    this.discardDownload()
    this.update({ phase: 'error', percent: 0, message: error instanceof Error ? error.message : String(error) })
  }

  setProxyError(error?: Error): void {
    this.proxyError = error
  }

  private async fetch(url: string, signal?: AbortSignal): Promise<Response> {
    if (this.proxyError) throw this.proxyError
    const response = await this.network.fetch(url, { cache: 'no-store', credentials: 'omit', signal })
    if (!response.ok) throw new Error(`获取 Mac 更新失败：HTTP ${response.status}。`)
    return response
  }

  private async listSparkleReleases(): Promise<MacRelease[]> {
    const releases: MacRelease[] = []
    for (let page = 1; ; page++) {
      const response = await this.fetch(`https://api.github.com/repos/naledao/Web2Term/releases?per_page=100&page=${page}`,
        AbortSignal.timeout(20_000))
      releases.push(...macReleasePage(await response.json()))
      if (!response.headers.get('link')?.includes('rel="next"')) return releases
    }
  }

  private loadBridge(): Bridge {
    const path = join(process.resourcesPath, '../Frameworks/SparkleBridge.node')
    if (!existsSync(path)) throw new Error('缺少 Sparkle 更新组件，请手动重新安装 Mac 版本。')
    const bridge: Bridge = createRequire(__filename)(path)
    if (!/^[1-9]\d*$/.test(bridge.build) || !Number.isSafeInteger(Number(bridge.build))) throw new Error('Mac 构建号无效。')
    this.update({ currentBuild: bridge.build })
    const expected = this.host.pendingBuild()
    if (expected) {
      this.host.savePendingBuild('')
      this.update({ installResult: expected === bridge.build ? `已成功更新至构建 ${expected}。` :
        `上次更新未确认成功：预期构建 ${expected}，当前构建 ${bridge.build}。` })
    }
    return bridge
  }

  async check(): Promise<UpdateStatus> {
    if (!['idle', 'available', 'error'].includes(this.status.phase)) return this.state
    this.update({ phase: 'checking', version: '', offeredBuild: undefined, message: '', percent: 0 })
    this.offer = undefined
    this.manualUrl = undefined
    try {
      if (this.manual) {
        const signal = AbortSignal.timeout(20_000)
        const release = await findMacRelease(async url => (await this.fetch(url, signal)).json())
        if (!release) throw new Error('GitHub 暂无可下载的 macOS 安装包，请稍后重试。')
        if (compareMacVersions(release.version, app.getVersion()) > 0) {
          this.manualUrl = release.url
          this.update({ phase: 'available', version: release.version, message: '此版本需下载 DMG 手动覆盖安装。' })
        } else {
          this.update({ phase: 'idle', message: '已是最新 Mac 版本。' })
        }
        return this.state
      }
      this.bridge ??= this.loadBridge()
      requireWritableApp()
      const releases = await this.listSparkleReleases()
      const release = latestMacRelease(releases, app.getVersion(), Number(this.bridge.build))
      if (!release) {
        this.update({ phase: 'idle', message: releases.length ? '已是最新 Mac 构建。' : '尚无适用的完整 Mac 更新。' })
      } else {
        const feed = Buffer.from(await (await this.fetch(release.feed, AbortSignal.timeout(20_000))).arrayBuffer())
        const offer = { release, feed }
        await runSparkle(this.bridge, offer)
        this.offer = offer
        this.update({ phase: 'available', version: release.version, offeredBuild: release.build })
      }
    } catch (error) { this.fail(error) }
    return this.state
  }

  async download(): Promise<UpdateStatus> {
    if (this.status.phase !== 'available') return this.state
    if (this.manual) {
      if (!this.manualUrl) return this.state
      this.update({ phase: 'downloading' })
      try {
        await shell.openExternal(this.manualUrl)
        this.update({ phase: 'idle', version: '', message: '已在浏览器打开 DMG 下载。退出应用后手动覆盖安装。' })
      } catch (error) { this.fail(error) }
      return this.state
    }
    if (!this.offer) return this.state
    this.update({ phase: 'downloading', percent: 0 })
    try {
      const { url, size } = this.offer.release
      const { body } = await this.fetch(url)
      if (!body) throw new Error('未收到 Mac 更新包。')
      rmSync(this.file, { force: true })
      let received = 0
      const progress = (bytes: number): void => {
        received += bytes
        if (received > size) throw new Error('更新包超出签名清单声明的大小。')
        const percent = Math.min(99, Math.floor(100 * received / size))
        if (percent !== this.status.percent) this.update({ percent })
      }
      await pipeline(async function* () {
        const reader = body.getReader()
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            progress(value.byteLength)
            yield value
          }
        } finally { await reader.cancel() }
      }, createWriteStream(this.file, { flags: 'wx', mode: 0o600 }))
      if (received !== size) throw new Error('更新包下载不完整，请重试。')
      this.update({ phase: 'downloaded', percent: 100 })
    } catch (error) { this.fail(error) }
    return this.state
  }

  async install(unsaved: boolean): Promise<void> {
    if (this.status.phase !== 'downloaded' || this.confirming || !this.offer || !this.bridge) return
    this.confirming = true
    try {
      requireWritableApp()
      if (!await this.host.confirmAndSave(unsaved)) return
      this.update({ phase: 'installing', message: '正在验证并安装更新…' })
      this.host.savePendingBuild(String(this.offer.release.build))
      // On success Sparkle terminates this process. Only the relaunched bundle can confirm the result.
      await runSparkle(this.bridge, this.offer, this.file)
    } catch (error) {
      this.fail(error)
      this.host.savePendingBuild('')
    } finally { this.confirming = false }
  }

  manualDownload(): Promise<void> {
    // A signature failure must never turn into a direct download of the rejected file.
    return shell.openExternal(MAC_RELEASES)
  }
}
