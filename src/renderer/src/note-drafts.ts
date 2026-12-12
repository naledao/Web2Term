import type { AccountTerminalNoteImport } from '../../shared/account-terminal-notes'

export interface NoteDraft {
  text: string
  baseline: string
  from?: AccountTerminalNoteImport
}

// A renderer belongs to one workspace window. Never persist unsaved text to disk.
export const noteDrafts = new Map<string, NoteDraft>()

export function restoreNoteDraft(key: string, saved: string): NoteDraft | undefined {
  const draft = noteDrafts.get(key)
  if (!draft || draft.from || draft.text !== saved) return draft
  noteDrafts.delete(key)
  return undefined
}

export function editNote(key: string, saved: string, text: string, from?: AccountTerminalNoteImport): void {
  if (!from && text === saved) noteDrafts.delete(key)
  else noteDrafts.set(key, { text, baseline: noteDrafts.get(key)?.baseline ?? saved, from })
}

export function clearImportedDrafts(): void {
  for (const [key, draft] of noteDrafts) if (draft.from) noteDrafts.delete(key)
}
