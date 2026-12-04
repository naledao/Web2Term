import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, JSX } from 'react'
import type { BackendAuthState } from '@shared/types'
import { DEFAULT_BACKEND_URL, readBackendUrl } from '@shared/backend-url'
import './account/LoginDialog.css'

interface Props {
  backendUrl: string
  initialEmail?: string
  open: boolean
  disabled: boolean
  onCancel?(): void
  onBusyChange(busy: boolean): void
  onStepChange?(step: 'email' | 'code'): void
  onSignedIn(state: BackendAuthState): void
  onOpenSettings?(section: 'account' | 'proxy'): void
}

export default function BackendLoginForm({ backendUrl, initialEmail, open, disabled, onCancel, onBusyChange, onStepChange, onSignedIn, onOpenSettings }: Props): JSX.Element {
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [email, setEmail] = useState(initialEmail ?? '')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState<'send-code' | 'login' | null>(null)
  const [error, setError] = useState('')
  const [networkIssue, setNetworkIssue] = useState(false)
  const [logPath, setLogPath] = useState<string | null>(null)
  const [resendAt, setResendAt] = useState(0)
  const [now, setNow] = useState(Date.now)
  const emailRef = useRef<HTMLInputElement>(null)
  const codeRef = useRef<HTMLInputElement>(null)
  const alive = useRef(true)
  const requestLock = useRef(false)
  const id = useId()
  const server = readBackendUrl(backendUrl)
  const locked = disabled || busy !== null
  const resendSeconds = Math.max(0, Math.ceil((resendAt - now) / 1000))

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; onBusyChange(false) }
  }, [onBusyChange])

  useEffect(() => {
    setStep('email')
    setCode('')
    setError('')
    setLogPath(null)
    setNetworkIssue(false)
    setResendAt(0)
  }, [open, backendUrl])

  useEffect(() => {
    onStepChange?.(step)
    if (open) (step === 'code' ? codeRef : emailRef).current?.focus()
  }, [open, step, onStepChange])

  useEffect(() => {
    if (!resendAt) return
    const timer = window.setInterval(() => {
      const time = Date.now()
      setNow(time)
      if (time >= resendAt) setResendAt(0)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [resendAt])

  const begin = (value: 'send-code' | 'login'): boolean => {
    if (locked || requestLock.current || !server) return false
    requestLock.current = true
    setBusy(value)
    onBusyChange(true)
    setError('')
    setLogPath(null)
    setNetworkIssue(false)
    return true
  }

  const finish = (restoreFocus: boolean): void => {
    requestLock.current = false
    if (!alive.current) return
    setBusy(null)
    onBusyChange(false)
    if (restoreFocus) requestAnimationFrame(() => { if (alive.current) codeRef.current?.focus() })
  }

  const cooldown = (seconds: number): void => {
    const time = Date.now()
    setNow(time)
    setResendAt(time + seconds * 1000)
  }

  const sendCode = async (): Promise<void> => {
    if (resendSeconds || !begin('send-code')) return
    let sent = false
    try {
      const result = await window.api.sendBackendLoginCode({ backendUrl: server, email: email.trim() })
      if (!alive.current) return
      if (!result.ok) {
        setError(result.message)
        setLogPath(result.logPath)
        setNetworkIssue(!!result.networkIssue)
        if (result.retryAfterSeconds) cooldown(result.retryAfterSeconds)
        return
      }
      sent = true
      setEmail(email.trim())
      setCode('')
      cooldown(result.value.resendAfterSeconds)
      setStep('code')
    } catch {
      if (alive.current) setError('验证码请求失败，请重试。')
    } finally { finish(sent || step === 'code') }
  }

  const login = async (): Promise<void> => {
    if (!/^\d{6}$/u.test(code) || !begin('login')) return
    let signedIn = false
    try {
      const result = await window.api.loginBackend({ backendUrl: server, email, code })
      if (!alive.current) return
      if (!result.ok) {
        setError(result.message)
        setLogPath(result.logPath)
        setNetworkIssue(!!result.networkIssue)
        if (!result.networkIssue) setCode('')
        return
      }
      setCode('')
      signedIn = true
      onSignedIn(result.value)
    } catch {
      if (alive.current) setError('登录请求失败，请重试。')
    } finally { finish(!signedIn) }
  }

  if (!open) return <></>
  if (!server) return <div className="account-login__form">
    <p role="status">尚未设置服务器。</p>
    {onOpenSettings ? <button className="account-login__primary" type="button" onClick={() => onOpenSettings('account')}>前往设置</button> : null}
  </div>

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (step === 'email') void sendCode()
    else void login()
  }

  return <form className="account-login__form" onSubmit={submit} aria-busy={busy !== null}>
    {server !== DEFAULT_BACKEND_URL ? <p className="account-login__description">服务器：{new URL(server).host}</p> : null}
    {step === 'email' ? <>
      <p className="account-login__description">{server === DEFAULT_BACKEND_URL ? '用邮箱登录，首次登录会自动创建账号。' : '使用邮箱和验证码登录。'}</p>
      <label htmlFor={id + '-email'}>邮箱</label>
      <input ref={emailRef} id={id + '-email'} type="email" autoComplete="email" spellCheck={false}
        maxLength={254} required disabled={locked} value={email} aria-describedby={error ? id + '-error' : undefined}
        onChange={event => { setEmail(event.target.value); setError(''); setResendAt(0) }} />
    </> : <>
      <div className="account-login__email-destination">
        <p className="account-login__description">验证码已发送到 {email}</p>
        <button type="button" className="account-login__link" disabled={locked} onClick={() => {
          setStep('email'); setCode(''); setError(''); setLogPath(null); setNetworkIssue(false)
        }}>更换邮箱</button>
      </div>
      <label htmlFor={id + '-code'}>6 位验证码</label>
      <input ref={codeRef} id={id + '-code'} type="text" inputMode="numeric" autoComplete="one-time-code"
        required disabled={locked} value={code} aria-describedby={error ? id + '-error' : undefined}
        onChange={event => { setCode(event.target.value.replace(/\D/gu, '').slice(0, 6)); setError('') }} />
    </>}
    {error ? <div className="account-login__error">
      <p id={id + '-error'} role="alert">{error}</p>
      {networkIssue && onOpenSettings ? <button type="button" className="account-login__link" onClick={() => onOpenSettings('proxy')}>检查网络代理</button> : null}
      {logPath ? <details><summary>查看详情</summary><p>诊断日志：{logPath}</p></details> : null}
    </div> : null}
    <div className="account-login__actions">
      {onCancel ? <button type="button" disabled={locked} onClick={onCancel}>取消</button> : null}
      <button type="submit" className="account-login__primary"
        disabled={locked || (step === 'email' ? !email.trim() || resendSeconds > 0 : code.length !== 6)}>
        {step === 'email' ? busy === 'send-code' ? '发送中…' : resendSeconds ? `${resendSeconds} 秒后重发` : '获取验证码' : busy === 'login' ? '登录中…' : '登录'}
      </button>
    </div>
    {step === 'email' ? <p className="account-login__description">模型网站的账号需在对应网页中登录。</p>
      : <p className="account-login__description">没收到？{resendSeconds ? `${resendSeconds} 秒后可重发`
        : <button type="button" className="account-login__link" disabled={locked} onClick={() => void sendCode()}>重新发送验证码</button>}</p>}
  </form>
}
