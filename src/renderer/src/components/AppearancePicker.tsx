import { useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Popover } from '@base-ui/react/popover'
import { PALETTES, PALETTE_INFO, paletteTheme, resolvedPalette } from '@shared/appearance'
import type { Appearance, Palette } from '@shared/appearance'
import type { AppTheme } from '@shared/types'
import type { SettingsSave } from './settings/SettingsRow'
import { settingsError } from './settings/SettingsRow'
import { layouts, type WorkspaceLayout } from '../workspace-layout'
import WorkspaceIcon from './WorkspaceIcon'

const layoutNames = { split: '左右分栏', focus: '上下分栏', review: '代码审查', dual: '双终端' }
const layoutIcons = { split: 'PanelRight', focus: 'PanelBottom', review: 'FileDiff', dual: 'Columns2' } as const

export function PaletteChoices({ value, disabled, onChange }: {
  value: Palette; disabled: boolean; onChange(palette: Palette): void
}) {
  return <div className="workbench-palettes" role="group" aria-label="外观主题">
    {PALETTES.map(id => <button type="button" key={id} aria-disabled={disabled} aria-pressed={value === id}
      data-sample={id} title={PALETTE_INFO[id].name} onClick={() => { if (!disabled) onChange(id) }}>
      <span className="workbench-preview" data-palette={id} data-theme={paletteTheme(id)} aria-hidden="true">
        <i className="workbench-preview__bar" /><i className="workbench-preview__left" /><i className="workbench-preview__chat" />
        <i className="workbench-preview__right" />{value === id && <i className="workbench-preview__check"><WorkspaceIcon name="Check" size={13} /></i>}
      </span>
      {PALETTE_INFO[id].name}
    </button>)}
  </div>
}

interface Props {
  appearance: Appearance
  theme: AppTheme
  container: RefObject<HTMLDivElement | null>
  layout: WorkspaceLayout
  session: boolean
  open: 'layout' | 'palette' | null
  onOpen(open: Props['open']): void
  onLayout(layout: WorkspaceLayout): void
  onSettings(trigger: HTMLElement | null): void
  save: SettingsSave
}

export default function AppearancePicker({ appearance, theme, container, layout, session, open,
  onOpen, onLayout, onSettings, save }: Props) {
  const layoutTrigger = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const openingSettings = useRef(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const selected = resolvedPalette(appearance.palette, theme)
  const selectedName = PALETTE_INFO[selected].name

  const select = async (palette: Palette): Promise<void> => {
    if (pending || palette === appearance.palette) return
    setPending(true)
    setFailure('')
    try { await save({ appearance: { ...appearance, palette } }) }
    catch (error) { setFailure(settingsError(error, '无法保存外观设置。')) }
    finally { setPending(false) }
  }

  return <>
  <Popover.Root open={open === 'layout'} modal={false} onOpenChange={next => onOpen(next ? 'layout' : null)}>
    <Popover.Trigger ref={layoutTrigger} className="workbench-picker-trigger workbench-layout-trigger" disabled={!session}
      title={`切换布局 · ${layoutNames[layout]}`} aria-label={`工作区布局，当前${layoutNames[layout]}`}>
      <WorkspaceIcon name={layoutIcons[layout]} />{layoutNames[layout]}<WorkspaceIcon name="ChevronDown" size={13} />
    </Popover.Trigger>
    <Popover.Portal container={container}>
      <Popover.Positioner side="bottom" align="end" sideOffset={9} collisionPadding={12} positionMethod="fixed" className="workbench-picker-positioner">
        <Popover.Popup finalFocus={layoutTrigger} className="workbench-picker workbench-layout-picker" aria-label="工作区布局">
          {layouts.map(id => <button type="button" key={id} aria-pressed={layout === id}
            title={layoutNames[id]} onClick={() => { onLayout(id); onOpen(null) }}>
            <WorkspaceIcon name={layoutIcons[id]} />{layoutNames[id]}{layout === id && <WorkspaceIcon name="Check" size={15} />}
          </button>)}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>
  <Popover.Root open={open === 'palette'} modal={false} onOpenChange={next => {
    if (next) openingSettings.current = false
    onOpen(next ? 'palette' : null)
  }}>
    <Popover.Trigger ref={trigger} className="workbench-picker-trigger" title="切换外观主题" aria-label={`外观主题，当前 ${selectedName}`}>
      <i aria-hidden="true" />{selectedName}<WorkspaceIcon name="ChevronDown" size={13} />
    </Popover.Trigger>
    <Popover.Portal container={container}>
      <Popover.Positioner side="bottom" align="end" sideOffset={9} collisionPadding={12} positionMethod="fixed" className="workbench-picker-positioner">
        <Popover.Popup finalFocus={() => !openingSettings.current} className="workbench-picker" aria-busy={pending}>
          <div className="workbench-picker__head"><Popover.Title>外观主题</Popover.Title>
            <Popover.Close title="关闭" aria-label="关闭外观面板"><WorkspaceIcon name="X" /></Popover.Close></div>
          <PaletteChoices value={selected} disabled={pending} onChange={id => void select(id)} />
          <button type="button" className="workbench-picker__prefs" onClick={() => { openingSettings.current = true; onOpen(null); onSettings(trigger.current) }}>
            <WorkspaceIcon name="Settings2" />外观设置…<WorkspaceIcon name="ChevronRight" size={14} />
          </button>
          {failure && <p role="alert">{failure}</p>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
    {failure && !open && <span className="workbench-picker-error" role="alert">{failure}</span>}
  </Popover.Root>
  </>
}
