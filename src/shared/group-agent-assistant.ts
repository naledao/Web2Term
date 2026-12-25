import {
  GROUP_AGENT_NAME_MAX,
  GROUP_MAX_BATCH_ADD_AGENTS,
  GROUP_ROLE_PROMPT_MAX,
  isReservedGroupAgentName,
  normalizeGroupAgentName,
  normalizeRolePrompt
} from './group-chat'
import type { GroupDispatchMode, GroupRosterChange } from './group-chat'
import type { ChatPlatform } from './platforms'

export type GroupAgentAssistantMode = 'create' | 'edit' | 'sync_roles' | 'team_design'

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

export interface GroupTeamMemberSuggestion {
  name: string
  rolePrompt: string
  reason: string
  platformId?: ChatPlatform['id']
}

export interface GroupAgentAssistantMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  displayText: string
  draft: GroupAgentDraftSuggestion | null
  roleUpdates?: GroupRoleUpdateSuggestion[] | null
  teamDraft?: GroupTeamMemberSuggestion[] | null
  teamDraftTruncated?: boolean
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
  teamDesign?: {
    expectedCount: number
    availablePlatforms?: Array<{ id: string; label: string }>
  }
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
export const GROUP_TEAM_DESIGN_MIN_AGENTS = 1
export const GROUP_TEAM_DESIGN_MAX_AGENTS_UI = 8
export const GROUP_TEAM_DESIGN_MAX_AGENTS_HARD = GROUP_MAX_BATCH_ADD_AGENTS
export const GROUP_TEAM_DESIGN_DEFAULT_COUNT = 3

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

const VALID_ASSISTANT_PLATFORM_IDS = new Set<string>(ASSISTANT_PLATFORM_PRIORITY)
const TEAM_PLATFORM_ATTR_RE = /\bplatform\s*=\s*["']([^"']+)["']/i
const TEAM_PLATFORM_TAG_RE = /<platform>\s*([\s\S]*?)\s*<\/platform>/i
const TEAM_DRAFT_BLOCK_RE = /<team_draft>\s*([\s\S]*?)\s*<\/team_draft>/gi
const TEAM_HANDOFF_SEGMENT_RE = /(?:【交接】|【汇总】)[：:\s]*((?:@[^\s,，。.:：;；!！?？、()（）\[\]【】>"'”’`「」@/／\n\r]+(?:[ \t,，、/／和及与]+(?=@))?)+)/g
const TEAM_HANDOFF_TOKEN_RE = /@([^\s,，。.:：;；!！?？、()（）\[\]【】>"'”’`「」@/／\n\r]+)/g
const TEAM_HANDOFF_PLACEHOLDERS = new Set(['成员名', '某成员', '角色名', '其他成员', '对应成员', '目标成员', '下游成员', '上游成员', 'xxx', 'agent'])

export function clampTeamDesignCount(value: unknown): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return GROUP_TEAM_DESIGN_DEFAULT_COUNT
  return Math.max(GROUP_TEAM_DESIGN_MIN_AGENTS, Math.min(GROUP_TEAM_DESIGN_MAX_AGENTS_UI, Math.round(num)))
}

function normalizeTeamPlatformId(raw: string): ChatPlatform['id'] | undefined {
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return undefined
  if (VALID_ASSISTANT_PLATFORM_IDS.has(normalized)) return normalized as ChatPlatform['id']
  return undefined
}

/** Build the first-turn prompt for designing a brand-new multi-agent group team. */
export function buildTeamDesignAssistantInitialPrompt(
  userTask: string,
  context: GroupAgentAssistantContext
): string {
  const task = String(userTask ?? '').trim()
  const expectedCount = clampTeamDesignCount(context.teamDesign?.expectedCount)
  const filteredPlatforms = context.teamDesign?.availablePlatforms?.filter(item => VALID_ASSISTANT_PLATFORM_IDS.has(item.id)) ?? []
  const platforms = filteredPlatforms.length > 0
    ? filteredPlatforms
    : ASSISTANT_PLATFORM_PRIORITY.map(id => ({ id, label: id }))
  const platformIds = platforms.map(item => item.id).join(' | ')
  const platformHint = platforms.map(item => `${item.id}（${item.label}）`).join('、')

  const lines: string[] = [
    '你是一个多 Agent 群聊团队架构与角色设计助手。当前群聊还没有任何成员，请根据用户给出的「预期 Agent 数量」和「群聊任务」，从 0 到 N 设计一整套分工互补、边界清晰、可直接投入协作的团队角色方案。',
    '',
    '【团队与命名要求】',
    `1. 角色数量：严格按预期输出 ${expectedCount} 个角色。若你认为该人数对当前任务明显过多或不足，仍请先按 ${expectedCount} 个给出最合理的拆分方案，再在代码块外用 1–2 句提出调整建议。`,
    `2. Agent 名称：简短好 @ 点名，不超过 ${GROUP_AGENT_NAME_MAX} 个字符，不能包含 @ 符号或换行；不能使用保留词「全体」「所有人」「all」「everyone」；本批成员之间禁止重名。`,
    `3. 职责提示词：使用第二人称（「你是……」），简洁具体（建议每个角色 200–700 字，硬上限 ${GROUP_ROLE_PROMPT_MAX} 字），写清「负责什么、不负责什么、关键边界、输出要求，以及需求不清/高风险操作先经用户确认」。`,
    `4. 平台建议（可选）：可在 <member> 上用 platform 属性推荐适合该角色的平台，只能取以下 ID 之一：${platformIds}（对应：${platformHint}）。不要猜测或提及用户的账号或额度。`,
    '5. 请勿输出可执行命令 JSON 或工具调用 JSON 代码块。',
    ''
  ]

  if (context.dispatchMode === 'auto_relay') {
    lines.push(
      '【自动接力协作规则（重要）】',
      '当前群聊处于「自动接力」模式：',
      '- 正文中普通的 @成员 仅作引用，不会触发发言；只有回复末行写「【交接】@成员名」才会立即交给对方（多个空格分隔则并行），写「【汇总】@成员名」则会等待同批并行成员全部完成后再汇总。',
      '- 请为每个角色写明末行交接规则，且交接对象名称必须与本次 <team_draft> 中其他 <member> 的 name 完全一致，避免出现悬空引用。',
      '- 必须写明退出条件（例如：等用户回复、存在分歧交用户决定、或任务已完成时，不输出交接指令），避免无限循环。',
      ''
    )
  }

  lines.push(
    '【输出格式要求】',
    '可以在代码块外用 1–3 句简短说明团队分工思路。只要给出候选方案，请把完整团队放在一个带 xml 标记的 Markdown 代码块里：',
    '```xml',
    '<team_draft>',
    '<member name="成员名称" platform="claude">',
    '<reason>一句话说明该角色定位与分工理由</reason>',
    '<role_prompt>',
    '该成员完整职责提示词正文',
    '</role_prompt>',
    '</member>',
    '</team_draft>',
    '```',
    '如果用户的任务描述过于模糊、确实需要先追问澄清，也可以先不输出 <team_draft> 标签，直接简短提问。',
    '',
    '【当前群聊背景】'
  )
  if (context.groupTitle.trim()) lines.push(`- 群名：${clipOneLine(context.groupTitle, 80)}`)
  lines.push(`- 调度模式：${dispatchModeSummary(context.dispatchMode)}`)
  lines.push(`- 预期 Agent 数量：${expectedCount}`)
  lines.push('', '【群聊任务目标】', task)
  return lines.join('\n')
}

/** Build a follow-up turn prompt asking the model to always emit the complete updated team draft. */
export function buildTeamDesignAssistantFollowUpPrompt(
  userInput: string,
  expectedCount?: number
): string {
  const need = String(userInput ?? '').trim()
  const countNote = expectedCount ? `（当前预期人数：${clampTeamDesignCount(expectedCount)}）` : ''
  return `${need}\n\n（如果本轮给出修改后的团队方案${countNote}，请把完整的所有成员放进一个带 xml 标记的 \`<team_draft><member name="…" platform="…"><reason>…</reason><role_prompt>…</role_prompt></member></team_draft>\` 代码块里，不要只输出改动部分。）`
}

/**
 * Extract the last structured `<team_draft>` batch from an assistant reply.
 * Duplicate names are preserved intentionally so the UI can flag them instead of silently dropping roles.
 */
export function parseTeamDraftFromReply(replyText: string): {
  displayText: string
  teamDraft: GroupTeamMemberSuggestion[] | null
  truncated: boolean
} {
  const raw = String(replyText ?? '').replace(/\r\n/g, '\n').trim()
  if (!raw) return { displayText: '', teamDraft: null, truncated: false }

  const matches = [...raw.matchAll(TEAM_DRAFT_BLOCK_RE)]
  if (!matches.length) return { displayText: raw, teamDraft: null, truncated: false }

  for (let i = matches.length - 1; i >= 0; i--) {
    const match = matches[i]
    const inner = match[1]
    const memberMatches = [...inner.matchAll(MEMBER_BLOCK_RE)]
    if (!memberMatches.length) continue

    const members: GroupTeamMemberSuggestion[] = []
    for (const memberMatch of memberMatches) {
      const attrs = memberMatch[1] ?? ''
      const body = memberMatch[2] ?? ''
      const rawName = (ATTR_NAME_RE.exec(attrs)?.[1] ?? NAME_TAG_RE.exec(body)?.[1] ?? '').trim()
      const name = normalizeGroupAgentName(rawName)
      const roleMatch = ROLE_TAG_RE.exec(body)
      const rolePrompt = roleMatch ? normalizeRolePrompt(roleMatch[1]) : ''
      if (!name && !rolePrompt) continue
      const rawPlatform = (TEAM_PLATFORM_ATTR_RE.exec(attrs)?.[1] ?? TEAM_PLATFORM_TAG_RE.exec(body)?.[1] ?? '').trim()
      const platformId = normalizeTeamPlatformId(rawPlatform)
      const reason = clipOneLine(REASON_TAG_RE.exec(body)?.[1] ?? '', 120)
      members.push({
        name,
        rolePrompt,
        reason,
        ...(platformId ? { platformId } : {})
      })
    }

    if (members.length > 0 && match.index !== undefined) {
      const displayText = stripOuterFenceAroundSpan(raw, match.index, match.index + match[0].length)
      const truncated = members.length > GROUP_TEAM_DESIGN_MAX_AGENTS_HARD
      return {
        displayText,
        teamDraft: members.slice(0, GROUP_TEAM_DESIGN_MAX_AGENTS_HARD),
        truncated
      }
    }
  }

  return { displayText: raw, teamDraft: null, truncated: false }
}

export interface GroupTeamPlatformAccountsMap {
  [platformId: string]: ReadonlyArray<{ id: string; label: string; hasQuota: boolean }>
}

export interface GroupTeamSlotAssignment {
  platformId: ChatPlatform['id']
  accountId: string
  fallbackNote: string | null
}

/**
 * Assign sensible default `(platformId, accountId)` slots for a drafted team,
 * prioritizing unoccupied quota-bearing accounts on the suggested platform and
 * spreading roles across distinct platforms when possible.
 */
export function assignDefaultSlotsForTeam(
  drafts: ReadonlyArray<{ platformId?: string }>,
  accountsByPlatform: GroupTeamPlatformAccountsMap,
  existingAgents: ReadonlyArray<{ platformId: string; accountId: string }> = [],
  platformOrder: ReadonlyArray<ChatPlatform['id']> = ASSISTANT_PLATFORM_PRIORITY,
  platformLabels?: Record<string, string>
): GroupTeamSlotAssignment[] {
  const validOrder = platformOrder.filter(id => VALID_ASSISTANT_PLATFORM_IDS.has(id))
  const fallbackOrder: readonly ChatPlatform['id'][] = validOrder.length > 0 ? validOrder : ASSISTANT_PLATFORM_PRIORITY
  const labelOf = (id: string): string => platformLabels?.[id] ?? id
  const slotKey = (platformId: string, accountId: string): string => `${platformId}:${accountId || 'default'}`

  const usedSlots = new Set(existingAgents.map(agent => slotKey(agent.platformId, agent.accountId)))
  const usedPlatforms = new Set(existingAgents.map(agent => agent.platformId))

  const getAccounts = (platformId: ChatPlatform['id']): ReadonlyArray<{ id: string; label: string; hasQuota: boolean }> => {
    const list = accountsByPlatform[platformId]
    if (list && list.length > 0) return list
    return []
  }

  const hasQuota = (account: { hasQuota: boolean }): boolean => account.hasQuota !== false

  return drafts.map(draft => {
    const suggested = draft.platformId && VALID_ASSISTANT_PLATFORM_IDS.has(draft.platformId)
      ? draft.platformId as ChatPlatform['id']
      : undefined

    const commit = (platformId: ChatPlatform['id'], accountId: string, fallbackNote: string | null): GroupTeamSlotAssignment => {
      usedSlots.add(slotKey(platformId, accountId))
      usedPlatforms.add(platformId)
      return { platformId, accountId, fallbackNote }
    }

    // 1. Suggested platform: unoccupied + quota.
    if (suggested) {
      const hit = getAccounts(suggested).find(acc => hasQuota(acc) && !usedSlots.has(slotKey(suggested, acc.id)))
      if (hit) return commit(suggested, hit.id, null)
    }

    // 2. Any platform: unoccupied + quota (prefer platforms not yet used in this team).
    const orderedOthers = [
      ...fallbackOrder.filter(id => id !== suggested && !usedPlatforms.has(id)),
      ...fallbackOrder.filter(id => id !== suggested && usedPlatforms.has(id))
    ]
    for (const id of orderedOthers) {
      const hit = getAccounts(id).find(acc => hasQuota(acc) && !usedSlots.has(slotKey(id, acc.id)))
      if (hit) {
        const note = suggested
          ? `原建议 ${labelOf(suggested)} 无空闲有额度账号，已改配 ${labelOf(id)}`
          : null
        return commit(id, hit.id, note)
      }
    }

    // 3. Suggested platform: any quota-bearing account.
    if (suggested) {
      const hit = getAccounts(suggested).find(acc => hasQuota(acc))
      if (hit) return commit(suggested, hit.id, null)
    }

    // 4. Any platform: any quota-bearing account.
    for (const id of orderedOthers) {
      const hit = getAccounts(id).find(acc => hasQuota(acc))
      if (hit) {
        const note = suggested
          ? `原建议 ${labelOf(suggested)} 无有额度账号，已改配 ${labelOf(id)}`
          : null
        return commit(id, hit.id, note)
      }
    }

    // 5. Suggested platform: first valid account even if out of quota.
    if (suggested) {
      const first = getAccounts(suggested)[0]
      if (first) return commit(suggested, first.id, null)
    }

    // 6. Any platform's first valid account, else default fallback.
    for (const id of fallbackOrder) {
      const first = getAccounts(id)[0]
      if (first) {
        const note = suggested && id !== suggested
          ? `原建议 ${labelOf(suggested)} 无可用账号，已改配 ${labelOf(id)}`
          : null
        return commit(id, first.id, note)
      }
    }

    const fallbackId = suggested ?? fallbackOrder[0]
    return commit(fallbackId, 'default', null)
  })
}

export interface GroupTeamDraftValidationItem {
  key: string
  selected: boolean
  name: string
  rolePrompt: string
  platformId: string
  accountId: string
  hasQuota?: boolean
}

export interface GroupTeamDraftValidationResult {
  blockingErrorsByKey: Record<string, string>
  warningsByKey: Record<string, string[]>
  teamWarnings: string[]
  selectedCount: number
  hasBlockingErrors: boolean
}

function maskRolePromptCode(text: string): string {
  const placeholder = '\uFFFC'
  let fence = ''
  return text.split(/\r?\n/).map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = ''
      return placeholder
    }
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1]
      return placeholder
    }
    if (line.trim() && /^(?: {4}|\t)/.test(line)) return placeholder
    return line.replace(/`[^`\n]*`/g, placeholder)
  }).join('\n')
}

/** Extract handoff targets referenced by `【交接】@X` / `【汇总】@X` rules inside a role prompt. */
export function findRolePromptHandoffTargets(
  rolePrompt: string,
  knownNames: ReadonlyArray<string> = []
): string[] {
  const source = maskRolePromptCode(String(rolePrompt ?? ''))
  if (!source) return []
  const knownLower = new Set(knownNames.map(name => name.trim().toLowerCase()).filter(Boolean))
  const targets = new Set<string>()
  for (const segment of source.matchAll(TEAM_HANDOFF_SEGMENT_RE)) {
    const body = segment[1] ?? ''
    for (const tokenMatch of body.matchAll(TEAM_HANDOFF_TOKEN_RE)) {
      let token = (tokenMatch[1] ?? '').trim()
      const afterToken = body.slice((tokenMatch.index ?? 0) + tokenMatch[0].length)
      if (
        token.length > 1 &&
        /[和及与]$/.test(token) &&
        afterToken.startsWith('@') &&
        !knownLower.has(token.toLowerCase())
      ) {
        token = token.slice(0, -1).trim()
      }
      if (!token) continue
      if (isReservedGroupAgentName(token)) continue
      if (TEAM_HANDOFF_PLACEHOLDERS.has(token.toLowerCase())) continue
      targets.add(token)
    }
  }
  return [...targets]
}

/** Validate a drafted team locally before invoking atomic batch creation. */
export function validateTeamDraft(
  items: ReadonlyArray<GroupTeamDraftValidationItem>,
  expectedCount: number,
  dispatchMode: GroupDispatchMode,
  existingAgents: ReadonlyArray<{ id: string; name: string }> = []
): GroupTeamDraftValidationResult {
  const blockingErrorsByKey: Record<string, string> = {}
  const warningsByKey: Record<string, string[]> = {}
  const teamWarnings: string[] = []
  const addWarn = (key: string, message: string): void => {
    const list = warningsByKey[key]
    if (list) list.push(message)
    else warningsByKey[key] = [message]
  }

  const selectedItems = items.filter(item => item.selected)
  const existingNames = new Set(existingAgents.map(agent => agent.name.toLowerCase()))
  const nameCounts = new Map<string, number>()
  const slotCounts = new Map<string, string[]>()

  for (const item of selectedItems) {
    const normalized = normalizeGroupAgentName(item.name)
    if (normalized) {
      const lower = normalized.toLowerCase()
      nameCounts.set(lower, (nameCounts.get(lower) ?? 0) + 1)
    }
    if (item.platformId && item.accountId) {
      const slot = `${item.platformId}:${item.accountId}`
      const label = normalized || '未命名角色'
      const owners = slotCounts.get(slot)
      if (owners) owners.push(label)
      else slotCounts.set(slot, [label])
    }
  }

  const activeNamesList = [
    ...existingAgents.map(agent => agent.name),
    ...selectedItems.map(item => normalizeGroupAgentName(item.name)).filter(Boolean)
  ]
  const activeNamesLower = new Set(activeNamesList.map(name => name.toLowerCase()))

  for (const item of selectedItems) {
    const normalized = normalizeGroupAgentName(item.name)
    if (!normalized) {
      blockingErrorsByKey[item.key] = '名称不能为空。'
    } else if (isReservedGroupAgentName(normalized)) {
      blockingErrorsByKey[item.key] = `名称「${normalized}」保留用于 @全体，请修改。`
    } else if (existingNames.has(normalized.toLowerCase())) {
      blockingErrorsByKey[item.key] = `名称「${normalized}」与群内现有成员重名，请修改。`
    } else if ((nameCounts.get(normalized.toLowerCase()) ?? 0) > 1) {
      blockingErrorsByKey[item.key] = `本批方案中存在重名「${normalized}」，请调整。`
    } else if (!item.platformId || !item.accountId) {
      blockingErrorsByKey[item.key] = '请选择有效的平台与账号。'
    }

    if (item.hasQuota === false) {
      addWarn(item.key, '所选账号当前无额度，建议切换账号或平台。')
    }

    if (item.platformId && item.accountId) {
      const owners = slotCounts.get(`${item.platformId}:${item.accountId}`) ?? []
      if (owners.length > 1) {
        addWarn(item.key, '与本批其他成员共用同一账号，运行时将串行排队。')
      }
    }

    if (dispatchMode === 'auto_relay' && item.rolePrompt.trim()) {
      const targets = findRolePromptHandoffTargets(item.rolePrompt, activeNamesList)
      const broken = targets.filter(target => !activeNamesLower.has(target.toLowerCase()))
      if (broken.length > 0) {
        addWarn(item.key, `交接引用未匹配到已选成员：${broken.map(name => `@${name}`).join('、')}`)
      }
    }
  }

  if (selectedItems.length > 0 && selectedItems.length !== expectedCount) {
    teamWarnings.push(`目标 ${expectedCount} 位成员，当前已选 ${selectedItems.length} 位（仍可按需创建）。`)
  }
  if (selectedItems.length > 5) {
    teamWarnings.push('同时启用超过 5 位成员会占用较多内存与平台额度。')
  }

  return {
    blockingErrorsByKey,
    warningsByKey,
    teamWarnings,
    selectedCount: selectedItems.length,
    hasBlockingErrors: Object.keys(blockingErrorsByKey).length > 0
  }
}
