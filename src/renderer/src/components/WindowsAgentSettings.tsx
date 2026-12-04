import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { WindowsAgentState } from '@shared/windows-agent'
import SettingsRow, { SettingsGroup } from './settings/SettingsRow'

interface Props { onBusyChange(busy: boolean): void }
const STATUS: Record<WindowsAgentState['status'], string> = {
  disabled: '未开启', 'waiting-login': '等待登录', connecting: '正在连接', online: '在线', reconnecting: '等待重连', error: '连接异常'
}

export default function WindowsAgentSettings({ onBusyChange }: Props): ReactElement | null {
  const [state, setState] = useState<WindowsAgentState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const mounted = useRef(false)
  const writing = useRef(false)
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

  const toggle = async (): Promise<void> => {
    if (!state || writing.current) return
    writing.current = true; setBusy(true); setError('')
    setConfirm(false)
    try {
      const next = await window.api.setWindowsAgentEnabled(!state.enabled)
      if (mounted.current) setState(previous => !previous || next.revision >= previous.revision ? next : previous)
    } catch { if (mounted.current) setError('本机设备设置未保存，请重试。') }
    finally { writing.current = false; if (mounted.current) setBusy(false) }
  }

  if (state && !state.supported) return <SettingsGroup title="本机">
    <SettingsRow title="本机远程终端" target="local-terminal" description="此功能适用于 Windows 10 1809 及更新版本。" />
  </SettingsGroup>
  return <SettingsGroup title="本机">
    <SettingsRow title="本机远程终端" target="local-terminal" description="开启后，同一账号的客户端可以连接本机 PowerShell。">
      <div className="settings-devices__local-status" role="status">
        {state ? <span className={`settings-devices__status${state.status === 'online' ? ' settings-devices__status--online' : ''}`}>
          <i aria-hidden="true" />{STATUS[state.status]}
        </span> : error ? '读取状态失败' : '正在读取状态…'}
      </div>
      <button type="button" role="switch" aria-label="本机远程终端" aria-checked={!!state?.enabled}
        disabled={!state || busy || confirm} onClick={() => {
          if (state?.enabled) void toggle()
          else setConfirm(true)
        }}>{busy ? '保存中…' : state?.enabled ? '关闭' : '开启'}</button>
    </SettingsRow>
    {confirm || state?.enabled || state?.message || state?.logPath || error ? <div className="preferences-form settings-devices__local-details">
      {confirm ? <div className="preferences-warning">
        <p>开启后，同一账号的其他客户端可用当前 Windows 用户的权限执行命令。</p>
        <div className="preferences-actions">
          <button type="button" onClick={() => setConfirm(false)}>取消</button>
          <button type="button" className="preferences-primary" onClick={() => void toggle()}>确认开启</button>
        </div>
    </div> : null}
    {state ? <>
      {state.enabled ? <p className="preferences-description">终端 {state.terminalCount}/{state.maxTerminals}</p> : null}
      {state.deviceId ? <div className="settings-devices__info"><strong>{state.deviceName}</strong><code>{state.deviceId}</code></div> : null}
      {state.message ? <p className={state.status === 'error' ? 'preferences-error' : 'preferences-description'} role={state.status === 'error' ? 'alert' : undefined}>{state.message}</p> : null}
      {state.logPath ? <p className="settings-devices__log">运行日志：{state.logPath}</p> : null}
    </> : null}
    {error ? <p className="preferences-error" role="alert">{error}</p> : null}
    </div> : null}
  </SettingsGroup>
}
