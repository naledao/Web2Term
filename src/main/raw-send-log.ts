import { appendFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatPlatform } from '../shared/platforms'
import type { InterceptorPageEvent } from '../shared/types'

const logPaths = new Map<ChatPlatform['id'], string>()
const reasons = ['programmatic-send', 'model-generating', 'image-draft', 'attachment-draft', 'text-draft',
  'conversation-changed', 'awaiting-reply', 'file-send']
const matchKinds = ['extension', 'ellipsis', 'none']
const matchSources = ['text', 'title', 'aria-label', 'alt', 'reference', 'none']
const safeTag = (value: unknown): string | null =>
  typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value) ? value : null

/** Persist only raw-send guard metadata, even when the optional app log is off. */
export function writeRawSendDiagnostic(platformId: ChatPlatform['id'], payload: InterceptorPageEvent): string | null {
  if (!['chatgpt', 'deepseek', 'claude', 'gemini', 'aistudio'].includes(platformId) || payload.event !== 'raw-busy') return null
  const details: Record<string, string | number | boolean> = {
    event: 'raw-busy',
    reason: reasons.includes(payload.reason ?? '') ? payload.reason! : 'unknown'
  }
  for (const key of ['composerTextLength', 'attachmentCards', 'attachmentInputFiles', 'attachmentImages',
    'attachmentRootDepth', 'attachmentRootControls', 'attachmentMatchTextLength', 'attachmentMatchTokenLength'] as const) {
    const value = payload[key]
    if (Number.isSafeInteger(value) && Number(value) >= 0) details[key] = Number(value)
  }
  for (const key of ['stopButtonFound', 'attachmentRootFound', 'attachmentUploading',
    'attachmentRootIsForm', 'attachmentRootHasNavigation', 'attachmentRootHasLinks',
    'attachmentMatchVisible', 'attachmentMatchAriaHidden', 'attachmentMatchHiddenAttr',
    'attachmentMatchHasExtensionLetters'] as const) {
    if (typeof payload[key] === 'boolean') details[key] = payload[key]
  }
  if (typeof payload.attachmentMatchKind === 'string' && matchKinds.includes(payload.attachmentMatchKind)) {
    details.attachmentMatchKind = payload.attachmentMatchKind
  }
  if (typeof payload.attachmentMatchSource === 'string' && matchSources.includes(payload.attachmentMatchSource)) {
    details.attachmentMatchSource = payload.attachmentMatchSource
  }
  const rootTag = safeTag(payload.attachmentRootTag)
  if (rootTag) details.attachmentRootTag = rootTag
  const matchTag = safeTag(payload.attachmentMatchTag)
  if (matchTag) details.attachmentMatchTag = matchTag
  try {
    let logPath = logPaths.get(platformId)
    if (!logPath) {
      const directory = join(tmpdir(), 'gpt-login-diag')
      mkdirSync(directory, { recursive: true })
      logPath = join(directory, `${platformId}-raw-send-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.log`)
      logPaths.set(platformId, logPath)
    }
    appendFileSync(logPath, `${new Date().toISOString()} ${JSON.stringify(details)}\n`)
    return logPath
  } catch {
    // A logging failure must not affect the command loop or the user's draft.
    return null
  }
}
