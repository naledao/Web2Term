import { app, dialog, session, shell } from "electron"
import { lstat, open, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { autoUpdater } from "electron-updater"
import type { UpdateStatus } from "../shared/types"
import { portableWorkspace } from "./app-identity"
import { portableUpdateArchive, requestPortableRestart } from "./portable-update"
import type { PortableUpdatePackage } from "./portable-update"

/**
 * Electron session partition the updater pins its network requests to.
 *
 * electron-updater creates its own session (see its ElectronHttpExecutor),
 * so a proxy set on the embed partitions never reaches it. This one does.
 * The unsigned macOS update checker also uses this partition for GitHub API
 * requests so the configured update proxy behaves consistently.
 */
const UPDATER_PARTITION = "electron-updater"
export const RELEASE_API_URL = "https://api.github.com/repos/naledao/Web2Term/releases/latest"
const MAC_DOWNLOAD_URL = "https://github.com/naledao/Web2Term/releases/latest/download/Web2Term.dmg"

let broadcast: (status: UpdateStatus) => void = () => {}
let portableAsset: { name: string; url: string; size: number; sha256?: string } | undefined
let pendingPortableUpdate: PortableUpdatePackage | undefined

let status: UpdateStatus = {
  phase: "idle",
  version: "",
  percent: 0,
  message: ""
}

function setStatus(patch: Partial<UpdateStatus>): void {
  status = { ...status, ...patch }
  broadcast(getUpdateStatus())
}

export function getUpdateStatus(): UpdateStatus {
  const workspace = portableWorkspace()
  return { ...status, ...(workspace ? { portable: true, ...(workspace.launch ? { portableAutomatic: true } : {}) } : {}) }
}

export function applyPortableUpdate(): boolean {
  const workspace = portableWorkspace()
  if (!workspace?.launch || status.phase !== "waiting" || !pendingPortableUpdate) return false
  try {
    requestPortableRestart(workspace, pendingPortableUpdate)
    setStatus({ phase: "installing", message: "正在退出并应用便携更新…" })
    return true
  } catch (error) {
    setStatus({ phase: "error", message: `无法启动便携更新：${(error as Error).message}` })
    return false
  }
}

export function setUpdaterBroadcast(fn: (status: UpdateStatus) => void): void {
  broadcast = fn
}

/**
 * Point the updater session at the configured proxy.
 *
 * Called at startup and whenever the setting is saved. An empty string means
 * direct, matching how the embed proxy treats it.
 */
/** The session update traffic goes through, so other GitHub Release downloads honour the update proxy too. */
export function updaterSession(): Electron.Session {
  return session.fromPartition(UPDATER_PARTITION)
}

export async function applyUpdateProxy(proxy: string): Promise<string | undefined> {
  const updaterSession = session.fromPartition(UPDATER_PARTITION)
  try {
    if (proxy === "") await updaterSession.setProxy({ mode: "direct" })
    else await updaterSession.setProxy({ proxyRules: proxy })
    await updaterSession.closeAllConnections()
    return undefined
  } catch (error) {
    const reason = error instanceof Error ? error.message || error.name : String(error)
    console.warn("[updater] failed to apply proxy:", reason)
    return reason
  }
}

let wired = false

function wireEvents(): void {
  if (wired) return
  wired = true

  // Download only when the user asks: a metered or proxied link should not
  // start pulling tens of megabytes the moment a check finds a new version.
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false

  autoUpdater.on("checking-for-update", () => {
    setStatus({ phase: "checking", message: "" })
  })
  autoUpdater.on("update-available", (info) => {
    setStatus({ phase: "available", version: info.version, percent: 0, message: "" })
  })
  autoUpdater.on("update-not-available", () => {
    setStatus({ phase: "idle", version: "", percent: 0, message: "已是最新版本" })
  })
  autoUpdater.on("download-progress", (progress) => {
    setStatus({ phase: "downloading", percent: Math.round(progress.percent) })
  })
  autoUpdater.on("update-downloaded", (info) => {
    setStatus({ phase: "downloaded", version: info.version, percent: 100, message: "" })
  })
  autoUpdater.on("error", (error) => {
    setStatus({ phase: "error", message: error.message })
  })
}

function compareVersions(left: string, right: string): number {
  const parse = (value: string): number[] => value.replace(/^v/i, "").split(".").map((part) => Number.parseInt(part, 10) || 0)
  const a = parse(left)
  const b = parse(right)
  const count = Math.max(a.length, b.length)
  for (let index = 0; index < count; index += 1) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0)
    if (delta !== 0) return delta
  }
  return 0
}

async function checkManualUpdate(portable: boolean): Promise<UpdateStatus> {
  if (status.phase === "checking" || status.phase === "downloading") return getUpdateStatus()
  portableAsset = undefined
  setStatus({ phase: "checking", message: "" })
  try {
    const updaterSession = session.fromPartition(UPDATER_PARTITION)
    const response = await updaterSession.fetch(RELEASE_API_URL, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `Web2Term/${app.getVersion()}`
      }
    })
    if (!response.ok) throw new Error(`GitHub 更新检查失败：HTTP ${response.status}`)

    const release = (await response.json()) as { tag_name?: string; assets?: { name: string; size: number; state?: string; digest?: string | null }[] }
    const latestVersion = release.tag_name?.replace(/^v/i, "") ?? ""
    if (!latestVersion) throw new Error("GitHub 最新 Release 缺少版本号")

    if (compareVersions(latestVersion, app.getVersion()) > 0) {
      if (portable) {
        if (!/^v?\d+\.\d+\.\d+$/.test(release.tag_name ?? "")) throw new Error("GitHub Release 版本格式无效")
        const name = `Web2Term-Portable-win-x64-${latestVersion}.zip`
        const asset = release.assets?.find(item => item.name === name && item.state === "uploaded" && Number.isSafeInteger(item.size) && item.size > 0)
        if (!asset) throw new Error("最新 Release 暂未提供 Windows x64 便携包。")
        const sha256 = typeof asset.digest === "string" ? /^sha256:([a-f0-9]{64})$/i.exec(asset.digest)?.[1].toLowerCase() : undefined
        if (asset.digest != null && !sha256) throw new Error("GitHub Release 提供的便携包校验值无效。")
        if (portableWorkspace()?.launch && !sha256) throw new Error("新版便携包缺少 SHA-256，无法自动更新。")
        const url = `https://github.com/naledao/Web2Term/releases/download/${release.tag_name}/${name}`
        portableAsset = { name, url, size: asset.size, sha256 }
      }
      setStatus({ phase: "available", version: latestVersion, percent: 0, message: portable
        ? portableWorkspace()?.launch ? "请先保存编辑内容。下载完成后会等待任务结束，再自动更新并重启。" : "退出旧版后，请将 Data 和 Projects 复制到解压后的新版目录。"
        : "macOS 版本需下载 DMG 手动覆盖安装" })
    } else {
      setStatus({ phase: "idle", version: "", percent: 0, message: "已是最新版本" })
    }
  } catch (error) {
    setStatus({ phase: "error", message: (error as Error).message })
  }
  return getUpdateStatus()
}

export async function checkForUpdates(): Promise<UpdateStatus> {
  if (status.phase === "waiting" || status.phase === "installing") return getUpdateStatus()
  if (!app.isPackaged) {
    setStatus({ phase: "error", message: "开发模式下不检查更新，请用打包后的应用测试。" })
    return getUpdateStatus()
  }

  // This project intentionally ships unsigned macOS builds. Squirrel.Mac /
  // electron-updater cannot safely install an unsigned replacement, so macOS
  // only checks GitHub Releases and hands the DMG download to the browser.
  if (portableWorkspace()) return checkManualUpdate(true)
  if (process.platform === "darwin") return checkManualUpdate(false)

  wireEvents()
  try {
    await autoUpdater.checkForUpdates()
  } catch (error) {
    setStatus({ phase: "error", message: (error as Error).message })
  }
  return getUpdateStatus()
}

export async function downloadUpdate(): Promise<UpdateStatus> {
  const workspace = portableWorkspace()
  if (workspace) {
    const asset = portableAsset
    if (!asset || status.phase !== "available") return getUpdateStatus()
    setStatus({ phase: "downloading", percent: 0 })
    let partial: string | undefined
    try {
      let target: string
      if (workspace.launch) {
        if (!asset.sha256) throw new Error("新版便携包缺少 SHA-256，无法自动更新。")
        target = portableUpdateArchive(workspace)
        const previous = await lstat(target).catch(error => {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        })
        if (previous && !previous.isFile()) throw new Error("便携更新下载位置无效。")
      } else {
        const result = await dialog.showSaveDialog({ title: "下载便携版", defaultPath: join(app.getPath("downloads"), asset.name),
          filters: [{ name: "ZIP", extensions: ["zip"] }] })
        if (result.canceled || !result.filePath) {
          setStatus({ phase: "available" })
          return getUpdateStatus()
        }
        target = result.filePath
      }
      const temporary = `${target}.${randomUUID()}.part`
      const output = await open(temporary, "wx")
      partial = temporary
      const hash = asset.sha256 ? createHash("sha256") : null
      const sizeError = "便携包大小与 Release 记录不一致，请重试。"
      let received = 0
      const verify = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          received += chunk.length
          if (received > asset.size) { done(new Error(sizeError)); return }
          hash?.update(chunk)
          const percent = Math.min(99, Math.floor(received / asset.size * 100))
          if (percent !== status.percent) setStatus({ percent })
          done(null, chunk)
        }
      })
      try {
        const response = await updaterSession().fetch(asset.url)
        if (!response.ok || !response.body) throw new Error(`便携包下载失败：HTTP ${response.status}`)
        await pipeline(Readable.fromWeb(response.body), verify, output.createWriteStream())
      } finally {
        await output.close()
      }
      if (received !== asset.size) throw new Error(sizeError)
      if (hash && hash.digest("hex") !== asset.sha256) throw new Error("便携包 SHA-256 校验失败，请重新下载。")
      await rename(partial, target)
      partial = undefined
      if (workspace.launch && asset.sha256) {
        pendingPortableUpdate = { version: status.version, size: asset.size, sha256: asset.sha256 }
        setStatus({ phase: "waiting", percent: 100, message: "已下载。请保存编辑内容并处理未发送的草稿。任务和传输结束、工作区无待保存内容后将自动更新并重启。" })
      } else {
        shell.showItemInFolder(target)
        setStatus({ phase: "idle", percent: 0, message: "便携包已下载。退出旧版后，请将 Data 和 Projects 复制到解压后的新版目录。" })
      }
    } catch (error) {
      setStatus({ phase: "error", message: (error as Error).message })
    } finally {
      if (partial) await rm(partial, { force: true }).catch(() => {})
    }
    return getUpdateStatus()
  }
  if (process.platform === "darwin") {
    try {
      await shell.openExternal(MAC_DOWNLOAD_URL)
      setStatus({
        phase: "idle",
        percent: 0,
        message: "已在浏览器打开 macOS 安装包下载；下载 DMG 后请手动覆盖安装。"
      })
    } catch (error) {
      setStatus({ phase: "error", message: (error as Error).message })
    }
    return getUpdateStatus()
  }

  wireEvents()
  try {
    await autoUpdater.downloadUpdate()
  } catch (error) {
    setStatus({ phase: "error", message: (error as Error).message })
  }
  return getUpdateStatus()
}

export function installUpdate(): void {
  if (portableWorkspace()) return
  if (process.platform === "darwin") {
    void shell.openExternal(MAC_DOWNLOAD_URL)
    return
  }
  autoUpdater.quitAndInstall()
}

/** How often a running app re-checks for a new release. */
const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000

let scheduleTimer: ReturnType<typeof setInterval> | null = null

/**
 * Check for updates now, then every 30 minutes while the app runs.
 *
 * Skipped in development: checkForUpdates refuses to run unpackaged, and a
 * timer would otherwise set the error state over and over with nothing to show.
 * The timer is unref-ed so it never keeps the process alive on its own.
 */
export function startUpdateSchedule(): void {
  if (!app.isPackaged || scheduleTimer !== null) return

  void checkForUpdates()

  scheduleTimer = setInterval(() => {
    // A Windows download in flight (or one already finished waiting to install)
    // is not something a background check should stomp on.
    if (status.phase === "downloading" || status.phase === "downloaded") return
    void checkForUpdates()
  }, UPDATE_CHECK_INTERVAL_MS)

  // Do not hold the event loop open just for this.
  scheduleTimer.unref?.()
}
