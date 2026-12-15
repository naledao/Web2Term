import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import type { DeepSeekModelConfig } from '@shared/deepseek-model'

const serverOf = (source: string): string => {
  const index = source.indexOf(':')
  return index >= 0 ? source.slice(index + 1) : source
}

export default function FocusDeepSeekModelInfo({ visible }: { visible: boolean }): JSX.Element {
  const alive = useRef(true)
  const request = useRef(0)
  const serverRef = useRef('')
  const [config, setConfig] = useState<DeepSeekModelConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async (force: boolean): Promise<void> => {
    const revision = ++request.current
    setLoading(true)
    try {
      const result = await window.api.getDeepSeekModel(force)
      if (!alive.current || revision !== request.current) return
      const server = serverOf(result.source)
      if (result.ok) {
        serverRef.current = server
        setConfig(result.value)
        setError('')
      } else {
        // Clear cached values if the backend address changed or was cleared.
        if (!server || server !== serverRef.current) {
          serverRef.current = server
          setConfig(null)
        }
        setError(result.message)
      }
    } catch {
      if (!alive.current || revision !== request.current) return
      setError('读取 DeepSeek 模型配置失败，请重试。')
    } finally {
      if (alive.current && revision === request.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    if (visible) void load(false)
  }, [visible, load])

  useEffect(() => {
    const onFocus = (): void => { if (visible) void load(false) }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [visible, load])

  useEffect(() => {
    const unsubscribe = window.api.onDeepSeekModelChanged(() => {
      void load(true)
    })
    return unsubscribe
  }, [load])

  const tooltip = config
    ? error
      ? `DeepSeek 网页端不提供模型和思考强度切换，当前显示上次从后端获取的配置。刷新失败：${error}`
      : 'DeepSeek 网页端不提供模型和思考强度切换，此处显示后端配置的模型信息。'
    : error || '正在从后端读取 DeepSeek 模型信息…'

  return <div className="focus-chat__model-controls focus-chat__deepseek-model" aria-busy={loading}>
    <dl className="focus-chat__model-info" aria-label="DeepSeek 模型信息" title={tooltip}>
      <dt>当前模型</dt>
      <dd className="focus-chat__model-name" role={!config ? 'status' : undefined}>
        {config ? config.modelName : loading ? '读取中…' : '暂未获取'}
      </dd>
      {config?.thinkingEffort ? <>
        <dt>思考强度</dt>
        <dd>{config.thinkingEffort}</dd>
      </> : null}
    </dl>
    <button type="button" className="focus-chat__model-refresh" disabled={loading}
      aria-label="刷新 DeepSeek 模型信息"
      title={loading ? '正在读取模型信息' : error ? `${error}（点击重试）` : '从后端重新读取模型信息'}
      onClick={() => { void load(true) }}>
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16 6a7 7 0 1 0 1 7M16 2v4h-4" /></svg>
    </button>
  </div>
}
