export const TERMINAL_NOTE_TITLE_LIMIT = 120
export const TERMINAL_NOTE_BYTE_LIMIT = 64 * 1024
export const TERMINAL_NOTE_PAGE_SIZE = 20

export const TERMINAL_NOTE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export interface AccountTerminalNoteSummary {
  id: string
  title: string
  createdAt: number
}

export interface AccountTerminalNote extends AccountTerminalNoteSummary {
  contentMd: string
  revision: number
}

export type AccountTerminalNoteImport = Pick<AccountTerminalNote, 'id' | 'revision'> & { accountKey: string }

export type AccountTerminalNoteCursor = Pick<AccountTerminalNoteSummary, 'id' | 'createdAt'>

export interface AccountTerminalNotesPage {
  items: AccountTerminalNoteSummary[]
  hasMore: boolean
}

export type AccountTerminalNotesResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; code?: 'not-found' | 'conflict' }

export function validTerminalNoteTitle(title: string): boolean {
  return title.length > 0 && Array.from(title).length <= TERMINAL_NOTE_TITLE_LIMIT && !/\p{Cc}/u.test(title)
}
