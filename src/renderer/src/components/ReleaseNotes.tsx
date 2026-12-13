import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MacPalette } from '@shared/mac-appearance'
import { RELEASE_NOTE_PLATFORM_LABELS, type ReleaseNoteDetail, type ReleaseNoteSummary } from '../../../shared/release-notes'
import AppPopover from './AppPopover'
import MacIcon from './MacIcon'
import { releaseNotesDocument } from './release-notes-document'
import './ReleaseNotes.css'

interface Catalog { items: ReleaseNoteSummary[]; total: number; offset: number; source: string }
interface Detail { note: ReleaseNoteDetail; source: string }
const EMPTY: Catalog = { items: [], total: 0, offset: 0, source: '' }
const published = (value: number): string => new Date(value).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
const compareReleaseNotes = (left: ReleaseNoteSummary, right: ReleaseNoteSummary): number => {
  const parse = (version: string): RegExpExecArray | null => /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i.exec(version.trim())
  const a = parse(left.version), b = parse(right.version)
  if (!a || !b) return a ? -1 : b ? 1 : right.version.localeCompare(left.version, 'en', { numeric: true })
  for (let index = 1; index <= 3; index++) {
    const x = BigInt(a[index]), y = BigInt(b[index])
    if (x !== y) return x > y ? -1 : 1
  }
  if (a[4] === b[4]) return 0
  if (!a[4]) return -1
  if (!b[4]) return 1
  const preA = a[4].split('.'), preB = b[4].split('.')
  for (let index = 0; index < Math.max(preA.length, preB.length); index++) {
    const x = preA[index], y = preB[index]
    if (x === undefined) return 1
    if (y === undefined) return -1
    if (x === y) continue
    const numericA = /^\d+$/.test(x), numericB = /^\d+$/.test(y)
    if (numericA && numericB) {
      const numberA = BigInt(x), numberB = BigInt(y)
      if (numberA !== numberB) return numberA > numberB ? -1 : 1
    } else if (numericA !== numericB) return numericA ? 1 : -1
    else return x > y ? -1 : 1
  }
  return 0
}

export default function ReleaseNotes({ mac, open, onOpen, onClose, palette, appVersion }: {
  mac?: boolean
  open: boolean; onOpen(): void; onClose(): void; palette: MacPalette; appVersion: string
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const alive = useRef(false)
  const visible = useRef(open)
  visible.current = open
  const epoch = useRef(0)
  const listRequest = useRef(0)
  const detailRequest = useRef(0)
  const badgeRequest = useRef(0)
  const readAttempts = useRef(new Set<string>())
  const inFlightReads = useRef(new Set<string>())
  const confirmedReads = useRef(new Map<string, number>())
  // Per backend source: this platform's visible notes were marked read at this server time.
  const readAllBefore = useRef(new Map<string, number>())
  const readRevision = useRef(0)
  const [unread, setUnread] = useState<number | null>(null)
  const [catalog, setCatalog] = useState<Catalog>(EMPTY)
  const [loading, setLoading] = useState(false)
  const [listError, setListError] = useState('')
  const [selected, setSelected] = useState<ReleaseNoteSummary | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [readError, setReadError] = useState<{ id: string; message: string } | null>(null)
  const [reading, setReading] = useState<string | null>(null)
  const [frameError, setFrameError] = useState(false)
  const [readingAll, setReadingAll] = useState(false)
  const [readAllError, setReadAllError] = useState('')

  const refreshBadge = useCallback(async (): Promise<void> => {
    const revision = ++badgeRequest.current, generation = epoch.current
    try {
      const result = await window.api.listReleaseNotes({ limit: 1 })
      if (alive.current && revision === badgeRequest.current && generation === epoch.current) setUnread(result.ok ? result.value.unreadCount : null)
    } catch { if (alive.current && revision === badgeRequest.current && generation === epoch.current) setUnread(null) }
  }, [])

  const select = useCallback(async (note: ReleaseNoteSummary, source: string): Promise<void> => {
    const revision = ++detailRequest.current, generation = epoch.current
    const key = `${generation}:${source}:${note.id}`
    if (!inFlightReads.current.has(key)) readAttempts.current.delete(key)
    setSelected(note); setDetail(null); setDetailError(''); setReadError(null); setDetailLoading(true); setFrameError(false)
    try {
      const result = await window.api.getReleaseNote({ id: note.id, source })
      if (!alive.current || !visible.current || revision !== detailRequest.current || generation !== epoch.current) return
      if (result.ok) {
        const allReadAt = readAllBefore.current.get(result.source)
        const value = !result.value.isRead && allReadAt !== undefined && result.value.publishedAt <= allReadAt
          ? { ...result.value, isRead: true, readAt: allReadAt } : result.value
        setDetail({ note: value, source: result.source })
        if (result.value.isRead) {
          confirmedReads.current.set(`${source}:${note.id}`, result.value.readAt!)
          readRevision.current++
          setCatalog(previous => previous.source === source ? { ...previous, items: previous.items.map(item => item.id === note.id ? result.value : item) } : previous)
          void refreshBadge()
        }
      } else setDetailError(result.message)
    } catch { if (alive.current && revision === detailRequest.current && generation === epoch.current) setDetailError('读取更新说明失败，请重试。') }
    finally { if (alive.current && revision === detailRequest.current && generation === epoch.current) setDetailLoading(false) }
  }, [refreshBadge])

  const loadPage = useCallback(async (append?: { offset: number; source: string }): Promise<void> => {
    const revision = ++listRequest.current, generation = epoch.current, reads = readRevision.current
    setLoading(true); setListError('')
    if (!append) {
      setReadAllError('')
      ++detailRequest.current
      setCatalog(EMPTY); setSelected(null); setDetail(null); setDetailError(''); setDetailLoading(false)
    }
    try {
      const result = await window.api.listReleaseNotes({ limit: 20, offset: append?.offset ?? 0 })
      if (!alive.current || !visible.current || revision !== listRequest.current || generation !== epoch.current) return
      if (!result.ok) { setListError(result.message); return }
      if (append && result.source !== append.source) { setListError('后端地址已切换，请刷新列表。'); return }
      const page = result.value
      if (reads === readRevision.current) setUnread(page.unreadCount)
      else void refreshBadge()
      const allReadAt = readAllBefore.current.get(result.source)
      const items = page.items.map(item => {
        const readAt = confirmedReads.current.get(`${result.source}:${item.id}`) ??
          (!item.isRead && allReadAt !== undefined && item.publishedAt <= allReadAt ? allReadAt : undefined)
        return readAt === undefined ? item : { ...item, isRead: true, readAt }
      }).sort(compareReleaseNotes)
      setCatalog(previous => ({ items: append && previous.source === result.source
        ? [...previous.items, ...items.filter(item => !previous.items.some(old => old.id === item.id))].sort(compareReleaseNotes) : items,
        total: page.total, offset: page.offset + page.items.length, source: result.source }))
      if (!append && items[0]) void select(items[0], result.source)
    } catch { if (alive.current && revision === listRequest.current && generation === epoch.current) setListError('读取版本列表失败，请重试。') }
    finally { if (alive.current && revision === listRequest.current && generation === epoch.current) setLoading(false) }
  }, [select, refreshBadge])

  useEffect(() => {
    alive.current = true
    void refreshBadge()
    const refresh = (): void => { if (document.visibilityState === 'visible') void refreshBadge() }
    const timer = window.setInterval(refresh, 5 * 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    const off = window.api.onReleaseNotesChanged(() => {
      epoch.current++; listRequest.current++; detailRequest.current++; badgeRequest.current++
      readAttempts.current.clear()
      confirmedReads.current.clear(); readAllBefore.current.clear(); readRevision.current++
      setUnread(null); setCatalog(EMPTY); setSelected(null); setDetail(null); setDetailError(''); setReadError(null); setReading(null)
      setReadingAll(false); setReadAllError('')
      if (visible.current) void loadPage()
      else void refreshBadge()
    })
    return () => { alive.current = false; epoch.current++; off(); window.clearInterval(timer); window.removeEventListener('focus', refresh); window.removeEventListener('online', refresh) }
  }, [loadPage, refreshBadge])

  useEffect(() => {
    readAttempts.current.clear()
    if (open) { void loadPage(); heading.current?.focus() }
    else { listRequest.current++; detailRequest.current++; setLoading(false); setDetailLoading(false); setDetail(null) }
  }, [open, loadPage])

  const markRead = async (target: Detail, retry = false): Promise<void> => {
    if (!visible.current || target.note.isRead) return
    const key = `${epoch.current}:${target.source}:${target.note.id}`
    if (inFlightReads.current.has(key) || !retry && readAttempts.current.has(key)) return
    readAttempts.current.add(key)
    inFlightReads.current.add(key)
    const generation = epoch.current
    setReading(key); setReadError(null)
    try {
      const result = await window.api.markReleaseNoteRead({ id: target.note.id, source: target.source })
      if (!alive.current || generation !== epoch.current) return
      if (result.ok) {
        confirmedReads.current.set(`${result.source}:${target.note.id}`, result.value.readAt)
        readRevision.current++
        setCatalog(previous => previous.source === result.source ? { ...previous, items: previous.items.map(item => item.id === target.note.id ? { ...item, isRead: true, readAt: result.value.readAt } : item) } : previous)
        setDetail(previous => previous?.source === result.source && previous.note.id === target.note.id ? { ...previous, note: { ...previous.note, isRead: true, readAt: result.value.readAt } } : previous)
        void refreshBadge()
      } else setReadError({ id: target.note.id, message: result.message })
    } catch { if (alive.current && generation === epoch.current) setReadError({ id: target.note.id, message: '已读状态保存失败，请重试。' }) }
    finally {
      inFlightReads.current.delete(key)
      if (alive.current && generation === epoch.current) setReading(previous => previous === key ? null : previous)
    }
  }

  const markAllRead = async (): Promise<void> => {
    const source = catalog.source
    if (!visible.current || readingAll || !source) return
    const generation = epoch.current
    setReadingAll(true); setReadAllError('')
    try {
      const result = await window.api.markAllReleaseNotesRead({ source })
      if (!alive.current || generation !== epoch.current) return
      if (!result.ok) { setReadAllError(result.message); return }
      const { readAt } = result.value
      readAllBefore.current.set(result.source, readAt)
      readRevision.current++
      const mark = <T extends ReleaseNoteSummary>(item: T): T => !item.isRead && item.publishedAt <= readAt ? { ...item, isRead: true, readAt } : item
      setCatalog(previous => previous.source === result.source ? { ...previous, items: previous.items.map(mark) } : previous)
      setDetail(previous => previous?.source === result.source ? { ...previous, note: mark(previous.note) } : previous)
      setReadError(null)
      void refreshBadge()
    } catch { if (alive.current && generation === epoch.current) setReadAllError('全部标记已读失败，请重试。') }
    finally { if (alive.current && generation === epoch.current) setReadingAll(false) }
  }

  const html = useMemo(() => detail ? releaseNotesDocument(detail.note.contentHtml, palette) : '', [detail?.note.contentHtml, palette])
  const headingNote = detail?.note ?? selected
  const currentVersion = (appVersion || '').replace(/^v/, '')
  return <>
    <button ref={trigger} type="button" className="workspace__release-notes-button" onClick={open ? onClose : onOpen}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'release-notes-panel' : undefined}
      aria-label={`版本更新说明${unread ? `，${unread} 条未读` : ''}`} title="查看版本更新说明">
      {mac ? <MacIcon name="FileText" /> : '版本更新说明'}{unread !== null && unread > 0 ? <span className="release-notes-badge" aria-hidden="true">{unread > 99 ? '99+' : unread}</span> : null}
    </button>
    {open ? <AppPopover id="release-notes-panel" className="release-notes-panel" anchor={trigger.current} onClose={onClose}
      aria-labelledby="release-notes-title" initialFocus={heading} dismissOnOutside={false}>
      <header className="release-notes__header"><div><h2 id="release-notes-title" tabIndex={-1} ref={heading}>版本更新说明</h2>
        <p>{appVersion ? `当前客户端 v${currentVersion}` : '查看功能变化与修复记录'}{unread !== null ? ` · ${unread} 条未读` : ''}</p></div>
        <button type="button" disabled={readingAll || loading || !catalog.source || !unread} title="将本平台可见的所有更新说明标记为已读"
          onClick={() => void markAllRead()}>{readingAll ? '标记中…' : '全部已读'}</button>
        <button type="button" disabled={loading} onClick={() => void loadPage()}>{loading ? '加载中…' : '刷新'}</button>
        <button type="button" className="release-notes__close" aria-label="关闭更新说明" onClick={onClose}>×</button></header>
      <div className="release-notes__layout">
        <aside className="release-notes__versions" aria-label="版本列表" aria-busy={loading}>
          {readAllError ? <div className="release-notes__feedback" role="alert"><p>{readAllError}</p></div> : null}
          {listError ? <div className="release-notes__feedback" role="alert"><p>{listError}</p><button type="button" disabled={loading} onClick={() => void loadPage()}>重新加载</button></div> : null}
          {!catalog.items.length && !listError ? <p className="release-notes__empty" role="status">{loading ? '正在加载版本列表…' : '暂无已发布的更新说明'}</p> : null}
          <ul>{catalog.items.map(item => <li key={item.id}><button type="button" className={selected?.id === item.id ? 'is-selected' : ''}
            aria-current={selected?.id === item.id ? 'true' : undefined} onClick={() => void select(item, catalog.source)}>
            <span className="release-notes__version"><strong>v{item.version}</strong>{!item.isRead ? <i aria-label="未读" /> : null}
              <small>{RELEASE_NOTE_PLATFORM_LABELS[item.platform]}</small>{item.version === currentVersion ? <small>当前版本</small> : null}</span>
            <span className="release-notes__note-title">{item.title}</span><time dateTime={new Date(item.publishedAt).toISOString()}>{published(item.publishedAt)}</time>
          </button></li>)}</ul>
          {catalog.offset < catalog.total ? <button type="button" className="release-notes__more" disabled={loading} onClick={() => void loadPage({ offset: catalog.offset, source: catalog.source })}>{loading ? '加载中…' : '加载更多'}</button> : null}
        </aside>
        <section className="release-notes__detail" aria-label="更新说明正文" aria-busy={detailLoading}>
          {headingNote ? <div className="release-notes__detail-heading"><h3>{headingNote.title}</h3>
            <p>v{headingNote.version} · {RELEASE_NOTE_PLATFORM_LABELS[headingNote.platform]} · {published(headingNote.publishedAt)}</p></div> : null}
          {detailLoading ? <p className="release-notes__empty" role="status">正在读取正文…</p> : detailError ? <div className="release-notes__feedback" role="alert"><p>{detailError}</p><button type="button" onClick={() => { if (selected) void select(selected, catalog.source) }}>重试</button></div> : detail ? <>
            {readError?.id === detail.note.id ? <div className="release-notes__read-error" role="alert">正文已加载，{readError.message}<button type="button" disabled={reading !== null} onClick={() => void markRead(detail, true)}>重试保存已读</button></div> : null}
            {frameError ? <p className="release-notes__feedback" role="alert">正文显示失败，请重新选择此版本。</p> : <iframe key={`${detail.source}:${detail.note.id}`} className="release-notes__frame" title={`${detail.note.title} 正文`} sandbox="" referrerPolicy="no-referrer" srcDoc={html}
              onLoad={() => { if (visible.current) void markRead(detail) }} onError={() => setFrameError(true)} />}
          </> : !detailError ? <p className="release-notes__empty">{loading ? '正在加载…' : '选择一个版本查看更新内容'}</p> : null}
        </section>
      </div>
    </AppPopover> : null}
  </>
}
