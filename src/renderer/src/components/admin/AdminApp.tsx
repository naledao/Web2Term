import { defaultPalette } from '@shared/mac-appearance'
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { AdminAccount } from '../../../../shared/admin'
import type { MacWindowAppearance } from '@shared/mac-appearance'
import MacIcon from '../MacIcon'
import Web2termWordmark from '../Web2termWordmark'
import AdminFeedback from './AdminFeedback'
import type { FeedbackPreset } from './AdminFeedback'
import AdminMachines from './AdminMachines'
import AdminOnlineMachines from './AdminOnlineMachines'
import AdminDeepSeekModel from './AdminDeepSeekModel'
import AdminOverview from './AdminOverview'
import type { AdminJump } from './AdminOverview'
import AdminReleaseNotes from './AdminReleaseNotes'
import type { ReleaseNotesPreset } from './AdminReleaseNotes'
import AdminUsers from './AdminUsers'
import type { UsersPreset } from './AdminUsers'
import '../../assets/workspace-brand.css'
import './AdminApp.css'
import './AdminMac.css'

const SECTIONS = [
  { id: 'overview', label: '概览', icon: 'LayoutTemplate' },
  { id: 'feedback', label: '反馈管理', icon: 'MessageSquare' },
  { id: 'release-notes', label: '更新说明', icon: 'FileText' },
  { id: 'users', label: '用户', icon: 'UserRound' },
  { id: 'machines', label: '机器', icon: 'Monitor' },
  { id: 'online-machines', label: '在线统计', icon: 'Activity' },
  { id: 'deepseek-model', label: '模型配置', icon: 'Settings2' }
] as const
type Section = typeof SECTIONS[number]['id']

// Only primary list rows participate. In particular, never activate a row's publish/offline action.
function navigateList(event: KeyboardEvent<HTMLElement>): void {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const row = event.target
  if (!(row instanceof HTMLButtonElement) || !row.matches('.admin-feedback__list li > button, .admin-version-row')) return
  const list = row.closest('ul, .admin-version-list')!
  const rows = Array.from(list.querySelectorAll<HTMLButtonElement>('li > button, .admin-version-row'))
  const index = rows.indexOf(row)
  const next = event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1
    : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : null
  if (next === null) return
  event.preventDefault()
  const target = rows[next]
  if (!target || target.disabled || target === row) return
  target.click()
  // A dirty editor can decline the navigation. Move focus only after React applies the selection.
  window.requestAnimationFrame(() => {
    if (!target.matches('[aria-current="true"], [aria-pressed="true"]') || document.activeElement !== row) return
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
}

/** Administration window shell. Sections stay mounted while hidden so unsaved edits survive switching. */
export default function AdminApp({ theme, appearance }: { theme: 'light' | 'dark'; appearance?: MacWindowAppearance }) {
  const [account, setAccount] = useState<AdminAccount | null | undefined>(undefined)
  const [section, setSection] = useState<Section>('overview')
  const [collapsed, setCollapsed] = useState(false)
  const nonce = useRef(0)
  const [feedbackPreset, setFeedbackPreset] = useState<FeedbackPreset | null>(null)
  const [notesPreset, setNotesPreset] = useState<ReleaseNotesPreset | null>(null)
  const [usersPreset, setUsersPreset] = useState<UsersPreset | null>(null)

  const jump = (target: AdminJump): void => {
    const next = ++nonce.current
    if (target.section === 'feedback') setFeedbackPreset({ status: target.status, nonce: next })
    else if (target.section === 'release-notes') setNotesPreset({ status: target.status, noteId: target.noteId, nonce: next })
    else if (target.section === 'users') setUsersPreset({ enabled: target.enabled, q: '', nonce: next })
    setSection(target.section)
  }

  useEffect(() => {
    let cancelled = false
    void window.api.getAdminAccount().then(value => { if (!cancelled) setAccount(value) }).catch(() => { if (!cancelled) setAccount(null) })
    return () => { cancelled = true }
  }, [])

  return <div className="admin" data-theme={theme} data-palette={appearance?.palette} data-large-text={appearance?.largeText || undefined}
    data-solid={(appearance?.transparency ?? (appearance?.reduceTransparency ? 0 : 100)) === 0 || undefined} data-transparency={appearance?.transparency ?? (appearance?.reduceTransparency ? 0 : 100)} style={{ '--mac-nav-alpha': `${((appearance?.transparency ?? (appearance?.reduceTransparency ? 0 : 100)) * 0.78)}%` } as CSSProperties} data-collapsed={collapsed || undefined}>
    <aside className="admin__nav" id="admin-nav" hidden={collapsed} aria-label="管理后台导航">
      <div className="admin__brand">
        {appearance ? <div className="admin__logo">
          <span className="mac-brand-tile" aria-hidden="true" />
          <span className="workspace__brand-wordmark"><Web2termWordmark key={appearance.palette} /></span>
        </div> : <strong>Web2Term</strong>}
        <span>管理后台</span>
      </div>
      <nav>{SECTIONS.map(item => <button key={item.id} type="button" className={section === item.id ? 'is-selected' : ''} title={item.label} aria-label={item.label}
        aria-current={section === item.id ? 'page' : undefined} onClick={() => setSection(item.id)}>
        {appearance && <MacIcon name={item.icon} size={17} />}<span>{item.label}</span>
      </button>)}</nav>
      <div className="admin__account">
        {account === undefined ? <span>正在读取账号…</span> : account ? <>
          {appearance && <span className="admin__avatar" aria-hidden="true" title={`${account.email}\n${account.backendUrl}`}>{account.email.slice(0, 1).toUpperCase()}</span>}
          <span className="admin__account-email" title={account.email}>{account.email}</span>
          <span className="admin__account-server" title={account.backendUrl}>{account.backendUrl}</span>
        </> : <span className="admin__account-warning">未登录，请在主窗口登录管理员账号</span>}
      </div>
    </aside>
    <main className="admin__main" onKeyDown={appearance ? navigateList : undefined}>
      {appearance && <button type="button" className="admin__toggle" aria-controls="admin-nav" aria-expanded={!collapsed}
        title={collapsed ? '显示侧边栏' : '隐藏侧边栏'} aria-label={collapsed ? '显示侧边栏' : '隐藏侧边栏'} onClick={() => setCollapsed(!collapsed)}>
        <MacIcon name="PanelLeft" size={18} />
      </button>}
      <div className="admin__section" hidden={section !== 'overview'}><AdminOverview mac={!!appearance} active={section === 'overview'} onJump={jump} /></div>
      <div className="admin__section" hidden={section !== 'feedback'}><AdminFeedback mac={!!appearance} preset={feedbackPreset} /></div>
      <div className="admin__section" hidden={section !== 'release-notes'}><AdminReleaseNotes palette={appearance?.palette ?? defaultPalette(theme)} preset={notesPreset} /></div>
      <div className="admin__section" hidden={section !== 'users'}>
        <AdminUsers mac={!!appearance} selfEmail={account?.email ?? ''} preset={usersPreset}
          onShowFeedback={email => { setFeedbackPreset({ status: null, q: email, nonce: ++nonce.current }); setSection('feedback') }} />
      </div>
      <div className="admin__section" hidden={section !== 'machines'}><AdminMachines mac={!!appearance} /></div>
      <div className="admin__section" hidden={section !== 'online-machines'}><AdminOnlineMachines active={section === 'online-machines'} /></div>
      <div className="admin__section" hidden={section !== 'deepseek-model'}><AdminDeepSeekModel /></div>
    </main>
  </div>
}
