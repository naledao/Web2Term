import {
  GROUP_AGENT_NAME_MAX,
  GROUP_ROLE_PROMPT_MAX,
  isReservedGroupAgentName,
  normalizeGroupAgentName,
  normalizeRolePrompt
} from './group-chat'
import type { GroupDispatchMode, GroupRosterChange } from './group-chat'
import type { ChatPlatform } from './platforms'

export type GroupAgentAssistantMode = 'create' | 'edit' | 'sync_roles'

export type GroupAgentAssistantStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'needs-login'
  | 'sending'
  | 'generating'
  | 'error'

export interface GroupAgentDraftSuggestion {
  name: string
  rolePrompt: string
}

export interface GroupRoleUpdateSuggestion {
  agentId: string
  name: string
  rolePrompt: string
  reason: string
}

export interface GroupAgentAssistantMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  displayText: string
  draft: GroupAgentDraftSuggestion | null
  roleUpdates?: GroupRoleUpdateSuggestion[] | null
  createdAt: number
}

export interface GroupAgentAssistantContextMember {
  id: string
  name: string
  platformId: string
  rolePrompt: string
}

export interface GroupAgentAssistantContext {
  groupId: string
  groupTitle: string
  dispatchMode: GroupDispatchMode
  mode: GroupAgentAssistantMode
  existingAgents: GroupAgentAssistantContextMember[]
  currentAgent?: {
    id?: string
    name: string
    rolePrompt: string
    platformId: string
  }
  rosterChanges?: GroupRosterChange[]
  includeGroupContext: boolean
}

export interface GroupAgentAssistantState {
  id: string
  platformId: string
  accountId: string
  accountLabel: string
  status: GroupAgentAssistantStatus
  statusText: string
  error: string
  messages: GroupAgentAssistantMessage[]
  pageUrl: string
}

export interface GroupAgentAssistantStartRequest {
  groupId: string
  platformId: string
  accountId: string
  mode: GroupAgentAssistantMode
}

export interface GroupAgentAssistantSendRequest {
  sessionId: string
  text: string
  context: GroupAgentAssistantContext
}

export type GroupAgentAssistantSendResult =
  | { ok: true; keepInput?: boolean }
  | { ok: false; error?: string; cancelled?: boolean }

export const GROUP_AGENT_ASSISTANT_MAX_INPUT = 6_000
export const GROUP_AGENT_ASSISTANT_MAX_CONTEXT_AGENTS = 20
export const GROUP_AGENT_ASSISTANT_CONTEXT_ROLE_CHARS = 200

const ASSISTANT_PLATFORM_PRIORITY: readonly ChatPlatform['id'][] = [
  'chatgpt',
  'claude',
  'gemini',
  'deepseek',
  'aistudio'
]

/** Pick a helper platform different from the target Agent's platform when possible. */
export function pickDefaultAssistantPlatformId(targetPlatformId: string): ChatPlatform['id'] {
  const alternative = ASSISTANT_PLATFORM_PRIORITY.find(id => id !== targetPlatformId)
  return alternative ?? ASSISTANT_PLATFORM_PRIORITY[0]
}

function dispatchModeSummary(mode: GroupDispatchMode): string {
  if (mode === 'auto_relay') {
    return '自动接力（正文中普通 @仅作引用；需要立刻交接时才在回复末行写「【交接】@成员名」或等待并行齐备后写「【汇总】@成员名」）'
  }
  if (mode === 'round_robin') return '顺序轮询'
  return '仅 @点名'
}

function clipOneLine(text: string, maxChars: number): string {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (flat.length <= maxChars) return flat
  return flat.slice(0, maxChars).trimEnd() + '…'
}

/** Build the first-turn instruction sent to the helper AI platform. */
export function buildAgentAssistantInitialPrompt(
  userInput: string,
  context: GroupAgentAssistantContext
): string {
  const need = String(userInput ?? '').trim()
  const lines: string[] = [
    '你是一个多 Agent 群聊角色设计助手。请根据用户需求，帮助起草或优化群聊成员的「Agent 名称」和「角色职责提示词」。',
    '',
    '【命名与内容要求】',
    `1. Agent 名称：简洁好 @ 点名，不超过 ${GROUP_AGENT_NAME_MAX} 个字符，不能包含 @ 符号或换行；不能使用保留词「全体」「所有人」「all」「everyone」；若下方提供了现有成员，不要与他们重名。`,
    `2. 角色职责提示词：使用第二人称（「你是……」），简洁具体、可直接约束该 Agent 在群聊中的职责范围、协作方式、关注重点与边界，不超过 ${GROUP_ROLE_PROMPT_MAX} 个字符。`,
    '3. 请勿输出可执行命令 JSON 或工具调用 JSON 代码块。',
    '',
    '【输出格式要求】',
    '可以在代码块外用 1-3 句简短说明设计思路。只要给出候选方案，请把完整草案放在一个带 xml 标记的 Markdown 代码块里，让标签按原文显示：',
    '```xml',
    '<agent_draft>',
    '<name>Agent名称</name>',
    '<role_prompt>',
    '角色职责提示词正文',
    '</role_prompt>',
    '</agent_draft>',
    '```',
    '如果用户的需求过于模糊、确实需要先追问澄清，也可以先不输出 <agent_draft> 标签，直接简短提问。'
  ]

  if (context.includeGroupContext) {
    lines.push('', '【当前群聊背景】')
    if (context.groupTitle.trim()) lines.push(`- 群名：${clipOneLine(context.groupTitle, 80)}`)
    lines.push(`- 调度模式：${dispatchModeSummary(context.dispatchMode)}`)
    const currentId = context.currentAgent?.id
    const peers = context.existingAgents
      .filter(agent => !currentId || agent.id !== currentId)
      .slice(0, GROUP_AGENT_ASSISTANT_MAX_CONTEXT_AGENTS)
    if (peers.length > 0) {
      lines.push('- 现有其他成员：')
      for (const peer of peers) {
        const role = peer.rolePrompt.trim()
          ? clipOneLine(peer.rolePrompt, GROUP_AGENT_ASSISTANT_CONTEXT_ROLE_CHARS)
          : '（未填写职责）'
        lines.push(`  - ${peer.name}（${peer.platformId}）：${role}`)
      }
    } else {
      lines.push('- 现有其他成员：暂无')
    }
  }

  const current = context.currentAgent
  if (context.mode === 'edit' && current) {
    lines.push('', '【当前要编辑的 Agent 设定】')
    lines.push(`- 原名称：${current.name.trim() || '（空）'}`)
    lines.push(`- 目标平台：${current.platformId}`)
    lines.push('- 原职责提示词：')
    lines.push(current.rolePrompt.trim() || '（空）')
  } else if (current && (current.name.trim() || current.rolePrompt.trim())) {
    lines.push('', '【当前表单已有草稿（可在此基础上修改或重写）】')
    if (current.name.trim()) lines.push(`- 名称：${current.name.trim()}`)
    if (current.rolePrompt.trim()) lines.push(`- 职责提示词：${clipOneLine(current.rolePrompt, 600)}`)
  }

  lines.push('', '【用户需求】', need)
  return lines.join('\n')
}

/** Build a follow-up turn prompt while keeping the user's bubble clean. */
export function buildAgentAssistantFollowUpPrompt(userInput: string): string {
  const need = String(userInput ?? '').trim()
  return `${need}\n\n（如果本轮给出新版名称或职责提示词建议，请把完整的 <agent_draft><name>…</name><role_prompt>…</role_prompt></agent_draft> 放在一个带 xml 标记的 Markdown 代码块里。）`
}

const DRAFT_BLOCK_RE = /<agent_draft>\s*([\s\S]*?)\s*<\/agent_draft>/gi
const OPEN_DRAFT_FENCE_RE = /(?:^|\n)[ \t]*(`{3,}|~{3,})[a-zA-Z0-9_-]*[ \t]*\n[ \t]*$/
const CLOSE_DRAFT_FENCE_RE = /^[ \t]*\n[ \t]*(`{3,}|~{3,})[ \t]*(?=\n|$)/
const NAME_TAG_RE = /<name>\s*([\s\S]*?)\s*<\/name>/i
const ROLE_TAG_RE = /<role_prompt>\s*([\s\S]*?)\s*<\/role_prompt>/i

function extractDraftFromInner(inner: string): GroupAgentDraftSuggestion | null {
  const nameMatch = NAME_TAG_RE.exec(inner)
  const roleMatch = ROLE_TAG_RE.exec(inner)
  if (!nameMatch && !roleMatch) return null
  const name = nameMatch ? normalizeGroupAgentName(nameMatch[1]) : ''
  const rolePrompt = roleMatch ? normalizeRolePrompt(roleMatch[1]) : ''
  if (!name && !rolePrompt) return null
  return { name, rolePrompt }
}

/**
 * Extract the last structured `<agent_draft>` suggestion from an assistant reply
 * and return the cleaned prose alongside the normalized draft.
 */
export function parseAgentDraftFromReply(replyText: string): {
  displayText: string
  draft: GroupAgentDraftSuggestion | null
} {
  const raw = String(replyText ?? '').replace(/\r\n/g, '\n').trim()
  if (!raw) return { displayText: '', draft: null }

  const matches = [...raw.matchAll(DRAFT_BLOCK_RE)]
  if (matches.length > 0) {
    let lastValidDraft: GroupAgentDraftSuggestion | null = null
    let lastValidMatch: RegExpMatchArray | null = null
    for (let i = matches.length - 1; i >= 0; i--) {
      const parsed = extractDraftFromInner(matches[i][1])
      if (parsed) {
        lastValidDraft = parsed
        lastValidMatch = matches[i]
        break
      }
    }
    if (lastValidDraft && lastValidMatch && lastValidMatch.index !== undefined) {
      let before = raw.slice(0, lastValidMatch.index)
      let after = raw.slice(lastValidMatch.index + lastValidMatch[0].length)
      const opening = OPEN_DRAFT_FENCE_RE.exec(before)
      const closing = CLOSE_DRAFT_FENCE_RE.exec(after)
      if (opening && closing && opening[1][0] === closing[1][0] && closing[1].length >= opening[1].length) {
        before = before.slice(0, opening.index)
        after = after.slice(closing[0].length)
      }
      const displayText = `${before}\n\n${after}`.replace(/\n{3,}/g, '\n\n').trim()
      return { displayText, draft: lastValidDraft }
    }
  }

  // Fallback when a model emits both tags without the outer <agent_draft> wrapper.
  const nameMatch = NAME_TAG_RE.exec(raw)
  const roleMatch = ROLE_TAG_RE.exec(raw)
  if (nameMatch && roleMatch) {
    const draft = extractDraftFromInner(raw)
    if (draft) {
      const displayText = raw
        .replace(NAME_TAG_RE, '')
        .replace(ROLE_TAG_RE, '')
        .replace(/```[a-zA-Z0-9_-]*\s*```/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
      return { displayText, draft }
    }
  }

  return { displayText: raw, draft: null }
}

export function buildRoleSyncAssistantInitialPrompt(
  userInput: string,
  context: GroupAgentAssistantContext
): string {
  const need = String(userInput ?? '').trim() || '请根据本次群成员变动，同步调整受影响成员的职责提示词。'
  const changes = context.rosterChanges ?? []
  const members = context.existingAgents.slice(0, GROUP_AGENT_ASSISTANT_MAX_CONTEXT_AGENTS)
  const totalRoleBudget = 12_000
  const perMemberLimit = members.length > 0
    ? Math.max(400, Math.min(GROUP_ROLE_PROMPT_MAX, Math.floor(totalRoleBudget / members.length)))
    : GROUP_ROLE_PROMPT_MAX

  const lines: string[] = [
    '你是一个多 Agent 群聊协作与分工设计助手。群聊成员或职责发生变动（或用户想梳理分工）时，请审查全体当前成员的「职责提示词」，只为确实需要修改的成员给出新版提示词。',
    '',
    '【修改原则】',
    '1. 保持原有风格与合理约束，不要无意义改写本来已经清晰且不受影响的成员。',
    '2. 确保任何成员的职责提示词中不再引用已移出成员或旧名称；如有新增成员，适当收窄重叠边界并补充协作/交接关系。',
    '3. 使用第二人称（「你是……」），简洁具体，单个成员职责提示词不超过 ' + GROUP_ROLE_PROMPT_MAX + ' 字符。',
    '4. 请勿输出可执行命令 JSON 或工具调用 JSON 代码块。',
    '',
    '【输出格式要求】',
    '可以先用 1-3 句简短说明整体调整思路。只要给出了需要更新的成员，请把完整结果放在一个带 xml 标记的 Markdown 代码块里，`id` 必须原样复制下方成员 ID：',
    '```xml',
    '<role_updates>',
    '<member id="成员ID" name="当前成员名">',
    '<reason>一句话说明为何修改</reason>',
    '<role_prompt>',
    '该成员完整的新版职责提示词正文',
    '</role_prompt>',
    '</member>',
    '</role_updates>',
    '```',
    '如果所有成员都无需修改，请直接说明原因，不要输出 `<role_updates>` 标签。'
  ]

  lines.push('', '【当前群聊背景】')
  if (context.groupTitle.trim()) lines.push(`- 群名：${clipOneLine(context.groupTitle, 80)}`)
  lines.push(`- 调度模式：${dispatchModeSummary(context.dispatchMode)}`)

  if (changes.length > 0) {
    lines.push('', '【本次人员与职责变动】')
    for (const change of changes) {
      if (change.kind === 'added') {
        lines.push(`- 新增成员：${change.name}（${change.platformId}）`)
      } else if (change.kind === 'renamed') {
        const oldRole = change.previousRolePrompt?.trim()
          ? `；原职责摘要：${clipOneLine(change.previousRolePrompt, 240)}`
          : ''
        lines.push(`- 成员改名：${change.previousName ?? '（旧名）'} → ${change.name}（${change.platformId}）${oldRole}`)
      } else if (change.kind === 'role_updated') {
        const oldRole = change.previousRolePrompt?.trim()
          ? `；原职责摘要：${clipOneLine(change.previousRolePrompt, 240)}`
          : ''
        lines.push(`- 职责调整：${change.name}（${change.platformId}）${oldRole}`)
      } else {
        const oldSuffix = change.previousName && change.previousName !== change.name ? `，原名 ${change.previousName}` : ''
        const removedDuty = change.removedRolePrompt?.trim()
          ? `；原职责摘要：${clipOneLine(change.removedRolePrompt, 240)}`
          : ''
        lines.push(`- 移出成员：${change.name}（${change.platformId}${oldSuffix}）${removedDuty}`)
      }
    }
  }

  lines.push('', '【当前群内全部成员与现有职责提示词】')
  if (members.length === 0) {
    lines.push('（暂无成员）')
  } else {
    for (const member of members) {
      const promptBody = member.rolePrompt.trim()
        ? member.rolePrompt.trim().slice(0, perMemberLimit)
        : '（未填写职责）'
      lines.push(`- id=${member.id} | 名称=${member.name} | 平台=${member.platformId}`)
      lines.push('  原职责：')
      lines.push(promptBody.split('\n').map(line => '  ' + line).join('\n'))
    }
  }

  lines.push('', '【用户补充说明】', need)
  return lines.join('\n')
}

export function buildRoleSyncAssistantFollowUpPrompt(userInput: string): string {
  const need = String(userInput ?? '').trim()
  return `${need}\n\n（如果本轮给出新版职责提示词建议，请把所有需要更新的成员完整放进一个带 xml 标记的 \`<role_updates><member id="原成员ID" name="当前成员名"><reason>…</reason><role_prompt>…</role_prompt></member></role_updates>\` 代码块里。）`
}

const ROLE_UPDATES_BLOCK_RE = /<role_updates>\s*([\s\S]*?)\s*<\/role_updates>/gi
const MEMBER_BLOCK_RE = /<member\b([^>]*)>\s*([\s\S]*?)\s*<\/member>/gi
const ATTR_ID_RE = /\bid\s*=\s*["']([^"']+)["']/i
const ATTR_NAME_RE = /\bname\s*=\s*["']([^"']+)["']/i
const REASON_TAG_RE = /<reason>\s*([\s\S]*?)\s*<\/reason>/i

function stripOuterFenceAroundSpan(raw: string, start: number, end: number): string {
  let before = raw.slice(0, start)
  let after = raw.slice(end)
  const opening = OPEN_DRAFT_FENCE_RE.exec(before)
  const closing = CLOSE_DRAFT_FENCE_RE.exec(after)
  if (opening && closing && opening[1][0] === closing[1][0] && closing[1].length >= opening[1].length) {
    before = before.slice(0, opening.index)
    after = after.slice(closing[0].length)
  }
  return `${before}\n\n${after}`.replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Extract the last structured `<role_updates>` batch from an assistant reply,
 * resolving each entry strictly against the active group members.
 */
export function parseRoleUpdatesFromReply(
  replyText: string,
  activeAgents: ReadonlyArray<{ id: string; name: string; rolePrompt?: string }>
): {
  displayText: string
  roleUpdates: GroupRoleUpdateSuggestion[] | null
} {
  const raw = String(replyText ?? '').replace(/\r\n/g, '\n').trim()
  if (!raw) return { displayText: '', roleUpdates: null }

  const matches = [...raw.matchAll(ROLE_UPDATES_BLOCK_RE)]
  if (!matches.length) return { displayText: raw, roleUpdates: null }

  const byId = new Map(activeAgents.map(agent => [agent.id, agent]))
  const byName = new Map(activeAgents.map(agent => [agent.name.toLowerCase(), agent]))

  for (let i = matches.length - 1; i >= 0; i--) {
    const match = matches[i]
    const inner = match[1]
    const memberMatches = [...inner.matchAll(MEMBER_BLOCK_RE)]
    if (!memberMatches.length) continue

    const parsedById = new Map<string, GroupRoleUpdateSuggestion>()
    for (const memberMatch of memberMatches) {
      const attrs = memberMatch[1] ?? ''
      const body = memberMatch[2] ?? ''
      const roleMatch = ROLE_TAG_RE.exec(body)
      if (!roleMatch) continue
      const rolePrompt = normalizeRolePrompt(roleMatch[1])
      if (!rolePrompt) continue
      const rawId = ATTR_ID_RE.exec(attrs)?.[1]?.trim() ?? ''
      const rawName = (ATTR_NAME_RE.exec(attrs)?.[1] ?? NAME_TAG_RE.exec(body)?.[1] ?? '').trim()
      const resolved = (rawId ? byId.get(rawId) : undefined)
        ?? (rawName ? byName.get(normalizeGroupAgentName(rawName).toLowerCase()) : undefined)
      if (!resolved) continue
      const currentPrompt = normalizeRolePrompt(resolved.rolePrompt ?? '')
      if (rolePrompt === currentPrompt) continue
      const reason = clipOneLine(REASON_TAG_RE.exec(body)?.[1] ?? '', 120)
      parsedById.set(resolved.id, {
        agentId: resolved.id,
        name: resolved.name,
        rolePrompt,
        reason
      })
    }

    if (match.index !== undefined) {
      const displayText = stripOuterFenceAroundSpan(raw, match.index, match.index + match[0].length)
      const list = [...parsedById.values()]
      return { displayText, roleUpdates: list.length > 0 ? list : null }
    }
  }

  return { displayText: raw, roleUpdates: null }
}

/** Validate a suggested Agent name against group rules and existing members. */
export function validateDraftNameForGroup(
  name: string,
  existingAgents: ReadonlyArray<{ id: string; name: string }>,
  excludeAgentId?: string | null
): string | null {
  const normalized = normalizeGroupAgentName(name)
  if (!normalized) return null
  if (isReservedGroupAgentName(normalized)) {
    return `名称「${normalized}」保留用于 @全体，写入后请修改。`
  }
  const conflict = existingAgents.find(
    agent => (!excludeAgentId || agent.id !== excludeAgentId) && agent.name.toLowerCase() === normalized.toLowerCase()
  )
  if (conflict) {
    return `名称「${normalized}」与本群现有成员「${conflict.name}」重名，写入后请调整。`
  }
  return null
}
