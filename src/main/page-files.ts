import type { WebContents } from 'electron'
import { appendFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import type { PreparedAttachment } from './file-access'
import type { FocusToolSkill } from '../shared/focus-skills'
import type { FileSendOutcome } from '../shared/file-requests'
import type { FileReadingPlatform } from '../shared/types'
import { isQuestionChatHome, selectionQuestionConversation } from '../shared/deepseek-question'
import { isEphemeralConversation, platformById } from '../shared/platforms'

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const ATTACHMENT_UPLOAD_WAIT_TIMEOUT_MS = 300_000
const FILE_INPUT_WAIT_TIMEOUT_MS = 3000
const FILE_INPUT_RETRY_INTERVAL_MS = 200
const PAGE_CALL_TIMEOUT_MS = 8000
const CONFIRM_CALL_TIMEOUT_MS = 5000
const RELEASE_CALL_TIMEOUT_MS = 3000
const diagnosticLogPaths = new Map<FileReadingPlatform['id'], string>()
type NativeChooserClick = { status: 'activated' | 'waiting'; kind: string; x: number; y: number; target?: Record<string, unknown>; measured?: Record<string, unknown> }

const safeDiagToken = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,80}$/.test(value) ? value : undefined

const safeDiagText = (value: unknown, max = 64): string | undefined => {
  if (typeof value !== 'string' || !value) return undefined
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  if (text.length > max || /https?:\/\/|file:\/\/|@|[a-zA-Z]:[\\/]|\\|(?:^|\s)\/[^\s/]+\//.test(text)) return `[len:${text.length}]`
  return text
}

const safeDiagBox = (raw: unknown): Record<string, number> | undefined => {
  if (!raw || typeof raw !== 'object') return undefined
  const box = raw as Record<string, unknown>
  if (!['x', 'y', 'width', 'height'].every((key) => typeof box[key] === 'number' && Number.isFinite(box[key]))) return undefined
  return { x: Math.round(box.x as number), y: Math.round(box.y as number), width: Math.round(box.width as number), height: Math.round(box.height as number) }
}

const safeClickTarget = (raw: unknown): Record<string, string> | undefined => {
  if (!raw || typeof raw !== 'object') return undefined
  const target = raw as Record<string, unknown>
  const safe: Record<string, string> = {}
  for (const key of ['tag', 'dataTestId', 'ariaExpanded', 'ariaHaspopup']) {
    const token = safeDiagToken(target[key])
    if (token) safe[key] = token
  }
  return Object.keys(safe).length ? safe : undefined
}

const safeClickMeasured = (raw: unknown): Record<string, unknown> | undefined => {
  if (!raw || typeof raw !== 'object') return undefined
  const measured = raw as Record<string, unknown>
  const safe: Record<string, unknown> = {}
  const rect = safeDiagBox(measured.rect)
  if (rect) safe.rect = rect
  const hitTag = safeDiagToken(measured.hitTag)
  if (hitTag) safe.hitTag = hitTag
  if (Array.isArray(measured.menuClasses)) {
    const menuClasses = measured.menuClasses.map((item) => safeDiagToken(item)).filter((item): item is string => !!item).slice(0, 8)
    if (menuClasses.length) safe.menuClasses = menuClasses
  }
  return Object.keys(safe).length ? safe : undefined
}

const CHOOSER_KEYWORDS = ['文件', '上传', '图片', '照片', '本地', '电脑', '设备', '附件', '云端硬盘', '代码', '文档', '表格',
  'file', 'upload', 'image', 'photo', 'local', 'computer', 'device', 'attach', 'drive', 'code', 'document']

function sanitizeChooserDiagnostics(snapshot: Record<string, unknown>, result: Record<string, unknown>): void {
  if (['visible', 'hidden', 'prerender'].includes(String(snapshot.visibilityState))) result.visibilityState = snapshot.visibilityState
  if (snapshot.viewport && typeof snapshot.viewport === 'object') {
    const vp = snapshot.viewport as Record<string, unknown>
    if (typeof vp.width === 'number' && Number.isFinite(vp.width) && typeof vp.height === 'number' && Number.isFinite(vp.height)) {
      result.viewport = { width: Math.round(vp.width), height: Math.round(vp.height) }
    }
  }
  if (snapshot.chooserSteps && typeof snapshot.chooserSteps === 'object') {
    const steps = snapshot.chooserSteps as Record<string, unknown>
    result.chooserSteps = { menu: !!steps.menu, caption: !!steps.caption, native: !!steps.native }
  }
  const sanitizeTokens = (raw: unknown, limit: number): string[] =>
    Array.isArray(raw) ? raw.map((item) => safeDiagToken(item)).filter((item): item is string => !!item).slice(0, limit) : []
  if (Array.isArray(snapshot.menuButtons)) {
    result.menuButtons = snapshot.menuButtons.slice(0, 6).map((raw) => {
      const button = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      const safe: Record<string, unknown> = {}
      for (const key of ['tag', 'dataTestId', 'ariaHaspopup', 'ariaExpanded', 'hitTag']) {
        const token = safeDiagToken(button[key])
        if (token) safe[key] = token
      }
      for (const key of ['visible', 'disabled', 'inRoot', 'ariaControlsPresent', 'hitMatched']) {
        if (typeof button[key] === 'boolean') safe[key] = button[key]
      }
      const ariaLabel = safeDiagText(button.ariaLabel, 48)
      if (ariaLabel) safe.ariaLabel = ariaLabel
      const icons = sanitizeTokens(button.icons, 4)
      if (icons.length) safe.icons = icons
      const rect = safeDiagBox(button.rect)
      if (rect) safe.rect = rect
      return safe
    })
  }
  if (Array.isArray(snapshot.chooserMenus)) {
    result.chooserMenus = snapshot.chooserMenus.slice(0, 4).map((raw) => {
      const menu = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      const safe: Record<string, unknown> = {}
      for (const key of ['tag', 'role', 'dataTestId']) {
        const token = safeDiagToken(menu[key])
        if (token) safe[key] = token
      }
      if (typeof menu.childCount === 'number' && Number.isFinite(menu.childCount)) safe.childCount = menu.childCount
      if (typeof menu.runningAnimationCount === 'number' && Number.isFinite(menu.runningAnimationCount)) safe.runningAnimationCount = menu.runningAnimationCount
      const classes = sanitizeTokens(menu.classes, 8)
      if (classes.length) safe.classes = classes
      const rect = safeDiagBox(menu.rect)
      if (rect) safe.rect = rect
      if (Array.isArray(menu.items)) {
        safe.items = menu.items.slice(0, 20).map((rawItem) => {
          const item = (rawItem && typeof rawItem === 'object' ? rawItem : {}) as Record<string, unknown>
          const row: Record<string, unknown> = {}
          for (const key of ['tag', 'role', 'dataTestId', 'ariaHaspopup', 'ariaExpanded', 'ariaChecked', 'hitTag']) {
            const token = safeDiagToken(item[key])
            if (token) row[key] = token
          }
          for (const key of ['visible', 'disabled', 'hasButtonChild', 'hasFileInput', 'hitMatched', 'menuScaled']) {
            if (typeof item[key] === 'boolean') row[key] = item[key]
          }
          if (typeof item.textLength === 'number' && Number.isFinite(item.textLength)) row.textLength = item.textLength
          for (const key of ['scaleX', 'scaleY']) {
            if (typeof item[key] === 'number' && Number.isFinite(item[key])) row[key] = Math.round(item[key] * 1000) / 1000
          }
          if (['transform-scale', 'layout-scale-mismatch'].includes(String(item.scaleReason))) row.scaleReason = item.scaleReason
          const classes = sanitizeTokens(item.classes, 6)
          if (classes.length) row.classes = classes
          const icons = sanitizeTokens(item.icons, 4)
          if (icons.length) row.icons = icons
          for (const [key, limit] of [['ariaLabel', 48], ['primaryLabel', 48], ['text', 64]] as const) {
            const text = safeDiagText(item[key], limit)
            if (text) row[key] = text
          }
          if (Array.isArray(item.keywords)) {
            const keywords = item.keywords.filter((word) => CHOOSER_KEYWORDS.includes(String(word))).map(String).slice(0, 12)
            if (keywords.length) row.keywords = keywords
          }
          const itemRect = safeDiagBox(item.rect)
          if (itemRect) row.rect = itemRect
          return row
        })
      }
      return safe
    })
  }
  if (Array.isArray(snapshot.chooserFileInputs)) {
    result.chooserFileInputs = snapshot.chooserFileInputs.slice(0, 8).map((raw) => {
      const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      const safe: Record<string, unknown> = { accept: String(input.accept ?? '').slice(0, 120) }
      for (const key of ['multiple', 'disabled', 'visible', 'connected', 'inMenu', 'inRoot']) {
        if (typeof input[key] === 'boolean') safe[key] = input[key]
      }
      for (const key of ['parentTag', 'parentDataTestId']) {
        const token = safeDiagToken(input[key])
        if (token) safe[key] = token
      }
      return safe
    })
  }
}

/** Append only upload diagnostics, never the message payload or file bytes. */
function writeDiagnostic(platformId: FileReadingPlatform['id'], token: string, event: string, details: Record<string, unknown>): void {
  try {
    let diagnosticLogPath = diagnosticLogPaths.get(platformId)
    if (!diagnosticLogPath) {
      const directory = join(tmpdir(), 'gpt-login-diag')
      mkdirSync(directory, { recursive: true })
      diagnosticLogPath = join(directory, `${platformId}-file-send-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.log`)
      diagnosticLogPaths.set(platformId, diagnosticLogPath)
    }
    appendFileSync(diagnosticLogPath, `${new Date().toISOString()} ${JSON.stringify({ token, event, ...details })}\n`)
  } catch { /* Diagnostics must never interrupt an upload. */ }
}

function diagnosticSnapshot(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') return { available: false }
  const snapshot = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const key of ['status', 'rootFound', 'rootIsForm', 'images', 'imagesExpected', 'cards', 'namesSeen', 'nameSourceCount', 'missingNameCount', 'uploading', 'error', 'inputFiles', 'composerFound', 'sendFound', 'sendDisabled', 'draftEmpty', 'stopFound', 'draftCleared', 'newTurnSeen', 'turnFilesSeen', 'captionSeen', 'captionPrefixSeen', 'turnTextLength', 'captionLength', 'edited',
    'turnIdPresent', 'turnIdKnown', 'turnVisible', 'hiddenUserTurnCount', 'newTurnCount', 'baselineTurnIdCount', 'turnPosition', 'baselinePosition', 'turnKeyPresent', 'turnKeyKnown', 'baselineKeyCount', 'userTurnCount', 'baselinePositionAvailable', 'menuCount', 'localEntryCount', 'captionEntryCount', 'entryAmbiguous', 'entryClicked', 'localSelectorAllCount', 'hasFocus', 'composerEmpty',
    'draftCardCount', 'draftImageCount', 'draftInputFileCount', 'draftUploading', 'draftError', 'draftEvidence', 'programmatic', 'hasFileSend', 'fileSendMatches', 'fileSendSelected', 'fileSendEdited', 'fileSendSubmitted',
    'previousInputConnected', 'inputCount', 'nearbyInputCount', 'eligibleInputCount', 'refreshAttempts', 'nodeLookupAttempts']) {
    if (typeof snapshot[key] === 'boolean' || typeof snapshot[key] === 'number' || (key === 'status' && typeof snapshot[key] === 'string')) result[key] = snapshot[key]
  }
  if (['missing-file-send', 'token-mismatch', 'already-selected', 'file-send-edited', 'not-programmatic',
    'composer-missing', 'composer-not-empty', 'root-missing', 'input-missing', 'input-incompatible', 'input-ambiguous', 'ok'].includes(String(snapshot.reason))) {
    result.reason = snapshot.reason
  }
  if (typeof snapshot.lastBlockReason === 'string' && /^[a-z-]{1,40}$/.test(snapshot.lastBlockReason)) {
    result.lastBlockReason = snapshot.lastBlockReason
  }
  sanitizeChooserDiagnostics(snapshot, result)
  if (snapshot.composerVisibility && typeof snapshot.composerVisibility === 'object') {
    const source = snapshot.composerVisibility as Record<string, unknown>
    const safe: Record<string, unknown> = {}
    if (['visible', 'hidden', 'prerender'].includes(String(source.visibilityState))) safe.visibilityState = source.visibilityState
    if (typeof source.hasFocus === 'boolean' || source.hasFocus === null) safe.hasFocus = source.hasFocus
    const activeTag = safeDiagToken(source.activeTag)
    if (activeTag) safe.activeTag = activeTag
    if (typeof source.selectorMatches === 'number' && Number.isFinite(source.selectorMatches)) safe.selectorMatches = source.selectorMatches
    if (typeof source.overlayBackdropCount === 'number' && Number.isFinite(source.overlayBackdropCount)) safe.overlayBackdropCount = source.overlayBackdropCount
    const sanitizeTokens = (items: unknown, limit: number): string[] =>
      Array.isArray(items) ? items.map((item) => safeDiagToken(item)).filter((item): item is string => !!item).slice(0, limit) : []
    if (Array.isArray(source.candidates)) {
      safe.candidates = source.candidates.slice(0, 6).map((item) => {
        const candidate = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
        const row: Record<string, unknown> = {}
        for (const key of ['tag', 'visibility']) {
          const token = safeDiagToken(candidate[key])
          if (token) row[key] = token
        }
        for (const key of ['connected', 'inEditTurn', 'hiddenAncestor', 'inertAncestor', 'ariaHiddenAncestor']) {
          if (typeof candidate[key] === 'boolean') row[key] = candidate[key]
        }
        if (typeof candidate.rectCount === 'number' && Number.isFinite(candidate.rectCount)) row.rectCount = candidate.rectCount
        const rect = safeDiagBox(candidate.rect)
        if (rect) row.rect = rect
        if (Array.isArray(candidate.blockedBy)) {
          row.blockedBy = candidate.blockedBy.slice(0, 6).map((hopRaw) => {
            const hop = (hopRaw && typeof hopRaw === 'object' ? hopRaw : {}) as Record<string, unknown>
            const safeHop: Record<string, unknown> = {}
            if (typeof hop.depth === 'number' && Number.isFinite(hop.depth)) safeHop.depth = hop.depth
            for (const key of ['tag', 'role', 'dataTestId', 'visibility']) {
              const token = safeDiagToken(hop[key])
              if (token) safeHop[key] = token
            }
            for (const key of ['hasHidden', 'hasInert', 'ariaHidden']) {
              if (typeof hop[key] === 'boolean') safeHop[key] = hop[key]
            }
            const classes = sanitizeTokens(hop.classes, 6)
            if (classes.length) safeHop.classes = classes
            return safeHop
          })
        }
        return row
      })
    }
    const sanitizeSurfaceList = (items: unknown, limit: number, includeAriaModal: boolean): Record<string, unknown>[] =>
      Array.isArray(items) ? items.slice(0, limit).map((item) => {
        const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
        const row: Record<string, unknown> = {}
        for (const key of includeAriaModal ? ['tag', 'role', 'dataTestId', 'ariaModal'] : ['tag', 'role', 'dataTestId']) {
          const token = safeDiagToken(entry[key])
          if (token) row[key] = token
        }
        if (typeof entry.visible === 'boolean') row.visible = entry.visible
        if (typeof entry.textLength === 'number' && Number.isFinite(entry.textLength)) row.textLength = entry.textLength
        const rect = safeDiagBox(entry.rect)
        if (rect) row.rect = rect
        const classes = sanitizeTokens(entry.classes, 6)
        if (classes.length) row.classes = classes
        const childTags = sanitizeTokens(entry.childTags, 6)
        if (childTags.length) row.childTags = childTags
        return row
      }) : []
    if (Array.isArray(source.dialogs)) safe.dialogs = sanitizeSurfaceList(source.dialogs, 4, true)
    if (Array.isArray(source.overlays)) safe.overlays = sanitizeSurfaceList(source.overlays, 6, false)
    if (Object.keys(safe).length) result.composerVisibility = safe
  }
  if (['none', 'fallback', 'id', 'other'].includes(String(snapshot.turnKeyShape))) result.turnKeyShape = snapshot.turnKeyShape
  if (['', 'files-not-selected', 'attachment-root-missing', 'attachment-names-missing', 'upload-in-progress', 'send-button-missing', 'send-button-disabled', 'still-generating'].includes(String(snapshot.readyBlockReason))) {
    result.readyBlockReason = snapshot.readyBlockReason
  }
  if (Array.isArray(snapshot.nameEvidence)) result.nameEvidence = snapshot.nameEvidence.slice(0, 5).map((raw) => {
    const name = raw as Record<string, unknown>
    return {
      index: Number.isSafeInteger(name.index) && Number(name.index) >= 0 ? name.index : null,
      nameLength: Number.isSafeInteger(name.nameLength) && Number(name.nameLength) >= 0 ? name.nameLength : null,
      method: ['exact', 'normalized', 'renamed', 'truncated', 'split', 'image', 'missing'].includes(String(name.method)) ? name.method : 'missing'
    }
  })
  if (Array.isArray(snapshot.fileInputs)) result.fileInputs = snapshot.fileInputs.slice(0, 12).map((raw) => {
    const input = raw as Record<string, unknown>
    const safe: Record<string, unknown> = { accept: String(input.accept ?? '').slice(0, 500), multiple: !!input.multiple, disabled: !!input.disabled, nearComposer: !!input.nearComposer }
    for (const key of ['index', 'compatible', 'selected', 'connected', 'hiddenAncestor']) {
      if (typeof input[key] === 'boolean' || typeof input[key] === 'number') safe[key] = input[key]
    }
    if (Array.isArray(input.ancestors)) safe.ancestors = input.ancestors.slice(0, 16).map((raw) => {
      const ancestor = raw as Record<string, unknown>
      const row: Record<string, unknown> = {}
      if (typeof ancestor.tag === 'string' && /^[a-z][a-z0-9-]{0,40}$/.test(ancestor.tag)) row.tag = ancestor.tag
      for (const key of ['depth', 'visible', 'containsComposer', 'hasMessages', 'isForm', 'fileInputs', 'composers', 'visibleComposers']) {
        if (typeof ancestor[key] === 'boolean' || typeof ancestor[key] === 'number') row[key] = ancestor[key]
      }
      return row
    })
    return safe
  })
  if (Array.isArray(snapshot.composerCandidates)) result.composerCandidates = snapshot.composerCandidates.slice(0, 12).map((raw) => {
    const composer = raw as Record<string, unknown>
    const safe: Record<string, unknown> = {}
    if (composer.tag === 'textarea' || composer.tag === 'div') safe.tag = composer.tag
    for (const key of ['index', 'visible', 'selected', 'focused']) {
      if (typeof composer[key] === 'boolean' || typeof composer[key] === 'number') safe[key] = composer[key]
    }
    return safe
  })
  if (Array.isArray(snapshot.attachmentAncestors)) result.attachmentAncestors = snapshot.attachmentAncestors.slice(0, 16).map((raw) => {
    const ancestor = raw as Record<string, unknown>
    const safe: Record<string, boolean | number> = {}
    for (const key of ['depth', 'hasMessages', 'isForm', 'selectedRoot', 'controls', 'fileInputs', 'visible', 'images', 'textNameMatches', 'labelNameMatches']) {
      if (typeof ancestor[key] === 'boolean' || typeof ancestor[key] === 'number') safe[key] = ancestor[key] as boolean | number
    }
    return safe
  })
  const pick = (raw: unknown, keys: string[]): Record<string, boolean | number> => {
    const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const safe: Record<string, boolean | number> = {}
    for (const key of keys) if (typeof source[key] === 'boolean' || typeof source[key] === 'number') safe[key] = source[key] as boolean | number
    return safe
  }
  const words = (raw: unknown, allowed: string[]): string[] => Array.isArray(raw) ? raw.filter((word) => allowed.includes(String(word))).map(String) : []
  if (snapshot.attachmentShape && typeof snapshot.attachmentShape === 'object') {
    const shape = snapshot.attachmentShape as Record<string, unknown>
    result.attachmentShape = {
      ...pick(shape, ['textLength', 'labelLength', 'removeControls', 'progress', 'images', 'svgs']),
      typeWords: words(shape.typeWords, ['markdown', 'document', 'file', 'text', 'pdf', '文档', '文件', '文本']),
      cards: Array.isArray(shape.cards) ? shape.cards.slice(0, 5).map((card) =>
        pick(card, ['visible', 'textLength', 'labelLength', 'images', 'svgs', 'progress', 'stemSeen', 'extensionSeen', 'nameSeen'])) : [],
      files: Array.isArray(shape.files) ? shape.files.slice(0, 5).map((file) =>
        pick(file, ['index', 'nameText', 'nameLabel', 'stemText', 'stemLabel', 'extensionText', 'extensionLabel'])) : []
    }
  }
  if (Array.isArray(snapshot.pageAlerts)) result.pageAlerts = snapshot.pageAlerts.slice(0, 6).map((raw) => {
    const alert = raw as Record<string, unknown>
    return { ...pick(alert, ['inComposer', 'textLength']),
      role: ['alert', 'status', 'toast', 'live'].includes(String(alert.role)) ? alert.role : 'live',
      keywords: words(alert.keywords, ['失败', '无法', '不支持', '错误', '过大', '上限', '重试', 'error', 'failed', 'unable', 'unsupported', 'too large', 'limit', 'try again']) }
  })
  if (Array.isArray(snapshot.draftImages)) result.draftImages = snapshot.draftImages.slice(0, 8).map((raw) => {
    const image = raw as Record<string, unknown>
    const safe: Record<string, unknown> = {}
    for (const key of ['depth', 'naturalWidth', 'naturalHeight', 'width', 'height', 'offsetX', 'offsetY', 'visible', 'complete', 'altLength']) {
      if (typeof image[key] === 'boolean' || typeof image[key] === 'number') safe[key] = image[key]
    }
    // Scheme and hostname only: never a path or query, which can carry an account id.
    if (typeof image.scheme === 'string' && /^[a-z][a-z0-9+.-]{0,20}$/.test(image.scheme)) safe.scheme = image.scheme
    if (typeof image.host === 'string' && /^[a-z0-9.-]{1,253}$/i.test(image.host)) safe.host = image.host
    if (['', 'nav', 'aside', 'header', 'footer', 'a', 'button', 'role-button'].includes(String(image.landmark))) safe.landmark = image.landmark
    return safe
  })
  if (Array.isArray(snapshot.userAttachmentAncestors)) result.userAttachmentAncestors = snapshot.userAttachmentAncestors.slice(0, 7).map((raw) => {
    const ancestor = raw as Record<string, unknown>
    const safe: Record<string, boolean | number> = {}
    for (const key of ['depth', 'selectedRoot', 'hasOtherMessages', 'hasAssistant', 'hasComposer', 'images', 'filenameMatches']) {
      if (typeof ancestor[key] === 'boolean' || typeof ancestor[key] === 'number') safe[key] = ancestor[key] as boolean | number
    }
    return safe
  })
  if (snapshot.captionDiag && typeof snapshot.captionDiag === 'object') {
    const raw = snapshot.captionDiag as Record<string, unknown>
    const safe: Record<string, boolean | number | string> = {
      ...pick(raw, [
        'rootTextLength', 'rootInnerTextLength', 'userMessageTextLength', 'plainExpectedLength', 'plainTurnLength', 'plainRootLength',
        'mdExpectedLength', 'mdWordExpectedLength', 'wordExpectedLength', 'rawMatchedPrefixLength', 'plainMatchedPrefixLength', 'rootPlainMatchedPrefixLength',
        'mdMatchedPrefixLength', 'mdWordMatchedPrefixLength', 'wordMatchedPrefixLength', 'pCount', 'ulCount', 'olCount', 'liCount', 'codeCount', 'preCount',
        'strongCount', 'emCount', 'blockquoteCount', 'tableCount', 'buttonCount', 'userMessageFound', 'mdFullSeen', 'mdPrefixSeen',
        'mdWordFullSeen', 'mdWordPrefixSeen', 'wordFullSeen',
        'wordPrefixSeen', 'rootHead24Seen', 'rootMid24Seen', 'rootTail24Seen', 'collapseToggleSeen', 'expectedHasBacktick',
        'expectedHasAsterisk', 'expectedHasListMarker', 'expectedHasNewline', 'expectedHasSentinel', 'turnHasSentinel'
      ])
    }
    const charKinds = ['end', 'none', 'backtick', 'tilde', 'asterisk', 'underscore', 'dash', 'plus', 'hash', 'gt', 'lt', 'amp',
      'bracket', 'paren', 'cjk-paren', 'colon', 'pipe', 'bullet', 'backslash', 'quote', 'invisible', 'han', 'alnum', 'other']
    for (const key of ['expectedCharKind', 'actualCharKind', 'expectedNextKind', 'actualNextKind',
      'mdExpectedCharKind', 'mdActualCharKind', 'mdExpectedNextKind', 'mdActualNextKind']) {
      if (charKinds.includes(String(raw[key]))) safe[key] = String(raw[key])
    }
    if (Object.keys(safe).length) result.captionDiag = safe
  }
  if (snapshot.groupedDiag && typeof snapshot.groupedDiag === 'object') {
    const raw = snapshot.groupedDiag as Record<string, unknown>
    const safe: Record<string, boolean | number | string> = {
      ...pick(raw, [
        'priorRowsWalked', 'cardsFound', 'imagesFound', 'previewCardsFound', 'previewImagesFound', 'expectedFiles', 'expectedImages',
        'priorCaptionLength', 'priorChunkCount', 'priorChunkWithIdCount', 'priorNewChunkCount', 'priorCardCount'
      ])
    }
    if (['start', 'non-user', 'hidden', 'has-caption', 'no-new-card', 'limit', 'none'].includes(String(raw.breakReason))) {
      safe.breakReason = String(raw.breakReason)
    }
    if (['user', 'model', 'other', 'none'].includes(String(raw.priorRole))) {
      safe.priorRole = String(raw.priorRole)
    }
    if (Object.keys(safe).length) result.groupedDiag = safe
  }
  return result
}

/** Upload through the page's own file input, then submit exactly once. */
export async function sendPageFiles(
  contents: WebContents,
  platformId: FileReadingPlatform['id'],
  attachments: PreparedAttachment[],
  token: string,
  isCurrent: () => boolean,
  signal: AbortSignal,
  options: {
    caption?: string; allowNewConversation?: boolean; userText?: string; userSkills?: FocusToolSkill[]; group?: boolean
    computerResult?: { path: string; generation: number; commandResult?: boolean }
    projectNotes?: { path: string; epoch: string; generation: number; reviewToken?: string }
    dotResult?: { path: string; epoch: string; generation: number; messageId: string; computer?: boolean; projectNotes?: boolean; reviewToken?: string }
    beforeSubmit?: () => void; background?: boolean; allowPendingConversation?: boolean
    confirmationCurrent?: () => boolean
    conversationIdAtPath?: (path: string) => string | null
    onFailureReason?: (reason: string) => void
  } = {}
): Promise<FileSendOutcome> {
  const debuggerApi = contents.debugger
  let attached = false
  let submitted = false
  let sendClicked = false
  let detached = false
  let confirmDiagnosticsActive = false
  let uploadError = false
  let chooserIntercepted = false
  let chooser: { backendNodeId: number | null; mode: string } | null = null
  const ownerUrl = contents.getURL()
  const platform = options.allowNewConversation ? platformById(platformId) : undefined
  const temporaryHome = platform?.ephemeralChat ? new RegExp(platform.ephemeralChat.pathPattern) : null
  const isTemporaryHome = (url: URL): boolean => !!platform && !!temporaryHome &&
    new URL(platform.homeUrl).origin === url.origin && temporaryHome.test(url.pathname)
  const createsConversation = options.allowNewConversation === true && (isQuestionChatHome(platformId, ownerUrl) ||
    (!!temporaryHome && isTemporaryHome(new URL(ownerUrl))))
  let acceptedConversationId: string | null = null
  let homeBounceSince = 0
  let domEnabled = false
  const HOME_BOUNCE_GRACE_MS = 1_500
  const normalizeAiStudioSave = (value: URL): string => {
    const copy = new URL(value.href)
    copy.searchParams.delete('save')
    return copy.href
  }
  const pageContext = (): { matches: boolean; transitioning: boolean; route: string; sameOrigin: boolean; conversationAccepted: boolean } => {
    const rejected = { matches: false, transitioning: false, route: 'other', sameOrigin: false, conversationAccepted: !!acceptedConversationId }
    if (contents.isDestroyed()) return { ...rejected, route: 'destroyed' }
    const url = contents.getURL()
    const initialSend = sendClicked && createsConversation
    try {
      const before = new URL(ownerUrl), after = new URL(url)
      if (!initialSend) {
        const sameOrigin = after.origin === before.origin
        const samePath = sameOrigin && after.pathname === before.pathname
        // AI Studio briefly appends `?save` while saving a new prompt, then removes it
        // without leaving the conversation. Keep strict URL equality elsewhere.
        const matches = url === ownerUrl || (samePath && (options.projectNotes !== undefined ||
          (platformId === 'aistudio' && normalizeAiStudioSave(before) === normalizeAiStudioSave(after))))
        return { ...rejected, matches, route: matches ? 'owner' : samePath ? 'query-changed' : 'changed', sameOrigin }
      }
      if (after.origin !== before.origin) return rejected
      const savedId = selectionQuestionConversation(platformId, url)?.id ??
        (temporaryHome ? platform?.conversationIdFromPath(after.pathname) : null)
      const temporaryId = platform && isTemporaryHome(after) ? options.conversationIdAtPath?.(after.pathname) ?? null : null
      const conversationId = temporaryId && platform && isEphemeralConversation(platform, temporaryId) ? temporaryId : savedId
      if (conversationId) {
        // Query/hash normalization can follow creation of the new conversation.
        // Pin its identity rather than its first absolute URL, and never borrow
        // the acknowledgement from a different conversation.
        const matches = !acceptedConversationId || acceptedConversationId === conversationId
        if (matches) {
          acceptedConversationId = conversationId
          homeBounceSince = 0
        }
        return { matches, transitioning: false, route: 'conversation', sameOrigin: true, conversationAccepted: true }
      }
      if (isQuestionChatHome(platformId, url) || isTemporaryHome(after)) {
        if (!acceptedConversationId) return { ...rejected, matches: true, route: 'home', sameOrigin: true }
        // A newly created conversation (e.g. Claude /chat/<id> -> /new -> /chat/<id>) can briefly
        // bounce back to the home route before settling on the same chat id. Keep polling within a
        // short grace window, without allowing confirmation while on the home route.
        if (!homeBounceSince) homeBounceSince = Date.now()
        const withinBounceGrace = Date.now() - homeBounceSince < HOME_BOUNCE_GRACE_MS
        return { ...rejected, matches: false, transitioning: withinBounceGrace, route: 'home', sameOrigin: true }
      }
      // A same-origin intermediate route may precede the final conversation.
      // Only read the owned send token while waiting; this route cannot confirm
      // success and does not authorize any upload, text insertion or submission.
      return { ...rejected, transitioning: true, sameOrigin: true }
    } catch { return { ...rejected, route: 'invalid' } }
  }
  const urlMatches = (): boolean => pageContext().matches
  const current = (): boolean => isCurrent() && urlMatches()
  const started = Date.now()
  let stage = 'begin'
  const log = (event: string, details: Record<string, unknown> = {}): void => writeDiagnostic(platformId, token, event, { platformId, stage, elapsedMs: Date.now() - started, ...details })
  const finish = (outcome: FileSendOutcome, reason: string): FileSendOutcome => {
    if (options.computerResult && outcome === 'upload-failed' && !submitted && stage !== 'submit') outcome = 'not-submitted'
    // Automatic screenshots may wait on an idle composer. A changed draft after upload is a
    // blocked delivery, never a reason to start another upload or recapture the desktop.
    if (options.computerResult && (outcome === 'busy' || outcome === 'no-composer') && stage !== 'begin') outcome = 'unknown'
    const details: Record<string, unknown> = { outcome, reason, submitted }
    if (outcome === 'cancelled' && reason === 'context-changed') {
      const context = pageContext()
      details.ownerCurrent = isCurrent()
      details.aborted = signal.aborted
      details.urlMatches = context.matches
      details.route = context.route
      details.sameOrigin = context.sameOrigin
    }
    log('finish', details)
    if (outcome !== 'ok' && outcome !== 'awaiting-conversation') {
      options.onFailureReason?.(reason)
      console.warn(`[files:${platformId}] ${outcome} at ${stage}: ${reason}; log: ${diagnosticLogPaths.get(platformId) ?? 'unavailable'}`)
    }
    return outcome
  }
  log('start', { attachmentCount: attachments.length, attachments: attachments.map(({ mimeType, sizeBytes, textNameAlias }) => ({ mimeType, sizeBytes, textNameAlias: !!textNameAlias })) })
  const pending = new Set<string>()
  let lastCallMethod = ''
  const evalWithTimeout = <T>(script: string, userGesture: boolean, timeoutMs: number, abortable: boolean): Promise<T> => {
    if (contents.isDestroyed()) return Promise.reject(new Error('destroyed'))
    let timer: NodeJS.Timeout | undefined
    let onAbort: (() => void) | undefined
    const race: Promise<T>[] = [
      contents.executeJavaScript(script, userGesture) as Promise<T>,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('page-call-timeout')), timeoutMs)
      })
    ]
    if (abortable) {
      race.push(new Promise<never>((_resolve, reject) => {
        if (signal.aborted) { reject(new Error('cancelled')); return }
        onAbort = () => reject(new Error('cancelled'))
        signal.addEventListener('abort', onAbort, { once: true })
      }))
    }
    return Promise.race(race).finally(() => {
      if (timer) clearTimeout(timer)
      if (onAbort) signal.removeEventListener('abort', onAbort)
    })
  }
  const call = async (method: string, ...args: unknown[]): Promise<unknown> => {
    if (!current() || signal.aborted || contents.isDestroyed()) throw new Error('cancelled')
    lastCallMethod = method
    return evalWithTimeout(`window.__cmdTerminalInterceptor?.${method}(${args.map((arg) => JSON.stringify(arg)).join(',')})`, method === 'openFileChooser', PAGE_CALL_TIMEOUT_MS, true)
  }
  let lastFlattenedSignature = ''
  const command = async (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    let timer: NodeJS.Timeout | undefined
    try {
      log('cdp-start', { method })
      const result = await Promise.race([
        debuggerApi.sendCommand(method, params) as Promise<Record<string, unknown>>,
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('CDP 操作超时')), 5000) })
      ])
      log('cdp-done', { method })
      return result
    } catch (error) {
      log('cdp-error', { method, message: (error as Error)?.message?.slice(0, 200) || 'cdp-error' })
      throw error
    } finally { if (timer) clearTimeout(timer) }
  }
  const onDetach = (): void => { detached = true; log('debugger-detached') }
  const onMessage = (_event: Electron.Event, method: string, params: Record<string, unknown>): void => {
    const id = String(params.requestId ?? '')
    if (method === 'Page.fileChooserOpened' && chooserIntercepted && !chooser) {
      const backendNodeId = typeof params.backendNodeId === 'number' && params.backendNodeId > 0 ? params.backendNodeId : null
      chooser = { backendNodeId, mode: String(params.mode ?? '') }
      log('file-chooser-opened', { multiple: chooser.mode === 'selectMultiple', inputFound: backendNodeId !== null })
    } else if (method === 'Network.requestWillBeSent') {
      const request = params.request as { method?: string; headers?: Record<string, string> } | undefined
      const type = Object.entries(request?.headers ?? {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? ''
      const resumable = platformId === 'gemini' && Object.entries(request?.headers ?? {}).some(([name, value]) => name.toLowerCase() === 'x-goog-upload-protocol' && value.toLowerCase() === 'resumable')
      const uploadCommand = platformId === 'gemini' && Object.entries(request?.headers ?? {}).some(([name, value]) => name.toLowerCase() === 'x-goog-upload-command' && /(?:^|,)\s*(?:start|upload|finalize)\s*(?:,|$)/i.test(value))
      if (request?.method === 'PUT' || (request?.method === 'POST' && (resumable || uploadCommand || /multipart\/form-data|application\/octet-stream|image\//i.test(type)))) {
        pending.add(id)
        log('upload-request', { requestId: id, method: request.method, pending: pending.size })
      }
    } else if (method === 'Network.responseReceived' && pending.has(id)) {
      const response = params.response as { status?: number } | undefined
      if ((response?.status ?? 200) >= 400) uploadError = true
      log('upload-response', { requestId: id, status: response?.status })
    } else if (method === 'Network.loadingFailed' || method === 'Network.loadingFinished') {
      if (pending.has(id)) {
        if (method === 'Network.loadingFailed') uploadError = true
        log('upload-complete', { requestId: id, failed: method === 'Network.loadingFailed', errorText: params.errorText })
      }
      pending.delete(id)
    }
  }
  type ChooserClickDispatch =
    | { ok: true; method: 'cdp' | 'send-input'; ownerFocused?: boolean | null; fallback?: 'cdp-unfocused' }
    | { ok: false; retry?: true; method?: 'cdp' | 'send-input'; verification?: Record<string, unknown> }
  const sanitizeClickVerification = (raw: unknown): Record<string, unknown> | undefined => {
    if (!raw || typeof raw !== 'object') return undefined
    const v = raw as Record<string, unknown>
    const safe: Record<string, unknown> = {}
    if (['missing-file-send', 'missing-target', 'target-detached', 'menu-closed', 'target-scaled', 'invalid-coords', 'hit-mismatch', 'invalid-response'].includes(String(v.reason))) {
      safe.reason = v.reason
    }
    const hitTag = safeDiagToken(v.hitTag)
    if (hitTag) safe.hitTag = hitTag
    for (const key of ['scaleX', 'scaleY']) {
      if (typeof v[key] === 'number' && Number.isFinite(v[key])) safe[key] = Math.round(v[key] * 1000) / 1000
    }
    return Object.keys(safe).length ? safe : undefined
  }
  const verifyClickTarget = async (value: NativeChooserClick): Promise<{ ok: true } | { ok: false; verification?: Record<string, unknown> }> => {
    const raw = await call('verifyChooserClickTarget', token, value.x, value.y)
    if (raw && typeof raw === 'object' && (raw as Record<string, unknown>).ok === true) return { ok: true }
    return {
      ok: false,
      verification: sanitizeClickVerification(raw && typeof raw === 'object' ? raw : { reason: 'invalid-response' })
    }
  }
  const dispatchCdpClick = async (value: NativeChooserClick): Promise<{ ok: true } | { ok: false; retry?: true; verification?: Record<string, unknown> }> => {
    if (!current() || signal.aborted || detached) return { ok: false }
    await command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: value.x, y: value.y })
    const verified = await verifyClickTarget(value)
    if (!verified.ok) return { ok: false, retry: true, verification: verified.verification }
    for (const event of [
      { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 },
      { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 }
    ]) {
      if (!current() || signal.aborted || detached) return { ok: false }
      await command('Input.dispatchMouseEvent', { ...event, x: value.x, y: value.y })
    }
    return { ok: true }
  }
  const dispatchNativeChooserClick = async (value: NativeChooserClick): Promise<ChooserClickDispatch> => {
    if (contents.isDestroyed() || ![value.x, value.y].every((coordinate) => Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 100000)) {
      log('chooser-native-click-blocked', { reason: contents.isDestroyed() ? 'destroyed' : 'invalid-coords', background: !!options.background })
      return { ok: false }
    }
    if (options.background) {
      // Target the background page through its existing debugger session. CDP
      // takes viewport CSS pixels and needs no top-level window activation.
      const res = await dispatchCdpClick(value)
      return res.ok ? { ok: true, method: 'cdp' } : { ...res, method: 'cdp' }
    }
    let ownerFocused: boolean | null = null
    let pageFocused = false
    try {
      ownerFocused = BrowserWindow.fromWebContents(contents)?.isFocused() ?? null
      pageFocused = contents.isFocused()
    } catch (error) {
      log('chooser-native-click-blocked', { reason: 'exception', message: (error as Error)?.message?.slice(0, 120) || 'error', background: false })
      return { ok: false }
    }
    if (ownerFocused === false || !pageFocused) {
      // Avoid stealing OS foreground focus or failing synchronously when Electron
      // has not focused the embedded page; reuse the attached CDP session instead.
      const res = await dispatchCdpClick(value)
      return res.ok
        ? { ok: true, method: 'cdp', ownerFocused, fallback: 'cdp-unfocused' }
        : { ...res, method: 'cdp' }
    }
    const zoom = contents.getZoomFactor()
    if (!Number.isFinite(zoom) || zoom <= 0 || value.x * zoom > 100000 || value.y * zoom > 100000) {
      log('chooser-native-click-blocked', { reason: 'invalid-zoom', background: false })
      return { ok: false }
    }
    const position = { x: Math.round(value.x * zoom), y: Math.round(value.y * zoom) }
    try {
      contents.sendInputEvent({ type: 'mouseMove', ...position })
    } catch (error) {
      log('chooser-native-click-blocked', { reason: 'exception', message: (error as Error)?.message?.slice(0, 120) || 'error', background: false })
      return { ok: false }
    }
    const verified = await verifyClickTarget(value)
    if (!verified.ok) return { ok: false, retry: true, method: 'send-input', verification: verified.verification }
    if (!current() || signal.aborted || contents.isDestroyed()) return { ok: false }
    try {
      contents.sendInputEvent({ type: 'mouseDown', ...position, button: 'left', clickCount: 1 })
      contents.sendInputEvent({ type: 'mouseUp', ...position, button: 'left', clickCount: 1 })
      return { ok: true, method: 'send-input', ownerFocused }
    } catch (error) {
      log('chooser-native-click-blocked', { reason: 'exception', message: (error as Error)?.message?.slice(0, 120) || 'error', background: false })
      return { ok: false }
    }
  }
  const flattenedChooserInput = async (): Promise<{
    backendNodeId: number | null; nodeId: number | null; selectedIndex: number; parentTag?: string; parentDataTestId?: string; ancestors?: string[]
  } | null> => {
    try {
      if (!domEnabled) {
        await command('DOM.enable')
        domEnabled = true
      }
      const flattened = await command('DOM.getFlattenedDocument', { depth: -1, pierce: true })
      const nodes = Array.isArray(flattened.nodes) ? flattened.nodes as Array<Record<string, unknown>> : []
      const nodeById = new Map<number, Record<string, unknown>>()
      for (const node of nodes) {
        if (typeof node.nodeId === 'number') nodeById.set(node.nodeId, node)
      }
      const attrsOf = (node: Record<string, unknown>): Map<string, string> => {
        const attrs = Array.isArray(node.attributes) ? node.attributes as unknown[] : []
        const values = new Map<string, string>()
        for (let index = 0; index + 1 < attrs.length; index += 2) values.set(String(attrs[index]).toLowerCase(), String(attrs[index + 1]))
        return values
      }
      const parentChainOf = (node: Record<string, unknown>): { parentTag?: string; parentDataTestId?: string; ancestors: string[] } => {
        const ancestors: string[] = []
        let parentTag: string | undefined
        let parentDataTestId: string | undefined
        let parentId = typeof node.parentId === 'number' ? node.parentId : null
        for (let depth = 0; parentId !== null && depth < 4; depth++) {
          const parent = nodeById.get(parentId)
          if (!parent) break
          const tag = safeDiagToken(String(parent.nodeName ?? '').toLowerCase())
          if (tag) {
            ancestors.push(tag)
            if (depth === 0) {
              parentTag = tag
              const parentAttrs = attrsOf(parent)
              parentDataTestId = safeDiagToken(parentAttrs.get('data-test-id') ?? parentAttrs.get('data-testid'))
            }
          }
          parentId = typeof parent.parentId === 'number' ? parent.parentId : null
        }
        return { ...(parentTag ? { parentTag } : {}), ...(parentDataTestId ? { parentDataTestId } : {}), ancestors }
      }
      let fileInputIndex = 0
      const parsedInputs = nodes.flatMap((node) => {
        if (String(node.nodeName ?? '').toUpperCase() !== 'INPUT') return []
        const values = attrsOf(node)
        if (values.get('type')?.toLowerCase() !== 'file') return []
        const index = fileInputIndex++
        const disabled = values.has('disabled')
        const multiple = values.has('multiple')
        const lineage = parentChainOf(node)
        return [{ node, index, disabled, multiple, accept: String(values.get('accept') ?? '').slice(0, 100),
          compatible: !disabled && (attachments.length === 1 || multiple), ...lineage }]
      })
      const selected = parsedInputs.filter((item) => item.compatible).at(-1)
      const probe = {
        totalNodes: nodes.length, allFileInputs: parsedInputs.length,
        compatibleFileInputs: parsedInputs.filter((item) => item.compatible).length,
        ...(selected ? { selectedIndex: selected.index } : {}),
        inputs: parsedInputs.slice(0, 6).map(({ index, accept, multiple, disabled, compatible, parentTag, parentDataTestId, ancestors }) => ({
          index, accept, multiple, disabled, compatible,
          ...(parentTag ? { parentTag } : {}),
          ...(parentDataTestId ? { parentDataTestId } : {}),
          ...(ancestors.length ? { ancestors } : {})
        }))
      }
      const probeSignature = JSON.stringify(probe)
      if (probeSignature !== lastFlattenedSignature) { lastFlattenedSignature = probeSignature; log('flattened-input-probe', probe) }
      if (!selected) return null
      const candidate = selected.node
      return {
        backendNodeId: typeof candidate.backendNodeId === 'number' && candidate.backendNodeId > 0 ? candidate.backendNodeId : null,
        nodeId: typeof candidate.nodeId === 'number' && candidate.nodeId > 0 ? candidate.nodeId : null,
        selectedIndex: selected.index,
        ...(selected.parentTag ? { parentTag: selected.parentTag } : {}),
        ...(selected.parentDataTestId ? { parentDataTestId: selected.parentDataTestId } : {}),
        ...(selected.ancestors.length ? { ancestors: selected.ancestors } : {})
      }
    } catch { /* Fall through to the explicit timeout reason below. */ }
    return null
  }
  const setChooserFiles = async (selected: { backendNodeId: number | null; mode: string }): Promise<boolean> => {
    const files = attachments.map((file) => file.path)
    if (selected.backendNodeId !== null) {
      await command('DOM.setFileInputFiles', { backendNodeId: selected.backendNodeId, files })
      return true
    }
    // Chromium normally supplies backendNodeId with Page.fileChooserOpened. Some
    // transient Gemini inputs have emitted the event without it, so recover the
    // live input from the flattened DOM before giving up.
    const candidate = await flattenedChooserInput()
    if (candidate?.backendNodeId !== null && candidate?.backendNodeId !== undefined) {
      await command('DOM.setFileInputFiles', { backendNodeId: candidate.backendNodeId, files })
      return true
    }
    if (candidate?.nodeId !== null && candidate?.nodeId !== undefined) {
      await command('DOM.setFileInputFiles', { nodeId: candidate.nodeId, files })
      return true
    }
    return false
  }
  try {
    if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
    if (!attachments.length) return finish('upload-failed', 'no-attachments')
    if (attachments.length && debuggerApi.isAttached()) return finish('upload-failed', 'debugger-already-attached')
    const fileInfo = attachments.map(({ fileName, mimeType, sizeBytes }) => ({ fileName, mimeType, sizeBytes }))
    const beginUpload = async (): Promise<unknown> => options.dotResult
      ? call('beginDotFileSend', token, fileInfo, options.dotResult)
      : options.projectNotes ? call('beginProjectNotesSend', token, fileInfo, options.projectNotes)
      : options.computerResult
        ? call('beginComputerFileSend', token, fileInfo, options.computerResult)
        : options.userText !== undefined
          ? call('beginFocusFileSend', token, fileInfo, options.userText, new URL(ownerUrl).pathname, options.userSkills ?? [], options.group === true)
          : call('beginFileSend', token, fileInfo)
    let begin = await beginUpload()
    if (begin === 'attachment-approval-pending') {
      const approvalDeadline = Date.now() + 2500
      while (begin === 'attachment-approval-pending' && Date.now() < approvalDeadline) {
        if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
        await pause(200)
        if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
        begin = await beginUpload()
      }
      if (begin === 'attachment-approval-pending') begin = 'attachment-approval-required'
    }
    if (begin === 'no-file-input') {
      const inputDeadline = Date.now() + FILE_INPUT_WAIT_TIMEOUT_MS
      let beginAttempts = 1
      let lastBeginDiag = ''
      while (begin === 'no-file-input' && Date.now() < inputDeadline) {
        if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
        let diag: Record<string, unknown> | undefined
        try {
          diag = diagnosticSnapshot(await call('attachmentDiagnostics', fileInfo))
        } catch {
          if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
        }
        const inputCount = Array.isArray(diag?.fileInputs) ? diag.fileInputs.length : null
        const signature = JSON.stringify({ inputCount, composerFound: diag?.composerFound ?? null, rootFound: diag?.rootFound ?? null })
        if (beginAttempts === 1 || signature !== lastBeginDiag) {
          lastBeginDiag = signature
          log('begin-retry', {
            reason: begin,
            attempt: beginAttempts,
            ...(inputCount !== null ? { inputCount } : {}),
            ...(diag?.composerFound !== undefined ? { composerFound: diag.composerFound } : {}),
            ...(diag?.rootFound !== undefined ? { rootFound: diag.rootFound } : {})
          })
        }
        await pause(Math.min(FILE_INPUT_RETRY_INTERVAL_MS, Math.max(0, inputDeadline - Date.now())))
        if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
        beginAttempts += 1
        begin = await beginUpload()
      }
      if (begin === 'ok' || begin === 'resume') log('begin-recovered', { attempts: beginAttempts, result: begin })
    }
    log('begin-result', { result: begin ?? 'missing-handler' })
    if (begin !== 'ok' && begin !== 'resume') {
      let reason = typeof begin === 'string' ? begin : 'missing-handler'
      let diag: Record<string, unknown> | undefined
      try {
        diag = diagnosticSnapshot(await call('attachmentDiagnostics', attachments.map(({ fileName, mimeType, sizeBytes }) => ({ fileName, mimeType, sizeBytes }))))
        log('page-diagnostics', diag)
      } catch { log('page-diagnostics-unavailable') }
      if (begin === 'page-loading') return finish('busy', 'page-loading')
      if (begin === 'busy' && diag?.composerFound === false) {
        return finish('no-composer', 'no-composer')
      }
      if (begin === 'busy' && (Number(diag?.cards) > 0 || Number(diag?.images) > 0 || Number(diag?.inputFiles) > 0)) {
        reason = 'draft-attachment-present'
      } else if (begin === 'busy' && diag?.draftEmpty === false) {
        reason = 'text-draft'
      } else if (begin === 'busy' && diag?.stopFound === true) {
        reason = 'model-generating'
      } else if (begin === 'busy' && typeof diag?.lastBlockReason === 'string' && diag.lastBlockReason) {
        reason = diag.lastBlockReason
      }
      return finish(begin === 'cancelled' || begin === 'busy' || begin === 'no-composer' || begin === 'insert-failed' || begin === 'unsupported-file-type' ||
        begin === 'attachment-approval-required' ? begin : 'upload-failed', reason)
    }
    if (attachments.length) {
      stage = 'debugger-attach'
      // Do not detach someone else's debugger or borrow their Network listeners.
      if (debuggerApi.isAttached()) return finish('upload-failed', 'debugger-already-attached')
      debuggerApi.attach('1.3')
      attached = true
      debuggerApi.on('detach', onDetach)
      debuggerApi.on('message', onMessage)
      await command('Network.enable')
    }
    if (attachments.length && begin === 'ok') {
      stage = 'file-input'
      if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
      if (platformId === 'gemini') {
        stage = 'file-chooser'
        await command('Page.enable')
        chooserIntercepted = true
        await command('Page.setInterceptFileChooserDialog', { enabled: true })
        const chooserStartedAt = Date.now()
        const chooserDeadline = chooserStartedAt + 8000
        let entryActivated = false
        let lastNativeClickAt = 0
        let lastNativeClickKind = ''
        let lastInputProbeAt = 0
        let chooserClickAttempts = 0
        let targetShiftRetries = 0
        let lastEntryState = ''
        let chooserProgressAttempt = -1
        let lastChooserProgressAt = 0
        let lastChooserProgressSignature = ''
        while (!chooser && Date.now() < chooserDeadline) {
          if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
          if (detached) return finish('upload-failed', 'debugger-detached')
          if (!entryActivated && chooserClickAttempts < 4) {
            const result = await call('openFileChooser', token)
            const nativeClick = result && typeof result === 'object' &&
              ['activated', 'waiting'].includes(String((result as Record<string, unknown>).status)) &&
              typeof (result as Record<string, unknown>).kind === 'string' &&
              typeof (result as Record<string, unknown>).x === 'number' && typeof (result as Record<string, unknown>).y === 'number'
              ? result as NativeChooserClick : null
            const entryState = nativeClick ? nativeClick.status : result === true ? 'activated' : result === 'waiting' ? 'waiting' : result === 'busy' ? 'busy' : 'blocked'
            if (entryState !== lastEntryState) { log('chooser-entry-state', { state: entryState }); lastEntryState = entryState }
            if (result !== true && result !== 'waiting') {
              if (nativeClick) {
                const click = await dispatchNativeChooserClick(nativeClick)
                if (!click.ok) {
                  if (click.retry && targetShiftRetries < 4) {
                    targetShiftRetries += 1
                    log('chooser-click-aborted', {
                      kind: nativeClick.kind, attempt: targetShiftRetries,
                      x: Math.round(nativeClick.x), y: Math.round(nativeClick.y),
                      background: !!options.background,
                      ...(click.method ? { method: click.method } : {}),
                      ...(click.verification ? { verification: click.verification } : {})
                    })
                    try { await call('resetFileChooserAttempt', token) } catch { /* next poll retries safely */ }
                    entryActivated = false
                    lastNativeClickAt = 0
                    lastNativeClickKind = ''
                    await pause(50)
                    continue
                  }
                  try { log('chooser-diagnostics', diagnosticSnapshot(await call('fileChooserDiagnostics', token))) } catch { log('chooser-diagnostics-unavailable') }
                  return finish('upload-failed', 'native-click-dispatch-failed')
                }
                chooserClickAttempts += 1
                lastNativeClickAt = Date.now()
                lastNativeClickKind = nativeClick.kind
                const target = safeClickTarget(nativeClick.target)
                const measured = safeClickMeasured(nativeClick.measured)
                log('chooser-native-click', {
                  kind: nativeClick.kind, attempt: chooserClickAttempts,
                  x: Math.round(nativeClick.x), y: Math.round(nativeClick.y),
                  background: !!options.background,
                  method: click.method,
                  ...(click.ownerFocused !== undefined ? { ownerFocused: click.ownerFocused } : {}),
                  ...(click.fallback ? { fallback: click.fallback } : {}),
                  ...(target ? { target } : {}), ...(measured ? { measured } : {})
                })
                if (nativeClick.status === 'activated') {
                  entryActivated = true
                }
              } else if (result === 'busy') {
                try { log('chooser-diagnostics', diagnosticSnapshot(await call('fileChooserDiagnostics', token))) } catch { log('chooser-diagnostics-unavailable') }
                return finish('busy', 'draft-attachment-present')
              } else {
                try { log('chooser-diagnostics', diagnosticSnapshot(await call('fileChooserDiagnostics', token))) } catch { log('chooser-diagnostics-unavailable') }
                return finish('upload-failed', 'local-upload-entry-blocked')
              }
            }
            if (result === true) {
              entryActivated = true
            }
          }
          if (chooser) break
          if (lastNativeClickAt && (lastNativeClickKind === 'caption' || lastNativeClickKind === 'native') &&
              Date.now() - lastNativeClickAt >= 250 && Date.now() - lastInputProbeAt >= 250) {
            lastInputProbeAt = Date.now()
            if (await call('hasExternalPicker') === true) {
              try { log('chooser-diagnostics', diagnosticSnapshot(await call('fileChooserDiagnostics', token))) } catch { log('chooser-diagnostics-unavailable') }
              return finish('upload-failed', 'external-picker-open')
            }
            const input = await flattenedChooserInput()
            if (input) {
              chooser = { backendNodeId: input.backendNodeId, mode: 'selectMultiple' }
              log('file-chooser-dom-fallback', {
                inputFound: true, backendNodeId: input.backendNodeId !== null, nodeId: input.nodeId !== null,
                selectedIndex: input.selectedIndex,
                ...(input.parentTag ? { parentTag: input.parentTag } : {}),
                ...(input.parentDataTestId ? { parentDataTestId: input.parentDataTestId } : {}),
                ...(input.ancestors?.length ? { ancestors: input.ancestors } : {})
              })
              break
            }
          }
          if (chooser) break
          const now = Date.now()
          const postClickReady = lastNativeClickAt > 0 && now - lastNativeClickAt >= 400 && chooserProgressAttempt !== chooserClickAttempts
          const periodicReady = now - chooserStartedAt >= 500 && (!lastChooserProgressAt || now - lastChooserProgressAt >= 2500)
          if (postClickReady || periodicReady) {
            chooserProgressAttempt = chooserClickAttempts
            lastChooserProgressAt = now
            try {
              const progress = diagnosticSnapshot(await call('fileChooserDiagnostics', token))
              const progressSignature = JSON.stringify(progress)
              if (progressSignature !== lastChooserProgressSignature) {
                lastChooserProgressSignature = progressSignature
                log('chooser-progress', progress)
              }
            } catch { log('chooser-progress-unavailable') }
          }
          if (lastNativeClickAt && Date.now() - lastNativeClickAt >= 900) {
            try {
              const reset = await call('resetFileChooserAttempt', token)
              log('chooser-retry', { reset: reset === true, attempt: chooserClickAttempts })
            } catch { log('chooser-retry-unavailable', { attempt: chooserClickAttempts }) }
            entryActivated = false
            lastNativeClickAt = 0
            lastNativeClickKind = ''
          }
          await pause(50)
        }
        // The browser reports the transient input directly, even if it has no
        // selector/id and the website closes the menu immediately afterwards.
        const selectedChooser = chooser as { backendNodeId: number | null; mode: string } | null
        if (!selectedChooser) {
          try { log('chooser-diagnostics', diagnosticSnapshot(await call('fileChooserDiagnostics', token))) } catch { log('chooser-diagnostics-unavailable') }
          return finish('upload-failed', entryActivated || chooserClickAttempts > 0 ? 'file-chooser-timeout' : 'local-upload-entry-missing')
        }
        if (attachments.length > 1 && selectedChooser.mode && selectedChooser.mode !== 'selectMultiple') return finish('upload-failed', 'file-chooser-not-multiple')
        if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
        stage = 'file-selection'
        if (!await setChooserFiles(selectedChooser)) return finish('upload-failed', 'file-chooser-input-missing')
        await command('Page.setInterceptFileChooserDialog', { enabled: false })
        chooserIntercepted = false
      } else {
        const inputDeadline = Date.now() + FILE_INPUT_WAIT_TIMEOUT_MS
        let refreshAttempts = 0
        let nodeLookupAttempts = 0
        let lastFailure: 'file-input-refresh-failed' | 'file-input-node-missing' = 'file-input-refresh-failed'
        let lastRefreshReason = ''
        let lastRefreshDiag: Record<string, unknown> | null = null
        let lastRetrySignature = ''
        let inputNodeId: number | null = null
        const logFileInputDiagnostics = async (refreshDiag: Record<string, unknown> | null): Promise<void> => {
          try {
            const pageDiag = diagnosticSnapshot(await call('attachmentDiagnostics', fileInfo))
            log('page-diagnostics-file-input', {
              ...pageDiag,
              ...(refreshDiag ? { refresh: refreshDiag } : {}),
              refreshAttempts,
              nodeLookupAttempts,
              pageContext: pageContext()
            })
          } catch {
            if (!current() || signal.aborted) return
            log('page-diagnostics-unavailable', {
              reason: lastFailure,
              ...(lastRefreshReason ? { refreshReason: lastRefreshReason } : {}),
              refreshAttempts,
              nodeLookupAttempts,
              pageContext: pageContext()
            })
          }
        }
        while (true) {
          if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
          if (detached) return finish('upload-failed', 'debugger-detached')
          refreshAttempts += 1
          const refreshed = await call('refreshFileInput', token)
          if (refreshed === true) {
            nodeLookupAttempts += 1
            const document = await command('DOM.getDocument', { depth: 0 })
            const root = document.root as { nodeId: number }
            const input = await command('DOM.querySelector', { nodeId: root.nodeId, selector: `input[data-codex-file-input="${token}"]` })
            if (typeof input.nodeId === 'number' && input.nodeId > 0) {
              inputNodeId = input.nodeId
              break
            }
            lastFailure = 'file-input-node-missing'
            lastRefreshReason = 'node-missing'
            lastRefreshDiag = null
          } else {
            lastFailure = 'file-input-refresh-failed'
            let refreshDiag: Record<string, unknown> | null = null
            try {
              const raw = await call('fileInputRefreshDiagnostics', token)
              if (raw && typeof raw === 'object') refreshDiag = diagnosticSnapshot(raw)
            } catch {
              if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
            }
            lastRefreshDiag = refreshDiag
            lastRefreshReason = typeof refreshDiag?.reason === 'string' ? refreshDiag.reason : ''
            if (lastRefreshReason === 'composer-not-empty') {
              await logFileInputDiagnostics(refreshDiag)
              if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
              return finish('busy', 'text-draft')
            }
            if (['missing-file-send', 'token-mismatch', 'already-selected', 'file-send-edited'].includes(lastRefreshReason)) {
              await logFileInputDiagnostics(refreshDiag)
              if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
              return finish('upload-failed', 'file-input-refresh-failed')
            }
          }
          if (Date.now() >= inputDeadline) {
            await logFileInputDiagnostics(lastRefreshDiag)
            if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
            if (lastRefreshReason === 'input-incompatible') return finish('unsupported-file-type', 'unsupported-file-type')
            return finish('upload-failed', lastFailure)
          }
          const retrySignature = JSON.stringify({
            failure: lastFailure,
            reason: lastRefreshReason || 'unknown',
            inputCount: lastRefreshDiag?.inputCount ?? null,
            nearbyInputCount: lastRefreshDiag?.nearbyInputCount ?? null,
            eligibleInputCount: lastRefreshDiag?.eligibleInputCount ?? null,
            composerFound: lastRefreshDiag?.composerFound ?? null,
            rootFound: lastRefreshDiag?.rootFound ?? null
          })
          if (refreshAttempts === 1 || retrySignature !== lastRetrySignature) {
            lastRetrySignature = retrySignature
            log('file-input-retry', {
              reason: lastFailure,
              ...(lastRefreshReason ? { refreshReason: lastRefreshReason } : {}),
              attempt: refreshAttempts,
              nodeLookupAttempts,
              ...(lastRefreshDiag ? {
                inputCount: lastRefreshDiag.inputCount,
                nearbyInputCount: lastRefreshDiag.nearbyInputCount,
                eligibleInputCount: lastRefreshDiag.eligibleInputCount,
                composerFound: lastRefreshDiag.composerFound,
                rootFound: lastRefreshDiag.rootFound,
                previousInputConnected: lastRefreshDiag.previousInputConnected
              } : {})
            })
          }
          await pause(Math.min(FILE_INPUT_RETRY_INTERVAL_MS, Math.max(0, inputDeadline - Date.now())))
        }
        if (refreshAttempts > 1 || nodeLookupAttempts > 1) {
          log('file-input-recovered', { refreshAttempts, nodeLookupAttempts, ...(lastRefreshReason ? { lastRefreshReason } : {}) })
        }
        if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
        stage = 'file-selection'
        await command('DOM.setFileInputFiles', { nodeId: inputNodeId, files: attachments.map((file) => file.path) })
      }
      await call('fileSelectionApplied', token)
      log('files-selected', { count: attachments.length })
    }
    stage = 'upload-wait'
    const deadline = Date.now() + (attachments.length ? ATTACHMENT_UPLOAD_WAIT_TIMEOUT_MS : 10000)
    let ready = false
    let readySince = 0
    let previousSnapshot = ''
    let lastSnapshotAt = 0
    let lastPageDiagnosticsAt = 0
    const baselinesLogged = new Set<string>()
    while (Date.now() < deadline) {
      if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
      if (detached || uploadError) return finish('upload-failed', detached ? 'debugger-detached' : 'upload-network-error')
      const snapshot = await call('fileSendStatus', token) as { status?: string; namesSeen?: boolean }
      const diagnostics = { ...diagnosticSnapshot(snapshot), pendingRequests: pending.size }
      const signature = JSON.stringify(diagnostics)
      if (signature !== previousSnapshot || Date.now() - lastSnapshotAt >= 10000) {
        log('upload-state', diagnostics)
        previousSnapshot = signature
        lastSnapshotAt = Date.now()
      }
      if (snapshot?.status === 'uploading' && snapshot.namesSeen === false && (!lastPageDiagnosticsAt || Date.now() - lastPageDiagnosticsAt >= 10000)) {
        try { log('page-diagnostics', diagnosticSnapshot(await call('attachmentDiagnostics'))) } catch { log('page-diagnostics-unavailable') }
        lastPageDiagnosticsAt = Date.now()
      }
      // Baselines for the stall above: the form while the name is still shown, and once the page reports ready.
      const baseline = snapshot?.status === 'ready' ? 'ready' : snapshot?.namesSeen === true ? 'named' : ''
      if (baseline && !baselinesLogged.has(baseline)) {
        baselinesLogged.add(baseline)
        try { log('page-diagnostics-' + baseline, diagnosticSnapshot(await call('attachmentDiagnostics'))) } catch { log('page-diagnostics-unavailable') }
      }
      if (snapshot?.status === 'busy') return finish('busy', 'draft-changed')
      if (snapshot?.status === 'attachment-approval-required') return finish('attachment-approval-required', snapshot.status)
      if (snapshot?.status === 'stale' || snapshot?.status === 'no-composer' || snapshot?.status === 'upload-failed') {
        try {
          log('page-diagnostics-' + snapshot.status, {
            ...diagnosticSnapshot(await call('attachmentDiagnostics')),
            pageContext: pageContext(),
            pendingRequests: pending.size
          })
        } catch {
          log('page-diagnostics-unavailable', { reason: snapshot.status, pageContext: pageContext(), pendingRequests: pending.size })
        }
        return finish('upload-failed', snapshot.status)
      }
      if (snapshot?.status === 'ready' && pending.size === 0) {
        readySince ||= Date.now()
        if (Date.now() - readySince >= 1000) { ready = true; break }
      } else readySince = 0
      await pause(250)
    }
    if (!ready) return finish('upload-failed', 'upload-ready-timeout')
    if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
    // Even an attachment-only result may need the conversation's due full prompt.
    {
      stage = 'caption'
      const prepared = options.userText !== undefined
        ? await call('prepareFocusFileSendCaption', token)
        : await call('prepareFileSendCaption', token, options.caption ?? '')
      if (prepared !== true) {
        const status = await call('fileSendStatus', token) as { status?: string }
        if (status?.status === 'attachment-approval-required') return finish('attachment-approval-required', status.status)
        return finish('busy', 'caption-not-prepared')
      }
      const captionDeadline = Date.now() + 5000
      let ready = false
      while (Date.now() < captionDeadline) {
        if (!current() || signal.aborted) return finish('cancelled', 'context-changed')
        const status = await call('fileSendStatus', token) as { status?: string; error?: boolean }
        if (status?.status === 'ready') { ready = true; break }
        if (status?.status === 'attachment-approval-required') return finish('attachment-approval-required', status.status)
        if (status?.status !== 'uploading') {
          let details: unknown = null
          try { details = await call('fileSendCaptionDiagnostics', token) } catch (error) { details = { unavailable: (error as Error).message } }
          log('caption-check', { status: status?.status ?? null, snapshotError: status?.error ?? null, details })
          return finish('busy', 'caption-draft-changed')
        }
        await pause(100)
      }
      if (!ready) return finish('upload-failed', 'caption-ready-timeout')
    }
    stage = 'submit'
    // Durable workflows must record the ambiguous-send boundary before any click.
    options.beforeSubmit?.()
    // From this point, a context loss is ambiguous; never automatically click again.
    submitted = true
    const clicked = await call('submitFileSend', token)
    log('submit-result', { clicked: clicked === true })
    if (clicked !== true) { submitted = false; return finish('upload-failed', 'submit-not-confirmed') }
    sendClicked = true
    stage = 'confirm'
    confirmDiagnosticsActive = true
    // Creating a new chat with attachments can take >20 s (e.g. a ~5.7 s POST upload followed by
    // slow SPA navigation before the user turn mounts), so keep a 40 s confirmation window.
    const confirmDeadline = Date.now() + 40000
    let previousConfirmation = ''
    let previousNavigation = ''
    let lastConfirmDiagnosticsAt = 0
    let confirmDiagnosticsInFlight = false
    const captureConfirmationDiagnostics = async (): Promise<void> => {
      try {
        const snapshot = await evalWithTimeout<unknown>(
          'window.__cmdTerminalInterceptor?.attachmentDiagnostics()', false, CONFIRM_CALL_TIMEOUT_MS, true
        )
        if (confirmDiagnosticsActive && !detached && !signal.aborted) log('confirmation-diagnostics', diagnosticSnapshot(snapshot))
      } catch {
        if (confirmDiagnosticsActive && !detached && !signal.aborted) log('confirmation-diagnostics-unavailable')
      } finally {
        confirmDiagnosticsInFlight = false
      }
    }
    while (Date.now() < confirmDeadline) {
      const context = pageContext()
      const navigation = JSON.stringify(context)
      if (navigation !== previousNavigation) { log('confirm-navigation', context); previousNavigation = navigation }
      if ((!context.matches && !context.transitioning) || detached) return finish('unknown', 'page-changed-after-submit')
      // A fast next action can supersede this run; still read the acknowledgement.
      lastCallMethod = 'fileSendStatus'
      let snapshot: { status?: string; filesPending?: boolean }
      try {
        snapshot = await evalWithTimeout<{ status?: string; filesPending?: boolean }>(
          `window.__cmdTerminalInterceptor?.fileSendStatus(${JSON.stringify(token)})`,
          false,
          CONFIRM_CALL_TIMEOUT_MS,
          false
        )
      } catch (error) {
        if ((error as Error)?.message === 'page-call-timeout') {
          log('confirm-read-timeout', { method: lastCallMethod })
          if (!(options.confirmationCurrent ?? isCurrent)() || signal.aborted) return finish('unknown', 'context-changed-after-submit')
          await pause(150)
          continue
        }
        throw error
      }
      const diagnostics = diagnosticSnapshot(snapshot)
      const signature = JSON.stringify(diagnostics)
      if (signature !== previousConfirmation) { log('confirm-state', diagnostics); previousConfirmation = signature }
      // Recheck after the page call, which can itself race with SPA navigation.
      const afterRead = pageContext()
      if ((!afterRead.matches && !afterRead.transitioning) || detached) return finish('unknown', 'page-changed-after-submit')
      // The first user row can appear on the home page before its chat URL exists.
      if (afterRead.matches && snapshot?.status === 'sent') {
        if (!createsConversation || afterRead.conversationAccepted) {
          return finish('ok', snapshot.filesPending === true ? 'message-confirmed-attachment-preview-pending' : 'message-confirmed')
        }
        if (options.allowPendingConversation && afterRead.route === 'home') {
          return finish('awaiting-conversation', 'message-confirmed-awaiting-conversation')
        }
      }
      if (!(options.confirmationCurrent ?? isCurrent)() || signal.aborted) return finish('unknown', 'context-changed-after-submit')
      if (afterRead.matches && diagnostics.newTurnSeen === true && diagnostics.turnFilesSeen === false &&
          !confirmDiagnosticsInFlight && (!lastConfirmDiagnosticsAt || Date.now() - lastConfirmDiagnosticsAt >= 3000)) {
        lastConfirmDiagnosticsAt = Date.now()
        confirmDiagnosticsInFlight = true
        void captureConfirmationDiagnostics()
      }
      await pause(150)
    }
    return finish('unknown', 'message-confirm-timeout')
  } catch (error) {
    const message = (error as Error)?.message?.slice(0, 500) || ''
    if (message === 'page-call-timeout') {
      log('page-call-timeout', { method: lastCallMethod, submitted })
      if (submitted) return finish('unknown', 'page-call-timeout')
      if (signal.aborted || !current()) return finish('cancelled', 'context-changed')
      return finish(stage === 'begin' ? 'busy' : 'upload-failed', stage === 'begin' ? 'page-unresponsive' : 'page-call-timeout')
    }
    log('exception', { message })
    return finish(submitted ? 'unknown' : signal.aborted || !current() ? 'cancelled' : 'upload-failed', 'exception')
  } finally {
    confirmDiagnosticsActive = false
    if (!contents.isDestroyed()) {
      try {
        const released = await evalWithTimeout<unknown>(`window.__cmdTerminalInterceptor?.releaseFileSend(${JSON.stringify(token)})`, false, RELEASE_CALL_TIMEOUT_MS, false)
        log('release-result', { released: released === true, submitted })
      } catch { log('release-unavailable') }
    }
    if (attached) {
      if (chooserIntercepted && !detached && !contents.isDestroyed()) {
        try { await command('Page.setInterceptFileChooserDialog', { enabled: false }) } catch { /* detach also releases interception */ }
      }
      debuggerApi.removeListener('message', onMessage)
      debuggerApi.removeListener('detach', onDetach)
      try { if (!detached && debuggerApi.isAttached()) debuggerApi.detach() } catch { /* destroyed contents */ }
    }
  }
}
