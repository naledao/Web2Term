import type { DownloadItem, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rmdir, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_FOCUS_IMAGE_BYTES, type FocusImageDownloadFailure, type FocusImageDownloadResult, type FocusImageTarget } from '../shared/focus-image-download'

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const isImageMime = (mime: string): boolean => /^image\/(?:png|jpeg|webp|gif|avif|bmp)$/.test(mime)

function isChatGptImageUrl(raw: string, origin: string): boolean {
  try {
    const url = new URL(raw)
    return !url.username && !url.password && ((url.protocol === 'blob:' && url.origin === origin) ||
      (url.protocol === 'https:' && !url.port && (url.origin === origin || /(?:^|\.)oaiusercontent\.com$/.test(url.hostname))))
  } catch { return false }
}

/** Capture the selected image through ChatGPT's own download action in the existing session. */
export async function downloadNativeFocusImage(contents: WebContents, target: FocusImageTarget,
  isCurrent: () => boolean): Promise<FocusImageDownloadResult> {
  if (!isCurrent() || contents.isDestroyed()) return { outcome: 'cancelled' }
  const page = new URL(contents.getURL())
  if (page.origin !== 'https://chatgpt.com') return { outcome: 'unavailable' }
  const directory = await mkdtemp(join(tmpdir(), 'web2term-original-image-'))
  const destination = join(directory, 'original')
  const ses = contents.session
  const token = randomUUID()
  const deadline = Date.now() + 20000
  let armed = false, finished = false, item: DownloadItem | undefined, mime = ''
  let failure: FocusImageDownloadFailure | undefined
  let fail: (outcome: FocusImageDownloadFailure) => void = () => {}
  const stopped = new Promise<FocusImageDownloadFailure>(resolve => { fail = resolve })
  let done: (state: string) => void = () => {}
  const downloaded = new Promise<string>(resolve => { done = resolve })
  const current = (): boolean => !contents.isDestroyed() && contents.getURL() === page.href && isCurrent()
  const stop = (outcome: FocusImageDownloadFailure): void => {
    if (failure) return
    failure = outcome
    fail(outcome)
  }
  const progress = (): void => {
    if (item && item.getReceivedBytes() > MAX_FOCUS_IMAGE_BYTES) stop('too-large')
  }
  const onDownload = (_event: Electron.Event, incoming: DownloadItem, initiator?: WebContents): void => {
    if (!armed || failure || item || initiator !== contents || !current()) return
    const type = incoming.getMimeType().toLowerCase()
    if (!isImageMime(type) || !isChatGptImageUrl(incoming.getURL(), page.origin)) return
    item = incoming
    mime = type
    incoming.once('done', (_doneEvent, state) => { finished = true; done(state) })
    if (incoming.getTotalBytes() > MAX_FOCUS_IMAGE_BYTES) { stop('too-large'); return }
    try {
      incoming.setSavePath(destination)
      incoming.on('updated', progress)
    } catch { stop('unavailable') }
  }
  const invoke = (action: 'prepare' | 'open' | 'ready' | 'download' | 'close'): Promise<unknown> => {
    const request = { token, action, ...(action === 'prepare' ? { target, deadline } : {}) }
    return contents.executeJavaScript('window.__cmdTerminalInterceptor?.controlFocusImageDownload(' +
      JSON.stringify(request) + ',' + JSON.stringify(page.pathname) + ')', action === 'open' || action === 'download')
  }
  const step = async (action: 'prepare' | 'open' | 'ready' | 'download'): Promise<'ok' | FocusImageDownloadFailure> => {
    while (current() && !failure) {
      const outcome = await Promise.race([invoke(action), stopped])
      if (!current()) return 'cancelled'
      if (failure) return failure
      if (outcome === 'ok' || outcome === 'cancelled' || outcome === 'busy' || outcome === 'invalid') return outcome
      if (outcome !== 'pending') return 'unavailable'
      await Promise.race([pause(125), stopped])
    }
    return failure ?? 'cancelled'
  }

  const timeout = setTimeout(() => stop('timeout'), Math.max(0, deadline - Date.now()))
  const watcher = setInterval(() => { if (!current()) stop('cancelled') }, 100)
  try {
    ses.on('will-download', onDownload)
    for (const action of ['prepare', 'open', 'ready', 'download'] as const) {
      if (action === 'download') armed = true
      const outcome = await step(action)
      if (outcome !== 'ok') return { outcome }
    }
    const state = await Promise.race([downloaded, stopped])
    if (!current()) return { outcome: 'cancelled' }
    if (failure) return { outcome: failure }
    if (state !== 'completed' || !mime) return { outcome: 'unavailable' }
    const info = await stat(destination)
    if (info.size > MAX_FOCUS_IMAGE_BYTES) return { outcome: 'too-large' }
    if (info.size <= 0) return { outcome: 'unavailable' }
    const bytes = await readFile(destination)
    return current() ? { outcome: 'ok', mime, bytes } : { outcome: 'cancelled' }
  } catch { return { outcome: failure ?? (current() ? 'unavailable' : 'cancelled') } }
  finally {
    clearTimeout(timeout)
    clearInterval(watcher)
    ses.removeListener('will-download', onDownload)
    const incoming = item as DownloadItem | undefined
    incoming?.removeListener('updated', progress)
    if (incoming && !finished) {
      incoming.cancel()
      await Promise.race([downloaded, pause(500)])
    }
    if (!contents.isDestroyed()) void invoke('close').catch(() => {})
    await unlink(destination).catch(() => {})
    await unlink(destination + '.crdownload').catch(() => {})
    await rmdir(directory).catch(() => {})
  }
}
