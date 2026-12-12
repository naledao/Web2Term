import { useRef, useState } from 'react'
import type { JSX } from 'react'
import { CHAT_PLATFORMS } from '@shared/platforms'
import { normalizeSoftwareProxy } from '@shared/software-proxy'
import { normalizeConnectionProxy } from '@shared/connection-proxy'
import { MODEL_PROXY_TASK_MESSAGE } from '@shared/operation-block'
import OperationBlockNotice from '../OperationBlockNotice'
import SettingsIcon from './SettingsIcon'
import SettingsRow, { SettingsGroup, settingsError, useSettingsActivity } from './SettingsRow'
import type { SectionProps } from './SettingsRow'

const otherProxies = {
  softwareProxy: { title: 'Web2Term 服务', description: '用于账号登录、同步、反馈和远程设备连接。' },
  sshProxy: { title: 'SSH 连接', description: '用于新建 SSH 连接。每台主机也可以指定自己的代理。' },
  updateProxy: { title: '更新下载', description: '用于检查和下载应用更新。' }
} as const
type OtherProxy = keyof typeof otherProxies
const otherKeys = Object.keys(otherProxies) as OtherProxy[]

export default function ProxySection({ settings, save, report, taskRunning }: SectionProps & {
  taskRunning: boolean
}): JSX.Element {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [bulk, setBulk] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<{ key: string; message: string } | null>(null)
  const [feedback, setFeedback] = useState<{ key: string; message: string } | null>(null)
  const inputs = useRef<Record<string, HTMLInputElement | null>>({})
  const editButtons = useRef<Record<string, HTMLButtonElement | null>>({})
  const platformKeys: string[] = CHAT_PLATFORMS.map(platform => platform.id)
  const reloadWarning = settings.macAppearance ? '代理全部应用成功后，将重新加载已打开的模型网页。' : '保存后会重新加载所有已打开的模型网页。'
  const isWeb = (key: string): boolean => platformKeys.includes(key)
  const savedValue = (key: string): string => isWeb(key) ? settings.embedProxy[key] ?? '' : settings[key as OtherProxy]
  const dirty = Object.keys(drafts).some(key => drafts[key] !== savedValue(key)) || !!bulk?.trim()
  const webChanges = platformKeys.filter(key => key in drafts && (drafts[key] !== savedValue(key) || settings.proxyFailures?.[key]))
  useSettingsActivity(report, dirty, pending !== null)

  const persist = async (key: string, keys: string[]): Promise<void> => {
    if (pending || !keys.length || (taskRunning && keys.some(isWeb))) return
    setPending(key)
    setError(null)
    setFeedback(null)
    let errorKey = key
    try {
      let result
      if (keys.every(isWeb)) {
        const embedProxy = Object.fromEntries(keys.map(platform => {
          errorKey = platform
          return [platform, normalizeConnectionProxy(drafts[platform], 'chromium')]
        }))
        errorKey = key
        result = await save({ embedProxy })
      } else {
        const value = key === 'softwareProxy' ? normalizeSoftwareProxy(drafts[key])
          : normalizeConnectionProxy(drafts[key], key === 'sshProxy' ? 'ssh' : 'chromium')
        result = await save({ [key]: value })
      }
      setDrafts(previous => {
        const next = { ...previous }
        for (const updated of keys) delete next[updated]
        return next
      })
      const failed = keys.filter(id => result.proxyFailures?.[id])
      if (!failed.length) {
        setFeedback({ key, message: settings.macAppearance && (keys.every(isWeb) || key === 'updateProxy') ? '已保存并应用' : '已保存' })
      } else if (key === 'all') {
        setError({ key, message: `配置已保存，${failed.length} 个平台未完全生效。请查看对应账号的错误并重新应用。` })
      }
      requestAnimationFrame(() => editButtons.current[keys[0]]?.focus())
    } catch (failure) {
      setError({ key: errorKey, message: settingsError(failure, '代理设置保存失败，请重试。') })
      requestAnimationFrame(() => inputs.current[errorKey === 'all' ? keys[0] : errorKey]?.focus())
    } finally { setPending(null) }
  }

  const render = (key: string, title: string, description: string): JSX.Element => {
    const original = savedValue(key)
    const editing = key in drafts
    const failure = settings.proxyFailures?.[key]
    const edited = editing && drafts[key] !== original
    const rowError = error?.key === key ? error.message : ''
    const blocked = taskRunning && isWeb(key)
    return <div className="preferences-proxy" key={key}>
      <SettingsRow title={title} target={`proxy-${key}`} description={description}
        status={feedback?.key === key ? <span className="preferences-flash" role="status">{feedback.message}</span> : null}>
        {original ? <code className="preferences-proxy__value">{original}</code>
          : <span className="preferences-proxy__value">{editing ? '当前直连' : '直连'}</span>}
        {edited ? <span className="preferences-pending">未保存</span> : null}
        {original && !editing ? <button type="button" aria-label={`复制${title}代理`} onClick={() => {
          void navigator.clipboard.writeText(original).then(() => setFeedback({ key, message: '已复制' }),
            () => setError({ key, message: '复制失败，请手动选择地址。' }))
        }}>复制</button> : null}
        {!editing ? <button type="button" ref={element => { editButtons.current[key] = element }}
          aria-label={`编辑${title}代理`} disabled={pending !== null} onClick={() => {
          setDrafts(previous => ({ ...previous, [key]: original }))
          requestAnimationFrame(() => inputs.current[key]?.focus())
        }}>编辑</button> : null}
      </SettingsRow>
      {failure && <p className="preferences-proxy__feedback preferences-error" role="alert">配置已保存，以下设置未生效：{failure}</p>}
      {editing ? <form className="preferences-proxy__edit" onSubmit={event => {
        event.preventDefault()
        if (edited || failure) void persist(key, [key])
      }}>
        <label htmlFor={`proxy-${key}`}>{title}代理地址</label>
        <input id={`proxy-${key}`} ref={element => { inputs.current[key] = element }} type="text" spellCheck={false}
          value={drafts[key]} placeholder="留空使用直连" aria-invalid={!!rowError} disabled={pending !== null}
          aria-describedby={[isWeb(key) ? `proxy-reload-${key}` : null, rowError ? `proxy-error-${key}` : null].filter(Boolean).join(' ') || undefined}
          onChange={event => { const value = event.target.value; setDrafts(previous => ({ ...previous, [key]: value })); setError(null) }} />
        {rowError ? <p id={`proxy-error-${key}`} className="preferences-error" role="alert">{rowError}</p> : null}
        <div className="preferences-editor-footer">
          {isWeb(key) ? <p id={`proxy-reload-${key}`} className="preferences-warning"><SettingsIcon name="warning" />{reloadWarning}</p> : null}
          <div className="preferences-actions">
            <button type="button" disabled={pending !== null} onClick={() => {
              setDrafts(previous => { const next = { ...previous }; delete next[key]; return next })
              setError(null)
              requestAnimationFrame(() => editButtons.current[key]?.focus())
            }}>还原</button>
            <button type="submit" className="preferences-primary" disabled={(!edited && !failure) || pending !== null || blocked}
              title={blocked ? MODEL_PROXY_TASK_MESSAGE : undefined}>{pending === key ? '保存中…' : failure && !edited ? '重新应用' : '保存代理'}</button>
          </div>
        </div>
      </form> : null}
      {rowError && !editing ? <p className="preferences-proxy__feedback preferences-error" role="alert">{rowError}</p> : null}
    </div>
  }

  return <>
    <SettingsGroup title="模型网页"
      action={bulk === null ? <button type="button" className="preferences-quiet" disabled={pending !== null}
        onClick={() => setBulk('')}>应用到全部平台</button> : null}
      notice={<OperationBlockNotice placement="settings" notice={taskRunning ? {
        content: { message: MODEL_PROXY_TASK_MESSAGE, action: null }
      } : null} />}>
      {bulk !== null ? <form className="preferences-proxy__edit" onSubmit={event => {
        event.preventDefault()
        if (pending !== null) return
        setDrafts(previous => ({ ...previous, ...Object.fromEntries(platformKeys.map(key => [key, bulk])) }))
        setBulk(null)
        setFeedback({ key: 'all', message: '已填入各平台草稿。检查后可以一次保存。' })
      }}>
        <label htmlFor="proxy-all">所有模型网页的代理地址</label>
        <input id="proxy-all" value={bulk} spellCheck={false} placeholder="留空可将所有平台改为直连" disabled={pending !== null}
          onChange={event => setBulk(event.target.value)} />
        <div className="preferences-actions">
          <button type="button" disabled={pending !== null} onClick={() => setBulk(null)}>取消</button>
          <button type="submit" className="preferences-primary" disabled={pending !== null}>填入各平台</button>
        </div>
      </form> : null}
      {CHAT_PLATFORMS.map(platform => render(platform.id, platform.label, ''))}
      {webChanges.length > 1 ? <div className="preferences-editor-footer preferences-proxy__batch">
        <p className="preferences-warning"><SettingsIcon name="warning" />{reloadWarning}</p>
        <button type="button" className="preferences-primary" disabled={pending !== null || taskRunning}
          title={taskRunning ? MODEL_PROXY_TASK_MESSAGE : undefined} onClick={() => void persist('all', webChanges)}>
          {pending === 'all' ? '保存中…' : `保存 ${webChanges.length} 个平台的代理`}
        </button>
      </div> : null}
      {error?.key === 'all' ? <p className="preferences-proxy__feedback preferences-error" role="alert">{error.message}</p> : null}
      {feedback?.key === 'all' ? <p className="preferences-proxy__feedback preferences-flash" role="status">{feedback.message}</p> : null}
    </SettingsGroup>
    <SettingsGroup title="其他连接">
      {otherKeys.map(key => render(key, otherProxies[key].title, key === 'updateProxy' && settings.macAppearance
        ? '用于检查更新和应用内下载。手动下载 DMG 使用浏览器的网络设置。' : otherProxies[key].description))}
    </SettingsGroup>
  </>
}
