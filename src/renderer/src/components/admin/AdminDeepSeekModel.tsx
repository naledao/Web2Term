import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  DEEPSEEK_MODEL_NAME_MAX_CHARS, DEEPSEEK_THINKING_EFFORT_MAX_CHARS, deepSeekModelInputProblem
} from '@shared/deepseek-model'
import type { DeepSeekModelConfig, DeepSeekModelInput } from '@shared/deepseek-model'
import AdminRefresh from './AdminRefresh'

const time = (value: number): string => new Date(value).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
type Blocked = { kind: 'login' | 'forbidden'; message: string } | null

export default function AdminDeepSeekModel() {
  const alive = useRef(true)
  const request = useRef(0)
  const [saved, setSaved] = useState<DeepSeekModelConfig | null>(null)
  const [draft, setDraft] = useState<DeepSeekModelInput>({ modelName: '', thinkingEffort: '' })
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [notice, setNotice] = useState('')
  const [blocked, setBlocked] = useState<Blocked>(null)

  const trimmedDraft: DeepSeekModelInput = {
    modelName: draft.modelName.trim(),
    thinkingEffort: draft.thinkingEffort.trim()
  }
  const dirty = saved !== null && (trimmedDraft.modelName !== saved.modelName || trimmedDraft.thinkingEffort !== saved.thinkingEffort)
  const problem = saved !== null ? deepSeekModelInputProblem(trimmedDraft) : ''
  const nameLength = [...trimmedDraft.modelName].length
  const effortLength = [...trimmedDraft.thinkingEffort].length
  const nameInvalid = saved !== null && (!nameLength || nameLength > DEEPSEEK_MODEL_NAME_MAX_CHARS || /[\u0000-\u001f\u007f-\u009f]/u.test(trimmedDraft.modelName))
  const effortInvalid = saved !== null && (effortLength > DEEPSEEK_THINKING_EFFORT_MAX_CHARS || /[\u0000-\u001f\u007f-\u009f]/u.test(trimmedDraft.thinkingEffort))

  const handleBlocked = (result: { loginRequired?: boolean; forbidden?: boolean; message: string }): boolean => {
    if (result.loginRequired) { setBlocked({ kind: 'login', message: result.message }); return true }
    if (result.forbidden) { setBlocked({ kind: 'forbidden', message: result.message }); return true }
    return false
  }

  const load = useCallback(async (): Promise<void> => {
    const revision = ++request.current
    setLoading(true); setLoadError(''); setSaveError(''); setNotice('')
    try {
      const result = await window.api.getAdminDeepSeekModel()
      if (!alive.current || revision !== request.current) return
      if (!result.ok) { if (!handleBlocked(result)) setLoadError(result.message); return }
      setBlocked(null)
      setSaved(result.value)
      setDraft({ modelName: result.value.modelName, thinkingEffort: result.value.thinkingEffort })
    } catch {
      if (alive.current && revision === request.current) setLoadError('读取模型配置失败，请重试。')
    } finally {
      if (alive.current && revision === request.current) setLoading(false)
    }
  }, [])

  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const refresh = async (): Promise<void> => {
    if (saving) return
    if (dirty && !await window.api.confirmAdminAction('当前模型配置有未保存的修改，确定要放弃吗？', '放弃修改')) return
    void load()
  }

  const restore = (): void => {
    if (!saved || saving) return
    setDraft({ modelName: saved.modelName, thinkingEffort: saved.thinkingEffort })
    setSaveError(''); setNotice('')
  }

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!saved || !dirty || saving || problem) return
    setSaving(true); setSaveError(''); setNotice('')
    try {
      const result = await window.api.updateAdminDeepSeekModel(trimmedDraft)
      if (!alive.current) return
      if (!result.ok) { if (!handleBlocked(result)) setSaveError(result.message); return }
      setSaved(result.value)
      setDraft({ modelName: result.value.modelName, thinkingEffort: result.value.thinkingEffort })
      setNotice('已保存并通知客户端刷新')
    } catch {
      if (alive.current) setSaveError('保存模型配置失败，请重试。')
    } finally {
      if (alive.current) setSaving(false)
    }
  }

  if (blocked) {
    return <section className="admin-page admin-page--blocked" role="alert">
      <h1>无法管理模型配置</h1><p>{blocked.message}</p>
      <button type="button" className="admin-btn" onClick={() => { setBlocked(null); void load() }}>重试</button>
    </section>
  }

  return <section className="admin-page admin-model">
    <header className="admin-page__header">
      <div>
        <h1>模型配置</h1>
        <p className="admin-muted">管理 DeepSeek 对话页顶部显示的模型名称和思考强度，保存后立即生效。</p>
      </div>
      <AdminRefresh loading={loading} onClick={() => void refresh()} />
    </header>
    {loadError ? <div className="admin-error" role="alert">{loadError}<button type="button" className="admin-btn admin-btn--small" onClick={() => void load()}>重试</button></div> : null}
    <div className="admin-model__scroll" aria-busy={loading || saving}>
      {!saved ? (
        !loadError ? <p className="admin-empty" role="status">{loading ? '正在加载…' : '暂无配置'}</p> : null
      ) : <form className="admin-model__card" onSubmit={event => void save(event)}>
        <div className="admin-model__intro">
          <h2>DeepSeek 对话页模型显示</h2>
          <p className="admin-muted">DeepSeek 网页端不提供模型与思考强度切换，客户端会从后端获取并展示此处配置。</p>
        </div>
        <label className="admin-field">
          <span>模型名称</span>
          <input type="text" required maxLength={DEEPSEEK_MODEL_NAME_MAX_CHARS} value={draft.modelName} disabled={saving}
            placeholder="例如 DeepSeek-V4.1-Flash-1017" aria-invalid={nameInvalid || undefined}
            onChange={event => { setDraft(current => ({ ...current, modelName: event.target.value })); setSaveError(''); setNotice('') }} />
          <small className={nameInvalid ? 'admin-field__error' : 'admin-muted'}>{nameLength} / {DEEPSEEK_MODEL_NAME_MAX_CHARS} 字符（必填，单行文本）</small>
        </label>
        <label className="admin-field">
          <span>思考强度</span>
          <input type="text" maxLength={DEEPSEEK_THINKING_EFFORT_MAX_CHARS} value={draft.thinkingEffort} disabled={saving}
            placeholder="例如 high（留空则不显示思考强度）" aria-invalid={effortInvalid || undefined}
            onChange={event => { setDraft(current => ({ ...current, thinkingEffort: event.target.value })); setSaveError(''); setNotice('') }} />
          <small className={effortInvalid ? 'admin-field__error' : 'admin-muted'}>{effortLength} / {DEEPSEEK_THINKING_EFFORT_MAX_CHARS} 字符（选填，留空则隐藏该项）</small>
        </label>
        <dl className="admin-detail__meta admin-model__preview" aria-label="客户端显示预览">
          <dt>显示预览</dt>
          <dd><strong>{trimmedDraft.modelName || '—'}</strong>{trimmedDraft.thinkingEffort ? ` · 思考强度 ${trimmedDraft.thinkingEffort}` : '（不显示思考强度）'}</dd>
          <dt>上次修改</dt>
          <dd>{saved.updatedAt > 0 ? time(saved.updatedAt) : '默认配置（尚未修改）'}</dd>
        </dl>
        {problem && dirty ? <p className="admin-error" role="alert">{problem}</p> : null}
        {saveError ? <p className="admin-error" role="alert">{saveError}</p> : null}
        <div className="admin-detail__actions">
          {notice ? <span className="admin-saved" role="status">{notice}</span> : null}
          <button type="button" className="admin-btn" disabled={!dirty || saving} onClick={restore}>还原</button>
          <button type="submit" className="admin-btn admin-btn--primary" disabled={!dirty || saving || Boolean(problem)}>{saving ? '保存中…' : '保存配置'}</button>
        </div>
      </form>}
    </div>
  </section>
}
