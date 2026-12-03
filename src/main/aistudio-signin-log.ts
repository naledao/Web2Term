import { app } from 'electron'
import { appendFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AISTUDIO_PLATFORM } from '../shared/platforms'

const MAX_ENTRIES = 1000
let logPath: string | undefined
let entries = 0

export function aiStudioSignInLogEnabled(partition: string): boolean {
  const base = AISTUDIO_PLATFORM.partition
  return !app.isPackaged && process.env.WEB2TERM_AISTUDIO_SIGNIN_DIAG === '1' &&
    (partition === base || partition.startsWith(`${base}-`))
}

function signInStage(url: string): string {
  const path = new URL(url).pathname
  if (/\/signin\/rejected(?:\/|$)/.test(path)) return 'rejected'
  if (/\/challenge\/pwd(?:\/|$)/.test(path)) return 'password'
  if (/\/challenge(?:\/|$)/.test(path)) return 'challenge'
  if (/\/identifier(?:\/|$)/.test(path)) return 'identifier'
  if (path.startsWith('/_/signin/') || path.endsWith('/batchexecute')) return 'signin-rpc'
  return 'other'
}

function userAgentFamily(value?: string): string {
  if (!value) return 'missing'
  if (value.includes('Firefox/')) return 'firefox'
  if (value.includes('Chrome/')) return 'chrome'
  return 'other'
}

function write(event: string, fields: Record<string, string | number | boolean | null>): void {
  if (entries >= MAX_ENTRIES) return
  try {
    if (!logPath) {
      const directory = join(tmpdir(), 'gpt-login-diag')
      mkdirSync(directory, { recursive: true })
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
      logPath = join(directory, `aistudio-signin-${timestamp}-${process.pid}.log`)
    }
    appendFileSync(logPath, `${new Date().toISOString()} ${event} ${JSON.stringify(fields)}\n`, 'utf8')
    entries += 1
  } catch { /* A log write must not interrupt navigation. */ }
}

export function logAiStudioSignInNavigation(
  view: number, url: string, kind: 'navigation' | 'redirect', inPage: boolean
): void {
  write(kind, { view, stage: signInStage(url), inPage })
}

/** Observe the final headers from the existing request handler. Keep only coarse browser metadata. */
export function logAiStudioSignInRequest(
  details: Electron.OnBeforeSendHeadersListenerDetails, headers: Record<string, string>
): void {
  const { id, method, resourceType, url, webContentsId } = details
  if (resourceType !== 'mainFrame' && !(resourceType === 'xhr' && method === 'POST')) return
  const names = Object.keys(headers)
  const userAgent = names.find(name => name.toLowerCase() === 'user-agent')
  write('request', {
    view: webContentsId ?? null,
    request: id,
    resource: resourceType === 'mainFrame' ? 'document' : 'xhr',
    stage: signInStage(url),
    requestUa: userAgentFamily(userAgent ? headers[userAgent] : undefined),
    clientHints: names.some(name => name.toLowerCase().startsWith('sec-ch-ua'))
  })
}

// Read capability and control presence only. Never access a field value or send page text to main.
const pageSnapshot = `({
  pageUa: navigator.userAgent.includes('Firefox/') ? 'firefox' :
    navigator.userAgent.includes('Chrome/') ? 'chrome' : 'other',
  userAgentData: !!navigator.userAgentData,
  passwordControl: !!document.querySelector('input[type="password"]')?.getClientRects().length
})`

export async function logAiStudioSignInPage(
  contents: Electron.WebContents, url: string, source: 'dom-ready' | 'in-page' | 'load-stopped'
): Promise<void> {
  const stage = signInStage(url)
  try {
    if (contents.isDestroyed() || contents.getURL() !== url) return
    const snapshot = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: pageSnapshot }])
    if (contents.isDestroyed() || contents.getURL() !== url) return
    const { pageUa, userAgentData, passwordControl } = snapshot
    write('page', { view: contents.id, stage, source, pageUa, userAgentData, passwordControl })
  } catch {
    if (!contents.isDestroyed() && contents.getURL() === url) {
      write('page-unavailable', { view: contents.id, stage, source })
    }
  }
}
