import type { GroupAgent, GroupRosterChange } from './group-chat'

export const GROUP_MAX_PENDING_ROSTER_CHANGES = 24

export interface MemberNameMatch {
  start: number
  end: number
  hasAt: boolean
  name: string
}

export interface MemberReferenceResult {
  count: number
  matches: MemberNameMatch[]
}

export interface TextTransformResult {
  text: string
  count: number
  changed: boolean
}

export type GroupRoleImpactSeverity = 'broken' | 'possible' | 'none'

export interface GroupRoleImpact {
  agentId: string
  severity: GroupRoleImpactSeverity
  reasons: string[]
  referencedRemovedNames: string[]
  referencedOldNames: string[]
  hasEmptyRole: boolean
}

export interface RolePromptDiffLine {
  kind: 'context' | 'add' | 'remove'
  text: string
}

function isAsciiWordChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch)
}

function isEmailLocalChar(ch: string): boolean {
  return /[A-Za-z0-9._%+-]/.test(ch)
}

function isMentionBoundaryAfterChar(ch: string): boolean {
  return /[\s,，。.:：;；!！?？、()（）\[\]【】>"'”’\n\r]/.test(ch)
}

function isAsciiToken(text: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(text)
}

function findNameMatchesInText(
  text: string,
  targetName: string,
  allKnownNames: readonly string[] = []
): MemberNameMatch[] {
  const source = String(text ?? '')
  const needle = String(targetName ?? '').trim()
  if (!source || !needle) return []

  const lowerNeedle = needle.toLowerCase()
  const uniqueNames = new Set<string>()
  uniqueNames.add(needle)
  for (const raw of allKnownNames) {
    const cleaned = String(raw ?? '').trim()
    if (cleaned) uniqueNames.add(cleaned)
  }
  const sortedNames = [...uniqueNames].sort((a, b) => b.length - a.length)
  const occupied: Array<{ start: number; end: number }> = []
  const matches: MemberNameMatch[] = []

  const overlaps = (start: number, end: number): boolean =>
    occupied.some(span => start < span.end && end > span.start)

  // Pass 1: longest-first @mention scan so "@前端开发" blocks "@前端".
  for (const name of sortedNames) {
    const token = '@' + name
    let from = 0
    while (from < source.length) {
      const idx = source.indexOf(token, from)
      if (idx < 0) break
      const end = idx + token.length
      const prev = idx > 0 ? source[idx - 1] : ''
      const next = end < source.length ? source[end] : ''
      const validBefore = !prev || !isEmailLocalChar(prev)
      const isDomainDot = next === '.' && /[A-Za-z0-9]/.test(source[end + 1] ?? '')
      const validAfter = !next || (isMentionBoundaryAfterChar(next) && !isDomainDot)
      if (validBefore && validAfter && !overlaps(idx, end)) {
        occupied.push({ start: idx, end })
        if (name.toLowerCase() === lowerNeedle) {
          matches.push({ start: idx, end, hasAt: true, name })
        }
      }
      from = idx + 1
    }
  }

  // Pass 2: longest-first bare name scan (require length >= 2 to avoid single-char noise).
  for (const name of sortedNames) {
    if (name.length < 2) continue
    const ascii = isAsciiToken(name)
    let from = 0
    while (from < source.length) {
      const idx = source.indexOf(name, from)
      if (idx < 0) break
      const end = idx + name.length
      const prev = idx > 0 ? source[idx - 1] : ''
      const next = end < source.length ? source[end] : ''
      const validBefore = prev === '@' ? false : (!ascii || !prev || !isAsciiWordChar(prev))
      const validAfter = !ascii || !next || !isAsciiWordChar(next)
      if (validBefore && validAfter && !overlaps(idx, end)) {
        occupied.push({ start: idx, end })
        if (name.toLowerCase() === lowerNeedle) {
          matches.push({ start: idx, end, hasAt: false, name })
        }
      }
      from = idx + 1
    }
  }

  matches.sort((a, b) => a.start - b.start)
  return matches
}

export function findMemberNameReferences(
  rolePrompt: string,
  targetName: string,
  allKnownNames: readonly string[] = []
): MemberReferenceResult {
  const matches = findNameMatchesInText(rolePrompt, targetName, allKnownNames)
  return { count: matches.length, matches }
}

/** Replace references to `fromName` (both `@fromName` and unambiguous bare `fromName`) with `toName`. */
export function replaceMemberNameReferences(
  rolePrompt: string,
  fromName: string,
  toName: string,
  allKnownNames: readonly string[] = []
): TextTransformResult {
  const source = String(rolePrompt ?? '')
  const target = String(toName ?? '').trim()
  if (!source || !target || !String(fromName ?? '').trim() || fromName.trim() === target) {
    return { text: source, count: 0, changed: false }
  }
  const matches = findNameMatchesInText(source, fromName, allKnownNames)
  if (!matches.length) return { text: source, count: 0, changed: false }
  let out = ''
  let cursor = 0
  for (const match of matches) {
    out += source.slice(cursor, match.start)
    out += match.hasAt ? `@${target}` : target
    cursor = match.end
  }
  out += source.slice(cursor)
  return { text: out, count: matches.length, changed: out !== source }
}

const HANDOFF_ONLY_LINE_RE = /^\s*(?:\*\*)?(?:【交接】|【汇总】)(?:[：:]\s*|\s*)(?:\*\*)?\s*$/
const PUNCT_CLEANUP_RE = /[ \t]{2,}/g

/** Conservatively strip references to a removed member and drop emptied handoff lines. */
export function removeMemberReferences(
  rolePrompt: string,
  removedName: string,
  allKnownNames: readonly string[] = []
): TextTransformResult {
  const source = String(rolePrompt ?? '').replace(/\r\n/g, '\n')
  const name = String(removedName ?? '').trim()
  if (!source || !name) return { text: source, count: 0, changed: false }
  const totalMatches = findNameMatchesInText(source, name, allKnownNames)
  if (!totalMatches.length) return { text: source, count: 0, changed: false }

  const rawLines = source.split('\n')
  const nextLines: string[] = []
  let removedCount = 0

  for (const line of rawLines) {
    const matches = findNameMatchesInText(line, name, allKnownNames)
    if (!matches.length) {
      nextLines.push(line)
      continue
    }
    removedCount += matches.length
    let rebuilt = ''
    let cursor = 0
    for (const match of matches) {
      let cutStart = match.start
      let cutEnd = match.end
      // Trim adjacent list separator when removing from a peer list such as "@A、@B" or "@A @B".
      const after = line.slice(cutEnd)
      const before = line.slice(cursor, cutStart)
      const sepAfter = /^[ \t]*[、/／][ \t]*/.exec(after)
      const sepBefore = /[、/／][ \t]*$/.exec(before)
      if (sepAfter) {
        cutEnd += sepAfter[0].length
      } else if (sepBefore) {
        cutStart -= sepBefore[0].length
      } else if (/^[ \t]+$/.test(after.slice(0, 1)) && /[ \t]+$/.test(before.slice(-1))) {
        cutEnd += 1
      }
      rebuilt += line.slice(cursor, cutStart)
      cursor = cutEnd
    }
    rebuilt += line.slice(cursor)
    rebuilt = rebuilt
      .replace(PUNCT_CLEANUP_RE, ' ')
      .replace(/([，。；：、])\s*([，。；：])/g, '$2')
      .replace(/\s+([，。；：！？,.;:!?])/g, '$1')
      .replace(/[（(]\s*[)）]/g, '')
      .trimEnd()

    // Drop lines that became an empty handoff/join directive after stripping the sole target.
    if (HANDOFF_ONLY_LINE_RE.test(rebuilt) || !rebuilt.trim()) {
      continue
    }
    nextLines.push(rebuilt)
  }

  const text = nextLines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { text, count: removedCount, changed: text !== source.trim() }
}

/** Merge consecutive roster mutations so add+remove cancels out and chained renames collapse. */
export function compactRosterChanges(
  existing: readonly GroupRosterChange[],
  incoming: GroupRosterChange
): GroupRosterChange[] {
  const next = existing.map(item => ({ ...item }))
  const sameIdIndex = next.findIndex(item => item.agentId === incoming.agentId)

  if (incoming.kind === 'added') {
    if (sameIdIndex >= 0) next.splice(sameIdIndex, 1)
    next.push({ ...incoming })
  } else if (incoming.kind === 'role_updated') {
    if (sameIdIndex >= 0) {
      const prev = next[sameIdIndex]
      if (prev.kind === 'added') {
        prev.name = incoming.name
        prev.platformId = incoming.platformId
        prev.createdAt = incoming.createdAt
      } else if (prev.kind === 'renamed') {
        prev.name = incoming.name
        prev.platformId = incoming.platformId
        if (prev.previousRolePrompt === undefined && incoming.previousRolePrompt !== undefined) {
          prev.previousRolePrompt = incoming.previousRolePrompt
        }
        prev.createdAt = incoming.createdAt
      } else if (prev.kind === 'role_updated') {
        prev.name = incoming.name
        prev.platformId = incoming.platformId
        prev.createdAt = incoming.createdAt
      } else {
        next.push({ ...incoming })
      }
    } else {
      next.push({ ...incoming })
    }
  } else if (incoming.kind === 'renamed') {
    if (sameIdIndex >= 0) {
      const prev = next[sameIdIndex]
      if (prev.kind === 'added') {
        prev.name = incoming.name
        prev.platformId = incoming.platformId
        prev.createdAt = incoming.createdAt
      } else if (prev.kind === 'renamed') {
        const originName = prev.previousName || prev.name
        if (originName === incoming.name) {
          if (prev.previousRolePrompt !== undefined) {
            next[sameIdIndex] = {
              id: incoming.id,
              kind: 'role_updated',
              agentId: incoming.agentId,
              name: incoming.name,
              platformId: incoming.platformId,
              previousRolePrompt: prev.previousRolePrompt,
              createdAt: incoming.createdAt
            }
          } else {
            next.splice(sameIdIndex, 1)
          }
        } else {
          prev.name = incoming.name
          prev.previousName = originName
          prev.platformId = incoming.platformId
          prev.createdAt = incoming.createdAt
        }
      } else if (prev.kind === 'role_updated') {
        next[sameIdIndex] = {
          ...incoming,
          previousRolePrompt: prev.previousRolePrompt ?? incoming.previousRolePrompt
        }
      } else {
        next.push({ ...incoming })
      }
    } else {
      next.push({ ...incoming })
    }
  } else {
    // removed
    if (sameIdIndex >= 0) {
      const prev = next[sameIdIndex]
      if (prev.kind === 'added') {
        // Added and removed before syncing -> cancel both out.
        next.splice(sameIdIndex, 1)
      } else if (prev.kind === 'renamed') {
        const originName = prev.previousName || prev.name
        next[sameIdIndex] = {
          ...incoming,
          previousName: originName !== incoming.name ? originName : undefined
        }
      } else {
        next[sameIdIndex] = { ...incoming }
      }
    } else {
      next.push({ ...incoming })
    }
  }

  return next.slice(-GROUP_MAX_PENDING_ROSTER_CHANGES)
}

/** Collect all active, removed, and previous member names for prefix-safe matching. */
export function collectKnownMemberNames(
  agents: ReadonlyArray<Pick<GroupAgent, 'name'>>,
  changes: readonly GroupRosterChange[]
): string[] {
  const names = new Set<string>()
  for (const agent of agents) {
    if (agent.name.trim()) names.add(agent.name.trim())
  }
  for (const change of changes) {
    if (change.name.trim()) names.add(change.name.trim())
    if (change.previousName?.trim()) names.add(change.previousName.trim())
  }
  return [...names]
}

/** Rank how strongly each active member's role prompt is affected by recent roster changes. */
export function analyzeMemberRoleImpacts(
  agents: ReadonlyArray<Pick<GroupAgent, 'id' | 'name' | 'rolePrompt'>>,
  changes: readonly GroupRosterChange[]
): GroupRoleImpact[] {
  const knownNames = collectKnownMemberNames(agents, changes)
  const addedIds = new Set(changes.filter(item => item.kind === 'added').map(item => item.agentId))
  const renamedIds = new Set(changes.filter(item => item.kind === 'renamed').map(item => item.agentId))
  const roleUpdatedIds = new Set(changes.filter(item => item.kind === 'role_updated').map(item => item.agentId))
  const hasAdded = changes.some(item => item.kind === 'added')
  const hasRemoved = changes.some(item => item.kind === 'removed')
  const hasRenamed = changes.some(item => item.kind === 'renamed')
  const hasRoleUpdated = changes.some(item => item.kind === 'role_updated')

  return agents.map(agent => {
    const prompt = String(agent.rolePrompt ?? '').trim()
    const hasEmptyRole = !prompt
    const referencedRemovedNames: string[] = []
    const referencedOldNames: string[] = []
    const reasons: string[] = []
    const seenReasons = new Set<string>()
    const addReason = (reason: string): void => {
      if (!seenReasons.has(reason)) {
        seenReasons.add(reason)
        reasons.push(reason)
      }
    }

    if (prompt) {
      for (const change of changes) {
        if (change.kind === 'removed') {
          const hitCurrent = findMemberNameReferences(prompt, change.name, knownNames).count > 0
          const hitOld = Boolean(
            change.previousName &&
            change.previousName !== change.name &&
            findMemberNameReferences(prompt, change.previousName, knownNames).count > 0
          )
          if (hitCurrent && !referencedRemovedNames.includes(change.name)) {
            referencedRemovedNames.push(change.name)
            addReason(`引用了已移出成员「${change.name}」`)
          }
          if (hitOld && change.previousName && !referencedRemovedNames.includes(change.previousName)) {
            referencedRemovedNames.push(change.previousName)
            addReason(`引用了已移出成员「${change.previousName}」`)
          }
        } else if (change.kind === 'renamed' && change.previousName && change.previousName !== change.name) {
          if (findMemberNameReferences(prompt, change.previousName, knownNames).count > 0) {
            if (!referencedOldNames.includes(change.previousName)) {
              referencedOldNames.push(change.previousName)
              addReason(`仍包含旧名「${change.previousName}」（现名「${change.name}」）`)
            }
          }
        }
      }
    }

    if (referencedRemovedNames.length > 0 || referencedOldNames.length > 0) {
      return {
        agentId: agent.id,
        severity: 'broken' as const,
        reasons,
        referencedRemovedNames,
        referencedOldNames,
        hasEmptyRole
      }
    }

    if (!hasEmptyRole && !addedIds.has(agent.id)) {
      if (hasAdded) addReason('新增成员后可能需要收窄边界或补充交接')
      if (hasRemoved) addReason('成员移出后可能需要确认是否接手相关职责')
      if (hasRenamed && !renamedIds.has(agent.id)) addReason('成员改名后可能需要确认职责与交接表述')
      if (hasRoleUpdated && !roleUpdatedIds.has(agent.id)) addReason('成员职责调整后可能需要同步分工边界或交接规则')
      if (reasons.length > 0) {
        return {
          agentId: agent.id,
          severity: 'possible' as const,
          reasons,
          referencedRemovedNames,
          referencedOldNames,
          hasEmptyRole
        }
      }
    }

    return {
      agentId: agent.id,
      severity: 'none' as const,
      reasons,
      referencedRemovedNames,
      referencedOldNames,
      hasEmptyRole
    }
  })
}

export function formatRosterChangeSummary(changes: readonly GroupRosterChange[]): string {
  const parts: string[] = []
  const added = changes.filter(item => item.kind === 'added')
  const removed = changes.filter(item => item.kind === 'removed')
  const renamed = changes.filter(item => item.kind === 'renamed')
  const roleUpdated = changes.filter(item => item.kind === 'role_updated')
  if (added.length > 0) {
    parts.push(`+ ${added.slice(0, 2).map(item => item.name).join('、')}${added.length > 2 ? ` 等 ${added.length} 人` : ''}`)
  }
  if (removed.length > 0) {
    parts.push(`- ${removed.slice(0, 2).map(item => item.name).join('、')}${removed.length > 2 ? ` 等 ${removed.length} 人` : ''}`)
  }
  if (renamed.length > 0) {
    const first = renamed[0]
    parts.push(
      renamed.length === 1
        ? `改名 ${first.previousName ?? ''} → ${first.name}`.trim()
        : `改名 ${renamed.length} 人`
    )
  }
  if (roleUpdated.length > 0) {
    parts.push(`职责调整 ${roleUpdated.slice(0, 2).map(item => item.name).join('、')}${roleUpdated.length > 2 ? ` 等 ${roleUpdated.length} 人` : ''}`)
  }
  return parts.join(' · ')
}

const MAX_LCS_LINES = 160

/** Compute a clean line-level diff for role prompt preview cards. */
export function computeLineDiff(beforeText: string, afterText: string): RolePromptDiffLine[] {
  const before = String(beforeText ?? '').replace(/\r\n/g, '\n')
  const after = String(afterText ?? '').replace(/\r\n/g, '\n')
  if (before === after) {
    return before ? before.split('\n').map(text => ({ kind: 'context', text })) : []
  }
  const a = before ? before.split('\n') : []
  const b = after ? after.split('\n') : []

  // Fast fallback for very long prompts to keep rendering instant.
  if (a.length * b.length > MAX_LCS_LINES * MAX_LCS_LINES) {
    return [
      ...a.map(text => ({ kind: 'remove' as const, text })),
      ...b.map(text => ({ kind: 'add' as const, text }))
    ]
  }

  const m = a.length
  const n = b.length
  const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const lines: RolePromptDiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'context', text: a[i] })
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ kind: 'remove', text: a[i] })
      i++
    } else {
      lines.push({ kind: 'add', text: b[j] })
      j++
    }
  }
  while (i < m) lines.push({ kind: 'remove', text: a[i++] })
  while (j < n) lines.push({ kind: 'add', text: b[j++] })
  return lines
}
