import { app, autoUpdater as nativeAutoUpdater, session, shell } from "electron"
import { execFile, spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { closeSync, constants as fsConstants, existsSync, openSync, unlinkSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { autoUpdater } from "electron-updater"
import { compareMacVersions, findMacRelease } from "../shared/macos-release"
import type { UpdateStatus } from "../shared/types"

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
const APP_ID = "com.example.gptweb2codexterminal"
const ELECTRON_BUILDER_NS_UUID = "50e065bc313411e69bab38c9862bdaf3"
const REGISTRY_QUERY_TIMEOUT_MS = 2000

export interface PendingUpdateAttempt {
  previousVersion: string
  targetVersion: string
  installerPath: string
  elevated: boolean
  isPerMachine: boolean
  attemptedAt: number
}

export interface PendingUpdateAttemptStore {
  read(): string | undefined
  write(raw: string): void
}

export interface WindowsInstallTarget {
  installDir: string
  writable: boolean
  isPerMachine: boolean
  hasRegistryMatch: boolean
  needsElevation: boolean
}

let macDownloadUrl: string | undefined
let downloadedInstallerPath = ""
let downloadedVersion = ""
let installing = false
let pendingAttemptStore: PendingUpdateAttemptStore | null = null

let broadcast: (status: UpdateStatus) => void = () => {}

let status: UpdateStatus = {
  phase: "idle",
  version: "",
  percent: 0,
  message: ""
}

function setStatus(patch: Partial<UpdateStatus>): void {
  status = { ...status, ...patch }
  broadcast(status)
}

export function getUpdateStatus(): UpdateStatus {
  return { ...status }
}

export function setUpdaterBroadcast(fn: (status: UpdateStatus) => void): void {
  broadcast = fn
}

export function setPendingUpdateAttemptStore(store: PendingUpdateAttemptStore): void {
  pendingAttemptStore = store
}

function compareVersions(left: string, right: string): number {
  const parse = (value: string): number[] => value.replace(/^(?:mac-)?v/i, "").split(".").map(part => Number.parseInt(part, 10) || 0)
  const a = parse(left)
  const b = parse(right)
  const count = Math.max(a.length, b.length)
  for (let index = 0; index < count; index += 1) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0)
    if (delta !== 0) return delta
  }
  return 0
}

export function appGuidFromId(appId = APP_ID): string {
  const ns = Buffer.from(ELECTRON_BUILDER_NS_UUID.replace(/-/g, ""), "hex")
  const digest = createHash("sha1").update(ns).update(appId, "utf8").digest()
  digest[6] = (digest[6] & 0x0f) | 0x50
  digest[8] = (digest[8] & 0x3f) | 0x80
  const hex = digest.subarray(0, 16).toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function normalizeWindowsPath(value: string): string {
  const trimmed = value.trim().replace(/^"(.*)"$/, "$1").replace(/\//g, "\\").toLowerCase()
  const collapsed = trimmed.replace(/\\+$/, "")
  return /^[a-z]:$/.test(collapsed) ? `${collapsed}\\` : collapsed
}

export function isDirectoryWritable(dir: string): boolean {
  const probe = join(dir, `.w2t-write-probe-${process.pid}-${randomUUID()}`)
  let fd: number | null = null
  try {
    fd = openSync(probe, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") return false
    return true
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch { /* Best-effort probe cleanup. */ }
      try { unlinkSync(probe) } catch { /* Best-effort probe cleanup. */ }
    }
  }
}

export function parseRegistryInstallLocation(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*InstallLocation\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/i)
    if (match?.[1]) return match[1].trim()
  }
  return null
}

function queryRegistryInstallLocation(hive: "HKLM" | "HKCU", guid: string): Promise<string | null> {
  return new Promise(resolvePromise => {
    const systemRoot = process.env.SystemRoot || "C:\\Windows"
    const regExe = join(systemRoot, "System32", "reg.exe")
    execFile(regExe, ["query", `${hive}\\Software\\${guid}`, "/v", "InstallLocation", "/reg:64"], {
      windowsHide: true,
      timeout: REGISTRY_QUERY_TIMEOUT_MS,
      maxBuffer: 64 * 1024
    }, (error, stdout) => {
      if (error || typeof stdout !== "string") {
        resolvePromise(null)
        return
      }
      resolvePromise(parseRegistryInstallLocation(stdout))
    })
  })
}

export async function inspectWindowsInstallTarget(
  execPath = process.execPath,
  deps: {
    checkWritable?: (dir: string) => boolean
    queryLocation?: (hive: "HKLM" | "HKCU", guid: string) => Promise<string | null>
    guid?: string
  } = {}
): Promise<WindowsInstallTarget> {
  const installDir = dirname(execPath)
  const guid = deps.guid ?? appGuidFromId()
  const checkWritable = deps.checkWritable ?? isDirectoryWritable
  const queryLocation = deps.queryLocation ?? queryRegistryInstallLocation
  const writable = checkWritable(installDir)
  const [hklmLocation, hkcuLocation] = await Promise.all([
    queryLocation("HKLM", guid),
    queryLocation("HKCU", guid)
  ])
  const normalizedDir = normalizeWindowsPath(installDir)
  const hklmMatches = hklmLocation !== null && normalizeWindowsPath(hklmLocation) === normalizedDir
  const hkcuMatches = hkcuLocation !== null && normalizeWindowsPath(hkcuLocation) === normalizedDir
  const isPerMachine = hklmMatches
  const hasRegistryMatch = hklmMatches || hkcuMatches
  return {
    installDir,
    writable,
    isPerMachine,
    hasRegistryMatch,
    needsElevation: !writable || isPerMachine
  }
}

export function buildWindowsInstallerArgs(target: Pick<WindowsInstallTarget, "installDir" | "isPerMachine" | "hasRegistryMatch">): string[] {
  const args = ["--updated"]
  if (target.isPerMachine) args.push("/allusers")
  // NSIS reads InstallLocation directly from the matching registry key. Avoiding /D= when it
  // already matches sidesteps GetDParameter reading trailing quotes for paths with spaces.
  if (!target.hasRegistryMatch && target.installDir) args.push(`/D=${target.installDir}`)
  return args
}

export function parsePendingUpdateAttempt(raw: string | undefined): PendingUpdateAttempt | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<PendingUpdateAttempt>
    if (!value || typeof value !== "object") return null
    if (typeof value.previousVersion !== "string" || !value.previousVersion) return null
    if (typeof value.targetVersion !== "string" || !value.targetVersion) return null
    if (typeof value.installerPath !== "string" || value.installerPath.length > 4096) return null
    if (typeof value.elevated !== "boolean" || typeof value.isPerMachine !== "boolean") return null
    if (typeof value.attemptedAt !== "number" || !Number.isFinite(value.attemptedAt)) return null
    return {
      previousVersion: value.previousVersion,
      targetVersion: value.targetVersion,
      installerPath: value.installerPath,
      elevated: value.elevated,
      isPerMachine: value.isPerMachine,
      attemptedAt: value.attemptedAt
    }
  } catch {
    return null
  }
}

function writePendingUpdateAttempt(attempt: PendingUpdateAttempt | null): void {
  try {
    pendingAttemptStore?.write(attempt ? JSON.stringify(attempt) : "")
  } catch (error) {
    console.warn("[updater] failed to persist update attempt:", error instanceof Error ? error.message : String(error))
  }
}

export function verifyPendingUpdateAttempt(currentVersion = app.getVersion()): PendingUpdateAttempt | null {
  let raw: string | undefined
  try {
    raw = pendingAttemptStore?.read()
  } catch {
    raw = undefined
  }
  if (!raw) return null
  // Clear first so a failed attempt is only surfaced once.
  writePendingUpdateAttempt(null)
  const attempt = parsePendingUpdateAttempt(raw)
  if (!attempt) return null
  if (compareVersions(currentVersion, attempt.targetVersion) >= 0) return null
  const reason = attempt.elevated
    ? "若取消了管理员授权或安装向导未完成，请重试更新或手动运行安装包。"
    : "可能缺少安装目录写入权限或安装向导未完成，请重试更新或以管理员身份运行安装包。"
  setStatus({
    phase: "error",
    version: attempt.targetVersion,
    percent: 0,
    message: `上次安装 v${attempt.targetVersion} 未完成（当前仍为 v${currentVersion}）。${reason}`
  })
  return attempt
}

export function canRevealInstaller(installerPath: string): boolean {
  if (!installerPath || !installerPath.toLowerCase().endsWith(".exe")) return false
  try {
    return existsSync(installerPath)
  } catch {
    return false
  }
}

function spawnDetachedAndConfirm(command: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    let settled = false
    const finish = (err?: unknown): void => {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolvePromise()
    }
    try {
      const child = spawn(command, args, { stdio: "ignore", detached: true })
      child.once("error", error => finish(error))
      child.once("spawn", () => {
        child.unref()
        finish()
      })
    } catch (error) {
      finish(error)
    }
  })
}

export interface InstallUpdateResult {
  ok: boolean
  message?: string
  installerPath?: string
}

export interface WindowsInstallDeps {
  inspectTarget?: (execPath: string) => Promise<WindowsInstallTarget>
  spawnCommand?: (command: string, args: string[]) => Promise<void>
  fileExists?: (path: string) => boolean
  emitBeforeQuitForUpdate?: () => void
  quitApp?: () => void
  execPath?: string
  resourcesPath?: string
  currentVersion?: string
}

export async function runWindowsInstaller(
  installerPath: string,
  targetVersion: string,
  deps: WindowsInstallDeps = {}
): Promise<InstallUpdateResult> {
  const inspectTarget = deps.inspectTarget ?? inspectWindowsInstallTarget
  const spawnCommand = deps.spawnCommand ?? spawnDetachedAndConfirm
  const fileExists = deps.fileExists ?? existsSync
  const execPath = deps.execPath ?? process.execPath
  const resourcesPath = deps.resourcesPath ?? process.resourcesPath
  const currentVersion = deps.currentVersion ?? app.getVersion()
  const emitBeforeQuit = deps.emitBeforeQuitForUpdate ?? (() => {
    // Match BaseUpdater.quitAndInstall event ordering so listeners prepare cleanly.
    nativeAutoUpdater.emit("before-quit-for-update")
  })
  const quitApp = deps.quitApp ?? (() => app.quit())

  if (!installerPath || !fileExists(installerPath)) {
    const message = "未找到已下载的安装包，请重新检查并下载更新。"
    setStatus({ phase: "error", message })
    return { ok: false, message }
  }

  const target = await inspectTarget(execPath)
  const args = buildWindowsInstallerArgs(target)
  const elevatePath = join(resourcesPath, "elevate.exe")
  let elevated = target.needsElevation

  const launchElevated = async (): Promise<void> => {
    if (!fileExists(elevatePath)) {
      const error = new Error(`缺少提权组件 ${basename(elevatePath)}`) as NodeJS.ErrnoException
      error.code = "ENOENT"
      throw error
    }
    elevated = true
    await spawnCommand(elevatePath, [installerPath, ...args])
  }

  writePendingUpdateAttempt({
    previousVersion: currentVersion,
    targetVersion,
    installerPath,
    elevated,
    isPerMachine: target.isPerMachine,
    attemptedAt: Date.now()
  })

  try {
    if (target.needsElevation) {
      await launchElevated()
    } else {
      try {
        await spawnCommand(installerPath, args)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code
        if (code === "EACCES" || code === "UNKNOWN") {
          writePendingUpdateAttempt({
            previousVersion: currentVersion,
            targetVersion,
            installerPath,
            elevated: true,
            isPerMachine: target.isPerMachine,
            attemptedAt: Date.now()
          })
          await launchElevated()
        } else {
          throw error
        }
      }
    }
  } catch (error) {
    writePendingUpdateAttempt(null)
    const detail = error instanceof Error ? error.message || error.name : String(error)
    const message = elevated
      ? `无法以管理员权限启动安装程序（${detail}）。请手动右键以管理员身份运行安装包。`
      : `无法启动安装程序（${detail}）。请手动运行安装包。`
    setStatus({ phase: "error", message })
    return { ok: false, message, installerPath }
  }

  setImmediate(() => {
    emitBeforeQuit()
    quitApp()
  })
  return { ok: true, installerPath }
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
    downloadedInstallerPath = ""
    downloadedVersion = ""
    setStatus({ phase: "available", version: info.version, percent: 0, message: "" })
  })
  autoUpdater.on("update-not-available", () => {
    downloadedInstallerPath = ""
    downloadedVersion = ""
    setStatus({ phase: "idle", version: "", percent: 0, message: "已是最新版本" })
  })
  autoUpdater.on("download-progress", (progress) => {
    setStatus({ phase: "downloading", percent: Math.round(progress.percent) })
  })
  autoUpdater.on("update-downloaded", (info) => {
    downloadedInstallerPath = info.downloadedFile || ""
    downloadedVersion = info.version || ""
    setStatus({ phase: "downloaded", version: info.version, percent: 100, message: "" })
  })
  autoUpdater.on("error", (error) => {
    installing = false
    setStatus({ phase: "error", message: error.message })
  })
}

async function checkMacUpdate(): Promise<UpdateStatus> {
  if (status.phase === "checking") return getUpdateStatus()
  macDownloadUrl = undefined
  setStatus({ phase: "checking", version: "", message: "" })
  try {
    const signal = AbortSignal.timeout(20_000)
    const mac = await findMacRelease(async url => {
      const response = await updaterSession().fetch(url, {
        signal,
        headers: { Accept: "application/vnd.github+json", "User-Agent": `Web2Term/${app.getVersion()}` }
      })
      if (!response.ok) throw new Error(`GitHub 更新检查失败：HTTP ${response.status}`)
      return response.json()
    })
    if (!mac) throw new Error("GitHub 暂无可下载的 macOS 安装包，请稍后重试。")
    if (compareMacVersions(mac.version, app.getVersion()) > 0) {
      macDownloadUrl = mac.url
      setStatus({ phase: "available", version: mac.version, percent: 0, message: "macOS 版本需下载 DMG 手动覆盖安装" })
    } else {
      setStatus({ phase: "idle", version: "", percent: 0, message: "已是最新版本" })
    }
  } catch (error) {
    setStatus({ phase: "error", message: (error as Error).message })
  }
  return getUpdateStatus()
}

export async function checkForUpdates(): Promise<UpdateStatus> {
  if (!app.isPackaged) {
    setStatus({ phase: "error", message: "开发模式下不检查更新，请用打包后的应用测试。" })
    return getUpdateStatus()
  }

  // The ad-hoc signed DMG is installed manually.
  if (process.platform === "darwin") return checkMacUpdate()

  wireEvents()
  try {
    await autoUpdater.checkForUpdates()
  } catch (error) {
    setStatus({ phase: "error", message: (error as Error).message })
  }
  return getUpdateStatus()
}

export async function downloadUpdate(): Promise<UpdateStatus> {
  if (process.platform === "darwin") {
    try {
      if (status.phase !== "available" || !macDownloadUrl) return getUpdateStatus()
      await shell.openExternal(macDownloadUrl)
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

export async function installUpdate(): Promise<InstallUpdateResult> {
  if (process.platform === "darwin") {
    await downloadUpdate()
    return { ok: true }
  }
  if (process.platform === "win32") {
    if (installing) return { ok: false, message: "安装程序正在启动，请稍候。" }
    if (!downloadedInstallerPath) {
      const message = "尚未找到已下载的安装包，请重新检查并下载更新。"
      setStatus({ phase: "error", message })
      return { ok: false, message }
    }
    installing = true
    try {
      const result = await runWindowsInstaller(downloadedInstallerPath, downloadedVersion || status.version)
      if (!result.ok) installing = false
      return result
    } catch (error) {
      installing = false
      const message = error instanceof Error ? error.message || error.name : String(error)
      setStatus({ phase: "error", message })
      return { ok: false, message, installerPath: downloadedInstallerPath }
    }
  }
  autoUpdater.quitAndInstall()
  return { ok: true }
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
export function startUpdateSchedule(skipInitialCheck = false): void {
  if (!app.isPackaged || scheduleTimer !== null) return

  if (!skipInitialCheck) void checkForUpdates()

  scheduleTimer = setInterval(() => {
    // A Windows download in flight (or one already finished waiting to install)
    // is not something a background check should stomp on.
    if (status.phase === "downloading" || status.phase === "downloaded") return
    void checkForUpdates()
  }, UPDATE_CHECK_INTERVAL_MS)

  // Do not hold the event loop open just for this.
  scheduleTimer.unref?.()
}
