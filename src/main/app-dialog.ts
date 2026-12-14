import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import { paletteTheme, type MacWindowAppearance } from '../shared/mac-appearance'
import type { AppDialogOptions, DialogAppearance } from '../shared/app-dialog'

/** A separate modal surface also covers native chat and Nacos views above the workspace DOM. */
export class AppDialogs {
  private readonly pending = new WeakMap<BrowserWindow, Promise<number>>()
  private readonly open = new Set<BrowserWindow>()

  constructor(private readonly appearance: () => MacWindowAppearance, private readonly devUrl?: string) {}

  private colors(): DialogAppearance {
    const appearance = this.appearance()
    return { ...appearance, theme: paletteTheme(appearance.palette) }
  }

  syncAppearance(): void {
    for (const popup of this.open) {
      if (!popup.isDestroyed()) popup.webContents.send('app-dialog:appearance', this.colors())
    }
  }

  show(parent: BrowserWindow | null, options: AppDialogOptions, signal?: AbortSignal): Promise<number> {
    // Serialize requests per owner so Enter can never approve a dialog hidden behind another.
    const previous = parent && this.pending.get(parent)
    const result = Promise.resolve(previous).then(() => this.present(parent, options, signal)).catch(error => {
      console.error('[app-dialog] unable to open dialog', error)
      return 0
    })
    if (parent) {
      this.pending.set(parent, result)
      void result.then(() => { if (this.pending.get(parent) === result) this.pending.delete(parent) })
    }
    return result
  }

  private async present(parent: BrowserWindow | null, options: AppDialogOptions, signal?: AbortSignal): Promise<number> {
    if (parent?.isDestroyed() || signal?.aborted) return 0
    const area = (parent ? screen.getDisplayMatching(parent.getBounds()) : screen.getPrimaryDisplay()).workArea
    const width = Math.min(540, area.width - 24)
    const popup = new BrowserWindow({
      parent: parent ?? undefined, modal: !!parent, show: false, frame: false, resizable: false,
      fullscreenable: false, minimizable: false, maximizable: false, skipTaskbar: !!parent,
      width, height: 300, title: 'Web2Term', autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, '../preload/dialog.js'),
        sandbox: true, contextIsolation: true, nodeIntegration: false
      }
    })
    const contents = popup.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    return new Promise<number>(resolve => {
      let settled = false
      const finish = (choice: number): void => {
        if (settled) return
        settled = true
        clearTimeout(loading)
        this.open.delete(popup)
        signal?.removeEventListener('abort', cancel)
        parent?.off('closed', cancel)
        if (parent && !parent.isDestroyed()) parent.webContents.off('did-start-loading', cancel)
        if (!popup.isDestroyed()) popup.destroy()
        resolve(choice)
      }
      const cancel = (): void => finish(0)
      const loading = setTimeout(cancel, 15_000)
      signal?.addEventListener('abort', cancel, { once: true })
      parent?.once('closed', cancel)
      parent?.webContents.once('did-start-loading', cancel)
      popup.once('closed', cancel)
      contents.once('render-process-gone', cancel)
      contents.once('preload-error', cancel)
      // Only this window's own isolated preload can answer its request.
      contents.ipc.on('app-dialog:choose', (event, choice: unknown) => {
        if (event.senderFrame !== contents.mainFrame || typeof choice !== 'number' ||
            !Number.isInteger(choice) || !options.buttons[choice] || !popup.isVisible()) return
        finish(choice)
      })
      contents.ipc.on('app-dialog:fit', (event, desired: number) => {
        if (event.senderFrame !== contents.mainFrame || !Number.isFinite(desired) || settled) return
        if (parent?.isDestroyed()) { cancel(); return }
        clearTimeout(loading)
        const height = Math.min(area.height - 32, Math.max(170, Math.ceil(desired)))
        const owner = parent?.getBounds() ?? area
        const center = (start: number, size: number, length: number, edge: number, limit: number) =>
          Math.max(edge, Math.min(edge + limit - length, Math.round(start + (size - length) / 2)))
        popup.setBounds({
          width, height,
          x: center(owner.x, owner.width, width, area.x, area.width),
          y: center(owner.y, owner.height, height, area.y, area.height)
        })
        if (!popup.isVisible()) popup.show()
      })
      contents.once('did-finish-load', () => {
        if (settled) return
        // Reloading loses the original renderer's one-shot answer handlers.
        contents.once('did-start-loading', cancel)
        this.open.add(popup)
        contents.send('app-dialog:show', options, this.colors())
      })
      const loadingPage = this.devUrl ? popup.loadURL(this.devUrl.replace(/\/$/, '') + '/dialog.html')
        : popup.loadFile(join(__dirname, '../renderer/dialog.html'))
      void loadingPage.catch(cancel)
    })
  }
}
