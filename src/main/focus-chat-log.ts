import { appendFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyFocusModelSettingGeometry, FOCUS_MODEL_SETTING_DETAILS, FOCUS_MODEL_SETTING_TARGETS, validFocusComposerModeId, validFocusModelLabel, validFocusModelValue, type FocusComposerModeId, type FocusOwner, type FocusSendOutcome, type FocusEditDiagnostic, type FocusModelSettingDetail, type FocusModelSettingDiagnostic, type FocusModelSettingTarget, type GeminiComposerMode } from '../shared/focus-chat'
import type { FocusFilePreviewStage } from '../shared/focus-file-links'
import type { DotAvatarStatus } from '../shared/focus-chat'

interface FocusDiagnostic extends FocusEditDiagnostic, Omit<FocusModelSettingDiagnostic, 'stage' | 'settleMs'> {
  target?: FocusModelSettingTarget
  detail?: FocusModelSettingDetail
  stepCount?: number
  event: 'view-state' | 'send-retry-request' | 'send-retry-outcome' | 'send-request' | 'send-outcome' | 'edit-request' | 'edit-page' | 'edit-outcome' | 'smart-ui-request' | 'smart-ui-page' | 'smart-ui-outcome' | 'smart-ui-recovered' | 'composer-mode-request' | 'composer-mode-outcome' | 'model-setting-request' | 'model-setting-outcome' | 'model-observed' | 'gemini-usage-outcome' | 'end-task' | 'user-started' | 'user-captured' | 'user-stored' | 'user-discarded' | 'file-preview-request' | 'file-preview-page' | 'file-preview-outcome' | 'file-preview-saved' | 'citation-open-request' | 'citation-open-page' | 'citation-open-outcome'
  sourceIndex?: number
  fileStage?: FocusFilePreviewStage
  sendFailed?: boolean
  retryable?: boolean
  setting?: 'read' | 'model' | 'effort'
  modelSource?: 'user' | 'auto' | 'page-user'
  modelTrigger?: 'send' | 'result' | 'passive'
  previousModel?: string | null
  targetModel?: string | null
  resultModel?: string | null
  geminiModelMode?: GeminiComposerMode
  model?: string | null
  modelLabel?: string | null
  effort?: string | null
  modelCount?: number
  modelOptions?: string[]
  composerMode?: FocusComposerModeId
  composerModesAvailable?: boolean
  active?: boolean
  action?: 'choose' | 'submit'
  taskOpen?: boolean
  ready?: boolean
  modelSettingsReady?: boolean
  pageModelSettingsReady?: boolean
  sessionActive?: boolean
  windowFocused?: boolean
  dotAvatarStatus?: DotAvatarStatus
  dotChoiceReady?: boolean
  nativeDraft?: boolean
  waiting?: boolean
  generating?: 'active' | 'idle' | 'unknown'
  turnCount?: number
  executionCount?: number
  reasoningCount?: number
  geminiProgressSteps?: number
  searchCount?: number
  answerLength?: number
  inputLength?: number
  attachmentCount?: number
  savedAttachmentCount?: number
  turnId?: string
  messageId?: string | null
  imageSource?: 'provided' | 'page'
  outcome?: FocusSendOutcome
}
// One file per platform: `<platform>-focus-ui-*.log`, as for the other diagnostic logs.
const files = new Map<string, { path: string; bytes: number }>()
let serial = 0
const signatures = new Map<string, string>()
const identifier = (value: string | null): string | null => value && /^[a-zA-Z0-9_:-]{1,160}$/.test(value) ? value : null

/** Automatic metadata only. No prompts, messages, commands, output, cookies or screenshots. */
export function writeFocusDiagnostic(owner: FocusOwner, payload: FocusDiagnostic): void {
  try {
    const details: Record<string, string | number | boolean | null | string[]> = {
      event: payload.event, sessionId: identifier(owner.sessionId), conversationId: identifier(owner.conversationId)
    }
    for (const key of ['ready', 'modelSettingsReady', 'pageModelSettingsReady', 'sessionActive', 'windowFocused', 'dotChoiceReady', 'composerModesAvailable', 'nativeDraft', 'waiting', 'sendFailed', 'retryable', 'taskOpen', 'anchored', 'submitted', 'originalMatches', 'draftMatches',
      'requestBodyReadable', 'requestTextMatches', 'requestOriginalMatches', 'requestStateMatches', 'requestStatePresent', 'requestPathMatches',
      'nativeClickReceived', 'clickTrusted', 'clickPrevented'] as const) if (typeof payload[key] === 'boolean') details[key] = payload[key]!
    if (payload.action === 'choose' || payload.action === 'submit') details.action = payload.action
    if (payload.fileStage && ['prepare', 'open', 'viewer', 'download', 'read'].includes(payload.fileStage)) details.fileStage = payload.fileStage
    if (payload.setting && ['read', 'model', 'effort'].includes(payload.setting)) details.setting = payload.setting
    if (payload.modelSource && ['user', 'auto', 'page-user'].includes(payload.modelSource)) details.modelSource = payload.modelSource
    if (payload.modelTrigger && ['send', 'result', 'passive'].includes(payload.modelTrigger)) details.modelTrigger = payload.modelTrigger
    if (payload.geminiModelMode === 'chat' || payload.geminiModelMode === 'task') details.geminiModelMode = payload.geminiModelMode
    for (const key of ['previousModel', 'targetModel', 'resultModel'] as const) {
      if (payload[key] === null) details[key] = null
      else if (validFocusModelValue(payload[key])) details[key] = payload[key]
    }
    if (payload.model !== undefined) details.model = validFocusModelValue(payload.model) ? payload.model : null
    if (payload.modelLabel !== undefined) details.modelLabel = validFocusModelLabel(payload.modelLabel) ? payload.modelLabel : null
    if (payload.effort !== undefined) details.effort = validFocusModelValue(payload.effort) ? payload.effort : null
    if (Array.isArray(payload.modelOptions)) {
      details.modelOptions = payload.modelOptions.slice(0, 20).filter((item): item is string => validFocusModelLabel(item))
    }
    if (validFocusComposerModeId(payload.composerMode)) details.composerMode = payload.composerMode
    if (payload.dotAvatarStatus && ['header-missing', 'image-unavailable', 'capture-failed', 'invalid-image', 'ready'].includes(payload.dotAvatarStatus)) {
      details.dotAvatarStatus = payload.dotAvatarStatus
    }
    if (typeof payload.active === 'boolean') details.active = payload.active
    for (const key of ['turnCount', 'executionCount', 'reasoningCount', 'geminiProgressSteps', 'searchCount', 'answerLength', 'inputLength', 'attachmentCount', 'savedAttachmentCount',
      'modelCount',
      'groupCount', 'candidateCount', 'originalLength', 'pageTextLength', 'editorTextLength', 'editorStableReads',
      'settleMs', 'requestUserLength', 'requestCount', 'requestSnapshotCount', 'sourceIndex'] as const) {
      if (Number.isSafeInteger(payload[key]) && Number(payload[key]) >= 0) details[key] = Number(payload[key])
    }
    if (['prepare', 'locate', 'open', 'verify', 'insert', 'submit', 'request', 'confirm'].includes(payload.stage ?? '')) details.stage = payload.stage!
  if (typeof payload.target === 'string' && (FOCUS_MODEL_SETTING_TARGETS as readonly string[]).includes(payload.target)) details.target = payload.target
  if (typeof payload.detail === 'string' && (FOCUS_MODEL_SETTING_DETAILS as readonly string[]).includes(payload.detail)) details.detail = payload.detail
  if (typeof payload.stepCount === 'number' && Number.isSafeInteger(payload.stepCount) && payload.stepCount >= 0 && payload.stepCount <= 20) details.stepCount = payload.stepCount
  copyFocusModelSettingGeometry(details, payload as unknown as Record<string, unknown>)
    if (['invalid-request', 'conversation-changed', 'page-busy', 'no-composer', 'native-draft', 'missing-prefix', 'candidate-not-unique',
      'invalid-position', 'edit-button-missing', 'cancelled', 'editor-missing', 'original-text-mismatch', 'insert-failed', 'form-not-ready',
      'new-user-confirmed', 'submit-unconfirmed', 'page-unavailable', 'rules-missing', 'edit-in-progress', 'api-missing', 'invalid-result',
      'page-exception', 'ack-missing', 'draft-not-stable', 'request-matched', 'request-original', 'request-mismatch',
      'request-body-unavailable', 'request-schema-unavailable', 'request-not-observed', 'send-in-progress', 'command-in-flight',
      'question-pending', 'programmatic-send', 'file-send', 'awaiting-reply', 'model-generating', 'text-draft',
      'attachment-draft', 'image-draft', 'history-edit-draft', 'component-missing', 'component-disabled',
      'option-confirmed', 'option-unconfirmed', 'native-click-dispatched', 'native-click-not-received',
      'native-click-target-changed', 'native-click-unreachable', 'native-click-window-unfocused',
      'native-click-dispatch-failed', 'request-unrelated', 'request-state-mismatch', 'request-state-absent',
      'control-missing', 'native-input-failed', 'native-click-not-dispatched', 'menu-unavailable', 'model-options-missing', 'settings-read', 'already-selected',
      'option-unavailable', 'selection-confirmed', 'selection-unconfirmed', 'slider-unavailable', 'menu-close-unconfirmed', 'page-busy', 'conversation-changed',
      'file-download-received', 'file-download-completed', 'file-download-failed', 'file-preview-timeout',
      'too-large', 'timeout', 'file-unavailable', 'source-navigation-received', 'source-navigation-opened',
      'source-navigation-timeout', 'source-navigation-failed', 'invalid-source-url',
      'usage-redirected', 'usage-timeout', 'usage-unavailable'].includes(payload.reason ?? '')) details.reason = payload.reason!
    for (const key of ['turnId', 'messageId'] as const) if (payload[key] !== undefined) details[key] = identifier(payload[key] ?? null)
    if (payload.imageSource === 'provided' || payload.imageSource === 'page') details.imageSource = payload.imageSource
    if (['active', 'idle', 'unknown'].includes(payload.generating ?? '')) details.generating = payload.generating!
    if (['ok', 'busy', 'stuck', 'no-composer', 'insert-failed', 'unavailable', 'invalid', 'upload-failed', 'attachment-approval-required', 'unsupported-file-type', 'unknown', 'cancelled', 'model-switch-failed'].includes(payload.outcome ?? '')) details.outcome = payload.outcome!
    const signature = JSON.stringify(details)
    const ownerKey = owner.sessionId + ':' + owner.platformId
    if (payload.event === 'view-state') {
      if (signatures.get(ownerKey) === signature) return
      // One entry per open workspace; keep the diagnostic cache bounded too.
      if (signatures.size >= 100) signatures.clear()
      signatures.set(ownerKey, signature)
    }
    const now = new Date().toISOString()
    const line = now + ' ' + signature + '\n'
    const bytes = Buffer.byteLength(line)
    // The platform id becomes part of a file name, so only a plain lowercase word is used.
    const platform = /^[a-z]{1,32}$/.test(owner.platformId) ? owner.platformId : 'unknown'
    let file = files.get(platform)
    if (!file || file.bytes + bytes > 2 * 1024 * 1024) {
      const directory = join(tmpdir(), 'gpt-login-diag')
      mkdirSync(directory, { recursive: true })
      file = { path: join(directory, platform + '-focus-ui-' + now.replace(/[:.]/g, '-') + '-' + process.pid + '-' + (++serial) + '.log'), bytes: 0 }
      files.set(platform, file)
    }
    appendFileSync(file.path, line, 'utf8')
    file.bytes += bytes
  } catch { /* Logging must never block reading, sending or stopping a task. */ }
}
