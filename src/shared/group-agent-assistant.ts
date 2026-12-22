import {
  GROUP_AGENT_NAME_MAX,
  GROUP_ROLE_PROMPT_MAX,
  isReservedGroupAgentName,
  normalizeGroupAgentName,
  normalizeRolePrompt
} from './group-chat'
import type { GroupDispatchMode } from './group-chat'
import type { ChatPlatform } from './platforms'

export type GroupAgentAssistantMode = 'create' | 'edit'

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

export interface GroupAgentAssistantMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  displayText: string
  draft: GroupAgentDraftSuggestion | null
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
