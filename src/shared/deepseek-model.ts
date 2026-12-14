export const DEEPSEEK_MODEL_NAME_MAX_CHARS = 120
export const DEEPSEEK_THINKING_EFFORT_MAX_CHARS = 64
export const DEEPSEEK_MODEL_REFRESH_MS = 60_000

// Matches Go's unicode.IsControl (ASCII C0/DEL and Latin-1 C1 control characters).
const CONTROL_CHAR = /[\u0000-\u001f\u007f-\u009f]/u

export interface DeepSeekModelConfig {
  modelName: string
  thinkingEffort: string
  /** Unix milliseconds of the last administrator edit; 0 for the seeded default row. */
  updatedAt: number
}

export interface DeepSeekModelInput {
  modelName: string
  thinkingEffort: string
}

export type DeepSeekModelResult =
  | { ok: true; source: string; value: DeepSeekModelConfig }
  | { ok: false; source: string; message: string }

export function isValidDeepSeekModelName(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed === value && [...trimmed].length <= DEEPSEEK_MODEL_NAME_MAX_CHARS && !CONTROL_CHAR.test(trimmed)
}

export function isValidDeepSeekThinkingEffort(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return trimmed === value && [...trimmed].length <= DEEPSEEK_THINKING_EFFORT_MAX_CHARS && !CONTROL_CHAR.test(trimmed)
}

/** Client-side validation matching the backend; returns the first problem or ''. */
export function deepSeekModelInputProblem(input: DeepSeekModelInput): string {
  const modelName = typeof input?.modelName === 'string' ? input.modelName.trim() : ''
  if (!modelName || [...modelName].length > DEEPSEEK_MODEL_NAME_MAX_CHARS || CONTROL_CHAR.test(modelName)) {
    return `模型名称需为 1～${DEEPSEEK_MODEL_NAME_MAX_CHARS} 个字符的单行文本。`
  }
  const thinkingEffort = typeof input?.thinkingEffort === 'string' ? input.thinkingEffort.trim() : ''
  if ([...thinkingEffort].length > DEEPSEEK_THINKING_EFFORT_MAX_CHARS || CONTROL_CHAR.test(thinkingEffort)) {
    return `思考强度需为 ${DEEPSEEK_THINKING_EFFORT_MAX_CHARS} 个字符以内的单行文本。`
  }
  return ''
}
