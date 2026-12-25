import { useEffect } from 'react'
import type { JSX, RefObject } from 'react'
import { Popover } from '@base-ui/react/popover'
import GitHubIcon from './GitHubIcon'
import { formatPanelBadgeCount } from './PanelTabs'
import './TerminalActionsMenu.css'
import './PanelAddMenu.css'

export type PanelAddItem = 'terminal' | 'mounted-local' | 'mounted-ssh' | 'mounted-web2term' | 'background' | 'scheduled' | 'question' | 'github' | 'monitor'

/** The + beside the right panel's tabs: opens a menu of tabs that can be added. */
export default function PanelAddMenu({ containerRef, visible, open, questionChatAvailable, sshConnected, terminalBlock, backgroundTaskCount = 0, onOpenChange, onAdd }: {
  containerRef: RefObject<HTMLElement | null>
  visible: boolean
  open: boolean
  questionChatAvailable: boolean
  sshConnected: boolean
  terminalBlock: string
  backgroundTaskCount?: number
  onOpenChange: (open: boolean) => void
  onAdd: (item: PanelAddItem) => void
}): JSX.Element {
  const shown = open && visible
  const badgeCount = backgroundTaskCount > 0 ? backgroundTaskCount : 0
  const badgeText = badgeCount > 0 ? formatPanelBadgeCount(badgeCount) : ''

  useEffect(() => {
    if (open && !visible) onOpenChange(false)
  }, [open, visible, onOpenChange])

  return <Popover.Root open={shown} onOpenChange={onOpenChange}>
    <Popover.Trigger className="panel-add__trigger"
      title={badgeCount > 0 ? `新增页签 · ${badgeCount} 个后台任务运行中` : '新增页签'}
      aria-label={badgeCount > 0 ? `新增页签，${badgeCount} 个后台任务运行中` : '新增页签'}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      {badgeCount > 0 ? <span className="panel-badge panel-badge--corner" aria-hidden="true">{badgeText}</span> : null}
    </Popover.Trigger>
    <Popover.Portal container={containerRef} className="terminal-actions__portal">
      <Popover.Positioner positionMethod="fixed" side="bottom" align="start" sideOffset={8} collisionPadding={8}
        collisionAvoidance={{ side: 'shift', align: 'shift', fallbackAxisSide: 'none' }}
        collisionBoundary={containerRef.current ?? undefined} className="terminal-actions__positioner">
        <Popover.Popup className="terminal-actions__popup panel-add__popup">
          <Popover.Title className="terminal-actions__heading">新增页签</Popover.Title>
          <button type="button" className="terminal-actions__item" onClick={() => {
            onOpenChange(false)
            onAdd('mounted-local')
          }}>
            <span className="terminal-actions__icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="3" /><path d="M7 9l3 3-3 3M13 15h4" /></svg>
            </span>
            <span className="terminal-actions__label">挂载 AI 终端 · 本机</span>
          </button>
          <button type="button" className="terminal-actions__item" onClick={() => {
            onOpenChange(false)
            onAdd('mounted-ssh')
          }}>
            <span className="terminal-actions__icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01" /></svg>
            </span>
            <span className="terminal-actions__label">挂载 AI 终端 · SSH</span>
          </button>
          <button type="button" className="terminal-actions__item" onClick={() => {
            onOpenChange(false)
            onAdd('mounted-web2term')
          }}>
            <span className="terminal-actions__icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 20h8M12 17v3M8 9l2 2-2 2M13 13h3" /></svg>
            </span>
            <span className="terminal-actions__label">挂载 AI 终端 · 设备</span>
          </button>
          <button type="button" className="terminal-actions__item" disabled={!!terminalBlock} title={terminalBlock || undefined} onClick={() => {
            onOpenChange(false)
            onAdd('terminal')
          }}>
            <span className="terminal-actions__icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="3" /><path d="M7 9l3 3-3 3M13 15h4" /></svg>
            </span>
            <span className="terminal-actions__label">附加终端 · 仅手动</span>
          </button>
          {sshConnected ? <button type="button" className="terminal-actions__item" onClick={() => {
            onOpenChange(false)
            onAdd('monitor')
          }}>
            <span className="terminal-actions__icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12h5l3-8 4 16 3-8h5" /></svg>
            </span>
            <span className="terminal-actions__label">任务管理器</span>
          </button> : null}
          <button type="button" className="terminal-actions__item"
            title={badgeCount > 0 ? `${badgeCount} 个后台任务运行中` : undefined}
            aria-label={badgeCount > 0 ? `后台任务，${badgeCount} 个后台任务运行中` : undefined}
            onClick={() => {
            onOpenChange(false)
            onAdd('background')
          }}>
            <span className="terminal-actions__icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M7 9h4M7 13h3M15 10v6m-2-2 2 2 2-2" /></svg>
            </span>
            <span className="terminal-actions__label">后台任务</span>
            {badgeCount > 0 ? <span className="panel-badge" aria-hidden="true">{badgeText}</span> : null}
          </button>
          <button type="button" className="terminal-actions__item" onClick={() => {
            onOpenChange(false)
            onAdd('scheduled')
          }}>
            <span className="terminal-actions__icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
            </span>
            <span className="terminal-actions__label">定时任务</span>
          </button>
          <button type="button" className="terminal-actions__item" onClick={() => {
            onOpenChange(false)
            onAdd('github')
          }}>
            <span className="terminal-actions__icon">
              <GitHubIcon />
            </span>
            <span className="terminal-actions__label">GitHub 仓库管理</span>
          </button>
          <button type="button" className="terminal-actions__item" disabled={!questionChatAvailable}
            title={questionChatAvailable ? '新建侧边聊天' : '当前平台不支持侧边聊天'} onClick={() => {
            onOpenChange(false)
              onAdd('question')
            }}>
            <span className="terminal-actions__icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 4h16v12H9l-5 4V4z" /><path d="M8 8h8M8 12h5" /></svg>
            </span>
            <span className="terminal-actions__label">侧边聊天</span>
          </button>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>
}
