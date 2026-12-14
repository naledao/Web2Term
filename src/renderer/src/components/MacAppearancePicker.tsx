import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Popover } from '@base-ui/react/popover'
import { MAC_PALETTES, MAC_PALETTE_INFO, paletteTheme, resolvedPalette } from '@shared/mac-appearance'
import type { MacAppearance, MacPalette } from '@shared/mac-appearance'
import type { AppTheme } from '@shared/types'
import type { SettingsSave } from './settings/SettingsRow'
import { settingsError } from './settings/SettingsRow'
import MacIcon from './MacIcon'
import { layouts, type WorkspaceLayout as MacLayout } from '../workspace-layout'

export type { MacLayout }
const layoutNames = { split: '左右分栏', focus: '上下分栏', review: '代码审查', dual: '双终端' }
const layoutIcons = { split: 'PanelRight', focus: 'PanelBottom', review: 'FileDiff', dual: 'Columns2' } as const

export function PaletteChoices({ value, disabled, onChange }: {
  value: MacPalette; disabled: boolean; onChange(palette: MacPalette): void
}) {
  return <div className="mac-palettes" role="group" aria-label="外观主题">
    {MAC_PALETTES.map((id, i) => <button type="button" key={id} aria-disabled={disabled} aria-pressed={value === id}
      data-sample={id} title={`${MAC_PALETTE_INFO[id].name} · ⌥${i + 1}`} onClick={() => { if (!disabled) onChange(id) }}>
      <span className="mac-preview" data-palette={id} data-theme={paletteTheme(id)} aria-hidden="true">
        <i className="mac-preview__bar" /><i className="mac-preview__left" /><i className="mac-preview__chat" />
        <i className="mac-preview__right" />{value === id && <i className="mac-preview__check"><MacIcon name="Check" size={13} /></i>}
      </span>
      {MAC_PALETTE_INFO[id].name}
    </button>)}
  </div>
}

interface Props {
  appearance: MacAppearance
  theme: AppTheme
  container: RefObject<HTMLDivElement | null>
  layout: MacLayout
  session: boolean
  open: 'layout' | 'palette' | null
  blocked: boolean
  onOpen(open: Props['open']): void
  onLayout(layout: MacLayout): void
  onSettings(trigger: HTMLElement | null): void
  save: SettingsSave
}

export default function MacAppearancePicker({ appearance, theme, container, layout, session, open, blocked,
  onOpen, onLayout, onSettings, save }: Props) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const selected = resolvedPalette(appearance.palette, theme)

  const select = async (palette: MacPalette): Promise<void> => {
    if (pending || palette === appearance.palette) return
    setPending(true)
    setFailure('')
    try { await save({ macAppearance: { ...appearance, palette } }) }
    catch (error) { setFailure(settingsError(error, '无法保存外观设置。')) }
    finally { setPending(false) }
  }
  useEffect(() => {
    const shortcuts = (event: KeyboardEvent): void => {
      if (blocked || !event.altKey || event.metaKey || event.ctrlKey || event.repeat || event.isComposing ||
        event.defaultPrevented || !/^Digit[1-4]$/.test(event.code)) return
      // Option + number is a text input shortcut on macOS. Do not eat typed symbols.
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input,textarea,select,[role=dialog]:not(.mac-picker)'))) return
      const index = Number(event.code.slice(-1)) - 1
      if (event.shiftKey && !session) return
      event.preventDefault()
      if (event.shiftKey) onLayout(layouts[index])
      else void select(MAC_PALETTES[index])
    }
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  })

  return <>
  <Popover.Root open={open === 'layout'} modal={false} onOpenChange={next => onOpen(next ? 'layout' : null)}>
    <Popover.Trigger className="mac-picker-trigger mac-layout-trigger" disabled={!session}
      title={`切换布局 · ${layoutNames[layout]}`} aria-label={`工作区布局，当前${layoutNames[layout]}`}>
      <MacIcon name={layoutIcons[layout]} />{layoutNames[layout]}<MacIcon name="ChevronDown" size={13} />
    </Popover.Trigger>
    <Popover.Portal container={container}>
      <Popover.Positioner side="bottom" align="end" sideOffset={9} collisionPadding={12} positionMethod="fixed" className="mac-picker-positioner">
        <Popover.Popup className="mac-picker mac-layout-picker" aria-label="工作区布局">
          {layouts.map((id, index) => <button type="button" key={id} aria-pressed={layout === id}
            title={`${layoutNames[id]} · ⌥⇧${index + 1}`} onClick={() => { onLayout(id); onOpen(null) }}>
            <MacIcon name={layoutIcons[id]} />{layoutNames[id]}{layout === id && <MacIcon name="Check" size={15} />}
          </button>)}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>
  <Popover.Root open={open === 'palette'} modal={false} onOpenChange={next => onOpen(next ? 'palette' : null)}>
    <Popover.Trigger ref={trigger} className="mac-picker-trigger" title="切换外观主题" aria-label={`外观主题，当前 ${MAC_PALETTE_INFO[selected].name}`}>
      <i aria-hidden="true" />{MAC_PALETTE_INFO[selected].name}<MacIcon name="ChevronDown" size={13} />
    </Popover.Trigger>
    <Popover.Portal container={container}>
      <Popover.Positioner side="bottom" align="end" sideOffset={9} collisionPadding={12} positionMethod="fixed" className="mac-picker-positioner">
        <Popover.Popup className="mac-picker" aria-busy={pending}>
          <div className="mac-picker__head"><Popover.Title>外观主题</Popover.Title>
            <Popover.Close title="关闭" aria-label="关闭外观面板"><MacIcon name="X" /></Popover.Close></div>
          <PaletteChoices value={selected} disabled={pending} onChange={id => void select(id)} />
          <button type="button" className="mac-picker__prefs" onClick={() => { onOpen(null); onSettings(trigger.current) }}>
            <MacIcon name="Settings2" />外观设置…<MacIcon name="ChevronRight" size={14} />
          </button>
          {failure && <p role="alert">{failure}</p>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
    {failure && !open && <span className="mac-picker-error" role="alert">{failure}</span>}
  </Popover.Root>
  </>
}
