import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, JSX, KeyboardEvent, ReactNode, RefObject, SetStateAction } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import type { AppSettings, BackendAuthState, ManagedSessionSummary } from '@shared/types'
import brandIcon from '../../assets/brand-icon.png'
import AccountSection from './AccountSection'
import ArchivedSessionsSection from './ArchivedSessionsSection'
import GeneralSection from './GeneralSection'
import LoginImportSection from './LoginImportSection'
import ProxySection from './ProxySection'
import UpdatesSection from './UpdatesSection'
import Web2termDevicesSettings from '../Web2termDevicesSettings'
import QqMailSettings from '../QqMailSettings'
import SettingsIcon from './SettingsIcon'
import { searchSettings } from './settings-search'
import { useUpdateDraft } from '../../update-drafts'
import type { SettingsSearchResult } from './settings-search'
import type { SettingsActivity, SettingsSave, SettingsSection } from './SettingsRow'
import './SettingsDialog.css'

const groups = [
  { title: '偏好', sections: [
    { id: 'general', label: '通用', description: '管理界面外观、对话默认值和启动行为。' },
    { id: 'archived', label: '已归档对话', description: '管理已归档的对话，可取消归档或彻底删除本地数据。' },
    { id: 'account', label: '账号与同步', description: '管理 Web2Term 登录状态和服务连接。' }
  ] },
  { title: '连接与通知', sections: [
    { id: 'devices', label: '远程设备', description: '查看和管理同一 Web2Term 账号下的设备。' },
    { id: 'proxy', label: '网络代理', description: '为模型网页、Web2Term 服务、SSH 和更新下载分别设置代理。' },
    { id: 'loginImport', label: '网页登录导入', description: '网页登录受限时，可为指定平台导入已有登录状态。' },
    { id: 'mail', label: '邮件通知', description: '设置任务通知的收件地址，以及用于发送通知的 QQ 邮箱。' }
  ] },
  { title: '支持', sections: [
    { id: 'updates', label: '更新与诊断', description: '检查应用版本，查看更新说明，或导出诊断日志。' }
  ] }
] as const
const sections = groups.flatMap(group => [...group.sections])
const emptyActivity: SettingsActivity = { dirty: false, busy: false }

export function unsavedSections(activity: Partial<Record<SettingsSection, SettingsActivity>>) {
  return sections.filter(section => activity[section.id]?.dirty).map(section => section.label)
}

export default function SettingsDialog({ container, returnFocus, section, onSelect, onClose, settings, loadError, onRetry,
  save, transparencyPreview, setTransparencyPreview, backgroundNotice, auth, authError, onRetryAuth, onLogin, onLogout, sessions, activeSession, version, canDownloadPortableZip, onOpenNotes, onArchivedPurged, children }: {
  container: RefObject<HTMLDivElement | null>
  returnFocus(): HTMLElement | null
  section: SettingsSection
  onSelect(section: SettingsSection): void
  onClose(): void
  settings: AppSettings | null
  loadError: string
  onRetry(): void
  save: SettingsSave
  transparencyPreview: number | null
  setTransparencyPreview: Dispatch<SetStateAction<number | null>>
  backgroundNotice?: ReactNode
  auth: BackendAuthState | null
  authError: string
  onRetryAuth(): void
  onLogin(trigger: HTMLElement): void
  onLogout(trigger: HTMLElement): void
  sessions: ManagedSessionSummary[]
  activeSession?: ManagedSessionSummary
  version: string
  canDownloadPortableZip: boolean
  onOpenNotes(): void
  onArchivedPurged(id: string): void
  children?: ReactNode
}): JSX.Element {
  const tabs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({})
  const search = useRef<HTMLInputElement>(null)
  const compactNav = useRef<HTMLSelectElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [destination, setDestination] = useState<Pick<SettingsSearchResult, 'section' | 'target'> | null>(null)
  const [visited, setVisited] = useState(() => new Set<SettingsSection>([section]))
  const [activity, setActivity] = useState<Partial<Record<SettingsSection, SettingsActivity>>>({})
  const [confirmAction, setConfirmAction] = useState<{ after?: () => void } | null>(null)
  const busy = Object.values(activity).some(state => state.busy)
  const dirtyPages = unsavedSections(activity)
  useUpdateDraft(dirtyPages.length > 0)
  const ready = !!settings && !loadError
  const searching = !!query.trim()
  const macAppearance = !!settings?.macAppearance
  const results = useMemo(() => searchSettings(query, sections, canDownloadPortableZip, macAppearance), [query, canDownloadPortableZip, macAppearance])
  const reporters = useMemo(() => Object.fromEntries(sections.map(({ id }) => [id, (next: SettingsActivity) => {
    setActivity(previous => {
      const before = previous[id] ?? emptyActivity
      return before.dirty === next.dirty && before.busy === next.busy ? previous : { ...previous, [id]: next }
    })
  }])) as Record<SettingsSection, (next: SettingsActivity) => void>, [])

  useEffect(() => {
    setVisited(previous => previous.has(section) ? previous : new Set([...previous, section]))
  }, [section])

  useLayoutEffect(() => {
    if (!body.current) return
    const panel = body.current.querySelector<HTMLElement>(`#preferences-panel-${section}`)
    const target = !searching && ready && destination?.section === section
      ? panel?.querySelector<HTMLElement>(`[data-settings-target="${CSS.escape(destination.target)}"]`)
      : null
    if (!target) {
      body.current.scrollTop = 0
      if (destination?.section === section && !searching) panel?.focus({ preventScroll: true })
      return
    }
    const focus = target instanceof HTMLDetailsElement ? target.querySelector('summary') : target
    if (target instanceof HTMLDetailsElement) target.open = true
    target.setAttribute('data-settings-highlight', '')
    focus?.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest' })
    return () => target.removeAttribute('data-settings-highlight')
  }, [destination, query, ready, section, searching])

  const select = (id: SettingsSection, target?: string): void => {
    setQuery('')
    setDestination(target ? { section: id, target } : null)
    onSelect(id)
  }

  const clearSearch = (): void => {
    setQuery('')
    search.current?.focus()
  }

  const requestClose = (after?: () => void): void => {
    if (busy) return
    if (dirtyPages.length) setConfirmAction({ after })
    else { onClose(); after?.() }
  }

  const selectWithKeyboard = (event: KeyboardEvent<HTMLButtonElement>, current: SettingsSection): void => {
    if (busy) return
    const index = sections.findIndex(item => item.id === current)
    let next: number
    switch (event.key) {
      case 'ArrowUp': next = (index + sections.length - 1) % sections.length; break
      case 'ArrowDown': next = (index + 1) % sections.length; break
      case 'Home': next = 0; break
      case 'End': next = sections.length - 1; break
      default: return
    }
    event.preventDefault()
    select(sections[next].id)
    tabs.current[sections[next].id]?.focus()
  }

  const renderSection = (id: SettingsSection): JSX.Element | null => {
    if (!settings) return null
    const props = { settings, save, report: reporters[id] }
    switch (id) {
      case 'account': return <AccountSection {...props} auth={auth} authError={authError}
        onRetryAuth={onRetryAuth} onLogin={onLogin} onLogout={onLogout} />
      case 'general': return <GeneralSection {...props} transparencyPreview={transparencyPreview} setTransparencyPreview={setTransparencyPreview} />
      case 'archived': return <ArchivedSessionsSection active={section === id && !searching && !loadError}
        container={container} report={reporters.archived} onPurged={onArchivedPurged} />
      case 'devices': return <Web2termDevicesSettings auth={auth} authError={authError} active={section === id && !searching && !loadError}
        onRetryAuth={onRetryAuth} onLogin={onLogin} report={reporters.devices} menuContainer={popup} />
      case 'proxy': return <ProxySection {...props} taskRunning={sessions.some(session => session.taskRunning)} />
      case 'loginImport': return <LoginImportSection report={reporters.loginImport} session={activeSession} />
      case 'mail': return <QqMailSettings report={reporters.mail} />
      case 'updates': return <UpdatesSection mac={macAppearance} version={version} report={reporters.updates} canDownloadPortableZip={canDownloadPortableZip}
        onOpenNotes={() => requestClose(onOpenNotes)} onOpenProxy={() => select('proxy', 'proxy-updateProxy')} />
    }
  }

  return <Dialog.Root open onOpenChange={(next, details) => {
    if (next) return
    if (query && details.reason === 'escape-key') {
      details.cancel()
      clearSearch()
      return
    }
    if (busy || dirtyPages.length) details.cancel()
    requestClose()
  }}>
    <Dialog.Portal container={container}>
      <Dialog.Backdrop className="preferences-backdrop" />
      <Dialog.Popup ref={popup} className="preferences-dialog" finalFocus={returnFocus}
        initialFocus={() => tabs.current[section]?.offsetParent ? tabs.current[section] : compactNav.current}>
        <div className="preferences-dialog__header">
          <Dialog.Title><img src={brandIcon} alt="" />设置</Dialog.Title>
          <div className="preferences-toolbar-actions">
            <div className="preferences-search" role="search" aria-label="搜索设置">
              <SettingsIcon name="search" />
              <input type="search" ref={search} aria-label="搜索设置" aria-controls="preferences-search-results"
                placeholder="搜索设置，例如 SSH、邮件" value={query} onChange={event => {
                  setDestination(null)
                  setQuery(event.target.value)
                }} onKeyDown={event => {
                  const first = results[0]
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing && first && ready && !busy) {
                    event.preventDefault()
                    select(first.section, first.target)
                  }
                }} />
              {query ? <button type="button" className="preferences-icon-button" aria-label="清空搜索" onClick={clearSearch}>
                <SettingsIcon name="close" />
              </button> : null}
            </div>
            <button type="button" className="preferences-icon-button" aria-label="关闭设置" disabled={busy} onClick={() => requestClose()}>
              <SettingsIcon name="close" />
            </button>
          </div>
        </div>
        {backgroundNotice}
        <div className="preferences-dialog__layout">
          <div className="preferences-navigation" role="tablist" aria-orientation="vertical" aria-label="设置页面">
            {groups.map(group => <div className="preferences-navigation__group" key={group.title} role="presentation">
              <p aria-hidden="true">{group.title}</p>
              {group.sections.map(item => <button key={item.id} type="button" role="tab" id={`preferences-tab-${item.id}`}
                ref={element => { tabs.current[item.id] = element }} aria-selected={!searching && section === item.id} aria-controls={`preferences-panel-${item.id}`}
                tabIndex={section === item.id ? 0 : -1} aria-disabled={busy ? true : undefined}
                onKeyDown={event => selectWithKeyboard(event, item.id)} onClick={() => { if (!busy) select(item.id) }}>
                <SettingsIcon name={item.id} /><span>{item.label}</span>
                {activity[item.id]?.dirty ? <span className="preferences-dirty">未保存</span> : null}
              </button>)}
            </div>)}
          </div>
          <label className="preferences-compact-navigation">设置分类
            <select id="preferences-compact-nav" ref={compactNav} value={section} disabled={busy}
              onChange={event => select(event.target.value as SettingsSection)}>
              {sections.map(item => <option key={item.id} value={item.id}>
                {item.label}{activity[item.id]?.dirty ? '（未保存）' : ''}
              </option>)}
            </select>
          </label>
          <div ref={body} className="preferences-dialog__body">
            <section id="preferences-search-results" className="preferences-panel" aria-labelledby="preferences-search-title" hidden={!searching}>
              <header className="preferences-page-heading">
                <h2 id="preferences-search-title">搜索结果</h2>
                <p className="preferences-description" role="status">
                  {results.length ? `找到 ${results.length} 项设置。` : '没有找到匹配的设置。试试「主题」「SSH」或「日志」。'}
                </p>
              </header>
              {results.length ? <ul className="preferences-search-results">
                {results.map(result => <li key={`${result.section}-${result.target}`}>
                  <button type="button" disabled={!ready || busy} onClick={() => select(result.section, result.target)}>
                    <span><strong>{result.title}</strong><span className="preferences-description">
                      {sections.find(item => item.id === result.section)?.label}
                    </span></span>
                    <SettingsIcon name="next" />
                  </button>
                </li>)}
              </ul> : null}
              {!ready ? loadError ? <div className="preferences-load-error" role="alert">
                <p>{loadError}</p><button type="button" onClick={onRetry}>重试</button>
              </div> : <p className="preferences-description" role="status">正在读取设置…</p> : null}
            </section>
            {sections.map(item => <section key={item.id} id={`preferences-panel-${item.id}`} role="tabpanel"
              className="preferences-panel" aria-label={item.label} tabIndex={0} hidden={searching || section !== item.id}>
              {(section === item.id || visited.has(item.id)) && settings ? <div hidden={!!loadError}>
                <header className="preferences-page-heading"><h2>{item.label}</h2>
                  <p className="preferences-description">{item.description}</p>
                </header>
                {renderSection(item.id)}
              </div> : null}
              {section === item.id && (!settings || loadError) ? loadError
                ? <div className="preferences-load-error" role="alert"><p>{loadError}</p><button type="button" onClick={onRetry}>重试</button></div>
                : <p className="preferences-description" role="status">正在读取设置…</p> : null}
            </section>)}
          </div>
        </div>
        <Dialog.Root open={confirmAction !== null} onOpenChange={open => { if (!open) setConfirmAction(null) }}>
          <Dialog.Portal container={container}>
            <Dialog.Backdrop className="account-dialog__backdrop" />
            <Dialog.Popup className="account-dialog">
              <div className="account-dialog__heading"><Dialog.Title>有未保存的更改</Dialog.Title></div>
              <Dialog.Description>{dirtyPages.join('、')}。</Dialog.Description>
              <div className="account-login__actions">
                <Dialog.Close>继续编辑</Dialog.Close>
                <button className="account-login__danger" type="button" onClick={() => {
                  const after = confirmAction?.after
                  onClose()
                  after?.()
                }}>放弃并关闭</button>
              </div>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
        {children}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
