import AppPopover from './components/AppPopover'
import { requestUpdateInstall } from './update-drafts'
import { clearGroupDraftAndCache } from './group-drafts'
import { clearImportedDrafts, noteDrafts } from './note-drafts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactElement } from 'react'
import type { AppInfo, AppSettings, AppSettingsPatch, ManagedSessionSummary, SshTransferTask, UpdateStatus, WorkspaceState, WorkspaceProject } from '../../shared/types'
import type { PortableRecoveryItem } from '@shared/portable-workspace'
import type { CommunityChatBadgeState } from '../../shared/community-chat'
import type { GroupSnapshot, GroupSummary } from '../../shared/group-chat'
import WorkspaceNavigation from './components/WorkspaceNavigation'
import WorkspaceProjectDialog from './components/WorkspaceProjectDialog'
import GroupChatView, { GroupTabStrip } from './components/GroupChatView'
import { QuestionShortcutButton, type QuestionShortcut } from './components/QuestionModal'
import { CreateGroupDialog } from './components/GroupDialogs'
import App from './App'
import { ToolWindowsProvider, ToolWindowsHost } from './components/ToolWindows'
import Web2termDeviceDialog from './components/Web2termDeviceDialog'
import ConfirmDialog from './components/ConfirmDialog'
import NewSessionPopover from './components/NewSessionPopover'
import Web2termWordmark from './components/Web2termWordmark'
import ReleaseNotes from './components/ReleaseNotes'
import Feedback from './components/Feedback'
import AccountEntry from './components/account/AccountEntry'
import LoginDialog, { LogoutDialog } from './components/account/LoginDialog'
import { useBackendAccount } from './components/account/useBackendAccount'
import SettingsDialog from './components/settings/SettingsDialog'
import type { SettingsSection } from './components/settings/SettingsRow'
import { discardSessionFocusDrafts } from './focus-drafts'
import { DEFAULT_APPEARANCE, PALETTE_INFO, resolvedPalette, themeBackgroundUrl } from '@shared/appearance'
import AppearancePicker from './components/AppearancePicker'
import { subscribeWithSnapshot } from './subscribe-with-snapshot'
import { useCollapseMotion } from './use-collapse-motion'
import { readLayout, sessionLayoutKey, type WorkspaceLayout } from './workspace-layout'
import WorkspaceIcon from './components/WorkspaceIcon'
import { copyThemeBackgroundImage } from './theme-background-image'
import { validFocusImageTarget } from '@shared/focus-image-download'
import './assets/workspace-empty.css'
import './assets/workspace-brand.css'
import './assets/workspace-updates.css'
import './assets/workspace-titlebar.css'

const INITIAL_WORKSPACE: WorkspaceState = {
  view: 'manager',
  sessionId: null,
  windowVisible: false,
  openSshDialog: false,
  backgroundTasksFocus: null
}

const NAV_MIN_WIDTH = 240
const NAV_MAX_WIDTH = 420
type LoginOrigin = 'workspace' | 'devices' | 'settings'

function formatBytes(bytes: number): string {
  const value = Math.max(0, bytes)
  if (value < 1024) return `${value} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value
  let index = -1
  do {
    size /= 1024
    index += 1
  } while (size >= 1024 && index < units.length - 1)
  return `${size >= 10 ? size.toFixed(1) : size.toFixed(2)} ${units[index]}`
}

function transferStatus(item: SshTransferTask, percent: number): string {
  if (item.status === 'completed') return '已完成'
  if (item.status === 'cancelled') return '已取消'
  if (item.status === 'failed') return '失败'
  return item.total > 0 ? `${percent}%` : '准备中…'
}

function formatTransferDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  const rounded = Math.ceil(seconds)
  if (rounded < 60) return `${rounded} 秒`
  const minutes = Math.floor(rounded / 60)
  const rest = rounded % 60
  return rest > 0 ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`
}


export default function WorkspaceApp(): ReactElement {
  const workspaceRoot = useRef<HTMLDivElement>(null)
  const handledBackgroundFocusRef = useRef(0)
  const shouldHandleBackgroundTasksFocus = useCallback((nonce: number): boolean => nonce > handledBackgroundFocusRef.current, [])
  const onBackgroundTasksFocusHandled = useCallback((nonce: number): void => {
    handledBackgroundFocusRef.current = Math.max(handledBackgroundFocusRef.current, nonce)
  }, [])
  const [workspace, setWorkspace] = useState<WorkspaceState>(INITIAL_WORKSPACE)
  const [sessions, setSessions] = useState<ManagedSessionSummary[]>([])
  const [groups, setGroups] = useState<GroupSummary[]>([])
  const [groupSnapshot, setGroupSnapshot] = useState<GroupSnapshot | null>(null)
  const [createGroupProjectId, setCreateGroupProjectId] = useState<string | null | undefined>(undefined)
  const [addAgentGroupId, setAddAgentGroupId] = useState<string | null>(null)
  const [groupQuestionShortcut, setGroupQuestionShortcut] = useState<QuestionShortcut | null>(null)
  const [pendingExpandSession, setPendingExpandSession] = useState<ManagedSessionSummary | null>(null)
  const [pendingDissolveGroup, setPendingDissolveGroup] = useState<GroupSummary | null>(null)
  const [pendingArchiveGroup, setPendingArchiveGroup] = useState<GroupSummary | null>(null)
  const [projects, setProjects] = useState<WorkspaceProject[]>([])
  const [projectEditor, setProjectEditor] = useState<{ project: WorkspaceProject | null } | null>(null)
  const [pendingProjectDelete, setPendingProjectDelete] = useState<WorkspaceProject | null>(null)
  const removeProjectTrigger = useRef<HTMLButtonElement | null>(null)
  const [movingSession, setMovingSession] = useState<ManagedSessionSummary | null>(null)
  const [moveTarget, setMoveTarget] = useState('')
  const [projectBusy, setProjectBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const [navigationError, setNavigationError] = useState('')
  const [transfers, setTransfers] = useState<SshTransferTask[]>([])
  const [transfersOpen, setTransfersOpen] = useState(false)
  const [newSessionOpen, setNewSessionOpen] = useState(false)
  const [newSessionProjectId, setNewSessionProjectId] = useState<string | null>(null)
  const newSessionTrigger = useRef<HTMLElement | null>(null)
  const [web2termDeviceDialogOpen, setWeb2termDeviceDialogOpen] = useState(false)
  const [web2termChatCreation, setWeb2termChatCreation] = useState<{ projectId: string | null } | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<ManagedSessionSummary | null>(null)
  const deleteSessionTrigger = useRef<HTMLButtonElement | null>(null)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const appVersion = appInfo?.version ?? ''
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [chatBadge, setChatBadge] = useState<CommunityChatBadgeState>({ unreadCount: 0, unreadMentionCount: 0, onlineUsers: 0, connectionStatus: 'disconnected' })
  const { auth, error: authError, refresh: refreshAuth } = useBackendAccount()
  useEffect(() => {
    let alive = true
    void window.api.getCommunityChatBadge().then(state => { if (alive) setChatBadge(state) }).catch(() => undefined)
    const unsubscribe = window.api.onCommunityChatEvent(event => {
      if (event.type === 'badge.updated') setChatBadge(event.badge)
    })
    return () => { alive = false; unsubscribe() }
  }, [])
  const isAdmin = auth?.status === 'signed-in' && auth.user?.role === 'ADMIN'
  const [adminOpening, setAdminOpening] = useState(false)
  const openAdmin = async (): Promise<void> => {
    if (adminOpening) return
    setAdminOpening(true)
    try { if (!await window.api.openAdminWindow()) void refreshAuth() }
    catch { /* A subsequent click can retry opening the administration window. */ }
    finally { setAdminOpening(false) }
  }
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [settingsError, setSettingsError] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general')
  const [transparencyPreview, setTransparencyPreview] = useState<number | null>(null)
  const settingsTrigger = useRef<HTMLElement | null>(null)
  const settingsQueue = useRef<Promise<void>>(Promise.resolve())
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [loginRequest, setLoginRequest] = useState<{ origin: LoginOrigin; trigger: HTMLElement | null; email?: string } | null>(null)
  const [logoutRequest, setLogoutRequest] = useState<{ origin: 'workspace' | 'settings'; trigger: HTMLElement | null } | null>(null)
  const theme = settings?.theme ?? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  useEffect(() => window.api.onTerminalNotesAccountChanged(clearImportedDrafts), [])
  const appearance = settings?.appearance ?? DEFAULT_APPEARANCE
  const transparency = transparencyPreview ?? appearance.transparency
  const palette = resolvedPalette(appearance.palette, theme)
  const themeBackground = settings?.themeBackground?.palette === palette ? settings.themeBackground.fileName : null
  const [backgroundNotice, setBackgroundNotice] = useState<{ text: string; error?: boolean; working?: boolean } | null>(null)
  const backgroundMenu = useRef(false)
  const [appearanceOpen, setAppearanceOpen] = useState<'layout' | 'palette' | null>(null)
  const [layouts, setLayouts] = useState<Record<string, WorkspaceLayout>>({})
  const layout = useMemo(() => workspace.sessionId ? layouts[workspace.sessionId] ?? readLayout(workspace.sessionId) : 'split',
    [layouts, workspace.sessionId])
  const selectLayout = (next: WorkspaceLayout): void => {
    const id = workspace.sessionId
    if (!id) return
    setLayouts(previous => ({ ...previous, [id]: next }))
    try { localStorage.setItem(sessionLayoutKey('layout.workspace', id), next) } catch { /* Keep the in-memory selection. */ }
  }

  const refreshSettings = useCallback((): void => {
    const request = settingsQueue.current.then(async () => {
      try {
        setSettings(await window.api.getSettings())
        setSettingsError('')
      } catch { setSettingsError('读取设置失败，请重试。') }
    })
    settingsQueue.current = request
  }, [])
  const runSettingsUpdate = useCallback((update: () => Promise<AppSettings>): Promise<AppSettings> => {
    const request = settingsQueue.current.then(async () => {
      const next = await update()
      setSettings(next)
      return next
    })
    settingsQueue.current = request.then(() => {}, () => {})
    return request
  }, [])
  const saveSettings = useCallback((patch: AppSettingsPatch): Promise<AppSettings> =>
    runSettingsUpdate(() => window.api.updateSettings(patch)), [runSettingsUpdate])
  useEffect(refreshSettings, [refreshSettings, auth?.status, auth?.backendUrl, auth?.expiresAt])
  useEffect(() => window.api.onAppearanceChanged(refreshSettings), [refreshSettings])
  // The native window can be ready while the JS bundle or initial IPC reads
  // are still pending. Give the committed workspace a paint before revealing it.
  const workspaceReady = (workspace !== INITIAL_WORKSPACE || !!navigationError) && (!!settings || !!settingsError)
  useEffect(() => {
    if (!workspaceReady) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => window.api.notifyWorkspacePainted())
    })
    return () => cancelAnimationFrame(frame)
  }, [workspaceReady])

  useEffect(() => {
    if (!backgroundNotice || backgroundNotice.working) return
    const timer = window.setTimeout(() => setBackgroundNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [backgroundNotice])

  const showBackgroundMenu = async (event: ReactMouseEvent<HTMLDivElement>): Promise<void> => {
    const image = event.target
    if (!(image instanceof HTMLImageElement) || !image.matches(
      '.conversation-attachment-preview__image, .conversation-message__body img, .focus-user__bubble img, .focus-answer img, .focus-history--assistant img:not(.focus-assistant__head img)')) return
    event.preventDefault()
    if (!settings || backgroundMenu.current) return
    backgroundMenu.current = true
    const source = image.currentSrc
    const generatedTurn = image.closest<HTMLElement>('[data-focus-image-turn]')?.dataset.focusImageTurn
    const sessionId = workspace.sessionId
    const { clientX: x, clientY: y } = event
    try {
      if (!await window.api.showThemeBackgroundMenu(palette, { x, y })) return
      if (!image.isConnected || image.currentSrc !== source) throw new Error('图片已切换，请重新右击选中的图片。')
      let next: AppSettings
      if (generatedTurn) {
        const target = { sourceMessageId: generatedTurn, previewSource: image.getAttribute('src') ?? '' }
        if (!sessionId || !validFocusImageTarget(target)) throw new Error('无法定位这张图片的 ChatGPT 原图。')
        setBackgroundNotice({ text: '正在下载 ChatGPT 原图…', working: true })
        next = await runSettingsUpdate(async () => {
          const downloaded = await window.api.downloadFocusImage(sessionId, target, palette)
          if (downloaded.outcome === 'ok') return downloaded.settings
          const messages = { busy: 'ChatGPT 页面正在使用中，请稍后重试。', cancelled: '会话已切换，原图下载已取消。',
            invalid: '无法定位这张图片的 ChatGPT 原图。', timeout: '等待 ChatGPT 原图下载超时，请重新右击重试。',
            'too-large': 'ChatGPT 原图超过 25 MB。', unavailable: 'ChatGPT 原图下载失败，请重新打开对应会话后重试。' }
          throw new Error(messages[downloaded.outcome])
        })
      } else {
        const bytes = await copyThemeBackgroundImage(image)
        if (!image.isConnected || image.currentSrc !== source) throw new Error('图片已切换，请重新右击选中的图片。')
        next = await saveSettings({ themeBackgroundImport: { palette, bytes } })
      }
      const hidden = next.appearance.transparency === 0 || window.matchMedia('(prefers-reduced-transparency: reduce)').matches
      const saved = `已保存 ${PALETTE_INFO[palette].name} 的背景`
      setBackgroundNotice({ text: hidden ? saved + '，当前透明度设置会隐藏背景图。' : saved })
    } catch (error) {
      setBackgroundNotice({ error: true, text: error instanceof Error ? error.message : '无法保存主题背景，请重试。' })
    } finally {
      backgroundMenu.current = false
    }
  }

  const openSettings = useCallback((section?: SettingsSection, trigger?: HTMLElement | null): void => {
    window.api.setEmbedVisible(false)
    if (!settingsOpen) settingsTrigger.current = trigger ?? document.getElementById('workspace-settings-trigger')
    if (section) setSettingsSection(section)
    setSettingsOpen(true)
  }, [settingsOpen])
  const openLogin = useCallback((trigger: HTMLElement | null, origin: LoginOrigin = 'workspace'): void => {
    window.api.setEmbedVisible(false)
    setLoginRequest({ trigger, origin, email: auth?.user?.email })
  }, [auth?.user?.email])
  const openLogout = useCallback((trigger: HTMLElement | null, origin: 'workspace' | 'settings'): void => {
    window.api.setEmbedVisible(false)
    setLogoutRequest({ trigger, origin })
  }, [])
  const toggleAccountMenu = useCallback((open: boolean): void => {
    if (open) window.api.setEmbedVisible(false)
    setAccountMenuOpen(open)
  }, [])
  useEffect(() => {
    if (auth?.status !== 'signed-in') setAccountMenuOpen(false)
  }, [auth?.status])
  const openReleaseNotes = useCallback((): void => {
    window.api.setEmbedVisible(false)
    setFeedbackOpen(false)
    setReleaseNotesOpen(true)
  }, [])
  const [updateNotice, setUpdateNotice] = useState<{ version: string } | null>(null)
  const updateNoticeAnchor = useRef<HTMLSpanElement>(null)
  const [updateDownloading, setUpdateDownloading] = useState(false)
  const [updateLive, setUpdateLive] = useState<UpdateStatus>({ phase: 'idle', percent: 0, version: '', message: '' })
  const portable = appInfo?.distribution === 'portable'
  const [portableCanImport, setPortableCanImport] = useState(false)
  const [portableRecovery, setPortableRecovery] = useState<PortableRecoveryItem[]>([])
  const navigationRef = useRef<HTMLElement>(null)
  const newSessionButton = useRef<HTMLButtonElement>(null)
  const web2termDeviceDialogTrigger = useRef<HTMLButtonElement | null>(null)
  const noticedVersion = useRef('')
  const [navWidth, setNavWidth] = useState(() => {
    try {
      const raw = window.localStorage.getItem('layout.navWidth')
      const value = raw === null ? NaN : Number(raw)
      return Number.isFinite(value) ? Math.min(NAV_MAX_WIDTH, Math.max(NAV_MIN_WIDTH, value)) : NAV_MIN_WIDTH
    } catch {
      return NAV_MIN_WIDTH
    }
  })

  useEffect(() => {
    try {
      window.localStorage.setItem('layout.navWidth', String(navWidth))
    } catch {
      /* storage unavailable; the width just will not persist */
    }
  }, [navWidth])

  const [navCollapsed, setNavCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem('layout.navCollapsed') === '1'
    } catch {
      return false
    }
  })

  useEffect(() => {
    try {
      window.localStorage.setItem('layout.navCollapsed', navCollapsed ? '1' : '0')
    } catch {
      /* storage unavailable; the state just will not persist */
    }
  }, [navCollapsed])

  const navMotion = useCollapseMotion({
    collapsed: navCollapsed,
    resetKey: 'workspace-nav',
    containerRef: workspaceRoot,
    axis: 'width',
    trackIndex: 0,
    sizeVar: '--nav-anim-size',
    expandedVar: '--nav-anim-expanded',
    dataAttr: 'data-nav-animating',
    collapsedSize: 58,
    measureExpanded: () => Math.max(240, navWidth)
  })

  /** Drag the sidebar's right edge to resize it. */
  const startNavResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0) return
      event.preventDefault()
      navMotion.cancel()
      const handle = event.currentTarget
      handle.setPointerCapture(event.pointerId)
      const startX = event.clientX
      const startWidth = navWidth
      const onMove = (moveEvent: PointerEvent): void => {
        const next = startWidth + (moveEvent.clientX - startX)
        const max = Math.max(NAV_MIN_WIDTH, Math.min(NAV_MAX_WIDTH, window.innerWidth - 520))
        setNavWidth(Math.min(Math.max(next, NAV_MIN_WIDTH), max))
      }
      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('lostpointercapture', () => handle.removeEventListener('pointermove', onMove), { once: true })
    },
    [navWidth, navMotion]
  )

  useEffect(() => {
    let navigationCurrent = true
    const offSessions = subscribeWithSnapshot(window.api.listManagedSessions, window.api.onManagedSessionsChanged, setSessions,
      () => setNavigationError('读取对话失败，请重新打开应用。'))
    const offGroups = subscribeWithSnapshot(window.api.listGroups, window.api.onGroupsChanged, setGroups,
      () => setNavigationError('读取群聊失败，请重新打开应用。'))
    const offProjects = subscribeWithSnapshot(window.api.listWorkspaceProjects, window.api.onWorkspaceProjectsChanged, setProjects,
      () => setNavigationError('读取项目失败，请重新打开应用。'))
    const offWorkspace = subscribeWithSnapshot(window.api.getWorkspaceState, window.api.onWorkspaceChanged, setWorkspace,
      () => setNavigationError('读取工作区失败，请重新打开应用。'))
    const offTransfers = subscribeWithSnapshot(window.api.getSshTransfers, window.api.onSshTransfersChanged, setTransfers)
    void window.api.getAppInfo().then(info => {
      if (!navigationCurrent) return
      setAppInfo(info)
      if (info.distribution === 'portable') void window.api.getPortablePendingRecovery().then(items => {
        if (navigationCurrent && items.length) {
          window.api.setEmbedVisible(false)
          setPortableRecovery(items)
        }
      }).catch(() => {})
    }).catch(() => {})
    return () => {
      navigationCurrent = false
      offWorkspace()
      offSessions()
      offGroups()
      offProjects()
      offTransfers()
    }
  }, [])

  useEffect(() => {
    const groupId = workspace.view === 'group' ? workspace.groupId ?? null : null
    setAddAgentGroupId(current => current === groupId ? current : null)
    if (!groupId) {
      setGroupSnapshot(null)
      return
    }
    return subscribeWithSnapshot(
      () => window.api.getGroupSnapshot(groupId),
      listener => window.api.onGroupSnapshotChanged(next => { if (next.group.id === groupId) listener(next) }),
      setGroupSnapshot,
      () => setNavigationError('读取群聊消息失败，请重新打开群聊。')
    )
  }, [workspace.view, workspace.groupId])


  useEffect(() => {
    const notice = (status: UpdateStatus): void => {
      setUpdateLive(status)
      if (status.phase === 'idle') setUpdateNotice(null)
      if (status.phase !== 'available' || !status.version) return
      if (noticedVersion.current === status.version) return
      noticedVersion.current = status.version
      setUpdateNotice({ version: status.version })
    }
    return subscribeWithSnapshot(window.api.getUpdateStatus, window.api.onUpdateChanged, notice)
  }, [])

  useEffect(() => {
    if (!updateLive.portableAutomatic || updateLive.phase !== 'waiting') return
    // Recheck drafts in their owning window every time the launcher may restart the app.
    const timer = window.setInterval(() => { void requestUpdateInstall().catch(() => {}) }, 1000)
    return () => window.clearInterval(timer)
  }, [updateLive.portableAutomatic, updateLive.phase])

  useEffect(() => {
    if (!portable || sessions.length || projects.length) {
      setPortableCanImport(false)
      return
    }
    let current = true
    void window.api.getPortableImportState().then(value => {
      if (current) setPortableCanImport(!!value?.available)
    }).catch(() => {})
    return () => { current = false }
  }, [portable, sessions.length, projects.length, settingsOpen])

  const deleteSession = async (item: ManagedSessionSummary): Promise<void> => {
    if (deletingId !== null) return
    setDeletingId(item.id)
    try {
      await window.api.archiveManagedSession(item.id)
      setPendingDelete(null)
    } finally {
      setDeletingId(null)
    }
  }

  const forgetSessionLayout = (id: string): void => {
    discardSessionFocusDrafts(id)
    try { localStorage.removeItem(sessionLayoutKey('layout.workspace', id)) } catch { /* Storage unavailable. */ }
    setLayouts(previous => {
      const next = { ...previous }
      delete next[id]
      return next
    })
  }

  const cancelTransfer = async (item: SshTransferTask): Promise<void> => {
    try {
      await window.api.cancelSshTransfer(item.sessionId, item.direction, item.id)
    } catch {
      /* pushed global transfer state remains authoritative */
    }
  }

  const requestNewChat = (projectId: string | null): void => {
    if (creatingRef.current) return
    newSessionTrigger.current = document.activeElement as HTMLElement | null
    setNewSessionProjectId(projectId)
    setNavigationError('')
    window.api.setEmbedVisible(false)
    setNewSessionOpen(true)
  }

  const closeNewSessionDialog = (): void => {
    if (creatingRef.current) return
    setNewSessionOpen(false)
    requestAnimationFrame(() => {
      if (newSessionTrigger.current?.isConnected) newSessionTrigger.current.focus({ preventScroll: true })
      else newSessionButton.current?.focus({ preventScroll: true })
    })
  }

  const createManagedSession = async (kind: 'local' | 'ssh'): Promise<void> => {
    if (creatingRef.current) return
    creatingRef.current = true
    setCreating(true)
    setNavigationError('')
    // For SSH the main process opens the connect dialog for us (createSession passes
    // openSshDialog = kind === 'ssh'), so there is nothing else to do here.
    try {
      if (!await window.api.createManagedSession(kind, newSessionProjectId)) throw new Error('无法创建工作区，请重试。')
      setNewSessionOpen(false)
    } catch (cause) {
      setNavigationError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '创建工作区失败，请重试。')
    } finally { creatingRef.current = false; setCreating(false) }
  }

  const openWeb2termConnection = async (): Promise<void> => {
    const opened = await window.api.showWeb2termConnection(web2termChatCreation ? { newChat: true, projectId: web2termChatCreation.projectId } : undefined)
    if (!opened) throw new Error('无法打开设备会话，请重新选择设备连接。')
    setWeb2termDeviceDialogOpen(false)
    setWeb2termChatCreation(null)
  }

  const openWeb2termDeviceDialog = (trigger?: HTMLButtonElement | null, creation?: { projectId: string | null }): void => {
    web2termDeviceDialogTrigger.current = trigger ?? newSessionButton.current
    setWeb2termChatCreation(creation ?? null)
    setNewSessionOpen(false)
    setWeb2termDeviceDialogOpen(true)
    // Native embedded pages paint above DOM dialogs; hide them before rendering.
    window.api.setEmbedVisible(false)
  }

  const closeWeb2termDeviceDialog = (): void => {
    const trigger = web2termDeviceDialogTrigger.current
    setWeb2termDeviceDialogOpen(false)
    setWeb2termChatCreation(null)
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus()
      else if (newSessionTrigger.current?.isConnected) newSessionTrigger.current.focus()
      else newSessionButton.current?.focus()
    })
  }

  const activeTransfers = transfers.filter(
    (item) => item.status === 'uploading' || item.status === 'downloading'
  )
  const activeTotal = activeTransfers.reduce((sum, item) => sum + item.total, 0)
  const activeTransferred = activeTransfers.reduce((sum, item) => sum + item.transferred, 0)
  const activePercent = activeTotal > 0
    ? Math.min(100, Math.round((activeTransferred / activeTotal) * 100))
    : 0

  const editProject = (project: WorkspaceProject | null): void => {
    setNavigationError('')
    window.api.setEmbedVisible(false)
    setProjectEditor({ project })
  }

  const moveSession = async (): Promise<void> => {
    if (!movingSession || projectBusy) return
    setProjectBusy(true)
    setNavigationError('')
    try {
      if (!await window.api.moveManagedSession(movingSession.id, moveTarget || null)) throw new Error('对话已关闭。')
      setMovingSession(null)
    } catch (cause) { setNavigationError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '移动工作区失败。') }
    finally { setProjectBusy(false) }
  }

  const removalKey = pendingProjectDelete ? JSON.stringify(['project', pendingProjectDelete.id]) : ''
  const orphanDraft = removalKey && !sessions.some(item => item.projectId === pendingProjectDelete?.id)
    ? noteDrafts.get(removalKey) : undefined
  const removeProject = async (): Promise<void> => {
    if (!pendingProjectDelete || projectBusy) return
    if (removalKey && noteDrafts.get(removalKey) !== orphanDraft) {
      setNavigationError('该项目有未保存的补充说明，请先保存或撤销草稿。')
      return
    }
    setProjectBusy(true)
    setNavigationError('')
    try {
      if (orphanDraft?.text) await navigator.clipboard.writeText(orphanDraft.text)
      if (removalKey && noteDrafts.get(removalKey) !== orphanDraft) throw new Error('草稿已变化，请重新确认。')
      const removed = await window.api.removeWorkspaceProject(pendingProjectDelete.id)
      if (removed && orphanDraft && noteDrafts.get(removalKey) === orphanDraft) noteDrafts.delete(removalKey)
      setPendingProjectDelete(null)
    } catch (cause) { setNavigationError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '移除项目失败，请重试。') }
    finally { setProjectBusy(false) }
  }

  const downloadUpdate = async (): Promise<void> => {
    if (updateDownloading) return
    setUpdateDownloading(true)
    try {
      const result = await window.api.downloadUpdate()
      if (result.portable && (result.phase === 'idle' || result.phase === 'waiting')) setUpdateNotice(null)
    } catch {
      setUpdateLive(previous => ({ ...previous, phase: 'error', percent: 0, message: '更新操作未完成，请重试。' }))
    } finally {
      setUpdateDownloading(false)
    }
  }

  const updateFailed = updateLive.phase === 'error'

  // Sidebar confirmations and the corner update notice leave the chat and tool windows usable.
  const workspaceModalOpen = appearanceOpen !== null || transfersOpen || newSessionOpen || web2termDeviceDialogOpen
    || projectEditor !== null || movingSession !== null || releaseNotesOpen || feedbackOpen
    || settingsOpen || loginRequest !== null || logoutRequest !== null || accountMenuOpen || portableRecovery.length > 0
    || createGroupProjectId !== undefined || pendingExpandSession !== null || pendingDissolveGroup !== null || pendingArchiveGroup !== null
  const newSessionProject = projects.find(project => project.id === newSessionProjectId)
  const activeGroup = workspace.view === 'group' ? groups.find(item => item.id === workspace.groupId) : undefined
  const visibleGroupSnapshot = groupSnapshot?.group.id === workspace.groupId ? groupSnapshot : null
  const activeGroupAgentState = workspace.view === 'group' && workspace.sessionId
    ? visibleGroupSnapshot?.agentStates.find(item => item.sessionId === workspace.sessionId)
    : undefined
  const activeGroupAgent = workspace.view === 'group' && workspace.sessionId
    ? visibleGroupSnapshot?.agents.find(item => item.sessionId === workspace.sessionId)
    : undefined
  const activeSession = sessions.find(item => item.id === workspace.sessionId)
  const activeProject = projects.find(project => project.id === (activeGroup?.projectId ?? activeSession?.projectId))
  const accountTrigger = (): HTMLElement | null => document.getElementById('workspace-account-trigger')
  const dialogReturn = (request: { trigger: HTMLElement | null; origin: LoginOrigin }): HTMLElement | null => {
    if (request.trigger?.isConnected) return request.trigger
    if (request.origin === 'devices') return document.getElementById('web2term-device-dialog-title')
    if (request.origin === 'settings') {
      const tab = document.getElementById(`preferences-tab-${settingsSection}`)
      return tab?.offsetParent ? tab : document.getElementById('preferences-compact-nav')
    }
    return accountTrigger() ?? document.getElementById('workspace-settings-trigger')
  }
  const loginDialog = loginRequest ? <LoginDialog container={workspaceRoot}
    initialEmail={loginRequest.email} backendUrl={auth?.backendUrl ?? settings?.backendUrl ?? ''}
    returnFocus={() => dialogReturn(loginRequest)} onClose={() => setLoginRequest(null)}
    onOpenSettings={section => { setLoginRequest(null); openSettings(section, loginRequest.trigger) }} /> : null
  const logoutDialog = logoutRequest ? <LogoutDialog container={workspaceRoot}
    returnFocus={() => dialogReturn(logoutRequest)} onClose={() => setLogoutRequest(null)} /> : null
  const backgroundNoticeElement = backgroundNotice ? (
    <div className="workspace__background-notice" role={backgroundNotice.error ? 'alert' : 'status'}
      data-state={backgroundNotice.error ? 'error' : backgroundNotice.working ? 'working' : 'saved'}>
      <WorkspaceIcon name={backgroundNotice.error ? 'X' : backgroundNotice.working ? 'RefreshCw' : 'Check'} size={18} />
      <span>{backgroundNotice.text}</span>
    </div>
  ) : null
  const transferControls = <>
    <button type="button" className="workspace__transfer-button" onClick={() => { window.api.setEmbedVisible(false); setTransfersOpen(true) }}
      title="查看所有会话的上传和下载任务">
      {activeTransfers.length > 0 ? <span className="dot dot--busy" /> : null}
      <span className="workspace__transfer-title">传输任务</span>
      {transfers.length > 0 && <span className="workspace__transfer-summary">
        {activeTransfers.length > 0
          ? `${activeTransfers.length} 个进行中${activeTotal > 0 ? ` · ${activePercent}%` : ''}`
          : `${transfers.length} 个任务`}
      </span>}
    </button>
    {appVersion ? <span className="workspace__version" title="应用版本号">v{appVersion}</span> : null}
  </>

  const toolSessionIds = useMemo(() => {
    const ids = new Set(sessions.map(item => item.id))
    for (const group of groups) for (const id of group.memberSessionIds) ids.add(id)
    if (workspace.sessionId) ids.add(workspace.sessionId)
    return [...ids]
  }, [sessions, groups, workspace.sessionId])

  return (
    <ToolWindowsProvider sessionIds={toolSessionIds}>
    <div ref={workspaceRoot} className={'workspace workspace--titlebar' + (navCollapsed ? ' workspace--nav-collapsed' : '')}
      data-theme={theme} data-palette={palette} data-layout={layout}
      data-solid={transparency === 0 || undefined} data-large-text={appearance.largeText || undefined}
      style={{ '--nav-width': `${navWidth}px`, '--workbench-transparency': `${transparency}%`, ...(themeBackground ? {
        '--theme-background': `url("${themeBackgroundUrl(themeBackground)}") center / cover no-repeat var(--reading-paper)`
      } : {}) } as CSSProperties} onContextMenu={event => void showBackgroundMenu(event)}>
      <header className="workspace__titlebar">
        <div className="workspace__titlebar-content">
          <span className="workspace__window-title">
            <span className="workbench-brand-tile" aria-hidden="true" />
            <span className="workspace__brand-wordmark"><Web2termWordmark key={palette} /></span>
          </span>
          <button type="button" className="workbench-nav-toggle" title={navCollapsed ? '展开侧栏' : '收起侧栏'}
            aria-label="项目侧栏" aria-expanded={!navCollapsed} onClick={() => setNavCollapsed(value => !value)}><WorkspaceIcon name="PanelLeft" /></button>
          {activeProject && <span className="workbench-project-name" title={activeProject.name}>{activeProject.name}</span>}
          <strong className="workbench-session-title" title={activeGroup?.title ?? activeSession?.title}>{activeGroup?.title ?? activeSession?.title}</strong>
          <button
            type="button"
            className="workspace__release-notes-button workspace__community-chat-button"
            title={
              chatBadge.unreadMentionCount > 0
                ? `交流群（Beta · 有人 @ 了你 ${chatBadge.unreadMentionCount} 条${chatBadge.onlineUsers > 0 ? ` · ${chatBadge.onlineUsers} 人在线` : ''}）`
                : chatBadge.onlineUsers > 0
                  ? `交流群（Beta · ${chatBadge.onlineUsers} 人在线）`
                  : '打开 Web2Term 交流群（Beta）'
            }
            aria-label={`交流群 Beta${chatBadge.unreadMentionCount > 0 ? `，有人提及你 ${chatBadge.unreadMentionCount} 条` : ''}${chatBadge.unreadCount > 0 ? `，${chatBadge.unreadCount} 条未读` : ''}`}
            onClick={() => void window.api.openCommunityChatWindow()}
          >
            <WorkspaceIcon name="Users" />
            <span className="workspace__beta-badge" aria-hidden="true">Beta</span>
            {chatBadge.unreadMentionCount > 0 ? (
              <span className="release-notes-badge workspace__mention-badge" aria-hidden="true">
                @{chatBadge.unreadMentionCount > 99 ? '99+' : chatBadge.unreadMentionCount}
              </span>
            ) : chatBadge.unreadCount > 0 ? (
              <span className="release-notes-badge" aria-hidden="true">
                {chatBadge.unreadCount > 99 ? '99+' : chatBadge.unreadCount}
              </span>
            ) : null}
          </button>
          <Feedback open={feedbackOpen} auth={auth} accountError={authError} onRetryAuth={refreshAuth}
            onOpenSettings={section => { setFeedbackOpen(false); openSettings(section) }}
            onOpen={() => { window.api.setEmbedVisible(false); setReleaseNotesOpen(false); setFeedbackOpen(true) }} onClose={() => setFeedbackOpen(false)} />
          <ReleaseNotes open={releaseNotesOpen} palette={palette} appVersion={appVersion}
            onOpen={openReleaseNotes} onClose={() => setReleaseNotesOpen(false)} />
          <AppearancePicker appearance={appearance} theme={theme} container={workspaceRoot}
            layout={layout} session={!!workspace.sessionId} onLayout={selectLayout} open={appearanceOpen}
            onOpen={open => { if (open) window.api.setEmbedVisible(false); setAppearanceOpen(open) }}
            onSettings={trigger => openSettings('general', trigger)} save={saveSettings} />
        </div>
      </header>
      {!settingsOpen ? backgroundNoticeElement : null}
      <nav ref={navigationRef} className="workspace__nav">
        <WorkspaceNavigation sessions={sessions} groups={groups} projects={projects} activeId={workspace.view === 'group' ? null : workspace.sessionId}
          activeGroupId={workspace.view === 'group' ? workspace.groupId ?? null : null} container={workspaceRoot} creating={creating}
          newChatButton={newSessionButton} status={navigationError}
          onNewChat={requestNewChat}
          onNewGroup={projectId => { window.api.setEmbedVisible(false); setNavigationError(''); setCreateGroupProjectId(projectId) }}
          onExpandToGroup={item => {
            window.api.setEmbedVisible(false)
            setNavigationError('')
            setPendingExpandSession(item)
          }}
          onNewProject={() => editProject(null)} onEditProject={editProject}
          onRemoveProject={(project, anchor) => { removeProjectTrigger.current = anchor; setNavigationError(''); setPendingProjectDelete(project) }}
          onMoveSession={item => { setNavigationError(''); window.api.setEmbedVisible(false); setMoveTarget(item.projectId ?? ''); setMovingSession(item) }}
          onDeleteSession={(item, anchor) => { deleteSessionTrigger.current = anchor; setPendingDelete(item) }}
          onDissolveGroup={group => { window.api.setEmbedVisible(false); setNavigationError(''); setPendingDissolveGroup(group) }}
          onArchiveGroup={group => { window.api.setEmbedVisible(false); setPendingArchiveGroup(group) }} />
        {activeSession?.needsLocalDirectory ? <button type="button" className="workspace-navigation__portable-action"
          onClick={() => activeProject?.needsDirectory ? editProject(activeProject)
            : void window.api.locatePortableSession(activeSession.id).catch(() => setNavigationError('定位目录失败，请重试。'))}>
          {activeProject?.needsDirectory ? '定位项目目录' : '定位对话目录'}
        </button> : null}
        <AccountEntry auth={auth} error={authError} container={workspaceRoot} menuOpen={accountMenuOpen}
          onMenuChange={toggleAccountMenu} onRetry={refreshAuth} onLogin={openLogin}
          onSettings={trigger => openSettings(undefined, trigger)} onAccount={() => openSettings('account', accountTrigger())}
          onDevices={() => openSettings('devices', accountTrigger())} onAdmin={isAdmin ? () => void openAdmin() : undefined}
          onLogout={() => openLogout(accountTrigger(), 'workspace')} />
        <div
          className="workspace__nav-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整侧栏宽度"
          onPointerDown={startNavResize}
        />
      </nav>

      <section className="workspace__content">
        {workspace.view === 'group' ? (workspace.groupId && visibleGroupSnapshot ? (
          <div className="group-shell">
            {workspace.sessionId ? <>
              <GroupTabStrip
                snapshot={visibleGroupSnapshot}
                activeAgentSessionId={workspace.sessionId}
                onSelectView={agentSessionId => { void window.api.selectGroupView(visibleGroupSnapshot.group.id, agentSessionId) }}
                onAddAgent={() => {
                  setAddAgentGroupId(visibleGroupSnapshot.group.id)
                  void window.api.selectGroupView(visibleGroupSnapshot.group.id, null)
                }}
              />
              <App
                key={workspace.sessionId}
                sessionId={workspace.sessionId}
                windowVisible={workspace.windowVisible}
                sessionKind={activeGroupAgentState?.kind}
                project={activeProject}
                theme={theme}
                layout={layout}
                transferControls={transferControls}
                onLayout={selectLayout}
                settings={settings}
                accountStatus={auth?.status ?? null}
                onOpenLogin={openLogin}
                onOpenWeb2termConnection={openWeb2termDeviceDialog}
                initialSshDialogOpen={workspace.openSshDialog}
                backgroundTasksFocusNonce={workspace.backgroundTasksFocus?.sessionId === workspace.sessionId ? workspace.backgroundTasksFocus.nonce : 0}
                shouldHandleBackgroundTasksFocus={shouldHandleBackgroundTasksFocus}
                onBackgroundTasksFocusHandled={onBackgroundTasksFocusHandled}
                globalModalOpen={workspaceModalOpen}
                platformId={activeGroupAgentState?.platformId ?? activeGroupAgent?.platformId}
              />
            </> : (
              <GroupChatView
                key={visibleGroupSnapshot.group.id}
                snapshot={visibleGroupSnapshot}
                projects={projects}
                standaloneSessions={sessions}
                theme={theme}
                dialogContainer={workspaceRoot}
                coveredByModal={workspaceModalOpen}
                addAgentOpen={addAgentGroupId === visibleGroupSnapshot.group.id}
                onCloseAddAgent={() => setAddAgentGroupId(null)}
                onQuestionShortcut={setGroupQuestionShortcut}
                onSelectView={agentSessionId => { void window.api.selectGroupView(visibleGroupSnapshot.group.id, agentSessionId) }}
                onGroupArchived={() => { /* main process switches workspace automatically */ }}
              />
            )}
          </div>
        ) : <div className="workspace-empty-state" role="status">正在读取群聊…</div>) : workspace.sessionId ? (
          <App
            key={workspace.sessionId}
            sessionId={workspace.sessionId}
            windowVisible={workspace.windowVisible}
            sessionKind={activeSession?.kind}
            portableHistory={activeSession?.portableHistory}
            project={activeProject}
            theme={theme}
            layout={layout}
            transferControls={transferControls}
            onLayout={selectLayout}
            settings={settings}
            accountStatus={auth?.status ?? null}
            onOpenLogin={openLogin}
            onOpenWeb2termConnection={openWeb2termDeviceDialog}
            initialSshDialogOpen={workspace.openSshDialog}
            backgroundTasksFocusNonce={workspace.backgroundTasksFocus?.sessionId === workspace.sessionId ? workspace.backgroundTasksFocus.nonce : 0}
            shouldHandleBackgroundTasksFocus={shouldHandleBackgroundTasksFocus}
            onBackgroundTasksFocusHandled={onBackgroundTasksFocusHandled}
            globalModalOpen={workspaceModalOpen}
            /*
             * Read from the session list rather than held as its own state: the main process
             * republishes the list whenever a session changes, including on a platform switch,
             * so this stays right without a second copy to keep in sync.
             */
            platformId={activeSession?.platformId}
          />
        ) : <div className="workspace-empty-state" role="region" aria-label="空白工作区">
          <span className="workspace-empty-state__mark workbench-brand" aria-hidden="true" />
          <h1>暂无工作区</h1>
          <div className="workspace-empty-state__actions">
            <button type="button" disabled={creating} onClick={() => requestNewChat(null)}>新建工作区</button>
            <button type="button" title="新建多 Agent 群聊（预览功能）" onClick={() => { setNavigationError(''); setCreateGroupProjectId(null) }}>新建群聊<span className="group-preview-badge">预览</span></button>
            <button type="button" onClick={() => editProject(null)}>新建项目</button>
            {portableCanImport ? <button type="button" onClick={event => openSettings('updates', event.currentTarget)}>从本机安装版导入</button> : null}
          </div>
          {auth && auth.status !== 'signed-in' ? <button type="button" className="workspace-empty-state__login"
            onClick={event => openLogin(event.currentTarget)}>已有账号？登录 Web2Term</button> : null}
        </div>}
      </section>

      {!workspace.sessionId && <footer className="workspace__transferbar">
        <span className="statusbar__spacer" />
        {groupQuestionShortcut ? <QuestionShortcutButton shortcut={groupQuestionShortcut} /> : null}
        {transferControls}
      </footer>}

      {transfersOpen ? (
        <AppPopover
          className="modal transfer-modal"
          aria-label="传输任务"
          onClose={() => setTransfersOpen(false)}>
          <div className="transfer-modal__box">
            <div className="transfer-modal__head">
              <div className="transfer-modal__title">传输任务</div>
              {activeTransfers.length > 0 ? (
                <span className="transfer-modal__active-count">{activeTransfers.length} 个进行中</span>
              ) : null}
              <span className="panel__spacer" />
              <button type="button" className="transfer-modal__close" aria-label="关闭" onClick={() => setTransfersOpen(false)}>×</button>
            </div>

            <div className="transfer-modal__body">
              {transfers.length === 0 ? (
                <div className="transfer-modal__empty">
                  <div className="transfer-modal__empty-icon">⇅</div>
                  <strong>暂无传输任务</strong>
                  <span>上传和下载任务会显示在这里</span>
                </div>
              ) : (
                <div className="transfer-list">
                  {transfers.map((item) => {
                    const percent = item.total > 0 ? Math.min(100, Math.round((item.transferred / item.total) * 100)) : 0
                    const active = item.status === 'uploading' || item.status === 'downloading'
                    const session = sessions.find((candidate) => candidate.id === item.sessionId)
                    const sessionLabel = session?.title || session?.target || item.sessionId.slice(0, 8)
                    const elapsedSeconds = Math.max(0, (Date.now() - item.startedAt) / 1000)
                    const speed = elapsedSeconds > 0 ? item.transferred / elapsedSeconds : 0
                    const remainingSeconds = active && item.total > item.transferred && speed > 0 ? (item.total - item.transferred) / speed : 0
                    const statusLabel = active ? (item.direction === 'upload' ? '正在上传' : '正在下载') : transferStatus(item, percent)
                    return (
                      <div className={`transfer-card transfer-card--${item.status}`} key={`${item.sessionId}:${item.direction}:${item.id}`} title={item.error || (item.direction === 'upload' ? item.remotePath : item.localPath)}>
                        <div className={`transfer-card__icon transfer-card__icon--${item.direction}`}>{item.direction === 'upload' ? '↑' : '↓'}</div>
                        <div className="transfer-card__content">
                          <div className="transfer-card__top">
                            <span className={`transfer-card__direction transfer-card__direction--${item.direction}`}>{item.direction === 'upload' ? '上传' : '下载'}</span>
                            <span className="transfer-card__name">{item.name}</span>
                            {item.total > 0 ? <strong className="transfer-card__percent">{percent}%</strong> : null}
                            {active ? <button type="button" className="transfer-card__cancel" onClick={() => void cancelTransfer(item)}>取消</button> : null}
                          </div>
                          <div className="transfer-card__session">{sessionLabel}</div>
                          <div className="transfer-card__progress" aria-label={`${item.name} ${statusLabel} ${percent}%`}>
                            <span style={{ width: `${item.total > 0 ? percent : active ? 12 : 100}%` }} />
                          </div>
                          <div className="transfer-card__meta">
                            <span>{item.direction === 'upload' ? '已上传' : '已下载'} {formatBytes(item.transferred)}{item.total > 0 ? ` / ${formatBytes(item.total)}` : ''}</span>
                            {active && speed > 0 ? <><i /><span>{formatBytes(speed)}/s</span></> : null}
                            {active && remainingSeconds > 0 ? <><i /><span>预计还需 {formatTransferDuration(remainingSeconds)}</span></> : null}
                            <span className={`transfer-card__status transfer-card__status--${item.status}`}><b />{statusLabel}</span>
                          </div>
                          {item.error ? <div className="transfer-card__error">{item.error}</div> : null}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </AppPopover>
      ) : null}

      {portableRecovery.length ? <AppPopover className="modal workspace-project-dialog" aria-labelledby="workspace-recovery-heading"
        onClose={() => { setPortableRecovery([]); void window.api.dismissPortableRecovery() }}>
        <div className="workspace-project-dialog__box">
          <h2 id="workspace-recovery-heading">在此电脑继续工作</h2>
          <ul className="workspace-recovery__items">{portableRecovery.map(item => <li key={item.kind + item.id}>
            <span>{({ project: '待定位项目', directory: '待定位对话', ssh: '待连接 SSH', device: '待连接远程设备', schedule: '待绑定定时任务' })[item.kind]} · {item.title}</span>
            <button type="button" onClick={() => {
              setPortableRecovery([])
              void window.api.dismissPortableRecovery()
              if (item.kind === 'project') {
                const project = projects.find(project => project.id === item.id)
                if (project) editProject(project)
              } else if (item.kind === 'directory') {
                void window.api.locatePortableSession(item.id).catch(() => setNavigationError('定位目录失败，请重试。'))
              } else if (item.sessionId) void window.api.openManagedSession(item.sessionId)
            }}>{item.kind === 'project' || item.kind === 'directory' ? '定位目录' : '打开对话'}</button>
          </li>)}</ul>
          <div className="workspace-project-dialog__footer"><button type="button" className="is-primary"
            onClick={() => { setPortableRecovery([]); void window.api.dismissPortableRecovery() }}>稍后处理，先看历史</button></div>
        </div>
      </AppPopover> : null}
      {projectEditor ? <WorkspaceProjectDialog project={projectEditor.project} onClose={() => setProjectEditor(null)}
        onSaved={project => {
          setProjects(current => current.some(item => item.id === project.id) ? current.map(item => item.id === project.id ? project : item) : [...current, project])
          setProjectEditor(null)
        }} /> : null}
      {movingSession ? <AppPopover className="modal workspace-project-dialog" aria-labelledby="workspace-move-heading" onClose={() => setMovingSession(null)} busy={projectBusy}>
        <form className="workspace-project-dialog__box" onSubmit={event => { event.preventDefault(); void moveSession() }}>
          <div className="workspace-project-dialog__heading"><h2 id="workspace-move-heading">移动工作区</h2>
            <button type="button" disabled={projectBusy} aria-label="关闭" onClick={() => setMovingSession(null)}>×</button></div>
          <label>归属项目<select autoFocus value={moveTarget} disabled={projectBusy} onChange={event => setMoveTarget(event.target.value)}>
            <option value="">本电脑（无项目）</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select></label>
          {navigationError ? <p className="workspace-project-dialog__error" role="alert">{navigationError}</p> : null}
          <div className="workspace-project-dialog__footer"><button type="button" disabled={projectBusy} onClick={() => setMovingSession(null)}>取消</button>
            <button type="submit" className="is-primary" disabled={projectBusy}>{projectBusy ? '移动中…' : '移动'}</button></div>
        </form>
      </AppPopover> : null}
      <ConfirmDialog open={pendingProjectDelete !== null} title={`移除项目“${pendingProjectDelete?.name ?? ''}”？`}
        anchor={removeProjectTrigger.current} containerRef={navigationRef}
        description={navigationError || (orphanDraft?.text ? '项目中还有未保存的说明。移除前将把草稿复制到剪贴板。' : '项目中的工作区会保留，并移到“本电脑”列表。')}
        icon="!" busy={projectBusy} confirmLabel={orphanDraft?.text ? '复制草稿并移除' : '移除项目'}
        onCancel={() => setPendingProjectDelete(null)} onConfirm={() => void removeProject()} />

      {newSessionOpen ? (
        <NewSessionPopover project={newSessionProject} anchor={newSessionTrigger.current} busy={creating} error={navigationError}
          onClose={closeNewSessionDialog} onCreate={kind => void createManagedSession(kind)}
          onWeb2term={trigger => openWeb2termDeviceDialog(trigger, { projectId: newSessionProjectId })} />
      ) : null}
      {web2termDeviceDialogOpen ? <Web2termDeviceDialog auth={auth} authError={authError} onRetryAuth={refreshAuth}
        onLogin={trigger => openLogin(trigger, 'devices')} onClose={closeWeb2termDeviceDialog} onConnected={openWeb2termConnection}
        covered={settingsOpen}>
        {loginRequest?.origin === 'devices' ? loginDialog : null}
      </Web2termDeviceDialog> : null}
      {settingsOpen ? <SettingsDialog container={workspaceRoot}
        returnFocus={() => settingsTrigger.current?.isConnected ? settingsTrigger.current : document.getElementById('workspace-settings-trigger')}
        section={settingsSection} onSelect={setSettingsSection} onClose={() => { setTransparencyPreview(null); setSettingsOpen(false) }}
        settings={settings} loadError={settingsError} onRetry={refreshSettings} save={saveSettings}
        backgroundNotice={backgroundNoticeElement}
        transparencyPreview={transparencyPreview} setTransparencyPreview={setTransparencyPreview}
        auth={auth} authError={authError} onRetryAuth={refreshAuth}
        onLogin={trigger => openLogin(trigger, 'settings')} onLogout={trigger => openLogout(trigger, 'settings')}
        sessions={sessions} activeSession={activeSession} version={appVersion}
        canDownloadPortableZip={appInfo?.canDownloadPortableZip ?? false} onOpenNotes={openReleaseNotes}
        onArchivedPurged={forgetSessionLayout}>
        {loginRequest?.origin === 'settings' ? loginDialog : null}
        {logoutRequest?.origin === 'settings' ? logoutDialog : null}
      </SettingsDialog> : null}
      {loginRequest?.origin === 'workspace' ? loginDialog : null}
      {logoutRequest?.origin === 'workspace' ? logoutDialog : null}
      <span ref={updateNoticeAnchor} className="workspace__update-anchor" aria-hidden="true" />
      <ConfirmDialog
        open={updateNotice !== null && !(settingsOpen || updateLive.phase === 'checking')}
        anchor={updateNoticeAnchor.current}
        title={updateFailed ? '更新未完成' : updateLive.phase === 'downloaded' ? `新版本 v${updateNotice?.version ?? ''} 已下载` : `发现新版本 v${updateNotice?.version ?? ''}`}
        description={updateLive.phase === 'downloading' ? `正在下载更新… ${updateLive.percent}%`
          : updateLive.phase === 'error' ? updateLive.message
          : updateLive.portableAutomatic ? '请先保存编辑内容。下载完成后会等待任务结束，再自动更新并重启。'
          : portable ? '下载 ZIP 后完整退出旧版，将 Data 和 Projects 复制到解压后的新版目录。'
          : updateLive.phase === 'downloaded' ? '重启前请保存正在编辑的内容。' : '下载完成后可自行决定重启时间。'}
        icon="⬆"
        confirmLabel={updateFailed ? '更新与诊断' : updateLive.phase === 'downloaded' ? '重启并安装' : updateLive.phase === 'downloading' ? '下载中…'
          : updateLive.portableAutomatic ? '下载并更新' : portable ? '下载便携版' : '下载更新'}
        cancelLabel="稍后"
        busy={updateDownloading || updateLive.phase === 'downloading'}
        dismissOnBackdrop={false}
        dismissOnEscape={false}
        onConfirm={() => {
          if (updateFailed) { setUpdateNotice(null); openSettings('updates') }
          else if (updateLive.phase === 'downloaded') void requestUpdateInstall()
          else void downloadUpdate()
        }}
        onCancel={() => setUpdateNotice(null)}
      />
      <ConfirmDialog
        open={pendingDelete !== null}
        anchor={deleteSessionTrigger.current}
        containerRef={navigationRef}
        title={`归档“${pendingDelete?.title || '对话'}”？`}
        description="将结束终端和 SSH 连接并暂停关联的定时任务，可在「设置 → 已归档对话」中取消归档或彻底删除。网页对话保留。"
        busy={deletingId !== null}
        confirmLabel="归档"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => { if (pendingDelete) void deleteSession(pendingDelete) }}
      />
      {createGroupProjectId !== undefined ? <CreateGroupDialog
        projects={projects}
        initialProjectId={createGroupProjectId}
        onClose={() => setCreateGroupProjectId(undefined)}
        onCreated={group => { setCreateGroupProjectId(undefined); void window.api.openGroup(group.id) }}
      /> : null}
      <ConfirmDialog
        open={pendingExpandSession !== null}
        anchor={null}
        containerRef={navigationRef}
        title={`将“${pendingExpandSession?.title || '对话'}”扩展为群聊？`}
        description="该单聊会作为群聊的首位成员并保留原对话历史与终端状态；之后可随时在群聊中将其「移出」或「解散群聊」恢复为独立单聊。"
        confirmLabel="扩展为群聊"
        onCancel={() => setPendingExpandSession(null)}
        onConfirm={() => {
          const target = pendingExpandSession
          setPendingExpandSession(null)
          if (target) void window.api.expandSessionToGroup(target.id).catch(cause => {
            setNavigationError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '扩展为群聊失败。')
          })
        }}
      />
      <ConfirmDialog
        open={pendingDissolveGroup !== null}
        anchor={null}
        containerRef={navigationRef}
        title={`解散群聊“${pendingDissolveGroup?.title || '群聊'}”？`}
        description="将停止群内派发并解散此群聊，群内全部成员的底层会话将恢复回左侧独立单聊列表（保留各自对话历史与终端状态，不会被归档）。本群的群聊时间线记录将被清除。"
        confirmLabel="解散群聊"
        onCancel={() => setPendingDissolveGroup(null)}
        onConfirm={() => {
          const target = pendingDissolveGroup
          setPendingDissolveGroup(null)
          if (target) void window.api.dissolveGroup(target.id).then(ok => {
            if (ok) clearGroupDraftAndCache(target.id)
          }).catch(cause => {
            setNavigationError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '解散群聊失败。')
          })
        }}
      />
      <ConfirmDialog
        open={pendingArchiveGroup !== null}
        anchor={null}
        containerRef={navigationRef}
        title={`归档群聊“${pendingArchiveGroup?.title || '群聊'}”？`}
        description="将停止群内派发并一并归档群内所有 Agent 的底层会话，可在「设置 → 已归档对话」中恢复或彻底删除。网页对话保留。"
        confirmLabel="归档"
        onCancel={() => setPendingArchiveGroup(null)}
        onConfirm={() => {
          const target = pendingArchiveGroup
          setPendingArchiveGroup(null)
          if (target) void window.api.archiveGroup(target.id).then(ok => {
            if (ok) clearGroupDraftAndCache(target.id)
          }).catch(cause => {
            setNavigationError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '归档群聊失败。')
          })
        }}
      />
      <ToolWindowsHost sessionId={workspace.sessionId} theme={theme} blocked={workspaceModalOpen} />
    </div>
    </ToolWindowsProvider>
  )
}
