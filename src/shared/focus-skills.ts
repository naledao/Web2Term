import type { ConversationToolsState, ConversationToolId } from './conversation-tools'

export type LegacyFocusToolSkill = 'scheduled_task' | 'send_email'
export type FocusToolSkill = 'computer' | 'git_review' | 'project_rules'
export type FocusSkillReference = FocusToolSkill | LegacyFocusToolSkill
export type FocusSkillId = 'compact' | 'task_handoff' | 'account_handoff' | FocusToolSkill
const LEGACY_FOCUS_SKILL_NAMES: Readonly<Record<LegacyFocusToolSkill, string>> = {
  scheduled_task: '定时任务',
  send_email: '邮件通知'
}
export function supportsDotFocusSkill(id: FocusSkillId): boolean {
  return id === 'task_handoff' || isExclusiveFocusSkill(id) || id === 'computer'
}
export function focusSkillToolId(id: FocusToolSkill): ConversationToolId | null {
  return isExclusiveFocusSkill(id) ? null : 'computer'
}
export function isExclusiveFocusSkill(id: FocusSkillId): boolean {
  return id === 'git_review' || id === 'project_rules'
}
export const DEFAULT_RULE_MIGRATION_TASK = '整理当前项目的长期约束到项目补充说明。'
export const FOCUS_SKILLS: readonly { id: FocusSkillId; name: string; description: string; keywords: string }[] = [
  { id: 'compact', name: '压缩会话', description: '精简当前上下文，继续原对话', keywords: '压缩 compress compact conversation' },
  { id: 'task_handoff', name: '生成任务交接文档', description: '选择生成平台，把交接文档保存到本机', keywords: '交接 导出 markdown summary handoff export' },
  { id: 'account_handoff', name: '交给下一个号工作', description: '用下一个有额度的账号生成交接文档并继续会话', keywords: '交接 换号 下一个号 额度 账号 handoff account next quota' },
  { id: 'project_rules', name: '整理项目约束', description: '按要求整理文档、对话或现有说明并保存', keywords: '整理 迁移 迁移项目约束 项目 规则 约束 规范 补充说明 合并 去重 归类 精简 删除 organize migrate import rules constraints notes' },
  { id: 'git_review', name: '审查 Git 提交', description: '输入本机提交 SHA，查看 P0–P3 审查报告', keywords: '审查 代码 review git commit sha' },
  { id: 'computer', name: '电脑操作', description: '使用本机桌面应用完成本次任务', keywords: '电脑 桌面 computer desktop' }
]
export function validFocusToolSkills(value: unknown): value is FocusToolSkill[] {
  return Array.isArray(value) && value.length <= 1 && new Set(value).size === value.length &&
    value.every(id => id === 'computer' || isExclusiveFocusSkill(id))
}
export function validFocusSkillReferences(value: unknown): value is FocusSkillReference[] {
  return Array.isArray(value) && value.length <= 3 && new Set(value).size === value.length &&
    value.every(id => id === 'scheduled_task' || id === 'send_email' || id === 'computer' || isExclusiveFocusSkill(id)) &&
    (!value.some(isExclusiveFocusSkill) || value.length === 1)
}
export function focusSkillReferenceName(id: FocusSkillReference): string {
  return FOCUS_SKILLS.find(skill => skill.id === id)?.name ?? LEGACY_FOCUS_SKILL_NAMES[id as LegacyFocusToolSkill]
}
export function focusSkillQuery(text: string, caret: number, fromButton = false): { start: number; end: number; query: string; ids: FocusSkillId[] } | null {
  if (!Number.isInteger(caret) || caret < 0 || caret > text.length) return null
  const start = text.lastIndexOf('\n', caret - 1) + 1
  const match = /^[ \t]*\/\/([^/\n]*)$/.exec(text.slice(start, caret))
  // A button selection has no trigger text to remove from the draft.
  if (!match) return fromButton ? { start: caret, end: caret, query: '', ids: FOCUS_SKILLS.map(skill => skill.id) } : null
  const query = match[1].trim().toLowerCase()
  return { start, end: caret, query, ids: FOCUS_SKILLS.filter(skill => !query || query.split(/\s+/).every(word =>
    (skill.name + ' ' + skill.keywords).includes(word))).map(skill => skill.id) }
}
export function focusSkillUnavailable(id: FocusToolSkill, state: ConversationToolsState | null): string {
  if (isExclusiveFocusSkill(id)) return ''
  if (!state) return '正在读取工具状态…'
  const entry = state.tools.find(tool => tool.id === focusSkillToolId(id))
  if (!entry || !entry.available) return entry?.message || '当前环境暂不支持此技能。'
  if (!entry.enabled) return '请先在该技能的设置中启用电脑操作。'
  return ''
}
/** Only selected tool names travel with this human task. Fresh definitions and desktop
 * step tokens are obtained through the existing, task-bound tool-description receipt. */
export function focusSkillPrefix(skills: readonly FocusToolSkill[]): string {
  skills = skills.filter(skill => !isExclusiveFocusSkill(skill))
  if (!skills.length) return ''
  return ['【本次按需技能】',
    '用户为本次任务选择：' + skills.map(id => FOCUS_SKILLS.find(skill => skill.id === id)!.name).join('、') + '。',
    '先单独输出以下 JSON 代码块，读取本次技能的最新完整说明；收到软件回传后再处理用户任务，不凭历史猜测格式或桌面步骤令牌：',
    '```json', JSON.stringify({ type: 'read_tool_prompt', tools: skills }), '```',
    '选择技能仅提供本次可用能力，不等于要求执行其中全部动作；不修改技能设置，不扩大授权。任务范围以用户正文为准；缺少操作目标等关键信息时先澄清，不自行补造。',
    '【用户任务】', ''].join('\n')
}
export function focusSkillMessage(text: string, skills: readonly FocusToolSkill[]): string {
  const prefix = focusSkillPrefix(skills)
  // Reuse the existing user-text boundary, so software instructions stay out of
  // native capture, editable user bubbles and user-goal summaries.
  return prefix ? prefix + '\u2063\u2063' + text : text
}
