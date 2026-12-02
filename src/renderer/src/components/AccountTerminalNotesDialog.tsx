import { useCallback, useEffect, useRef, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { validTerminalNoteTitle } from '@shared/account-terminal-notes'
import type { AccountTerminalNote, AccountTerminalNoteSummary } from '@shared/account-terminal-notes'
import type { TerminalNotes } from '@shared/types'

interface Props {
  mode: 'upload' | 'import'
  source: TerminalNotes
  targetLabel: string
  draft: string
  current: boolean
  container: HTMLElement
  onClose(): void
  onUploaded(): void
  onImport(content: string): void
}

export default function AccountTerminalNotesDialog({
  mode, source, targetLabel, draft, current, container, onClose, onUploaded, onImport
}: Props) {
  const uploading = mode === 'upload'
  const [title, setTitle] = useState('')
  const [items, setItems] = useState<AccountTerminalNoteSummary[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [selected, setSelected] = useState<AccountTerminalNote | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const titleField = useRef<HTMLInputElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const uploadAttempt = useRef<{ title: string; id: string } | null>(null)
  const alive = useRef(false)
  const listRequest = useRef(0)

  const load = useCallback(async (before?: AccountTerminalNoteSummary) => {
    const request = ++listRequest.current
    setBusy(true)
    setError('')
    try {
      const result = await window.api.listAccountTerminalNotes(before && { id: before.id, createdAt: before.createdAt })
      if (request !== listRequest.current) return
      if (!result.ok) {
        setError(result.message)
        return
      }
      setItems(previous => before ? [...previous, ...result.value.items] : result.value.items)
      setHasMore(result.value.hasMore)
      setLoaded(true)
    } catch {
      if (request === listRequest.current) setError('读取账号中的补充说明失败，请重试。')
    } finally { if (request === listRequest.current) setBusy(false) }
  }, [])

  useEffect(() => {
    alive.current = true
    if (!uploading) void load()
    return () => {
      alive.current = false
      listRequest.current++
    }
  }, [load, uploading])

  const select = async (item: AccountTerminalNoteSummary): Promise<void> => {
    setSelected(null)
    setBusy(true)
    setError('')
    try {
      const result = await window.api.getAccountTerminalNote(item.id)
      if (result.ok) setSelected(result.value)
      else setError(result.message)
    } catch {
      setError('读取补充说明失败，请重试。')
    } finally { setBusy(false) }
  }

  const upload = async (): Promise<void> => {
    const normalized = title.trim()
    if (!current || busy || !validTerminalNoteTitle(normalized)) return
    if (uploadAttempt.current?.title !== normalized) {
      uploadAttempt.current = { title: normalized, id: crypto.randomUUID() }
    }
    setBusy(true)
    setError('')
    try {
      const result = await window.api.uploadTerminalNote(uploadAttempt.current.id, normalized, source, source.text)
      if (result.ok) {
        if (alive.current) onUploaded()
      } else {
        setError(result.message)
      }
    } catch {
      setError('上传失败，请重试。')
    } finally { setBusy(false) }
  }

  const canImport = current && !busy && selected !== null
  const hasDraft = draft.trim() !== ''
  const targetChanged = !current
    ? uploading ? '来源说明已变化。请关闭窗口后重新上传。' : '目标项目、目录或说明已变化。请关闭窗口后重新确认。'
    : ''
  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !(uploading && busy)) onClose() }}>
      <Dialog.Portal container={container}>
        <Dialog.Popup className="modal terminal-notes-account" initialFocus={uploading ? titleField : closeButton}>
          <div className="modal__box terminal-notes-account__box">
            <Dialog.Title className="modal__head">{uploading ? '上传补充说明' : '从账号导入补充说明'}</Dialog.Title>
            <div className="modal__body terminal-notes-account__body">
              <Dialog.Description>{uploading
                ? '将已保存的说明上传到当前 Web2Term 账号。'
                : `导入到${targetLabel}。内容会先填入编辑区，保存后生效。`}</Dialog.Description>
              {targetChanged || error ? <p className="terminal-notes__error" role="alert">{targetChanged || error}</p> : null}
              {uploading ? (
                <form id="terminal-notes-account-upload" onSubmit={event => { event.preventDefault(); void upload() }}>
                  <label htmlFor="terminal-notes-upload-title">标题</label>
                  <input ref={titleField} id="terminal-notes-upload-title" value={title} disabled={busy || !current}
                    onChange={event => { setTitle(event.target.value); setError('') }} />
                </form>
              ) : (
                <>
                  {items.length > 0 ? <ul className="terminal-notes-account__list">{items.map(item => (
                    <li key={item.id}>
                      <button type="button" aria-pressed={selected?.id === item.id} disabled={busy || !current}
                        onClick={() => void select(item)}>
                        <span>{item.title}</span>
                        <time dateTime={new Date(item.createdAt).toISOString()}>{new Date(item.createdAt).toLocaleString()}</time>
                      </button>
                    </li>
                  ))}</ul> : null}
                  {busy ? <p role="status">读取中…</p> : null}
                  {!busy && loaded && items.length === 0 ? <p>账号中还没有上传的补充说明。</p> : null}
                  {!busy && !loaded && error ? <button type="button" disabled={!current} onClick={() => void load()}>重新读取</button> : null}
                  {hasMore ? <button type="button" disabled={busy || !current} onClick={() => void load(items.at(-1))}>加载更多</button> : null}
                  {selected ? <pre className="terminal-notes-account__preview" aria-label="补充说明 Markdown 原文">{selected.contentMd}</pre> : null}
                </>
              )}
            </div>
            <div className="modal__foot terminal-notes-account__actions">
              <Dialog.Close ref={closeButton} type="button" disabled={uploading && busy}>取消</Dialog.Close>
              {uploading ? (
                <button type="submit" form="terminal-notes-account-upload" disabled={busy || !current || !validTerminalNoteTitle(title.trim())}>
                  {busy ? '上传中…' : '上传'}
                </button>
              ) : (
                <>
                  {hasDraft ? <button type="button" disabled={!canImport} onClick={() => {
                    if (selected) onImport(draft + '\n\n' + selected.contentMd)
                  }}>追加到末尾</button> : null}
                  <button type="button" disabled={!canImport} onClick={() => {
                    if (selected) onImport(selected.contentMd)
                  }}>{hasDraft ? '替换编辑区' : '导入到编辑区'}</button>
                </>
              )}
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
