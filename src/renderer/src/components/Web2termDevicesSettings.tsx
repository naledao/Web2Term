import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { BackendAuthState, Web2termDevice } from '@shared/types'
import LinuxAgentDownload from './LinuxAgentDownload'
import WindowsAgentSettings from './WindowsAgentSettings'
import SettingsRow, { SettingsGroup, useSettingsActivity } from './settings/SettingsRow'
import type { SectionProps } from './settings/SettingsRow'
import './Web2termDevicesSettings.css'

interface Props {
  auth: BackendAuthState | null
  authError: string
  active: boolean
  onRetryAuth(): void
  onLogin(trigger: HTMLElement): void
  report: SectionProps['report']
}

export default function Web2termDevicesSettings({ auth, authError, active, onRetryAuth, onLogin, report }: Props): ReactElement {
  const [catalog, setCatalog] = useState<{ identity: string; devices: Web2termDevice[] }>({ identity: '', devices: [] })
  const [refreshing, setRefreshing] = useState(true)
  const [saving, setSaving] = useState(false)
  const [agentBusy, setAgentBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [logPath, setLogPath] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ deviceId: string; deviceName: string } | null>(null)
  const [linuxOpen, setLinuxOpen] = useState<boolean | null>(null)
  const alive = useRef(false)
  const generation = useRef(0)
  const identity = JSON.stringify([auth?.backendUrl, auth?.user?.publicId, auth?.expiresAt, auth?.status])
  const signedIn = auth?.status === 'signed-in'
  const devices = catalog.identity === identity ? catalog.devices : []
  const reading = useRef(false)
  const writing = useRef(false)
  const originalName = devices.find(device => device.deviceId === editing?.deviceId)?.deviceName
  const dirty = !!editing && originalName !== editing.deviceName
  useSettingsActivity(report, dirty, saving || agentBusy)

  const refresh = useCallback(async (): Promise<void> => {
    if (!signedIn || reading.current || writing.current) return
    reading.current = true
    const revision = generation.current
    setRefreshing(true)
    try {
      setError('')
      setLogPath(null)
      const result = await window.api.listWeb2termDevices()
      if (!alive.current || revision !== generation.current) return
      setLogPath(result.logPath)
      if (result.ok) setCatalog({ identity, devices: result.value })
      else setError(result.message)
    } catch {
      if (alive.current && revision === generation.current) {
        setError('读取设备列表失败，请刷新重试。')
      }
    } finally {
      if (revision === generation.current) {
        reading.current = false
        if (alive.current) setRefreshing(false)
      }
    }
  }, [identity, signedIn])

  useEffect(() => {
    alive.current = true
    reading.current = false
    setCatalog({ identity, devices: [] })
    setEditing(null)
    setNotice('')
    setError('')
    setLogPath(null)
    setSaving(false)
    setRefreshing(signedIn)
    return () => {
      alive.current = false
      generation.current++
    }
  }, [identity, signedIn])

  useEffect(() => {
    if (!active) return
    void refresh()
    const poll = (): void => { if (document.visibilityState === 'visible') void refresh() }
    const timer = window.setInterval(poll, 10_000)
    const off = window.api.onWeb2termConnectionChanged(() => void refresh())
    document.addEventListener('visibilitychange', poll)
    return () => {
      window.clearInterval(timer)
      off()
      document.removeEventListener('visibilitychange', poll)
    }
  }, [refresh, active])

  const saveName = async (): Promise<void> => {
    if (!editing || !dirty || reading.current || writing.current) return
    const draft = { ...editing, deviceName: editing.deviceName.trim() }
    if (!draft.deviceName || draft.deviceName.length > 100 || /\p{Cc}/u.test(draft.deviceName)) {
      setError('设备名称需为 1–100 个字符，不能包含换行或控制字符。')
      return
    }
    writing.current = true
    setSaving(true)
    setError('')
    setNotice('')
    const revision = generation.current
    try {
      const result = await window.api.renameWeb2termDevice(draft)
      if (!alive.current || revision !== generation.current) return
      setLogPath(result.logPath)
      if (!result.ok) { setError(result.message); return }
      setCatalog(previous => ({
        identity,
        devices: previous.devices.map(device => device.deviceId === result.value.deviceId ? { ...device, deviceName: result.value.deviceName } : device)
      }))
      setEditing(null)
      setNotice('设备名称已保存。')
    } catch {
      if (alive.current && revision === generation.current) setError('设备名称未保存，输入已保留，请重试。')
    } finally {
      writing.current = false
      if (alive.current && revision === generation.current) setSaving(false)
    }
  }

  return (
    <>
      <SettingsGroup title="我的设备">
        {!auth ? <SettingsRow title={authError ? '读取登录状态失败' : '正在读取登录状态…'} target="device-list"
          description={authError ? <span className="preferences-error" role="alert">{authError}</span> : undefined}>
          {authError ? <button type="button" onClick={onRetryAuth}>重试</button> : null}
        </SettingsRow> : null}
        {auth && auth.status !== 'signed-in' ? (
          <SettingsRow title={auth.status === 'expired' ? '登录已过期' : '登录后查看设备'} target="device-list"
            description="登录 Web2Term 后，这里会显示设备名称和在线状态。">
            <button type="button" className="preferences-primary" onClick={event => onLogin(event.currentTarget)}>{auth.status === 'expired' ? '重新登录' : '登录 Web2Term'}</button>
          </SettingsRow>
        ) : null}
        {auth?.status === 'signed-in' ? (
          <div className="settings-devices__card preferences-form" data-settings-target="device-list" tabIndex={-1} aria-busy={refreshing}>
            {error ? <p className="preferences-error" role="alert">{error}</p> : null}
            {notice ? <p className="preferences-flash" role="status">{notice}</p> : null}
            {logPath && error ? <p className="settings-devices__log">诊断日志：{logPath}</p> : null}
            <div className="settings-devices__card-header">
              <p className="settings-devices__count">{devices.length} 台设备</p>
              <button type="button" className="settings-devices__icon-btn" disabled={refreshing || saving} onClick={() => void refresh()} aria-label={refreshing ? '刷新中…' : '刷新设备'} title={refreshing ? '刷新中…' : '刷新设备'}>
                <svg className={refreshing ? 'settings-devices__icon-btn-spin' : undefined} viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <path d="M21 3v6h-6" />
                </svg>
              </button>
            </div>
            {!devices.length && !error ? <p className="settings-devices__empty">{refreshing ? '正在读取设备列表…' : '当前账号还没有设备。可以在下方开启本机远程终端或添加 Linux 设备。'}</p> : null}
            <ul className="settings-devices__list" aria-label="我的 web2term 设备">
              {devices.map((device) => (
                <li className="settings-devices__device" key={device.deviceId}>
                  <div className="settings-devices__info">
                    <strong>{device.deviceName}</strong>
                    <code title={device.deviceId}>{device.deviceId.length > 16 ? device.deviceId.slice(0, 8) + '…' + device.deviceId.slice(-5) : device.deviceId}</code>
                    <button type="button" aria-label={`复制 ${device.deviceName} 的设备 ID`} onClick={() => {
                      void navigator.clipboard.writeText(device.deviceId).then(() => setNotice('设备 ID 已复制。'),
                        () => setError('复制失败，请重试。'))
                    }}>复制 ID</button>
                  </div>
                  <div className="settings-devices__state">
                    <span className={`settings-devices__status${device.onlineStatus ? ' settings-devices__status--online' : ''}`}><i aria-hidden="true" />{device.onlineStatus ? '在线' : '离线'}</span>
                    {!device.enabled ? <span className="settings-devices__disabled">已禁用</span> : null}
                  </div>
                  {editing?.deviceId === device.deviceId ? (
                    <form className="settings-devices__rename" onSubmit={(event) => { event.preventDefault(); void saveName() }} onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) { if (event.key === 'Enter') event.preventDefault(); return }
                      if (event.key === 'Escape') { event.stopPropagation(); if (!saving) setEditing(null) }
                    }}>
                      <input aria-label={`修改 ${device.deviceName} 的设备名称`} autoFocus maxLength={100} value={editing.deviceName} disabled={saving} onChange={(event) => { setEditing({ deviceId: device.deviceId, deviceName: event.target.value }); setError('') }} />
                      <div className="settings-devices__actions">
                        <button type="submit" className="preferences-primary" disabled={saving || refreshing || !dirty || !editing.deviceName.trim()}>{saving ? '保存中…' : '保存'}</button>
                        <button type="button" disabled={saving} onClick={() => { setEditing(null); setError('') }}>还原</button>
                      </div>
                    </form>
                  ) : <button type="button" disabled={saving || refreshing || !!editing} onClick={() => { setEditing({ deviceId: device.deviceId, deviceName: device.deviceName }); setError(''); setNotice('') }}>重命名</button>}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </SettingsGroup>
      <WindowsAgentSettings onBusyChange={setAgentBusy} />
      <details className="preferences-details" data-settings-target="linux" open={linuxOpen ?? (!refreshing && devices.length === 0)} onToggle={event => {
        const open = event.currentTarget.open
        if (open !== (linuxOpen ?? (!refreshing && devices.length === 0))) setLinuxOpen(open)
      }}>
        <summary>添加 Linux 设备</summary>
        <div className="preferences-details__body">
          <ol className="preferences-description">
            <li>下载 Linux 工具并复制到目标设备。</li>
            <li>给文件添加执行权限，用同一 Web2Term 账号登录。</li>
            <li>运行 <code>web2term run</code>，回到「我的设备」刷新列表。</li>
          </ol>
          <LinuxAgentDownload />
        </div>
      </details>
    </>
  )
}
