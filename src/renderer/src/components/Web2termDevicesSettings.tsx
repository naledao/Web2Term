import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactElement, RefObject } from 'react'
import { Menu } from '@base-ui/react/menu'
import type { BackendAuthState, Web2termDevice } from '@shared/types'
import LinuxAgentDownload from './LinuxAgentDownload'
import WindowsAgentSettings from './WindowsAgentSettings'
import SettingsIcon from './settings/SettingsIcon'
import { useSettingsActivity } from './settings/SettingsRow'
import type { SectionProps } from './settings/SettingsRow'
import './Web2termDevicesSettings.css'

interface Props {
  auth: BackendAuthState | null
  authError: string
  active: boolean
  onRetryAuth(): void
  onLogin(trigger: HTMLElement): void
  report: SectionProps['report']
  menuContainer: RefObject<HTMLDivElement | null>
}

interface DeviceError {
  message: string
  logPath?: string | null
}

function DeviceActions({ triggerId, deviceName, container, canRename, canDisconnect, disconnecting, disconnectTitle, onRename, onCopy, onDisconnect }: {
  triggerId: string
  deviceName: string
  container: Props['menuContainer']
  canRename: boolean
  canDisconnect: boolean
  disconnecting: boolean
  disconnectTitle?: string
  onRename(): void
  onCopy(): void
  onDisconnect(): void
}): ReactElement {
  const openingPanel = useRef(false)
  const label = `管理设备 ${deviceName}`
  return <Menu.Root modal={false} onOpenChange={open => { if (open) openingPanel.current = false }}>
    <Menu.Trigger id={triggerId} type="button" className="preferences-quiet settings-devices__menu-trigger" aria-label={label} title={label}>
      <SettingsIcon name="more" />
    </Menu.Trigger>
    <Menu.Portal container={container}>
      <Menu.Positioner className="settings-devices__menu-positioner" positionMethod="fixed" align="end" sideOffset={5}
        collisionPadding={8} collisionBoundary={container.current ?? undefined}>
        <Menu.Popup className="settings-devices__menu" finalFocus={() => !openingPanel.current}>
          <Menu.Item className="settings-devices__menu-item" disabled={!canRename} onClick={() => {
            openingPanel.current = true
            onRename()
          }}><SettingsIcon name="edit" />重命名</Menu.Item>
          <Menu.Item className="settings-devices__menu-item" onClick={onCopy}><SettingsIcon name="copy" />复制设备 ID</Menu.Item>
          <Menu.Separator className="settings-devices__menu-separator" />
          <Menu.Item className="settings-devices__menu-item settings-devices__menu-item--danger" disabled={!canDisconnect} title={disconnectTitle} onClick={() => {
            openingPanel.current = true
            onDisconnect()
          }}><SettingsIcon name="disconnect" />{disconnecting ? '断开中…' : '断开当前连接'}</Menu.Item>
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

function DeviceLog({ path }: { path: string }): ReactElement {
  return <details className="settings-devices__log">
    <summary>诊断日志</summary>
    <code>{path}</code>
  </details>
}

export default function Web2termDevicesSettings({ auth, authError, active, onRetryAuth, onLogin, report, menuContainer }: Props): ReactElement {
  const [catalog, setCatalog] = useState<{ identity: string; devices: Web2termDevice[] } | null>(null)
  const [refreshing, setRefreshing] = useState(true)
  const [saving, setSaving] = useState(false)
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null)
  const [agentBusy, setAgentBusy] = useState(false)
  const [localDeviceId, setLocalDeviceId] = useState('')
  const [listError, setListError] = useState<DeviceError | null>(null)
  const [renameError, setRenameError] = useState<DeviceError | null>(null)
  const [disconnectError, setDisconnectError] = useState<DeviceError | null>(null)
  const [notice, setNotice] = useState('')
  const [editing, setEditing] = useState<{ deviceId: string; deviceName: string } | null>(null)
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null)
  const alive = useRef(false)
  const generation = useRef(0)
  const catalogVersion = useRef(0)
  const reading = useRef(false)
  const writing = useRef(false)
  const disconnecting = useRef(false)
  const actionTriggerId = useRef<string | null>(null)
  const setupHeading = useRef<HTMLHeadingElement>(null)
  const nameInputId = useId()
  const identity = JSON.stringify([auth?.backendUrl, auth?.user?.publicId, auth?.expiresAt, auth?.status])
  const signedIn = auth?.status === 'signed-in'
  const currentCatalog = catalog?.identity === identity ? catalog : null
  const devices = currentCatalog?.devices ?? []
  const editedDevice = devices.find(device => device.deviceId === editing?.deviceId)
  const confirmedDevice = devices.find(device => device.deviceId === confirmDisconnectId)
  const dirty = !!editing && !!editedDevice && editedDevice.deviceName !== editing.deviceName
  const onlineCount = devices.filter(device => device.enabled && device.onlineStatus).length
  useSettingsActivity(report, dirty, saving || agentBusy || disconnectingId !== null)

  const refresh = useCallback(async (): Promise<void> => {
    if (!signedIn || reading.current || writing.current || disconnecting.current) return
    reading.current = true
    const revision = generation.current
    const version = ++catalogVersion.current
    setRefreshing(true)
    try {
      const result = await window.api.listWeb2termDevices()
      if (!alive.current || revision !== generation.current || version !== catalogVersion.current) return
      if (result.ok) {
        setCatalog({ identity, devices: result.value })
        setListError(null)
      } else setListError({ message: result.message, logPath: result.logPath })
    } catch {
      if (alive.current && revision === generation.current && version === catalogVersion.current) {
        setListError({ message: '读取设备列表失败，请刷新重试。' })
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
    disconnecting.current = false
    actionTriggerId.current = null
    catalogVersion.current++
    setCatalog(null)
    setEditing(null)
    setConfirmDisconnectId(null)
    setDisconnectingId(null)
    setNotice('')
    setListError(null)
    setRenameError(null)
    setDisconnectError(null)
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

  useEffect(() => {
    if (!editing || !currentCatalog || editedDevice) return
    setEditing(null)
    setRenameError(null)
    setNotice('该设备已不在列表中。')
  }, [editing, currentCatalog, editedDevice])

  useEffect(() => {
    if (!confirmDisconnectId || !currentCatalog) return
    if (!confirmedDevice) {
      setConfirmDisconnectId(null)
      setDisconnectError(null)
      setNotice('该设备已不在列表中。')
    } else if (confirmedDevice.clientConnected === false && disconnectingId !== confirmDisconnectId) {
      setConfirmDisconnectId(null)
      setDisconnectError(null)
      setNotice('该设备当前已没有客户端连接。')
    }
  }, [confirmDisconnectId, currentCatalog, confirmedDevice, disconnectingId])

  useLayoutEffect(() => {
    if (editing || confirmDisconnectId || !actionTriggerId.current) return
    if (active) document.getElementById(actionTriggerId.current)?.focus({ preventScroll: true })
    actionTriggerId.current = null
  }, [active, editing, confirmDisconnectId])

  const saveName = async (): Promise<void> => {
    if (!editing || !dirty || reading.current || writing.current || disconnecting.current) return
    const draft = { ...editing, deviceName: editing.deviceName.trim() }
    if (!draft.deviceName || draft.deviceName.length > 100 || /\p{Cc}/u.test(draft.deviceName)) {
      setRenameError({ message: '设备名称需为 1–100 个字符，不能包含换行或控制字符。' })
      return
    }
    writing.current = true
    setSaving(true)
    setRenameError(null)
    setNotice('')
    const revision = generation.current
    try {
      const result = await window.api.renameWeb2termDevice(draft)
      if (!alive.current || revision !== generation.current) return
      if (!result.ok) {
        setRenameError({ message: result.message, logPath: result.logPath })
        return
      }
      catalogVersion.current++
      setCatalog(previous => previous?.identity === identity ? {
        identity,
        devices: previous.devices.map(device => device.deviceId === result.value.deviceId ? { ...device, deviceName: result.value.deviceName } : device)
      } : previous)
      setEditing(null)
      setNotice('设备名称已保存。')
    } catch {
      if (alive.current && revision === generation.current) setRenameError({ message: '设备名称未保存，输入已保留，请重试。' })
    } finally {
      writing.current = false
      if (alive.current && revision === generation.current) setSaving(false)
    }
  }

  const copyId = async (deviceId: string): Promise<void> => {
    const revision = generation.current
    let message = '设备 ID 已复制。'
    try { await navigator.clipboard.writeText(deviceId) }
    catch { message = '复制设备 ID 失败，请重试。' }
    if (alive.current && revision === generation.current) setNotice(message)
  }

  const cancelRename = (): void => {
    setEditing(null)
    setRenameError(null)
  }

  const cancelDisconnect = (): void => {
    setConfirmDisconnectId(null)
    setDisconnectError(null)
  }

  const disconnectDevice = async (deviceId: string): Promise<void> => {
    if (writing.current || disconnecting.current) return
    disconnecting.current = true
    setDisconnectingId(deviceId)
    setDisconnectError(null)
    setNotice('')
    const revision = generation.current
    let succeeded = false
    try {
      const result = await window.api.disconnectWeb2termDevice(deviceId)
      if (!alive.current || revision !== generation.current) return
      if (!result.ok) {
        setDisconnectError({ message: result.message, logPath: result.logPath })
        return
      }
      succeeded = true
      catalogVersion.current++
      setCatalog(previous => previous?.identity === identity ? {
        identity,
        devices: previous.devices.map(device => device.deviceId === result.value.deviceId ? { ...device, clientConnected: false } : device)
      } : previous)
      const target = devices.find(device => device.deviceId === result.value.deviceId)
      setConfirmDisconnectId(null)
      setNotice(result.value.disconnected
        ? target?.enabled && target.onlineStatus
          ? '已断开当前连接，现在可以重新连接。'
          : '已断开当前连接。'
        : '当前没有活跃的客户端连接。')
    } catch {
      if (alive.current && revision === generation.current) {
        setDisconnectError({ message: '未能断开设备连接，请重试。' })
      }
    } finally {
      disconnecting.current = false
      if (alive.current && revision === generation.current) {
        setDisconnectingId(null)
        if (succeeded) void refresh()
      }
    }
  }

  const expired = auth?.status === 'expired'
  return <div className="settings-devices">
    <section className="preferences-group" aria-label="我的设备">
      <div className="preferences-heading-row settings-devices__heading">
        <div className="settings-devices__catalog-title">
          <h3>我的设备</h3>
          {signedIn && currentCatalog ? <span className="settings-devices__count">{devices.length} 台设备{devices.length ? ` · ${onlineCount} 台在线` : ''}</span> : null}
        </div>
        {signedIn ? <button type="button" className="preferences-quiet settings-devices__refresh" disabled={refreshing || saving || !!disconnectingId} onClick={() => void refresh()}>
          <span className={refreshing ? 'settings-devices__refreshing' : undefined}><SettingsIcon name="refresh" /></span>
          {refreshing ? '刷新中…' : '刷新设备'}
        </button> : null}
      </div>
      <div className="preferences-rows" data-settings-target="device-list" tabIndex={-1}>
        {!auth ? <div className="settings-devices__message">
          {authError ? <>
            <h4>读取登录状态失败</h4><p className="preferences-error" role="alert">{authError}</p>
            <button type="button" onClick={onRetryAuth}>重试</button>
          </> : <p className="preferences-description" role="status">正在读取登录状态…</p>}
        </div> : null}
        {auth && !signedIn ? <div className="settings-devices__message">
          <span className="settings-devices__setup-icon"><SettingsIcon name="account" /></span>
          <h4>{expired ? '登录已过期' : '登录后查看设备'}</h4>
          <p className="preferences-description">{expired ? '重新登录 Web2Term 后可继续管理设备。' : '登录 Web2Term 后，就能查看账号下的设备及其状态。'}</p>
          <button type="button" className="preferences-primary" onClick={event => onLogin(event.currentTarget)}>{expired ? '重新登录' : '登录 Web2Term'}</button>
        </div> : null}
        {signedIn && listError ? <div className="settings-devices__list-error" data-with-devices={devices.length > 0}>
          <SettingsIcon name="warning" />
          <div>
            <div role="alert"><strong>{devices.length ? '刷新失败，仍显示上次获取的设备' : '无法刷新设备列表'}</strong><p>{listError.message}</p></div>
            {listError.logPath ? <DeviceLog path={listError.logPath} /> : null}
          </div>
        </div> : null}
        {signedIn && !devices.length && !listError ? <div className="settings-devices__message">
          {currentCatalog ? <>
            <span className="settings-devices__setup-icon"><SettingsIcon name="devices" /></span>
            <h4>还没有设备</h4>
            <p className="preferences-description">开启本机远程终端，或在 Linux 设备上运行 Web2Term 工具。</p>
            <button type="button" className="preferences-primary settings-devices__jump" onClick={() => setupHeading.current?.focus()}>
              查看接入方式<SettingsIcon name="arrowDown" />
            </button>
          </> : <p className="preferences-description" role="status">正在读取设备列表…</p>}
        </div> : null}
        {signedIn && devices.length ? <table className="settings-devices__table" aria-label="账号下的设备">
          <colgroup><col /><col className="settings-devices__status-column" /><col className="settings-devices__action-column" /></colgroup>
          <thead><tr><th scope="col">设备</th><th scope="col">状态</th><th scope="col"><span className="preferences-sr-only">操作</span></th></tr></thead>
          <tbody>
            {devices.map(device => {
              const status = !device.enabled ? 'disabled' : device.onlineStatus ? 'online' : 'offline'
              const id = device.deviceId
              const triggerId = `${nameInputId}-device-${id}`
              return <Fragment key={id}>
                <tr>
                  <th scope="row">
                    <div className="settings-devices__identity">
                      <span className="settings-devices__device-icon"><SettingsIcon name="devices" /></span>
                      <div className="settings-devices__info">
                        <div className="settings-devices__device-name">
                          <strong>{device.deviceName}</strong>
                          {id === localDeviceId ? <span className="settings-devices__local-badge">本机</span> : null}
                        </div>
                        <code title={id}>{id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-5)}` : id}</code>
                      </div>
                    </div>
                  </th>
                  <td><span className="settings-devices__status" data-state={status}>{status === 'online' ? '在线' : status === 'offline' ? '离线' : '已禁用'}</span></td>
                  <td className="settings-devices__actions-cell">
                    {active ? <DeviceActions triggerId={triggerId} deviceName={device.deviceName} container={menuContainer}
                      canRename={!editing && !confirmDisconnectId && !refreshing && !saving && !disconnectingId}
                      canDisconnect={!editing && !confirmDisconnectId && !saving && !disconnectingId && device.clientConnected !== false}
                      disconnecting={disconnectingId === id}
                      disconnectTitle={device.clientConnected === false ? '当前没有客户端连接此设备' : undefined}
                      onRename={() => {
                        actionTriggerId.current = triggerId
                        setConfirmDisconnectId(null)
                        setDisconnectError(null)
                        setEditing({ deviceId: id, deviceName: device.deviceName })
                        setRenameError(null)
                        setNotice('')
                      }} onCopy={() => void copyId(id)} onDisconnect={() => {
                        actionTriggerId.current = triggerId
                        setEditing(null)
                        setRenameError(null)
                        setConfirmDisconnectId(id)
                        setDisconnectError(null)
                        setNotice('')
                      }} /> : null}
                  </td>
                </tr>
                {confirmDisconnectId === id ? <tr className="settings-devices__edit-row"><td colSpan={3}>
                  <div className="preferences-warning settings-devices__confirm settings-devices__disconnect-confirm" onKeyDown={event => {
                    if (event.key === 'Escape') { event.stopPropagation(); if (!disconnectingId) cancelDisconnect() }
                  }}>
                    <SettingsIcon name="warning" />
                    <div className="settings-devices__disconnect-body">
                      <strong>断开「{device.deviceName}」的当前连接？</strong>
                      <p>将关闭当前占用此设备的客户端连接并结束其终端，不会断开设备本身。</p>
                      {disconnectError ? <>
                        <p className="preferences-error" role="alert">{disconnectError.message}</p>
                        {disconnectError.logPath ? <DeviceLog path={disconnectError.logPath} /> : null}
                      </> : null}
                      <div className="preferences-actions">
                        <button type="button" className="preferences-quiet" autoFocus disabled={!!disconnectingId} onClick={cancelDisconnect}>取消</button>
                        <button type="button" className="preferences-danger" disabled={!!disconnectingId} onClick={() => void disconnectDevice(id)}>
                          {disconnectingId === id ? '断开中…' : '确认断开'}
                        </button>
                      </div>
                    </div>
                  </div>
                </td></tr> : null}
                {editing?.deviceId === id ? <tr className="settings-devices__edit-row"><td colSpan={3}>
                  <form className="settings-devices__rename" onSubmit={event => { event.preventDefault(); void saveName() }} onKeyDown={event => {
                    if (event.nativeEvent.isComposing) { if (event.key === 'Enter') event.preventDefault(); return }
                    if (event.key === 'Escape') { event.stopPropagation(); if (!saving) cancelRename() }
                  }}>
                    <label htmlFor={nameInputId}>设备名称</label>
                    <div className="settings-devices__edit-controls">
                      <input id={nameInputId} autoFocus maxLength={100} value={editing.deviceName} disabled={saving} aria-invalid={!!renameError}
                        onChange={event => { setEditing({ deviceId: id, deviceName: event.target.value }); setRenameError(null) }} />
                      <div className="preferences-actions">
                        <button type="button" className="preferences-quiet" disabled={saving} onClick={cancelRename}>取消</button>
                        <button type="submit" className="preferences-primary" disabled={saving || refreshing || !dirty || !editing.deviceName.trim()}>{saving ? '保存中…' : '保存'}</button>
                      </div>
                    </div>
                    {renameError ? <>
                      <p className="preferences-error" role="alert">{renameError.message}</p>
                      {renameError.logPath ? <DeviceLog path={renameError.logPath} /> : null}
                    </> : null}
                  </form>
                </td></tr> : null}
              </Fragment>
            })}
          </tbody>
        </table> : null}
      </div>
      <p className="settings-devices__notice" role="status">{signedIn ? notice : ''}</p>
    </section>
    <section className="preferences-group" aria-label="设备接入">
      <div className="preferences-heading-row"><h3 ref={setupHeading} tabIndex={-1}>设备接入</h3></div>
      <div className="preferences-rows settings-devices__setup">
        <WindowsAgentSettings onBusyChange={setAgentBusy} onDeviceIdChange={setLocalDeviceId} />
        <details className="settings-devices__linux" data-settings-target="linux">
          <summary className="settings-devices__setup-row">
            <span className="settings-devices__setup-icon"><SettingsIcon name="terminal" /></span>
            <span className="settings-devices__setup-text"><strong>添加 Linux 设备</strong><span>下载工具并查看接入步骤。</span></span>
            <span className="settings-devices__disclosure"><SettingsIcon name="down" /></span>
          </summary>
          <div className="settings-devices__linux-body">
            <ol>
              <li>将下载的文件复制到目标设备，改名为 <code>web2term</code>，再运行 <code>chmod +x ./web2term</code>。</li>
              <li>使用 <code>./web2term login</code> 登录同一账号。使用自建服务时，先运行 <code>./web2term set server</code> 设为相同地址。</li>
              <li>运行 <code>./web2term run</code>，回到「我的设备」刷新列表。</li>
            </ol>
            <LinuxAgentDownload inSettings />
          </div>
        </details>
      </div>
    </section>
  </div>
}
