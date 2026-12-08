import { FOCUS_DRAFT_PREFIX, FOCUS_SKILLS_PREFIX, validFocusDraftEntry } from '@shared/focus-drafts'

const drafts = new Map<string, string>()

export async function initializeFocusDrafts(): Promise<void> {
  const entries: Array<[string, string]> = []
  let scanned = false
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(FOCUS_DRAFT_PREFIX) && !key.startsWith(FOCUS_SKILLS_PREFIX)) continue
      const value = localStorage.getItem(key)
      if (value !== null && validFocusDraftEntry(key, value)) entries.push([key, value])
    }
    scanned = true
  } catch { /* The workspace database can still supply existing drafts. */ }
  for (const [key, value] of await window.api.initializeFocusDrafts(entries, scanned)) drafts.set(key, value)
}

export function readFocusDraft(key: string): string {
  try { return drafts.get(key) ?? localStorage.getItem(key) ?? '' }
  catch { return drafts.get(key) ?? '' }
}

export function writeFocusDraft(key: string, value: string): Promise<void> {
  drafts.set(key, value)
  try { localStorage.setItem(key, value) } catch { /* The host can still save to SQLite. */ }
  return window.api.writeFocusDraft(key, value)
}
