import AppPopover from './AppPopover'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import type { BackendAuthState, Web2termDevice } from '@shared/types'
import LinuxAgentDownload from './LinuxAgentDownload'
import './Web2termDeviceDialog.css'

interface Props {
  auth: BackendAuthState | null
  authError: string
  onRetryAuth(): void
  onLogin(trigger: HTMLElement): void
  onClose(): void
  onConnected(): Promise<void>
  /** When supplied, attaches the chosen device to the current session instead of switching the global route. */
  onSelectDevice?(device: Web2termDevice): Promise<void>
  children?: ReactNode
  covered?: boolean
}
interface Catalog {
  identity: string
  phase: 'idle' | 'loading' | 'ready' | 'error'
  devices: Web2termDevice[]
  error: string
  logPath: string | null
}
const EMPTY_CATALOG: Catalog = { identity: '', phase: 'idle', devices: [], error: '', logPath: null }

export default function Web2termDeviceDialog({ auth, authError, onRetryAuth, onLogin, onClose, onConnected, onSelectDevice, children, covered }: Props): ReactElement {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [catalog, setCatalog] = useState<Catalog>(EMPTY_CATALOG)
  const alive = useRef(true)
  const request = useRef(0)
  const dialog = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const loading = !auth && !authError
  const locked = loading || pending
  const identity = JSON.stringify([auth?.backendUrl, auth?.user?.publicId, auth?.expiresAt])
  const signedIn = auth?.status === 'signed-in'
  const current = signedIn && catalog.identity === identity ? catalog : EMPTY_CATALOG

  const refreshDevices = useCallback(async (): Promise<void> => {
    if (!signedIn) return
    const revision = ++request.current
    setCatalog({ identity, phase: 'loading', devices: [], error: '', logPath: null })
    try {
      const result = await window.api.listWeb2termDevices()
      if (!alive.current || revision !== request.current) return
      setCatalog(result.ok
        ? { identity, phase: 'ready', devices: result.value, error: '', logPath: result.logPath }
        : { identity, phase: 'error', devices: [], error: result.message, logPath: result.logPath })
    } catch {
      if (alive.current && revision === request.current) setCatalog({ identity, phase: 'error', devices: [], error: '读取设备列表失败，请刷新重试。', logPath: null })
    }
  }, [identity, signedIn])

  useEffect(() => {
    alive.current = true
    const previousFocus = document.activeElement as HTMLElement | null
    heading.current?.focus()
    return () => {
      alive.current = false
      request.current++
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [])

  useEffect(() => {
    if (!loading && signedIn) void refreshDevices()
    else { request.current++; setCatalog(EMPTY_CATALOG) }
    return () => { request.current++ }
  }, [loading, signedIn, refreshDevices])

  const connectDevice = async (device: Web2termDevice): Promise<void> => {
    if (locked || !device.enabled || !device.onlineStatus) return
    setPending(true)
    setError('')
    try {
      if (onSelectDevice) {
        await onSelectDevice(device)
        return
      }
      const next = await window.api.connectWeb2term({ agentId: device.deviceId, deviceName: device.deviceName })
      if (!alive.current) return
      if (next.status === 'connecting' || next.status === 'connected') await onConnected()
      else setError(next.message || '连接未建立，请刷新设备后重试。')
    } catch (cause) {
      if (!alive.current) return
      let message = cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '发起设备连接失败，请重试。'
      try {
        // The handshake may fail between starting the socket and activating its workspace.
        const next = await window.api.getWeb2termConnection()
        if (next.agentId === device.deviceId && next.status === 'error') {
          message = next.message || message
        }
      } catch { /* Keep an actionable fallback if the connection state cannot be read. */ }
      if (alive.current) setError(message)
    } finally { if (alive.current) setPending(false) }
  }

  return (
    <AppPopover className="modal ssh-connect-overlay" aria-labelledby="web2term-device-dialog-title" onClose={onClose} busy={pending || !!children || covered}>
      <div ref={dialog} className="ssh-connect-modal web2term-device-dialog">
        <header className="ssh-connect__head web2term-device-dialog__head">
          <h2 ref={heading} id="web2term-device-dialog-title" className="ssh-connect__title" tabIndex={-1}>我的设备{current.phase === 'ready' ? <span>（{current.devices.length}）</span> : null}</h2>
          <button type="button" className="web2term-connect__button" disabled={locked || !signedIn || current.phase === 'loading'} onClick={() => void refreshDevices()}>{current.phase === 'loading' ? '刷新中…' : '刷新设备'}</button>
          <button type="button" className="ssh-connect__close" disabled={pending} aria-label="关闭设备选择" onClick={onClose}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
        </header>
        <section className="web2term-device-dialog__body" aria-label="设备列表" aria-busy={loading || current.phase === 'loading'}>
          {error || authError ? <p className="web2term-connect__feedback web2term-connect__feedback--error" role="alert">{error || authError} <button type="button" className="web2term-connect__retry" disabled={pending} onClick={() => {
            setError('')
            if (signedIn) void refreshDevices()
            else onRetryAuth()
          }}>重新读取</button></p> : null}
          {!error && (loading || (signedIn && (current.phase === 'idle' || current.phase === 'loading'))) ? <p className="web2term-connect__empty" role="status">正在读取设备列表…</p> : null}
          {auth && !signedIn && !error ? <div className="web2term-connect__empty">
            <p>{auth.status === 'expired' ? '登录已过期。重新登录后可选择设备。' : '登录 Web2Term 后可选择设备。'}</p>
            <button type="button" className="web2term-connect__button web2term-connect__button--primary"
              onClick={event => onLogin(event.currentTarget)}>{auth.status === 'expired' ? '重新登录' : '登录 Web2Term'}</button>
          </div> : null}
          {current.phase === 'error' ? <p className="web2term-connect__feedback web2term-connect__feedback--error" role="alert">{current.error} <button type="button" className="web2term-connect__retry" disabled={locked} onClick={() => void refreshDevices()}>重试</button></p> : null}
          {current.phase === 'ready' && !current.devices.length ? <div className="web2term-connect__empty"><strong>当前账号还没有设备</strong><p>在设备上登录同一账号并运行 web2term run，设备注册后点击“刷新设备”。</p><LinuxAgentDownload compact /></div> : null}
          {current.phase === 'ready' && current.devices.length > 0 ? (
            <ul className="web2term-connect__device-list">
              {current.devices.map((device) => (
                <li className="web2term-connect__device" key={device.deviceId}>
                  <div className="web2term-connect__device-info"><strong>{device.deviceName}</strong><code>{device.deviceId}</code></div>
                  <span className={`web2term-connect__device-status${!device.enabled ? ' web2term-connect__device-status--disabled' : device.onlineStatus ? ' web2term-connect__device-status--online' : ''}`}><i aria-hidden="true" />{!device.enabled ? '已禁用' : device.onlineStatus ? '在线' : '离线'}</span>
                  <button type="button" className="web2term-connect__button web2term-connect__button--primary" disabled={locked || !device.enabled || !device.onlineStatus} title={!device.enabled ? '设备已禁用' : !device.onlineStatus ? '设备离线，暂时无法连接' : undefined} aria-label={`连接 ${device.deviceName}`} onClick={() => void connectDevice(device)}>{!device.enabled ? '已禁用' : pending ? '请稍候…' : '连接'}</button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      </div>
      {children}
    </AppPopover>
  )
}
