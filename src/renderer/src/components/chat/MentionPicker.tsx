import { useEffect, useRef } from 'react'
import type { JSX } from 'react'
import type { CommunityChatMember } from '@shared/community-chat'
import { MENTION_ALL_LABEL } from './mention'
import { formatShortUserId } from './userId'

export type MentionPickerOption =
  | { kind: 'all' }
  | { kind: 'member'; member: CommunityChatMember }

interface MentionPickerProps {
  options: readonly MentionPickerOption[]
  activeIndex: number
  loading: boolean
  query: string
  onHover: (index: number) => void
  onSelect: (option: MentionPickerOption) => void
}

function PickerAvatar({ nickname, avatarUrl }: { nickname: string; avatarUrl: string | null }): JSX.Element {
  const initial = [...(nickname.trim() || '?')][0]?.toUpperCase() ?? '?'
  const hasImage = Boolean(avatarUrl && /^https?:\/\//i.test(avatarUrl))
  return (
    <span className="cchat__mention-avatar" aria-hidden="true">
      {hasImage && avatarUrl ? <img src={avatarUrl} alt="" /> : initial}
    </span>
  )
}

export default function MentionPicker({
  options,
  activeIndex,
  loading,
  query,
  onHover,
  onSelect
}: MentionPickerProps): JSX.Element {
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]')
    active?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, options.length])

  return (
    <div
      className="cchat__mention-picker"
      role="listbox"
      aria-label="选择要提及的成员"
      onMouseDown={event => event.preventDefault()}
    >
      <div className="cchat__mention-picker-head">
        <span>{query ? `匹配「${query}」` : '选择要 @ 的成员'}</span>
        <span className="cchat__mention-picker-hint">↑↓ 选择 · Enter 确认</span>
      </div>
      <div ref={listRef} className="cchat__mention-picker-list">
        {options.length === 0 ? (
          <div className="cchat__mention-picker-empty">
            {loading ? '正在查找成员…' : '没有匹配的成员'}
          </div>
        ) : (
          options.map((option, index) => {
            const active = index === activeIndex
            if (option.kind === 'all') {
              return (
                <button
                  key="__all__"
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-active={active || undefined}
                  className={`cchat__mention-option${active ? ' cchat__mention-option--active' : ''}`}
                  onMouseEnter={() => onHover(index)}
                  onClick={() => onSelect(option)}
                >
                  <span className="cchat__mention-avatar cchat__mention-avatar--all" aria-hidden="true">@</span>
                  <span className="cchat__mention-option-main">
                    <span className="cchat__mention-option-name">{MENTION_ALL_LABEL}</span>
                    <span className="cchat__mention-option-sub">通知群内所有成员</span>
                  </span>
                </button>
              )
            }
            const { member } = option
            const shortId = formatShortUserId(member.publicId)
            return (
              <button
                key={member.publicId}
                type="button"
                role="option"
                aria-selected={active}
                data-active={active || undefined}
                className={`cchat__mention-option${active ? ' cchat__mention-option--active' : ''}`}
                onMouseEnter={() => onHover(index)}
                onClick={() => onSelect(option)}
              >
                <span className="cchat__mention-avatar-wrap">
                  <PickerAvatar nickname={member.nickname} avatarUrl={member.avatarUrl} />
                  {member.online ? <span className="cchat__mention-online-dot" title="当前在线" /> : null}
                </span>
                <span className="cchat__mention-option-main">
                  <span className="cchat__mention-option-top">
                    <span className="cchat__mention-option-name">{member.nickname}</span>
                    {shortId ? <span className="cchat__sender-id">{shortId}</span> : null}
                    {member.role === 'ADMIN' ? <span className="cchat__admin-badge">管理员</span> : null}
                  </span>
                </span>
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
