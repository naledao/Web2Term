import { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import AvatarEditor from 'react-avatar-editor'
import type { AvatarEditorRef } from 'react-avatar-editor'
import { CHAT_PLATFORMS } from '@shared/platforms'
import { focusPlatformLabels } from '@shared/focus-chat'
import type { AppSettingsPatch } from '@shared/types'
import { defaultPalette, PALETTE_INFO, resolvedPalette } from '@shared/appearance'
import { PaletteChoices } from '../AppearancePicker'
import SettingsIcon from './SettingsIcon'
import SettingsRow, { SettingsGroup, settingsError, useSettingsActivity } from './SettingsRow'
import type { SectionProps } from './SettingsRow'
import { readThemeBackgroundFile } from '../../theme-background-image'

type ImmediateField = 'theme' | 'themeBackground' | 'defaultPlatformId' | 'defaultChatView' | 'loadAllSessionPagesOnStartup'
type AvatarDraft = { image: string; x: number; y: number; scale: number }

export default function GeneralSection({ settings, save, report }: SectionProps): JSX.Element {
  const [avatar, setAvatar] = useState<AvatarDraft | null>(null)
  const [readingAvatar, setReadingAvatar] = useState(false)
  const [readingBackground, setReadingBackground] = useState(false)
  const [pending, setPending] = useState<ImmediateField | 'avatar' | null>(null)
  const [editing, setEditing] = useState<AppSettingsPatch>({})
  const [saved, setSaved] = useState<ImmediateField | 'avatar' | null>(null)
  const [failure, setFailure] = useState<{ field: ImmediateField | 'avatar'; message: string } | null>(null)
  const editor = useRef<AvatarEditorRef>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const backgroundInput = useRef<HTMLInputElement>(null)
  const disabled = pending !== null || readingAvatar || readingBackground
  const view = { ...settings, ...editing }
  const appearance = view.appearance
  const palette = resolvedPalette(appearance.palette, view.theme)
  const customBackground = view.themeBackground?.palette === palette ? view.themeBackground.dataUrl : null
  useSettingsActivity(report, !!avatar, disabled)
  useEffect(() => {
    if (!saved) return
    const timeout = window.setTimeout(() => setSaved(null), 2000)
    return () => window.clearTimeout(timeout)
  }, [saved])

  const persist = async (field: ImmediateField | 'avatar', patch: AppSettingsPatch): Promise<void> => {
    if (disabled) return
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
    {pending === field ? '保存中…' : field === 'themeBackground' && readingBackground ? '读取图片中…' : saved === field ? '已保存' : null}
    {failure?.field === field ? <span className="preferences-error">{failure.message}</span> : null}
  </span>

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

  const setBackgroundFromFile = async (file: File): Promise<void> => {
    setReadingBackground(true)
    setFailure(null)
    setSaved(null)
    try {
      const dataUrl = await readThemeBackgroundFile(file)
      await persist('themeBackground', { themeBackground: { palette, dataUrl } })
    } catch (error) {
      setFailure({ field: 'themeBackground', message: settingsError(error, '无法读取背景图片。') })
    } finally { setReadingBackground(false) }
  }

  return <>
    <SettingsGroup title="外观">
      <SettingsRow title="界面主题" target="theme" status={status('theme')}>
        <PaletteChoices value={palette}
          disabled={disabled} onChange={palette => void persist('theme', { appearance: { ...appearance, palette } })} />
      </SettingsRow>
      <SettingsRow title="跟随系统外观" htmlFor="workbench-system" description="浅色 Mist，深色 Orbit">
        <input id="workbench-system" type="checkbox" role="switch" disabled={disabled} checked={appearance.palette === 'system'}
          onChange={event => void persist('theme', { appearance: { ...appearance, palette: event.target.checked ? 'system' : defaultPalette(view.theme) } })} />
      </SettingsRow>
      <SettingsRow title="主题背景" target="theme-background" status={status('themeBackground')}
        description={`${PALETTE_INFO[palette].name} · ${customBackground ? '自定义背景' : '默认背景'}${appearance.reduceTransparency ? ' · 降低透明度开启时隐藏' : ''}`}>
        {customBackground ? <img className="preferences-theme-background" src={customBackground} alt={`${PALETTE_INFO[palette].name} 背景预览`} /> : null}
        <button type="button" disabled={disabled} onClick={() => backgroundInput.current?.click()}>选择图片…</button>
        {customBackground ? <button type="button" disabled={disabled}
          onClick={() => void persist('themeBackground', { themeBackground: { palette, dataUrl: null } })}>恢复默认</button> : null}
        <input ref={backgroundInput} hidden type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp" onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file && !disabled) void setBackgroundFromFile(file)
        }} />
      </SettingsRow>
      {(['reduceTransparency', 'largeText'] as const).map(key => <SettingsRow key={key} htmlFor={`workbench-${key}`}
        title={key === 'reduceTransparency' ? '降低透明度' : '放大对话和终端文字'}>
        <input id={`workbench-${key}`} type="checkbox" role="switch" disabled={disabled} checked={appearance[key]}
          onChange={event => void persist('theme', { appearance: { ...appearance, [key]: event.target.checked } })} />
      </SettingsRow>)}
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
