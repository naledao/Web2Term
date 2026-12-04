import { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import type { OperationBlock } from '@shared/operation-block'
import './OperationBlockNotice.css'

export type OperationNoticeContent = Pick<OperationBlock, 'message' | 'action'>

export interface OperationNotice {
  content: OperationNoticeContent
}

export default function OperationBlockNotice({ notice, placement, onDismiss, onAction }: {
  notice: OperationNotice | null
  placement: 'stage' | 'focus' | 'control' | 'settings'
  onDismiss?: (notice: OperationNotice) => void
  onAction?: (action: NonNullable<OperationBlock['action']>) => void
}): JSX.Element {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const countdown = useRef<{ notice: OperationNotice; remaining: number } | null>(null)

  useEffect(() => {
    if (!notice) {
      countdown.current = null
      setHovered(false)
      setFocused(false)
      return
    }
    if (!onDismiss) return
    if (countdown.current?.notice !== notice) countdown.current = { notice, remaining: 8000 }
    if (hovered || focused) return
    const current = countdown.current
    const started = performance.now()
    const timeout = window.setTimeout(() => onDismiss(notice), current.remaining)
    return () => {
      window.clearTimeout(timeout)
      current.remaining = Math.max(0, current.remaining - (performance.now() - started))
    }
  }, [notice, hovered, focused, onDismiss])

  return <div
    className={notice ? `operation-notice operation-notice--${placement}${placement === 'focus' ? ' focus-chat__notice' : ''}` : 'operation-notice--empty'}
    onMouseEnter={() => setHovered(true)}
    onMouseLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
    }}
  >
    <p className={notice ? 'operation-notice__status' : 'operation-notice__status--empty'} role="status">
      {notice?.content.message}
    </p>
    {notice && (onDismiss || onAction) ? <div className="operation-notice__actions">
      {notice.content.action && onAction ? <button type="button" onClick={() => {
        if (notice.content.action) onAction(notice.content.action)
      }}>{notice.content.action === 'question' ? '回答问题' : '查看任务'}</button> : null}
      {onDismiss ? <button type="button" onClick={() => {
        setHovered(false)
        setFocused(false)
        onDismiss(notice)
      }}>关闭</button> : null}
    </div> : null}
  </div>
}
