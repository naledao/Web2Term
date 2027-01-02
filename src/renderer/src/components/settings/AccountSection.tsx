import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, JSX } from 'react'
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
  const [nicknameDraft, setNicknameDraft] = useState('')
  const [profileBusy, setProfileBusy] = useState(false)
  const [avatarProgress, setAvatarProgress] = useState<{ percent: number; phase: 'uploading' | 'processing' } | null>(null)
  const [profileError, setProfileError] = useState('')
  const [profileNotice, setProfileNotice] = useState('')
  const [avatarFailed, setAvatarFailed] = useState(false)
  const address = useRef<HTMLInputElement>(null)
  const avatarInput = useRef<HTMLInputElement>(null)
  const stored = { official: settings.forceDefaultBackendUrl, url: settings.backendUrl }
  const view = draft ?? stored
  const dirty = view.official !== stored.official || (!view.official && view.url !== stored.url)
  useSettingsActivity(report, dirty, busy || profileBusy)

  const currentUser = auth?.status === 'signed-in' ? auth.user : null
  const currentNickname = currentUser?.nickname ?? ''
  const currentAvatarUrl = currentUser?.avatarUrl ?? null

  useEffect(() => {
    setNicknameDraft(currentNickname)
    setProfileError('')
    setProfileNotice('')
  }, [currentUser?.publicId, currentNickname])

  useEffect(() => {
    setAvatarFailed(false)
  }, [currentAvatarUrl])

  const saveNickname = async (): Promise<void> => {
    if (!currentUser || profileBusy) return
    const trimmed = nicknameDraft.trim()
    if (!trimmed || [...trimmed].length > 32) {
      setProfileError('昵称需为 1～32 个字符。')
      return
    }
    setProfileBusy(true)
    setProfileError('')
    setProfileNotice('')
    try {
      const result = await window.api.updateBackendProfile({ nickname: trimmed })
      if (!result.ok) setProfileError(result.message)
      else setProfileNotice('昵称已更新')
    } catch {
      setProfileError('保存昵称失败，请重试。')
    } finally {
      setProfileBusy(false)
    }
  }

  const handleAvatarFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !currentUser || profileBusy) return
    if (file.size > 5 * 1024 * 1024) {
      setProfileError('头像图片不能超过 5MB。')
      return
    }
    setProfileBusy(true)
    setAvatarProgress({ percent: 0, phase: 'uploading' })
    setProfileError('')
    setProfileNotice('')
    const unsubscribe = window.api.onBackendAvatarUploadProgress(progress => {
      setAvatarProgress(progress)
    })
    try {
      const data = new Uint8Array(await file.arrayBuffer())
      const result = await window.api.uploadBackendAvatar({
        name: file.name || 'avatar.png',
        mimeType: file.type || 'image/png',
        data
      })
      if (!result.ok) setProfileError(result.message)
      else setProfileNotice('头像已更新')
    } catch {
      setProfileError('上传头像失败，请重试。')
    } finally {
      unsubscribe()
      setAvatarProgress(null)
      setProfileBusy(false)
    }
  }

  const clearAvatar = async (): Promise<void> => {
    if (!currentUser || profileBusy) return
    setProfileBusy(true)
    setProfileError('')
    setProfileNotice('')
    try {
      const result = await window.api.updateBackendProfile({ clearAvatar: true })
      if (!result.ok) setProfileError(result.message)
      else setProfileNotice('已移除头像')
    } catch {
      setProfileError('移除头像失败，请重试。')
    } finally {
      setProfileBusy(false)
    }
  }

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
  const avatarInitial = [...((currentUser?.nickname.trim() || currentUser?.email) ?? '?')][0]?.toUpperCase() ?? '?'
  const nicknameChanged = nicknameDraft.trim() !== currentNickname.trim()
  const accountHelp = signedIn && auth.user
    ? <>{auth.user.nickname && auth.user.nickname !== auth.user.email ? <strong>{auth.user.nickname} · </strong> : null}{auth.user.email}</>
    : authError || (auth?.status === 'expired' ? auth.user?.email : '登录后可连接远程设备、同步补充说明、提交反馈和参与交流群。')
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
      {signedIn && currentUser ? <>
        <SettingsRow title="头像" description="在交流群与账号栏中显示，支持 PNG、JPG、WebP、GIF（≤ 5MB）。">
          <input ref={avatarInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={event => void handleAvatarFile(event)} />
          <span className="preferences-account-avatar" aria-hidden="true">
            {!avatarFailed && currentAvatarUrl && /^https?:\/\//i.test(currentAvatarUrl)
              ? <img src={currentAvatarUrl} alt="" onError={() => setAvatarFailed(true)} />
              : avatarInitial}
          </span>
          <button type="button" disabled={profileBusy} onClick={() => avatarInput.current?.click()}>
            {avatarProgress
              ? `上传中 ${avatarProgress.percent}%`
              : profileBusy ? '处理中…' : '上传头像'}
          </button>
          {currentAvatarUrl ? <button type="button" disabled={profileBusy} onClick={() => void clearAvatar()}>清除</button> : null}
        </SettingsRow>
        <SettingsRow title="昵称" description="交流群中展示的显示名称（1～32 字）。">
          <input
            type="text"
            className="preferences-nickname-input"
            maxLength={32}
            disabled={profileBusy}
            value={nicknameDraft}
            placeholder="输入昵称"
            onChange={event => { setNicknameDraft(event.target.value); setProfileError(''); setProfileNotice('') }}
            onKeyDown={event => { if (event.key === 'Enter' && nicknameChanged) void saveNickname() }}
          />
          <button type="button" className="preferences-primary" disabled={profileBusy || !nicknameChanged || !nicknameDraft.trim()} onClick={() => void saveNickname()}>
            保存
          </button>
        </SettingsRow>
        {profileError ? <p className="preferences-error preferences-profile-msg" role="alert">{profileError}</p> : null}
        {profileNotice ? <p className="preferences-description preferences-profile-msg" role="status">{profileNotice}</p> : null}
      </> : null}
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
