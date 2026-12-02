import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { Menu } from '@base-ui/react/menu'
import { validTerminalNoteTitle } from '@shared/account-terminal-notes'
import type { AccountTerminalNote, AccountTerminalNoteImport, AccountTerminalNoteSummary, AccountTerminalNotesResult } from '@shared/account-terminal-notes'
import type { TerminalNotes } from '@shared/types'

interface Props {
  mode: 'upload' | 'import' | 'refresh'
  source: TerminalNotes
  projectName?: string
  draft: string
  current: boolean
  container: HTMLElement
  trigger: RefObject<HTMLButtonElement | null>
  onClose(): void
  onUploaded(): void
  onImport(content: string, source: AccountTerminalNoteImport): void
  onRefresh(previewed: AccountTerminalNoteImport): Promise<AccountTerminalNotesResult<null>>
}

type Busy = 'list' | 'more' | 'preview' | 'upload' | 'delete' | 'apply' | null
const noteDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export default function AccountTerminalNotesDialog({
  mode, source, projectName, draft, current, container, trigger, onClose, onUploaded, onImport, onRefresh
}: Props) {
  const uploading = mode === 'upload'
  const refreshing = mode === 'refresh'
  const importing = mode === 'import'
  const [title, setTitle] = useState('')
  const [items, setItems] = useState<AccountTerminalNoteSummary[]>([])
  const [nextPage, setNextPage] = useState<AccountTerminalNoteSummary | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const [selected, setSelected] = useState<(AccountTerminalNote & { accountKey: string }) | null>(null)
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<AccountTerminalNoteSummary | null>(null)
  const [accountKey, setAccountKey] = useState('')
  const titleField = useRef<HTMLInputElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const deleteCancel = useRef<HTMLButtonElement>(null)
  const managementTrigger = useRef<HTMLButtonElement>(null)
  const dialogBox = useRef<HTMLDivElement>(null)
  const uploadAttempt = useRef<{ title: string; id: string } | null>(null)
  const alive = useRef(false)
  const readRequest = useRef(0)

  const loadPreview = useCallback(async (id: string): Promise<void> => {
    const request = ++readRequest.current
    setSelectedId(id)
    setSelected(null)
    setBusy('preview')
    setError('')
    setNotice('')
    try {
      const result = await window.api.getAccountTerminalNote(id)
      if (request !== readRequest.current) return
      if (result.ok) setSelected(result.value)
      else {
        if (importing && result.code === 'not-found') {
          setItems(previous => previous.filter(item => item.id !== id))
          setSelectedId('')
        }
        setError(result.message)
      }
    } catch {
      if (request === readRequest.current) setError('读取补充说明失败，请重试。')
    } finally { if (request === readRequest.current) setBusy(null) }
  }, [importing])

  const load = useCallback(async (before?: AccountTerminalNoteSummary): Promise<void> => {
    const request = ++readRequest.current
    setBusy(before ? 'more' : 'list')
    setError('')
    setNotice('')
    try {
      const result = await window.api.listAccountTerminalNotes(before && { id: before.id, createdAt: before.createdAt })
      if (request !== readRequest.current) return
      if (!result.ok) {
        setError(result.message)
        return
      }
      const page = result.value.items
      setItems(previous => before ? [...previous, ...page] : page)
      setNextPage(result.value.hasMore ? page.at(-1) ?? null : null)
      setAccountKey(result.value.accountKey)
      setLoaded(true)
      if (!before && page.length) {
        const first = page.find(item => item.id === source.accountNoteId) ?? page[0]
        void loadPreview(first.id)
      }
    } catch {
      if (request === readRequest.current) setError('读取账号中的补充说明失败，请重试。')
    } finally { if (request === readRequest.current) setBusy(null) }
  }, [loadPreview, source.accountNoteId])

  useEffect(() => {
    alive.current = true
    if (refreshing && source.accountNoteId) void loadPreview(source.accountNoteId)
    if (importing) void load()
    return () => {
      alive.current = false
      readRequest.current++
    }
  }, [importing, load, loadPreview, refreshing, source.accountNoteId])

  useEffect(() => { if (deleteTarget) deleteCancel.current?.focus() }, [deleteTarget])
  useEffect(() => { if (notice) closeButton.current?.focus() }, [notice])

  const deleteNote = async (): Promise<void> => {
    if (!deleteTarget || !accountKey || busy) return
    const { id } = deleteTarget
    setBusy('delete')
    setError('')
    try {
      const result = await window.api.deleteAccountTerminalNote(id, accountKey)
      if (!alive.current) return
      if (!result.ok) {
        setError(result.message)
        return
      }
      setItems(previous => previous.filter(item => item.id !== id))
      setSelected(null)
      setSelectedId('')
      setDeleteTarget(null)
      setNotice('已从账号删除说明。')
    } catch {
      if (alive.current) setError('删除补充说明失败，请重试。')
    } finally { if (alive.current) setBusy(null) }
  }

  const upload = async (): Promise<void> => {
    const normalized = title.trim()
    if (!current || busy || !validTerminalNoteTitle(normalized)) return
    if (uploadAttempt.current?.title !== normalized) {
      uploadAttempt.current = { title: normalized, id: crypto.randomUUID() }
    }
    setBusy('upload')
    setError('')
    try {
      const result = await window.api.uploadTerminalNote(uploadAttempt.current.id, normalized, source, source.text)
      if (!alive.current) return
      if (result.ok) onUploaded()
      else setError(result.message)
    } catch {
      if (alive.current) setError('上传失败，请重试。')
    } finally { if (alive.current) setBusy(null) }
  }

  const applyRemote = async (): Promise<void> => {
    if (!current || !selected || busy) return
    setBusy('apply')
    setError('')
    try {
      const { id, revision, accountKey } = selected
      const result = await onRefresh({ id, revision, accountKey })
      if (!alive.current) return
      if (result.ok) onClose()
      else {
        if (result.code === 'conflict') setSelected(null)
        setError(result.message)
      }
    } catch {
      if (alive.current) setError('刷新补充说明失败，请重试。')
    } finally { if (alive.current) setBusy(null) }
  }

  const cancelDelete = (): void => {
    setDeleteTarget(null)
    setError('')
    requestAnimationFrame(() => managementTrigger.current?.focus())
  }

  const canApply = current && !busy && !deleteTarget && selected !== null
  const hasDraft = draft.trim() !== ''
  const canAppend = Boolean(selected?.contentMd) && hasDraft
  const append = canAppend && importMode === 'append'
  const target = source.projectId ? projectName ?? '当前项目' : source.directory
  const targetChanged = !current && busy !== 'apply'
  const writeInProgress = busy === 'upload' || busy === 'delete' || busy === 'apply'
  const selectedItem = items.find(item => item.id === selectedId)
  const previewTitle = selected?.title ?? selectedItem?.title ?? '说明预览'
  const dialogTitle = uploading ? '上传并关联' : refreshing ? '查看远程版本' : '从账号导入'
  const preview = selected ? selected.contentMd
    ? <pre className="terminal-notes-account__preview" aria-label="补充说明 Markdown 原文" tabIndex={0}>{selected.contentMd}</pre>
    : <p className="terminal-notes-account__placeholder">这份说明为空。</p>
    : <p className="terminal-notes-account__placeholder" role={busy === 'preview' ? 'status' : undefined}>
      {busy === 'preview' ? '正在读取说明…' : selectedId ? '暂无预览内容。' : '选择一份说明查看内容。'}
    </p>

  return (
    <Dialog.Root open onOpenChange={(open, details) => {
      if (open) return
      if (writeInProgress) details.cancel()
      else if (deleteTarget && details.reason === 'escape-key') {
        details.cancel()
        cancelDelete()
      } else onClose()
    }}>
      <Dialog.Portal container={container}>
        <Dialog.Popup className="modal terminal-notes-account" initialFocus={uploading ? titleField : closeButton} finalFocus={trigger}>
          <div ref={dialogBox} className={'modal__box terminal-notes-account__box' + (importing ? ' terminal-notes-account__box--library' : '')}>
            <div className="modal__head terminal-notes-account__head">
              <div>
                <Dialog.Title className="terminal-notes-account__title">{dialogTitle}</Dialog.Title>
                <Dialog.Description>
                  {uploading ? '将已保存的说明上传到 Web2Term 账号。以后每次保存都会同步到这条说明。'
                    : refreshing ? '使用远程版本会替换本地说明，并丢弃未保存或未同步的修改。'
                    : <>选择一份说明，导入到 <strong title={target}>{target}</strong> 的草稿。</>}
                </Dialog.Description>
              </div>
              <Dialog.Close ref={closeButton} type="button" className="terminal-notes__button terminal-notes__quiet terminal-notes-account__icon"
                aria-label="关闭" disabled={writeInProgress}><span aria-hidden="true">×</span></Dialog.Close>
            </div>
            <div className="modal__body terminal-notes-account__body">
              {targetChanged ? <p className="terminal-notes__error" role="alert">
                {uploading ? '来源说明已变化，请关闭窗口后重新上传。' : '目标项目、目录或说明已变化，请关闭窗口后重新打开。'}
              </p> : null}
              {error ? <p className="terminal-notes__error" role="alert">{error}</p> : null}
              {notice ? <p className="terminal-notes__notice" role="status">{notice}</p> : null}
              {uploading ? (
                <form id="terminal-notes-account-upload" className="terminal-notes-account__upload" onSubmit={event => { event.preventDefault(); void upload() }}>
                  <label htmlFor="terminal-notes-upload-title">账号中的说明名称</label>
                  <input ref={titleField} id="terminal-notes-upload-title" value={title} disabled={Boolean(busy) || !current} autoComplete="off"
                    placeholder={source.projectId && projectName ? `例如 ${projectName} 项目约定` : '例如 项目开发约定'}
                    onChange={event => { setTitle(event.target.value); setError('') }} />
                </form>
              ) : refreshing ? (
                <>
                  <section className="terminal-notes-account__record" aria-label="远程说明预览">
                    {selected ? <div className="terminal-notes-account__record-head">
                      <div><h3>{selected.title}</h3><span>Markdown 原文</span></div>
                    </div> : null}
                    {preview}
                  </section>
                  {!selected && error ? <div>
                    <button type="button" className="terminal-notes__button" disabled={Boolean(busy) || !current}
                      onClick={() => { if (source.accountNoteId) void loadPreview(source.accountNoteId) }}>重新读取</button>
                  </div> : null}
                </>
              ) : (
                <>
                  <div className="terminal-notes-account__split">
                    <div className="terminal-notes-account__library">
                      <ul className="terminal-notes-account__list" aria-label="账号里的说明">
                        {items.map(item => <li key={item.id}>
                          <button type="button" className="terminal-notes-account__select" aria-pressed={selectedId === item.id}
                            disabled={busy === 'more' || Boolean(deleteTarget) || (busy === 'preview' && selectedId === item.id)}
                            onClick={() => void loadPreview(item.id)}>
                            <strong>{item.title}</strong>
                            <time dateTime={new Date(item.createdAt).toISOString()}>{noteDate.format(item.createdAt)}</time>
                          </button>
                        </li>)}
                      </ul>
                      {busy === 'list' ? <p className="terminal-notes-account__placeholder" role="status">正在读取账号说明…</p> : null}
                      {!busy && loaded && !items.length && !nextPage ? <p className="terminal-notes-account__placeholder">账号中还没有说明。</p> : null}
                      {!busy && !loaded && error ? <button type="button" className="terminal-notes__button" onClick={() => void load()}>重新读取</button> : null}
                      {nextPage ? <button type="button" className="terminal-notes__button terminal-notes__quiet" disabled={Boolean(busy) || Boolean(deleteTarget)}
                        onClick={() => void load(nextPage)}>{busy === 'more' ? '加载中…' : '加载更多'}</button> : null}
                    </div>
                    <section className="terminal-notes-account__record" aria-label="账号说明预览">
                      <div className="terminal-notes-account__record-head">
                        <div><h3>{previewTitle}</h3>{selected ? <span>Markdown 原文</span> : null}</div>
                        {selectedItem && !deleteTarget ? <Menu.Root modal={false}>
                          <Menu.Trigger ref={managementTrigger} type="button" className="terminal-notes__button terminal-notes__quiet terminal-notes-account__icon"
                            aria-label={`管理「${selectedItem.title}」`} title="说明管理" disabled={Boolean(busy) || !accountKey}>···</Menu.Trigger>
                          <Menu.Portal container={dialogBox}>
                            <Menu.Positioner className="terminal-notes-menu__positioner" align="end" sideOffset={6} collisionPadding={8}>
                              <Menu.Popup className="terminal-notes-menu">
                                <Menu.Item className="terminal-notes-menu__item terminal-notes-menu__item--danger"
                                  onClick={() => { setDeleteTarget(selectedItem); setNotice(''); setError('') }}>从账号删除</Menu.Item>
                              </Menu.Popup>
                            </Menu.Positioner>
                          </Menu.Portal>
                        </Menu.Root> : null}
                      </div>
                      {deleteTarget ? <div className="terminal-notes-account__confirm">
                        <strong>从账号删除「{deleteTarget.title}」？</strong>
                        <p>账号中的说明会被永久删除并解除关联，已经保存的本地说明会保留。</p>
                      </div> : preview}
                    </section>
                  </div>
                  {selected && !deleteTarget ? <div className="terminal-notes-account__effect">
                    {hasDraft ? <fieldset disabled={!current || Boolean(busy)}>
                      <legend>如何处理当前草稿</legend>
                      <label><input type="radio" name="terminal-notes-import-mode" checked={append} disabled={!canAppend}
                        onChange={() => setImportMode('append')} />追加到末尾</label>
                      <label><input type="radio" name="terminal-notes-import-mode" checked={!append}
                        onChange={() => setImportMode('replace')} />替换当前草稿</label>
                    </fieldset> : null}
                    <p>{source.accountNoteId && source.accountNoteId !== selected.id
                      ? '导入先进入草稿。保存后会改为关联所选说明，并同步保存的内容。'
                      : '导入先进入草稿。保存后将关联所选说明，并同步保存的内容。'}</p>
                  </div> : null}
                </>
              )}
            </div>
            <div className="modal__foot terminal-notes-account__actions">
              {deleteTarget ? <>
                <button ref={deleteCancel} type="button" className="terminal-notes__button" disabled={writeInProgress} onClick={cancelDelete}>取消</button>
                <button type="button" className="terminal-notes__button terminal-notes__danger" disabled={writeInProgress || !accountKey}
                  onClick={() => void deleteNote()}>{busy === 'delete' ? '删除中…' : '删除账号说明'}</button>
              </> : <>
                <Dialog.Close type="button" className="terminal-notes__button" disabled={writeInProgress}>取消</Dialog.Close>
                {uploading ? <button type="submit" form="terminal-notes-account-upload" className="terminal-notes__button terminal-notes__primary"
                  disabled={Boolean(busy) || !current || !validTerminalNoteTitle(title.trim())}>{busy === 'upload' ? '上传中…' : '上传并关联'}</button>
                  : refreshing ? <button type="button" className="terminal-notes__button terminal-notes__primary" disabled={!canApply}
                    onClick={() => void applyRemote()}>{busy === 'apply' ? '应用中…' : '使用远程版本'}</button>
                  : <button type="button" className="terminal-notes__button terminal-notes__primary" disabled={!canApply} onClick={() => {
                    if (!selected || !canApply) return
                    const { id, revision, accountKey, contentMd } = selected
                    onImport(append ? draft + '\n\n' + contentMd : contentMd, { id, revision, accountKey })
                  }}>导入到草稿</button>}
              </>}
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
