export type ReviewSide = 'old' | 'new'
export type ReviewPriority = 'P0' | 'P1' | 'P2' | 'P3'
export interface ReviewComparison { id: string; base: string | null; head: string; merge: boolean }
export interface ReviewLocation {
  comparison: string
  side: ReviewSide
  path: string
  from: number
  to: number
}
export interface ReviewFinding {
  id: string
  priority: ReviewPriority
  title: string
  trigger: string
  impact: string
  suggestion: string
  location: ReviewLocation
  related: ReviewLocation[]
  resolved: boolean
  repairAvailable: boolean
}
export interface ReviewReport {
  summary: string
  findings: ReviewFinding[]
  complete: boolean
  notes: string[]
}
export function reviewRevisions(input: unknown): string[] {
  if (typeof input !== 'string' || input.length > 1500) throw new Error('请输入一条或多条 Git 提交修订号。')
  const revisions = input.trim().split(/[\s,，]+/).filter(Boolean)
  if (!revisions.length || revisions.length > 20) throw new Error('每次可审查 1 至 20 条提交。')
  for (const revision of revisions) {
    if (!/^[a-fA-F0-9]{4,64}$/.test(revision)) throw new Error('无效的 Git 提交修订号：' + revision)
  }
  return [...new Set(revisions.map(revision => revision.toLowerCase()))]
}

export function reviewComposerInput(draft: string): string | null {
  const command = /^\/review(?=\s|$)/i.exec(draft.trimStart())
  return command ? draft.trimStart().slice(command[0].length).trim() : null
}

/** Only an exact instruction in the application report composer is a write request. */
export function reviewRepairIds(text: string): string[] | null {
  const match = /^修复(?:\s+([Ff]\d{2,3}(?:[\s,，、]+[Ff]\d{2,3})*))?$/.exec(text.trim())
  return match ? match[1] ? [...new Set(match[1].toUpperCase().split(/[\s,，、]+/))] : [] : null
}
