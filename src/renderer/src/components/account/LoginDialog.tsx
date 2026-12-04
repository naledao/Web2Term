import { useState } from 'react'
import type { JSX, RefObject } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import BackendLoginForm from '../BackendLoginForm'

function CloseIcon(): JSX.Element {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
}

export default function LoginDialog({ container, backendUrl, initialEmail, returnFocus, onClose, onOpenSettings }: {
  container: RefObject<HTMLDivElement | null>
  backendUrl: string
  initialEmail?: string
  returnFocus(): HTMLElement | null
  onClose(): void
  onOpenSettings(section: 'account' | 'proxy'): void
}): JSX.Element {
  const [pending, setPending] = useState(false)
  const [step, setStep] = useState<'email' | 'code'>('email')
  return <Dialog.Root open onOpenChange={(open, details) => {
    if (open) return
    if (pending) details.cancel()
    else onClose()
  }}>
    <Dialog.Portal container={container}>
      <Dialog.Backdrop className="account-dialog__backdrop" />
      <Dialog.Popup className="account-dialog" initialFocus={!backendUrl} finalFocus={returnFocus}>
        <div className="account-dialog__heading">
          <Dialog.Title>{step === 'email' ? '登录 Web2Term' : '输入验证码'}</Dialog.Title>
          <Dialog.Close className="account-dialog__close" aria-label="关闭登录" disabled={pending}><CloseIcon /></Dialog.Close>
        </div>
        <BackendLoginForm backendUrl={backendUrl} initialEmail={initialEmail} open disabled={false}
          onStepChange={setStep} onBusyChange={setPending} onSignedIn={onClose} onOpenSettings={onOpenSettings} />
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}

export function LogoutDialog({ container, returnFocus, onClose }: {
  container: RefObject<HTMLDivElement | null>
  returnFocus(): HTMLElement | null
  onClose(): void
}): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const logout = async (): Promise<void> => {
    setError('')
    setBusy(true)
    try {
      await window.api.logoutBackend()
      onClose()
    } catch {
      setError('退出登录失败，请重试。')
      setBusy(false)
    }
  }
  return <Dialog.Root open onOpenChange={(open, details) => {
    if (open) return
    if (busy) details.cancel()
    else onClose()
  }}>
    <Dialog.Portal container={container}>
      <Dialog.Backdrop className="account-dialog__backdrop" />
      <Dialog.Popup className="account-dialog" finalFocus={returnFocus}>
        <div className="account-dialog__heading"><Dialog.Title>退出登录？</Dialog.Title></div>
        <Dialog.Description>将断开远程设备，并停止同步说明。本机的对话、说明和设置会保留。</Dialog.Description>
        {error ? <p role="alert" className="account-login__error">{error}</p> : null}
        <div className="account-login__actions">
          <Dialog.Close disabled={busy}>取消</Dialog.Close>
          <button type="button" className="account-login__danger" disabled={busy} onClick={() => void logout()}>
            {busy ? '正在退出…' : '退出登录'}
          </button>
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
