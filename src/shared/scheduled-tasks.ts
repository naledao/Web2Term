import type { ConversationToolsOwner } from './conversation-tools'

export type TaskSchedule = { kind: 'interval'; minutes: number }
  | { kind: 'cron'; expression: string; timeZone: string }

export interface ScheduledTaskRequest { type: 'scheduled_task'; schedule: TaskSchedule; prompt: string }
export type ScheduledTaskManagementRequest = { type: 'scheduled_task'; action: 'list'; offset: number }
  | { type: 'scheduled_task'; action: 'get'; id: string }
  | { type: 'scheduled_task'; action: 'update'; id: string; revision: number; schedule?: TaskSchedule; prompt?: string }
  | { type: 'scheduled_task'; action: 'delete'; id: string; revision: number }
export type ScheduledTaskToolRequest = ScheduledTaskRequest | ScheduledTaskManagementRequest
export interface ScheduledTaskTarget {
  machineId: string
  transport: 'local' | 'ssh' | 'web2term'
  key: string
  cwd: string
  label: string
  sshEndpoint?: string
}
export interface ScheduledTask extends ScheduledTaskRequest {
  id: string
  owner: ConversationToolsOwner & { conversationId: string }
  target: ScheduledTaskTarget
  sourceKey: string
  receiptSubmissionId?: string
  enabled: boolean
  deleted: boolean
  revision: number
  nextRunAt: number
  createdAt: number
  updatedAt: number
}
export type ScheduledRunStatus = 'pending' | 'sending' | 'sent' | 'needs-attention' | 'cancelled' | 'skipped'
export interface ScheduledTaskRun {
  id: string
  taskId: string
  revision: number
  kind: 'task' | 'receipt'
  occurrenceKey: string
  plannedAt: number
  missedSince: number | null
  status: ScheduledRunStatus
  message: string
  text: string
  createdAt: number
  sentAt: number | null
  autonomousTaskId: string | null
}
export interface ScheduledTasksState {
  tasks: ScheduledTask[]
  runs: ScheduledTaskRun[]
  foreignTaskIds?: string[]
  rebindSshTaskIds?: string[]
  rebindDirectoryTaskIds?: string[]
}
export interface ScheduledToolCall { messageId: string; rawJson: string; conversationId: string; pageEpoch: string; sourceSubmissionId?: string }
export interface ScheduledTaskDraft {
  owner: ConversationToolsOwner
  requestId: string
  id?: string
  revision?: number
  schedule: TaskSchedule
  prompt: string
}
export type ScheduledTaskAction = 'pause' | 'resume' | 'delete' | 'run' | 'skip' | 'confirm-sent'

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
export function parseTaskSchedule(value: unknown): TaskSchedule | null {
  if (!object(value)) return null
  if (value.kind === 'interval' && Object.keys(value).every(key => ['kind', 'minutes'].includes(key)) &&
    Number.isSafeInteger(value.minutes) && Number(value.minutes) >= 1 && Number(value.minutes) <= 5_256_000)
    return { kind: 'interval', minutes: Number(value.minutes) }
  if (value.kind !== 'cron' || Object.keys(value).some(key => !['kind', 'expression', 'timeZone'].includes(key)) ||
    typeof value.expression !== 'string' || value.expression.length > 120 || /\bH\b/i.test(value.expression) || value.expression.trim().split(/\s+/).length !== 5 ||
    typeof value.timeZone !== 'string' || value.timeZone.length > 100) return null
  try { new Intl.DateTimeFormat('en', { timeZone: value.timeZone }).format(0) } catch { return null }
  return { kind: 'cron', expression: value.expression.trim(), timeZone: value.timeZone }
}
export function parseScheduledTaskRequest(value: unknown): ScheduledTaskRequest | null {
  if (!object(value) || value.type !== 'scheduled_task' || Object.keys(value).some(key => !['type', 'schedule', 'prompt'].includes(key)) ||
    typeof value.prompt !== 'string' || !value.prompt.trim() || value.prompt.length > 16_000 || value.prompt.includes('\0')) return null
  const schedule = parseTaskSchedule(value.schedule)
  return schedule ? { type: 'scheduled_task', schedule, prompt: value.prompt.trim() } : null
}
export function parseScheduledTaskToolRequest(value: unknown): ScheduledTaskToolRequest | null {
  if (!object(value) || value.type !== 'scheduled_task') return null
  if (value.action === undefined) return parseScheduledTaskRequest(value)
  const { action, ...rest } = value
  if (action === 'create') return parseScheduledTaskRequest(rest)
  if (action === 'list') {
    const offset = value.offset === undefined ? 0 : value.offset
    return Object.keys(value).every(key => ['type', 'action', 'offset'].includes(key)) &&
      Number.isSafeInteger(offset) && Number(offset) >= 0 && Number(offset) <= 1_000_000
      ? { type: 'scheduled_task', action, offset: Number(offset) } : null
  }
  if (typeof action !== 'string' || !['get', 'update', 'delete'].includes(action) || typeof value.id !== 'string' ||
    !/^[\w-]{1,128}$/.test(value.id)) return null
  if (action === 'get') return Object.keys(value).every(key => ['type', 'action', 'id'].includes(key))
    ? { type: 'scheduled_task', action, id: value.id } : null
  if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 1) return null
  if (action === 'delete') return Object.keys(value).every(key => ['type', 'action', 'id', 'revision'].includes(key))
    ? { type: 'scheduled_task', action, id: value.id, revision: Number(value.revision) } : null
  if (Object.keys(value).some(key => !['type', 'action', 'id', 'revision', 'schedule', 'prompt'].includes(key)) ||
    !Object.hasOwn(value, 'schedule') && !Object.hasOwn(value, 'prompt')) return null
  const schedule = Object.hasOwn(value, 'schedule') ? parseTaskSchedule(value.schedule) : undefined
  if (schedule === null || Object.hasOwn(value, 'prompt') && (typeof value.prompt !== 'string' ||
    !value.prompt.trim() || value.prompt.length > 16_000 || value.prompt.includes('\0'))) return null
  return { type: 'scheduled_task', action: 'update', id: value.id, revision: Number(value.revision),
    ...(schedule ? { schedule } : {}), ...(typeof value.prompt === 'string' ? { prompt: value.prompt.trim() } : {}) }
}
export function scheduleLabel(schedule: TaskSchedule): string {
  return schedule.kind === 'interval' ? `每 ${schedule.minutes} 分钟` : `${schedule.expression} · ${schedule.timeZone}`
}
export const TEMPORARY_CHAT_SCHEDULE_ERROR = '临时对话不能创建定时任务，请在已保存的对话中创建。'

export const scheduledTaskToolPrompt = [
  '【工具：scheduled_task】',
  '管理当前对话的周期计划，到期向绑定对话提交 prompt（会话/平台/主机/目录由软件绑定且不可覆盖，创建时不立即执行）。每次单独发一个 JSON 代码块，勿与其他请求混发。',
  '创建（可加 action:"create"）：',
  '```json',
  '{"type":"scheduled_task","schedule":{"kind":"interval","minutes":30},"prompt":"检查当前项目的后台服务状态，发现异常时分析原因。"}',
  '```',
  '- schedule：interval 的 minutes 为 1–5256000 整数，保存满一周期首触。cron 用五段表达式（无秒/H）和有效 IANA 时区，见下方更新示例。',
  '- prompt：非空自然语言任务（≤16000 字符），写清每次需完成的事。',
  '管理已有计划（示例 id/revision 须替换为查询或回执真实值）：',
  '- {"type":"scheduled_task","action":"list"} 每页 ≤10 条，有 nextOffset 时传 offset 翻页。',
  '- {"type":"scheduled_task","action":"get","id":"task_123"} 列表 prompt 可能截断，改描述前先 get。',
  '- {"type":"scheduled_task","action":"update","id":"task_123","revision":1,"schedule":{"kind":"cron","expression":"0 9 * * 1-5","timeZone":"Asia/Shanghai"}} schedule/prompt 至少传其一，未传字段和暂停态保留，保存后重算下次时间。',
  '- {"type":"scheduled_task","action":"delete","id":"task_123","revision":1} 停后续投递，不撤销已发消息或执行中任务。',
  '规则：版本冲突先重查勿猜；改删操作原编号勿删后重建，多匹配先澄清；应用运行时恢复原环境投递（忙/草稿/暂停排队，多次错过合并一次）；收到回执再确认，不确定先查勿重复变更；勿写等待/调度脚本。用户亦可在「定时任务」页管理。'
].join('\n')
