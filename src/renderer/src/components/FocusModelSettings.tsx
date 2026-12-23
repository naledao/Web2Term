import type { JSX } from 'react'
import type { FocusModelSettings as ModelSettings, FocusModelSettingKind } from '@shared/focus-chat'
import type { OperationBlock } from '@shared/operation-block'

export type FocusModelWaitingReason = 'control' | 'blocked' | 'unfocused'

export default function FocusModelSettings({ settings, disabled, block, onBlocked, pending, waiting = false, waitingReason, showEffort = true, platformLabel = 'ChatGPT', onChange, onRefresh }: {
  settings: ModelSettings | null
  disabled: boolean
  block?: OperationBlock | null
  onBlocked?(block: OperationBlock): void
  pending: FocusModelSettingKind | null
  waiting?: boolean
  waitingReason?: FocusModelWaitingReason
  showEffort?: boolean
  platformLabel?: string
  onChange(kind: 'model' | 'effort', value: string): void
  onRefresh(): void
}): JSX.Element {
  const model = { kind: 'model', label: '当前模型', options: settings?.models ?? [], value: settings?.model } as const
  const effort = { kind: 'effort', label: '思考强度', options: settings?.efforts ?? [], value: settings?.effort } as const
  const refreshLabel = showEffort ? '刷新模型和思考强度' : '刷新模型'
  const softBlock = pending === null ? block : null
  const waitingMode = waiting ? (waitingReason ?? 'control') : null
  const placeholder = pending === 'read' || waitingMode === 'control' ? '读取中…'
    : waitingMode ? '待读取' : '尚未读取'
  const blockedStatus = block?.reason === 'task' || block?.reason === 'paused' || block?.reason === 'question'
    ? '任务结束后读取'
    : block?.reason === 'answering'
      ? '回答结束后读取'
      : '当前操作结束后读取'
  const statusText = pending === 'read' ? '读取中…'
    : pending ? '切换中…'
      : waitingMode === 'blocked' ? blockedStatus
        : waitingMode === 'unfocused' ? '切回窗口后读取'
          : waitingMode === 'control' ? '正在等待模型控件…'
            : null
  return <div className="focus-chat__model-controls" role="group" aria-label={`${platformLabel} 模型设置`} aria-busy={pending !== null}>
    {(showEffort ? [model, effort] : [model]).map(item =>
      <label className="focus-chat__model-field" key={item.kind}>
        <span>{item.label}</span>
        <span className="focus-chat__model-select"
          data-operation-blocked={softBlock && item.options.length > 0 ? '' : undefined}
          title={item.options.length > 0 ? softBlock?.message : undefined}
          onClick={softBlock && item.options.length > 0 ? event => {
            event.preventDefault()
            onBlocked?.(softBlock)
          } : undefined}>
          <select value={item.value ?? ''} disabled={disabled || !!softBlock || pending !== null || item.options.length === 0}
            onChange={event => onChange(item.kind, event.currentTarget.value)}>
            {!item.value ? <option value="" disabled>{placeholder}</option> : null}
            {item.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          <svg viewBox="0 0 12 8" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m2 2 4 4 4-4" /></svg>
        </span>
      </label>)}
    <button type="button" className="focus-chat__model-refresh" disabled={(disabled && !softBlock) || pending !== null}
      aria-disabled={softBlock ? true : undefined} aria-label={refreshLabel}
      title={softBlock?.message ?? (pending ? '正在同步原网页设置' : `从原网页重新读取${showEffort ? '模型和思考强度' : '模型'}`)}
      onClick={() => {
        if (softBlock) onBlocked?.(softBlock)
        else onRefresh()
      }}>
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16 6a7 7 0 1 0 1 7M16 2v4h-4" /></svg>
    </button>
    {statusText ? <span className="focus-chat__model-status" role="status">{statusText}</span> : null}
  </div>
}
