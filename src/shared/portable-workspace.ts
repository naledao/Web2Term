export interface PortableImportPreview {
  source: string
  projects: number
  sessions: number
  attachmentBytes: number
  draftsMigrated: boolean
}

export interface PortableImportReport extends PortableImportPreview {
  format: 1
  attachments: number
  accounts: number
  drafts: number
  tasks: number
  exportFiles?: number
}

export type PortableImportBlocker = 'content' | 'settings'

export interface PortableImportState {
  available: boolean
  blocker: PortableImportBlocker | null
  report: PortableImportReport | null
}

export function portableImportBlockerMessage(blocker: PortableImportBlocker): string {
  return blocker === 'settings'
    ? '当前工作区已保存共享设置。请使用新解压的便携目录导入，以保留这里的设置。'
    : '当前工作区已有数据。请使用新解压的空便携目录导入。'
}

export interface PortableLocalConfiguration {
  kind: 'notes' | 'mysql' | 'redis' | 'nacos'
  id: string
  hostId: string
  label: string
}

export interface PortableRecoveryItem {
  kind: 'project' | 'directory' | 'ssh' | 'device' | 'schedule'
  id: string
  title: string
  sessionId?: string
}
