import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { MAX_EXTRA_MOUNTED_TERMINALS } from '@shared/mounted-terminals'
import type { MountedTerminalsState, MountedTerminalSummary } from '@shared/mounted-terminals'
import type { SshHost, SshHostDraft, Web2termDevice } from '@shared/types'
import './GroupAgentTerminalsSection.css'

const STATUS_LABELS: Record<MountedTerminalSummary['status'], string> = {
  connecting: '连接中',
  connected: '已连接',
  ready: '已就绪',
  closing: '断开中',
  disconnected: '未连接',
  error: '连接错误'
}

const KIND_LABELS: Record<MountedTerminalSummary['kind'], string> = {
  local: '本机',
  ssh: 'SSH',
  web2term: '设备'
}

function cleanError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    ''
  )
}

export default function GroupAgentTerminalsSection({
  sessionId,
  disabled,
  refreshKey
}: {
  sessionId: string
  disabled: boolean
  refreshKey: string
}): ReactElement {
  const [state, setState] = useState<MountedTerminalsState>({ terminals: [], multiTerminal: false })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [addMode, setAddMode] = useState<'none' | 'local' | 'ssh' | 'web2term'>('none')
  const [localCwd, setLocalCwd] = useState('')

  const [sshHosts, setSshHosts] = useState<SshHost[]>([])
  const [selectedHostId, setSelectedHostId] = useState('')
  const [sshDraft, setSshDraft] = useState<SshHostDraft>({
    id: null,
    name: '',
    host: '',
    port: 22,
    username: 'root',
    password: '',
    proxy: ''
  })

  const [devices, setDevices] = useState<Web2termDevice[]>([])
  const [devicesLoading, setDevicesLoading] = useState(false)
  const [devicesError, setDevicesError] = useState('')
  const [selectedDeviceId, setSelectedDeviceId] = useState('')

  const [editingCwdId, setEditingCwdId] = useState<string | null>(null)
  const [cwdDraft, setCwdDraft] = useState('')

  const reload = useCallback(async (showSpinner = false): Promise<void> => {
    if (showSpinner) setLoading(true)
    try {
      const next = await window.api.getGroupAgentTerminals(sessionId)
      setState(next)
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      if (showSpinner) setLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    void reload(true)
  }, [reload])

  useEffect(() => {
    if (!loading) void reload(false)
  }, [refreshKey])

  const extraCount = state.terminals.filter(item => !item.isPrimary).length
  const canAddMore = extraCount < MAX_EXTRA_MOUNTED_TERMINALS

  const runAction = async (fn: () => Promise<MountedTerminalsState>, closeAdd = false): Promise<void> => {
    if (busy || disabled) return
    setBusy(true)
    setError('')
    try {
      const next = await fn()
      setState(next)
      if (closeAdd) {
        setAddMode('none')
        setLocalCwd('')
        setSelectedHostId('')
        setSelectedDeviceId('')
      }
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }

  const openSshAdd = (): void => {
    setError('')
    setAddMode('ssh')
    void window.api.listSshHosts().then(list => {
      setSshHosts(list)
    }).catch(() => {})
  }

  const openWeb2termAdd = async (): Promise<void> => {
    setError('')
    setDevicesError('')
    setAddMode('web2term')
    setDevicesLoading(true)
    try {
      const auth = await window.api.getBackendAuthState()
      if (auth.status !== 'signed-in') {
        setDevices([])
        setDevicesError('请先在左侧「我的设备」或设置中登录 Web2Term 账号。')
        return
      }
      const res = await window.api.listWeb2termDevices()
      if (!res.ok) {
        setDevices([])
        setDevicesError(res.message || '读取设备列表失败。')
        return
      }
      setDevices(res.value)
      const firstOnline = res.value.find(item => item.enabled && item.onlineStatus)
      setSelectedDeviceId(firstOnline?.deviceId ?? '')
    } catch (cause) {
      setDevices([])
      setDevicesError(cleanError(cause))
    } finally {
      setDevicesLoading(false)
    }
  }

  const selectSavedHost = (hostId: string): void => {
    setSelectedHostId(hostId)
    const found = sshHosts.find(item => item.id === hostId)
    if (!found) {
      setSshDraft({ id: null, name: '', host: '', port: 22, username: 'root', password: '', proxy: '' })
      return
    }
    setSshDraft({
      id: found.id,
      name: found.name,
      host: found.host,
      port: found.port,
      username: found.username,
      password: '',
      proxy: found.proxy
    })
  }

  const pickLocalDirectory = async (): Promise<void> => {
    const picked = await window.api.selectDirectory()
    if (picked) setLocalCwd(picked)
  }

  const submitCwd = async (id: string): Promise<void> => {
    const nextCwd = cwdDraft.trim()
    setEditingCwdId(null)
    if (!nextCwd) return
    await runAction(() => window.api.setGroupAgentTerminalCwd(sessionId, id, nextCwd))
  }

  const submitAddLocal = (): void => {
    void runAction(() => window.api.addGroupAgentLocalTerminal(sessionId, localCwd.trim()), true)
  }

  const submitAddSsh = (): void => {
    if (!sshDraft.host.trim() || !sshDraft.username.trim()) {
      setError('请填写 SSH 主机地址和用户名。')
      return
    }
    void runAction(() => window.api.addGroupAgentSshTerminal(sessionId, sshDraft), true)
  }

  const submitAddWeb2term = (): void => {
    const target = devices.find(item => item.deviceId === selectedDeviceId)
    if (!target) {
      setError('请选择一台在线的 Web2Term 设备。')
      return
    }
    void runAction(() => window.api.addGroupAgentWeb2termTerminal(
      sessionId,
      { agentId: target.deviceId, deviceName: target.deviceName }
    ), true)
  }

  const locked = disabled || busy

  return (
    <div className="group-dialog__field group-agent-terminals">
      <div className="group-agent-terminals__head">
        <span>AI 挂载终端（{state.terminals.length || 1}）</span>
        <button type="button" className="group-dialog__btn group-agent-terminals__refresh" disabled={locked || loading}
          onClick={() => void reload(false)}>
          刷新
        </button>
      </div>
      {state.multiTerminal ? (
        <p className="group-dialog__hint">
          已挂载多个终端，当前 AI 可在 JSON 中通过 <code>"terminal": "t1/t2"</code> 操作不同终端。
        </p>
      ) : (
        <p className="group-dialog__hint">
          可为当前 AI 额外挂载本机、SSH 或 Web2Term 设备终端，直接操作多个终端。
        </p>
      )}

      {loading ? (
        <p className="group-dialog__hint">正在读取终端列表…</p>
      ) : (
        <div className="group-agent-terminals__list">
          {state.terminals.map(item => (
            <div key={item.id} className="group-agent-terminals__card">
              <div className="group-agent-terminals__card-head">
                <span className="group-agent-terminals__id">
                  {item.id}{item.isPrimary ? ' · 主' : ''}
                </span>
                <span className="group-agent-terminals__kind">{KIND_LABELS[item.kind]}</span>
                <strong className="group-agent-terminals__label" title={item.target}>{item.label}</strong>
                <span className={`group-agent-terminals__status is-${item.status}`}>
                  {STATUS_LABELS[item.status]}
                </span>
                {item.running ? <span className="group-agent-terminals__kind">执行中</span> : null}
              </div>

              <div className="group-agent-terminals__meta">
                {!item.isPrimary ? (
                  editingCwdId === item.id ? (
                    <div className="group-agent-terminals__inline-editor">
                      <input
                        type="text"
                        value={cwdDraft}
                        autoFocus
                        placeholder="工作目录"
                        onChange={event => setCwdDraft(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            void submitCwd(item.id)
                          } else if (event.key === 'Escape') {
                            setEditingCwdId(null)
                          }
                        }}
                        onBlur={event => {
                          const container = event.currentTarget.parentElement
                          if (container?.contains(event.relatedTarget as Node | null)) return
                          setEditingCwdId(null)
                        }}
                      />
                      <button type="button" className="group-dialog__btn" onMouseDown={event => event.preventDefault()}
                        onClick={() => void submitCwd(item.id)}>
                        切换
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="group-agent-terminals__chip" disabled={locked}
                      title={item.cwd || '点击切换目录'}
                      onClick={() => { setEditingCwdId(item.id); setCwdDraft(item.cwd) }}>
                      目录：{item.cwd || '未知'}
                    </button>
                  )
                ) : (
                  <span className="group-agent-terminals__cwd-text" title={item.cwd}>
                    目录：{item.cwd || '未知'}（上方可管理）
                  </span>
                )}
              </div>

              {item.message && item.status !== 'connected' && item.status !== 'ready' ? (
                <p className="group-dialog__hint is-warn">{item.message}</p>
              ) : null}

              <div className="group-agent-terminals__actions">
                {item.kind !== 'local' ? (
                  <button type="button" className="group-dialog__btn" disabled={locked || item.status === 'connecting'}
                    onClick={() => void runAction(() => window.api.reconnectGroupAgentTerminal(sessionId, item.id))}>
                    重连
                  </button>
                ) : null}
                <button type="button" className="group-dialog__btn" disabled={locked}
                  onClick={() => void runAction(() => window.api.resetGroupAgentTerminal(sessionId, item.id))}>
                  重置
                </button>
                {item.kind === 'ssh' && item.status === 'connected' ? (
                  <button type="button" className="group-dialog__btn" disabled={locked}
                    onClick={() => void runAction(() => window.api.disconnectGroupAgentSshTerminal(sessionId, item.id))}>
                    断开
                  </button>
                ) : null}
                {item.kind === 'web2term' ? (
                  <button type="button" className="group-dialog__btn" disabled={locked}
                    onClick={() => void runAction(() => window.api.closeGroupAgentWeb2termTerminal(sessionId, item.id))}>
                    关闭设备
                  </button>
                ) : null}
                {!item.isPrimary ? (
                  <button type="button" className="group-dialog__btn is-danger" disabled={locked}
                    onClick={() => void runAction(() => window.api.removeGroupAgentTerminal(sessionId, item.id))}>
                    移除
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="group-agent-terminals__add-bar">
        <button type="button" className="group-dialog__btn" disabled={locked || !canAddMore}
          title={canAddMore ? undefined : `最多可额外挂载 ${MAX_EXTRA_MOUNTED_TERMINALS} 个终端`}
          onClick={() => { setError(''); setAddMode(mode => mode === 'local' ? 'none' : 'local') }}>
          ＋ 本机终端
        </button>
        <button type="button" className="group-dialog__btn" disabled={locked || !canAddMore}
          title={canAddMore ? undefined : `最多可额外挂载 ${MAX_EXTRA_MOUNTED_TERMINALS} 个终端`}
          onClick={() => { if (addMode === 'ssh') setAddMode('none'); else openSshAdd() }}>
          ＋ SSH 终端
        </button>
        <button type="button" className="group-dialog__btn" disabled={locked || !canAddMore}
          title={canAddMore ? undefined : `最多可额外挂载 ${MAX_EXTRA_MOUNTED_TERMINALS} 个终端`}
          onClick={() => { if (addMode === 'web2term') setAddMode('none'); else void openWeb2termAdd() }}>
          ＋ 设备终端
        </button>
      </div>

      {addMode === 'local' ? (
        <div className="group-agent-terminals__add-panel">
          <div className="group-dialog__inline-add">
            <input type="text" value={localCwd} placeholder="本机工作目录（留空使用默认目录）"
              onChange={event => setLocalCwd(event.target.value)} />
            <button type="button" className="group-dialog__btn" disabled={locked} onClick={() => void pickLocalDirectory()}>
              选择…
            </button>
          </div>
          <div className="group-agent-terminals__actions">
            <button type="button" className="group-dialog__btn" disabled={locked} onClick={() => setAddMode('none')}>取消</button>
            <button type="button" className="group-dialog__btn is-primary" disabled={locked} onClick={submitAddLocal}>
              {busy ? '挂载中…' : '挂载本机终端'}
            </button>
          </div>
        </div>
      ) : null}

      {addMode === 'ssh' ? (
        <div className="group-agent-terminals__add-panel">
          <select value={selectedHostId} onChange={event => selectSavedHost(event.target.value)}>
            <option value="">新建 SSH 主机…</option>
            {sshHosts.map(host => (
              <option key={host.id} value={host.id}>
                {host.name}（{host.username}@{host.host}:{host.port}{host.hasPassword ? ' · 已存密码' : ' · 需输密码'}）
              </option>
            ))}
          </select>
          <div className="group-agent-terminals__ssh-grid">
            <input type="text" value={sshDraft.name} placeholder="显示名称（仅 UI 可见）"
              onChange={event => setSshDraft({ ...sshDraft, name: event.target.value })} />
            <input type="text" value={sshDraft.host} placeholder="主机 / IP"
              onChange={event => setSshDraft({ ...sshDraft, host: event.target.value })} />
            <input type="number" min={1} max={65535} value={sshDraft.port} placeholder="端口"
              onChange={event => setSshDraft({ ...sshDraft, port: Number(event.target.value) })} />
            <input type="text" value={sshDraft.username} placeholder="用户名"
              onChange={event => setSshDraft({ ...sshDraft, username: event.target.value })} />
            <input type="password" value={sshDraft.password}
              placeholder={selectedHostId && sshHosts.find(h => h.id === selectedHostId)?.hasPassword ? '密码（留空使用已存密码）' : '密码'}
              onChange={event => setSshDraft({ ...sshDraft, password: event.target.value })} />
            <input type="text" value={sshDraft.proxy} placeholder="代理（可选）"
              onChange={event => setSshDraft({ ...sshDraft, proxy: event.target.value })} />
          </div>
          <div className="group-agent-terminals__actions">
            <button type="button" className="group-dialog__btn" disabled={locked} onClick={() => setAddMode('none')}>取消</button>
            <button type="button" className="group-dialog__btn is-primary" disabled={locked || !sshDraft.host.trim() || !sshDraft.username.trim()}
              onClick={submitAddSsh}>
              {busy ? '挂载中…' : '挂载 SSH 终端'}
            </button>
          </div>
        </div>
      ) : null}

      {addMode === 'web2term' ? (
        <div className="group-agent-terminals__add-panel">
          {devicesLoading ? <p className="group-dialog__hint">正在读取设备列表…</p> : null}
          {devicesError ? <p className="group-dialog__hint is-warn">{devicesError}</p> : null}
          {!devicesLoading && !devicesError && devices.length === 0 ? (
            <p className="group-dialog__hint">当前账号暂无已注册设备。</p>
          ) : null}
          {devices.length > 0 ? (
            <select value={selectedDeviceId} onChange={event => setSelectedDeviceId(event.target.value)}>
              <option value="">请选择在线设备…</option>
              {devices.map(device => (
                <option key={device.deviceId} value={device.deviceId} disabled={!device.enabled || !device.onlineStatus}>
                  {device.deviceName}（{!device.enabled ? '已禁用' : device.onlineStatus ? '在线' : '离线'}）
                </option>
              ))}
            </select>
          ) : null}
          <div className="group-agent-terminals__actions">
            <button type="button" className="group-dialog__btn" disabled={locked} onClick={() => setAddMode('none')}>取消</button>
            <button type="button" className="group-dialog__btn is-primary" disabled={locked || !selectedDeviceId}
              onClick={submitAddWeb2term}>
              {busy ? '挂载中…' : '挂载设备终端'}
            </button>
          </div>
        </div>
      ) : null}

      {error ? <p className="group-dialog__error" role="alert">{error}</p> : null}
    </div>
  )
}
