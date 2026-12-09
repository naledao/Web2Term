import { lstatSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserWindow } from 'electron'
import type { PortableWorkspace } from './portable-workspace'

export interface PortableUpdatePackage {
  version: string
  size: number
  sha256: string
}

function updateDirectory(workspace: PortableWorkspace): string {
  const path = join(workspace.root, 'App', '.update')
  if (!workspace.launch || !lstatSync(path).isDirectory()) throw new Error('请通过工作区根目录的 Web2Term.exe 更新。')
  return path
}

export function portableUpdateArchive(workspace: PortableWorkspace): string {
  return join(updateDirectory(workspace), 'download.zip')
}

export function requestPortableRestart(workspace: PortableWorkspace, update?: PortableUpdatePackage): void {
  const directory = updateDirectory(workspace)
  const record = { session: workspace.launch!.session, version: '', ...update }
  const partial = join(directory, `pending-${record.session}.new`)
  try {
    writeFileSync(partial, JSON.stringify(record), { flag: 'wx', flush: true })
    renameSync(partial, join(directory, 'pending.json'))
  } finally {
    rmSync(partial, { force: true })
  }
}

function waitForWindow(window: BrowserWindow): Promise<void> {
  return new Promise((resolve, reject) => {
    const contents = window.webContents
    const finish = (error?: Error): void => {
      window.removeListener('ready-to-show', ready)
      window.removeListener('closed', closed)
      contents.removeListener('did-fail-load', failed)
      contents.removeListener('render-process-gone', closed)
      if (error) reject(error)
      else resolve()
    }
    const ready = (): void => finish()
    const closed = (): void => finish(new Error('新版主窗口在启动检查完成前已关闭。'))
    const failed = (_event: unknown, code: number, description: string, _url: string, mainFrame: boolean): void => {
      if (mainFrame && code !== -3) finish(new Error(`新版主窗口加载失败：${description}`))
    }
    window.once('ready-to-show', ready)
    window.once('closed', closed)
    contents.on('did-fail-load', failed)
    contents.once('render-process-gone', closed)
  })
}

export async function confirmPortableUpdateStartup(workspace: PortableWorkspace, version: string, window: BrowserWindow): Promise<void> {
  const launch = workspace.launch
  if (!launch?.trial) return
  await waitForWindow(window)
  for (let attempt = 0; ; attempt++) {
    if (await window.webContents.executeJavaScript('Boolean(document.querySelector(".workspace__content"))')) break
    if (attempt >= 100) throw new Error('新版主窗口未能载入工作区。')
    await delay(100)
  }
  writeFileSync(join(updateDirectory(workspace), `ready-${launch.session}`), '', { flag: 'wx', flush: true })
  const current = join(workspace.root, 'App', 'current.json')
  // The launcher commits the version before the app displays the workspace or resumes tasks.
  for (let attempt = 0; attempt < 160; attempt++) {
    try {
      const manifest = JSON.parse(await readFile(current, 'utf8')) as { format?: unknown; version?: unknown }
      if (manifest.format === 1 && manifest.version === version) return
    } catch { /* The launcher may be replacing the record. */ }
    await delay(100)
  }
  throw new Error('等待便携更新确认超时。')
}
