import type { AccountTerminalNote, AccountTerminalNoteSummary, AccountTerminalNotesResult } from '../shared/account-terminal-notes'
import { terminalNotesOwnerKey } from '../shared/types'
import type { TerminalNotes } from '../shared/types'
import type { AccountTerminalNotesService } from './account-terminal-notes'
import type { ConversationStore } from './db'
import type { TerminalNoteAccount } from './terminal-notes'

const signedOut = { ok: false, message: '请登录关联的 Web2Term 账号后重新同步。' } as const
const synced = { ok: true, value: null } as const
const targetChanged = { ok: false, message: '当前项目、目录或补充说明已变化，请重新刷新。' } as const
const refreshBusy = { ok: false, message: '正在从远程刷新，请稍候。' } as const

export class TerminalNoteSync {
  private readonly uploading = new Set<string>()
  private readonly updating = new Map<string, Promise<AccountTerminalNotesResult<null>>>()
  private readonly refreshing = new Set<string>()
  private readonly conflicts = new Map<string, { noteId: string; remoteRevision: number }>()

  constructor(
    private readonly getStore: () => ConversationStore | null,
    private readonly getAccount: () => TerminalNoteAccount | null,
    private readonly api: Pick<AccountTerminalNotesService, 'upload' | 'update' | 'get' | 'delete'>,
    private readonly changed: (ownerKey: string) => void
  ) {}

  accountKey(): string | null {
    const account = this.getAccount()
    return account ? JSON.stringify([account.backendUrl, account.accountId]) : null
  }

  hasConflict(ownerKey: string, account: TerminalNoteAccount, noteId: string, remoteRevision: number | null): boolean {
    const conflict = this.conflicts.get(this.requestKey(ownerKey, account))
    return conflict?.noteId === noteId && conflict.remoteRevision === remoteRevision
  }

  async upload(notes: TerminalNotes, id: unknown, title: unknown): Promise<AccountTerminalNotesResult<AccountTerminalNoteSummary>> {
    const store = this.getStore()
    if (!store) return { ok: false, message: '本地补充说明暂时不可用。' }
    const account = this.getAccount()
    if (!account) return { ok: false, message: '请登录 Web2Term 账号后再上传。' }
    const ownerKey = terminalNotesOwnerKey(notes)
    const key = this.requestKey(ownerKey, account)
    if (store.terminalNoteLink(ownerKey, account)) return { ok: false, message: '此补充说明已关联，保存即可同步。' }
    if (this.uploading.has(key)) return { ok: false, message: '该说明正在上传，请稍候。' }
    this.uploading.add(key)
    try {
      const result = await this.api.upload(id, title, notes.text)
      if (!result.ok) return result
      if (!this.isCurrentAccount(account)) return { ok: false, message: '登录账号或后端地址已变化，请重新操作。' }
      if (!store.linkTerminalNote(notes, account, result.value.id, notes.text)) {
        return { ok: false, message: '本地补充说明已变化，无法建立关联。' }
      }
      this.changed(ownerKey)
      void this.sync(ownerKey, account)
      return result
    } finally { this.uploading.delete(key) }
  }

  sync(ownerKey: string, account = this.getAccount()): Promise<AccountTerminalNotesResult<null>> {
    if (!account) return Promise.resolve(signedOut)
    const key = this.requestKey(ownerKey, account)
    if (this.refreshing.has(key)) return Promise.resolve(refreshBusy)
    let request = this.updating.get(key)
    if (!request) {
      request = Promise.resolve().then(async () => {
        try {
          return await this.flush(ownerKey, account)
        } catch {
          return { ok: false, message: '本地补充说明同步状态保存失败，请重试。' }
        } finally { this.updating.delete(key) }
      })
      this.updating.set(key, request)
    }
    return request
  }

  unlink(notes: TerminalNotes): AccountTerminalNotesResult<null> {
    const store = this.getStore()
    const account = this.getAccount()
    if (!account) return signedOut
    const ownerKey = terminalNotesOwnerKey(notes)
    const key = this.requestKey(ownerKey, account)
    if (this.refreshing.has(key)) return refreshBusy
    if (!store?.unlinkTerminalNote(ownerKey, account)) return { ok: false, message: '当前说明没有可取消的关联。' }
    this.conflicts.delete(key)
    this.changed(ownerKey)
    return synced
  }

  async delete(id: string, accountKey: string): Promise<AccountTerminalNotesResult<null>> {
    const account = this.getAccount()
    if (!account || !accountKey || this.accountKey() !== accountKey) {
      return { ok: false, message: '登录账号或后端地址已变化，请重新打开上传列表。' }
    }
    const result = await this.api.delete(id)
    if (!result.ok && result.code !== 'not-found') return result
    this.unlinkDeleted(id, account)
    return synced
  }

  async refresh(notes: TerminalNotes, discardPending: boolean, targetCurrent: () => boolean, previewedRevision?: number): Promise<AccountTerminalNotesResult<AccountTerminalNote>> {
    const store = this.getStore()
    const account = this.getAccount()
    if (!account) return signedOut
    const ownerKey = terminalNotesOwnerKey(notes)
    const key = this.requestKey(ownerKey, account)
    if (this.refreshing.has(key)) return refreshBusy
    const link = store?.terminalNoteLink(ownerKey, account)
    if (!store || !link || link.noteId !== notes.accountNoteId) return targetChanged
    if (link.pendingContent !== null && !discardPending) {
      return { ok: false, message: '当前有尚未同步的修改，请确认后刷新。' }
    }
    const stillCurrent = (): boolean => {
      const latest = store.terminalNoteLink(ownerKey, account)
      return this.isCurrentAccount(account) && targetCurrent() && latest?.noteId === link.noteId && latest.revision === link.revision
    }
    this.refreshing.add(key)
    try {
      await this.updating.get(key)
      if (!stillCurrent()) return targetChanged
      const result = await this.api.get(link.noteId)
      if (!result.ok) {
        if (result.code === 'not-found') this.unlinkDeleted(link.noteId, account)
        return result
      }
      if (!stillCurrent()) return targetChanged
      if (previewedRevision !== undefined && result.value.revision !== previewedRevision) {
        return { ok: false, code: 'conflict', message: '账号说明在预览后又有更新，请重新读取后确认。' }
      }
      store.saveTerminalNote(notes, result.value.contentMd, account, result.value)
      this.conflicts.delete(key)
      this.changed(ownerKey)
      return result
    } finally {
      this.refreshing.delete(key)
      const latest = store.terminalNoteLink(ownerKey, account)
      if (latest && latest.pendingContent !== null && latest.revision !== link.revision &&
        this.isCurrentAccount(account)) void this.sync(ownerKey, account)
    }
  }

  async resumePending(): Promise<void> {
    const account = this.getAccount()
    if (!account) return
    for (const ownerKey of this.getStore()?.pendingTerminalNoteOwners(account) ?? []) {
      if (!this.isCurrentAccount(account)) return
      await this.sync(ownerKey, account)
    }
  }

  private async flush(ownerKey: string, account: TerminalNoteAccount): Promise<AccountTerminalNotesResult<null>> {
    const store = this.getStore()
    if (!store) return { ok: false, message: '本地补充说明暂时不可用。' }
    const key = this.requestKey(ownerKey, account)
    let retriedAfterNewerSave = false
    while (this.isCurrentAccount(account) && !this.refreshing.has(key)) {
      const link = store.beginTerminalNoteSync(ownerKey, account)
      if (!link || link.remoteRevision === null || link.sendingContent === null) {
        return store.terminalNoteLink(ownerKey, account)?.remoteRevision === null
          ? { ok: false, message: '请先刷新远程补充说明，确认同步所用的版本。' }
          : synced
      }
      const result = await this.api.update(link.noteId, link.remoteRevision + 1, link.sendingContent)
      if (!result.ok) {
        if (result.code === 'not-found') {
          this.unlinkDeleted(link.noteId, account)
          return result
        }
        const latest = store.terminalNoteLink(ownerKey, account)
        if (result.code === 'conflict' && this.isCurrentAccount(account) && latest?.noteId === link.noteId &&
          latest.remoteRevision === link.remoteRevision && !this.hasConflict(ownerKey, account, link.noteId, link.remoteRevision)) {
          this.conflicts.set(key, { noteId: link.noteId, remoteRevision: link.remoteRevision })
          this.changed(ownerKey)
        }
        if (!retriedAfterNewerSave && latest?.noteId === link.noteId && latest.revision > link.revision) {
          retriedAfterNewerSave = true
          continue
        }
        return result
      }
      retriedAfterNewerSave = false
      if (store.confirmTerminalNoteSync(link, account)) {
        this.conflicts.delete(key)
        this.changed(ownerKey)
      }
    }
    return this.refreshing.has(key) ? refreshBusy : signedOut
  }

  private unlinkDeleted(id: string, account: TerminalNoteAccount): void {
    for (const ownerKey of this.getStore()?.unlinkDeletedTerminalNotes(id, account) ?? []) {
      this.conflicts.delete(this.requestKey(ownerKey, account))
      this.changed(ownerKey)
    }
  }

  private isCurrentAccount(account: TerminalNoteAccount): boolean {
    const current = this.getAccount()
    return current?.backendUrl === account.backendUrl && current.accountId === account.accountId
  }

  private requestKey(ownerKey: string, account: TerminalNoteAccount): string {
    return JSON.stringify([ownerKey, account.backendUrl, account.accountId])
  }
}
