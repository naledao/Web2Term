import { useEffect, useId, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { WindowsAgentState } from '@shared/windows-agent'
import SettingsIcon from './settings/SettingsIcon'

interface Props {
  onBusyChange(busy: boolean): void
  onDeviceIdChange(deviceId: string): void
}
const STATUS: Record<WindowsAgentState['status'], string> = {
  disabled: '未开启', 'waiting-login': '等待登录', connecting: '正在连接', online: '在线', reconnecting: '等待重连', error: '连接异常'
}

export default function WindowsAgentSettings({ onBusyChange, onDeviceIdChange }: Props): ReactElement {
  const [state, setState] = useState<WindowsAgentState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const mounted = useRef(false)
  const writing = useRef(false)
  const toggleButton = useRef<HTMLButtonElement>(null)
  const confirmId = useId()
  const deviceId = state?.deviceId ?? ''
  useEffect(() => {
    mounted.current = true
    const update = (next: WindowsAgentState): void => {
      if (mounted.current) setState(previous => !previous || next.revision >= previous.revision ? next : previous)
    }
    const off = window.api.onWindowsAgentChanged(update)
    void window.api.getWindowsAgent().then(update, () => { if (mounted.current) setError('无法读取本机设备状态，请重新打开设置。') })
    return () => { mounted.current = false; off() }
  }, [])
  useEffect(() => { onBusyChange(busy); return () => onBusyChange(false) }, [busy, onBusyChange])
  useEffect(() => onDeviceIdChange(deviceId), [deviceId, onDeviceIdChange])

  const closeConfirmation = (): void => {
    setConfirm(false)
    toggleButton.current?.focus({ preventScroll: true })
  }

  const toggle = async (): Promise<void> => {
    if (!state || writing.current) return
    writing.current = true
    setBusy(true)
    setError('')
    if (confirm) closeConfirmation()
    try {
      const next = await window.api.setWindowsAgentEnabled(!state.enabled)
      if (mounted.current) setState(previous => !previous || next.revision >= previous.revision ? next : previous)
    } catch { if (mounted.current) setError('本机设备设置未保存，请重试。') }
    finally { writing.current = false; if (mounted.current) setBusy(false) }
  }

  const unsupported = state?.supported === false
  const toggleDisabled = !state || busy || confirm
  const action = state?.enabled ? '关闭' : '开启'
  return <div className="settings-devices__local" data-settings-target="local-terminal" tabIndex={-1}>
    <div className="settings-devices__setup-row">
      <span className="settings-devices__setup-icon"><SettingsIcon name="devices" /></span>
      <div className="settings-devices__setup-text">
        <h4>本机远程终端</h4>
        <p>{unsupported ? '此功能适用于 Windows 10 1809 及更新版本。' : '允许同一账号的其他客户端连接本机 PowerShell。'}</p>
      </div>
      {!unsupported ? <div className="settings-devices__setup-controls">
        <div className="settings-devices__local-status" role="status">
          {state?.status === 'online' ? <>
            <span className="preferences-sr-only">本机在线</span>{state.terminalCount} / {state.maxTerminals} 个终端
          </> : state ? STATUS[state.status] : error ? '读取状态失败' : '正在读取状态…'}
        </div>
        <button ref={toggleButton} type="button" aria-label={busy ? '正在保存本机远程终端设置' : `${action}本机远程终端`}
          aria-disabled={toggleDisabled} aria-expanded={!state?.enabled ? confirm : undefined} aria-controls={confirm ? confirmId : undefined}
          onClick={() => {
            if (toggleDisabled) return
            if (state.enabled) void toggle()
            else setConfirm(true)
          }}>{busy ? '保存中…' : action}</button>
      </div> : null}
    </div>
    {!unsupported ? <>
      {confirm ? <div id={confirmId} className="preferences-warning settings-devices__confirm" onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); closeConfirmation() }
      }}>
        <SettingsIcon name="warning" />
        <div>
          <strong>开启本机远程终端？</strong>
          <p>开启后，同一账号的其他客户端可用当前 Windows 用户的权限执行命令。</p>
          <div className="preferences-actions">
            <button type="button" autoFocus onClick={closeConfirmation}>取消</button>
            <button type="button" className="preferences-primary" onClick={() => void toggle()}>确认开启</button>
          </div>
        </div>
      </div> : null}
      {state?.message && state.status !== 'online' ? <p className={`settings-devices__local-message ${state.status === 'error' ? 'preferences-error' : 'preferences-description'}`}
        role={state.status === 'error' ? 'alert' : undefined}>{state.message}</p> : null}
      {error ? <p className="preferences-error settings-devices__local-message" role="alert">{error}</p> : null}
      {state && (state.deviceId || state.logPath) ? <details className="settings-devices__local-details settings-devices__log">
        <summary>本机设备详情</summary>
        {state.deviceId ? <div><strong>{state.deviceName}</strong> <code>{state.deviceId}</code></div> : null}
        {state.logPath ? <div>运行日志 <code>{state.logPath}</code></div> : null}
      </details> : null}
    </> : null}
  </div>
}
