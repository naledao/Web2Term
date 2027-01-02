import { useEffect, useRef, useState } from 'react'
import { FEEDBACK_MAX_ATTACHMENTS, FEEDBACK_MAX_FILE_BYTES } from '../../../shared/feedback'

interface PendingFile {
  file: File
  owner: string
  uploadId: string
  percent?: number
  attachmentId?: string
  error?: string
}

const pending = (file: File, owner: string): PendingFile => ({ file, owner, uploadId: crypto.randomUUID() })

export function useFeedbackUploads(accountKey: string, loginExpired: (message: string) => void) {
  const [files, setFiles] = useState<PendingFile[]>([])
  const active = useRef(new Set<string>())

  function cancel(id: string): void {
    if (active.current.delete(id)) window.api.cancelFeedbackUpload(id)
  }

  useEffect(() => {
    setFiles([])
    const running = active.current
    return () => {
      for (const id of running) window.api.cancelFeedbackUpload(id)
      running.clear()
    }
  }, [accountKey])

  useEffect(() => window.api.onFeedbackUploadProgress(({ uploadId, percent }) => {
    if (active.current.has(uploadId)) {
      setFiles(list => list.map(row => row.uploadId === uploadId ? { ...row, percent } : row))
    }
  }), [])

  useEffect(() => {
    const upload = async ({ file, uploadId }: PendingFile): Promise<void> => {
      const update = (patch: Partial<PendingFile>): void => {
        setFiles(list => list.map(row => row.uploadId === uploadId ? { ...row, ...patch } : row))
      }
      active.current.add(uploadId)
      update({ percent: 0 })
      try {
        const data = new Uint8Array(await file.arrayBuffer())
        if (!active.current.has(uploadId)) return
        const result = await window.api.uploadFeedbackAttachment({ uploadId, accountKey, name: file.name, mimeType: file.type, data })
        if (!active.current.has(uploadId)) return
        if (result.ok) update({ attachmentId: result.value, percent: 100 })
        else if (result.loginRequired) loginExpired(result.message)
        else update({ error: result.message })
      } catch {
        if (active.current.has(uploadId)) update({ error: '读取或上传文件失败，请重试。' })
      } finally { active.current.delete(uploadId) }
    }
    // Limit concurrent reads and IPC copies of large attachments.
    for (const row of files) {
      if (!accountKey || active.current.size >= 2) break
      if (row.owner === accountKey && row.percent === undefined && !active.current.has(row.uploadId)) void upload(row)
    }
  }, [files, accountKey, loginExpired])

  function add(selected: FileList): string {
    if (files.length + selected.length > FEEDBACK_MAX_ATTACHMENTS) return `每条反馈最多添加 ${FEEDBACK_MAX_ATTACHMENTS} 个附件。`
    const batch = Array.from(selected)
    for (const file of batch) {
      if (!file.size) return `“${file.name}”为空，无法上传。`
      if (file.size > FEEDBACK_MAX_FILE_BYTES) return `“${file.name}”超过 20 MB，请选择更小的文件。`
    }
    const rows = batch.map(file => pending(file, accountKey))
    setFiles(list => [...list, ...rows])
    return ''
  }

  return {
    files, add,
    ready: files.every(row => row.owner === accountKey && row.attachmentId),
    clear: () => setFiles([]),
    invalidate: () => setFiles(list => list.map(row => ({ ...row, attachmentId: undefined, error: '附件已失效，请重新上传。' }))),
    remove: (id: string) => {
      cancel(id)
      setFiles(list => list.filter(row => row.uploadId !== id))
    },
    retry: (id: string) => {
      const row = files.find(file => file.uploadId === id)
      if (!row?.error) return
      const next = pending(row.file, accountKey)
      setFiles(list => list.map(file => file.uploadId === id ? next : file))
    }
  }
}
