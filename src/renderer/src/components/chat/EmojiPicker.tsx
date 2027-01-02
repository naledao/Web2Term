import { useRef, useState, type JSX, type KeyboardEvent, type RefObject } from 'react'
import { Popover } from '@base-ui/react/popover'
import WorkspaceIcon from '../WorkspaceIcon'
import { emojiGroups, emojiLabel, recentEmoji, searchEmoji } from './emoji'

type Group = keyof typeof emojiGroups
const groups = Object.keys(emojiGroups) as Group[]

function readRecent(key: string): string[] {
  try {
    return recentEmoji(JSON.parse(localStorage.getItem(key) ?? '[]'))
  } catch {
    return []
  }
}

export default function EmojiPicker({ accountKey, container, disabled, onPick }: {
  accountKey: string
  container: RefObject<HTMLDivElement | null>
  disabled: boolean
  onPick: (symbol: string) => void
}): JSX.Element {
  const storageKey = `community-chat:recent-emoji:${accountKey}`
  const [recent, setRecent] = useState(() => readRecent(storageKey))
  const [open, setOpen] = useState(false)
  const [group, setGroup] = useState<Group>('表情')
  const [query, setQuery] = useState('')
  const gridRef = useRef<HTMLDivElement>(null)
  const searching = Boolean(query.trim())
  const symbols = searching ? searchEmoji(query) : Object.keys(emojiGroups[group])

  function pick(symbol: string): void {
    if (disabled) return
    setOpen(false)
    onPick(symbol)
    const next = recentEmoji([symbol, ...recent])
    setRecent(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      // Recent picks still work for this window when storage is unavailable.
    }
  }

  function renderEmoji(symbol: string): JSX.Element {
    const label = emojiLabel(symbol)
    return (
      <button type="button" key={symbol} title={label} aria-label={label} onClick={() => pick(symbol)}>
        {symbol}
      </button>
    )
  }

  function navigateGrid(event: KeyboardEvent<HTMLDivElement>): void {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 }
    if (!(event.key in offsets)) return
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    event.preventDefault()
    buttons[index + offsets[event.key]]?.focus()
  }

  return (
    <Popover.Root modal={false} open={open} onOpenChange={next => {
      if (next) setQuery('')
      setOpen(next)
    }}>
      <Popover.Trigger className="cchat__icon-btn" title="插入表情" aria-label="插入表情" disabled={disabled}>
        <WorkspaceIcon name="Smile" size={18} />
      </Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Positioner className="cchat__emoji-positioner" positionMethod="fixed" side="top" align="start" sideOffset={10} collisionPadding={10}>
          <Popover.Popup className="cchat__emoji" aria-label="选择表情">
            <label className="cchat__emoji-search">
              <WorkspaceIcon name="Search" size={15} />
              <input
                type="search"
                aria-label="搜索表情"
                placeholder="搜索表情"
                value={query}
                onChange={event => setQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || !symbols.length) return
                  if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    gridRef.current?.querySelector('button')?.focus()
                  } else if (event.key === 'Enter' && searching) {
                    event.preventDefault()
                    pick(symbols[0])
                  }
                }}
              />
            </label>
            {!searching && recent.length > 0 && (
              <div>
                <div className="cchat__emoji-heading">最近使用</div>
                <div className="cchat__emoji-grid" onKeyDown={navigateGrid}>{recent.map(renderEmoji)}</div>
              </div>
            )}
            {!searching && (
              <div className="cchat__emoji-groups" role="group" aria-label="表情分类">
                {groups.map(name => (
                  <button key={name} type="button" aria-pressed={group === name} onClick={() => setGroup(name)}>
                    {name}
                  </button>
                ))}
              </div>
            )}
            {symbols.length ? (
              <div className="cchat__emoji-grid" ref={gridRef} key={searching ? query : group} onKeyDown={navigateGrid}>
                {symbols.map(renderEmoji)}
              </div>
            ) : (
              <div className="cchat__emoji-empty" role="status">没有找到表情，试试“笑”或“点赞”</div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
