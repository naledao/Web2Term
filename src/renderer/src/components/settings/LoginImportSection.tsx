import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import { SESSION_COOKIE_NAME } from '@shared/types'
import type { EmbedState, ManagedSessionSummary, SessionImportResult } from '@shared/types'
import { DEFAULT_PLATFORM_ACCOUNT_ID, fallbackPlatformAccountId, supportsPlatformAccounts } from '@shared/platform-accounts'
import type { PlatformAccount } from '@shared/platform-accounts'
import { COOKIE_IMPORT_TASK_MESSAGE } from '@shared/operation-block'
import OperationBlockNotice from '../OperationBlockNotice'
import SettingsIcon from './SettingsIcon'
import SettingsRow, { SettingsGroup, useSettingsActivity } from './SettingsRow'
import type { SectionProps } from './SettingsRow'

const platforms = { chatgpt: 'ChatGPT', gemini: 'Gemini', aistudio: 'Google AI Studio' } as const
type Platform = keyof typeof platforms

export default function LoginImportSection({ report, session }: {
  report: SectionProps['report']; session?: ManagedSessionSummary
}): JSX.Element {
  const [platform, setPlatform] = useState<Platform>('chatgpt')
  const [cookieName, setCookieName] = useState(SESSION_COOKIE_NAME)
  const [drafts, setDrafts] = useState<Record<Platform, string>>({ chatgpt: '', gemini: '', aistudio: '' })
  const [results, setResults] = useState<Partial<Record<Platform, SessionImportResult>>>({})
  const [preview, setPreview] = useState<SessionImportResult | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [ownerLabel, setOwnerLabel] = useState('当前会话账号')
  const [fallbackTarget, setFallbackTarget] = useState<{ platform: Platform; label: string | null } | null>(null)
  const currentPlatform = session?.platformId === platform
  const taskRunning = currentPlatform && session.taskRunning
  const target = fallbackTarget?.platform === platform ? fallbackTarget : null
  const submitBlocked = busy || taskRunning || !drafts[platform].trim() || (!currentPlatform && !target?.label)
  const chatGptDraft = drafts.chatgpt
  const chatGptResult = results.chatgpt
  useSettingsActivity(report, Object.values(drafts).some(value => value.length > 0) || cookieName !== SESSION_COOKIE_NAME, busy)

  useEffect(() => {
    if (platform !== 'chatgpt' || !chatGptDraft.trim() || busy || chatGptResult) { setPreview(null); return }
    let current = true
    const timer = window.setTimeout(() => {
      void window.api.previewSessionImport({ name: cookieName, value: chatGptDraft })
        .then(result => { if (current) setPreview(result) }, () => { if (current) setPreview(null) })
    }, 250)
    return () => { current = false; window.clearTimeout(timer) }
  }, [platform, chatGptDraft, cookieName, busy, chatGptResult])

  useEffect(() => {
    if (!currentPlatform || !supportsPlatformAccounts(platform)) return
    let revision = 0
    const apply = async (state: EmbedState): Promise<void> => {
      const current = ++revision
      const id = state.accountIds?.[platform] ?? DEFAULT_PLATFORM_ACCOUNT_ID
      if (id === DEFAULT_PLATFORM_ACCOUNT_ID) { setOwnerLabel('当前会话 · 默认账号'); return }
      try {
        const accounts = await window.api.listPlatformAccounts(platform)
        if (revision === current) setOwnerLabel(accounts.find(account => account.id === id)?.label ?? '当前会话账号')
      } catch { if (revision === current) setOwnerLabel('当前会话账号') }
    }
    const off = window.api.onEmbedState(state => { void apply(state) })
    void window.api.getEmbedState().then(state => { if (!revision) void apply(state) }, () => {})
    return () => { revision++; off() }
  }, [currentPlatform, platform, session?.id])

  useEffect(() => {
    if (currentPlatform) { setFallbackTarget(null); return }
    const apply = (list: PlatformAccount[]): void => {
      const id = fallbackPlatformAccountId(list)
      const account = list.find(item => item.id === id && !item.cleanupPending)
      setFallbackTarget({ platform, label: account?.label ?? null })
    }
    // A deletion broadcast supersedes a list query that is still in flight.
    let awaitingList = true
    const off = window.api.onPlatformAccountsChanged((id, list) => {
      if (id !== platform) return
      awaitingList = false
      apply(list)
    })
    void window.api.listPlatformAccounts(platform).then(list => {
      if (awaitingList) apply(list)
    }, () => { if (awaitingList) setFallbackTarget({ platform, label: null }) })
    return () => { awaitingList = false; off() }
  }, [currentPlatform, platform])

  const submit = async (): Promise<void> => {
    if (submitBlocked) return
    setBusy(true)
    setPreview(null)
    try {
      const result = platform === 'chatgpt' ? await window.api.importSession(platform, { name: cookieName, value: drafts[platform] })
        : await window.api.importCookieSet(platform, drafts[platform])
      setResults(previous => ({ ...previous, [platform]: result }))
      if (result.ok) setDrafts(previous => ({ ...previous, [platform]: '' }))
      if (result.ok && platform === 'chatgpt') setCookieName(SESSION_COOKIE_NAME)
    } catch {
      setResults(previous => ({ ...previous, [platform]: { ok: false, signedIn: false, message: '导入未完成，请重试。' } }))
    } finally { setBusy(false); setRevealed(false) }
  }

  const message = preview ?? results[platform]
  return <>
    <SettingsGroup title="导入目标">
      <SettingsRow title="模型平台" target="import-platform" htmlFor="settings-import-platform">
        <select id="settings-import-platform" value={platform} disabled={busy} onChange={event => {
          setPlatform(event.target.value as Platform)
          setPreview(null)
          setRevealed(false)
          setOwnerLabel('当前会话账号')
        }}>
          {(Object.keys(platforms) as Platform[]).map(id => <option key={id} value={id}>{platforms[id]}</option>)}
        </select>
      </SettingsRow>
      <SettingsRow title="目标账号" description={currentPlatform ? ownerLabel : !target ? '正在确认目标账号…'
        : target.label ? `${platforms[platform]} · ${target.label}。` : '无法确认可用账号，请重新选择平台。'} />
    </SettingsGroup>
    <SettingsGroup title="登录凭据">
      <form className="preferences-import preferences-form" data-settings-target="cookie" tabIndex={-1} onSubmit={event => { event.preventDefault(); void submit() }}>
        <p className="preferences-warning"><SettingsIcon name="warning" />Cookie 等同于登录凭据，请勿粘贴他人提供的内容，也不要发给别人。</p>
        <label htmlFor="settings-cookie-value">{platforms[platform]} Cookie</label>
        <textarea id="settings-cookie-value" className={revealed ? undefined : 'preferences-import__masked'} rows={4}
          autoComplete="off" spellCheck={false} disabled={busy} value={drafts[platform]}
          placeholder={platform === 'chatgpt' ? '粘贴会话 Cookie 或完整 Cookie 请求头' : '粘贴完整 Cookie 请求头'}
          onChange={event => {
            setDrafts({ ...drafts, [platform]: event.target.value })
            setPreview(null)
            setResults(previous => ({ ...previous, [platform]: undefined }))
          }} />
        {platform === 'chatgpt' ? <details className="preferences-details preferences-details--inline">
          <summary>Cookie 名称 · 高级</summary>
          <div className="preferences-details__body">
            <label htmlFor="settings-cookie-name">Cookie 名称</label>
            <input id="settings-cookie-name" type="text" spellCheck={false} value={cookieName} disabled={busy}
              onChange={event => {
                setCookieName(event.target.value)
                setPreview(null)
                setResults(previous => ({ ...previous, chatgpt: undefined }))
              }} />
          </div>
        </details> : null}
        <OperationBlockNotice placement="settings" notice={taskRunning ? {
          content: { message: COOKIE_IMPORT_TASK_MESSAGE, action: null }
        } : null} />
        {currentPlatform && !taskRunning ? <p className="preferences-description">导入后会重新加载当前平台的网页。</p> : null}
        {message ? <p role="status" className={message.ok ? 'preferences-description' : 'preferences-error'}>{message.message}</p> : null}
        <div className="preferences-actions">
          <button type="button" aria-pressed={revealed} disabled={busy} onClick={() => setRevealed(!revealed)}>{revealed ? '隐藏内容' : '显示内容'}</button>
          <button type="submit" className="preferences-primary" disabled={submitBlocked}>
            {busy ? '正在导入…' : currentPlatform ? '导入并重新加载' : '导入 Cookie'}
          </button>
        </div>
      </form>
    </SettingsGroup>
  </>
}
