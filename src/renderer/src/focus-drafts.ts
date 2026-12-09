import { FOCUS_DRAFT_PREFIX, FOCUS_SKILLS_PREFIX, focusDraftSessionId, validFocusDraftEntry } from '@shared/focus-drafts'

const PENDING_PREFIX = 'pending-focus-draft:'
type PendingDraft = { base: string | null; value: string }

const savedDrafts = new Map<string, string>()
const pendingDrafts = new Map<string, PendingDraft>()
const savingDrafts = new Map<string, Promise<void>>()

function rememberPending(key: string, pending: PendingDraft): void {
  pendingDrafts.set(key, pending)
  try { localStorage.setItem(PENDING_PREFIX + key, JSON.stringify(pending)) }
  catch { /* The edit is still available in memory and can be written to SQLite. */ }
}

function clearPending(key: string): void {
  pendingDrafts.delete(key)
  try { localStorage.removeItem(PENDING_PREFIX + key) }
  catch { /* The next startup can recognize the already saved value. */ }
}

async function savePendingDraft(key: string): Promise<void> {
  for (let pending = pendingDrafts.get(key); pending; pending = pendingDrafts.get(key)) {
    if (!await window.api.writeFocusDraft(key, pending.value)) {
      savedDrafts.delete(key)
      clearPending(key)
      return
    }
    const latest = pendingDrafts.get(key)
    if (!latest) return
    savedDrafts.set(key, pending.value)
    if (latest === pending) clearPending(key)
    else rememberPending(key, { base: pending.value, value: latest.value })
  }
}

export async function initializeFocusDrafts(): Promise<void> {
  const entries: Array<[string, string]> = []
  let scanned = false
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PENDING_PREFIX)) {
        const draftKey = key.slice(PENDING_PREFIX.length)
        try {
          const pending = JSON.parse(localStorage.getItem(key) ?? 'null') as PendingDraft | null
          if (pending && (pending.base === null || typeof pending.base === 'string') && validFocusDraftEntry(draftKey, pending.value)) {
            pendingDrafts.set(draftKey, pending)
          }
        } catch { /* A malformed recovery entry does not prevent reading other drafts. */ }
      } else if (key.startsWith(FOCUS_DRAFT_PREFIX) || key.startsWith(FOCUS_SKILLS_PREFIX)) {
        const value = localStorage.getItem(key)
        if (value !== null && validFocusDraftEntry(key, value)) entries.push([key, value])
      }
    }
    scanned = true
  } catch { /* The workspace database can still supply existing drafts. */ }
  const legacyEntries = entries.filter(([key]) => !pendingDrafts.has(key))
  const snapshot = await window.api.initializeFocusDrafts(legacyEntries, scanned)
  const sessions = new Set(snapshot.sessionIds)
  for (const [key, value] of snapshot.entries) savedDrafts.set(key, value)
  for (const [key] of entries) {
    try { localStorage.removeItem(key) }
    catch { /* Migration remains safe to retry when local storage is writable. */ }
  }
  for (const [key, pending] of pendingDrafts) {
    if (!sessions.has(focusDraftSessionId(key) ?? '')) {
      clearPending(key)
      continue
    }
    const saved = savedDrafts.get(key) ?? null
    if (saved === pending.value) clearPending(key)
    else if (saved === pending.base) {
      try { await savePendingDraft(key) }
      catch (error) { console.error('[focus] draft recovery failed', error) }
    }
    // Preserve a local edit when another host has also changed the shared draft.
  }
}

export function discardSessionFocusDrafts(sessionId: string): void {
  for (const key of savedDrafts.keys()) if (focusDraftSessionId(key) === sessionId) savedDrafts.delete(key)
  for (const key of pendingDrafts.keys()) if (focusDraftSessionId(key) === sessionId) clearPending(key)
}

export function readFocusDraft(key: string): string {
  const value = pendingDrafts.get(key)?.value ?? savedDrafts.get(key)
  if (value !== undefined) return value
  try { return localStorage.getItem(key) ?? '' }
  catch { return '' }
}

export function writeFocusDraft(key: string, value: string): Promise<void> {
  rememberPending(key, { base: savedDrafts.get(key) ?? null, value })
  const saving = savingDrafts.get(key)
  if (saving) return saving
  const operation = savePendingDraft(key).finally(() => savingDrafts.delete(key))
  savingDrafts.set(key, operation)
  return operation
}
