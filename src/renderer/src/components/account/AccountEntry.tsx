import { useState } from 'react'
import type { JSX, RefObject } from 'react'
import { Menu } from '@base-ui/react/menu'
import type { BackendAuthState, BackendUser } from '@shared/types'
import './AccountEntry.css'

export function accountEntryStatus(auth: BackendAuthState | null, error: string) {
  return error ? 'error' : auth?.status ?? 'loading'
}

function Avatar({ user }: { user: BackendUser }): JSX.Element {
  const [failed, setFailed] = useState(false)
  const initials = [...(user.nickname.trim() || user.email)][0]?.toUpperCase() ?? '?'
  return <span className="workspace-account__avatar" aria-hidden="true">
    {!failed && user.avatarUrl && /^https?:\/\//i.test(user.avatarUrl)
      ? <img src={user.avatarUrl} alt="" onError={() => setFailed(true)} />
      : initials}
  </span>
}

export default function AccountEntry({ auth, error, menuOpen, container, onMenuChange, onRetry, onLogin, onSettings, onAccount, onDevices, onAdmin, onLogout }: {
  auth: BackendAuthState | null
  error: string
  menuOpen: boolean
  container: RefObject<HTMLDivElement | null>
  onMenuChange(open: boolean): void
  onRetry(): void
  onLogin(trigger: HTMLElement): void
  onSettings(trigger: HTMLElement): void
  onAccount(): void
  onDevices(): void
  onAdmin?: () => void
  onLogout(): void
}): JSX.Element {
  const status = accountEntryStatus(auth, error)
  const user = auth?.user
  const showName = !!user && user.nickname.trim() && user.nickname !== user.email
  const loginLabel = status === 'expired' ? '重新登录' : '登录 Web2Term'
  return <section className="workspace-account" aria-label="Web2Term 账号与设置">
    <div className="workspace-account__row">
      {status === 'loading' ? <div className="workspace-account__loading" role="status" aria-label="正在读取登录状态" /> :
        status === 'signed-in' && user ? <Menu.Root open={menuOpen} onOpenChange={onMenuChange}>
          <Menu.Trigger className="workspace-account__identity" id="workspace-account-trigger"
            aria-label={`Web2Term 账号 ${user.email}`} title={user.email}>
            <Avatar key={user.avatarUrl ?? user.publicId} user={user} />
            <span className="workspace-account__identity-text">
              {showName ? <strong>{user.nickname}</strong> : null}<span>{user.email}</span>
            </span>
          </Menu.Trigger>
          <Menu.Portal container={container}>
            <Menu.Positioner side="top" align="start" sideOffset={6} className="workspace-account__positioner">
              <Menu.Popup className="workspace-account__menu">
                <div className="workspace-account__menu-title">
                  {showName ? <strong>{user.nickname}</strong> : null}<span>{user.email}</span>
                </div>
                <Menu.Item className="workspace-account__menu-item" onClick={onAccount}>账号与同步</Menu.Item>
                <Menu.Item className="workspace-account__menu-item" onClick={onDevices}>远程设备</Menu.Item>
                {onAdmin ? <Menu.Item className="workspace-account__menu-item" onClick={onAdmin}>管理后台</Menu.Item> : null}
                <Menu.Separator className="workspace-account__separator" />
                <Menu.Item className="workspace-account__menu-item workspace-account__menu-item--danger" onClick={onLogout}>退出登录</Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root> : status === 'error'
          ? <button className="workspace-account__retry" type="button" onClick={onRetry} title={error} aria-label="重新读取 Web2Term 登录状态">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 10a7 7 0 1 0-1 7M19 4v6h-6" /></svg><span>重试</span>
          </button>
          : <button type="button" id="workspace-account-trigger" className="workspace-account__sign-in"
            title={loginLabel} aria-label={loginLabel} onClick={event => onLogin(event.currentTarget)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5m-3-12 4 4-4 4m4-4H3" /></svg><span>{loginLabel}</span>
          </button>}
      <button type="button" id="workspace-settings-trigger" className="workspace-account__settings"
        title="设置" aria-label="设置" onClick={event => onSettings(event.currentTarget)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M10 3h4l.7 2.7 2 .9 2.5-.9 2 3.5-2 1.9v2l2 1.8-2 3.5-2.6-.8-1.9 1-.7 2.5h-4l-.7-2.6-2-.9-2.5.8-2-3.5 2-1.8v-2l-2-1.9 2-3.5 2.6.9 1.9-1L10 3Z" /><circle cx="12" cy="12" r="3" />
        </svg>
      </button>
    </div>
    {status === 'signed-out' || status === 'expired' || status === 'error' ? <p className="workspace-account__description" title={user?.email}>
      {status === 'expired' ? `登录已过期${user ? ` · ${user.email}` : ''}` : status === 'error' ? error : '连接远程设备、同步补充说明'}
    </p> : null}
  </section>
}
