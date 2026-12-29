export interface MailNotificationRequest {
  type: 'send_email'
  subject: string
  body: string
}

/** Provenance belongs to the live page, never to the model's JSON. */
export interface MailNotificationCall {
  messageId: string
  rawJson: string
  conversationId: string
  pageEpoch: string
  sourceSubmissionId: string
}

export interface MailNotificationResult {
  type: 'email_result'
  ok: boolean
  status: 'sent' | 'failed' | 'unknown' | 'cancelled'
  message: string
}

export function parseMailNotificationRequest(value: unknown): MailNotificationRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const input = value as Record<string, unknown>
  if (input.type !== 'send_email' || Object.keys(input).some(key => !['type', 'subject', 'body'].includes(key)) ||
    typeof input.subject !== 'string' || !input.subject.trim() || input.subject.length > 200 || /[\r\n\0]/.test(input.subject) ||
    typeof input.body !== 'string' || !input.body.trim() || input.body.length > 20_000 || input.body.includes('\0')) return null
  return { type: 'send_email', subject: input.subject.trim(), body: input.body.trim() }
}

export const mailNotificationToolPrompt = [
  '【工具：send_email】',
  '向预设收件邮箱发一封纯文本通知（配置由软件读取）。仅传 type、subject、body，不支持自定义地址、附件、HTML 或 SMTP 参数。',
  '单独发一个 JSON 代码块：',
  '```json',
  '{"type":"send_email","subject":"任务通知","body":"通知内容第一行。\\n通知内容第二行。"}',
  '```',
  'subject 1–200 字符且不能换行；body 1–20000 字符，换行写 \\n；均不能仅含空白。',
  '等 email_result 按 status/message 告知结果：sent=SMTP 已接受（送达以邮箱为准）、failed=失败、unknown=结果不确定（先请用户查邮箱）、cancelled=已取消。',
  '未收回执或结果不确定时勿重发（仅用户明确要求时重发）；配置缺失引导至「设置 → 邮件通知」，勿读授权码或自写发信脚本。'
].join('\n')
