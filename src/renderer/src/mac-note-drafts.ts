import type { AccountTerminalNoteImport } from '../../shared/account-terminal-notes'

export interface NoteDraft {
  text: string
  baseline: string
  from?: AccountTerminalNoteImport
}

// A renderer belongs to one workspace window. Never persist unsaved text to disk.
export const macNoteDrafts = new Map<string, NoteDraft>()

export function restoreNoteDraft(key: string, saved: string): NoteDraft | undefined {
  const draft = macNoteDrafts.get(key)
  if (!draft || draft.from || draft.text !== saved) return draft
  macNoteDrafts.delete(key)
  return undefined
}

export function editNote(key: string, saved: string, text: string, from?: AccountTerminalNoteImport): void {
  if (!from && text === saved) macNoteDrafts.delete(key)
  else macNoteDrafts.set(key, { text, baseline: macNoteDrafts.get(key)?.baseline ?? saved, from })
}

export function clearImportedDrafts(): void {
  for (const [key, draft] of macNoteDrafts) if (draft.from) macNoteDrafts.delete(key)
}
