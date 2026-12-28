import { supportsToolPrompts } from './types'

/** Names accepted by tool-description reads, including explicitly selected skills. */
export type ToolPromptName = 'read_files' | 'background_task' | 'scheduled_task' | 'send_email' | 'computer'

export const TOOL_PROMPT_NAMES: readonly ToolPromptName[] = Object.freeze(['read_files', 'background_task', 'scheduled_task', 'send_email', 'computer'])

/** Summaries for UI and the selected automatic catalog, not an automatic injection list. */
export const TOOL_PROMPT_SUMMARIES: Readonly<Record<ToolPromptName, string>> = Object.freeze({
  read_files: '将目标终端的普通文件（源码、图片、文档等）完整上传为会话附件，不支持目录。路径未知先用 command 定位。',
  background_task: '在目标终端启动非交互后台任务或常驻服务，自动回传就绪或结束结果。',
  scheduled_task: '按用户要求增删改查本对话的周期计划，到期向绑定的 AI 对话提交任务，创建时不执行。',
  send_email: '向已配置的收件邮箱发送一封纯文本通知。',
  computer: '发现、观察并操作本机桌面应用；命令、文件和后台任务使用对应工具。'
})

export interface ReadToolPromptRequest {
  type: 'read_tool_prompt'
  tools: ToolPromptName[]
}

/** Provenance belongs to the live page, never to the model's JSON. */
export interface ToolPromptReadCall {
  messageId: string
  rawJson: string
  conversationId: string
  pageEpoch: string
  sourceSubmissionId: string
}

export function parseReadToolPromptRequest(value: unknown): ReadToolPromptRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const input = value as Record<string, unknown>
  if (input.type !== 'read_tool_prompt' || Object.keys(input).some(key => key !== 'type' && key !== 'tools') ||
    !Array.isArray(input.tools) || input.tools.length < 1 || input.tools.length > TOOL_PROMPT_NAMES.length ||
    input.tools.some(name => typeof name !== 'string' || !TOOL_PROMPT_NAMES.includes(name as ToolPromptName))) return null
  return { type: 'read_tool_prompt', tools: [...new Set(input.tools as ToolPromptName[])] }
}

export interface ToolCatalogEntry {
  name: ToolPromptName
  /** State that changes with settings (an unconfigured mailbox); stays inline. */
  note?: string
}

/**
 * The injected tool section: one summary line per enabled tool plus how to read a full definition.
 * `notes` carries what must stay inline because it changes with state (disabled tools, computer use status).
 */
export function toolCatalogPrompt(platformId: string, entries: ToolCatalogEntry[], notes = ''): string {
  if (!supportsToolPrompts(platformId)) return ''
  const tail = notes.trim()
  if (entries.length === 0) return tail
  return [
    [
      '【工具目录】',
      ...entries.map(entry => `- ${entry.name}：${TOOL_PROMPT_SUMMARIES[entry.name]}${entry.note ? entry.note : ''}`),
      '',
      '以上仅为摘要。使用前单独发一个 JSON 代码块读取完整说明，等回传后按说明调用，勿猜格式。读取示例',
      '```json',
      `{"type":"read_tool_prompt","tools":["${entries[0].name}"]}`,
      '```',
      `tools 填 1–${TOOL_PROMPT_NAMES.length} 个工具名，限以上工具或用户本次选中的技能工具。勿与 command、questions 或其他请求混发。同一任务内格式未变可复用已读说明，存疑则重读。新选技能必须先读最新说明，不沿用旧状态或步骤令牌。`
    ].join('\n'),
    ...(tail ? [tail] : [])
  ].join('\n\n')
}

export type ToolPromptLookup = { prompt: string } | { unavailable: string }

/** The receipt sent back for one read_tool_prompt request. */
export function toolPromptReadReply(request: ReadToolPromptRequest | null, lookup: (name: ToolPromptName) => ToolPromptLookup): string {
  if (!request) {
    return ['【工具说明读取失败】',
      `请求格式无效。单独输出一个 JSON 代码块：{"type":"read_tool_prompt","tools":["工具名"]}，tools 为 1–${TOOL_PROMPT_NAMES.length} 个工具目录中列出的工具名。`].join('\n')
  }
  const sections = request.tools.map(name => {
    const result = lookup(name)
    return 'prompt' in result ? result.prompt : `【工具：${name}】\n当前不可用：${result.unavailable}不要调用该工具。`
  })
  return ['【工具说明】', '以下是你请求读取的工具完整说明。本条消息不是用户的新要求，读完后按说明继续原任务。', '', sections.join('\n\n')].join('\n')
}
