import { useCallback, useEffect, useState } from 'react'
import type { JSX, RefObject } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { platformById } from '@shared/platforms'
import type { ArchivedManagedSessionSummary } from '@shared/types'
import type { ArchivedGroupSummary } from '@shared/group-chat'
import SettingsRow, { SettingsGroup, settingsError, useSettingsActivity } from './SettingsRow'
import type { SectionProps } from './SettingsRow'

function formatArchivedAt(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(value))
}

function sessionMeta(item: ArchivedManagedSessionSummary): string {
  const platform = platformById(item.platformId)?.label ?? item.platformId
  const kind = item.kind === 'web2term' ? '远程' : item.kind === 'ssh' ? 'SSH' : '本地'
  const parts = [platform, item.target ? `${kind} · ${item.target}` : kind]
  if (item.projectName) parts.push(`项目：${item.projectName}`)
  if (item.scheduledTaskCount > 0) parts.push(`${item.scheduledTaskCount} 个定时任务已暂停`)
  parts.push(`归档于 ${formatArchivedAt(item.archivedAt)}`)
  return parts.join(' · ')
}

export default function ArchivedSessionsSection({ active, container, report, onPurged }: {
  active: boolean
  container: RefObject<HTMLDivElement | null>
  report: SectionProps['report']
  onPurged(id: string): void
}): JSX.Element {
  const [items, setItems] = useState<ArchivedManagedSessionSummary[]>([])
  const [groups, setGroups] = useState<ArchivedGroupSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [pendingPurge, setPendingPurge] = useState<ArchivedManagedSessionSummary | null>(null)
  const [pendingGroupPurge, setPendingGroupPurge] = useState<ArchivedGroupSummary | null>(null)
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null)

  useSettingsActivity(report, false, busyId !== null)

  const refresh = useCallback(async (clearNotice = false): Promise<void> => {
    setLoading(true)
    setLoadError('')
    if (clearNotice) setFeedback(null)
    try {
      const [nextItems, nextGroups] = await Promise.all([
        window.api.listArchivedManagedSessions(),
        window.api.listArchivedGroups()
      ])
      setItems(nextItems)
      setGroups(nextGroups)
    } catch (error) {
      setLoadError(settingsError(error, '读取已归档对话失败，请重试。'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let mounted = true
    const off = window.api.onArchivedManagedSessionsChanged(next => {
      if (!mounted) return
      setItems(next)
      setLoading(false)
      setLoadError('')
    })
    const offGroups = window.api.onArchivedGroupsChanged(next => {
      if (!mounted) return
      setGroups(next)
    })
    return () => { mounted = false; off(); offGroups() }
  }, [])

  useEffect(() => {
    if (active) void refresh()
  }, [active, refresh])

  const unarchive = async (item: ArchivedManagedSessionSummary): Promise<void> => {
    if (busyId !== null) return
    setBusyId(item.id)
    setFeedback(null)
    try {
      const ok = await window.api.unarchiveManagedSession(item.id)
      if (!ok) {
        setFeedback({ error: true, message: '该对话已不在归档列表中，请刷新查看。' })
        await refresh()
        return
      }
      setItems(current => current.filter(entry => entry.id !== item.id))
      setFeedback({ error: false, message: `已取消归档“${item.title || '对话'}”，可在左侧列表打开。` })
    } catch (error) {
      setFeedback({ error: true, message: settingsError(error, '取消归档失败，请重试。') })
    } finally {
      setBusyId(null)
    }
  }

  const purge = async (item: ArchivedManagedSessionSummary): Promise<void> => {
    if (busyId !== null) return
    setBusyId(item.id)
    setFeedback(null)
    try {
      const ok = await window.api.deleteArchivedManagedSession(item.id)
      setPendingPurge(null)
      if (!ok) {
        setFeedback({ error: true, message: '该对话已不在归档列表中，请刷新查看。' })
        await refresh()
        return
      }
      onPurged(item.id)
      setItems(current => current.filter(entry => entry.id !== item.id))
      setFeedback({ error: false, message: `已彻底删除“${item.title || '对话'}”的本地数据。` })
    } catch (error) {
      setPendingPurge(null)
      setFeedback({ error: true, message: settingsError(error, '彻底删除失败，请重试。') })
    } finally {
      setBusyId(null)
    }
  }

  const unarchiveGroup = async (item: ArchivedGroupSummary): Promise<void> => {
    if (busyId !== null) return
    setBusyId('group:' + item.id)
    setFeedback(null)
    try {
      const ok = await window.api.unarchiveGroup(item.id)
      if (!ok) { setFeedback({ error: true, message: '该群聊已不在归档列表中，请刷新查看。' }); await refresh(); return }
      setGroups(current => current.filter(entry => entry.id !== item.id))
      setFeedback({ error: false, message: `已取消归档群聊“${item.title || '群聊'}”，可在左侧列表打开。` })
    } catch (error) {
      setFeedback({ error: true, message: settingsError(error, '取消归档群聊失败，请重试。') })
    } finally { setBusyId(null) }
  }

  const purgeGroup = async (item: ArchivedGroupSummary): Promise<void> => {
    if (busyId !== null) return
    setBusyId('group:' + item.id)
    setFeedback(null)
    try {
      const ok = await window.api.deleteArchivedGroup(item.id)
      setPendingGroupPurge(null)
      if (!ok) { setFeedback({ error: true, message: '该群聊已不在归档列表中，请刷新查看。' }); await refresh(); return }
      setGroups(current => current.filter(entry => entry.id !== item.id))
      setFeedback({ error: false, message: `已彻底删除群聊“${item.title || '群聊'}”的本地数据。` })
    } catch (error) {
      setPendingGroupPurge(null)
      setFeedback({ error: true, message: settingsError(error, '彻底删除群聊失败，请重试。') })
    } finally { setBusyId(null) }
  }

  const notice = feedback ? (
    <p className={feedback.error ? 'preferences-error' : 'preferences-flash'} role="status">{feedback.message}</p>
  ) : null

  return <>
    <SettingsGroup
      title={loading && !items.length ? '已归档对话' : `已归档对话（${items.length}）`}
      action={
        <button type="button" disabled={loading || busyId !== null} onClick={() => void refresh(true)}>
          {loading ? '刷新中…' : '刷新'}
        </button>
      }
      notice={notice}
    >
      {loadError ? (
        <div className="preferences-load-error" role="alert">
          <p>{loadError}</p>
          <button type="button" disabled={loading} onClick={() => void refresh(true)}>重试</button>
        </div>
      ) : loading && items.length === 0 ? (
        <SettingsRow title="正在读取已归档对话…" target="archived-list" />
      ) : items.length === 0 ? (
        <SettingsRow
          title="暂无已归档对话"
          target="archived-list"
          description="从左侧对话菜单选择「归档对话…」后，对话会出现在这里。"
        />
      ) : items.map((item, index) => (
        <SettingsRow
          key={item.id}
          title={item.title || '对话'}
          target={index === 0 ? 'archived-list' : undefined}
          description={sessionMeta(item)}
        >
          <button type="button" disabled={busyId !== null} onClick={() => void unarchive(item)}>
            {busyId === item.id ? '处理中…' : '取消归档'}
          </button>
          <button type="button" className="preferences-danger" disabled={busyId !== null} onClick={() => setPendingPurge(item)}>
            彻底删除
          </button>
        </SettingsRow>
      ))}
    </SettingsGroup>

    {groups.length > 0 ? <SettingsGroup title={`已归档群聊（${groups.length}）`}>
      {groups.map(item => (
        <SettingsRow
          key={item.id}
          title={item.title || '群聊'}
          description={[`${item.memberCount} 个 Agent`, item.projectName ? `项目：${item.projectName}` : '', `归档于 ${formatArchivedAt(item.archivedAt)}`].filter(Boolean).join(' · ')}
        >
          <button type="button" disabled={busyId !== null} onClick={() => void unarchiveGroup(item)}>
            {busyId === 'group:' + item.id ? '处理中…' : '取消归档'}
          </button>
          <button type="button" className="preferences-danger" disabled={busyId !== null} onClick={() => setPendingGroupPurge(item)}>
            彻底删除
          </button>
        </SettingsRow>
      ))}
    </SettingsGroup> : null}

    <Dialog.Root open={pendingGroupPurge !== null} onOpenChange={open => { if (!open && busyId === null) setPendingGroupPurge(null) }}>
      <Dialog.Portal container={container}>
        <Dialog.Backdrop className="account-dialog__backdrop" />
        <Dialog.Popup className="account-dialog">
          <div className="account-dialog__heading">
            <Dialog.Title>{`彻底删除群聊“${pendingGroupPurge?.title || '群聊'}”？`}</Dialog.Title>
          </div>
          <Dialog.Description>
            将彻底删除该群聊及群内 {pendingGroupPurge?.memberCount ?? 0} 个 Agent 的本地记录与消息历史，操作无法恢复；AI 网站上的网页对话不会被删除。
          </Dialog.Description>
          <div className="account-login__actions">
            <Dialog.Close disabled={busyId !== null}>取消</Dialog.Close>
            <button className="account-login__danger" type="button" disabled={busyId !== null}
              onClick={() => { if (pendingGroupPurge) void purgeGroup(pendingGroupPurge) }}>
              {busyId !== null ? '删除中…' : '彻底删除'}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>

    <Dialog.Root open={pendingPurge !== null} onOpenChange={open => { if (!open && busyId === null) setPendingPurge(null) }}>
      <Dialog.Portal container={container}>
        <Dialog.Backdrop className="account-dialog__backdrop" />
        <Dialog.Popup className="account-dialog">
          <div className="account-dialog__heading">
            <Dialog.Title>{`彻底删除“${pendingPurge?.title || '对话'}”？`}</Dialog.Title>
          </div>
          <Dialog.Description>
            {pendingPurge?.scheduledTaskCount
              ? `将彻底删除该对话在本地保存的聊天记录、图片附件、命令执行历史、${pendingPurge.scheduledTaskCount} 个定时任务及布局状态，操作无法恢复；AI 网站上的网页对话不会被删除。`
              : '将彻底删除该对话在本地保存的聊天记录、图片附件、命令执行历史、任务记录和布局状态，操作无法恢复；AI 网站上的网页对话不会被删除。'}
          </Dialog.Description>
          <div className="account-login__actions">
            <Dialog.Close disabled={busyId !== null}>取消</Dialog.Close>
            <button
              className="account-login__danger"
              type="button"
              disabled={busyId !== null}
              onClick={() => { if (pendingPurge) void purge(pendingPurge) }}
            >
              {busyId !== null ? '删除中…' : '彻底删除'}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  </>
}
