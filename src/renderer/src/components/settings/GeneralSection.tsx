import { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import AvatarEditor from 'react-avatar-editor'
import type { AvatarEditorRef } from 'react-avatar-editor'
import { CHAT_PLATFORMS } from '@shared/platforms'
import { focusPlatformLabels } from '@shared/focus-chat'
import type { AppSettingsPatch } from '@shared/types'
import { MAC_PALETTE_INFO, defaultPalette, resolvedPalette, themeBackgroundUrl, type ThemeBackgroundHistoryItem } from '@shared/mac-appearance'
import { readThemeBackgroundFile } from '../../theme-background-image'
import { PaletteChoices } from '../MacAppearancePicker'
import SettingsIcon from './SettingsIcon'
import SettingsRow, { SettingsGroup, settingsError, useSettingsActivity } from './SettingsRow'
import type { SectionProps } from './SettingsRow'

type ImmediateField = 'theme' | 'themeBackground' | 'defaultPlatformId' | 'defaultChatView' | 'loadAllSessionPagesOnStartup'
type AvatarDraft = { image: string; x: number; y: number; scale: number }

export default function GeneralSection({ settings, save, report, transparencyPreview, setTransparencyPreview }: SectionProps & { transparencyPreview?: number | null; setTransparencyPreview?: (value: number | null) => void }): JSX.Element {
  const [avatar, setAvatar] = useState<AvatarDraft | null>(null)
  const [readingAvatar, setReadingAvatar] = useState(false)
  const [readingBackground, setReadingBackground] = useState(false)
  const [openingBackgroundFolder, setOpeningBackgroundFolder] = useState(false)
  const [backgroundHistory, setBackgroundHistory] = useState<ThemeBackgroundHistoryItem[]>([])
  const [pending, setPending] = useState<ImmediateField | 'avatar' | null>(null)
  const [editing, setEditing] = useState<AppSettingsPatch>({})
  const [saved, setSaved] = useState<ImmediateField | 'avatar' | null>(null)
  const [failure, setFailure] = useState<{ field: ImmediateField | 'avatar'; message: string } | null>(null)
  const editor = useRef<AvatarEditorRef>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const backgroundInput = useRef<HTMLInputElement>(null)
  const disabled = pending !== null || readingAvatar || readingBackground || openingBackgroundFolder
  const view = { ...settings, ...editing }
  const appearance = view.macAppearance
  const palette = appearance && resolvedPalette(appearance.palette, view.theme)
  const selectedPalette = palette ?? defaultPalette(view.theme)
  const currentTransparency = transparencyPreview ?? appearance?.transparency ?? (appearance?.reduceTransparency ? 0 : 100)
  const backgroundFileName = palette && view.themeBackground?.palette === selectedPalette ? view.themeBackground.fileName : null
  const backgroundUrl = backgroundFileName ? themeBackgroundUrl(backgroundFileName) : null
  useSettingsActivity(report, !!avatar, disabled)
  useEffect(() => {
    if (!saved) return
    const timeout = window.setTimeout(() => setSaved(null), 2000)
    return () => window.clearTimeout(timeout)
  }, [saved])
  useEffect(() => {
    if (!appearance) { setBackgroundHistory([]); return }
    let alive = true
    void window.api.listThemeBackgroundHistory(selectedPalette).then(items => { if (alive) setBackgroundHistory(items) }).catch(() => { if (alive) setBackgroundHistory([]) })
    return () => { alive = false }
  }, [selectedPalette, saved, appearance])

  const persist = async (field: ImmediateField | 'avatar', patch: AppSettingsPatch): Promise<void> => {
    if (pending !== null || readingAvatar || (readingBackground && field !== 'themeBackground')) return
    setPending(field)
    if (field !== 'avatar') setEditing(patch)
    setSaved(null)
    setFailure(null)
    try {
      await save(patch)
      if (field === 'avatar') setAvatar(null)
      setSaved(field)
    } catch (error) {
      setFailure({ field, message: settingsError(error, '保存失败，请重试。') })
    } finally {
      setEditing({})
      setPending(null)
    }
  }

  const status = (field: ImmediateField | 'avatar') => <span className="preferences-flash" role="status">
    {pending === field ? '保存中…' : saved === field ? '已保存' : null}
    {failure?.field === field ? <span className="preferences-error">{failure.message}</span> : null}
  </span>

  const setBackgroundFromFile = async (file: File): Promise<void> => {
    if (!palette) return
    setReadingBackground(true); setFailure(null); setSaved(null)
    try {
      const bytes = await readThemeBackgroundFile(file)
      await persist('themeBackground', { themeBackgroundImport: { palette: selectedPalette, bytes } })
    } catch (error) {
      setFailure({ field: 'themeBackground', message: settingsError(error, '无法读取背景图片。') })
    } finally { setReadingBackground(false) }
  }

  const openBackgroundFolder = async (): Promise<void> => {
    if (disabled) return
    setOpeningBackgroundFolder(true)
    setFailure(null)
    try {
      await window.api.openThemeBackgroundFolder()
    } catch (error) {
      setFailure({ field: 'themeBackground', message: settingsError(error, '打开图片文件夹失败，请重试。') })
    } finally {
      setOpeningBackgroundFolder(false)
    }
  }

  const saveAvatar = (): void => {
    if (!avatar || !editor.current) return
    try {
      const userAvatarDataUrl = editor.current.getImageScaledToCanvas().toDataURL('image/png')
      void persist('avatar', {
        userAvatarDataUrl, userAvatarSourceDataUrl: avatar.image,
        userAvatarPositionX: avatar.x * 100, userAvatarPositionY: avatar.y * 100, userAvatarScale: avatar.scale
      })
    } catch {
      setFailure({ field: 'avatar', message: '无法读取裁切结果，请重新选择图片。' })
    }
  }

  return <>
    <SettingsGroup title="外观">
      {appearance ? <>
        <SettingsRow title="界面主题" target="theme" status={status('theme')}>
          <PaletteChoices value={resolvedPalette(appearance.palette, view.theme)}
            disabled={disabled} onChange={palette => void persist('theme', { macAppearance: { ...appearance, palette } })} />
        </SettingsRow>
        <SettingsRow title="跟随系统外观" htmlFor="mac-system" description="浅色 Mist，深色 Orbit">
          <input id="mac-system" type="checkbox" role="switch" disabled={disabled} checked={appearance.palette === 'system'}
            onChange={event => void persist('theme', { macAppearance: { ...appearance, palette: event.target.checked ? 'system' : defaultPalette(view.theme) } })} />
        </SettingsRow>
        <SettingsRow title="主题背景" target="theme-background" status={status('themeBackground')}
          description={`${MAC_PALETTE_INFO[selectedPalette].name} · ${backgroundFileName ? '自定义背景' : '默认背景'}${currentTransparency === 0 ? ' · 已隐藏' : ''}`}>
          {backgroundUrl ? <img className="preferences-theme-background" src={backgroundUrl} alt={`${MAC_PALETTE_INFO[selectedPalette].name} 背景预览`} /> : null}
          <button type="button" disabled={disabled} onClick={() => backgroundInput.current?.click()}>选择图片…</button>
          <button type="button" disabled={disabled} title="打开背景图片保存目录" onClick={() => void openBackgroundFolder()}>打开文件夹</button>
          {backgroundFileName ? <button type="button" disabled={disabled} onClick={() => void persist('themeBackground', { themeBackground: { palette: selectedPalette, fileName: null } })}>恢复默认</button> : null}
          <input ref={backgroundInput} hidden type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp" onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void setBackgroundFromFile(file) }} />
          {backgroundHistory.length ? <div className="preferences-theme-background-history">{backgroundHistory.map(item => <span key={item.id}>
            <button type="button" title="应用此背景" disabled={disabled} onClick={() => void persist('themeBackground', { themeBackground: { palette: selectedPalette, fileName: item.fileName } })}><img src={themeBackgroundUrl(item.fileName)} alt="" /></button>
            <button type="button" className="preferences-danger" title="删除此背景" disabled={disabled} onClick={async () => setBackgroundHistory(await window.api.removeThemeBackgroundHistory(selectedPalette, item.id))}>×</button>
          </span>)}</div> : null}
        </SettingsRow>
        <SettingsRow title={`透明度 ${currentTransparency}%`} htmlFor="mac-transparency" description="0% 最不透明，100% 保留完整背景透明度。">
          <input id="mac-transparency" type="range" min="0" max="100" step="1" value={currentTransparency} disabled={disabled}
            onInput={event => setTransparencyPreview?.(Number(event.currentTarget.value))}
            onChange={event => { const value = Number(event.currentTarget.value); setTransparencyPreview?.(null); void persist('theme', { macAppearance: { ...appearance, transparency: value, reduceTransparency: value === 0 } }) }} />
        </SettingsRow>
        <SettingsRow htmlFor="mac-largeText" title="放大对话和终端文字">
          <input id="mac-largeText" type="checkbox" role="switch" disabled={disabled} checked={appearance.largeText}
            onChange={event => void persist('theme', { macAppearance: { ...appearance, largeText: event.target.checked } })} />
        </SettingsRow>
      </> : <SettingsRow title="界面主题" target="theme" description="切换后立即生效。" status={status('theme')}>
        <div className="preferences-segment" role="group" aria-label="界面主题">
          <button type="button" disabled={disabled} aria-pressed={view.theme === 'light'} onClick={() => void persist('theme', { theme: 'light' })}><SettingsIcon name="light" />浅色</button>
          <button type="button" disabled={disabled} aria-pressed={view.theme === 'dark'} onClick={() => void persist('theme', { theme: 'dark' })}><SettingsIcon name="dark" />深色</button>
        </div>
      </SettingsRow>}
      <SettingsRow title="对话头像" target="avatar" description="显示在本机的对话中。" status={status('avatar')}>
        {settings.userAvatarDataUrl ? <img className="preferences-avatar" src={settings.userAvatarDataUrl} alt="当前本机对话头像" />
          : <span className="preferences-avatar preferences-avatar--empty"><SettingsIcon name="account" /></span>}
        <button type="button" disabled={disabled} onClick={() => fileInput.current?.click()}>更换头像</button>
        {settings.userAvatarDataUrl || settings.userAvatarSourceDataUrl ? <button type="button" className="preferences-danger" disabled={disabled}
          onClick={() => void persist('avatar', {
            userAvatarDataUrl: '', userAvatarSourceDataUrl: '', userAvatarPositionX: 50, userAvatarPositionY: 50, userAvatarScale: 1
          })}>移除</button> : null}
        <input ref={fileInput} hidden type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!file) return
          setReadingAvatar(true)
          setFailure(null)
          const reader = new FileReader()
          reader.onload = () => {
            if (typeof reader.result === 'string') setAvatar({ image: reader.result, x: .5, y: .5, scale: 1 })
          }
          reader.onerror = () => setFailure({ field: 'avatar', message: '无法读取图片，请重新选择。' })
          reader.onloadend = () => setReadingAvatar(false)
          reader.readAsDataURL(file)
        }} />
      </SettingsRow>
      {avatar ? <div className="preferences-avatar-editor" aria-label="裁切头像">
        <div onWheel={event => {
          if (!disabled) setAvatar(current => current && ({
            ...current, scale: Math.max(1, Math.min(4, current.scale + (event.deltaY < 0 ? .08 : -.08)))
          }))
        }}>
          <AvatarEditor ref={editor} image={avatar.image} width={176} height={176} border={14} borderRadius={88}
            scale={avatar.scale} position={{ x: avatar.x, y: avatar.y }} color={[24, 28, 36, 0.62]}
            onPositionChange={({ x, y }) => {
              if (!disabled) setAvatar(current => current && ({ ...current, x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) }))
            }} />
        </div>
        <div className="preferences-avatar-editor__tools">
          <p className="preferences-description">拖动或使用滑块调整圆形裁切范围。</p>
          <label>缩放 {Math.round(avatar.scale * 100)}%<input type="range" min="1" max="4" step=".01" value={avatar.scale}
            disabled={disabled} onChange={event => { const scale = Number(event.target.value); setAvatar({ ...avatar, scale }) }} /></label>
          <label>水平位置<input type="range" min="0" max="1" step=".01" value={avatar.x} disabled={disabled}
            onChange={event => setAvatar({ ...avatar, x: Number(event.target.value) })} /></label>
          <label>垂直位置<input type="range" min="0" max="1" step=".01" value={avatar.y} disabled={disabled}
            onChange={event => setAvatar({ ...avatar, y: Number(event.target.value) })} /></label>
          <div className="preferences-actions">
            <button type="button" disabled={disabled} onClick={() => setAvatar(null)}>取消</button>
            <button type="button" className="preferences-primary" disabled={disabled} onClick={saveAvatar}>使用此头像</button>
          </div>
        </div>
      </div> : null}
    </SettingsGroup>
    <SettingsGroup title="新对话">
      <SettingsRow title="默认平台" target="default-platform" htmlFor="settings-default-platform" description="新建对话时预选的平台。" status={status('defaultPlatformId')}>
        <select id="settings-default-platform" value={view.defaultPlatformId} disabled={disabled}
          onChange={event => void persist('defaultPlatformId', { defaultPlatformId: event.target.value })}>
          {CHAT_PLATFORMS.map(platform => <option key={platform.id} value={platform.id}>{platform.label}</option>)}
        </select>
      </SettingsRow>
      <SettingsRow title="默认对话视图" target="default-view" htmlFor="settings-default-view" status={status('defaultChatView')}
        description={<span title={`专注对话支持 ${focusPlatformLabels()}。`}>平台不支持专注对话时，会打开原始网页。</span>}>
        <select id="settings-default-view" value={view.defaultChatView} disabled={disabled}
          onChange={event => void persist('defaultChatView', { defaultChatView: event.target.value === 'focus' ? 'focus' : event.target.value === 'local' ? 'local' : 'original' })}>
          <option value="original">原始页面</option><option value="local">会话摘要</option><option value="focus">专注对话</option>
        </select>
      </SettingsRow>
    </SettingsGroup>
    <SettingsGroup title="启动">
      <SettingsRow title="对话网页加载方式" target="startup" htmlFor="settings-load-pages" status={status('loadAllSessionPagesOnStartup')}
        description="按需加载会在打开对话时加载网页。下次启动时生效。">
        <select id="settings-load-pages" value={view.loadAllSessionPagesOnStartup ? 'all' : 'lazy'} disabled={disabled}
          onChange={event => void persist('loadAllSessionPagesOnStartup', { loadAllSessionPagesOnStartup: event.target.value === 'all' })}>
          <option value="lazy">按需加载（推荐）</option><option value="all">全部加载</option>
        </select>
      </SettingsRow>
    </SettingsGroup>
  </>
}
