export const COMPOSER_TEXT_MAX = 20_000
/** Above this length, bypass document.execCommand('insertText') to avoid Blink editing freezes. */
export const COMPOSER_EXEC_INSERT_MAX = 4_000

/**
 * Linear-time removal of leading and trailing blank lines (spaces/tabs + newline).
 * Preserves inner blank lines, the first non-blank line's indentation, and trailing spaces
 * on the last non-blank line without catastrophic regex backtracking.
 */
export function trimPastedLines(text: string): string {
  if (!text) return ''
  let start = 0
  const len = text.length
  while (start < len) {
    let i = start
    while (i < len && (text.charCodeAt(i) === 32 || text.charCodeAt(i) === 9)) i++
    if (i < len && text.charCodeAt(i) === 13) i++
    if (i < len && text.charCodeAt(i) === 10) {
      start = i + 1
      continue
    }
    break
  }

  let end = len
  while (end > start) {
    let i = end - 1
    while (i >= start && (text.charCodeAt(i) === 32 || text.charCodeAt(i) === 9)) i--
    if (i >= start && text.charCodeAt(i) === 10) {
      if (i > start && text.charCodeAt(i - 1) === 13) i--
      end = i
      continue
    }
    break
  }

  return start === 0 && end === len ? text : text.slice(start, end)
}

function sliceSafely(text: string, maxUnits: number): string {
  if (maxUnits <= 0 || !text) return ''
  if (text.length <= maxUnits) return text
  const end = maxUnits
  const code = text.charCodeAt(end - 1)
  // Avoid leaving an unpaired high surrogate at the cut boundary.
  return code >= 0xd800 && code <= 0xdbff ? text.slice(0, end - 1) : text.slice(0, end)
}

export function nextPastedTextFilename(existingNames: Iterable<string>): string {
  const taken = new Set<string>()
  for (const name of existingNames) taken.add(name.toLowerCase())
  if (!taken.has('pasted-text.txt')) return 'pasted-text.txt'
  for (let index = 2; index < 1000; index++) {
    const candidate = `pasted-text-${index}.txt`
    if (!taken.has(candidate)) return candidate
  }
  return `pasted-text-${Date.now()}.txt`
}

export interface LargeTextPasteOptions {
  currentValue: string
  selectionStart: number
  selectionEnd: number
  pastedText: string
  maxLength: number
  canAttachFile: boolean
  attachUnavailableReason?: string
  remainingFileSlots: number
  remainingFileBytes: number
  maxFileBytes: number
  existingFileNames: Iterable<string>
}

export type LargeTextPastePlan =
  | { kind: 'insert'; text: string; notice: '' }
  | { kind: 'attach'; text: string; fileName: string; byteLength: number; notice: string }
  | { kind: 'truncate'; text: string; notice: string }

export function planLargeTextPaste(options: LargeTextPasteOptions): LargeTextPastePlan {
  const {
    currentValue,
    pastedText,
    maxLength,
    canAttachFile,
    attachUnavailableReason,
    remainingFileSlots,
    remainingFileBytes,
    maxFileBytes,
    existingFileNames
  } = options
  const start = Math.max(0, Math.min(options.selectionStart, currentValue.length))
  const end = Math.max(start, Math.min(options.selectionEnd, currentValue.length))
  const available = Math.max(0, maxLength - (currentValue.length - (end - start)))

  if (pastedText.length <= available) {
    return { kind: 'insert', text: pastedText, notice: '' }
  }

  const byteLength = new TextEncoder().encode(pastedText).byteLength
  if (
    canAttachFile &&
    remainingFileSlots > 0 &&
    byteLength > 0 &&
    byteLength <= maxFileBytes &&
    byteLength <= remainingFileBytes
  ) {
    const fileName = nextPastedTextFilename(existingFileNames)
    return {
      kind: 'attach',
      text: pastedText,
      fileName,
      byteLength,
      notice: `粘贴文本共 ${pastedText.length.toLocaleString('en-US')} 字（超过 ${maxLength.toLocaleString('en-US')} 字输入上限），已自动转为附件「${fileName}」。`
    }
  }

  const truncated = sliceSafely(pastedText, available)
  const reason = !canAttachFile
    ? (attachUnavailableReason ? `（${attachUnavailableReason}，建议分段发送）` : '（当前暂不支持自动转为文本附件，建议分段发送）')
    : remainingFileSlots <= 0
      ? '（附件数量已达上限，无法自动转为文本附件，建议清理附件或分段发送）'
      : '（文本体积超出附件大小限制，建议保存为文件或分段发送）'
  const notice = truncated.length > 0
    ? `粘贴文本超出 ${maxLength.toLocaleString('en-US')} 字上限，已仅保留前 ${truncated.length.toLocaleString('en-US')} 字${reason}。`
    : `输入框已达 ${maxLength.toLocaleString('en-US')} 字上限，未插入超出内容${reason}。`
  return { kind: 'truncate', text: truncated, notice }
}

/**
 * Insert text into a controlled textarea without freezing Blink on large strings
 * and without ever exceeding `maxLength`.
 */
export function insertTextareaText(
  input: HTMLTextAreaElement,
  text: string,
  applyValue: (nextValue: string, nextCaret: number) => void,
  maxLength = COMPOSER_TEXT_MAX
): void {
  const current = input.value
  const start = Math.max(0, Math.min(input.selectionStart ?? current.length, current.length))
  const end = Math.max(start, Math.min(input.selectionEnd ?? start, current.length))
  const available = Math.max(0, maxLength - (current.length - (end - start)))
  const bounded = sliceSafely(text, available)
  if (!bounded) return

  input.focus()
  // Keep native undo stack for small edits only; bypass Blink execCommand on large pastes.
  if (bounded.length <= COMPOSER_EXEC_INSERT_MAX && document.execCommand?.('insertText', false, bounded)) {
    return
  }
  const nextValue = current.slice(0, start) + bounded + current.slice(end)
  const nextCaret = start + bounded.length
  applyValue(nextValue, nextCaret)
  requestAnimationFrame(() => {
    if (input.isConnected && input.value === nextValue) {
      input.setSelectionRange(nextCaret, nextCaret)
    }
  })
}
