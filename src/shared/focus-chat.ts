import type { CommandRecoveryState, ExecutionRecord, PageHumanVerification, PageLoginRequired, PageUsageLimit } from './types'
import type { FocusPromptInjectionState } from './focus-token-usage'
import type { ContextUsageSummary } from './context-usage'
import type { TaskToolStep } from './autonomous-task'
import type { ComputerUseToolResult } from './computer-use'
import type { ReviewReport } from './focus-review'

export type ChatView = 'original' | 'local' | 'focus'
export const DEFAULT_CHAT_VIEW: ChatView = 'focus'

/**
 * The platforms that get the focus view, and how the view names them.
 *
 * The ONE switch for the whole feature: the view, its IPC, the turn reducer and the page
 * reads all ask `supportsFocusView`. A platform belongs here only once its page has measured
 * focus rules (`PageAdapter.focus` in platforms.ts) — without them the view has nothing to
 * read — and its uploader, composer and stop control already work in the original view.
 */
const FOCUS_PLATFORMS: Readonly<Record<string, { label: string }>> = {
  deepseek: { label: 'DeepSeek' },
  chatgpt: { label: 'ChatGPT' },
  gemini: { label: 'Gemini' },
  claude: { label: 'Claude' },
  aistudio: { label: 'AI Studio' }
}
export function supportsFocusView(platformId: string): boolean {
  return Object.prototype.hasOwnProperty.call(FOCUS_PLATFORMS, platformId)
}
/** Editing rules have been measured only for ChatGPT. */
export function supportsFocusEdit(platformId: string): boolean { return platformId === 'chatgpt' }
/** The model's name as the focus view shows it. */
export function focusPlatformLabel(platformId: string): string {
  return supportsFocusView(platformId) ? FOCUS_PLATFORMS[platformId].label : platformId
}
/** For "专注对话当前支持 …" hints. */
export function focusPlatformLabels(): string {
  return Object.values(FOCUS_PLATFORMS).map(platform => platform.label).join('、')
}
export type FocusTurnStatus = 'working' | 'answered' | 'stopped' | 'blocked'
/** `superseded`: a newer execution took over; `background`: dedicated task notifications own the results. */
export type FocusDelivery = 'pending' | 'sent' | 'blocked' | 'failed' | 'superseded' | 'background'
export const FOCUS_MAX_FILES = 3
export const FOCUS_MAX_FILE_BYTES = 20 * 1024 * 1024
export const FOCUS_MAX_BATCH_BYTES = 25 * 1024 * 1024
export interface FocusAttachmentInfo { fileName: string; mimeType: string; sizeBytes: number }
export interface FocusAttachmentInput extends FocusAttachmentInfo { dataBase64: string }
export function validFocusFiles(files: unknown): files is FocusAttachmentInput[] {
  if (!Array.isArray(files) || files.length > FOCUS_MAX_FILES) return false
  let total = 0
  return files.every(file => {
    if (!file || typeof file.fileName !== 'string' || !file.fileName.trim() || file.fileName.length > 240 ||
      /[\\/\u0000-\u001f]/.test(file.fileName) || typeof file.mimeType !== 'string' ||
      file.mimeType.length > 160 || !/^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType) ||
      !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 1 || file.sizeBytes > FOCUS_MAX_FILE_BYTES ||
      typeof file.dataBase64 !== 'string' || file.dataBase64.length !== 4 * Math.ceil(file.sizeBytes / 3) ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(file.dataBase64)) return false
    total += file.sizeBytes
    return total <= FOCUS_MAX_BATCH_BYTES
  })
}
export interface GeminiFocusProgress {
  active: boolean
  steps: { text: string; previous: boolean }[]
}
export interface GeminiFocusProgressReply { sourceMessageId: string; progress: GeminiFocusProgress }
export function validGeminiFocusProgress(value: unknown): value is GeminiFocusProgress {
  if (!value || typeof value !== 'object') return false
  const { active, steps } = value as GeminiFocusProgress
  return typeof active === 'boolean' && Array.isArray(steps) && steps.length <= 40 && (active || steps.length > 0) &&
    steps.every(step => !!step && typeof step.text === 'string' && step.text.length > 0 && step.text.length <= 500 && typeof step.previous === 'boolean')
}
export function geminiProgressPart(progress: GeminiFocusProgress): FocusPart {
  return { kind: 'reasoning', text: '思考进度', progress }
}
export interface FocusPart {
  kind: 'reasoning' | 'search'
  text: string
  url?: string
  progress?: GeminiFocusProgress
}
export function validFocusParts(value: unknown): FocusPart[] | null {
  if (!Array.isArray(value) || value.length > 50) return null
  const parts: FocusPart[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') return null
    const part = item as FocusPart
    if (part.kind === 'reasoning') {
      if (part.url !== undefined || typeof part.text !== 'string' || !part.text.trim() || part.text.length > 50_000) return null
      if (part.progress !== undefined && !validGeminiFocusProgress(part.progress)) return null
      parts.push(part.progress ? { kind: 'reasoning', text: part.text, progress: part.progress } : { kind: 'reasoning', text: part.text })
    } else if (part.kind === 'search') {
      if (part.progress !== undefined || typeof part.text !== 'string' || !part.text.trim() || part.text.length > 500) return null
      if (part.url !== undefined) {
        if (typeof part.url !== 'string' || part.url.length > 2000) return null
        try { if (!/^https?:$/.test(new URL(part.url).protocol)) return null } catch { return null }
      }
      parts.push(part.url ? { kind: 'search', text: part.text, url: part.url } : { kind: 'search', text: part.text })
    } else return null
  }
  return parts
}
/** Freeze live step indicators once a reply segment has settled or expanded. */
export function settleFocusParts(parts: FocusPart[]): FocusPart[] {
  return parts.map(part => !part.progress ? part : {
    ...part,
    progress: { active: false, steps: part.progress.steps.map(step => step.previous ? step : { ...step, previous: true }) }
  })
}
export function hasFullFocusReasoning(parts: FocusPart[]): boolean {
  return parts.some(part => part.kind === 'reasoning' && !part.progress)
}
export function mergeSettledFocusParts(existing: FocusPart[], next: FocusPart[]): FocusPart[] {
  const settledNext = settleFocusParts(next)
  if (hasFullFocusReasoning(settledNext)) return settledNext
  if (hasFullFocusReasoning(existing)) {
    return [...existing.filter(part => part.kind === 'reasoning' && !part.progress), ...settledNext.filter(part => part.kind !== 'reasoning')]
  }
  if (!settledNext.some(part => part.kind === 'reasoning')) {
    return [...settleFocusParts(existing).filter(part => part.kind === 'reasoning'), ...settledNext]
  }
  return settledNext
}
export interface FocusSegment {
  cycle: number
  sourceMessageId: string | null
  parts: FocusPart[]
  answer: string
  settled: boolean
  reviewReport?: ReviewReport
  /** True when settled from plain-text fallback because readReplyMarkdown was temporarily empty. */
  fallback?: boolean
  /** True when answer holds verified prose/table stripped from a command turn. */
  commandProse?: boolean
}
export type FocusToolKind = 'read_project_notes' | 'read_tool_prompt' | 'scheduled_task' | 'send_email' | 'computer' | 'git_review' | 'project_rules'
export type FocusToolStatus = 'running' | 'done' | 'failed' | 'blocked' | 'cancelled' | 'unknown'
export type FocusToolDelivery = 'pending' | 'sent' | 'blocked' | 'failed' | 'unknown'
/** Display history only. It never grants permission to dispatch or retry a tool. */
export interface FocusToolCall {
  id: string
  sourceMessageId: string
  tool: FocusToolKind
  title: string
  request: string
  cycle: number
  status: FocusToolStatus
  delivery: FocusToolDelivery
  result: string
  createdAt: number
  updatedAt: number
}
export type FocusToolUpdate = Partial<Pick<FocusToolCall, 'status' | 'delivery' | 'result'>>
export type FocusToolObserver = (update: FocusToolUpdate) => void
export const FOCUS_TOOL_LABELS: Readonly<Record<FocusToolKind, string>> = {
  read_project_notes: '读取项目说明附件', read_tool_prompt: '读取工具说明', scheduled_task: '定时任务', send_email: '发送邮件通知', computer: '电脑操作', git_review: 'Git 审查', project_rules: '整理项目约束'
}
export function focusToolInfo(tool: FocusToolKind, rawJson: string): { title: string; request: string } {
  let value: Record<string, unknown> = {}
  try { if (rawJson.length <= 256_000) value = JSON.parse(rawJson) ?? {} } catch { /* Display metadata never authorizes a request. */ }
  const text = (input: unknown, limit = 200): string => typeof input === 'string' ? input.slice(0, limit) : ''
  const names: Readonly<Record<string, string>> = { ...FOCUS_TOOL_LABELS, read_files: '读取文件', background_task: '后台任务' }
  if (tool === 'read_tool_prompt') return { title: FOCUS_TOOL_LABELS[tool], request: Array.isArray(value.tools)
    ? value.tools.filter((item): item is string => typeof item === 'string' && /^[a-z_]{1,40}$/.test(item)).slice(0, 5)
      .map(item => Object.hasOwn(names, item) ? names[item] : item).join('、') : '' }
  if (tool === 'scheduled_task') {
    const actions: Record<string, string> = { create: '创建定时任务', list: '查询定时任务', get: '查看定时任务', update: '修改定时任务', delete: '删除定时任务' }
    const action = text(value.action) || 'create'
    return { title: Object.hasOwn(actions, action) ? actions[action] : FOCUS_TOOL_LABELS[tool], request: text(value.id) }
  }
  // Do not copy email bodies, computer input text, screenshots or credentials into display history.
  return { title: FOCUS_TOOL_LABELS[tool], request: text(tool === 'send_email' ? value.subject : value.action) }
}
export function focusToolDelivery(outcome: string): FocusToolDelivery {
  return outcome === 'ok' || outcome === 'sent' ? 'sent' : outcome === 'busy' || outcome === 'no-composer' ? 'pending'
    : outcome === 'stale' || outcome === 'cancelled' ? 'blocked' : outcome === 'unknown' ? 'unknown' : 'failed'
}
export function focusComputerResultUpdate(result: Pick<ComputerUseToolResult, 'ok' | 'execution' | 'message'>): FocusToolUpdate {
  return { status: result.execution === 'unknown' ? 'unknown' : result.ok === true ? 'done' : result.execution === 'not_executed' ? 'blocked' : 'failed',
    ...(typeof result.message === 'string' ? { result: result.message } : {}) }
}
export function focusComputerToolUpdate(step: Pick<TaskToolStep, 'status' | 'execution' | 'delivery' | 'message' | 'resultText'>): FocusToolUpdate {
  const update: FocusToolUpdate = { delivery: step.delivery === 'sent' ? 'sent' : step.delivery === 'failed' ? 'failed'
    : step.delivery === 'uncertain' ? 'unknown' : step.delivery === 'cancelled' ? 'blocked' : 'pending' }
  if (step.message) update.result = step.message
  if (step.status === 'queued' || step.status === 'executing') update.status = 'running'
  else if (step.resultText) {
    try {
      Object.assign(update, focusComputerResultUpdate(JSON.parse(step.resultText)))
    } catch { update.status = 'unknown' }
  } else if (step.execution === 'unknown') update.status = 'unknown'
  else if (step.status === 'interrupted' && step.execution === 'not_executed') update.status = 'cancelled'
  // Delivery clears resultText. Preserve the recorded execution outcome instead of inventing success.
  return update
}
export function validFocusToolCall(value: unknown): value is FocusToolCall {
  if (!value || typeof value !== 'object') return false
  const call = value as FocusToolCall
  return typeof call.id === 'string' && call.id.length > 0 && call.id.length <= 600 &&
    typeof call.sourceMessageId === 'string' && call.sourceMessageId.length > 0 && call.sourceMessageId.length <= 512 &&
    Object.hasOwn(FOCUS_TOOL_LABELS, call.tool) && typeof call.title === 'string' && call.title.length <= 100 &&
    typeof call.request === 'string' && call.request.length <= 500 && typeof call.result === 'string' && call.result.length <= 4100 &&
    ['running', 'done', 'failed', 'blocked', 'cancelled', 'unknown'].includes(call.status) &&
    ['pending', 'sent', 'blocked', 'failed', 'unknown'].includes(call.delivery) &&
    Number.isSafeInteger(call.cycle) && call.cycle >= 0 && Number.isFinite(call.createdAt) && Number.isFinite(call.updatedAt)
}
export interface FocusTurn {
  /** Display-only predecessor turn from a completed compaction. */
  archived?: boolean
  id: string
  userMessageId: string | null
  userText: string
  /** Skills explicitly referenced by this human message; display metadata only. */
  userSkills?: import('./focus-skills').FocusSkillReference[]
  /** Commands belonging to this turn may only run in the live review scope. */
  reviewCommandScope?: true
  userAttachments?: FocusAttachmentInfo[]
  createdAt: number
  updatedAt: number
  status: FocusTurnStatus
  segments: FocusSegment[]
  executionIds: string[]
  executionCycles: Record<string, number>
  deliveries: Record<string, FocusDelivery>
  toolCalls?: FocusToolCall[]
  /** Archived locally after a confirmed edit; retained for execution/history records. */
  supersededBy?: string
  /** Local transcript rows belonging to branches replaced by this edit. */
  hiddenMessageIds?: string[]
  notice?: 'parse-failed'
  commandRecovery?: CommandRecoveryState
  /** Unexecuted protocol requests; never added to the shell execution queue. */
  parseFailures?: { messageId: string; text: string; code: string; createdAt: number; cycle?: number }[]
}
/** Migration finishes locally on the same assistant message as its last tool call.
 * Its settled answer is the client's receipt, including in previously saved turns. */
export function isProjectRuleReceipt(turn: FocusTurn, segment: FocusSegment): boolean {
  return turn.status === 'answered' && segment.settled && !!segment.answer.trim() &&
    Boolean(turn.toolCalls?.some(call => call.tool === 'project_rules' && call.sourceMessageId === segment.sourceMessageId && call.cycle === segment.cycle))
}
export interface FocusOwner {
  sessionId: string
  platformId: string
  conversationId: string | null
  /** Active non-default account id on multi-account platforms (Claude, Gemini). */
  accountId?: string
  /** Legacy alias for Claude accounts persisted before unified multi-platform accounts. */
  claudeAccountId?: string
}
export function focusOwnerAccountId(owner: { accountId?: string; claudeAccountId?: string }): string | undefined {
  return owner.accountId ?? owner.claudeAccountId
}
export const FOCUS_COMPOSER_MODES = [{ id: 'thinking', label: '深度思考' }, { id: 'search', label: '智能搜索' }] as const
export const GEMINI_FOCUS_COMPOSER_MODES = [{ id: 'chat', label: '对话' }, { id: 'task', label: '任务' }] as const
export const AISTUDIO_FOCUS_COMPOSER_MODES = [{ id: 'google-search', label: 'Google 搜索' }, { id: 'url-context', label: 'URL 上下文' }] as const
export type GeminiComposerMode = (typeof GEMINI_FOCUS_COMPOSER_MODES)[number]['id']
export function validGeminiComposerMode(value: unknown): value is GeminiComposerMode {
  return value === 'chat' || value === 'task'
}
export function geminiComposerModeKey(accountId: string | undefined, conversationId: string): string {
  return 'geminiComposerMode:' + JSON.stringify([accountId ?? null, conversationId])
}
export const FOCUS_MODEL_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._()+:/-]{0,79}$/
export function validFocusModelValue(value: unknown): value is string {
  return typeof value === 'string' && FOCUS_MODEL_VALUE_PATTERN.test(value)
}
export function validFocusModelLabel(label: unknown): label is string {
  return typeof label === 'string' && label.trim().length > 0 && label.length <= 100 && !/[\u0000-\u001f]/.test(label)
}
export function geminiModelLabelsDiffer(current: string, preferred: string): boolean {
  const splitLabel = (label: string) => {
    const trimmed = label.trim()
    const prefix = /^(?:Gemini\s+)?(\d+(?:\.\d+)*)\s+/i.exec(trimmed)
    return {
      version: prefix?.[1],
      name: trimmed.slice(prefix?.[0].length ?? 0).replace(/[\s-]+/g, '').toLowerCase()
    }
  }
  const currentModel = splitLabel(current)
  const preferredModel = splitLabel(preferred)
  // A closed picker can omit the version shown in the menu.
  return currentModel.name !== preferredModel.name ||
    (currentModel.version !== undefined && preferredModel.version !== undefined && currentModel.version !== preferredModel.version)
}
export interface GeminiPreferredModel {
  value: string
  label: string
  updatedAt: number
}
export function geminiPreferredModelKey(accountId: string | undefined, mode: GeminiComposerMode): string {
  return 'geminiPreferredModel:' + JSON.stringify([accountId ?? null, mode])
}
export function parseGeminiPreferredModel(raw: string | null | undefined): GeminiPreferredModel | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<GeminiPreferredModel>
    if (!parsed || typeof parsed !== 'object') return null
    if (!validFocusModelValue(parsed.value) || !validFocusModelLabel(parsed.label)) return null
    if (typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt) || parsed.updatedAt < 0) return null
    return { value: parsed.value, label: parsed.label, updatedAt: parsed.updatedAt }
  } catch { return null }
}
export type FocusComposerModeId = (typeof FOCUS_COMPOSER_MODES | typeof GEMINI_FOCUS_COMPOSER_MODES | typeof AISTUDIO_FOCUS_COMPOSER_MODES)[number]['id']
export interface FocusComposerMode { id: FocusComposerModeId; active: boolean | null; disabled: boolean }
export interface FocusComposerModeRequest extends FocusOwner { id: FocusComposerModeId; active: boolean }
export function validFocusComposerModeId(value: unknown): value is FocusComposerModeId {
  return FOCUS_COMPOSER_MODES.some(mode => mode.id === value) || GEMINI_FOCUS_COMPOSER_MODES.some(mode => mode.id === value) ||
    AISTUDIO_FOCUS_COMPOSER_MODES.some(mode => mode.id === value)
}
export function validFocusComposerModes(value: unknown): value is FocusComposerMode[] {
  return Array.isArray(value) && value.length <= 2 && new Set(value.map(mode => mode?.id)).size === value.length && value.every(mode =>
    !!mode && validFocusComposerModeId(mode.id) && (mode.active === null || typeof mode.active === 'boolean') && typeof mode.disabled === 'boolean')
}
export interface FocusModelOption { value: string; label: string }
export interface FocusModelSettings {
  model: string | null
  /** Visible Gemini picker label when the current model ID cannot be resolved. */
  modelLabel?: string
  effort: string | null
  models: FocusModelOption[]
  efforts: FocusModelOption[]
  effortSupported?: boolean
}
export type FocusModelSettingKind = 'read' | 'model' | 'effort'
export const FOCUS_MODEL_SETTING_STAGES = ['prepare', 'locate', 'open', 'verify', 'confirm'] as const
export type FocusModelSettingStage = (typeof FOCUS_MODEL_SETTING_STAGES)[number]
export const FOCUS_MODEL_SETTING_TARGETS = ['trigger', 'root-menu', 'more-models', 'effort-menu', 'model-option', 'effort-option', 'slider', 'submenu'] as const
export type FocusModelSettingTarget = (typeof FOCUS_MODEL_SETTING_TARGETS)[number]
export const FOCUS_MODEL_SETTING_DETAILS = [
  'control-missing', 'menu-not-mounted', 'toggle-missing', 'target-not-visible', 'target-disabled',
  'target-offscreen', 'hit-test-missed', 'target-stale', 'target-not-ready', 'submenu-no-panel',
  'panel-vanished', 'options-empty', 'option-missing', 'option-ambiguous', 'model-options-missing',
  'active-model-missing', 'slider-unavailable', 'native-input-failed', 'native-click-not-dispatched',
  'native-click-window-unfocused', 'native-click-unreachable', 'native-click-dispatch-failed',
  'step-limit', 'selection-unconfirmed', 'menu-close-unconfirmed', 'page-busy', 'page-exception', 'conversation-changed'
] as const
export type FocusModelSettingDetail = (typeof FOCUS_MODEL_SETTING_DETAILS)[number]
export const FOCUS_MODEL_SETTING_CLIP_AXES = ['viewport', 'size', 'x', 'y', 'xy'] as const
export type FocusModelSettingClipAxis = (typeof FOCUS_MODEL_SETTING_CLIP_AXES)[number]
export const FOCUS_MODEL_SETTING_OVERFLOWS = ['visible', 'hidden', 'clip', 'auto', 'scroll', 'other'] as const
export type FocusModelSettingOverflow = (typeof FOCUS_MODEL_SETTING_OVERFLOWS)[number]
export const FOCUS_MODEL_SETTING_ROLES = ['menu', 'group', 'listbox', 'menuitem', 'menuitemradio', 'button', 'dialog', 'presentation', 'none', 'other'] as const
export type FocusModelSettingRole = (typeof FOCUS_MODEL_SETTING_ROLES)[number]
export const FOCUS_MODEL_SETTING_CLIP_ATTRS = ['picker-view', 'merged-picker', 'popper', 'menu', 'aria-hidden', 'none'] as const
export type FocusModelSettingClipAttr = (typeof FOCUS_MODEL_SETTING_CLIP_ATTRS)[number]
export const FOCUS_MODEL_SETTING_HIT_RELATIONS = ['null', 'ancestor', 'descendant', 'same-menu', 'outside'] as const
export type FocusModelSettingHitRelation = (typeof FOCUS_MODEL_SETTING_HIT_RELATIONS)[number]
export const FOCUS_MODEL_SETTING_BOOL_KEYS = ['clipScrollable', 'clipAriaHidden', 'clipTransitionsReady', 'clipReducedMotion'] as const
export const FOCUS_MODEL_SETTING_COORD_KEYS = [
  'targetLeft', 'targetTop', 'targetRight', 'targetBottom',
  'clipLeft', 'clipTop', 'clipRight', 'clipBottom',
  'hitLeft', 'hitTop', 'hitRight', 'hitBottom'
] as const
export const FOCUS_MODEL_SETTING_SIZE_KEYS = [
  'clipDepth', 'clipScrollTop', 'clipScrollHeight', 'clipClientHeight',
  'clipScrollLeft', 'clipScrollWidth', 'clipClientWidth', 'viewportWidth', 'viewportHeight'
] as const
const MODEL_SETTING_ENUMS = [
  ['clipAxis', FOCUS_MODEL_SETTING_CLIP_AXES],
  ['clipOverflowX', FOCUS_MODEL_SETTING_OVERFLOWS],
  ['clipOverflowY', FOCUS_MODEL_SETTING_OVERFLOWS],
  ['clipRole', FOCUS_MODEL_SETTING_ROLES],
  ['clipAttr', FOCUS_MODEL_SETTING_CLIP_ATTRS],
  ['hitRelation', FOCUS_MODEL_SETTING_HIT_RELATIONS],
  ['hitRole', FOCUS_MODEL_SETTING_ROLES]
] as const
export interface FocusModelSettingDiagnostic {
  stage?: FocusModelSettingStage
  target?: FocusModelSettingTarget
  detail?: FocusModelSettingDetail
  stepCount?: number
  settleMs?: number
  clipAxis?: FocusModelSettingClipAxis
  clipOverflowX?: FocusModelSettingOverflow
  clipOverflowY?: FocusModelSettingOverflow
  clipRole?: FocusModelSettingRole
  clipAttr?: FocusModelSettingClipAttr
  hitRelation?: FocusModelSettingHitRelation
  hitRole?: FocusModelSettingRole
  clipScrollable?: boolean
  clipAriaHidden?: boolean
  clipTransitionsReady?: boolean
  clipReducedMotion?: boolean
  targetLeft?: number
  targetTop?: number
  targetRight?: number
  targetBottom?: number
  clipLeft?: number
  clipTop?: number
  clipRight?: number
  clipBottom?: number
  hitLeft?: number
  hitTop?: number
  hitRight?: number
  hitBottom?: number
  clipDepth?: number
  clipScrollTop?: number
  clipScrollHeight?: number
  clipClientHeight?: number
  clipScrollLeft?: number
  clipScrollWidth?: number
  clipClientWidth?: number
  viewportWidth?: number
  viewportHeight?: number
}
/** Copies validated non-PII layout/hit-test fields shared between IPC validation and logging. */
export function copyFocusModelSettingGeometry(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [key, allowed] of MODEL_SETTING_ENUMS) {
    if (typeof source[key] === 'string' && (allowed as readonly string[]).includes(source[key] as string)) target[key] = source[key]
  }
  for (const key of FOCUS_MODEL_SETTING_BOOL_KEYS) {
    if (typeof source[key] === 'boolean') target[key] = source[key]
  }
  for (const key of FOCUS_MODEL_SETTING_COORD_KEYS) {
    const value = source[key]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= -20_000 && value <= 20_000) target[key] = value
  }
  for (const key of FOCUS_MODEL_SETTING_SIZE_KEYS) {
    const value = source[key]
    const limit = key === 'clipDepth' ? 30 : 100_000
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= limit) target[key] = value
  }
}
export function validFocusModelSettingDiagnostic(value: unknown): FocusModelSettingDiagnostic | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const parsed: FocusModelSettingDiagnostic = {}
  if (typeof raw.stage === 'string' && (FOCUS_MODEL_SETTING_STAGES as readonly string[]).includes(raw.stage)) parsed.stage = raw.stage as FocusModelSettingStage
  if (typeof raw.target === 'string' && (FOCUS_MODEL_SETTING_TARGETS as readonly string[]).includes(raw.target)) parsed.target = raw.target as FocusModelSettingTarget
  if (typeof raw.detail === 'string' && (FOCUS_MODEL_SETTING_DETAILS as readonly string[]).includes(raw.detail)) parsed.detail = raw.detail as FocusModelSettingDetail
  if (typeof raw.stepCount === 'number' && Number.isSafeInteger(raw.stepCount) && raw.stepCount >= 0 && raw.stepCount <= 20) parsed.stepCount = raw.stepCount
  if (typeof raw.settleMs === 'number' && Number.isSafeInteger(raw.settleMs) && raw.settleMs >= 0 && raw.settleMs <= 60_000) parsed.settleMs = raw.settleMs
  copyFocusModelSettingGeometry(parsed as Record<string, unknown>, raw)
  return Object.keys(parsed).length ? parsed : undefined
}
export interface FocusModelSettingsRequest extends FocusOwner { kind: FocusModelSettingKind; value?: string }
export interface FocusModelSettingsResult {
  outcome: FocusSendOutcome
  settings: FocusModelSettings | null
  reason?: string
  diagnostic?: FocusModelSettingDiagnostic
}
export function validFocusModelSettings(value: unknown): value is FocusModelSettings {
  if (!value || typeof value !== 'object') return false
  const settings = value as FocusModelSettings
  const options = (items: unknown): items is FocusModelOption[] => Array.isArray(items) && items.length <= 20 &&
    new Set(items.map(item => item?.value)).size === items.length && items.every(item => item &&
      validFocusModelValue(item.value) && validFocusModelLabel(item.label))
  return options(settings.models) && options(settings.efforts) &&
    (settings.effortSupported === undefined || typeof settings.effortSupported === 'boolean') &&
    (settings.effortSupported !== false || (settings.effort === null && settings.efforts.length === 0)) &&
    (settings.model === null || settings.models.some(item => item.value === settings.model)) &&
    (settings.modelLabel === undefined || (settings.model === null && validFocusModelLabel(settings.modelLabel))) &&
    (settings.effort === null || settings.efforts.some(item => item.value === settings.effort))
}
export function validFocusModelSettingsRequest(request: FocusModelSettingsRequest): boolean {
  return request.kind === 'read' ? request.value === undefined : ['model', 'effort'].includes(request.kind) &&
    validFocusModelValue(request.value)
}
export interface FocusPageFailure {
  id: string
  message: string
  retryable: boolean
}
export function validFocusSendFailure(value: unknown): value is FocusPageFailure {
  if (!value || typeof value !== 'object') return false
  const failure = value as FocusPageFailure
  return typeof failure.id === 'string' && failure.id.length > 0 && failure.id.length <= 512 &&
    typeof failure.message === 'string' && failure.message.trim().length > 0 && failure.message.length <= 500 &&
    typeof failure.retryable === 'boolean'
}
/**
 * The page refused generation and the app is rerunning it automatically (AI Studio's attestation
 * 403). `refusals` counts refusals in the current wait; `delayMs` is the wait before the next
 * rerun, or 0 while a rerun is in flight.
 */
export interface FocusReplyRetry {
  refusals: number
  delayMs: number
}
export function validFocusReplyRetry(value: unknown): value is FocusReplyRetry {
  if (!value || typeof value !== 'object') return false
  const retry = value as FocusReplyRetry
  return Number.isSafeInteger(retry.refusals) && retry.refusals > 0 && Number.isSafeInteger(retry.delayMs) && retry.delayMs >= 0
}
export type FocusCancelDialogChoice = 'dismiss' | 'confirm'
export interface FocusCancelDialog {
  id: string
  title: string
  description?: string
  dismissLabel: string
  confirmLabel: string
}
export function validFocusCancelDialogChoice(value: unknown): value is FocusCancelDialogChoice {
  return value === 'dismiss' || value === 'confirm'
}
export function validFocusCancelDialog(value: unknown): value is FocusCancelDialog {
  if (!value || typeof value !== 'object') return false
  const dialog = value as FocusCancelDialog
  return typeof dialog.id === 'string' && dialog.id.length > 0 && dialog.id.length <= 200 &&
    typeof dialog.title === 'string' && dialog.title.trim().length > 0 && dialog.title.length <= 200 &&
    (dialog.description === undefined || (typeof dialog.description === 'string' && dialog.description.length <= 500)) &&
    typeof dialog.dismissLabel === 'string' && dialog.dismissLabel.trim().length > 0 && dialog.dismissLabel.length <= 80 &&
    typeof dialog.confirmLabel === 'string' && dialog.confirmLabel.trim().length > 0 && dialog.confirmLabel.length <= 80
}
export type DotAvatarStatus = 'header-missing' | 'image-unavailable' | 'capture-failed' | 'invalid-image' | 'ready'

export interface FocusPageSnapshot {
  dotChoice?: import('./focus-smart-ui').FocusUiWidget
  dotAvatar?: string
  dotAvatarStatus?: DotAvatarStatus
  path: string
  ready: boolean
  nativeDraft: boolean
  waiting: boolean
  /** True when the current settled reply already yielded a tool/command action awaiting result delivery. */
  replyActionDetected?: boolean
  sendFailure?: FocusPageFailure | null
  replyError?: FocusPageFailure | null
  usageLimit?: PageUsageLimit | null
  humanVerification?: PageHumanVerification | null
  loginRequired?: PageLoginRequired | null
  replyRetry?: FocusReplyRetry | null
  cancelDialog?: FocusCancelDialog | null
  generating: 'active' | 'idle' | 'unknown'
  reply: { sourceMessageId: string; parts: FocusPart[]; answer: string; commandProse?: boolean } | null
  smartReplies?: { sourceMessageId: string; answer: string; commandProse?: boolean }[]
  geminiProgress?: GeminiFocusProgressReply[]
  aiStudioReasoning?: { sourceMessageId: string; text: string }[]
  composerModes?: FocusComposerMode[]
  /** Gemini mode can be known on a conversation page without switch controls. */
  composerMode?: GeminiComposerMode
  modelSettings?: FocusModelSettings
  /** The current page has one rendered, enabled model trigger; independent of the composer. */
  modelSettingsReady?: boolean
}
export type FocusModelSettingsWaitReason = 'control' | 'unfocused'
export interface FocusChatState extends FocusOwner {
  dotChoice?: import('./focus-smart-ui').FocusUiWidget
  projectRulesSupported?: boolean
  /** An omitted avatar keeps the last image for this owner while Dot loads it. Null clears it. */
  dotAvatar?: string | null
  reviewWorking?: boolean
  reviewError?: string
  /** Persistent local compression boundaries, excluded from the model context. */
  compactions?: import('./conversation-compaction').CompactionBoundary[]
  historyCursor?: FocusHistoryCursor
  ready: boolean
  nativeDraft: boolean
  generating: FocusPageSnapshot['generating']
  waiting: boolean
  sendFailure?: FocusPageFailure | null
  replyError?: FocusPageFailure | null
  usageLimit?: PageUsageLimit | null
  humanVerification?: PageHumanVerification | null
  loginRequired?: PageLoginRequired | null
  replyRetry?: FocusReplyRetry | null
  cancelDialog?: FocusCancelDialog | null
  turns: FocusTurn[]
  executions: ExecutionRecord[]
  hiddenMessageIds?: string[]
  smartReplies?: { sourceMessageId: string; answer: string }[]
  geminiProgress?: GeminiFocusProgressReply[]
  composerModes?: FocusComposerMode[]
  composerMode?: GeminiComposerMode
  modelSettings?: FocusModelSettings
  modelSettingsReady?: boolean
  modelSettingsWaitReason?: FocusModelSettingsWaitReason
  /** Display-only snapshot of the same planner that owns the next task's prefix. */
  promptInjection?: FocusPromptInjectionState
  contextUsage?: ContextUsageSummary
  /** Set while computer use is on and the Windows helper is not ready: why sending waits. */
  sendBlock?: string | null
  /** Messages waiting for the single session-wide AI outbound lane. */
  outboundQueue?: FocusOutboundQueueState
}
/** Revisions are scoped to an owner; omitted collections mean reuse that owner's snapshot. */
export interface FocusHistoryCursor {
  presentation?: string
  ownerKey: string
  turns: number
  executions: string
}
export type FocusChatUpdate = Omit<FocusChatState, 'turns' | 'executions' | 'hiddenMessageIds'> & {
  turns?: FocusTurn[]
  executions?: ExecutionRecord[]
  hiddenMessageIds?: string[]
}
/** File delivery has its own persisted lifecycle; shell delivery is recorded by the turn. */
export function focusDelivery(record: ExecutionRecord, delivery?: FocusDelivery): FocusDelivery | undefined {
  if (record.kind !== 'read_files') {
    // Older turns saved a successful background startup as waiting for a normal
    // shell result, even though the background notification queue replaced it.
    if (record.background && record.status === 'done' && (!delivery || delivery === 'pending')) return 'background'
    return delivery
  }
  return record.deliveryStatus === 'sent' ? 'sent' :
    record.deliveryStatus === 'failed' || record.deliveryStatus === 'unknown' ? 'failed' :
      record.deliveryStatus === 'pending' || record.deliveryStatus === 'uploading' ? 'pending' : undefined
}
export type FocusSendOutcome = 'ok' | 'queued' | 'busy' | 'stuck' | 'no-composer' | 'insert-failed' | 'unavailable' | 'invalid' | 'upload-failed' | 'attachment-approval-required' | 'unsupported-file-type' | 'unknown' | 'cancelled' | 'helper-not-ready' | 'model-switch-failed'
export type FocusStopOutcome = FocusSendOutcome | 'confirm-required'
export interface FocusOutboundQueueItem {
  id: string
  kind: 'user' | 'tool-result' | 'scheduled' | 'question' | 'recovery' | 'auxiliary'
  platformId: string
  conversationId: string | null
  sourceId?: string
  text?: string
  attachments?: { name: string; size: number }[]
  /** A composer message: its draft can be handed back (edit/delete while waiting, 'restore-skip' when blocked). */
  restorable?: boolean
  /** A blocked Dot foreground tool result whose delivery can be verified against the original chat and resumed. */
  confirmable?: boolean
  /** Active item only: attempts made so far (1 while the first send runs). */
  attempt?: number
  /** Active item only, between attempts: the pre-submit refusal it is waiting out ('busy', 'no-composer', …). */
  retryReason?: string
}
/** A queued composer message that finished without being sent; its draft can be restored. */
export interface FocusOutboundFailure {
  id: string
  /** The composer's clientRequestId. */
  sourceId: string
  outcome: FocusSendOutcome
  text: string
  attachments?: { name: string; size: number }[]
  /** It may have been submitted (cancelled mid-send): offer the draft back, never restore it silently. */
  uncertain?: boolean
}
export interface FocusOutboundQueueState {
  pending: number
  active: FocusOutboundQueueItem | null
  /** Waiting behind the active one, in send order (at most a few; `pending` has the full count). */
  queued?: FocusOutboundQueueItem[]
  blocked: FocusOutboundQueueItem | null
  blockedReason?: string
  /** Set when 'confirm-delivered' could not uniquely verify the blocked Dot tool result. */
  confirmError?: string
  failures?: FocusOutboundFailure[]
}
/**
 * confirm-delivered: verify a blocked Dot tool result landed in the original chat and resume waiting from it;
 * acknowledge-skip: skip the blocked head only (it does not resume a blocked task); restore-skip: it had not been sent, so
 * skip it and hand its draft back; cancel: stop the active send; dismiss-failure: forget a failure.
 */
export type FocusOutboundQueueAction = 'confirm-delivered' | 'acknowledge-skip' | 'restore-skip' | 'cancel' | 'dismiss-failure'
export const focusOutboundQueueActions: readonly FocusOutboundQueueAction[] = ['confirm-delivered', 'acknowledge-skip', 'restore-skip', 'cancel', 'dismiss-failure']
export interface FocusOutboundQueueResolution extends FocusOwner { itemId: string; action: FocusOutboundQueueAction }
export interface FocusSendRequest extends FocusOwner {
  text: string
  files?: FocusAttachmentInput[]
  skills?: import('./focus-skills').FocusToolSkill[]
  clientRequestId?: string
}
export interface FocusEditRequest extends FocusOwner { messageId: string; text: string }
/** Metadata only, produced by the page's edit pipeline; no message or prompt text. */
export interface FocusEditDiagnostic {
  stage?: string
  reason?: string
  anchored?: boolean
  submitted?: boolean
  originalMatches?: boolean
  draftMatches?: boolean
  requestBodyReadable?: boolean
  requestTextMatches?: boolean
  requestOriginalMatches?: boolean
  requestStateMatches?: boolean
  requestStatePresent?: boolean
  requestSnapshotCount?: number
  requestPathMatches?: boolean
  nativeClickReceived?: boolean
  clickTrusted?: boolean
  clickPrevented?: boolean
  groupCount?: number
  candidateCount?: number
  originalLength?: number
  pageTextLength?: number
  editorTextLength?: number
  editorStableReads?: number
  settleMs?: number
  requestUserLength?: number
  requestCount?: number
}
/** A text selection in a focus-view answer, asked about in the side chat. */
export interface FocusSelectionRequest extends FocusOwner {
  selectedText: string
  question: string
  /** The rendered answer's text, so the selection can be checked against it. */
  answerText: string
  /** The capture key of that answer; absent for history rows saved without one. */
  sourceMessageId?: string
}
export function focusOwnerKey(owner: FocusOwner): string {
  const key = [owner.sessionId, owner.platformId, owner.conversationId]
  const accountId = focusOwnerAccountId(owner)
  if (accountId) key.push(accountId)
  return JSON.stringify(key)
}

const CLAUDE_REPLY_FOOTER = new RegExp(
  /(?:(?:\r?\n[ \t]*)+|[。！？][ \t]*)(?:Claude works directly with your codebase\s*)?/.source +
  /(?<timestamp>just now|(?:about )?(?:\d+|an?) (?:seconds?|minutes?|hours?|days?|weeks?|months?|years?) ago)/.source +
  String.raw`(?:[ \t]*\k<timestamp>)*[ \t]*(?:\r?\n[ \t]*)*$`,
  'i'
)

/** Claude can capture the toolbar timestamp twice or concatenate it with a promotion. */
export function stripClaudeReplyFooter(text: string): string {
  const footer = CLAUDE_REPLY_FOOTER.exec(text)
  if (!footer) return text
  const cut = /^[。！？]/.test(footer[0]) ? footer.index + 1 : footer.index
  const body = text.slice(0, cut)
  if (!body.trim()) return text
  // A streaming code fence may still be open when the last line is captured.
  let fence = ''
  for (const [, delimiter, suffix] of body.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm)) {
    if (!fence) fence = delimiter
    else if (delimiter[0] === fence[0] && delimiter.length >= fence.length && !suffix.trim()) fence = ''
  }
  return fence ? text : body.trimEnd()
}

// Claude can serialize a one-line caption twice with an icon-font glyph in
// between. Only treat a duplicate as UI text if both captions match exactly.
/**
 * Claude renders an inline Thinking status row (and an `.sr-only` "running" label)
 * before collapsible thoughts or answer text mount, sometimes with no streaming
 * flag yet. Filter both live status text and saved `Thinkingrunning` captures.
 */
export const CLAUDE_THINKING_STATUS =
  /^(?:(?:[ \t]*\r?\n)* {0,3}Thinking(?:[ \t]*(?:\.{3}|…))?(?:[ \t]*running)?[ \t]*(?:\r?\n(?:[ \t]*\r?\n)*|$))+/

export const CLAUDE_THINKING_PREFIX = new RegExp(
  /^(?! {4}|\t| {0,3}(?:[#>~\x60*_]|[-+][ \t]|\d+[.)][ \t]|【任务完成】)) {0,3}([^\s\uE000-\uF8FF][^\r\n\uE000-\uF8FF]{0,159}?)[ \t]*/.source +
  String.raw`(?:[ \t\r\n]*[\uE000-\uF8FF]+(?:[ \t\r\n]*\1)?[ \t]*)?` +
  /\r?\n(?:[ \t]*\r?\n)*(?=【任务完成】[ \t]*(?:\r?\n|$))/.source
)

/** Attaches Claude's shared thinking-caption and status patterns to an injected page config. */
export function focusInterceptorPage<T extends object>(platformId: string, page: T): T & {
  assistantThinkingPrefixPattern?: string
  assistantThinkingStatusPattern?: string
} {
  return platformId === 'claude'
    ? {
        ...page,
        assistantThinkingPrefixPattern: CLAUDE_THINKING_PREFIX.source,
        assistantThinkingStatusPattern: CLAUDE_THINKING_STATUS.source
      }
    : page
}

export function focusReplyParts(text: string, platformId: string, parts: FocusPart[] = []): FocusPart[] {
  if (platformId !== 'claude' || parts.some(part => part.kind === 'reasoning')) return parts
  const caption = CLAUDE_THINKING_PREFIX.exec(text.replace(CLAUDE_THINKING_STATUS, ''))?.[1].trimEnd()
  return caption ? [{ kind: 'reasoning', text: caption }, ...parts] : parts
}

function stripCompletionPrefix(text: string, platformId?: string): string {
  // Legacy Claude captures serialized the accessibility heading and its duplicate
  // completion line into the same Markdown answer.
  const content = platformId === 'claude'
    ? stripClaudeReplyFooter(text)
      .replace(/^\s*#{1,6}[ \t]+Claude responded:[ \t]*【任务完成】[ \t]*(?:\r?\n|$)(?=\s*(?:【任务完成】|$))/, '')
      .replace(CLAUDE_THINKING_STATUS, '')
      .replace(CLAUDE_THINKING_PREFIX, '')
    : text
  return content.replace(/^\s*(?:#{1,6}[ \t]+)?(?:\*\*【任务完成】\*\*|__【任务完成】__|【任务完成】)\s*/, '')
}

function extractStandaloneTransportBody(answer: string): string | null {
  // Interpret only an entire transport object. Prose explaining JSON and code
  // examples embedded in a normal answer must retain their original formatting.
  let body = answer.trim().replace(/^JSON[ \t]*(?:\r?\n)+/i, '')
  const opening = /^(`{3,}|~{3,})(?:json)?[ \t]*\r?\n/i.exec(body)
  if (opening) {
    body = body.slice(opening[0].length)
    const closing = new RegExp('(?:^|\\r?\\n)' + opening[1] + '[ \\t]*(?:\\r?\\n|$)').exec(body)
    if (closing) {
      if (body.slice(closing.index + closing[0].length).trim()) return null
      body = body.slice(0, closing.index)
    }
  }
  body = body.trim()
  return body.startsWith('{') ? body : null
}

function formatReviewLocation(raw: unknown): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ''
  const loc = raw as Record<string, unknown>
  const path = typeof loc.path === 'string' ? loc.path.trim().replace(/[\r\n`]/g, ' ') : ''
  if (!path) return ''
  const comparison = typeof loc.comparison === 'string' ? loc.comparison.trim().replace(/[\r\n`]/g, ' ') : ''
  const from = typeof loc.from === 'number' && Number.isSafeInteger(loc.from) && loc.from > 0 ? loc.from : null
  const to = typeof loc.to === 'number' && Number.isSafeInteger(loc.to) && loc.to >= (from ?? 1) ? loc.to : from
  const line = from !== null ? `:${from}${to !== null && to > from ? `–${to}` : ''}` : ''
  const side = loc.side === 'old' ? '（旧侧）' : ''
  return '`' + (comparison ? `${comparison} · ` : '') + path + line + side + '`'
}

function formatReviewReport(value: Record<string, unknown>): string {
  const summary = typeof value.summary === 'string' ? value.summary.trim() : ''
  const rawFindings = Array.isArray(value.findings) ? value.findings : null
  const notes = Array.isArray(value.notes)
    ? value.notes.filter((note): note is string => typeof note === 'string' && !!note.trim()).map(note => note.trim())
    : []
  if (!summary && !rawFindings && !notes.length) return ''
  const lines = ['审查发现']
  if (summary) lines.push(summary)
  else if (rawFindings && !rawFindings.length) lines.push('未列出具体发现。')
  if (rawFindings?.length) {
    for (const [index, raw] of rawFindings.entries()) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const item = raw as Record<string, unknown>
      const priority = typeof item.priority === 'string' ? item.priority.trim().replace(/[\r\n]+/g, ' ') : ''
      const title = typeof item.title === 'string' ? item.title.trim().replace(/[\r\n]+/g, ' ') : ''
      const trigger = typeof item.trigger === 'string' ? item.trigger.trim() : ''
      const impact = typeof item.impact === 'string' ? item.impact.trim() : ''
      const suggestion = typeof item.suggestion === 'string' ? item.suggestion.trim() : ''
      const location = formatReviewLocation(item.location)
      const related = Array.isArray(item.related) ? item.related.map(formatReviewLocation).filter(Boolean) : []
      if (!priority && !title && !trigger && !impact && !suggestion && !location) continue
      const head = [priority ? `[${priority}]` : '', `F${String(index + 1).padStart(2, '0')}`, title || '未提供问题标题'].filter(Boolean).join(' ')
      const entry = [
        `**${head}**${item.resolved === true ? '（后续提交已解决）' : ''}`,
        location,
        trigger ? `- 触发条件 ${trigger}` : '',
        impact ? `- 影响 ${impact}` : '',
        suggestion ? `- 建议 ${suggestion}` : '',
        related.length ? `- 相关位置 ${related.join('、')}` : ''
      ].filter(Boolean).join('\n')
      lines.push(entry)
    }
  }
  if (notes.length) lines.push(notes.map(note => `- ${note}`).join('\n'))
  return lines.length > 1 ? lines.join('\n\n') : ''
}

/** Formats a standalone `review_report` JSON reply as readable Markdown, or '' if not one. */
export function standaloneReviewReportMarkdown(text: string, platformId?: string): string {
  const answer = stripCompletionPrefix(text, platformId)
  const body = extractStandaloneTransportBody(answer)
  if (!body) return ''
  let value: unknown
  try { value = JSON.parse(body) } catch { return '' }
  if (!value || typeof value !== 'object' || Array.isArray(value) || (value as Record<string, unknown>).type !== 'review_report') return ''
  return formatReviewReport(value as Record<string, unknown>) || answer
}

export function cleanFocusAnswer(text: string, platformId?: string): string {
  const answer = stripCompletionPrefix(text, platformId)
  const body = extractStandaloneTransportBody(answer)
  if (!body) return answer
  let value: Record<string, unknown>
  try { value = JSON.parse(body) }
  catch {
    // Never flash an unfinished transport request while its code block streams.
    return /^\{\s*(?:"command"\s*:|"type"\s*:\s*"(?:questions?|read_files|scheduled_task|send_email|read_tool_prompt|read_project_notes|computer|review_tools|review_report|repair_patch|rules_list|rules_read|rules_save)"(?:\s*[,}]|\s*$))/.test(body) ? '' : answer
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return answer
  if (['read_project_notes', 'rules_list', 'rules_read', 'rules_save'].includes(value.type as string)) return ''
  if (value.type === 'review_report') return formatReviewReport(value) || answer
  if (value.type === 'review_tools' || value.type === 'repair_patch') return ''
  if (typeof value.command === 'string' || value.type === 'read_files' || value.type === 'send_email' || value.type === 'computer') return ''
  if (value.type === 'read_tool_prompt') {
    const tools = Array.isArray(value.tools) ? value.tools.filter((name): name is string => typeof name === 'string' && /^[a-z_]{1,40}$/.test(name)) : []
    return tools.length ? `正在读取工具说明：${tools.join('、')}` : ''
  }
  if (value.type === 'scheduled_task') {
    if (value.action === undefined || value.action === 'create') return '正在创建定时任务'
    if (value.action === 'list' || value.action === 'get') return '正在查询定时任务'
    if (value.action === 'update') return '正在修改定时任务'
    if (value.action === 'delete') return '正在删除定时任务'
    return ''
  }
  if (value.type !== 'question' && value.type !== 'questions') return answer
  const rawQuestions = value.type === 'questions' ? value.questions : [value.question]
  if (!Array.isArray(rawQuestions) || rawQuestions.length < 1 || rawQuestions.length > 20) return ''
  const texts = rawQuestions.map(item =>
    typeof item === 'string' ? item
      : item && typeof item === 'object' ? (item as { question?: unknown }).question
        : null
  )
  if (texts.some(text => typeof text !== 'string' || !text.trim() || text.length > 16000)) return ''
  return (texts as string[]).map((text, index) => `${index + 1}. ${text.trim()}`).join('\n')
}
export function cleanFocusUserText(text: string): string {
  const marker = '\u2063\u2063'
  const index = Math.max(text.lastIndexOf(marker), text.lastIndexOf('\u0000\u0001'))
  return index < 0 ? text : text.slice(index + marker.length)
}

function cleanInjectedConversationTitle(title: string, suffix: RegExp): string {
  const userText = cleanFocusUserText(title)
  if (userText !== title) {
    const subject = userText.replace(suffix, '').replace(/\s+/g, ' ').trim()
    const characters = [...subject]
    return characters.length > 100 ? characters.slice(0, 99).join('').trimEnd() + '…' : subject
  }
  // A truncated title can lose the boundary. Treat recognizable prompt headers as missing titles.
  const start = title.trimStart()
  if (/^【角色】\s*(?:协助用户完成当前目标。|你是[^\n]{0,50}终端助手[。！])/.test(start) ||
      /^【回复约定】\s*结合上下文判断目标。/.test(start) ||
      /^【提示词更新】\s*以下分段替换本对话此前注入的同名分段/.test(start) ||
      /^本对话此前注入的环境与工具约定继续有效。/.test(start)) return ''
  return title
}

/** Gemini can use the submitted message, including its injected prefix, as the page title. */
export function cleanGeminiConversationTitle(title: string): string {
  const trimmed = title.trim()
  if (/^(?:google\s+)?gemini$/i.test(trimmed)) return ''
  return cleanInjectedConversationTitle(title, /\s+- Google Gemini\s*$/)
}

export function cleanAiStudioConversationTitle(title: string): string {
  const productSuffix = /\s+\|\s+Google AI Studio\s*$/
  if (title.trim() === 'Google AI Studio') return ''
  return cleanInjectedConversationTitle(title.replace(productSuffix, '').trim(), productSuffix)
}

const GENERIC_PLATFORM_TITLE_SUFFIX = /\s+(?:[-–—|]\s*(?:Google Gemini|Gemini|ChatGPT|DeepSeek|Claude|Google AI Studio|AI Studio))\s*$/i
const GENERIC_CONVERSATION_TITLES = new Set([
  'chatgpt',
  'deepseek',
  'deepseek - into the unknown',
  'deepseek - 探索未至之境',
  'deepseek - 深度求索',
  'claude',
  'claude.ai',
  'gemini',
  'google gemini',
  'ai studio',
  'google ai studio',
  'new chat',
  '新对话',
  '新建对话',
  '新聊天',
  '新会话',
  'untitled',
  'untitled chat',
  'untitled prompt',
  '未命名',
  '未命名对话',
  '无标题',
  'loading',
  'loading...',
  'loading…',
  '加载中',
  '加载中...',
  '加载中…',
  '正在加载',
  '正在加载...',
  '正在加载…',
  'just a moment...',
  'just a moment…',
  '请稍候...',
  '请稍候…',
  'attention required!',
  'about:blank'
])
const RAW_PLATFORM_URL_TITLE = /^(?:https?:\/\/)?(?:www\.)?(?:chatgpt\.com|chat\.deepseek\.com|claude\.ai|gemini\.google\.com|aistudio\.google\.com)(?:\/[^\s]*)?$/i

/**
 * Normalize a webpage title into a usable conversation title, returning `''` for
 * generic product shells, loading/placeholder titles, raw URLs, or truncated prompt headers.
 */
export function normalizePlatformConversationTitle(platformId: string, rawTitle: string, platformLabel?: string): string {
  const cleaned = platformId === 'aistudio'
    ? cleanAiStudioConversationTitle(rawTitle)
    : platformId === 'gemini'
      ? cleanGeminiConversationTitle(rawTitle)
      : rawTitle
  const trimmed = cleaned.trim()
  if (!trimmed || RAW_PLATFORM_URL_TITLE.test(trimmed)) return ''
  const normalized = trimmed.replace(/\s+/g, ' ')
  const lower = normalized.toLowerCase()
  if (GENERIC_CONVERSATION_TITLES.has(lower)) return ''
  const label = platformLabel?.trim().toLowerCase()
  if (label && (lower === label || lower.startsWith(`${label}:`) || lower.startsWith(`${label} -`))) {
    const afterPrefix = normalized.slice(label.length).replace(/^[\s:：\-–—|]+/, '').trim().toLowerCase()
    if (!afterPrefix || GENERIC_CONVERSATION_TITLES.has(afterPrefix)) return ''
  }
  const core = normalized.replace(GENERIC_PLATFORM_TITLE_SUFFIX, '').trim().toLowerCase()
  if (!core || GENERIC_CONVERSATION_TITLES.has(core)) return ''
  return trimmed
}
