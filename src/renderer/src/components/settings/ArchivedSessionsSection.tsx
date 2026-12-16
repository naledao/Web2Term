import { useCallback, useEffect, useState } from 'react'
import type { JSX, RefObject } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { platformById } from '@shared/platforms'
import type { ArchivedManagedSessionSummary } from '@shared/types'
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
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [pendingPurge, setPendingPurge] = useState<ArchivedManagedSessionSummary | null>(null)
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null)

  useSettingsActivity(report, false, busyId !== null)

  const refresh = useCallback(async (clearNotice = false): Promise<void> => {
    setLoading(true)
    setLoadError('')
    if (clearNotice) setFeedback(null)
    try {
      setItems(await window.api.listArchivedManagedSessions())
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
    return () => { mounted = false; off() }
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
