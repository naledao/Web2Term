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
