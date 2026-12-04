import { useRef, useState } from 'react'
import type { JSX } from 'react'
import { DEFAULT_BACKEND_URL, normalizeBackendUrl } from '@shared/backend-url'
import type { BackendAuthState } from '@shared/types'
import SettingsRow, { SettingsGroup, settingsError, useSettingsActivity } from './SettingsRow'
import type { SectionProps } from './SettingsRow'

interface ServerDraft { official: boolean; url: string }

export default function AccountSection({ settings, save, report, auth, authError, onRetryAuth, onLogin, onLogout }: SectionProps & {
  auth: BackendAuthState | null; authError: string; onRetryAuth(): void; onLogin(trigger: HTMLElement): void; onLogout(trigger: HTMLElement): void
}): JSX.Element {
  const [draft, setDraft] = useState<ServerDraft | null>(null)
  const [serverOpen, setServerOpen] = useState(!settings.forceDefaultBackendUrl)
  const [confirm, setConfirm] = useState<ServerDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const address = useRef<HTMLInputElement>(null)
  const stored = { official: settings.forceDefaultBackendUrl, url: settings.backendUrl }
  const view = draft ?? stored
  const dirty = view.official !== stored.official || (!view.official && view.url !== stored.url)
  useSettingsActivity(report, dirty, busy)

  const persist = async (value: ServerDraft): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await save({ forceDefaultBackendUrl: value.official, backendUrl: value.url })
      setDraft(null)
      setConfirm(null)
      setNotice('已保存')
    } catch (failure) {
      setConfirm(null)
      setError(settingsError(failure, '服务器设置保存失败，请重试。'))
      requestAnimationFrame(() => address.current?.focus())
    } finally { setBusy(false) }
  }

  const requestSave = (): void => {
    if (!dirty || busy) return
    try {
      const url = view.official ? DEFAULT_BACKEND_URL : normalizeBackendUrl(view.url)
      const value = { official: view.official, url }
      if (url !== stored.url && auth?.status === 'signed-in') setConfirm(value)
      else void persist(value)
    } catch (failure) {
      setError(settingsError(failure, '请检查服务器地址。'))
      address.current?.focus()
    }
  }

  const change = (value: ServerDraft): void => { setDraft(value); setConfirm(null); setError(''); setNotice('') }
  const signedIn = auth?.status === 'signed-in'
  const accountHelp = signedIn && auth.user
    ? <>{auth.user.nickname && auth.user.nickname !== auth.user.email ? <strong>{auth.user.nickname} · </strong> : null}{auth.user.email}</>
    : authError || (auth?.status === 'expired' ? auth.user?.email : '登录后可连接远程设备、同步补充说明和提交反馈。')
  return <>
    <SettingsGroup title="Web2Term 账号">
      <SettingsRow title="登录状态" target="account" description={accountHelp}>
        {!authError ? <span className="preferences-description">
          {signedIn ? '已登录' : auth?.status === 'expired' ? '登录已过期' : auth ? '未登录' : '正在读取登录状态…'}
        </span> : null}
        {authError ? <button type="button" disabled={busy} onClick={onRetryAuth}>重试</button> : signedIn
          ? <button type="button" disabled={busy} className="preferences-danger" onClick={event => onLogout(event.currentTarget)}>退出登录</button>
          : auth ? <button type="button" disabled={busy} className="preferences-primary" onClick={event => onLogin(event.currentTarget)}>{auth.status === 'expired' ? '重新登录' : '登录 Web2Term'}</button> : null}
      </SettingsRow>
      {signedIn && auth.expiresAt ? <details className="preferences-details">
        <summary>账号详情</summary>
        <div className="preferences-details__body"><p className="preferences-description">
          登录有效期至 {new Date(auth.expiresAt).toLocaleString('zh-CN', { hour12: false })}。
        </p></div>
      </details> : null}
      <SettingsRow title="本机与 SSH 终端" description="使用这两种终端无需登录。" />
    </SettingsGroup>
    <details className="preferences-details" data-settings-target="server" open={serverOpen} onToggle={event => setServerOpen(event.currentTarget.open)}>
      <summary>服务器 · 高级</summary>
      <fieldset className="preferences-server" disabled={busy}>
        <legend className="preferences-sr-only">Web2Term 服务器</legend>
        <label><input type="radio" name="backend-mode" checked={view.official} onChange={() => change({ ...view, official: true })} /> Web2Term 官方服务器（推荐）</label>
        <code>{DEFAULT_BACKEND_URL}</code>
        <label><input type="radio" name="backend-mode" checked={!view.official} onChange={() => change({ ...view, official: false })} /> 自定义服务器</label>
        {!view.official ? <label htmlFor="settings-backend-url">服务器地址
          <input ref={address} id="settings-backend-url" type="text" spellCheck={false} placeholder="https://"
            value={view.url} aria-invalid={!!error} onChange={event => change({ official: false, url: event.target.value })} />
        </label> : null}
        <p className="preferences-description">更换服务器会退出当前账号，并断开远程设备。</p>
        {!view.official && !view.url.trim() ? <p className="preferences-warning">清空地址后，无法登录、查看设备和读取更新说明。</p> : null}
        {error ? <p className="preferences-error" role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
        {confirm ? <div className="preferences-warning">
          <p>更换服务器并退出当前账号？远程设备将断开。</p>
          <div className="preferences-actions">
            <button type="button" onClick={() => setConfirm(null)}>继续编辑</button>
            <button type="button" className="preferences-primary" onClick={() => void persist(confirm)}>确认更换</button>
          </div>
        </div> : <div className="preferences-actions">
          <button type="button" disabled={!dirty || busy} onClick={() => { setDraft(null); setError(''); setNotice('') }}>还原</button>
          <button type="button" className="preferences-primary" disabled={!dirty || busy} onClick={requestSave}>{busy ? '保存中…' : '保存服务器'}</button>
        </div>}
      </fieldset>
    </details>
  </>
}
