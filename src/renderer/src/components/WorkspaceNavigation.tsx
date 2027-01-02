import { useEffect, useRef, useState } from 'react'
import type { DragEvent, ReactElement, ReactNode, RefObject } from 'react'
import { Menu } from '@base-ui/react/menu'
import type { ManagedSessionSummary, WorkspaceProject } from '@shared/types'
import type { GroupSummary } from '@shared/group-chat'
import { platformById } from '@shared/platforms'
import WorkspaceIcon from './WorkspaceIcon'
import './WorkspaceNavigation.css'

function compactionBadge(item: Pick<ManagedSessionSummary, 'compacting' | 'generatingHandoff' | 'handingOffAccount'>): {
  label: string
  status: string
  suffix: string
} | null {
  if (item.handingOffAccount) return { label: '交接中', status: '正在交接至新账号', suffix: ' · 交接中' }
  if (item.generatingHandoff) return { label: '生成中', status: '正在生成交接文档', suffix: ' · 生成交接文档中' }
  if (item.compacting) return { label: '压缩中', status: '正在压缩会话', suffix: ' · 压缩中' }
  return null
}

function Icon({ kind }: { kind: 'folder' | 'open' | 'plus' | 'more' | 'group' }): ReactElement {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'folder' || kind === 'open' ? <><path d="M3 8V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2" />{kind === 'open' ? <path d="M3 9h17a1 1 0 0 1 1 1.3l-2 8a2 2 0 0 1-2 1.7H5a2 2 0 0 1-2-2z" /> : <path d="M3 8h18v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />}</> : null}
    {kind === 'plus' ? <path d="M12 5v14M5 12h14" /> : null}
    {kind === 'more' ? <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></> : null}
    {kind === 'group' ? <><circle cx="9" cy="8" r="3" /><circle cx="16.5" cy="9.5" r="2.2" /><path d="M3.5 18.5c0-2.6 2.5-4.5 5.5-4.5s5.5 1.9 5.5 4.5" /><path d="M15.2 14.3c2.4.2 4.3 1.7 4.3 3.7" /></> : null}
  </svg>
}

function Actions({ label, container, children }: {
  label: string
  container: RefObject<HTMLDivElement | null>
  children: ReactNode | ((trigger: RefObject<HTMLButtonElement | null>) => ReactNode)
}): ReactElement {
  const actionSelected = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <Menu.Root modal={false} onOpenChange={open => { if (open) actionSelected.current = false }}>
    <Menu.Trigger ref={trigger} className="workspace-navigation__icon workspace-navigation__more" aria-label={label} title={label}><Icon kind="more" /></Menu.Trigger>
    <Menu.Portal container={container}>
      <Menu.Positioner side="bottom" align="end" positionMethod="fixed" sideOffset={4} collisionPadding={6} className="workspace-navigation-menu-positioner">
        <Menu.Popup className="workspace-navigation-menu" onClickCapture={() => { actionSelected.current = true }}
          finalFocus={() => !actionSelected.current}>{typeof children === 'function' ? children(trigger) : children}</Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

export default function WorkspaceNavigation({ sessions, groups = [], projects, activeId, activeGroupId = null, container, creating, newChatButton, status, onNewChat, onNewGroup, onExpandToGroup, onNewProject, onEditProject, onRemoveProject, onMoveSession, onDeleteSession, onDissolveGroup, onArchiveGroup }: {
  sessions: ManagedSessionSummary[]
  groups?: GroupSummary[]
  projects: WorkspaceProject[]
  activeId: string | null
  activeGroupId?: string | null
  container: RefObject<HTMLDivElement | null>
  creating: boolean
  newChatButton: RefObject<HTMLButtonElement | null>
  status: string
  onNewChat(projectId: string | null): void
  onNewGroup?(projectId: string | null): void
  onExpandToGroup?(session: ManagedSessionSummary): void
  onNewProject(): void
  onEditProject(project: WorkspaceProject): void
  onRemoveProject(project: WorkspaceProject, anchor: HTMLButtonElement | null): void
  onMoveSession(session: ManagedSessionSummary): void
  onDeleteSession(session: ManagedSessionSummary, anchor: HTMLButtonElement | null): void
  onDissolveGroup?(group: GroupSummary): void
  onArchiveGroup?(group: GroupSummary): void
}): ReactElement {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      const value = JSON.parse(localStorage.getItem('layout.workspaceProjectsCollapsed') || '{}')
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    } catch { return {} }
  })
  const [renaming, setRenaming] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const saving = useRef(false)
  const activeProject = sessions.find(item => item.id === activeId)?.projectId
  useEffect(() => {
    if (activeProject) setCollapsed(current => current[activeProject] ? { ...current, [activeProject]: false } : current)
  }, [activeId, activeProject])
  useEffect(() => {
    try { localStorage.setItem('layout.workspaceProjectsCollapsed', JSON.stringify(collapsed)) } catch { /* Optional layout preference. */ }
  }, [collapsed])

  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setError('')
    try { await action() } catch (cause) {
      setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '操作失败，请重试。')
    }
  }
  const rename = (item: ManagedSessionSummary): void => {
    saving.current = false
    setDraft(item.title)
    setRenaming(item.id)
  }
  const saveRename = async (id: string): Promise<void> => {
    if (saving.current) return
    saving.current = true
    setRenaming(null)
    await run(async () => {
      if (!draft.trim()) throw new Error('对话名称不能为空。')
      if (!await window.api.renameManagedSession(id, draft)) throw new Error('对话已关闭。')
    })
  }
  const row = (item: ManagedSessionSummary): ReactElement => {
    const badge = compactionBadge(item)
    const isConfirmation = item.humanVerificationKind === 'confirmation'
    const hvSuffix = item.humanVerification ? (isConfirmation ? ' · 需手动确认' : ' · 需真人验证') : ''
    const hvLabel = isConfirmation ? '需要手动确认弹窗' : '需要完成真人验证'
    const hvBadge = isConfirmation ? '确认' : '验证'
    const limitLabel = item.usageLimitResetLabel
      ? `消息额度已用完（恢复时间：${item.usageLimitResetLabel}）`
      : '消息额度已用完'
    const limitSuffix = item.usageLimit ? ` · ${limitLabel}` : ''
    return <div key={item.id}
    className={'workspace-navigation__chat' + (item.id === activeId ? ' is-active' : '')}
    draggable={renaming !== item.id}
    onDragStart={event => { event.dataTransfer.setData('application/x-workspace-session', item.id); event.dataTransfer.effectAllowed = 'move' }}>
    {renaming === item.id ? <input className="workspace-navigation__rename" autoFocus value={draft} aria-label="工作区名称" maxLength={120}
      onFocus={event => event.currentTarget.select()} onChange={event => setDraft(event.target.value)} onBlur={() => void saveRename(item.id)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Enter') { event.preventDefault(); void saveRename(item.id) }
        if (event.key === 'Escape') { saving.current = true; setRenaming(null) }
      }} /> : <>
      <button type="button" className="workspace-navigation__chat-link" aria-current={item.id === activeId ? 'page' : undefined}
        title={`${item.title}\n${platformById(item.platformId)?.label ?? item.platformId} · ${item.target}${badge?.suffix ?? ''}${hvSuffix}${limitSuffix}${item.taskRunning ? ' · 执行中' : ''}${item.activeBackgroundTaskCount ? ` · ${item.activeBackgroundTaskCount} 个后台任务运行中` : ''}`}
        onClick={() => void run(async () => { if (!await window.api.openManagedSession(item.id)) throw new Error('对话已关闭，请重新选择。') })}
        onDoubleClick={() => rename(item)}>
        <span className="workspace-navigation__title">{item.title || '本地'}</span>
        {item.humanVerification ? <span className="workspace-navigation__verify" role="alert"
          aria-label={hvLabel} title={hvLabel}>{hvBadge}</span> : null}
        {item.usageLimit ? <span className="workspace-navigation__limit" role="alert"
          aria-label={limitLabel} title={limitLabel}>额度</span> : null}
        {badge ? <span className="workspace-navigation__compacting" role="status"
          aria-label={badge.status} title={badge.status}>
          <span className="workspace-navigation__compacting-spinner" aria-hidden="true" />{badge.label}
        </span> : null}
        {item.activeBackgroundTaskCount ? <span className="workspace-navigation__background" role="status"
          aria-label={`${item.activeBackgroundTaskCount} 个后台任务运行中`}
          title={`${item.activeBackgroundTaskCount} 个后台任务运行中`}>后台 {item.activeBackgroundTaskCount}</span> : null}
        {item.taskRunning ? <span className="workspace-navigation__running" role="img" aria-label="执行中" title="执行中" /> : null}
        {item.unseenCompletedCount ? <span className="workspace-navigation__unseen" aria-label={`${item.unseenCompletedCount} 个任务已完成`}>{item.unseenCompletedCount}</span> : null}
      </button>
      <Actions label={`${item.title}的操作`} container={container}>
        {trigger => <>
          <Menu.Item onClick={() => rename(item)}>重命名</Menu.Item>
          {item.needsLocalDirectory ? <Menu.Item onClick={() => void run(() => window.api.locatePortableSession(item.id).then(() => {}))}>定位对话目录…</Menu.Item> : null}
          {onExpandToGroup ? <Menu.Item className="workspace-navigation-menu__item-with-badge" onClick={() => onExpandToGroup(item)}><span>扩展为群聊…</span><span className="group-preview-badge" title="多 Agent 群聊为预览功能">预览</span></Menu.Item> : null}
          <Menu.Item onClick={() => onMoveSession(item)}>移动到项目…</Menu.Item>
          {item.id !== activeId && item.hasLoadedChatPages &&
            <Menu.Item onClick={() => void run(() => window.api.unloadManagedSessionPages(item.id))}>释放网页内存</Menu.Item>}
          <Menu.Item onClick={() => onDeleteSession(item, trigger.current)}>归档对话…</Menu.Item>
        </>}
      </Actions>
    </>}
  </div>
  }
  const groupRow = (group: GroupSummary): ReactElement => {
    const isActive = group.id === activeGroupId
    const totalHv = group.humanVerificationCount ?? 0
    const confirmHv = group.humanConfirmationCount ?? 0
    const groupHvTitle = confirmHv <= 0
      ? '需要完成真人验证'
      : confirmHv >= totalHv
        ? '需要手动确认弹窗'
        : '需要完成真人验证或手动确认弹窗'
    const groupHvBadge = confirmHv <= 0 ? '验证' : confirmHv >= totalHv ? '确认' : '待处理'
    const totalLimit = group.usageLimitCount ?? 0
    return <div key={'group:' + group.id} className={'workspace-navigation__chat' + (isActive ? ' is-active' : '')}>
      <button type="button" className="workspace-navigation__chat-link" aria-current={isActive ? 'page' : undefined}
        title={`${group.title}\n群聊（预览） · ${group.memberCount} 个 Agent${group.taskRunning ? ' · 运行中' : ''}${group.loginRequiredCount ? ` · ${group.loginRequiredCount} 个需登录` : ''}${totalHv ? ` · ${totalHv} 个${groupHvTitle}` : ''}${totalLimit ? ` · ${totalLimit} 个消息额度已用完` : ''}${group.pendingQuestionCount > 0 ? ` · ${group.pendingQuestionCount} 个待回答` : ''}${group.brokenRoleCount > 0 ? ` · ${group.brokenRoleCount} 位职责引用失效` : group.pendingRosterChangeCount > 0 ? ` · ${group.pendingRosterChangeCount} 项职责待同步` : ''}`}
        onClick={() => void run(async () => { if (!await window.api.openGroup(group.id)) throw new Error('群聊已关闭或已归档。') })}>
        <Icon kind="group" />
        <span className="workspace-navigation__title">{group.title || '群聊'}</span>
        <span className="workspace-navigation__background" title={`${group.memberCount} 个 Agent`}>{group.memberCount}</span>
        {group.loginRequiredCount ? <span className="workspace-navigation__verify" role="alert"
          title={`${group.loginRequiredCount} 个成员需要登录`}
          aria-label={`${group.loginRequiredCount} 个成员需要登录`}>登录{group.loginRequiredCount > 1 ? group.loginRequiredCount : ''}</span> : null}
        {totalHv ? <span className="workspace-navigation__verify" role="alert"
          title={`${totalHv} 个成员${groupHvTitle}`}
          aria-label={`${totalHv} 个成员${groupHvTitle}`}>{groupHvBadge}{totalHv > 1 ? totalHv : ''}</span> : null}
        {totalLimit ? <span className="workspace-navigation__limit" role="alert"
          title={`${totalLimit} 个成员消息额度已用完`}
          aria-label={`${totalLimit} 个成员消息额度已用完`}>额度{totalLimit > 1 ? totalLimit : ''}</span> : null}
        {group.pendingQuestionCount > 0 ? <span className="workspace-navigation__question" title={`${group.pendingQuestionCount} 个待回答问题`} aria-label={`${group.pendingQuestionCount} 个待回答问题`}>?{group.pendingQuestionCount > 1 ? group.pendingQuestionCount : ''}</span> : null}
        {group.pendingExecutionCount > 0 ? <span className="workspace-navigation__unseen" title={`${group.pendingExecutionCount} 个待审批请求`}>{group.pendingExecutionCount}</span> : null}
        {group.brokenRoleCount > 0 ? <span className="workspace-navigation__role-sync is-broken" title={`${group.brokenRoleCount} 位成员职责引用已失效`} aria-label={`${group.brokenRoleCount} 位成员职责引用已失效`}>!{group.brokenRoleCount > 1 ? group.brokenRoleCount : ''}</span>
          : group.pendingRosterChangeCount > 0 ? <span className="workspace-navigation__role-sync is-pending" title={`${group.pendingRosterChangeCount} 项成员或职责变动待同步`} aria-label={`${group.pendingRosterChangeCount} 项职责待同步`}>{group.pendingRosterChangeCount}</span> : null}
        {group.taskRunning ? <span className="workspace-navigation__running" role="img" aria-label="执行中" title="执行中" /> : null}
      </button>
      {onDissolveGroup || onArchiveGroup ? <Actions label={`${group.title}的操作`} container={container}>
        {() => <>
          {onDissolveGroup ? <Menu.Item onClick={() => onDissolveGroup(group)}>解散群聊…</Menu.Item> : null}
          {onArchiveGroup ? <Menu.Item className="is-danger" onClick={() => onArchiveGroup(group)}>归档群聊…</Menu.Item> : null}
        </>}
      </Actions> : null}
    </div>
  }
  const drop = (event: DragEvent, projectId: string | null): void => {
    event.preventDefault()
    const id = event.dataTransfer.getData('application/x-workspace-session')
    if (!sessions.some(item => item.id === id)) return
    if (projectId) setCollapsed(current => ({ ...current, [projectId]: false }))
    void run(async () => { if (!await window.api.moveManagedSession(id, projectId)) throw new Error('移动失败，对话可能已关闭。') })
  }
  const dragOver = (event: DragEvent): void => {
    if (event.dataTransfer.types.includes('application/x-workspace-session')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' }
  }
  const term = query.trim().toLowerCase()
  const matches = (item: ManagedSessionSummary): boolean => !term || `${item.title} ${item.target}`.toLowerCase().includes(term)
  const matchesGroup = (group: GroupSummary): boolean => !term || group.title.toLowerCase().includes(term)
  const ungrouped = sessions.filter(item => matches(item) && (!item.projectId || !projects.some(project => project.id === item.projectId)))
  const ungroupedGroups = groups.filter(group => matchesGroup(group) && (!group.projectId || !projects.some(project => project.id === group.projectId)))
  const projectRows = projects.map(project => {
    const all = `${project.name} ${project.directory ?? ''}`.toLowerCase().includes(term)
    const chats = sessions.filter(item => item.projectId === project.id && (all || matches(item)))
    const projectGroups = groups.filter(group => group.projectId === project.id && (all || matchesGroup(group)))
    return { project, chats, projectGroups, all }
  }).filter(group => group.all || group.chats.length || group.projectGroups.length)
  return <div className="workspace-navigation">
    <div className="workbench-nav-tools">
      <button type="button" disabled={creating} onClick={() => onNewChat(activeProject ?? null)}>
        <WorkspaceIcon name="Plus" />新建工作区
      </button>
      {onNewGroup ? <button type="button" disabled={creating} title="新建多 Agent 群聊（预览功能）" onClick={() => onNewGroup(activeProject ?? null)}>
        <Icon kind="group" />新建群聊
        <span className="group-preview-badge">预览</span>
      </button> : null}
      <label><WorkspaceIcon name="Search" /><input type="search" value={query} placeholder="搜索项目和工作区" aria-label="搜索项目和工作区"
        onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) setQuery('') }} /></label>
    </div>
    <div className="workspace-navigation__list">
      {term && !projectRows.length && !ungrouped.length && !ungroupedGroups.length && <p className="workbench-nav-empty" role="status">没有匹配的项目、工作区或群聊</p>}
      <div className="workspace-navigation__section-head">
        <h2>项目</h2>
        <button type="button" className="workspace-navigation__icon" aria-label="新建项目" title="新建项目"
          onClick={onNewProject}><Icon kind="plus" /></button>
      </div>
      {projectRows.map(({ project, chats, projectGroups }) => <section className="workspace-navigation__project" key={project.id} onDragOver={dragOver} onDrop={event => drop(event, project.id)}>
        <div className="workspace-navigation__project-head">
          <button type="button" className="workspace-navigation__folder" title={project.needsDirectory ? '待定位项目目录' : project.directory ? `${project.name}\n${project.directory}` : `${project.name}\n默认目录`}
            aria-expanded={!!term || !collapsed[project.id]} aria-controls={`workspace-project-${project.id}`}
            disabled={!!term}
            onClick={() => setCollapsed(current => ({ ...current, [project.id]: !current[project.id] }))}>
            <Icon kind={!term && collapsed[project.id] ? 'folder' : 'open'} /><span className="workspace-navigation__title">{project.name}</span>
          </button>
          <button type="button" className="workspace-navigation__icon workspace-navigation__add" disabled={creating} aria-label={`在${project.name}中新建工作区`} title="新建工作区"
            onClick={() => { setCollapsed(current => ({ ...current, [project.id]: false })); onNewChat(project.id) }}><Icon kind="plus" /></button>
          <Actions label={`${project.name}的项目操作`} container={container}>
            {trigger => <>
              <Menu.Item disabled={creating} onClick={() => onNewChat(project.id)}>新建工作区</Menu.Item>
              {onNewGroup ? <Menu.Item className="workspace-navigation-menu__item-with-badge" disabled={creating} onClick={() => onNewGroup(project.id)}><span>新建群聊…</span><span className="group-preview-badge" title="多 Agent 群聊为预览功能">预览</span></Menu.Item> : null}
              {project.directory.trim() ? <Menu.Item onClick={() => void run(() => window.api.revealWorkspaceProject(project.id))}>
                在资源管理器中显示
              </Menu.Item> : null}
              <Menu.Item onClick={() => onEditProject(project)}>{project.needsDirectory ? '定位项目目录…' : '编辑项目…'}</Menu.Item>
              <Menu.Item className="is-danger" onClick={() => onRemoveProject(project, trigger.current)}>移除项目…</Menu.Item>
            </>}
          </Actions>
        </div>
        <div id={`workspace-project-${project.id}`} className="workspace-navigation__children" hidden={!term && !!collapsed[project.id]}>
          {projectGroups.map(groupRow)}
          {chats.map(row)}
        </div>
      </section>)}
      <section className="workspace-navigation__ungrouped" aria-labelledby="workspace-local-chats-heading" onDragOver={dragOver} onDrop={event => drop(event, null)}>
        <div className="workspace-navigation__section-head">
          <h2 id="workspace-local-chats-heading">本电脑</h2>
          <button type="button" ref={newChatButton} className="workspace-navigation__icon" disabled={creating} aria-label="在本电脑中新建工作区" title="新建工作区"
            onClick={() => onNewChat(null)}><Icon kind="plus" /></button>
        </div>
        {ungroupedGroups.map(groupRow)}
        {ungrouped.map(row)}
      </section>
    </div>
    {error || status ? <p className="workspace-navigation__error" role="alert">{error || status}</p> : null}
  </div>
}
