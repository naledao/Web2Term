/*
 * Injected into the chatgpt.com page's MAIN WORLD by src/main/embed.ts.
 *
 * It is plain browser JavaScript on purpose: it does not run in the app's
 * process, has no access to `window.api`, and must not be type-checked against
 * the Node/Electron libs. It is bundled as a string via Vite's `?raw` import.
 *
 * Two jobs:
 *
 *  1. OUTBOUND — intercept user sends, prepend the system prompt once per task,
 *     and keep later sends on the same confirmed user-message path.
 *
 *  2. INBOUND — watch the thread for the assistant's reply, pull the JSON
 *     command out of it, and report it to the main process so it can be run.
 *     It also exposes `sendRaw()`, which the main process uses to feed command
 *     output back into the conversation WITHOUT the system prompt.
 *
 * Why the composer needs such careful handling: ChatGPT's input is a
 * ProseMirror contenteditable div — it carried `#prompt-textarea` until the markup
 * changed, and what replaced that id is recorded in `src/shared/platforms.ts`. Writing to
 * `innerHTML` does NOT work — ProseMirror owns the document state and will
 * overwrite it, and the send button stays disabled. `document.execCommand(
 * 'insertText')` goes through the browser's editing pipeline, so ProseMirror
 * sees a normal user edit and updates its state.
 */
;(() => {
  const STATE_KEY = '__cmdTerminalInterceptor'
  const LOG_TAG = '[cmd-terminal] '

  /*
   * Which site this copy is running against.
   *
   * These are ChatGPT's values, and they are the DEFAULT rather than a constant because
   * the same script now drives more than one site: the main process pushes the site's
   * descriptor through `configure({ page })` right after injection. Everything
   * site-specific is reachable from here — nothing below this block may contain a
   * ChatGPT selector.
   */
  let PAGE = {
    composerKind: 'contenteditable',
    composerSelectors: [
      'div[contenteditable="true"][data-composer-markdown]',
      'div[contenteditable="true"][role="textbox"]',
      'textarea#pending-home-input',
      '#prompt-textarea',
      'div[contenteditable="true"]'
    ],
    sendButtonSelectors: [
      '[data-composer-footer-responsive] button[aria-label="发送"]',
      'button[aria-label="发送"]',
      '[data-composer-footer-responsive] button[aria-label="Send prompt"]',
      '[data-composer-footer-responsive] button[aria-label="Send"]',
      '[data-testid="send-button"]',
      'button[aria-label="Send prompt"]',
      'button[aria-label="Send message"]',
      'button[aria-label="发送消息"]'
    ],
    stopButtonSelectors: [
      '[data-composer-footer-responsive] button[aria-label="停止"]',
      'button[aria-label="停止"]',
      '[data-composer-footer-responsive] button[aria-label="Stop"]',
      '[data-composer-footer-responsive] button[aria-label="Stop streaming"]',
      '[data-testid="stop-button"]',
      'button[aria-label="Stop generating"]',
      'button[aria-label="Stop streaming"]',
      'button[aria-label="停止生成"]'
    ],
    assistantSelectors: ['[data-chatgpt-selection-message-id]', '[data-dil-response][data-dil-message-id]'],
    ignoreHiddenReplyNodes: true,
    assistantRoleSelectors: [],
    replyStreamingAttribute: '',
    assistantReplySelectors: ['[data-markdown-text-style="assistant-message"]', '[data-dil-response]'],
    messageSelectors: ['[data-content-search-unit-key]', '[data-chatgpt-selection-message-id]', '[data-dil-response][data-dil-message-id]'],
    messageIdAttr: 'data-chatgpt-selection-message-id',
    messageIdAttrs: ['data-chatgpt-selection-message-id', 'data-dil-message-id'],
    fileDraftIgnoreSelector: 'button[aria-label="选择 ChatGPT 模型"], button[aria-haspopup="menu"][data-selected-reasoning-effort]',
    filePlaceholderComposerSelectors: ['textarea#pending-home-input'],
    disabledControlSelectors: [],
    fileTurnPositionAttr: '',
    fileTurnPositionSelector: '',
    fileAssistantSelectors: [],
    fileUserTurnSelector: '[class~="group/user-message"][data-chatgpt-search-unit-key]',
    fileUserTurnFallbackSelector: '[data-content-search-unit-key$=":user"]',
    fileUserTurnKeyAttr: 'data-chatgpt-search-unit-key',
    fileUserTurnIdAttr: 'data-turn-key',
    fileImagesMayUseNames: false,
    fileDuplicateNameSuffix: true,
    fileSplitNameCards: true,
    fileAttachmentCardSelector: ''
  }

  /**
   * How long the reply text must stop changing before we treat it as final.
   * The reply streams token by token; parsing mid-stream would read half a JSON
   * object, and a half-parsed command could be a DIFFERENT, still-valid command
   * (e.g. `{"command":"dir"}` before the real payload arrives).
   */
  const REPLY_SETTLE_MS = 800

  /*
   * How a send is bounded: in TIME, never in retries.
   *
   * It used to be a retry count (`MAX_SEND_ATTEMPTS = 20`), which was a duration only by
   * accident — 20 × the old 150ms confirmation delay ≈ 3s. Once the confirmation became a
   * poll that can legitimately last seconds, the same count ranged from three seconds to a
   * minute depending on whether the page was answering, and "20 attempts" stopped meaning
   * anything a reader could predict. The budget is now stated as the thing it always meant.
   *
   * Two budgets, and the difference matters — see the block in `submitWithRetry` that reads
   * them. `grace` is "stop waiting for the measured button"; `budget`/`timeout` is "stop
   * trying at all".
   */
  /**
   * How long to keep waiting for the SELECTOR-matched send button to render.
   *
   * ChatGPT rebuilds the composer footer after text is written, so the button can honestly be
   * absent for a moment and this window exists for that. It must stay short: when the selector
   * is simply wrong, every millisecond spent here is the user watching their text sit in the
   * box, and the structural fallback would have worked immediately.
   */
  const SEND_BUTTON_GRACE_MS = 700
  /** Total budget for a user-initiated send (~700ms grace + two 3s confirmations). */
  const SEND_ATTEMPT_BUDGET_MS = 8_000
  /**
   * Hard ceiling so a caller awaiting sendRaw() can never hang forever.
   *
   * Comfortably above the worst case the branches can produce (grace + both recovery
   * confirmations ≈ 6.7s) — a ceiling that cuts a recovery action off mid-confirmation
   * reports 'stuck' for a send that actually went out, which is the failure this whole area
   * was rewritten for.
   */
  const SEND_TIMEOUT_MS = 10_000
  // Match page-files.ts: ChatGPT Dot has taken >10s to confirm a submitted user row.
  const DOT_SEND_CONFIRM_TIMEOUT_MS = 20_000
  // Dot can briefly enter typing state right after a tool-result draft is inserted.
  // Extend only the pre-dispatch wait while the untouched draft sits ready and Dot is actively typing.
  const DOT_SEND_TYPING_WAIT_MS = 30_000
  // Match locateDotPendingSend: once our own result send clears the composer and produces exactly one
  // confirmed new row with the exact structured header, confirm after a short grace window so Dot's
  // lossy Markdown rendering of long/arbitrary stdout can never stall the queue.
  const DOT_HEADER_CONFIRM_GRACE_MS = 1_500

  /*
   * How the "did the submit actually happen?" question is answered.
   *
   * The ONLY trustworthy signal is the composer clearing, and it is not instantaneous: ChatGPT
   * clears it through its own React/ProseMirror update, which lands some time after the event
   * we dispatched. This used to be a single sample 150ms after the action, and that is simply
   * too short — it produced the worst possible report. Observed: the message went out, the
   * model answered 【任务完成】, the composer was empty on screen, and the terminal still said
   * "结果已写入输入框但没能提交", telling the user to send by hand something that had already
   * been sent.
   *
   * So it polls. A send that worked is detected as soon as it clears — typically a few hundred
   * milliseconds — and only a send that really was ignored burns the whole window. That also
   * makes the retry loop SAFER, not just more accurate: re-dispatching after 150ms while the
   * page was still processing the previous action is how one send becomes several.
   */
  const SEND_CONFIRM_TIMEOUT_MS = 3000
  const SEND_CONFIRM_POLL_MS = 120

  // Re-injection (e.g. after a reload) must not stack duplicate listeners.
  if (window[STATE_KEY]) return

  const state = {
    enabled: false,
    promptInjectionEnabled: true,
    projectNotesVersion: null,
    prefix: '',
    injectionMode: null,
    injectionReason: null,
    injectionPlanToken: null,
    replyProtocolPrefix: '',
    replyProtocolOnToolResults: false,
    replyProtocolVersion: 0,
    prefixIncludesReplyProtocol: false,
    prefixReplyProtocolLength: 0,
    replyProtocolFullLength: 0,
    injectedCount: 0,
    /** True while we own the composer or await the prompt configuration after completion. */
    programmatic: false,
    lastCommandMessageId: null,
    // A settled command is waiting for its result even while awaitingReplySince
    // stays armed for the live command loop. Clear this on every confirmed send.
    replyActionDetected: false,
    /**
     * Timestamp of the last message we sent, cleared once its reply is handled.
     *
     * This is the whole safety model: while it is set, the next assistant message
     * is a reply to us; when it is clear, whatever is on screen is history.
     */
    awaitingReplySince: 0,
    /** Remains true across clarification turns until explicit completion or manual end. */
    taskActive: false,
    /** A confirmed human send or due result refresh has carried this task's prompt. */
    taskPromptInjected: false,
    toolPromptRevision: null,
    /** Reject late sends/configuration from a task that has already ended. */
    taskPromptGeneration: 0,
    /** A live question pauses the command loop until an explicit user answer. */
    pendingQuestion: null,
    /** Only this draft may be replaced when retrying a failed dialog submission. */
    answerDraft: null,
    /** Dedupe for the "looked like a command but would not parse" report. */
    lastUnparsedMessageId: null,
    failedCommand: null,
    commandRecoveryUsed: false,
    computerUseEnabled: false,
    /** Main's reason to hold the user's own sends (computer use waiting for its Windows helper). */
    sendBlock: null
  }

  let computerSourceSubmissionId = null
  let mailSourceSubmissionId = null
  // A native edit-and-resend of the last user message that is waiting for generation to start.
  let nativeEditRetry = null
  // Abnormal tagged replies share a bounded unchanged-resend budget; reset by a genuine send.
  let safetyLeak = { count: 0, busy: false, failedKey: null, exhausted: false }
  // Server-unavailable user rows retry by edit-and-resend with linear backoff (+stepMs) and no cap.
  let serverUnavailableRetry = { count: 0, pressedAt: 0, errorAt: 0, failedKey: null }
  let serverUnavailableTimer = null
  let dsmlRawWait = null
  let lastReplyWaitReason = ''
  const resetServerUnavailableRetry = () => {
    if (serverUnavailableTimer) { clearTimeout(serverUnavailableTimer); serverUnavailableTimer = null }
    serverUnavailableRetry = { count: 0, pressedAt: 0, errorAt: 0, failedKey: null }
  }
  let computerReplyWait = null
  let computerReplySerial = 0
  let pendingComputerRecognition = null
  let computerProtocolContext = { definitions: [], stepToken: null }
  let computerPageEpoch = null

  let taskPromptConfigured = false
  const resetTaskPrompt = (generation) => {
    computerReplyWait = null
    computerSourceSubmissionId = null
    mailSourceSubmissionId = null
    pendingComputerRecognition = null
    state.taskPromptGeneration = generation
    state.taskPromptInjected = false
    state.failedCommand = null
    state.commandRecoveryUsed = false
  }

  /** User-image batches stay page-side until main explicitly asks for their bytes. */
  const pendingUserImageCaptures = new Map()
  let userImageCaptureSerial = 0
  // ChatGPT clears its file input as soon as the upload is accepted. Keep a short-lived
  // copy of the bytes from the selection/paste/drop event so the later send event does
  // not depend on that input or on a thumbnail still being present in the DOM.
  let lastDraftImageCapturedAt = 0
  let lastDraftImagePromise = Promise.resolve([])
  const replyDiagnosticEvents = new Set([
    'installed', 'configured', 'sent', 'sent-raw', 'send-failed', 'scan', 'reply-state', 'question',
    'question-cleared', 'command', 'read-files', 'project-notes-read', 'project-rules-request', 'computer-request', 'parse-failed', 'task-finished', 'end-task', 'reply-watchdog',
    'continue-generation', 'command-recovery', 'native-edit', 'gemini-refusal', 'dot-send-failed', 'focus-review-reply',
    'reply-unconfirmed', 'late-reply-available', 'usage-limit', 'human-verification'
  ])
  const replyScanEvents = new Set(['scan', 'question', 'command', 'read-files', 'project-notes-read', 'project-rules-request', 'computer-request', 'parse-failed', 'task-finished'])
  let replyScanSnapshot = {}
  let focusReplyError = null
  let focusReplyRerun = null
  let replyErrorWait = 0
  let usageLimitState = null
  let usageLimitTimer = null
  let usageLimitRulesCache = null
  let humanVerificationState = null
  let humanVerificationTimer = null
  let humanVerificationPollTimer = null
  let humanVerificationRulesCache = null
  let focusReplyBaseline = null
  let focusBaselinePosition = null
  let focusReplyPosition = null
  let pendingSendCheck = null
  let lateReplyWatch = null
  let focusEditing = null
  let focusModeChanging = null
  let focusCancelDialogPending = null
  let focusCitationOperation = null
  let focusFileControl = null
  let focusImageDownload = null
  let focusModelCache = null
  // Editing can remove the latest reply and temporarily expose an older one. It must
  // never be mistaken for the new reply or re-executed as a fresh command.
  const focusEditExcludedIds = new Set()
  // The focus view's list position (`PAGE.focus.rowPositionAttr`); null on a platform without focus rules.
  const focusRowPosition = (node) => {
    const rules = PAGE.focus
    if (!node || !rules?.rowPositionAttr) return null
    const row = rules.rowPositionSelector ? node.closest(rules.rowPositionSelector) : node
    return row?.getAttribute(rules.rowPositionAttr) || null
  }
  /*
   * What pins the reply to the current send: the list position where the rules name one,
   * otherwise the site's stable message id. Never a content hash — that changes while the
   * reply streams, and the anchor would lose its own row.
   */
  const focusReplyAnchor = (node) => {
    if (!node || !PAGE.focus) return null
    if (PAGE.focus.rowPositionAttr) return focusRowPosition(node)
    return messageIdOf(node)
  }
  const userSubmissionScope = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  let userSubmissionSerial = 0
  // Isolates desktop-result retries without changing the existing task prompt/protocol.
  let computerResultToken = null
  // Object identity keeps cancelled dialog sends separate from any later user send.
  let scopedUserSend = null
  let groupDraft = null
  const lastGroupTurnId = () => !PAGE.dotChat && !onDotSurface() && mailSourceSubmissionId?.startsWith('user:group:')
    ? mailSourceSubmissionId.slice('user:group:'.length) : undefined
  const report = (payload) => {
    try {
      if (payload.event === 'user-message') computerResultToken = null
      // Confirmed human sends and main-owned scheduled goals emit user-message. Tool results do not.
      const submission = payload.event === 'user-message' ? {
        submissionId: `user:${userSubmissionScope}:${++userSubmissionSerial}`, submissionKind: 'goal',
        taskPromptGeneration: state.taskPromptGeneration
      } : {}
      const includeScan = replyScanEvents.has(payload.event) ||
        (payload.event === 'reply-state' && ['non-command-reply', 'question-detected'].includes(payload.reason))
      const diagnostic = replyDiagnosticEvents.has(payload.event) ? {
        ...(includeScan ? replyScanSnapshot : {}),
        enabled: state.enabled,
        awaitingReply: state.awaitingReplySince !== 0,
        taskActive: state.taskActive,
        taskPromptGeneration: state.taskPromptGeneration,
        pendingQuestionFound: state.pendingQuestion !== null,
        lastHandledMessageId: state.lastCommandMessageId
      } : {}
      const groupTurnId = ['assistant-message', 'reply-error', 'reply-rerun', 'task-finished', 'reply-unconfirmed', 'late-reply-available', 'usage-limit'].includes(payload.event)
        ? lastGroupTurnId() : undefined
      const event = { ...diagnostic, ...submission, ...(groupTurnId ? { groupTurnId } : {}), ...payload }
      if (event.event === 'user-message') {
        groupDraft = null
        mailSourceSubmissionId = event.submissionId
        if (event.submissionKind === 'goal') computerSourceSubmissionId = event.submissionId
        if (computerReplyWait) computerReplyWait.sourceSubmissionId = computerSourceSubmissionId
      }
      console.log(LOG_TAG + JSON.stringify(event))
    } catch (_) {
      /* never break the page because reporting failed */
    }
  }

  const collapse = (value) => (value || '').replace(/\s+/g, ' ').trim()

  // A textarea converts CRLF and bare CR to LF when its value is assigned. Git and
  // other terminal tools can put bare CR inside output, so compare and submit the
  // same text the browser actually keeps instead of reporting a false insert failure.
  const normalizeLineEndings = (value) => String(value).replace(/\r\n?/g, '\n')

  /** First element matching any of a selector list. Lists, so a rename degrades. */
  const queryFirst = (selectors) => {
    for (const selector of selectors) {
      const found = document.querySelector(selector)
      if (found) return found
    }
    return null
  }

  const isVisibleElement = (element) => {
    if (!element || !element.isConnected || element.getClientRects().length === 0) return false
    if (element.closest('[hidden], [inert], [aria-hidden="true"]')) {
      const cancelDialog = typeof focusCancelDialogParts === 'function' ? focusCancelDialogParts() : null
      if (!cancelDialog) return false
      const overlaySelector = PAGE.focus?.cancelDialog?.overlayContainerSelector
      let allowedBodyHost = null
      for (let current = element; current && current !== document; current = current.parentElement ?? current.parent) {
        if (current.hasAttribute?.('hidden') || current.hasAttribute?.('inert')) return false
        if (current.getAttribute?.('aria-hidden') === 'true') {
          const parent = current.parentElement ?? current.parent
          const isBodyHost = !allowedBodyHost && !!document.body && parent === document.body &&
            !['SCRIPT', 'STYLE', 'IFRAME', 'NOSCRIPT', 'LINK'].includes(current.tagName) &&
            (!overlaySelector || !current.matches?.(overlaySelector)) &&
            !current.matches?.('.cdk-visually-hidden')
          if (!isBodyHost) return false
          allowedBodyHost = current
        }
      }
    }
    const visibility = getComputedStyle(element).visibility
    return visibility !== 'hidden' && visibility !== 'collapse'
  }

  const queryFirstVisible = (selectors, root = document) => {
    for (const selector of selectors) {
      const found = [...root.querySelectorAll(selector)].find(isVisibleElement)
      if (found) return found
    }
    return null
  }

  const getComposer = (target = null) => {
    // The bootstrap textarea and full editor can coexist during hydration.
    // Resolve the actual event/focus owner before falling back to document order.
    for (const node of [target, document.activeElement]) {
      if (!node || typeof node.closest !== 'function') continue
      for (const selector of PAGE.composerSelectors) {
        const found = node.closest(selector)
        if (isVisibleElement(found) && !found.closest(PAGE.focus?.edit?.turnSelector || ':not(*)') &&
          !found.closest(PAGE.nativeEdit?.rowSelector || ':not(*)')) return found
      }
    }
    // A message's inline edit box is never the composer: composing into it would send the prompt as the edit.
    for (const selector of PAGE.composerSelectors) {
      const found = [...document.querySelectorAll(selector)].find(node => isVisibleElement(node) &&
        !node.closest(PAGE.focus?.edit?.turnSelector || ':not(*)') && !node.closest(PAGE.nativeEdit?.rowSelector || ':not(*)'))
      if (found) return found
    }
    return null
  }

  /**
   * Read the composer.
   *
   * TWO mechanisms, and using the wrong one reads an empty string forever:
   *
   *   - contenteditable (ChatGPT/ProseMirror): the text lives in the DOM, so `innerText`
   *     is the only view of it — `.value` is `undefined` on a div.
   *   - textarea (DeepSeek): a real form control, where `innerText` is always empty and
   *     `.value` holds the text.
   *
   * Detected from the ELEMENT rather than trusted from the descriptor alone: a site that
   * swaps its composer would otherwise leave this reading nothing, silently.
   */
  const readComposer = (element) => {
    if (!element) return ''
    if (element.tagName === 'TEXTAREA' || element.tagName === 'INPUT') {
      return String(element.value || '')
    }
    return String(element.innerText || '')
  }

  /**
   * Contenteditable editors are allowed to normalize whitespace and line breaks while
   * accepting an insertText command. Compare the visible text in its normalized form so
   * a successful write is not mistaken for a failed injection.
   */
  const composerMatches = (element, expected) => {
    const actual = readComposer(element)
    return actual === expected || collapse(actual) === collapse(expected)
  }

  /**
   * The assistant's ANSWER text, from a turn element.
   *
   * On ChatGPT the turn's text is the answer, and this returns it unchanged. On a site
   * whose turn also carries reasoning and search citations, the answer is a narrower
   * descendant — and reading the whole turn would hand the JSON extractor the model's
   * private reasoning. That is not a cosmetic difference: reasoning routinely contains
   * braces and quoted JSON of its own, so it can parse as a command the model never issued.
   *
   * Falls back to the turn's own text when the marker is absent, which is the correct
   * behaviour on a site that has none.
   */
  const replyRootOf = (node) => {
    if (!node) return null
    const markers = PAGE.assistantReplySelectors
    if (markers && markers.length > 0) {
      for (const selector of markers) {
        const answer = node.matches(selector) ? node : node.querySelector(selector)
        if (answer) return answer
      }
    }
    return node
  }

  const replySectionExclusions = () => [
    'blockquote', 'q', 'cite', '.sr-only', '[hidden]', '[inert]', '[aria-hidden="true"]',
    ...(PAGE.focus?.reasoningSelectors || [])
  ].join(', ')

  /** All visible answer sections for sites (like Claude) that split one turn across tool calls. */
  const replySectionsOf = (node) => {
    if (!node) return []
    if (!PAGE.assistantReplyHasSections) {
      const root = replyRootOf(node)
      return root ? [root] : []
    }
    const markers = PAGE.assistantReplySelectors || []
    if (!markers.length) return [node]
    const excluded = replySectionExclusions()
    let sawMatch = false
    for (const selector of markers) {
      let matches = []
      try {
        matches = [
          ...(node.matches?.(selector) ? [node] : []),
          ...(node.querySelectorAll?.(selector) || [])
        ]
      } catch (_) {
        continue
      }
      if (!matches.length) continue
      sawMatch = true
      // Keep only the highest-priority marker family with visible non-excluded sections,
      // and drop nested duplicates so one answer chunk is never concatenated twice.
      const visible = matches.filter(section => isVisibleElement(section) && !section.closest?.(excluded))
      if (visible.length) return outermostElements(visible)
    }
    return sawMatch ? [] : [node]
  }

  let pendingAssistantCompletion = null
  let completionBoundaryTimer = null
  const reportedCompletions = new Set()
  const completionKeyOf = (node) => {
    const id = messageIdOf(node)
    return id ? JSON.stringify([location.pathname, id]) : null
  }
  const releaseCompletionBoundary = () => {
    if (completionBoundaryTimer === null) return
    clearTimeout(completionBoundaryTimer)
    completionBoundaryTimer = null
    state.programmatic = false
  }
  const waitForCompletionBoundary = () => {
    // The main process owns the generation. Hold new sends until its configuration
    // arrives, with a timeout for a discarded event or a lost configuration.
    state.programmatic = true
    completionBoundaryTimer = setTimeout(releaseCompletionBoundary, 2000)
  }
  const EMPTY_TEXT_RETRY_DELAYS_MS = [400, 600, 800, 1200, 2000, 3000, 5000, 8000]
  let emptyTextRetry = null
  let geminiRefusal = null
  const STOP_GONE_NO_USER_GRACE_MS = 20_000
  const STOP_GONE_NO_REPLY_GRACE_MS = 35_000
  const NO_STOP_NO_TURN_GRACE_MS = 30_000
  const NO_STOP_QUIET_MS = 10_000
  const normalizeSyncHint = (value) => collapse(String(value || '')).slice(0, 120)
  const sortInDocumentOrder = (nodes) => [...nodes].sort((a, b) =>
    a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
  const snapshotUserTail = () => {
    try {
      const turns = sortInDocumentOrder(userTurns().filter(isVisibleElement))
      const tail = turns.at(-1) || null
      return {
        count: turns.length,
        node: tail,
        key: tail ? fileUserTurnKey(tail) : '',
        text: tail ? collapse(userTextOf(tail.textContent || tail.innerText || '')).slice(-80) : ''
      }
    } catch (_) {
      return { count: 0, node: null, key: '', text: '' }
    }
  }
  const detectNewUserTurn = (check) => {
    if (!check) return false
    try {
      const turns = sortInDocumentOrder(userTurns().filter(isVisibleElement))
      const tail = turns.at(-1) || null
      if (!tail) return false
      const key = fileUserTurnKey(tail)
      if (key && key !== check.baselineUserTailKey) return true
      if (turns.length > check.baselineUserCount) return true
      if (check.expectedHint) {
        const snippet = check.expectedHint.slice(0, 40)
        const tailText = collapse(userTextOf(tail.textContent || tail.innerText || ''))
        if (snippet && tailText.includes(snippet) &&
            (tail !== check.baselineUserNode || tailText.slice(-80) !== check.baselineUserTailText)) {
          return true
        }
      }
      return false
    } catch (_) {
      return false
    }
  }
  const detectNewAssistantTurn = (check, node) => {
    if (!check || !node || !isAssistantTurn(node)) return false
    const key = messageIdOf(node) || turnKeyOf(node)
    const completedKey = completionKeyOf(node)
    if (!key || key === check.baselineReplyId) return false
    if (completedKey && reportedCompletions.has(completedKey)) return false
    return true
  }
  const findBaselineAssistantNode = (nodes, baselineReplyId) => {
    if (!baselineReplyId) return null
    return nodes.find((candidate) =>
      messageIdOf(candidate) === baselineReplyId || turnKeyOf(candidate) === baselineReplyId
    ) || null
  }
  const setReplyWaiting = (since, reason, messageId = null, computerBaseline = null, commandResult = false, sendMeta = null) => {
    pendingAssistantCompletion = null
    pendingComputerRecognition = null
    emptyTextRetry = null
    dsmlRawWait = null
    lastReplyWaitReason = reason
    geminiRefusal = commandResult ? { path: location.pathname, generation: state.taskPromptGeneration, pageEpoch: computerPageEpoch, since } : null
    // Manual checkNow is allowed for legacy commands, but cannot re-arm desktop history.
    const confirmedSend = ['user-sent', 'result-sent', 'file-send-submitted', 'smart-ui-sent', 'user-edited'].includes(reason)
    if (since === 0) {
      pendingSendCheck = null
      if (reason !== 'send-unconfirmed' && reason !== 'reply-missing') lateReplyWatch = null
    } else if (confirmedSend) {
      lateReplyWatch = null
      if (!PAGE.dotChat && !onDotSurface() && (reason === 'user-sent' || reason === 'file-send-submitted')) {
        const userTail = snapshotUserTail()
        pendingSendCheck = {
          since,
          path: location.pathname,
          generation: state.taskPromptGeneration,
          baselineReplyId: sendMeta?.baselineReplyId ?? focusReplyBaseline ?? null,
          baselineUserCount: userTail.count,
          baselineUserNode: userTail.node,
          baselineUserTailKey: userTail.key,
          baselineUserTailText: userTail.text,
          sawStopButton: false,
          stopGoneAt: null,
          sawNewUserTurn: reason === 'file-send-submitted',
          sawNewAssistantTurn: false,
          groupTurnId: sendMeta?.groupTurnId ?? null,
          expectedHint: normalizeSyncHint(sendMeta?.expectedHint || '')
        }
      } else {
        pendingSendCheck = null
      }
    }
    if (PAGE.replyError) {
      replyErrorWait = confirmedSend || reason === 'reply-rerun' ? since : 0
      if (since || ['history-baseline', 'configured-baseline', 'task-ended'].includes(reason)) focusReplyError = null
      if (!since && focusReplyRerun) {
        focusReplyRerun = null
        state.programmatic = false
      }
    }
    // Only a new message starts a fresh retry budget; a resend of the same one keeps counting.
    if (confirmedSend && reason !== 'user-edited') {
      safetyLeak = { count: 0, busy: false, failedKey: null, exhausted: false }
      resetServerUnavailableRetry()
    }
    if (reason === 'message-retry') resetServerUnavailableRetry()
    computerReplyWait = since && confirmedSend && PAGE.computerUseRequests === true &&
      (!PAGE.focus?.composerModeChoice || sampleGeminiComputerMode(true) !== 'task') ? {
      serial: ++computerReplySerial, path: location.pathname, generation: state.taskPromptGeneration,
      sourceSubmissionId: computerSourceSubmissionId, baseline: computerBaseline || computerBaselineOf(), reported: false,
      pageEpoch: computerPageEpoch
    } : null
    if (reason === 'history-baseline' || reason === 'configured-baseline' || reason === 'task-ended') {
      resetServerUnavailableRetry()
      releaseCompletionBoundary()
      computerSourceSubmissionId = null
      mailSourceSubmissionId = null
    }
    const awaitingReplyBefore = state.awaitingReplySince !== 0
    state.awaitingReplySince = since
    report({ event: 'reply-state', reason, messageId, awaitingReplyBefore })
  }

  /**
   * DeepSeek sometimes answers with its own native tool-call markup (DSML) instead of the
   * JSON block the prompt asks for:
   *
   *   <｜DSML｜function_calls>
   *   <｜DSML｜invoke name="read_files">
   *   <｜DSML｜parameter name="files" string="false">[{"path": "C:\Users\a.png"}]</｜DSML｜parameter>
   *   <｜DSML｜parameter name="description" string="true">查看截图</｜DSML｜parameter>
   *   </｜DSML｜invoke>
   *   </｜DSML｜function_calls>
   *
   * The page renders the bars as `| |` with spaces and may drop the `function_` prefix, so
   * tags are matched by their DSML marker and paired invoke/invocation spelling. Each known tool becomes the same
   * JSON the prompt describes, and every later parser sees exactly that JSON. An invoke of an
   * unknown tool is left alone, so it reads as prose rather than as an invented request.
   */
  const DSML_OPEN = String.raw`<\s*[\s|｜]*DSML[\s|｜]*`
  const DSML_CLOSE = String.raw`<\s*\/[\s|｜]*DSML[\s|｜]*`
  const DSML_INVOKE = new RegExp(`${DSML_OPEN}(invoke|invocation)\\s+name\\s*=\\s*"([^"]+)"\\s*>([\\s\\S]*?)${DSML_CLOSE}\\1\\s*>`, 'g')
  // Allow a closing `parameter>` that lost its leading `</` only at a real parameter/block boundary.
  const DSML_PARAMETER = new RegExp(`${DSML_OPEN}parameter\\s+name\\s*=\\s*"([^"]+)"([^>]*)>([\\s\\S]*?)(?:${DSML_CLOSE}parameter\\s*>|(?:${DSML_OPEN}|[|｜][\\s|｜]*DSML[\\s|｜]*)parameter\\s*>(?=\\s*(?:$|${DSML_OPEN}parameter\\s+name\\s*=|${DSML_CLOSE}(?:invoke|invocation|\\w*calls)\\s*>)))`, 'g')
  const DSML_WRAPPER = new RegExp(`(?:${DSML_OPEN}|${DSML_CLOSE})\\w*calls\\s*>`, 'g')
  const DSML_INVOKE_START = new RegExp(`${DSML_OPEN}(?:invoke|invocation)\\s+name\\s*=`)
  // DeepSeek sometimes drops `<｜DSML｜invoke name="command">`, `</｜DSML｜invoke>`, or both while keeping the calls wrapper.
  const DSML_ORPHAN_INVOKE_START = new RegExp(`${DSML_OPEN}\\w*calls\\s*>\\s*${DSML_OPEN}parameter\\s+name\\s*=`)
  const DSML_ORPHAN_INVOKE = new RegExp(
    `${DSML_OPEN}(\\w*calls)\\s*>\\s*(?:${DSML_OPEN}(invoke|invocation)\\s+name\\s*=\\s*"([^"]+)"\\s*>\\s*)?(${DSML_OPEN}parameter\\s+name\\s*=[\\s\\S]*?)(?:${DSML_CLOSE}(?:invoke|invocation)\\s*>\\s*)?${DSML_CLOSE}\\1\\s*>`,
    'g'
  )
  const DSML_PARAM_OPEN_RE = new RegExp(`${DSML_OPEN}parameter\\s+name\\s*=\\s*"[^"]+"[^>]*>`, 'g')
  const DSML_PARAM_CLOSE_RE = new RegExp(`(?:${DSML_CLOSE}|[|｜][\\s|｜]*DSML[\\s|｜]*)parameter\\s*>`, 'g')
  const DSML_COMPUTER_START = new RegExp(`${DSML_OPEN}(?:invoke|invocation)\\s+name\\s*=\\s*"\\s*computer\\s*"`)
  const DSML_TOOLS = ['read_files', 'questions', 'question', 'read_tool_prompt', 'read_project_notes', 'rules_list', 'rules_read', 'rules_save']
  const DSML_COMMAND_KEYS = new Set(['command', 'description', 'timeout_seconds', 'background', 'background_kind', 'readiness', 'terminal'])
  const looksLikeJsonEnvelope = (text) => /^(?:```(?:json)?\s*)?(?:\{|\[)/i.test(String(text || '').trimStart())
  const looksLikeDsmlToolCall = (text) => {
    const raw = String(text || '')
    return DSML_INVOKE_START.test(raw) || DSML_ORPHAN_INVOKE_START.test(raw)
  }
  const looksLikeDsmlComputerCall = (text) => !looksLikeJsonEnvelope(text) && DSML_COMPUTER_START.test(String(text || ''))
  // Any DSML tag still present after normalization: an unknown tool, or a malformed invoke/close tag
  // (user screenshot 2026-11-03: `invoke name="command">rg …</｜DSML｜parameter>`, no parameter tag;
  // user log 2026-12-16: `</｜｜DSML｜｜ parameter name="description" string="true">` leaked into command).
  const DSML_MARKUP = new RegExp(String.raw`<\s*\/?[\s|｜]*DSML[\s|｜]*(?:invoke|invocation|parameter|\w*calls)\b`)
  // string="false" is JSON. Models leave Windows paths unescaped (`"C:\Users\a"`), which is
  // either invalid JSON or, worse, valid with `\t`/`\n` inside it; escape lone backslashes first then.
  const dsmlJson = (raw) => {
    const escaped = raw.replace(/\\(["\\/])|\\/g, (match, kept) => kept ? match : '\\\\')
    const attempts = /[A-Za-z]:\\(?!\\)/.test(raw) ? [escaped, raw] : [raw, escaped]
    for (const attempt of attempts) {
      try { return { value: JSON.parse(attempt) } } catch (_) { /* next attempt */ }
    }
    return null
  }
  const parseDsmlParameters = (body, rejectDuplicates = false) => {
    const params = Object.create(null)
    let offset = 0
    for (const match of body.matchAll(DSML_PARAMETER)) {
      if (body.slice(offset, match.index).trim()) return null
      const [, key, attributes, rawValue] = match
      const name = key.trim()
      if (rejectDuplicates && Object.prototype.hasOwnProperty.call(params, name)) return null
      const raw = rawValue.trim()
      if (DSML_MARKUP.test(raw)) return null
      const string = /string\s*=\s*"(true|false)"/.exec(attributes)?.[1]
      const json = string === 'true' ? null : string === 'false' || /^[[{]/.test(raw) ? dsmlJson(raw) : null
      params[name] = json ? json.value : raw
      offset = match.index + match[0].length
    }
    return body.slice(offset).trim() ? null : params
  }
  const dsmlRequest = (name, body) => {
    const tool = name.trim()
    const params = parseDsmlParameters(body)
    if (!params) return null
    if (tool === 'read_files') {
      // Native DSML sometimes uses paths:string[] without the JSON contract's description.
      // Adapt only an unambiguous list; the normal file validator still enforces every limit.
      if (!('files' in params) && Array.isArray(params.paths) && params.paths.every(path => typeof path === 'string')) {
        params.files = params.paths.map(path => ({ path }))
        delete params.paths
      }
      if (!('description' in params)) params.description = '读取指定文件'
    }
    if (DSML_TOOLS.includes(tool)) return { type: tool, ...params }
    // The command tool has no `type`; its discriminator is a leading `command` field.
    if (typeof params.command === 'string') return { command: params.command, ...params }
    return null
  }
  // Recover only unambiguous calls when DeepSeek omitted the opening and/or closing invoke tag.
  const dsmlOrphanRequest = (name, body) => {
    if (typeof name === 'string') {
      const tool = name.trim()
      if (tool === 'computer') return null
      const params = parseDsmlParameters(body, true)
      if (!params) return null
      if (DSML_TOOLS.includes(tool)) return { type: tool, ...params }
      if (typeof params.command === 'string') return { command: params.command, ...params }
      return null
    }
    const params = parseDsmlParameters(body, true)
    if (!params || typeof params.command !== 'string') return null
    if (!Object.keys(params).every(key => DSML_COMMAND_KEYS.has(key))) return null
    return { command: params.command, ...params }
  }
  // The native tool name supplies type=computer, and this adapter speaks protocol v1.
  // Preserve duplicate fields and typed JSON bytes for the shared strict validator;
  // never apply the legacy Windows-path repair or fill a token/description/action.
  const dsmlComputerRequest = (body) => {
    const fields = []
    let offset = 0, hasType = false, hasVersion = false
    for (const match of body.matchAll(DSML_PARAMETER)) {
      if (body.slice(offset, match.index).trim()) return null
      const [, key, attributes, rawValue] = match
      const string = /^\s+string\s*=\s*"(true|false)"\s*$/.exec(attributes)?.[1]
      if (!string) return null
      const value = string === 'true' ? JSON.stringify(rawValue) : rawValue.trim()
      if (key === 'type') {
        try { if (JSON.parse(value) !== 'computer') return null } catch (_) { return null }
        hasType = true
      }
      if (key === 'version') hasVersion = true
      fields.push(JSON.stringify(key) + ':' + value)
      offset = match.index + match[0].length
    }
    if (body.slice(offset).trim()) return null
    if (!hasVersion) fields.unshift('"version":1')
    if (!hasType) fields.unshift('"type":"computer"')
    return '{' + fields.join(',') + '}'
  }
  const normalizeDsmlToolCalls = (text) => {
    // DSML inside a JSON string is literal user content, not another tool envelope.
    if (looksLikeJsonEnvelope(text)) return text
    if (!looksLikeDsmlToolCall(text)) return text
    if (looksLikeDsmlComputerCall(text) && text.length > 64_000) return text
    let converted = false
    const replaced = text.replace(DSML_INVOKE, (match, _tag, name, body) => {
      const computer = name.trim() === 'computer'
      const request = computer ? dsmlComputerRequest(body) : dsmlRequest(name, body)
      if (!request) return match
      converted = true
      return computer ? request : JSON.stringify(request)
    }).replace(DSML_ORPHAN_INVOKE, (match, _wrapper, _invokeTag, name, body) => {
      const request = dsmlOrphanRequest(name, body)
      if (!request) return match
      converted = true
      return JSON.stringify(request)
    })
    return converted ? replaced.replace(DSML_WRAPPER, '').replace(/\n{3,}/g, '\n\n').trim() : text
  }

  const replyAnnouncementOf = (root, text) => {
    const prefix = PAGE.assistantReplyAnnouncementPrefix
    if (!root || !prefix || !text.startsWith(prefix)) return null
    for (const element of root.querySelectorAll('.sr-only, h1, h2, h3, h4, h5, h6')) {
      const caption = String(element.innerText || '').trim()
      if (!caption.startsWith(prefix) || !text.startsWith(caption)) continue
      // A heading outside the answer can echo its first line. Require that echo
      // before discarding a heading with content that is not marked sr-only.
      const preview = caption.slice(prefix.length).trim()
      if (element.matches('.sr-only') || (preview && text.slice(caption.length).trimStart().startsWith(preview))) {
        return { element, length: caption.length }
      }
    }
    return null
  }

  // Gemini's json-yaml-tree-view renders interactive Tree rows (unquoted keys,
  // collapsed arrays) while hiding the complete source in a sibling `<pre>`:
  //   - S5 loading skeleton & S9 Tree view (`data-mode="view"`):
  //     `pre.only-show-to-message-actions > code` (`display: none`, no `[hidden]`)
  //   - S9 Tree view backup:
  //     `json-yaml-tree-view code-block-header-shell[data-mode="view"] .code-pane[hidden] pre > code`
  // Normal code view (`data-mode="code"`) has neither, so it takes the usual path.
  const GEMINI_VIEWER_EXCLUDED = 'blockquote, q, cite, .sr-only, thinking-overlay, [hidden], [inert], [aria-hidden="true"]'
  const geminiViewerCodeBlockOf = (element) => {
    if (PAGE.focus?.modelSettings?.kind !== 'gemini' || !element || element.nodeType !== Node.ELEMENT_NODE) return null
    if (String(element.tagName || '').toLowerCase() !== 'code-block') return null
    if (element.closest?.(GEMINI_VIEWER_EXCLUDED)) return null
    const rawPre = [...(element.querySelectorAll?.('pre.only-show-to-message-actions') || [])]
      .find(pre => pre.closest?.('code-block') === element && !pre.closest?.(GEMINI_VIEWER_EXCLUDED))
    if (rawPre) {
      const code = rawPre.querySelector?.('code') || rawPre
      return { block: element, pre: rawPre, code, text: String(code.textContent || '') }
    }
    const shell = element.querySelector?.('json-yaml-tree-view code-block-header-shell[data-mode="view"]')
    if (!shell || shell.closest?.('code-block') !== element || shell.closest?.(GEMINI_VIEWER_EXCLUDED)) return null
    const pane = [...(shell.querySelectorAll?.('.code-pane[hidden]') || [])]
      .find(node => node.closest?.('code-block') === element)
    const fallbackPre = pane?.querySelector?.('pre')
    if (!fallbackPre || fallbackPre.closest?.('code-block') !== element) return null
    const excludedOutsidePane = 'blockquote, q, cite, .sr-only, thinking-overlay, [inert], [aria-hidden="true"]'
    if (fallbackPre.closest?.(excludedOutsidePane)) return null
    const outerHidden = pane.parentElement?.closest?.('[hidden]')
    if (outerHidden) return null
    const code = fallbackPre.querySelector?.('code') || fallbackPre
    return { block: element, pre: fallbackPre, code, text: String(code.textContent || '') }
  }
  const hasGeminiViewerCodeBlock = (root) => {
    if (PAGE.focus?.modelSettings?.kind !== 'gemini' || !root) return false
    if (geminiViewerCodeBlockOf(root)) return true
    return [...(root.querySelectorAll?.('code-block') || [])].some(block => !!geminiViewerCodeBlockOf(block))
  }

  // AI Studio collapses `<> JSON` code cards (`<mat-expansion-panel>`), hiding `<pre>`
  // (`!isVisibleElement(pre)` and empty `innerText`) while keeping the full payload in
  // `<pre><code>.textContent`. Unlike a delayed mount where `<pre>` is still visible,
  // a collapsed card stays hidden until clicked and stalls the task indefinitely.
  const aiStudioCollapsedProtocolCodeOf = (pre) => {
    if (PAGE.focus?.modelSettings?.kind !== 'aistudio' || !pre || pre.nodeType !== Node.ELEMENT_NODE) return null
    if (String(pre.tagName || '').toLowerCase() !== 'pre') return null
    if (isVisibleElement(pre) || isExcludedCodeElement(pre)) return null
    const codeText = String((pre.querySelector?.('code') || pre).textContent || '')
    if (!codeText.trim() || !looksLikeProtocolCode(codeText, false)) return null
    return codeText
  }
  const hasCollapsedAiStudioProtocolCode = (root) => {
    if (PAGE.focus?.modelSettings?.kind !== 'aistudio' || !root) return false
    if (aiStudioCollapsedProtocolCodeOf(root) !== null) return true
    return [...(root.querySelectorAll?.('pre') || [])].some(pre => aiStudioCollapsedProtocolCodeOf(pre) !== null)
  }

  let assistantThinkingPrefix = null
  let assistantThinkingStatus = null
  const isAsciiWord = (ch) => !!ch && /[A-Za-z0-9]/.test(ch)
  const updateDsmlParamState = (dsmlState, text) => {
    if (!dsmlState || !text.includes('DSML')) return
    const events = []
    for (const match of text.matchAll(DSML_PARAM_OPEN_RE)) events.push([match.index ?? 0, true])
    for (const match of text.matchAll(DSML_PARAM_CLOSE_RE)) events.push([match.index ?? 0, false])
    events.sort((a, b) => a[0] - b[0])
    for (const [, open] of events) dsmlState.inParam = open
  }
  const nextVisibleChar = (node, root, skipSelector) => {
    const block = /^(?:p|div|section|article|blockquote|li|h[1-6]|tr|table|ul|ol|figure)$/
    const firstChar = (current) => {
      if (!current) return ''
      if (current.nodeType === Node.TEXT_NODE) return String(current.nodeValue || '')[0] || ''
      if (current.nodeType !== Node.ELEMENT_NODE) return ''
      const tag = String(current.tagName || '').toLowerCase()
      if (tag === 'script' || tag === 'style' || (skipSelector && current.matches?.(skipSelector))) return ''
      if (tag === 'br' || block.test(tag)) return '\n'
      for (const child of current.childNodes || []) {
        const ch = firstChar(child)
        if (ch) return ch
      }
      return ''
    }
    for (let cur = node; cur && cur !== root; cur = cur.parentElement) {
      const parent = cur.parentElement
      if (!parent?.childNodes) break
      const index = [...parent.childNodes].indexOf(cur)
      for (let i = index + 1; i < parent.childNodes.length; i += 1) {
        const ch = firstChar(parent.childNodes[i])
        if (ch) return ch
      }
      if (block.test(String(parent.tagName || '').toLowerCase())) return '\n'
    }
    return ''
  }
  const RAW_CAPTURE_KEY = '__w2tDeepSeekRawCapture'
  const DEEPSEEK_RAW_MAX_RECORDS = 24
  const DEEPSEEK_RAW_MAX_TEXT = 512_000
  const rawMatchKey = (text) => String(text || '')
    .replace(/(?:<\s*\/?\s*)?[\s|｜]*DSML[\s|｜]*(?=(?:invoke|invocation|parameter|\w*calls)\b)/g, 'DSML')
    .replace(/⇒/g, '=>')
    .replace(/→/g, '->')
    .replace(/←/g, '<-')
    .replace(/≠/g, '!=')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/×/g, '*')
    .replace(/—/g, '--')
    .replace(/–/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[\s|｜*_`~$]+/g, '')
  const rawMatchKeyRelaxed = (text) => rawMatchKey(
    String(text || '').replace(/^[ \t]*(?:#{1,6}|>|[-+])[ \t]+/gm, '')
  )
  const ensureDeepSeekRawStore = () => {
    if (typeof window === 'undefined') return null
    if (!window[RAW_CAPTURE_KEY]) {
      window[RAW_CAPTURE_KEY] = {
        attached: false,
        pending: 0,
        lastSeenEndpoint: '',
        lastError: '',
        records: []
      }
    }
    return window[RAW_CAPTURE_KEY]
  }
  const deepSeekRawStore = () => (typeof window !== 'undefined' ? window[RAW_CAPTURE_KEY] || null : null)
  const pushDeepSeekRawRecord = (store, record) => {
    if (!store || !record || typeof record !== 'object') return false
    const rawText = typeof record.rawText === 'string' ? record.rawText.slice(0, DEEPSEEK_RAW_MAX_TEXT) : ''
    const boundPath = typeof record.boundPath === 'string' ? record.boundPath : ''
    const endpoint = typeof record.endpoint === 'string' ? record.endpoint : ''
    if (!rawText || !boundPath || !endpoint) return false
    store.records.push({
      endpoint,
      boundPath,
      capturedAt: Number.isFinite(record.capturedAt) ? Number(record.capturedAt) : Date.now(),
      messageId: Number.isSafeInteger(record.messageId) ? record.messageId : null,
      rawText,
      matchKey: rawMatchKey(rawText),
      relaxedKey: rawMatchKeyRelaxed(rawText)
    })
    if (store.records.length > DEEPSEEK_RAW_MAX_RECORDS) {
      store.records.splice(0, store.records.length - DEEPSEEK_RAW_MAX_RECORDS)
    }
    return true
  }
  const rawRecordMatchesCurrentPath = (rec) => rec.boundPath === location.pathname
  const hasPendingRawDeepSeekReply = () => {
    const store = deepSeekRawStore()
    return !!store && store.pending > 0
  }
  const findMatchingRawDeepSeekReply = (domText) => {
    const store = deepSeekRawStore()
    if (!store || !store.records.length || !DSML_MARKUP.test(String(domText || ''))) return null
    const domKey = rawMatchKey(domText)
    const domRelaxed = rawMatchKeyRelaxed(domText)
    if (!domKey) return null
    const requireFresh = state.awaitingReplySince > 0 && lastReplyWaitReason !== 'manual-resume'
    let relaxedHit = null
    for (let i = store.records.length - 1; i >= 0; i -= 1) {
      const rec = store.records[i]
      if (!rawRecordMatchesCurrentPath(rec)) continue
      if (requireFresh && (rec.endpoint === 'history_messages' || rec.capturedAt < state.awaitingReplySince - 2000)) continue
      if (rec.matchKey === domKey) return rec.rawText
      if (!relaxedHit && domRelaxed && rec.relaxedKey === domRelaxed) relaxedHit = rec.rawText
    }
    return relaxedHit
  }
  const dsmlRawMismatchInfo = (domText) => {
    const store = deepSeekRawStore()
    if (!store || !store.records.length) return null
    const candidate = [...store.records].reverse().find(rawRecordMatchesCurrentPath)
    if (!candidate) return null
    const domKey = rawMatchKey(domText)
    const rawKey = candidate.matchKey
    const minLen = Math.min(domKey.length, rawKey.length)
    let diffAt = minLen
    for (let i = 0; i < minLen; i += 1) {
      if (domKey[i] !== rawKey[i]) { diffAt = i; break }
    }
    return {
      domLen: String(domText || '').length,
      domKeyLen: domKey.length,
      rawLen: candidate.rawText.length,
      rawKeyLen: rawKey.length,
      diffAt,
      domCode: diffAt < domKey.length ? domKey.charCodeAt(diffAt) : -1,
      rawCode: diffAt < rawKey.length ? rawKey.charCodeAt(diffAt) : -1,
      recordCount: store.records.length,
      endpoint: candidate.endpoint,
      ageMs: Math.max(0, Date.now() - (candidate.capturedAt || 0)),
      awaitingAgeMs: state.awaitingReplySince > 0 ? Math.max(0, Date.now() - state.awaitingReplySince) : -1,
      lastReplyWaitReason
    }
  }
  const dsmlRawDiagnostics = (rawMatch) => {
    const store = deepSeekRawStore()
    const status = rawMatch ? 'matched'
      : hasPendingRawDeepSeekReply() ? 'pending'
      : !store?.attached ? 'no-hook'
      : !store.lastSeenEndpoint ? 'no-response'
      : 'missing'
    return {
      dsmlRawStatus: status,
      ...(store?.lastSeenEndpoint ? { dsmlRawEndpoint: store.lastSeenEndpoint } : {})
    }
  }

  const DSML_INLINE_MARKDOWN_SELECTOR = 'em, i, strong, b, del, s, code'
  const readVisibleReplyText = (root, skipSelector = '.sr-only', dsmlState = null) => {
    const block = /^(?:p|div|section|article|blockquote|li|h[1-6]|tr|table|ul|ol|figure)$/
    const readableMath = (current) => {
      if (current.nodeType === Node.TEXT_NODE) return String(current.nodeValue || '')
      if (current.nodeType !== Node.ELEMENT_NODE || /^(?:annotation|annotation-xml|style|script)$/i.test(String(current.tagName || ''))) return ''
      return [...(current.childNodes || [])].map(readableMath).join('')
    }
    const noteChar = (value, active) => {
      if (active && value) active.lastChar = value[value.length - 1]
    }
    const walk = (current, active = dsmlState) => {
      if (!current) return ''
      if (current.nodeType === Node.TEXT_NODE) {
        const text = String(current.nodeValue || '')
        updateDsmlParamState(active, text)
        noteChar(text, active)
        return text
      }
      if (current.nodeType !== Node.ELEMENT_NODE) return ''
      const tag = String(current.tagName || '').toLowerCase()
      if (tag === 'script' || tag === 'style' || (skipSelector && current.matches?.(skipSelector))) return ''
      const viewer = geminiViewerCodeBlockOf(current)
      if (viewer) {
        const out = '\n' + viewer.text + '\n'
        noteChar(out, active)
        return out
      }
      if (tag === 'br') {
        noteChar('\n', active)
        return '\n'
      }
      if (tag === 'pre') {
        const collapsed = aiStudioCollapsedProtocolCodeOf(current)
        const out = '\n' + (collapsed !== null ? collapsed : String(current.innerText || '')) + '\n'
        noteChar(out, active)
        return out
      }
      // DeepSeek renders pairs of `$` inside prose (including DSML commands) as KaTeX.
      // Restore the exact TeX source without trimming spaces so PowerShell variables stay intact,
      // and never concatenate MathML + visual HTML.
      if (current.matches?.('.katex-display, .katex, math')) {
        const annotation = current.querySelector?.('annotation[encoding="application/x-tex"]')
        const tex = String(annotation?.textContent || '')
        const display = current.matches('.katex-display') || current.getAttribute?.('display') === 'block'
        if (tex) {
          const out = display ? '$$' + tex + '$$' : '$' + tex + '$'
          noteChar(out, active)
          return out
        }
        const visual = current.querySelector?.('.katex-html') || (tag === 'math' ? current : current.querySelector?.('math')) || current.querySelector?.('mrow')
        const out = String((visual ? readableMath(visual) : '') || current.getAttribute?.('aria-label') || '')
        noteChar(out, active)
        return out
      }
      // Quoted blockquotes may contain literal DSML examples; never flip param tracking inside them.
      if (tag === 'blockquote') {
        const body = [...(current.childNodes || [])].map((child) => walk(child, null)).join('')
        const out = '\n' + body + '\n'
        noteChar(out, active)
        return out
      }
      // DeepSeek renders DSML prose as Markdown, stripping inline formatting delimiters.
      // Inside a DSML parameter, restore only provably unambiguous delimiters (CommonMark §6.2);
      // flag ambiguous ones (e.g. non-intraword `*` vs `_`, `**` vs `__`, `<del>`, ambiguous backticks).
      if (active?.inParam && (tag === 'em' || tag === 'i' || tag === 'strong' || tag === 'b' || tag === 'del' || tag === 's')) {
        const prevChar = active.lastChar
        const nextChar = nextVisibleChar(current, root, skipSelector)
        const body = [...(current.childNodes || [])].map((child) => walk(child, active)).join('')
        if (!body) {
          active.ambiguous = true
          return body
        }
        if ((tag === 'em' || tag === 'i') && (isAsciiWord(prevChar) || isAsciiWord(nextChar))) {
          const out = '*' + body + '*'
          noteChar(out, active)
          return out
        }
        if ((tag === 'strong' || tag === 'b') && (isAsciiWord(prevChar) || isAsciiWord(nextChar))) {
          const out = '**' + body + '**'
          noteChar(out, active)
          return out
        }
        active.ambiguous = true
        return body
      }
      if (tag === 'code') {
        if (!active?.inParam) return [...(current.childNodes || [])].map((child) => walk(child, null)).join('')
        const body = [...(current.childNodes || [])].map((child) => walk(child, null)).join('')
        if (body && !body.includes('`') && body.trim() === body) {
          const out = '`' + body + '`'
          noteChar(out, active)
          return out
        }
        active.ambiguous = true
        noteChar(body, active)
        return body
      }
      const body = [...(current.childNodes || [])].map((child) => walk(child, active)).join('')
      const out = block.test(tag) ? '\n' + body + '\n' : body
      if (block.test(tag)) noteChar('\n', active)
      return out
    }
    return walk(root).replace(/[ \t]*\n[ \t]*(?:\n[ \t]*)+/g, '\n\n').trim()
  }
  const dsmlHasCorruptedMarkdown = (root) => {
    if (!root || !root.childNodes || !root.querySelector?.(DSML_INLINE_MARKDOWN_SELECTOR)) return false
    if (!DSML_MARKUP.test(String(root.textContent || ''))) return false
    const skip = ['.sr-only', PAGE.assistantReplyStatusSelector].filter(Boolean).join(', ')
    const dsmlState = { inParam: false, ambiguous: false, lastChar: '' }
    readVisibleReplyText(root, skip, dsmlState)
    return dsmlState.ambiguous
  }
  const readReplySectionText = (root) => {
    if (!root) return ''
    // Screen-reader badges lacking the announcement prefix (e.g. Claude's "running"
    // status) still appear in `innerText`; read non-sr text when `.sr-only` is present.
    // Rendered math nodes and DSML inline Markdown nodes are walked so delimiters round-trip safely.
    const skip = ['.sr-only', PAGE.assistantReplyStatusSelector].filter(Boolean).join(', ')
    const hasMath = !!root.querySelector?.('.katex-display, .katex, math')
    const hasDsmlInline = DSML_MARKUP.test(String(root.textContent || '')) && !!root.querySelector?.(DSML_INLINE_MARKDOWN_SELECTOR)
    const dsmlState = hasDsmlInline ? { inParam: false, ambiguous: false, lastChar: '' } : null
    const text = (root.querySelector?.(skip) || hasMath || hasDsmlInline || hasGeminiViewerCodeBlock(root) || hasCollapsedAiStudioProtocolCode(root)) && root.childNodes
      ? readVisibleReplyText(root, skip, dsmlState)
      : String(root.innerText || '')
    const leadingText = PAGE.assistantReplyAnnouncementPrefix ? text.trimStart() : text
    const announcement = replyAnnouncementOf(root, leadingText)
    let reply = announcement ? leadingText.slice(announcement.length).trimStart() : text
    const thinkingStatus = assistantThinkingStatus || (PAGE.assistantThinkingStatusPattern ? new RegExp(PAGE.assistantThinkingStatusPattern) : null)
    if (thinkingStatus) reply = reply.replace(thinkingStatus, '')
    // Keep the caption in the Markdown capture so the focus view can show it as reasoning.
    const stripped = assistantThinkingPrefix ? reply.replace(assistantThinkingPrefix, '') : reply
    // Prefer the verbatim unrendered DeepSeek response when passively captured for this turn,
    // so Markdown italic/KaTeX/backticks never alter DSML command text.
    if (PAGE.rawResponseCapture === 'deepseek' && DSML_MARKUP.test(stripped)) {
      const rawMatch = findMatchingRawDeepSeekReply(stripped)
      if (rawMatch) {
        const normalized = normalizeDsmlToolCalls(rawMatch)
        return DSML_MARKUP.test(normalized) ? rawMatch : normalized
      }
    }
    return dsmlState?.ambiguous ? stripped : normalizeDsmlToolCalls(stripped)
  }
  const readReplyText = (node) => {
    const roots = replySectionsOf(node)
    if (roots.length === 0) return ''
    if (roots.length === 1) return readReplySectionText(roots[0])
    return roots.map(root => readReplySectionText(root).trim()).filter(Boolean).join('\n\n')
  }

  // Code preserves JSON escapes; prose has already passed through Markdown.
  // Read only the final-answer root, never the turn's reasoning or citations.
  const readCommandText = (node) => {
    const root = replyRootOf(node)
    let rendered = readReplyText(node)
    let blocks = root ? [...root.querySelectorAll('pre')] : []
    if (PAGE.assistantReplyHasSections && root && root !== node) {
      const excluded = ['blockquote', 'q', 'cite', '.sr-only', '[hidden]', '[inert]', '[aria-hidden="true"]',
        ...(PAGE.focus?.reasoningSelectors || [])].join(', ')
      const section = [...node.querySelectorAll(PAGE.assistantReplySelectors.join(', '))]
        .findLast(item => isVisibleElement(item) && !item.closest(excluded))
      if (section && !root.contains(section) && (root.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING)) {
        const lastBlock = [...section.querySelectorAll('pre')].findLast(item => isVisibleElement(item) && !item.closest(excluded))
        const code = (lastBlock?.querySelector('code') || lastBlock)?.textContent || ''
        // Claude can place narration first and the command in a later answer section.
        // Extend the command read only when the section's last code block is command-shaped.
        if (/^\s*\{\s*["']command["']\s*:/.test(code)) {
          rendered = readVisibleReplyText(section, excluded)
          blocks = [lastBlock]
        }
      }
    }
    const block = blocks.findLast(item => /"command"\s*:/.test(String(item.textContent || '')))
    const viewerHost = PAGE.focus?.modelSettings?.kind === 'gemini' ? block?.closest?.('code-block') : null
    const viewer = viewerHost ? geminiViewerCodeBlockOf(viewerHost) : null
    const sourceBlock = viewer ? viewer.pre : block
    const collapsed = aiStudioCollapsedProtocolCodeOf(block)
    const visible = collapsed !== null ? collapsed.trim() : viewer ? viewer.text.trim() : String(block?.innerText || '')
    const position = visible ? rendered.lastIndexOf(visible) : -1
    // Do not let an earlier code block hide a later malformed prose request.
    return sourceBlock && position >= 0 && !/"(?:command|background)"/.test(rendered.slice(position + visible.length))
      ? { text: normalizeDsmlToolCalls(collapsed !== null ? collapsed : String((sourceBlock.querySelector('code') || sourceBlock).textContent || '')), source: 'code' }
      : { text: rendered, source: 'rendered' }
  }

  /** Capture before clicking Send. Virtual row positions are a per-send baseline, never durable IDs. */
  const computerBaselineOf = () => {
    const attributes = messageIdAttrs()
    const positions = !attributes.length && PAGE.fileTurnPositionAttr ? queryAllAssistant()
      .map(node => fileTurnPositionNode(node)?.getAttribute(PAGE.fileTurnPositionAttr)).filter(Boolean) : []
    // Native message attributes include hidden cached turns. A generic HTML id is
    // only evidence on message elements.
    const ids = attributes.flatMap(attribute => {
      const nodes = attribute === 'id' ? queryAll([...PAGE.messageSelectors, ...PAGE.assistantSelectors])
        : [...document.querySelectorAll('[' + attribute + ']')]
      return nodes.map(node => node.getAttribute(attribute)).filter(Boolean)
    })
    const imageTurnAttr = PAGE.answerImages?.turnIdAttr
    const imageTurnIds = imageTurnAttr ? new Set(queryAll(['[' + imageTurnAttr + ']'])
      .map(node => answerImageTurnId(node.getAttribute(imageTurnAttr))).filter(Boolean)) : null
    const users = PAGE.computerUseRequests && PAGE.computerPositionUserBoundary
      ? fileUserTurns().filter(isVisibleElement).map(fileUserTurnPosition).filter(position => position !== null) : []
    return { path: location.pathname, positions: new Set(positions), maxPosition: positions.length && positions.every(value => /^\d+$/.test(value))
      ? Math.max(...positions.map(Number)) : null, ids: new Set(ids),
      ...(imageTurnIds ? { imageTurnIds } : {}),
      ...(PAGE.computerPositionUserBoundary ? { maxUserPosition: users.length ? Math.max(...users) : null } : {}) }
  }

  /**
   * Preserve code bytes while excluding quoted material and the measured reasoning subtree.
   *
   * Code-block chrome is excluded too. DeepSeek's banner now labels its controls 复制／下载 and
   * need not use `<button>` for them; on 2026-10-26 two valid requests were read longer than the
   * visible reply and rejected as ambiguous, since a request with any extra text never runs.
   */
  const readComputerText = (node) => {
    const selectors = PAGE.assistantReplySelectors
    // Gemini's measured message-content is already the answer. Its thinking
    // panel is outside that element.
    const root = selectors.length
      ? selectors.map(selector => node.matches(selector) ? node : node.querySelector(selector)).find(Boolean)
      : PAGE.assistantSelectors.some(selector => node.matches(selector)) ? node : null
    const sectionExclusions = '[hidden], [inert], [aria-hidden="true"]'
    const ignored = PAGE.computerReplyIgnoreSelectors || []
    const excluded = element => element.matches('blockquote, q, cite, script, style, button, [role="button"], svg') ||
      ignored.some(selector => element.matches(selector)) ||
      element.matches(sectionExclusions) ||
      ((PAGE.assistantReplyHasSections || PAGE.computerReplyAllRoots) && !isVisibleElement(element) && !hasCollapsedAiStudioProtocolCode(element)) ||
      (PAGE.focus?.reasoningSelectors || []).some(selector => element.matches(selector))
    const visit = element => {
      if (element.nodeType === 3) {
        const text = element.nodeValue || ''
        return /^(?:json|复制|复制代码|下载|copy|copy code|download)$/i.test(text.trim()) ? '' : text
      }
      if (element.nodeType !== 1 || excluded(element)) return ''
      const viewer = geminiViewerCodeBlockOf(element)
      if (viewer) return '\n' + viewer.text + '\n'
      const collapsed = aiStudioCollapsedProtocolCodeOf(element)
      if (collapsed !== null) return '\n' + collapsed + '\n'
      if (element.tagName === 'PRE') {
        const code = element.querySelector('code')
        if (code && excluded(code)) return ''
        return '\n' + (code ? code.textContent : [...element.childNodes].map(visit).join('')) + '\n'
      }
      return '\n' + [...element.childNodes].map(visit).join('') + '\n'
    }
    const read = element => normalizeDsmlToolCalls(visit(element).trim())
    if (!PAGE.assistantReplyHasSections && !PAGE.computerReplyAllRoots) return root ? read(root) : ''
    // Claude's later visible answer sections can follow a separate narration block.
    const nonAnswer = ['blockquote', 'q', 'cite', sectionExclusions, ...ignored, ...(PAGE.focus?.reasoningSelectors || [])].join(', ')
    const sections = selectors.map(selector => [...node.querySelectorAll(selector)].filter(section =>
      isVisibleElement(section) && !section.closest(nonAnswer))).find(matches => matches.length > 0) || []
    if (PAGE.computerReplyAllRoots) return sections.map(read).filter(Boolean).join('\n')
    if (!sections.length) {
      return !root && (PAGE.assistantRoleSelectors || []).some(selector => node.matches(selector)) ? read(node) : ''
    }
    const texts = sections.map(read)
    const lastSection = sections.at(-1), last = texts.at(-1)
    const lastBlock = [...lastSection.querySelectorAll('pre')].findLast(block => isVisibleElement(block) && !block.closest(nonAnswer))
    if (lastBlock) {
      const code = String((lastBlock.querySelector('code') || lastBlock).textContent || '').trim()
      if (code && last.endsWith(code) && looksLikeComputerReply(code) && !texts.slice(0, -1).some(looksLikeComputerReply)) return last
    }
    return texts.filter(Boolean).join('\n')
  }

  /**
   * A chart as Markdown: its title, its accessible data points and its caption. Walking its
   * DOM instead spelled out the SVG's axis ticks and tooltip ("CPU内存0%25%…1234…") and then
   * the screen-reader list, line by line. The interactive chart stays in the original view.
   */
  const chartMarkdown = (root, chart) => {
    // The card's own heading when it has one (the 2026-10-22 screenshot shows it inside the
    // card); the section's aria-label otherwise.
    const titleCandidates = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"], strong, b, p, span')]
    const heading = collapse(titleCandidates.find(element =>
      !element.closest('svg, ul, button') && !(chart.captionSelector && element.matches(chart.captionSelector)) &&
      (!['P', 'SPAN'].includes(element.tagName) || element.getAttribute('data-d-default-strong') !== null ||
        Number.parseFloat(getComputedStyle(element).fontWeight) >= 600))?.textContent || '')
    const named = heading || collapse(root.querySelector(chart.titleSelector)?.getAttribute('aria-label') || '')
    // The section's label can be just a type word ("图表 图表", 2026-10-22) while the real title
    // is a heading above the card that is already written out; such a label is no title.
    const title = /^(?:图表|chart)(?:\s+(?:图表|chart))*$/i.test(named) ? '' : named
    const points = [...root.querySelectorAll(chart.dataItemSelector)].map((item) => collapse(item.textContent)).filter(Boolean)
    const caption = chart.captionSelector ? collapse(root.querySelector(chart.captionSelector)?.textContent || '') : ''
    const lines = [title ? '> 📊 **' + title + '**（图表，可在原始视图中交互查看）' : '> 📊 图表（可在原始视图中交互查看）',
      ...(points.length ? ['>', ...points.map((point) => '> - ' + point)] : []),
      ...(caption ? ['>', '> ' + caption] : [])]
    // A machine-readable copy for the focus view, which draws the chart from it. An HTML
    // comment: invisible wherever Markdown is rendered, so the quote above stays the fallback.
    const data = chartData(points)
    // Recharts exposes the rendered series kind. Unknown, mixed and stacked charts
    // stay data tables rather than acquiring an invented line-chart trend.
    const bars = [...root.querySelectorAll('.recharts-bar')]
    const linesPresent = !!root.querySelector('.recharts-line')
    const other = !!root.querySelector('.recharts-area, .recharts-pie, .recharts-scatter, .recharts-radar, .recharts-radial-bar')
    const coordinates = [...root.querySelectorAll('.recharts-rectangle')].map(element => ({
      x: Number.parseFloat(element.getAttribute('x')), y: Number.parseFloat(element.getAttribute('y')),
      height: Number.parseFloat(element.getAttribute('height')) }))
    // Horizontal bars share x rather than y. Redraw only confirmed vertical bars
    // with a common zero baseline, including charts containing negative values.
    const vertical = data && coordinates.length === data.rows.length && coordinates.every(point =>
      Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.height)) &&
      new Set(coordinates.map(point => point.x)).size === coordinates.length && coordinates.every((point, index) =>
        Math.abs(point.y + (data.rows[index].values[0] >= 0 ? point.height : 0) -
          (coordinates[0].y + (data.rows[0].values[0] >= 0 ? coordinates[0].height : 0))) < 1)
    const kind = !other && !linesPresent && bars.length === 1 && data?.series.length === 1 && vertical ? 'bar' :
      !other && !bars.length && linesPresent ? 'line' : 'table'
    const marker = data ? '<!--focus-chart ' + JSON.stringify({ title, caption, kind, ...data }).replace(/</g, '\\u003c').replace(/--/g, '\\u002d\\u002d') + ' -->\n' : ''
    return '\n\n' + marker + lines.join('\n') + '\n\n'
  }

  /**
   * Parse accessible data points such as "周一: 数值 12" or "1: CPU 20%, 内存 50.9%" into
   * series. All-or-nothing: if any point does not parse, or the points disagree on their
   * series, there is no chart and the quoted list is all that is shown.
   */
  const chartData = (points) => {
    if (points.length < 1 || points.length > 200) return null
    const series = []
    const rows = []
    for (const point of points) {
      const split = point.search(/[:：]/)
      if (split <= 0) return null
      const label = point.slice(0, split).trim()
      const parts = point.slice(split + 1).split(/[,，;；]/).map((part) => part.trim()).filter(Boolean)
      if (!label || !parts.length) return null
      const values = []
      for (const part of parts) {
        const match = /^(.*?)\s*(-?\d+(?:\.\d+)?)\s*(%|[A-Za-z]{1,6})?$/.exec(part)
        if (!match) return null
        const value = Number(match[2])
        if (!Number.isFinite(value)) return null
        values.push({ name: match[1].trim(), value, unit: match[3] || '' })
      }
      if (!rows.length) values.forEach((value) => series.push({ name: value.name || '数值', unit: value.unit }))
      else if (values.length !== series.length || values.some((value, index) => (value.name || '数值') !== series[index].name || value.unit !== series[index].unit)) return null
      rows.push({ label, values: values.map((value) => value.value) })
    }
    return series.length <= 6 ? { series, rows } : null
  }

  /** Measured DIL radio cards. Preserve native values/labels; never execute page markup. */
  const smartUiCardsOf = (node) => {
    const rules = PAGE.focus?.smartUi
    if (!rules) return []
    const answer = replyRootOf(node)
    if (!answer) return []
    const roots = [...(answer.matches(rules.rootSelector) ? [answer] : []), ...answer.querySelectorAll(rules.rootSelector)]
    return roots.flatMap(dil => {
      const sourceMessageId = dil.getAttribute(rules.sourceIdAttr)
      if (!sourceMessageId || sourceMessageId !== messageIdOf(node)) return []
      // A card may ask several questions (one radiogroup each) above one shared submit button
      // (user screenshot 2026-11-07). A group's nearest bordered box can then be a per-question
      // box without the button, so climb to the bordered box that holds an action.
      const cardOf = group => {
        let card = group.closest(rules.cardSelector)
        while (card && dil.contains(card) && !card.querySelector(rules.actionSelector)) card = card.parentElement?.closest(rules.cardSelector) || null
        return card
      }
      let cards = [...new Set([...dil.querySelectorAll(rules.groupSelector)].map(cardOf))]
        .filter(card => card && dil.contains(card) && card.closest(rules.rootSelector) === dil)
      cards = cards.filter(card => !cards.some(other => other !== card && other.contains(card))).slice(0, 8)
      const labels = [...dil.querySelectorAll('label')]
      return cards.flatMap((element, index) => {
        const groupElements = [...element.querySelectorAll(rules.groupSelector)].filter(group => !group.parentElement?.closest(rules.groupSelector))
        if (groupElements.length < 1 || groupElements.length > 8) return []
        const buttons = [...element.querySelectorAll(rules.actionSelector)]
        if (buttons.length < 1 || buttons.length > 4) return []
        const multiple = groupElements.length > 1
        const title = collapse(element.querySelector('h1, h2, h3, h4, h5, h6')?.textContent).slice(0, 500)
        // Unmeasured: how DIL names each question. Prefer ARIA, else the nearest text block
        // before the group inside the card (stopping at another group or the actions).
        const groupLabelOf = group => {
          const own = collapse(group.getAttribute('aria-label'))
          if (own || !multiple) return own
          const ids = String(group.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
          const labelled = collapse(ids.map(id => document.getElementById(id)?.textContent || '').join(' '))
          if (labelled) return labelled
          const blocks = sibling => sibling.matches(rules.groupSelector) || !!sibling.querySelector(rules.groupSelector) ||
            sibling.matches(rules.actionSelector) || !!sibling.querySelector(rules.actionSelector)
          for (let at = group; at && at !== element; at = at.parentElement) {
            for (let sibling = at.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
              if (blocks(sibling)) return ''
              const value = collapse(sibling.textContent)
              if (value) return value === title ? '' : value
            }
          }
          return ''
        }
        const controls = []
        const groups = []
        for (const group of groupElements) {
          const groupControls = [...group.querySelectorAll(rules.optionSelector)]
          if (groupControls.length < 2 || groupControls.length > 32) return []
          const options = groupControls.map(control => {
            const labelNode = control.closest('label') || labels.find(label => label.htmlFor === control.id)
            const label = collapse(labelNode?.textContent || control.getAttribute('aria-label') || control.textContent)
            const candidateTitle = collapse(labelNode?.querySelector('strong, b, [data-d-default-strong]')?.textContent).slice(0, 500)
            const optionTitle = label.startsWith(candidateTitle) ? candidateTitle : ''
            return { value: control.getAttribute('value') || '', label: label.slice(0, 3000), title: optionTitle,
              description: optionTitle && label.startsWith(optionTitle) ? label.slice(optionTitle.length).trim().slice(0, 3000) : '',
              selected: control.getAttribute('aria-checked') === 'true', disabled: controlDisabled(control) }
          })
          if (options.some(option => !option.value || option.value.length > 500 || !option.label) ||
            new Set(options.map(option => option.value)).size !== options.length || options.filter(option => option.selected).length > 1) return []
          controls.push(groupControls)
          groups.push({ label: groupLabelOf(group).slice(0, 500), disabled: controlDisabled(group), options })
        }
        const actions = buttons.map(button => ({ label: collapse(button.textContent).slice(0, 500), disabled: controlDisabled(button) }))
        if (actions.some(button => !button.label)) return []
        const pairs = groups.map(group => group.options.map(option => [option.value, option.label]))
        // A single-question card keeps its earlier signature.
        const identity = JSON.stringify([multiple ? pairs : pairs[0], actions.map(action => action.label)])
        let hash = 2166136261
        for (let at = 0; at < identity.length; at++) hash = Math.imul(hash ^ identity.charCodeAt(at), 16777619)
        let description = collapse(element.querySelector(':scope > p')?.textContent).slice(0, 3000)
        if (groups.some(group => group.label && group.label === description)) description = ''
        const data = { version: 2, sourceMessageId, index, signature: (hash >>> 0).toString(16).padStart(8, '0'), title, description,
          disabled: groups.every(group => group.disabled), groups, buttons: actions }
        return [{ element, controls, buttons, data }]
      })
    })
  }
  const smartUiMarkdown = data => {
    const json = JSON.stringify(data).replace(/</g, '\\u003c')
    const fallback = [data.title, data.description, ...data.groups.flatMap(group => [group.label,
      ...group.options.map(option => (option.selected ? '[x] ' : '[ ] ') + option.label)]), ...data.buttons.map(button => button.label)]
      .filter(Boolean).join('\n').split('\n').map(line => '> ' + line).join('\n')
    return '\n\n<!--focus-ui ' + json + ' -->\n' + fallback + '\n\n'
  }

  // Reuse copies across focus polling; weak keys release them with their native image elements.
  const focusLayoutImageCopies = new WeakMap()
  const copyRenderedImage = (image, source, limit) => {
    const width = image.naturalWidth, height = image.naturalHeight
    if (!image.complete || width <= 0 || height <= 0 || limit < 1024) return ''
    const saved = focusLayoutImageCopies.get(image)
    if (saved?.source === source && saved.width === width && saved.height === height && saved.limit === limit) return saved.value
    let value = ''
    try {
      const canvas = document.createElement('canvas')
      for (const edge of [1600, 1024, 640, 400]) {
        const scale = Math.min(1, edge / width, edge / height)
        canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale))
        const context = canvas.getContext('2d')
        if (!context) break
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        const png = canvas.toDataURL('image/png')
        if (png.length <= limit && png.startsWith('data:image/png;base64,')) { value = png; break }
        const webp = canvas.toDataURL('image/webp', .85)
        if (webp.length <= limit && /^data:image\/(?:webp|png);base64,/.test(webp)) { value = webp; break }
      }
    } catch { /* A cross-origin image may not expose its decoded pixels. */ }
    focusLayoutImageCopies.set(image, { source, width, height, limit, value })
    return value
  }

  // User-measured DIL file entries are pressable spans, with no downloadable href.
  const focusNativeFileLinksOf = node => {
    const rules = PAGE.focus?.files, smart = PAGE.focus?.smartUi, root = rules && smart ? replyRootOf(node) : null
    const sourceMessageId = root ? messageIdOf(node) : ''
    if (!root || !/^[a-zA-Z0-9_:-]{1,160}$/.test(sourceMessageId)) return []
    return [...root.querySelectorAll(rules.nativeLinkSelector)].filter(element => {
      const scope = element.closest(smart.rootSelector), label = collapse(element.textContent)
      return scope?.getAttribute(smart.sourceIdAttr) === sourceMessageId && isVisibleElement(element)
        && !element.closest('pre, code, a, button, [contenteditable="true"]') && !element.hasAttribute('href')
        && element.getAttribute('aria-disabled') !== 'true' && typeof element.onclick === 'function'
        && label.length > 0 && label.length <= 1000 && /下载|download|预览|preview/i.test(label + ' ' + (element.getAttribute('aria-label') || ''))
    }).slice(0, 100).map((element, nativeIndex) => {
      const label = collapse(element.textContent), identity = JSON.stringify([label, element.getAttribute('aria-label'), element.getAttribute('data-d-component')])
      let hash = 2166136261
      for (let at = 0; at < identity.length; at++) hash = Math.imul(hash ^ identity.charCodeAt(at), 16777619)
      return { element, data: { sourceMessageId, nativeIndex, signature: (hash >>> 0).toString(16).padStart(8, '0'), label } }
    })
  }
  const focusNativeFileHref = data => '#web2term-native-file=' + encodeURIComponent(JSON.stringify(data))
    .replace(/[!'()*]/g, value => '%' + value.charCodeAt(0).toString(16).toUpperCase())
  const focusFileLinkElement = (node, request) => {
    if (request.href === undefined) {
      const entries = focusNativeFileLinksOf(node).filter(item => item.data.signature === request.signature && item.data.label === request.label)
      return entries.length === 1 && entries[0].data.nativeIndex === request.nativeIndex ? entries[0].element : null
    }
    const root = replyRootOf(node)
    if (!root) return null
    const links = [...(root.matches('a[href]') ? [root] : []), ...root.querySelectorAll('a[href]')].filter(link => {
      if (link.closest('pre, code') || !isVisibleElement(link) || link.getAttribute('aria-disabled') === 'true' || collapse(link.textContent) !== request.label) return false
      const raw = link.getAttribute('href') || ''
      if (!/^sandbox:\/(?!\/)/i.test(raw) || /[\u0000-\u001f\u007f]/.test(raw)) return false
      try { return new URL(raw).href === request.href } catch (_) { return false }
    })
    return links.length === 1 ? links[0] : null
  }
  const focusFileViewersOf = () => {
    const rules = PAGE.focus?.files
    if (!rules) return []
    return [...document.querySelectorAll(rules.viewerSelector)].filter(isVisibleElement).flatMap(panel => {
      const header = panel.querySelector(rules.headerSelector), fileName = panel.getAttribute('aria-label') || ''
      if (!header || !panel.querySelector('iframe') || !/^[^\\/\u0000-\u001f\u007f]{1,240}$/.test(fileName) || ['.', '..'].includes(fileName)) return []
      const buttons = [...header.querySelectorAll('button[aria-label]')]
      // A label is one string or one per UI language.
      const downloadLabels = [].concat(rules.downloadLabel), closeLabels = [].concat(rules.closeLabel)
      const download = buttons.filter(button => downloadLabels.includes(button.getAttribute('aria-label')))
      const close = buttons.filter(button => closeLabels.some(label => label && (button.getAttribute('aria-label') || '').includes(label)))
      if (download.length !== 1) return []
      const identity = panel.getAttribute('data-tab-id') || panel.id || fileName
      let hash = 2166136261
      for (let at = 0; at < identity.length; at++) hash = Math.imul(hash ^ identity.charCodeAt(at), 16777619)
      return [{ panel, download: download[0], close: close.length === 1 ? close[0] : null,
        fileName, signature: (hash >>> 0).toString(16).padStart(8, '0') }]
    })
  }

  /** A bounded presentation tree, read from native DIL boxes, images, lists, tables and vector icons. */
  const smartUiLayoutsOf = node => {
    const rules = PAGE.focus?.smartUi, answer = rules ? replyRootOf(node) : null
    if (!answer) return []
    const roots = [...(answer.matches(rules.rootSelector) ? [answer] : []), ...answer.querySelectorAll(rules.rootSelector)]
    const nativeFiles = PAGE.focus?.files ? focusNativeFileLinksOf(node) : []
    const citations = PAGE.focus?.citations ? focusCitationGroupsOf(node) : []
    const allowed = new Set(['div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'small',
      'ul', 'ol', 'li', 'hr', 'br', 'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'code', 'a', 'img', 'figure', 'figcaption',
      'svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse'])
    const ignored = new Set(['script', 'style', 'iframe', 'object', 'embed', 'video', 'audio', 'canvas', 'link', 'meta', 'foreignobject', 'use', 'animate', 'set'])
    const inlineImageOf = (value, limit) => {
      if (typeof value !== 'string' || value.length > limit) return ''
      const parts = /^data:image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)((?:;charset=utf-8|;utf8)?)(;base64)?,([\s\S]+)$/i.exec(value)
      if (!parts) return ''
      if (parts[3]) return /^[A-Za-z0-9+/]+={0,2}$/.test(parts[4]) && parts[4].length % 4 !== 1 ? value : ''
      if (parts[1].toLowerCase() !== 'svg+xml') return ''
      try {
        const svg = decodeURIComponent(parts[4])
        if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s/>]/i.test(svg) || /<!DOCTYPE|<!ENTITY/i.test(svg)) return ''
        const src = 'data:image/svg+xml,' + encodeURIComponent(svg)
        return src.length <= limit ? src : ''
      } catch { return '' }
    }
    const urlOf = (value, image = false) => {
      if (typeof value !== 'string' || !value || value.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(value)) return ''
      try {
        const url = new URL(value, location.href)
        if (!image && /^sandbox:\/(?!\/)/i.test(value) && url.protocol === 'sandbox:' && !url.host && url.pathname.startsWith('/')) {
          return '#web2term-file=' + encodeURIComponent(url.href)
        }
        return (image ? url.protocol === 'https:' : ['https:', 'http:'].includes(url.protocol)) && url.hostname && !url.username && !url.password ? url.href : ''
      } catch { return '' }
    }
    const imageOf = (image, limit) => {
      const candidates = [image.currentSrc, image.src, image.getAttribute('src'), image.getAttribute('data-src')]
      const origin = new URL(location.href).origin
      for (const source of candidates) {
        if (typeof source !== 'string' || !source) continue
        const inline = inlineImageOf(source, limit)
        if (inline) return inline
        const remote = urlOf(source, true)
        let temporary = false
        try { const url = new URL(source); temporary = url.protocol === 'blob:' && url.origin === origin } catch {}
        const oversized = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/i.test(source)
        if (!remote && !temporary && !oversized) continue
        // Copy only decoded native pixels. No fetch, navigation or access to another session is needed.
        const value = copyRenderedImage(image, source, limit)
        if (value) return value
        if (remote) return remote
      }
      return ''
    }
    const length = value => /^(?:0|auto|normal|none|\d+(?:\.\d+)?(?:px|%|rem|em))$/.test(value) && (!/^\d/.test(value) || parseFloat(value) <= 2000)
    const pixels = value => Number.parseFloat(value) || 0
    const rgba = value => {
      const raw = String(value), values = raw.match(/-?(?:\d*\.)?\d+(?:e[+-]?\d+)?/gi)?.map(Number) || []
      if (raw.startsWith('color(srgb ')) for (let index = 0; index < 3; index++) values[index] = Math.max(0, Math.min(1, values[index])) * 255
      return { values, clear: value === 'transparent' || (values.length === 4 && values[3] === 0) }
    }
    const colorTone = (value, neutral, background = false) => {
      const { values } = rgba(value), [r, g, b] = values
      if (values.length < 3) return neutral
      const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min
      if (delta <= 25) return neutral
      const hue = ((max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4) * 60 + 360) % 360
      const tone = hue >= 70 && hue < 165 ? '$success' : hue >= 25 && hue < 70 ? '$warning' : hue < 25 || hue >= 345 ? '$danger' : '$accent'
      return background && ((values[3] ?? 1) < .5 || (max + min) / 2 > 190) ? tone + 'Soft' : tone
    }
    const visibleChildren = element => [...element.children].filter(child => {
      const css = getComputedStyle(child)
      return css.display !== 'none' && !['hidden', 'collapse'].includes(css.visibility) && !child.hasAttribute('hidden')
    })
    // Progress can be an ARIA/native control or just two empty painted DIL boxes.
    // Read its value/geometry, then rebuild a local track rather than replaying transforms.
    const progressOf = element => {
      const tag = element.tagName.toLowerCase()
      if (!['div', 'span', 'progress', 'meter'].includes(tag)) return null
      const semantic = ['progress', 'meter'].includes(tag) || ['progressbar', 'meter'].includes(element.getAttribute('role'))
      if (!semantic && (element.children.length !== 1 || collapse(element.textContent) || element.querySelector('img, picture'))) return null
      const css = getComputedStyle(element)
      if (css.display === 'none' || ['hidden', 'collapse'].includes(css.visibility) || element.hasAttribute('hidden')) return null
      const children = visibleChildren(element), fill = children.length === 1 ? children[0] : null
      const fillCss = fill ? getComputedStyle(fill) : null, height = pixels(css.height), width = pixels(css.width)
      if (!semantic && (height <= 2 || height > 24 || width < 32 ||
        rgba(css.backgroundColor).clear || !fillCss || rgba(fillCss.backgroundColor).clear || pixels(fillCss.height) <= 0 ||
        fill.querySelector('svg, input, button, textarea') || collapse(fill.textContent))) return null
      const number = value => value !== null && /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) && Math.abs(Number(value)) <= 1e9 ? Number(value) : null
      const native = ['progress', 'meter'].includes(tag)
      const min = number(element.getAttribute(native ? 'min' : 'aria-valuemin')) ?? 0
      const max = number(element.getAttribute(native ? 'max' : 'aria-valuemax')) ?? (native ? 1 : 100)
      const now = number(element.getAttribute(native ? 'value' : 'aria-valuenow'))
      let measured = null
      if (width > 0 && fillCss) {
        if (!fillCss.transform || fillCss.transform === 'none') measured = pixels(fillCss.width) / width
        else {
          const matrix = /^matrix\(([^)]+)\)$/.exec(fillCss.transform)?.[1].split(',').map(Number)
          if (matrix?.length === 6 && matrix.every(Number.isFinite) && matrix[0] === 1 && matrix[1] === 0 &&
            matrix[2] === 0 && matrix[3] === 1 && matrix[4] <= 0 && matrix[5] === 0) measured = (pixels(fillCss.width) + matrix[4]) / width
        }
      }
      const ratio = now !== null && max > min ? Math.max(0, Math.min(1, (now - min) / (max - min))) :
        measured !== null && measured >= 0 && measured <= 1 ? measured : null
      return { ratio, height: height > 0 && height <= 32 ? height + 'px' : '8px',
        radius: length(css.borderRadius) ? css.borderRadius : '999px',
        label: collapse(element.getAttribute('aria-label')).slice(0, 500),
        tone: fillCss && !rgba(fillCss.backgroundColor).clear ? colorTone(fillCss.backgroundColor, '$muted') :
          colorTone(css.accentColor, colorTone(css.color, '$accent')),
        track: colorTone(css.backgroundColor, '$soft', true) }
    }
    const separator = element => {
      if (element.tagName.toLowerCase() === 'hr') return true
      if (!['div', 'span'].includes(element.tagName.toLowerCase()) || collapse(element.textContent) || element.querySelector('svg, input, button')) return false
      const style = getComputedStyle(element), height = pixels(style.height)
      return pixels(style.borderTopWidth) > 0 || pixels(style.borderBottomWidth) > 0 ||
        (height > 0 && height <= 2 && !rgba(style.backgroundColor).clear)
    }
    const iconList = element => {
      if (!['div', 'section', 'ul', 'ol'].includes(element.tagName.toLowerCase())) return false
      const style = getComputedStyle(element)
      if (style.display.includes('grid') || (style.display.includes('flex') && !style.flexDirection.startsWith('column'))) return false
      const children = [...element.children].filter(child => {
        const css = getComputedStyle(child)
        return css.display !== 'none' && !['hidden', 'collapse'].includes(css.visibility) && !child.hasAttribute('hidden')
      })
      const rows = children.filter(child => {
        if (!collapse(child.textContent) || !child.querySelector('svg') || child.querySelector('h1, h2, table, ul, ol')) return false
        const css = getComputedStyle(child)
        return child.tagName.toLowerCase() === 'li' || (css.display.includes('flex') && css.flexDirection.startsWith('row'))
      })
      // Keep the list boundary, rather than swallowing the answer's headings and prose.
      return rows.length >= 2 && children.every(child => rows.includes(child) || separator(child))
    }
    const layoutGroup = element => {
      if (!['div', 'section', 'article'].includes(element.tagName.toLowerCase()) || element.getAttribute('data-d-component') === 'Text' ||
        element.closest('button, a')) return false
      const style = getComputedStyle(element)
      if (!style.display.includes('grid') && !(style.display === 'flex' && style.flexDirection.startsWith('row'))) return false
      return [...element.children].filter(child => {
        const css = getComputedStyle(child)
        return css.display !== 'none' && !['hidden', 'collapse'].includes(css.visibility) && !child.hasAttribute('hidden') &&
          (collapse(child.textContent) || child.tagName.toLowerCase() === 'img' || child.querySelector('svg, input, img'))
      }).length >= 2
    }
    const geometry = { viewBox: 'viewBox', width: 'width', height: 'height', d: 'd', x: 'x', y: 'y', x1: 'x1', y1: 'y1', x2: 'x2', y2: 'y2',
      cx: 'cx', cy: 'cy', r: 'r', rx: 'rx', ry: 'ry', points: 'points', fill: 'fill', stroke: 'stroke',
      'stroke-width': 'strokeWidth', 'stroke-linecap': 'strokeLinecap', 'stroke-linejoin': 'strokeLinejoin', 'fill-rule': 'fillRule', 'clip-rule': 'clipRule' }
    return roots.flatMap(dil => {
      const sourceMessageId = dil.getAttribute(rules.sourceIdAttr)
      if (!sourceMessageId || sourceMessageId !== messageIdOf(node)) return []
      const candidates = [dil, ...dil.querySelectorAll('[data-d-component], ul, ol')]
      const lists = new Set(candidates.filter(iconList))
      // Markdown loses both SVGs and native text colors. Preserve tables with
      // meaningful colored text, as well as icon tables, with their column alignment.
      const coloredTableText = element => {
        const baseline = getComputedStyle(dil).color
        const pending = [...element.querySelectorAll('th, td')]
        let count = 0
        while (pending.length && ++count <= 600) {
          const current = pending.pop(), tag = current.tagName.toLowerCase()
          if (['a', 'svg', 'script', 'style'].includes(tag) || current.hasAttribute('hidden')) continue
          const computed = getComputedStyle(current)
          if (computed.display === 'none' || ['hidden', 'collapse'].includes(computed.visibility)) continue
          const ownText = [...current.childNodes].some(child => child.nodeType === Node.TEXT_NODE && String(child.nodeValue || '').trim())
          if (ownText && computed.color !== baseline && !rgba(computed.color).clear && colorTone(computed.color, '$text') !== '$text') return true
          pending.push(...current.children)
        }
        return false
      }
      const tables = new Set([...(dil.tagName.toLowerCase() === 'table' ? [dil] : []), ...dil.querySelectorAll('table')]
        .filter(element => element.querySelector('svg') || coloredTableText(element)))
      const galleries = new Set(candidates.filter(element => {
        if (!layoutGroup(element)) return false
        const children = visibleChildren(element)
        return children.length >= 2 && children.length <= 6 && children.every(child =>
          child.tagName.toLowerCase() === 'img' || child.querySelector('img'))
      }))
      const progress = new Map([dil, ...dil.querySelectorAll('div, span, progress, meter')]
        .map(element => [element, progressOf(element)]).filter(([, value]) => value))
      const metrics = new Set(candidates.filter(element => {
        if (!['div', 'section', 'article'].includes(element.tagName.toLowerCase())) return false
        const children = visibleChildren(element)
        // Keep a header, bar and statistics together without absorbing surrounding prose.
        return children.length === 3 && [...progress.keys()].some(bar => children[1] === bar || children[1].contains(bar)) &&
          (layoutGroup(children[0]) || children[0].getAttribute('data-d-component') === 'Text' || /^H[1-6]$/.test(children[0].tagName)) &&
          layoutGroup(children[2])
      }))
      let boxes = [...new Set([...(dil.matches(rules.cardSelector) ? [dil] : []), ...dil.querySelectorAll(rules.cardSelector),
        ...lists, ...tables, ...metrics, ...progress.keys(), ...candidates.filter(layoutGroup)])].filter(element =>
        element.closest(rules.rootSelector) === dil && !element.closest(rules.groupSelector) && !element.querySelector(rules.groupSelector) &&
        !(PAGE.answerCharts && (element.matches(PAGE.answerCharts.rootSelector) || element.querySelector(PAGE.answerCharts.rootSelector))))
      boxes = boxes.filter(element => !boxes.some(parent => parent !== element && parent.contains(element)))
      // DIL also wraps ordinary paragraphs and inline code. Text components alone
      // are not a layout: keep them in Markdown, outside the presentation trees.
      return boxes.slice(0, 8).flatMap(element => {
        if (!isVisibleElement(element)) return []
        const base = getComputedStyle(element), baseColor = base.color
        let count = 0, chars = 0, images = 0, imageChars = 0, failed = false
        const read = (current, parent, depth) => {
          if (++count > 600 || depth > 22) { failed = true; return null }
          if (current.nodeType === Node.TEXT_NODE) {
            const value = String(current.nodeValue || '').replace(/\s+/g, ' ')
            chars += value.length
            if (value.length > 10000 || chars > 40000) { failed = true; return null }
            return value
          }
          if (current.nodeType !== Node.ELEMENT_NODE) return null
          const nativeTag = current.tagName.toLowerCase()
          if (ignored.has(nativeTag)) return null
          const citation = citations.find(item => item.element === current)
          if (citation) {
            chars += citation.data.label.length
            if (chars > 40000) { failed = true; return null }
            return { tag: 'a', attrs: { href: focusCitationHref(citation.data) }, children: [citation.data.label] }
          }
          const computed = getComputedStyle(current)
          if (computed.display === 'none' || ['hidden', 'collapse'].includes(computed.visibility) || current.hasAttribute('hidden')) return null
          const bar = progress.get(current)
          if (bar) {
            const attrs = { role: 'progressbar', ...(bar.label ? { 'aria-label': bar.label } : {}),
              ...(bar.ratio !== null ? { 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(bar.ratio * 10000) / 100) } : {}) }
            return { tag: 'div', attrs, style: { display: 'block', width: '100%', height: bar.height, borderRadius: bar.radius,
              overflow: 'hidden', backgroundColor: bar.track, flexShrink: '0' },
            children: bar.ratio === null ? [] : [{ tag: 'div', style: { width: Math.round(bar.ratio * 10000) / 100 + '%',
              height: '100%', borderRadius: bar.radius, backgroundColor: bar.tone } }] }
          }
          const divider = separator(current)
          const nativeFile = nativeFiles.find(item => item.element === current)
          const href = nativeFile ? focusNativeFileHref(nativeFile.data) : nativeTag === 'a' ? urlOf(current.href || current.getAttribute('href')) : ''
          const tag = current.getAttribute('data-markdown-copy') === 'inline-code' ? 'code' :
            nativeFile ? 'a' : nativeTag === 'a' && !href ? 'span' : allowed.has(nativeTag) ? nativeTag :
            nativeTag === 'button' || nativeTag === 'input' || nativeTag === 'textarea' ? 'span' : 'div'
          const result = { tag }, style = {}, attrs = {}
          const put = (key, value) => { if (value) style[key] = value }
          if (href) attrs.href = href
          if (computed.overflow === 'hidden') put('overflow', 'hidden')
          if (['flex', 'inline-flex', 'grid', 'inline-grid', 'inline-block', 'contents', 'table', 'table-row', 'table-cell'].includes(computed.display)) put('display', computed.display)
          if (computed.display.includes('flex') || computed.display.includes('grid')) {
            for (const key of ['flexDirection', 'flexWrap', 'alignItems', 'justifyContent']) put(key, computed[key])
          }
          for (const key of ['alignSelf', 'flexGrow', 'flexShrink']) if (computed[key] && !['auto', '0', '1'].includes(computed[key])) put(key, computed[key])
          // A grow value of one is significant even though shrink defaults to one.
          if (computed.flexGrow === '1') put('flexGrow', '1')
          if (computed.flexShrink === '0') put('flexShrink', '0')
          for (const key of ['flexBasis', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'rowGap', 'columnGap']) {
            const value = computed[key]
            if (value && !['auto', 'none', 'normal', '0px', '0%'].includes(value) && length(value)) put(key, value)
            if (key === 'flexBasis' && value === '0%') put(key, value)
          }
          for (const key of ['width', 'height']) {
            const value = current.style?.getPropertyValue(key) || ''
            if (current !== element && value && length(value)) put(key, value)
            else if (nativeTag === 'svg' && length(computed[key])) put(key, computed[key])
            else if (key === 'width' && current !== element && parent?.display.includes('flex') && parent.flexDirection === 'row' && computed.flexShrink === '0' && length(computed.width)) put(key, computed.width)
          }
          // Native Divider can be an empty div with a one-pixel background, not a border.
          if (divider && pixels(computed.height) > 0 && pixels(computed.height) <= 2 && length(computed.height)) put('height', computed.height)
          for (const key of ['gridColumn', 'gridRow']) if (computed[key] && /^(?:[1-9]|span [1-8])(?: \/ (?:auto|[1-9]|span [1-8]))?$/.test(computed[key])) put(key, computed[key])
          if (computed.display.includes('grid')) {
            const explicit = current.style?.getPropertyValue('grid-template-columns') || ''
            if (/^repeat\([1-8],\s*minmax\(0(?:px)?,\s*1fr\)\)$/.test(explicit)) put('gridTemplateColumns', explicit)
            else {
              const columns = computed.gridTemplateColumns.split(/\s+/)
              if (columns.length <= 8 && columns.every(value => /^\d+(?:\.\d+)?px$/.test(value))) {
                const total = columns.reduce((sum, value) => sum + pixels(value), 0)
                if (total > 0) put('gridTemplateColumns', columns.map(value => Math.max(.001, Math.round(pixels(value) / total * 1000) / 1000) + 'fr').join(' '))
              }
            }
          }
          for (const key of ['padding', 'margin']) {
            if (current === element && key === 'margin') continue
            const values = ['Top', 'Right', 'Bottom', 'Left'].map(side => computed[key + side] || '0px')
            if (values.every(length) && values.some(value => value !== '0px')) put(key, values.every(value => value === values[0]) ? values[0] : values.join(' '))
          }
          const borders = ['Top', 'Right', 'Bottom', 'Left'].map(side => computed['border' + side + 'Width'] || '0px')
          if (borders.every(length) && borders.some(value => pixels(value) > 0)) {
            put('borderWidth', borders.every(value => value === borders[0]) ? borders[0] : borders.join(' '))
            put('borderStyle', ['solid', 'dashed', 'dotted'].includes(computed.borderTopStyle) ? computed.borderTopStyle : 'solid')
            put('borderColor', '$border')
          }
          const radii = String(computed.borderRadius || '').split(/\s+/).map(value => /^\d+(?:\.\d+)?px$/.test(value) ? Math.min(999, pixels(value)) + 'px' : value)
          if (radii.every(length) && radii.some(value => pixels(value) > 0)) put('borderRadius', radii.join(' '))
          for (const key of ['fontSize', 'lineHeight']) if ((!parent || computed[key] !== parent[key]) && length(computed[key])) put(key, computed[key])
          if ((!parent || computed.fontWeight !== parent.fontWeight) && /^[1-9]00$/.test(computed.fontWeight)) put('fontWeight', computed.fontWeight)
          if (computed.fontStyle === 'italic') put('fontStyle', 'italic')
          if (['center', 'right', 'end'].includes(computed.textAlign) ||
            (['th', 'td'].includes(tag) && ['left', 'start'].includes(computed.textAlign))) put('textAlign', computed.textAlign)
          if (['pre-wrap', 'pre-line', 'nowrap'].includes(computed.whiteSpace)) put('whiteSpace', computed.whiteSpace)
          if (!parent || computed.color !== parent.color) {
            put('color', colorTone(computed.color, computed.color === baseColor ? '$text' : '$muted'))
          }
          if (!rgba(computed.backgroundColor).clear) {
            const color = rgba(computed.backgroundColor).values
            put('backgroundColor', divider ? '$border' : colorTone(computed.backgroundColor,
              color.length >= 3 && (Math.min(...color.slice(0, 3)) > 248 || Math.max(...color.slice(0, 3)) < 12) ? '$bg' : '$soft', true))
          }
          if (computed.opacity && Number(computed.opacity) < 1 && Number(computed.opacity) >= 0) put('opacity', computed.opacity)
          if (nativeTag === 'img') {
            const src = imageOf(current, Math.min(131072, 140000 - imageChars))
            const alt = String(current.getAttribute('alt') || '').slice(0, 500)
            if (!src) {
              chars += alt.length || 9
              return { tag: 'span', children: [alt || '图片暂时无法显示'] }
            }
            if (++images > 12) { failed = true; return null }
            if (/^data:/i.test(src)) imageChars += src.length
            const rect = current.getBoundingClientRect(), width = pixels(computed.width) || rect.width || current.naturalWidth,
              height = pixels(computed.height) || rect.height || current.naturalHeight
            // Absolute-positioned native images become normal-flow images with the same crop ratio.
            Object.assign(style, { display: 'block', width: '100%', maxWidth: '100%', height: 'auto',
              objectFit: ['contain', 'cover', 'fill', 'none', 'scale-down'].includes(computed.objectFit) ? computed.objectFit : 'cover' })
            if (width > 0 && height > 0 && width / height >= .05 && width / height <= 20) {
              put('aspectRatio', Math.round(width / height * 10000) / 10000 + ' / 1')
            }
            return { tag: 'img', attrs: { src, alt }, style }
          }
          if (['svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse'].includes(tag)) {
            // Some icons paint with a fixed fill/stroke instead of CSS color.
            // Map that paint to a theme tone before normalizing it to currentColor.
            const paint = [computed.stroke, computed.fill].find(value => value && !['none', 'transparent', 'currentColor'].includes(value) && !rgba(value).clear)
            if (paint) put('color', colorTone(paint, colorTone(computed.color, '$text')))
            for (const [name, key] of Object.entries(geometry)) {
              const value = current.getAttribute(name)
              if (value === null) continue
              if (key === 'fill' || key === 'stroke') attrs[key] = ['none', 'transparent'].includes(value) ? value : 'currentColor'
              else if (key === 'd' && value.length <= 16000 && /^[MmZzLlHhVvCcSsQqTtAaEe0-9.,+\s-]*$/.test(value)) attrs[key] = value
              else if (key === 'viewBox' && /^-?\d+(?:\.\d+)?(?:[ ,]+-?\d+(?:\.\d+)?){3}$/.test(value)) attrs[key] = value
              else if (key === 'points' && value.length <= 16000 && /^[0-9.,+\s-]+$/.test(value)) attrs[key] = value
              else if (['strokeLinecap', 'strokeLinejoin', 'fillRule', 'clipRule'].includes(key) && /^(?:butt|round|square|miter|bevel|evenodd|nonzero)$/.test(value)) attrs[key] = value
              else if (/^-?\d+(?:\.\d+)?$/.test(value) && Math.abs(Number(value)) <= 2000) attrs[key] = value
            }
            for (const key of ['fill', 'stroke']) if (!(key in attrs) && computed[key]) attrs[key] =
              ['none', 'transparent'].includes(computed[key]) ? computed[key] : 'currentColor'
          }
          if (Object.keys(style).length) result.style = style
          if (Object.keys(attrs).length) result.attrs = attrs
          if (nativeTag === 'input' || nativeTag === 'textarea') {
            if (nativeTag === 'input' && !['text', 'search', ''].includes(current.getAttribute('type') || '')) return null
            result.children = [String(current.getAttribute('placeholder') || '').slice(0, 500)]
          } else result.children = [...current.childNodes].map(child => read(child, computed, depth + 1)).filter(child => child !== null)
          return result
        }
        const root = read(element, null, 0)
        if (!root || failed || (chars === 0 && images === 0 && !progress.has(element))) return []
        const data = { version: 1, sourceMessageId, label: collapse(element.getAttribute('aria-label') ||
          element.querySelector('h1, h2, h3, h4, strong, b')?.textContent).slice(0, 500) || '智能界面布局',
          width: Math.min(2000, Math.max(32, Math.round(element.getBoundingClientRect().width))),
          ...(lists.has(element) ? { kind: 'list' } : tables.has(element) ? { kind: 'table' } : galleries.has(element) ? { kind: 'gallery' } :
            metrics.has(element) || progress.has(element) ? { kind: 'metrics' } : {}), root }
        if (JSON.stringify(data).length > 180000) return []
        const bar = progress.get(element)
        return [{ element, data, fallback: String(element.innerText || '').trim().slice(0, 20000) ||
          (bar ? [bar.label || '进度', bar.ratio === null ? '' : Math.round(bar.ratio * 10000) / 100 + '%'].filter(Boolean).join('：') :
            images ? [...element.querySelectorAll('img')].map(image => String(image.getAttribute('alt') || '图片预览').slice(0, 500)).join('\n') : '') }]
      })
    })
  }
  const layoutMarkdown = layout => '\n\n<!--focus-layout ' + JSON.stringify(layout.data).replace(/</g, '\\u003c').replace(/--/g, '\\u002d\\u002d') + ' -->\n' +
    layout.fallback.split('\n').map(line => '> ' + line).join('\n') + '\n\n'

  const answerImageSource = image => {
    const source = image?.currentSrc || image?.getAttribute?.('src')
    if (!source || source.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(source)) return null
    try {
      const url = new URL(source, location.href)
      if (url.username || url.password) return null
      const samePage = url.origin === location.origin
      if (url.protocol === 'blob:') return samePage ? url : null
      return url.protocol === 'https:' && (samePage && url.pathname.startsWith('/backend-api/') ||
        /(?:^|\.)oaiusercontent\.com$/.test(url.hostname)) ? url : null
    } catch { return null }
  }

  const answerImageScopesOf = node => {
    const rules = PAGE.answerImages
    if (!rules || !node || node.closest?.(rules.userSelector)) return []
    const direct = node.closest?.(rules.replySelector)
    if (direct) return messageIdOf(direct) ? [direct] : []
    const assistantMarkers = [...(PAGE.assistantSelectors || []), ...(PAGE.assistantReplySelectors || [])]
    if (!assistantMarkers.some(selector => node.matches?.(selector))) return []
    const turn = node.closest?.('[' + rules.turnIdAttr + ']')
    if (!turn || !answerImageTurnId(turn.getAttribute(rules.turnIdAttr))) return []
    const scopes = [...turn.querySelectorAll(rules.replySelector)].filter(scope =>
      scope.closest?.('[' + rules.turnIdAttr + ']') === turn &&
      !scope.closest?.(rules.userSelector) &&
      !!messageIdOf(scope) &&
      !!(scope.compareDocumentPosition?.(node) & Node.DOCUMENT_POSITION_FOLLOWING)
    )
    if (!scopes.length) return []
    // Only the last visible assistant node in this turn claims preceding sibling galleries.
    const peers = queryAllAssistant().filter(peer =>
      peer !== node &&
      !node.contains?.(peer) &&
      peer.closest?.('[' + rules.turnIdAttr + ']') === turn &&
      !peer.matches?.(rules.replySelector) &&
      !scopes.some(scope => scope.contains?.(peer)) &&
      isVisibleElement(peer) &&
      !!(node.compareDocumentPosition?.(peer) & Node.DOCUMENT_POSITION_FOLLOWING)
    )
    return peers.length ? [] : scopes
  }

  const answerImageItemsOf = node => {
    const rules = PAGE.answerImages
    if (!rules) return []
    const excluded = `${rules.userSelector}, .sr-only, blockquote, [hidden], [inert], [aria-hidden="true"]`
    return answerImageScopesOf(node).flatMap(scope => {
      const scopeMessageId = messageIdOf(scope)
      return [...scope.querySelectorAll(rules.imageSelector)].flatMap(image => {
        if (image.closest(excluded) || !isVisibleElement(image)) return []
        const source = answerImageSource(image)
        return source ? [{ image, source, scopeMessageId }] : []
      })
    })
  }

  const answerImagesOf = node => answerImageItemsOf(node).map(({ image, source }) => ({ image, source }))

  const readyAnswerImage = ({ image }) => image.complete && Math.min(image.naturalWidth, image.naturalHeight) >= 192

  const readAnswerImageMarkdown = (node, layouts) => {
    const images = answerImageItemsOf(node).filter(item => readyAnswerImage(item) &&
      !layouts.some(layout => layout.element.contains(item.image)))
    const unique = [...new Map(images.map(item => [item.source.href, item])).values()].slice(0, 4)
    if (!unique.length) return ''
    const fallback = '图片已生成，可在原始网页查看。'
    const sourceMessageId = unique[0].scopeMessageId
    if (!/^[a-zA-Z0-9_:-]{1,160}$/.test(sourceMessageId || '')) return '\n\n' + fallback
    const children = unique.flatMap(({ image, source }) => {
      const preview = copyRenderedImage(image, source.href, Math.min(125000, Math.floor(160000 / unique.length))) ||
        (source.protocol === 'https:' ? source.href : '')
      return preview ? [{ tag: 'img', attrs: { src: preview, alt: collapse(image.getAttribute('alt')).slice(0, 300) || '生成的图片' } }] : []
    })
    return children.length ? layoutMarkdown({ fallback, data: { version: 1, sourceMessageId, label: '生成的图片',
      width: 960, kind: 'gallery', root: { tag: 'figure', children } } }) : '\n\n' + fallback
  }

  const focusImageDialogs = 'dialog[open], [role="dialog"], [aria-modal="true"]'
  const captureImageBudgets = [125000, 80000, 53333, 40000]
  const findFocusImage = (reply, previewSource) => {
    const images = answerImagesOf(reply)
    const unique = [...new Map(images.filter(readyAnswerImage).map(item => [item.source.href, item])).values()].slice(0, 4)
    if (!unique.length) return null
    const select = matches => matches.length === 1 ? matches[0] : null
    if (!previewSource.startsWith('data:')) return select(unique.filter(item => item.source.href === previewSource))
    const usual = captureImageBudgets[unique.length - 1]
    const find = budget => unique.filter(({ image, source }) => copyRenderedImage(image, source.href, budget) === previewSource)
    for (const budget of [usual, ...captureImageBudgets.filter(value => value !== usual)]) {
      const matches = find(budget)
      if (matches.length) return select(matches)
    }
    return null
  }

  const focusImageViewer = operation => {
    const dialogs = [...document.querySelectorAll(focusImageDialogs)].filter(dialog => !operation.before.has(dialog) && isVisibleElement(dialog))
    const viewers = dialogs.flatMap(dialog => {
      const buttons = [...dialog.querySelectorAll('button[aria-label]')].filter(button =>
        button.closest(focusImageDialogs) === dialog && isVisibleElement(button))
      const download = buttons.filter(button => /下载|\bdownload\b/i.test(button.getAttribute('aria-label') || ''))
      if (download.length !== 1) return []
      const images = [...dialog.querySelectorAll('img')].filter(image => image.closest(focusImageDialogs) === dialog && isVisibleElement(image))
      const primary = images.filter(image => {
        const box = image.getBoundingClientRect()
        return !image.closest('[data-image-thumbnail]') && box.width >= 120 && box.height >= 80
      })
      const selected = primary.length ? primary : images.filter(image => {
        const thumbnail = image.closest('[data-image-thumbnail][aria-current]')
        return thumbnail && thumbnail.getAttribute('aria-current') !== 'false'
      })
      if (!selected.some(image => {
        if (!readyAnswerImage({ image })) return false
        const source = answerImageSource(image)?.href
        return source && (source === operation.source || (operation.preview.startsWith('data:') &&
          captureImageBudgets.some(budget => copyRenderedImage(image, source, budget) === operation.preview)))
      })) return []
      const close = buttons.filter(button => /关闭|\bclose\b/i.test(button.getAttribute('aria-label') || ''))
      return [{ dialog, download: download[0], close: close.length === 1 ? close[0] : null }]
    })
    return viewers.length === 1 ? viewers[0] : null
  }

  /** Preserve the rendered answer structure as Markdown for the app-owned transcript. */
  /** Plain links only; popover HTML, handlers and page-private objects never cross the bridge. */
  const focusCitationSourcesOf = root => {
    const links = [...(root.matches?.('a[href]') ? [root] : []), ...root.querySelectorAll('a[href]')]
    const seen = new Set(), sources = []
    for (const link of links) {
      try {
        const raw = link.getAttribute('href') || ''
        if (!raw || raw.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(raw)) continue
        const url = new URL(raw, location.href)
        if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || seen.has(url.href)) continue
        const title = collapse(link.getAttribute('title') || link.innerText || link.textContent).slice(0, 1000)
        if (!title) continue
        seen.add(url.href); sources.push({ title, url: url.href, site: url.hostname.slice(0, 200) })
        if (sources.length > 40) return []
      } catch (_) { /* An invalid link is not a citation destination. */ }
    }
    return sources
  }
  const focusCitationGroupsOf = node => {
    const rules = PAGE.focus?.citations, root = rules ? replyRootOf(node) : null
    const sourceMessageId = root ? messageIdOf(node) : ''
    if (!root || !/^[a-zA-Z0-9_:-]{1,160}$/.test(sourceMessageId)) return []
    const nativeOf = element => {
      const native = rules.native, smart = PAGE.focus?.smartUi
      return !!native && !!smart && element.matches(native.triggerSelector) && !!element.querySelector(native.badgeSelector) &&
        typeof element.onclick === 'function' && element.closest(smart.rootSelector)?.getAttribute(smart.sourceIdAttr) === sourceMessageId
    }
    const candidates = [...(root.matches(rules.triggerSelector) ? [root] : []), ...root.querySelectorAll(rules.triggerSelector)]
      .filter(element => {
        if (element.closest('pre, code') || !isVisibleElement(element)) return false
        const label = collapse(element.textContent), sources = focusCitationSourcesOf(element)
        const explicit = element.hasAttribute('data-citation-group') || element.hasAttribute('data-citation-index') ||
          /citation/i.test(element.getAttribute('data-testid') || '')
        return label && label.length <= 500 && (nativeOf(element) || explicit || sources.length > 0 &&
          (/\+\s*[1-9]\d?\s*$/.test(label) || element.hasAttribute('data-state') || element.hasAttribute('aria-describedby') ||
            element.hasAttribute('aria-controls') || element.hasAttribute('aria-haspopup')))
      })
    return candidates.filter(element => !candidates.some(parent => parent !== element && parent.contains(element))).slice(0, 100)
      .map((element, index) => {
        const label = collapse(element.textContent), sources = focusCitationSourcesOf(element), native = nativeOf(element)
        const identity = JSON.stringify([label, sources.map(source => source.url), ...(native ? ['native-badge'] : [])])
        let hash = 2166136261
        for (let at = 0; at < identity.length; at++) hash = Math.imul(hash ^ identity.charCodeAt(at), 16777619)
        return { element, sources, native, expected: Math.max(sources.length, Number(label.match(/\+\s*(\d+)\s*$/)?.[1] || 0) + 1),
          data: { sourceMessageId, index, signature: (hash >>> 0).toString(16).padStart(8, '0'), label } }
      })
  }
  const focusCitationHref = data => '#web2term-citation=' + encodeURIComponent(JSON.stringify(data)).replace(/[!'()*]/g, value => '%' + value.charCodeAt(0).toString(16).toUpperCase())
  const focusCitationMarkdown = data => {
    return '[' + data.label.replace(/[\\\[\]]/g, '\\$&') + '](' + focusCitationHref(data) + ')'
  }
  const focusCitationNativeSourcesOf = (root, withElements = false) => {
    const rules = PAGE.focus?.citations?.native
    if (!rules) return []
    const imageOf = container => {
      const image = container?.querySelector('img'), raw = image?.currentSrc || image?.getAttribute('src') || ''
      if (!raw || raw.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(raw)) return ''
      try { const url = new URL(raw, location.href); return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : '' } catch (_) { return '' }
    }
    const buttons = [...root.querySelectorAll(rules.sourceSelector)].filter(isVisibleElement)
    if (buttons.length > 40) return []
    return buttons.flatMap((button, index) => {
      if (typeof button.onclick !== 'function' || button.closest('pre, code, [contenteditable="true"]') || button.getAttribute('aria-disabled') === 'true' || button.disabled) return []
      const title = collapse(button.querySelector(rules.titleSelector)?.textContent),
        site = collapse(button.querySelector(rules.rowSelector)?.querySelector(rules.textSelector)?.textContent),
        description = collapse(button.querySelector(rules.descriptionSelector)?.textContent)
      if (!title || title.length > 1000 || !site || site.length > 200 || description.length > 2000) return []
      const icon = imageOf(button.querySelector(rules.iconSelector)), image = imageOf(button.querySelector(rules.imageSelector))
      const identity = JSON.stringify([title, site, button.getAttribute('aria-label')])
      let hash = 2166136261
      for (let at = 0; at < identity.length; at++) hash = Math.imul(hash ^ identity.charCodeAt(at), 16777619)
      const source = { kind: 'preview', title, site, native: { index, signature: (hash >>> 0).toString(16).padStart(8, '0') },
        ...(description ? { description } : {}), ...(icon ? { icon } : {}), ...(image ? { image } : {}) }
      return [withElements ? { element: button, source } : source]
    })
  }

  /** Keep native Mermaid SVGs as isolated images, using the existing layout transport. */
  const nativeMermaidMarkdown = (svg, sourceMessageId) => {
    const title = String(svg.querySelector('title')?.textContent || svg.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 500) || 'Mermaid 图表'
    const labelText = node => {
      if (node.nodeType === Node.TEXT_NODE) return String(node.nodeValue || '')
      if (node.nodeType !== Node.ELEMENT_NODE || /^(style|script|button)$/i.test(node.tagName)) return ''
      return [...node.childNodes].map(labelText).join(' ')
    }
    const labels = [...new Set([...svg.querySelectorAll('text, foreignObject')]
      .map(element => labelText(element).replace(/\s+/g, ' ').trim()).filter(Boolean))]
    const fallback = [title, ...labels.filter(label => label !== title)].map(label => '> ' + label).join('\n')
    const unavailable = message => '\n\n' + fallback + '\n> ' + message + '\n\n'
    try {
      const image = svg.cloneNode(true)
      image.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
      // Native markers sometimes refer to the conversation URL. Make those fragment
      // references local to the image, and drop external paints/resources entirely.
      const localUrls = text => text.replace(/url\(([^)]*)\)/gi, (_, value) => {
        const reference = value.trim().replace(/^['"]|['"]$/g, ''), hash = reference.indexOf('#')
        const id = hash >= 0 ? reference.slice(hash + 1) : ''
        return /^[a-zA-Z0-9_:.-]+$/.test(id) ? 'url(#' + id + ')' : 'none'
      })
      for (const element of [image, ...image.querySelectorAll('*')]) {
        if (/^(script|iframe|object|embed|link|meta|animate|animatemotion|animatetransform|set)$/i.test(element.tagName)) {
          element.remove(); continue
        }
        for (const attribute of [...element.attributes]) {
          if (/^on/i.test(attribute.name) || /^(src|srcdoc)$/i.test(attribute.name) ||
              /^(?:xlink:)?href$/i.test(attribute.name) && !/^#[a-zA-Z0-9_:.-]+$/.test(attribute.value)) {
            element.removeAttribute(attribute.name)
          } else if (/url\(/i.test(attribute.value)) element.setAttribute(attribute.name, localUrls(attribute.value))
        }
        if (element.tagName.toLowerCase() === 'style') {
          element.textContent = localUrls(String(element.textContent || '').replace(/@import\s+[^;]+;?/gi, '')) +
            '\n*{animation:none!important;transition:none!important}'
        }
      }
      // Preserve the native diagram's contrast when the app theme changes later.
      let background = 'rgb(255, 255, 255)'
      for (let element = svg; element; element = element.parentElement) {
        const color = getComputedStyle(element).backgroundColor
        if (color && color !== 'transparent' && !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(color)) { background = color; break }
      }
      const box = String(svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number)
      const bounds = svg.getBoundingClientRect()
      const validBox = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0
      const width = validBox ? box[2] : bounds.width || 800
      const height = validBox ? box[3] : bounds.height || 600
      if (!validBox) image.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
      image.setAttribute('width', String(width)); image.setAttribute('height', String(height))
      image.setAttribute('style', (image.getAttribute('style') || '') + ';background-color:' + background +
        ';width:' + width + 'px;height:' + height + 'px;max-width:none')
      const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(image))
      // Respect the existing inline-image transport; a fallback must never discard
      // the surrounding answer or expose a partial SVG/CSS payload as prose.
      if (src.length > 131072) return unavailable('图表较大，请切回原始页面查看完整图表。')
      const data = { version: 1, sourceMessageId, label: title, width: Math.min(2000, Math.max(32, Math.ceil(width))),
        root: { tag: 'figure', children: [{ tag: 'img', attrs: { src, alt: title } }] } }
      return '\n\n<!--focus-layout ' + JSON.stringify(data).replace(/</g, '\\u003c').replace(/--/g, '\\u002d\\u002d') + ' -->\n' + fallback + '\n\n'
    } catch { return unavailable('图表暂时无法提取，请切回原始页面查看。') }
  }

  const readReplyMarkdown = (node, rawRoot = false) => {
    const roots = rawRoot ? (node ? [node] : []) : replySectionsOf(node)
    if (roots.length === 0) return ''
    const statusSelector = rawRoot ? '' : PAGE.assistantReplyStatusSelector
    const smartCards = PAGE.focus?.smartUi ? smartUiCardsOf(node) : []
    const layouts = PAGE.focus?.smartUi ? smartUiLayoutsOf(node) : []
    const citations = PAGE.focus?.citations ? focusCitationGroupsOf(node) : []
    const nativeFiles = PAGE.focus?.files ? focusNativeFileLinksOf(node) : []
    const languageAliases = { 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', js: 'javascript', ts: 'typescript',
      py: 'python', sh: 'bash', shell: 'bash', 'shell script': 'bash', ps1: 'powershell',
      yml: 'yaml', md: 'markdown', 'plain text': 'text', plaintext: 'text', txt: 'text' }
    const languages = new Set(('java javascript typescript jsx tsx python c cpp csharp go rust ruby php kotlin swift scala groovy ' +
      'sql json xml html css scss bash powershell yaml markdown dockerfile text diff ini toml properties ' +
      'r lua perl objective-c dart graphql makefile nginx apache console mermaid').split(' '))
    const languageOf = (value, explicit = false) => {
      const text = String(value || '').trim().toLowerCase()
      const language = languageAliases[text] || text
      return languages.has(language) || explicit && /^[a-z][\w+-]{0,39}$/.test(language) ? language : ''
    }
    const codeLanguage = (element) => {
      if (!element) return ''
      const declared = element.getAttribute('data-language') || element.getAttribute('data-lang') || element.getAttribute('data-code-language')
      const classes = String(element.getAttribute('class') || element.className || '')
      return languageOf(declared, true) || languageOf(classes.match(/(?:^|\s)(?:language-|lang-)([\w+-]+)/i)?.[1], true)
    }
    // Only a compact header beside one <pre> is treated as code chrome. Normal prose
    // mentioning a language remains part of the answer, and toolbar button text is excluded.
    const headerText = (current) => {
      if (current.nodeType === Node.TEXT_NODE) return String(current.nodeValue || '')
      if (current.nodeType !== Node.ELEMENT_NODE || /^(button|svg|script|style)$/i.test(current.tagName) ||
        current.getAttribute('role') === 'button' || current.getAttribute('aria-hidden') === 'true') return ''
      return [...current.childNodes].map(headerText).join('')
    }
    // User screenshot 2026-11-07: DIL answers render a code block as a `toml` header with
    // wrap/copy buttons above a bare multi-line <code>, with no <pre>. Inline code never holds
    // a line break, so a <code> outside <pre> with one (or laid out as a block) is a block.
    const blockCode = element => {
      if (element.tagName?.toLowerCase() !== 'code' || element.closest('pre') || element.getAttribute('data-markdown-copy') === 'inline-code') return false
      if (/\n/.test(String(element.textContent || '').trim())) return true
      const display = getComputedStyle(element).display
      return ['block', 'flex', 'grid'].includes(display) &&
        (PAGE.dotChat || (!!PAGE.focus?.smartUi && !!element.closest(PAGE.focus.smartUi.rootSelector)))
    }
    const renderRoot = (root) => {
      const announcement = PAGE.assistantReplyAnnouncementPrefix
        ? replyAnnouncementOf(root, String(root.innerText || '').trimStart())?.element : null
      const codeCards = new Map()
      const codeMarkdown = []
      const pres = [...(root.tagName?.toLowerCase() === 'pre' || blockCode(root) ? [root] : []), ...(root.querySelectorAll?.('pre, code') || [])]
        .filter(element => element.tagName?.toLowerCase() === 'pre' || blockCode(element))
      const blockCount = element => pres.filter(block => block === element || element.contains(block)).length
      // Dot's native card is a code element inside a scroll container, with a localized toolbar.
      if (PAGE.dotChat) {
        for (const card of root.querySelectorAll('[data-code-block]')) {
          const code = card.querySelector('[data-code-block-source]')?.querySelector('code')
          if (code) codeCards.set(card, { code, language: codeLanguage(code) })
        }
      }
      const geminiViewerCards = PAGE.focus?.modelSettings?.kind === 'gemini'
      if (geminiViewerCards) {
        const blocks = [...(root.matches?.('code-block') ? [root] : []), ...(root.querySelectorAll?.('code-block') || [])]
        for (const block of blocks) {
          const viewer = geminiViewerCodeBlockOf(block)
          if (viewer) codeCards.set(block, { code: viewer.code, language: codeLanguage(viewer.code) || codeLanguage(viewer.pre) })
        }
      }
      for (const pre of pres) {
        if (PAGE.dotChat && codeCards.has(pre.closest('[data-code-block]'))) continue
        if (geminiViewerCards && codeCards.has(pre.closest('code-block'))) continue
        const code = pre.tagName.toLowerCase() === 'pre' ? pre.querySelector('code') || pre : pre
        let language = codeLanguage(code) || codeLanguage(pre)
        let card = pre
        let parent = pre === root ? null : pre.parentElement
        // User screenshot 2026-11-08: ChatGPT's newer code card (`</> powershell` with wrap/copy
        // icons) was not matched, leaking the label as prose. Its exact nesting is unmeasured, so
        // climb further and accept a lone language label even when the controls sit elsewhere.
        for (let depth = 0; parent && depth < 6; depth++, parent = parent.parentElement) {
          if (blockCount(parent) !== 1) break
          const headers = [...parent.children].filter(child => child !== pre && !child.contains(pre))
          const labels = headers.map(child => headerText(child).trim()).filter(Boolean)
          const headerLanguage = labels.map(label => languageOf(label)).find(Boolean)
          const controls = headers.some(child => child.querySelector('button, [role="button"]'))
          if (headerLanguage && (controls || labels.length === 1) && labels.every(label => languageOf(label))) {
            language = language || headerLanguage
            card = parent
            break
          }
          language = language || codeLanguage(parent)
          if (parent === root) break
        }
        codeCards.set(card, { code, language })
      }
      const renderCode = (code, language) => {
        const raw = String(code.textContent || '').replace(/\r\n?/g, '\n').replace(/\n$/, '')
        let length = 3
        for (const match of raw.matchAll(/`{3,}/g)) length = Math.max(length, match[0].length + 1)
        const fence = '`'.repeat(length)
        const index = codeMarkdown.push(`${fence}${language}\n${raw}\n${fence}`) - 1
        // Protect literal code from the prose whitespace normalisation below.
        return `\n\n\u0000focus-code:${index}\u0000\n\n`
      }
      const richBlockMarkdown = copied => {
        const metadata = JSON.stringify({ title: '写作' }).replace(/</g, '\\u003c').replace(/--/g, '\\u002d\\u002d')
        const fallback = copied.split(/\r?\n/).map(line => '> ' + line).join('\n')
        return '\n\n<!--focus-rich ' + metadata + ' -->\n' + fallback + '\n\n'
      }

      const render = (current, depth = 0, strongContext = false) => {
        if (!current || current === announcement) return ''
        if (current.nodeType === Node.TEXT_NODE) return String(current.nodeValue || '')
        if (current.nodeType !== Node.ELEMENT_NODE) return ''

        const element = current
        if (statusSelector && element.matches(statusSelector)) return ''
        const codeCard = codeCards.get(element)
        if (codeCard) return renderCode(codeCard.code, codeCard.language)
        // ChatGPT's writing blocks expose an authoritative Markdown copy. It avoids
        // leaking the block header, editor chrome and contenteditable implementation
        // into the focus transcript when this newer renderer is used.
        if (element.getAttribute('data-markdown-copy') === 'rich-block') {
          const copied = element.getAttribute('data-markdown-copy-text')
          if (copied !== null) return richBlockMarkdown(copied)
        }
        const nativeFile = nativeFiles.find(item => item.element === element)
        if (nativeFile) return '[' + nativeFile.data.label.replace(/[\\\[\]]/g, '\\$&') + '](' + focusNativeFileHref(nativeFile.data) + ')'
        const citation = citations.find(item => item.element === element)
        if (citation) return focusCitationMarkdown(citation.data)
        const smart = smartCards.find(card => card.element === element)
        if (smart) return smartUiMarkdown(smart.data)
        const layout = layouts.find(item => item.element === element)
        if (layout) return layoutMarkdown(layout)
        const tag = element.tagName.toLowerCase()
        if (tag === 'script' || tag === 'style') return ''
        if (tag === 'button' || element.getAttribute('role') === 'button' || element.getAttribute('aria-hidden') === 'true') return ''
        if (element.matches?.('.sr-only') && !(PAGE.answerCharts && element.matches?.(PAGE.answerCharts.rootSelector))) return ''
        if (tag === 'svg') {
          const diagram = /^(?:chatgpt-)?mermaid[-_]/i.test(element.getAttribute('id') || '') ||
            !!element.getAttribute('aria-roledescription')
          return diagram ? nativeMermaidMarkdown(element, messageIdOf(node)) : ''
        }
        // KaTeX contains three representations of the SAME formula: MathML, its TeX
        // annotation and visual HTML. Consume the outer formula once, before walking
        // children, otherwise every expression is concatenated two or three times.
        if (element.matches('.katex-display, .katex, math')) {
          const annotation = element.querySelector('annotation[encoding="application/x-tex"]')
          let tex = String(annotation?.textContent || '').trim()
          const display = element.matches('.katex-display') || element.getAttribute('display') === 'block'
          // A native box can surround an annotation containing only its inner TeX.
          // Without TeX, recover a whole-expression box from its readable label.
          const readable = current => {
            if (current.nodeType === Node.TEXT_NODE) return String(current.nodeValue || '')
            if (current.nodeType !== Node.ELEMENT_NODE || /^(annotation|annotation-xml|style|script)$/i.test(current.tagName)) return ''
            return [...current.childNodes].map(readable).join('')
          }
          const visual = element.querySelector('.katex-html') || (tag === 'math' ? element : element.querySelector('math')) || element.querySelector('mrow')
          const text = String((visual ? readable(visual) : '') || element.getAttribute('aria-label') || '')
          const comparable = value => value.replace(/[\s\u200b\u2060]/g, '')
          const sameLabel = current => !!comparable(text) && comparable(readable(current)) === comparable(text)
          const boxed = [...element.querySelectorAll('menclose')].some(current =>
            String(current.getAttribute('notation') || '').split(/\s+/).includes('box') && sameLabel(current)) ||
            !!visual?.querySelector('.fbox') && [...visual.querySelectorAll('.boxpad')].some(sameLabel)
          if (boxed && !tex) {
            const escapes = { '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '$': '\\$', '&': '\\&', '#': '\\#',
              '%': '\\%', '_': '\\_', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}' }
            tex = '\\text{' + text.replace(/[\\{}$&#%_^~]/g, value => escapes[value]) + '}'
          }
          if (boxed && !/\\(?:boxed|fbox|fcolorbox)\b/.test(tex)) tex = '\\boxed{' + tex + '}'
          if (tex) return display ? '\n\n$$\n' + tex + '\n$$\n\n' : '$' + tex.replace(/\s*\n\s*/g, ' ') + '$'
          // A partial/native formula without TeX still has one readable version.
          // Never fall back to all descendants, which includes accessibility copies.
          return text
        }
        const heading = /^h[1-6]$/.test(tag)
        // DIL Text uses p/span with an explicit strong marker or a computed weight;
        // treating these as plain wrappers loses emphasis outside the layout cards.
        const strong = tag === 'strong' || tag === 'b' || element.getAttribute('data-d-default-strong') !== null ||
          (PAGE.focus?.smartUi && (tag === 'p' || tag === 'span') && element.getAttribute('data-d-component') === 'Text' &&
            Number.parseFloat(getComputedStyle(element).fontWeight) >= 600)
        const children = () => [...element.childNodes].map((child) => render(child, depth, strongContext || strong || heading)).join('')
        const emphasis = body => {
          if (!strong || strongContext || !body.trim()) return body
          // Delimiters must touch non-whitespace, especially in inline Text spans.
          return body.replace(/^(\s*)([\s\S]*?\S)(\s*)$/, (_, before, text, after) => before + '**' + text + '**' + after)
        }
        const chart = PAGE.answerCharts
        if (chart && element.matches(chart.rootSelector)) return chartMarkdown(element, chart)
        // ChatGPT's current renderer uses a span marker for inline code instead of a
        // semantic <code> element. Preserve the Markdown delimiter so the backup transcript
        // renders the same gray monospace pill as the native page.
        if (element.getAttribute('data-markdown-copy') === 'inline-code') {
          return `\`${String(element.textContent || '').replace(/\`/g, '\\\`')}\``
        }

        if (tag === 'br') return '\n'
        if (tag === 'hr') return '\n\n---\n\n'
        if (tag === 'pre') {
          const code = element.querySelector('code')
          return renderCode(code || element, codeLanguage(code) || codeLanguage(element))
        }
        if (tag === 'code') return `\`${String(element.textContent || '').replace(/\`/g, '\\`')}\``
        if (tag === 'strong' || tag === 'b') return emphasis(children())
        if (tag === 'em' || tag === 'i') return `*${children()}*`
        if (tag === 'del' || tag === 's') return `~~${children()}~~`
        if (tag === 'a') {
          const label = children().trim() || String(element.getAttribute('href') || '')
          const href = String(element.getAttribute('href') || '')
          return href ? `[${label}](${href})` : label
        }
        if (heading) return `\n\n${'#'.repeat(Number(tag[1]))} ${children().trim()}\n\n`
        if (tag === 'blockquote') {
          const body = children().trim().split('\n').map((line) => `> ${line}`).join('\n')
          return `\n\n${body}\n\n`
        }
        if (tag === 'ul' || tag === 'ol') {
          // AI Studio wraps every <li> in its own `ms-cmark-node` element, so the list had no direct
          // items and the whole list vanished from the focus view (user screenshot 2026-12-02). Only
          // when there are no direct items, take the items that belong to THIS list, not a nested one.
          const direct = [...element.children].filter((child) => child.tagName.toLowerCase() === 'li')
          const owned = direct.length ? direct : [...element.querySelectorAll('li')].filter((item) => item.parentElement?.closest('ul, ol') === element)
          const items = owned
            .map((child, index) => {
              const prefix = tag === 'ol' ? `${index + 1}. ` : '- '
              // Continuation paragraphs (including display math) belong to this item.
              // Render nested lists relative to it, then indent every continuation.
              const body = render(child, 0, strongContext).trim()
              const indent = ' '.repeat(prefix.length)
              return prefix + body.replace(/\n/g, '\n' + indent)
            })
            .join('\n')
          return `\n${items}\n`
        }
        if (tag === 'li') return children()
        if (tag === 'p') return `\n\n${emphasis(children().trim())}\n\n`
        if (tag === 'table') {
          const rows = [...element.querySelectorAll('tr')].map((row) =>
            [...row.querySelectorAll(':scope > th, :scope > td')].map((cell) => render(cell, depth, strongContext).trim().replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|'))
          )
          if (rows.length === 0) return children()
          const width = Math.max(...rows.map((row) => row.length))
          const normalized = rows.map((row) => [...row, ...Array(Math.max(0, width - row.length)).fill('')])
          const header = normalized[0]
          const body = normalized.slice(1)
          return `\n\n| ${header.join(' | ')} |\n| ${header.map(() => '---').join(' | ')} |${body.length ? `\n${body.map((row) => `| ${row.join(' | ')} |`).join('\n')}` : ''}\n\n`
        }
        if (tag === 'div' || tag === 'section' || tag === 'article') return emphasis(children())
        return emphasis(children())
      }

      return render(root)
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .replace(/(^|\n)([ \t]*)\u0000focus-code:(\d+)\u0000/g, (_, before, indent, index) =>
          before + indent + codeMarkdown[Number(index)].replace(/\n/g, '\n' + indent))
    }

    const markdown = roots.length === 1
      ? renderRoot(roots[0])
      : roots.map(renderRoot).filter(Boolean).join('\n\n')
    const imageMarkdown = !rawRoot && PAGE.answerImages && !replyIsGenerating(node) ? readAnswerImageMarkdown(node, layouts) : ''
    const answer = imageMarkdown ? (markdown + imageMarkdown).trim() : markdown
    const thinkingStatus = typeof PAGE !== 'undefined' && PAGE.assistantThinkingStatusPattern
      ? new RegExp(PAGE.assistantThinkingStatusPattern) : null
    return thinkingStatus ? answer.replace(thinkingStatus, '').trim() : answer
  }
  /** True when this turn is an ASSISTANT one, decided by structure rather than by class. */
  const isAssistantTurn = (node) => {
    // A missing element is not an assistant turn. The callers do not currently pass null,
    // but `readReplyText` right above guards it and this does not — an asymmetry that would
    // turn a future refactor into a TypeError in a page we do not control.
    if (!node) return false
    // A site's explicit role belongs to the turn, not to its current text renderer.
    // Claude's code-only replies need not contain the usual answer font class.
    const roles = PAGE.assistantRoleSelectors
    if (roles && roles.length > 0) return roles.some((selector) => node.matches(selector))
    const markers = PAGE.assistantReplySelectors
    if (!markers || markers.length === 0) return true
    return markers.some((selector) => node.matches(selector) || node.querySelector(selector) !== null) ||
      (!!PAGE.answerImages && answerImagesOf(node).length > 0)
  }

  /**
   * Write text into the composer, and report whether it took.
   *
   * The two paths exist for the same underlying reason — a framework owns the editor and
   * ignores a direct DOM write — but the escape hatch differs:
   *
   *   - contenteditable: `document.execCommand('insertText')` goes through the browser's
   *     editing pipeline, so ProseMirror records a normal user edit.
   *   - textarea: React tracks the previous value on the node itself, so assigning
   *     `.value` makes React treat the change as a no-op and the send button stays
   *     disabled. Going through the prototype's native setter and then dispatching
   *     `input` is what makes React see it.
   */
  const writeComposer = (element, text) => {
    if (!element) return false

    if (element.tagName === 'TEXTAREA' || element.tagName === 'INPUT') {
      try {
        const value = normalizeLineEndings(text)
        const proto = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement
        const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set
        element.focus()
        if (setter) setter.call(element, value)
        else element.value = value
        element.dispatchEvent(new Event('input', { bubbles: true }))
        // DeepSeek may normalize line breaks or surrounding whitespace while its
        // controlled textarea handles the input event. Treat that normalization
        // the same way as the contenteditable path instead of reporting a false
        // insert failure after the text is visibly in the box.
        return composerMatches(element, value)
      } catch (_) {
        return false
      }
    }

    element.focus()
    // Select the whole draft so `insertText` REPLACES it rather than inserting at a caret whose
    // position we cannot control. See `selectAllIn`.
    selectAllIn(element)
    // Keep focus/selection honest so ProseMirror records a real edit.
    // Chromium can ignore an empty insertText, leaving the selected text in the editor.
    if (text === '') document.execCommand('delete', false)
    else document.execCommand('insertText', false, text)
    return composerMatches(element, text)
  }

  const findSendButton = () => findComposerControl(PAGE.sendButtonSelectors)

  /**
   * Fallback for textarea-based composers whose send button has no stable selector.
   * Programmatic sends keep state.programmatic=true, so our own Enter interceptor lets
   * this synthetic event pass through without injecting the terminal prompt again.
   */
  const pressEnter = (element) => {
    if (!element) return
    const init = { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 }
    try {
      element.focus()
      element.dispatchEvent(new KeyboardEvent('keydown', init))
      element.dispatchEvent(new KeyboardEvent('keypress', init))
      element.dispatchEvent(new KeyboardEvent('keyup', init))
    } catch (_) {
      /* submitWithRetry verifies success by checking whether the composer cleared */
    }
  }

  const findStopButton = () => findComposerControl(PAGE.stopButtonSelectors)
  /** The focus composer follows native generation, independently of the task's reply wait. */
  const focusGenerationState = () => {
    const rules = PAGE.focus
    if (!rules) return 'unknown'
    if (rules.generatingIcon) {
      const { primaryControlSelector, generatingPrefixes, idlePrefixes } = rules.generatingIcon
      const primary = [...composerToolbarControls()].reverse().find(control => control.matches(primaryControlSelector))
      const icon = primary?.querySelector('svg path')?.getAttribute('d') || ''
      return generatingPrefixes.some(prefix => icon.startsWith(prefix)) ? 'active' :
        idlePrefixes.some(prefix => icon.startsWith(prefix)) ? 'idle' : 'unknown'
    }
    const latest = PAGE.replyStreamingAttribute ? latestReplyNode(queryAllAssistant()) : null
    return replyIsGenerating(latest) ? 'active' : 'idle'
  }
  const replyIsGenerating = (node) => {
    if (findStopButton()) return true
    // Claude can keep its turn explicitly streaming after the toolbar stop
    // control disappears. A pause in thinking/searching is not a final answer.
    try { return !!(node && PAGE.replyStreamingAttribute && node.getAttribute(PAGE.replyStreamingAttribute) === 'true') }
    catch (_) { return false }
  }

  /* ------------------------------------------------------------------ *
   * Site-specific element lookup
   * ------------------------------------------------------------------ */

  /**
   * Every element matching any selector in a list, de-duplicated and in DOCUMENT ORDER.
   *
   * Lists overlap by design — a site may be matched by both a test id and a structural
   * selector — and a duplicated node would make the same turn look like two, which breaks
   * "the newest reply" and the once-per-message dedupe with it. Document order is
   * restored with `compareDocumentPosition` because concatenating per-selector results
   * would otherwise return them grouped by selector.
   */
  const queryAll = (selectors) => {
    const seen = new Set()
    const found = []
    for (const selector of selectors) {
      let matches = []
      try {
        matches = [...document.querySelectorAll(selector)]
      } catch (_) {
        continue
      }
      for (const element of matches) {
        if (seen.has(element)) continue
        seen.add(element)
        found.push(element)
      }
    }
    return found.sort((a, b) => {
      const relation = a.compareDocumentPosition(b)
      if (relation & Node.DOCUMENT_POSITION_FOLLOWING) return -1
      if (relation & Node.DOCUMENT_POSITION_PRECEDING) return 1
      return 0
    })
  }

  const queryAllAssistant = () => {
    const extra = PAGE.answerImages?.replySelector
    return queryAll(extra ? [...PAGE.assistantSelectors, extra] : PAGE.assistantSelectors)
  }
  const queryAllMessages = () => queryAll(PAGE.messageSelectors)

  // ChatGPT can keep hidden old turns after the active thread in document order.
  // Use the same candidates for scanning and baselines; visibility here does not
  // depend on whether a rendered turn is currently inside the scroll viewport.
  const replyCandidatesOf = (nodes) => {
    const candidates = PAGE.ignoreHiddenReplyNodes ? nodes.filter(isVisibleElement) : nodes
    return focusEditExcludedIds.size ? candidates.filter(node => !focusEditExcludedIds.has(messageIdOf(node))) : candidates
  }
  const latestReplyNode = (nodes) => {
    const candidates = replyCandidatesOf(nodes)
    // Keep the newest candidate even when it is empty or not yet marked as an
    // assistant. Searching backwards for a command would replay older replies.
    return candidates[candidates.length - 1] || null
  }

  /**
   * A stable id for one message, or null when the site has no such attribute.
   *
   * Used only to look for the attribute; `turnKeyOf` below is what callers should use,
   * because an empty answer here must never become an empty identity.
   */
  const messageIdAttrs = () => [...new Set([PAGE.messageIdAttr, ...(PAGE.messageIdAttrs || [])].filter(Boolean))]
  const answerImageTurnId = turnKey => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(turnKey || '') ? 'image-turn:' + turnKey : null
  const messageIdOf = (node) => {
    if (!node) return null
    for (const attribute of messageIdAttrs()) {
      const value = node.getAttribute(attribute)
      if (value) return value
    }
    const rules = PAGE.answerImages
    if (!rules || !node.matches?.(rules.replySelector)) return null
    const turnKey = node.closest('[' + rules.turnIdAttr + ']')?.getAttribute(rules.turnIdAttr)
    return answerImageTurnId(turnKey)
  }

  const hasCurrentAnswerImage = node => {
    const rules = PAGE.answerImages
    const images = answerImagesOf(node)
    if (!rules || images.some(({ image }) => !image.complete) || !images.some(readyAnswerImage)) return false
    const newestUser = queryAll([rules.userSelector]).filter(isVisibleElement).at(-1)
    return !!newestUser && !node.contains(newestUser) &&
      !!(newestUser.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
  }

  const pageReplyAttrs = () => [...new Set([
    ...messageIdAttrs(),
    ...(PAGE.answerImages ? [PAGE.answerImages.turnIdAttr, 'data-testid', 'data-response-body', 'data-chatgpt-search-message-ids'] : []),
    PAGE.replyStreamingAttribute,
    ...(PAGE.dotChat ? ['data-dot-message', 'data-message-render-skipped', 'data-dot-typing', 'data-visible', 'data-replacing'] : []),
    ...(PAGE.focus?.thinkingDisclosure ? ['data-state', 'aria-expanded', 'data-open'] : []),
    ...(PAGE.syncVisibleConversationLinks ? ['href', 'hidden', 'aria-hidden'] : []),
    ...(PAGE.computerUseRequests && PAGE.focus?.composerModeChoice
      ? ['aria-pressed', 'aria-checked', 'aria-selected', 'data-state', 'data-selected', 'data-checked', 'aria-placeholder', 'data-placeholder', 'placeholder'] : [])
  ].filter(Boolean))]

  const preExpandTurnKeys = new WeakMap()
  const expandedTurnKeyAliases = new Map()
  const rawTurnKeyOf = (node) => {
    const attribute = messageIdOf(node)
    if (attribute) return attribute
    const text = String(node.innerText || '')
    if (text === '') return ''
    // djb2: tiny, synchronous, and stable across reloads — unlike a counter, which would
    // hand the same reply a new identity every time the page re-rendered.
    let hash = 5381
    for (let i = 0; i < text.length; i += 1) {
      hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0
    }
    return `text:${(hash >>> 0).toString(16)}:${text.length}`
  }

  /**
   * Identity for one assistant turn — and it must NEVER be empty.
   *
   * A site that gives every turn a stable id (ChatGPT) is the easy case. A site that does
   * not would be unusable rather than merely less safe: the scan below bails out on an
   * empty id, so no command would ever be detected, and the main process keys executions
   * by this value, so an empty id would also collapse every command into a single row.
   *
   * So when there is no attribute, the turn is identified by its CONTENT. That is sound
   * here precisely because the scan only runs after the reply has been quiet for
   * `REPLY_SETTLE_MS`: the text is final by then, so re-rendering the same reply hashes
   * the same and stays suppressed, while a genuinely new reply differs and fires.
   *
   * The cost is real and worth stating: two byte-identical replies inside one conversation
   * become indistinguishable and the second is skipped. That needs the same command AND
   * the same description twice — and the alternative, an empty key, loses every command
   * after the first instead of one duplicate.
   */
  const turnKeyOf = (node) => {
    const attribute = messageIdOf(node)
    if (attribute) return attribute
    const raw = rawTurnKeyOf(node)
    if (!raw) return ''
    // Expanding a Claude thinking panel appends inner paragraphs to `node.innerText`; retain
    // the pre-expand key while the actual reply text stays unchanged so focus/history match.
    const replyText = readReplyText(node)
    const pinned = preExpandTurnKeys.get(node)
    if (pinned) {
      if (pinned.replyText === replyText) return pinned.key
      preExpandTurnKeys.delete(node)
    }
    return expandedTurnKeyAliases.get(JSON.stringify([location.pathname, raw, replyText])) || raw
  }

  const userTurns = () => queryAllMessages().filter((node) => !isAssistantTurn(node))

  let focusSendRetry = null
  /** A rejection belongs to the newest user row, never to quoted code or an older turn. */
  const focusSendFailureOf = () => {
    const rules = PAGE.focus?.sendFailure
    if (!rules) return null
    const row = queryAllMessages().filter(isVisibleElement).at(-1)
    if (!row || isAssistantTurn(row)) return null
    const normalized = text => collapse(text).replace(/[，,。.!！]/g, '')
    const messages = rules.messages.map(normalized)
    const matches = element => messages.includes(normalized(element.innerText || ''))
    const errors = [...row.querySelectorAll('*')].filter(element => isVisibleElement(element) && matches(element) &&
      !element.closest('pre, code, a, .ds-markdown') && ![...element.children].some(matches))
    if (errors.length !== 1) return null
    const error = errors[0]
    const allControls = [...row.querySelectorAll(rules.controlSelector)].filter(element =>
      isVisibleElement(element) && !element.contains(error) && !element.closest('pre, code, a, .ds-markdown'))
    // A control's nested role/icon must not count as another candidate.
    const controls = allControls.filter(element => !allControls.some(other => other !== element && other.contains(element)))
    const named = controls.filter(element => rules.retryLabels.some(label =>
      [element.innerText, element.getAttribute('aria-label'), element.getAttribute('title')].some(text => collapse(text || '') === label)))
    // The observed retry icon precedes the error; copy/edit actions follow it.
    // Ambiguous rows stay readable but require checking the original view.
    const icons = controls.filter(element => !collapse(element.innerText || '') &&
      (element.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING))
    const button = named.length === 1 ? named[0] : named.length === 0 && icons.length === 1 ? icons[0] : null
    const position = row.getAttribute(PAGE.focus.rowPositionAttr || '') || ''
    return { row, button, data: {
      id: JSON.stringify([location.pathname, state.taskPromptGeneration, position, turnKeyOf(row)]),
      message: collapse(error.innerText).slice(0, 500),
      retryable: !!button && !controlDisabled(button)
    } }
  }
  const releaseFocusSendRetry = pending => {
    document.removeEventListener('click', pending.onClick, true)
    if (focusSendRetry !== pending) return
    focusSendRetry = null
    if (state.taskPromptGeneration === pending.generation) state.programmatic = false
  }
  const releaseFocusCancelDialog = pending => {
    if (!pending) return
    document.removeEventListener('click', pending.onClick, true)
    if (focusCancelDialogPending === pending) focusCancelDialogPending = null
  }
  const focusCancelDialogParts = () => {
    const rules = PAGE.focus?.cancelDialog
    if (!rules) return null
    const rawShown = element => {
      if (!element || !element.isConnected || element.getClientRects().length === 0) return false
      if (element.closest('[hidden], [inert]')) return false
      for (let current = element; current && current !== document.body && current !== document.documentElement; current = current.parentElement ?? current.parent) {
        if (current.getAttribute?.('aria-hidden') === 'true') return false
      }
      const visibility = getComputedStyle(element).visibility
      return visibility !== 'hidden' && visibility !== 'collapse'
    }
    const hosts = queryAll([rules.hostSelector])
    for (let i = hosts.length - 1; i >= 0; i--) {
      const host = hosts[i]
      if (!host?.isConnected) continue
      const container = host.closest(rules.containerSelector) || (rawShown(host) ? host : null)
      if (!container || !rawShown(container)) continue
      const scope = container.contains(host) ? container : host
      const pick = selector => [...scope.querySelectorAll(selector)].find(rawShown) || null
      const titleNode = pick(rules.titleSelector)
      const descriptionNode = rules.descriptionSelector ? pick(rules.descriptionSelector) : null
      const dismissButton = pick(rules.dismissSelector)
      const confirmButton = pick(rules.confirmSelector)
      const title = collapse(titleNode?.innerText || titleNode?.textContent || '')
      const description = collapse(descriptionNode?.innerText || descriptionNode?.textContent || '')
      const dismissLabel = collapse(dismissButton?.innerText || dismissButton?.textContent || dismissButton?.getAttribute?.('aria-label') || '')
      const confirmLabel = collapse(confirmButton?.innerText || confirmButton?.textContent || confirmButton?.getAttribute?.('aria-label') || '')
      if (!title || !dismissButton || !confirmButton || !dismissLabel || !confirmLabel) continue
      const idSource = container.id || host.id || JSON.stringify([location.pathname, title, dismissLabel, confirmLabel])
      return {
        container,
        host,
        dismissButton,
        confirmButton,
        data: {
          id: idSource.slice(0, 200),
          title: title.slice(0, 200),
          ...(description ? { description: description.slice(0, 500) } : {}),
          dismissLabel: dismissLabel.slice(0, 80),
          confirmLabel: confirmLabel.slice(0, 80)
        }
      }
    }
    return null
  }
  const focusCancelDialogBusy = () => !!(focusCancelDialogPending || focusCancelDialogParts())

  /** Best-effort test for an image currently attached to the composer. */
  const hasDraftImageAttachment = () => {
    const fileInputs = [...document.querySelectorAll('input[type="file"]')]
    if (fileInputs.some((input) => [...(input.files || [])].some((file) => String(file.type || '').startsWith('image/')))) {
      return true
    }
    // Use the same bounded draft scope as upload readiness and raw-send guards.
    // An independent ancestor walk can escape into history or a collapsed sidebar.
    const root = attachmentRoot()
    return !!root && attachmentDraftImages(root, attachmentDraftCards(root)).length > 0
  }

  const beginUserImageCapture = () => {
    userImageCaptureSerial += 1
    const token = `img:${Date.now().toString(36)}:${userImageCaptureSerial.toString(36)}`
    const turns = hasNativeImageScope() ? fileUserTurns() : userTurns()
    const baselineImages = new Map(
      [...document.querySelectorAll('img')].map((image) => [image, imageSourceOf(image)])
    )
    // Snapshot the upload cache before submission. A paste for the NEXT message
    // must not be merged into this message while its image reads are pending.
    const filesPromise = lastDraftImagePromise
    const rememberedFiles = Date.now() - lastDraftImageCapturedAt <= 120_000
      ? filesPromise : Promise.resolve([])
    pendingUserImageCaptures.set(token, {
      baselineTurn: turns.length > 0 ? turns[turns.length - 1] : null,
      baselineImages,
      filesPromise,
      draftPromise: Promise.all([captureDraftImageAttachments(), rememberedFiles])
        .then((batches) => mergeImageAttachments(...batches))
    })
    return token
  }

  const discardUserImageCapture = (token) => {
    if (token) pendingUserImageCaptures.delete(token)
  }

  const blobToBase64 = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error || new Error('attachment read failed'))
    reader.onload = () => {
      const value = String(reader.result || '')
      const comma = value.indexOf(',')
      resolve(comma >= 0 ? value.slice(comma + 1) : '')
    }
    reader.readAsDataURL(blob)
  })

  const imageDataKey = async (base64) => {
    try {
      if (!globalThis.crypto?.subtle) return base64
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
      return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
    } catch (_) {
      return base64
    }
  }

  // Different capture paths can encode identical pixels as different PNG bytes.
  // Normalize only for de-duplication; the original bytes remain the persisted data.
  const canonicalImageKey = async (blob) => {
    try {
      if (typeof createImageBitmap !== 'function') return ''
      const bitmap = await createImageBitmap(blob)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d')
      if (!context) {
        bitmap.close()
        return ''
      }
      context.drawImage(bitmap, 0, 0)
      bitmap.close()
      const dataUrl = canvas.toDataURL('image/png')
      const comma = dataUrl.indexOf(',')
      if (comma < 0) return ''
      return imageDataKey(dataUrl.slice(comma + 1))
    } catch (_) {
      return ''
    }
  }

  const imageSourceOf = (image) => {
    if (!image) return ''
    const direct = String(image.currentSrc || image.src || '').trim()
    if (direct) return direct
    for (const attribute of ['data-src', 'data-original', 'data-url']) {
      const value = String(image.getAttribute(attribute) || '').trim()
      if (value) return value
    }
    const srcset = String(image.getAttribute('srcset') || '').trim()
    return srcset ? srcset.split(',')[0].trim().split(/\s+/)[0] : ''
  }

  const imageLooksLikeAttachment = (image) => {
    const src = imageSourceOf(image)
    if (!src) return false
    // Local upload previews are usually blob URLs and can still report zero
    // natural dimensions while React is hydrating them.
    if (/^(?:blob:|data:image\/)/i.test(src)) return true
    const width = Number(image.naturalWidth || image.width || 0)
    const height = Number(image.naturalHeight || image.height || 0)
    return width >= 40 && height >= 40
  }

  const collectImages = (root) => {
    if (!root) return []
    const found = []
    if (root.tagName === 'IMG') found.push(root)
    found.push(...root.querySelectorAll('img'))
    return found
  }

  // Measured attachment markup is authoritative. Page-wide image discovery
  // would otherwise archive account avatars and decorative images as uploads.
  const hasNativeImageScope = () => !!(PAGE.fileDraftCardSelector || PAGE.fileAttachmentCardSelector ||
    PAGE.fileDraftImageSelector || PAGE.fileSentImageSelector)
  const sentImageCandidates = (turn) => {
    const root = fileAttachmentRoot(turn)
    if (!root) return []
    if (PAGE.fileSentImageSelector) return [...root.querySelectorAll(PAGE.fileSentImageSelector)]
    if (PAGE.fileAttachmentCardSelector) return [...root.querySelectorAll(PAGE.fileAttachmentCardSelector)].flatMap(collectImages)
    return collectImages(root)
  }

  const imageMimeType = (source) => {
    const value = String(source || '').toLowerCase()
    if (value.startsWith('data:image/')) {
      const match = /^data:([^;,]+)/i.exec(value)
      if (match) return match[1]
    }
    const extension = value.split(/[?#]/)[0].split('.').pop()
    return {
      png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
      gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml'
    }[extension] || ''
  }

  const sourceFileNameForImage = (image) => {
    const alt = String(image.getAttribute('alt') || '').trim()
    if (alt && /\.[a-z0-9]{2,8}$/i.test(alt)) return alt
    try {
      const url = new URL(String(image.currentSrc || image.src || ''), location.href)
      const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '')
      if (last && /\.[a-z0-9]{2,8}$/i.test(last)) return last
    } catch (_) {
      /* fall through */
    }
    return ''
  }

  const fileNameForImage = (image, index, mimeType) => {
    const sourceName = sourceFileNameForImage(image)
    if (sourceName) return sourceName
    const ext = {
      'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
      'image/avif': 'avif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg'
    }[mimeType] || 'img'
    return `image-${index + 1}.${ext}`
  }

  const fileNameForFile = (file, index, mimeType) => {
    const name = String(file?.name || '').trim()
    if (name) return name
    const ext = {
      'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
      'image/avif': 'avif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg'
    }[mimeType] || 'img'
    return `image-${index + 1}.${ext}`
  }

  const readFileAttachment = async (file, index) => {
    const mimeType = String(file?.type || '').toLowerCase()
    if (!mimeType.startsWith('image/')) return null
    try {
      const dataBase64 = await blobToBase64(file)
      if (!dataBase64) return null
      return {
        sourceKind: 'file',
        fileName: fileNameForFile(file, index, mimeType),
        mimeType,
        dataBase64,
        width: null,
        height: null,
        sizeBytes: Number(file.size || 0),
        contentKey: (await canonicalImageKey(file)) || dataBase64
      }
    } catch (_) {
      return null
    }
  }

  const readImageAttachment = async (image, index) => {
    const source = imageSourceOf(image)
    if (!source) return null
    try {
      const response = await fetch(source, { credentials: 'include' })
      if (!response.ok) throw new Error(`image fetch failed: ${response.status}`)
      const blob = await response.blob()
      const mimeType = String(blob.type || imageMimeType(source)).toLowerCase()
      if (!mimeType.startsWith('image/')) return null
      const dataBase64 = await blobToBase64(blob)
      if (!dataBase64) return null
      return {
        sourceKind: 'preview',
        sourceFileName: sourceFileNameForImage(image),
        fileName: fileNameForImage(image, index, mimeType),
        mimeType,
        dataBase64,
        width: Number(image.naturalWidth || image.width || 0) || null,
        height: Number(image.naturalHeight || image.height || 0) || null,
        sizeBytes: Number(blob.size || 0),
        contentKey: (await canonicalImageKey(blob)) || dataBase64
      }
    } catch (_) {
      // A sent-turn image can be rendered from a browser blob or a URL that refuses
      // fetch(), even though the page has already decoded it for display. Reading the
      // decoded element through a canvas covers blob URLs and same-origin thumbnails.
      try {
        if (!image.complete || Number(image.naturalWidth || image.width || 0) <= 0) return null
        const width = Number(image.naturalWidth || image.width || 0)
        const height = Number(image.naturalHeight || image.height || 0)
        if (width <= 0 || height <= 0) return null
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d')
        if (!context) return null
        context.drawImage(image, 0, 0, width, height)
        const dataUrl = canvas.toDataURL('image/png')
        const comma = dataUrl.indexOf(',')
        if (comma < 0) return null
        const dataBase64 = dataUrl.slice(comma + 1)
        if (!dataBase64) return null
        return {
          sourceKind: 'preview',
          sourceFileName: sourceFileNameForImage(image),
          fileName: fileNameForImage(image, index, 'image/png'),
          mimeType: 'image/png',
          dataBase64,
          width,
          height,
          sizeBytes: Math.floor(dataBase64.length * 0.75),
          contentKey: await imageDataKey(dataBase64)
        }
      } catch (_) {
        return null
      }
    }
  }

  const mergeImageAttachments = (...batches) => {
    const candidates = batches.flat().filter((attachment) => attachment?.dataBase64)
    const originals = []
    const previews = []
    const seen = new Set()
    // Prefer the uploaded bytes even when the DOM preview was read first.
    for (const attachment of [
      ...candidates.filter((item) => item.sourceKind === 'file'),
      ...candidates.filter((item) => item.sourceKind !== 'file')
    ]) {
      const key = attachment.contentKey || attachment.dataBase64
      if (seen.has(key)) continue
      seen.add(key)
      if (attachment.sourceKind === 'file') originals.push(attachment)
      else previews.push(attachment)
    }

    // ChatGPT can resize/re-encode an upload and rename its preview to name(1).jpg.
    // Pixel hashes then differ. Use the existing per-platform filename evidence
    // only for an unambiguous one-preview/one-original pair in this capture.
    // Never collapse two originals or guess from visual similarity: screenshots
    // with a small but meaningful difference must remain separate attachments.
    const matches = previews.map((preview) => preview.sourceFileName
      ? attachmentNameEvidence([preview.sourceFileName], originals)
        .filter((evidence) => evidence.method !== 'missing').map((evidence) => evidence.index)
      : [])
    const claims = new Map()
    for (const indices of matches) {
      for (const index of indices) claims.set(index, (claims.get(index) || 0) + 1)
    }
    return [...originals, ...previews.filter((_, index) =>
      matches[index].length !== 1 || claims.get(matches[index][0]) !== 1
    )]
  }

  const readImageCandidates = async (images, files = []) => {
    const attachments = []
    const seenSources = new Set()
    const seenData = new Set()
    for (const file of files) {
      const attachment = await readFileAttachment(file, attachments.length)
      const contentKey = attachment?.contentKey || attachment?.dataBase64
      if (!attachment || !contentKey || seenData.has(contentKey)) continue
      seenData.add(contentKey)
      attachments.push(attachment)
    }
    for (const image of images) {
      const source = imageSourceOf(image)
      if (!source || seenSources.has(source) || !imageLooksLikeAttachment(image)) continue
      seenSources.add(source)
      const attachment = await readImageAttachment(image, attachments.length)
      const contentKey = attachment?.contentKey || attachment?.dataBase64
      if (!attachment || !contentKey || seenData.has(contentKey)) continue
      seenData.add(contentKey)
      attachments.push(attachment)
    }
    return mergeImageAttachments(attachments)
  }

  const captureDraftImageAttachments = async () => {
    const files = [...document.querySelectorAll('input[type="file"]')]
      .flatMap((input) => [...(input.files || [])])
      .filter((file) => String(file.type || '').startsWith('image/'))
    const images = []
    const seen = new Set()
    const nativeScope = hasNativeImageScope()
    if (nativeScope) {
      const root = attachmentRoot()
      if (root) images.push(...attachmentDraftImages(root, attachmentDraftCards(root)))
    } else {
      let root = attachmentRoot() || getComposer()
      for (let depth = 0; depth < 8 && root && root !== document.body; depth += 1, root = root.parentElement) {
        if (attachmentHasMessages(root)) break
        if ((PAGE.conversationLinkSelectors || []).some((selector) => root.querySelector(selector))) break
        for (const image of collectImages(root)) {
          if (seen.has(image)) continue
          seen.add(image)
          if (imageLooksLikeAttachment(image)) images.push(image)
        }
      }
    }
    // Some ChatGPT builds render the upload preview in a portal that is not an
    // ancestor of the composer. A blob URL is still a strong attachment signal;
    // ordinary remote page images are deliberately not included by this fallback.
    if (!nativeScope && images.length === 0) {
      for (const image of document.querySelectorAll('img')) {
        if (seen.has(image)) continue
        if ([...PAGE.messageSelectors, ...PAGE.assistantReplySelectors,
          ...(PAGE.fileUserTurnSelector ? [PAGE.fileUserTurnSelector] : [])]
          .some((selector) => image.closest(selector))) continue
        if (/^blob:/i.test(imageSourceOf(image))) {
          seen.add(image)
          images.push(image)
        }
      }
    }
    if (files.length === 0 && images.length === 0) return []
    return readImageCandidates(images, files)
  }

  const rememberDraftFiles = (fileList) => {
    // Automatic read_files uploads are archived by main, never by the next human send.
    if (fileSend) return
    const files = [...(fileList || [])]
      .filter((file) => String(file?.type || '').toLowerCase().startsWith('image/'))
    if (files.length === 0) return
    // Do not await inside the DOM event handler. FileReader continues after the
    // page has finished dispatching the event, and the next send can use the cache.
    lastDraftImageCapturedAt = Date.now()
    lastDraftImagePromise = readImageCandidates([], files).catch(() => [])
  }

  // Cover the three browser paths used by ChatGPT's attachment picker. Capture phase
  // is intentional because the app may stop propagation before a bubbling listener sees
  // the file input or drop target.
  document.addEventListener('change', (event) => {
    const target = event.target
    if (target instanceof HTMLInputElement && target.type === 'file') {
      if (fileSend && event.isTrusted) {
        const picked = [...(target.files || [])]
        if (fileSend.selected || picked.length !== fileSend.files.length || picked.some((file, index) => file.name !== fileSend.files[index].fileName || file.size !== fileSend.files[index].sizeBytes)) fileSend.edited = true
      }
      rememberDraftFiles(target.files)
    }
  }, true)
  document.addEventListener('paste', (event) => {
    if (fileSend && event.isTrusted && event.clipboardData?.files?.length) fileSend.edited = true
    rememberDraftFiles(event.clipboardData?.files)
  }, true)
  document.addEventListener('drop', (event) => {
    if (fileSend && event.isTrusted && event.dataTransfer?.files?.length) fileSend.edited = true
    rememberDraftFiles(event.dataTransfer?.files)
  }, true)
  document.addEventListener('beforeinput', (event) => {
    const composer = getComposer()
    if (!event.isTrusted || !composer || !composer.contains(event.target)) return
    if (fileSend) fileSend.edited = true
    if (dotSend) dotSend.edited = true
  }, true)

  const takeUserImageAttachments = async (token) => {
    const capture = pendingUserImageCaptures.get(token)
    if (!capture) return []
    pendingUserImageCaptures.delete(token)

    // Read the file input/thumbnail captured before ChatGPT clears the composer.
    // This is the reliable path for local files and blob previews; waiting for
    // the sent turn alone loses both when the SPA replaces the composer.
    try {
      const draftAttachments = await Promise.race([
        capture.draftPromise || Promise.resolve([]),
        new Promise((resolve) => setTimeout(() => resolve([]), 2200))
      ])
      const mergedDraftAttachments = mergeImageAttachments(Array.isArray(draftAttachments) ? draftAttachments : [])
      if (lastDraftImagePromise === capture.filesPromise) {
        lastDraftImageCapturedAt = 0
        lastDraftImagePromise = Promise.resolve([])
      }
      if (mergedDraftAttachments.length > 0) {
        report({ event: 'user-image-capture', phase: 'draft', count: mergedDraftAttachments.length })
        return mergedDraftAttachments
      }
      report({ event: 'user-image-capture', phase: 'draft', count: 0 })
    } catch (_) {
      /* fall through to the sent-turn scan */
    }

    const deadline = Date.now() + 3000
    let turn = null
    let turnSeenAt = 0
    let images = []
    const nativeScope = hasNativeImageScope()
    const newImages = () => nativeScope ? [] : [...document.querySelectorAll('img')].filter((image) => {
      const previousSource = capture.baselineImages?.get(image)
      const source = imageSourceOf(image)
      return source !== '' && (previousSource === undefined || previousSource !== source) && imageLooksLikeAttachment(image)
    })
    while (Date.now() < deadline) {
      const turns = nativeScope ? fileUserTurns() : userTurns()
      const newest = turns.length > 0 ? turns[turns.length - 1] : null
      if (newest && newest !== capture.baselineTurn) {
        if (turn !== newest) {
          turn = newest
          turnSeenAt = Date.now()
        }
        images = (nativeScope ? sentImageCandidates(turn) : collectImages(turn)).filter((image) => imageLooksLikeAttachment(image))
        if (images.length > 0) break
        // Text-only sends should not make persistence wait the full timeout. Keep a
        // little longer than the old 700ms window because ChatGPT may append the
        // uploaded thumbnail after it has already inserted the text turn.
        if (Date.now() - turnSeenAt >= 1500) return []
      }
      images = newImages()
      if (images.length > 0) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (images.length === 0) {
      report({ event: 'user-image-capture', phase: 'sent-turn', count: 0 })
      return []
    }
    const attachments = await readImageCandidates(images)
    report({ event: 'user-image-capture', phase: 'sent-turn', count: attachments.length })
    return attachments
  }
  /* ------------------------------------------------------------------ *
   * Keeping the newest message in view
   * ------------------------------------------------------------------ */

  /**
   * The thread's scroll container.
   *
   * ChatGPT's class names are hashed and change without notice, so this is found
   * by BEHAVIOUR rather than by selector: the nearest ancestor that actually
   * overflows vertically. Walking up from the newest turn is tried first because
   * it is cheap and lands on the right element; the full scan is only a fallback
   * for the case where that chain has nothing scrollable in it.
   */
  const findScroller = () => {
    const nodes = queryAllMessages()
    let element = nodes.length > 0 ? nodes[nodes.length - 1].parentElement : null

    while (element) {
      const style = getComputedStyle(element)
      const scrolls = /(auto|scroll)/.test(style.overflowY)
      if (scrolls && element.scrollHeight > element.clientHeight + 4) return element
      element = element.parentElement
    }

    let best = null
    const all = document.querySelectorAll('div')
    for (let i = 0; i < all.length; i += 1) {
      const candidate = all[i]
      if (candidate.scrollHeight <= candidate.clientHeight + 4) continue
      if (!/(auto|scroll)/.test(getComputedStyle(candidate).overflowY)) continue
      // `>=`, not `>`: querySelectorAll returns document order, so on a tie the
      // later element is the INNER one. Between a wrapper and the thread inside
      // it, the thread is the one whose bottom actually matters.
      if (best === null || candidate.scrollHeight >= best.scrollHeight) best = candidate
    }
    return best
  }

  /**
   * Put the newest message back in view.
   *
   * A programmatic send does not make ChatGPT scroll the way a real click does:
   * the message we just injected, and the reply that follows it, land below the
   * fold and the user has to scroll by hand every single time. Its own
   * "stick to the bottom" heuristic is what the synthetic editing pipeline
   * appears to disturb, so the position is set outright instead of being
   * requested.
   *
   * `behavior: 'instant'` is deliberate. The thread is styled with smooth
   * scrolling, and an animated scroll here competes with the re-render that
   * immediately follows the send — the animation is cancelled part-way and
   * settles short, which is the same symptom in a new costume.
   */
  const scrollToBottom = () => {
    const target = findScroller()
    if (!target) return false
    const top = target.scrollHeight
    try {
      target.scrollTo({ top: top, behavior: 'instant' })
    } catch (_) {
      target.scrollTop = top
    }
    return true
  }

  /**
   * Re-assert the position for a moment after a send.
   *
   * The thread keeps growing as the new turn renders and again when the reply
   * starts, so a single scroll lands short. The window is short and fixed rather
   * than running until the reply finishes: past that point the user may be
   * reading something further up, and dragging them back would be worse than the
   * problem being fixed.
   */
  const SCROLL_SETTLE_MS = [0, 120, 350, 700, 1200]

  const scheduleScrollToBottom = () => {
    for (const delay of SCROLL_SETTLE_MS) {
      if (delay === 0) scrollToBottom()
      else setTimeout(scrollToBottom, delay)
    }
  }

  /* ------------------------------------------------------------------ *
   * Composer plumbing
   * ------------------------------------------------------------------ */

  const confirmedInjectionPlans = new Set()
  /**
   * A refresh due to the character budget or format errors waits for the next human send. A prompt
   * whose content changed (a terminal environment switch, the tool catalog) is news the model needs
   * now, so it also travels with the next automatic result, mid-task included.
   */
  const userPromptInjection = (conversationPromptInjected = false, result = false, toolResult = false) => {
    const active = state.enabled && state.promptInjectionEnabled
    const planDue = !!state.injectionPlanToken && !confirmedInjectionPlans.has(state.injectionPlanToken)
    const fullDue = planDue && state.injectionMode === 'full'
    const changedDue = planDue && ['full', 'delta'].includes(state.injectionMode) && ['changed', 'mostly-changed'].includes(state.injectionReason)
    const promptInjected = active && !!state.prefix &&
      (result ? changedDue : fullDue || changedDue || (!state.taskPromptInjected && !conversationPromptInjected))
    const remind = !result || (toolResult && state.replyProtocolOnToolResults)
    const prefix = active ? (promptInjected ? state.prefix : remind ? state.replyProtocolPrefix : '') : ''
    const full = promptInjected && state.prefixIncludesReplyProtocol
    const replyProtocolLength = full
      ? state.replyProtocolFullLength
      : promptInjected && state.prefixReplyProtocolLength > 0
        ? state.prefixReplyProtocolLength
        : state.replyProtocolPrefix.length
    // Snapshot the counts configured WITH this exact prefix. A send can outlive a
    // reconfiguration; its acknowledgement must not estimate the next task's prompt.
    const usage = promptInjected ? state.contextPrefixUsage : state.contextReminderUsage
    return { prefix, metadata: { promptInjected, ...(promptInjected && state.injectionPlanToken ? { injectionPlanToken: state.injectionPlanToken } : {}), ...(prefix && state.replyProtocolVersion ? {
      replyProtocolVersion: state.replyProtocolVersion,
      replyProtocolKind: full ? 'full' : 'short',
      replyProtocolLength
    } : {}), ...(prefix && usage ? { contextUsage: { ...usage, id: Date.now().toString(36) + ':' + Math.random().toString(36).slice(2) } } : {}) } }
  }

  const confirmPromptInjection = (metadata) => {
    if (!metadata.promptInjected) return
    state.taskPromptInjected = true
    if (metadata.injectionPlanToken) {
      confirmedInjectionPlans.add(metadata.injectionPlanToken)
      if (confirmedInjectionPlans.size > 64) confirmedInjectionPlans.delete(confirmedInjectionPlans.values().next().value)
    }
  }

  const reportUserInjection = (injection, generation = state.taskPromptGeneration) => {
    if (!injection.prefix) return
    state.injectedCount++
    report({ event: 'injected', count: state.injectedCount, prefixLength: injection.prefix.length,
      taskPromptGeneration: generation, ...injection.metadata })
  }

  /**
   * Select everything in the composer, so the next write REPLACES it.
   *
   * This used to collapse the selection to the start, on the assumption that
   * `execCommand('insertText')` would then insert there. It does not: in a ProseMirror
   * contenteditable the text landed at the END, after whatever the user had typed — observed as
   * "the prompt appears after my sentence". `hasPrefix()` then failed (the prompt was not at the
   * front), so the next keystroke composed again and appended a second copy, and the send never
   * went out.
   *
   * Selecting all removes the dependency on caret placement entirely: the composed string
   * already contains both the prompt and the user's text, so replacing the contents with it is
   * the correct operation no matter where the caret happened to be. It also makes the
   * contenteditable path mean the same thing as the textarea path, which has always been a
   * whole-value replace — one behaviour instead of two.
   */
  const selectAllIn = (element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  }

  const insertText = (element, text) => writeComposer(element, text)

  const controlDisabled = (el) =>
    el.disabled === true || el.getAttribute('aria-disabled') === 'true' ||
    (PAGE.disabledControlSelectors || []).some((selector) => el.matches(selector))

  /**
   * The composer's own toolbar controls — the first ancestor holding more than one button.
   *
   * The SAME traversal as `tools/diag/chatgpt-dom-probe.js` uses for its
   * `composer toolbar buttons` section, deliberately: that section is what identified this
   * neighbourhood before, and a report from a real failure should be readable beside it.
   */
  /**
   * Everything that can act as a control.
   *
   * ONE definition, used for BOTH the walk up and the collection. They used to disagree — the
   * walk stopped at the first ancestor holding two `<button>`s while the collection also took
   * `[role="button"]` — and that is why the DeepSeek snapshot was useless: on that site the
   * composer's controls are all `<div role="button">`, so the walk never stopped near the
   * composer at all. It climbed to the first ancestor with real buttons and returned a slice of
   * the page: twelve feature chips, no primary action, exactly where the answer should have been.
   */
  const CONTROL_SELECTOR = 'button, [role="button"]'

  const composerToolbarRoot = () => {
    const element = getComposer()
    if (!element) return null
    let node = element
    let hops = 0
    while (node && node !== document.body && hops < 10) {
      if ([...node.querySelectorAll(CONTROL_SELECTOR)].filter(isVisibleElement).length >= 2) break
      node = node.parentElement
      hops += 1
    }
    if (!node || node === document.body || hops >= 10) return null
    return node
  }

  const composerToolbarControls = () => {
    const root = composerToolbarRoot()
    return root ? [...root.querySelectorAll(CONTROL_SELECTOR)].filter(isVisibleElement) : []
  }

  const focusModelClickPoint = (target, fraction = null, dismiss = false, validate = null) => {
    const focusClickRole = value => {
      const allowed = ['menu', 'group', 'listbox', 'menuitem', 'menuitemradio', 'button', 'dialog', 'presentation']
      return allowed.includes(value) ? value : (value ? 'other' : 'none')
    }
    const focusClickOverflow = value => ['visible', 'hidden', 'clip', 'auto', 'scroll'].includes(value) ? value : 'other'
    const hasAttr = (node, attr) => node?.hasAttribute ? node.hasAttribute(attr) : (node?.getAttribute?.(attr) !== null && node?.getAttribute?.(attr) !== undefined)
    const focusClipAttr = node => {
      if (node?.matches?.('[data-model-picker-view]') || hasAttr(node, 'data-model-picker-view')) return 'picker-view'
      if (node?.matches?.('[data-merged-picker]') || hasAttr(node, 'data-merged-picker')) return 'merged-picker'
      if (node?.matches?.('[data-radix-popper-content-wrapper]') || hasAttr(node, 'data-radix-popper-content-wrapper')) return 'popper'
      if (node?.getAttribute?.('role') === 'menu') return 'menu'
      return hasAttr(node, 'aria-hidden') ? 'aria-hidden' : 'none'
    }
    const focusRectBounds = (prefix, rect) => {
      if (!rect) return {}
      const out = {}
      const assign = (suffix, val) => {
        if (typeof val === 'number' && Number.isFinite(val)) out[prefix + suffix] = Math.max(-20000, Math.min(20000, Math.round(val)))
      }
      assign('Left', rect.left)
      assign('Top', rect.top)
      assign('Right', Number.isFinite(rect.right) ? rect.right : (rect.left + (rect.width || 0)))
      assign('Bottom', Number.isFinite(rect.bottom) ? rect.bottom : (rect.top + (rect.height || 0)))
      return out
    }
    if (!target?.isConnected || !isVisibleElement(target)) return { ok: false, detail: 'target-not-visible' }
    if (controlDisabled(target)) return { ok: false, detail: 'target-disabled' }
    if (validate && !validate()) return { ok: false, detail: 'target-stale' }
    if (dismiss) return { ok: true, keyCode: 'Escape' }
    const box = target.getBoundingClientRect()
    const styleOf = typeof getComputedStyle === 'function' ? getComputedStyle : null
    const scaled = fraction === null ? .5 : styleOf?.(target)?.direction === 'rtl' ? 1 - fraction : fraction
    const x = Math.max(box.left + 1, Math.min(box.right - 1, box.left + box.width * scaled)), y = box.top + box.height / 2
    if (box.width < 3 || box.height < 3 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) {
      return {
        ok: false, detail: 'target-offscreen', scrollable: true,
        diagInfo: {
          clipAxis: (box.width < 3 || box.height < 3) ? 'size' : 'viewport', clipScrollable: true,
          ...focusRectBounds('target', box),
          clipLeft: 0, clipTop: 0, clipRight: Math.round(innerWidth), clipBottom: Math.round(innerHeight),
          viewportWidth: Math.round(innerWidth), viewportHeight: Math.round(innerHeight)
        }
      }
    }
    if (styleOf && styleOf(target)?.position !== 'fixed') {
      let clipped = false, scrollable = false, anyX = false, anyY = false, firstClip = null
      for (let anc = target.parentElement, depth = 1; anc && anc !== document.body && anc !== document.documentElement; anc = anc.parentElement, depth++) {
        const style = styleOf(anc)
        if (!style || style.display === 'contents') continue
        const clipX = ['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowX)
        const clipY = ['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowY)
        if (clipX || clipY) {
          const abox = anc.getBoundingClientRect?.()
          const clippedX = clipX && (x < abox?.left + 1 || x >= abox?.right - 1)
          const clippedY = clipY && (y < abox?.top + 1 || y >= abox?.bottom - 1)
          if (abox && abox.width > 0 && abox.height > 0 && (clippedX || clippedY)) {
            clipped = true
            if (clippedX) anyX = true
            if (clippedY) anyY = true
            if (!firstClip) firstClip = { anc, style, abox, depth }
            if ((clippedX && ['auto', 'scroll'].includes(style.overflowX)) ||
              (clippedY && ['auto', 'scroll'].includes(style.overflowY))) scrollable = true
          }
        }
        if (style.position === 'fixed') break
      }
      if (clipped) {
        const c = firstClip.anc
        return {
          ok: false, detail: 'target-offscreen', scrollable,
          diagInfo: {
            clipAxis: anyX && anyY ? 'xy' : anyX ? 'x' : 'y', clipScrollable: scrollable,
            clipOverflowX: focusClickOverflow(firstClip.style.overflowX),
            clipOverflowY: focusClickOverflow(firstClip.style.overflowY),
            clipRole: focusClickRole(c.getAttribute?.('role')), clipAttr: focusClipAttr(c),
            clipDepth: Math.min(30, firstClip.depth),
            ...(hasAttr(c, 'aria-hidden') ? { clipAriaHidden: c.getAttribute?.('aria-hidden') === 'true' } : {}),
            ...(hasAttr(c, 'data-transitions-ready') ? { clipTransitionsReady: c.getAttribute?.('data-transitions-ready') !== 'false' } : {}),
            ...(hasAttr(c, 'data-reduced-motion') ? { clipReducedMotion: c.getAttribute?.('data-reduced-motion') !== 'false' } : {}),
            ...focusRectBounds('target', box), ...focusRectBounds('clip', firstClip.abox),
            clipScrollTop: Math.max(0, Math.round(c.scrollTop || 0)),
            clipScrollHeight: Math.max(0, Math.round(c.scrollHeight || 0)),
            clipClientHeight: Math.max(0, Math.round(c.clientHeight || 0)),
            clipScrollLeft: Math.max(0, Math.round(c.scrollLeft || 0)),
            clipScrollWidth: Math.max(0, Math.round(c.scrollWidth || 0)),
            clipClientWidth: Math.max(0, Math.round(c.clientWidth || 0)),
            viewportWidth: Math.round(innerWidth), viewportHeight: Math.round(innerHeight)
          }
        }
      }
    }
    const hit = document.elementFromPoint(x, y)
    if (!hit || !target.contains(hit)) {
      const menu = target.closest?.('[role="menu"], [role="listbox"], [role="dialog"]')
      const hitBox = hit?.getBoundingClientRect?.()
      return {
        ok: false, detail: 'hit-test-missed',
        diagInfo: {
          hitRelation: !hit ? 'null' : hit.contains?.(target) ? 'ancestor' : (menu && menu.contains?.(hit)) ? 'same-menu' : 'outside',
          hitRole: focusClickRole(hit?.getAttribute?.('role')),
          ...focusRectBounds('target', box),
          ...(hitBox ? focusRectBounds('hit', hitBox) : {})
        }
      }
    }
    return { ok: true, x, y }
  }

  const focusAiStudioRunSettings = () => {
    const settings = PAGE.focus?.runSettings
    if (!settings) return null
    const panels = queryAll([settings.panelSelector]).filter(isVisibleElement)
    return panels.length === 1 ? panels[0] : null
  }

  const focusAiStudioControl = (selector, root = document) => {
    const controls = [...root.querySelectorAll(selector)].filter(isVisibleElement)
    return controls.length === 1 ? controls[0] : null
  }

  const focusAiStudioToolsRoot = () => focusAiStudioControl(PAGE.focus.runSettings.toolsDialogSelector) || focusAiStudioRunSettings()

  const focusAiStudioModelMenu = () => focusAiStudioControl(PAGE.focus.modelSettings.menuSelector)

  const focusAiStudioCategory = (menu, label) => {
    const buttons = [...(menu?.querySelectorAll(PAGE.focus.modelSettings.categorySelector) || [])]
      .filter(button => isVisibleElement(button) && collapse(button.textContent) === label)
    return buttons.length === 1 ? buttons[0] : null
  }

  const focusAiStudioModelOptions = (menu, category) => {
    if (focusAiStudioCategory(menu, category)?.getAttribute('aria-selected') !== 'true') return []
    const rules = PAGE.focus.modelSettings
    const options = [...menu.querySelectorAll(rules.modelOptionSelector)]
      .filter(node => isVisibleElement(node) && !controlDisabled(node))
      .map(node => {
        const title = node.querySelector(rules.modelOptionLabelSelector)
        const value = /^model-carousel-row-(?:models\/)?([a-z0-9][a-z0-9._-]{0,79})$/i.exec(node.id)?.[1]
        return { node, title, value, label: collapse(title?.textContent) }
      })
      .filter(option => option.value && option.label && option.label.length <= 100 && isVisibleElement(option.title))
    const counts = new Map()
    for (const { value } of options) counts.set(value, (counts.get(value) || 0) + 1)
    return options.filter(option => counts.get(option.value) === 1)
  }

  const focusAiStudioEffortOptions = menu => {
    const rules = PAGE.focus.modelSettings.effort
    const options = [...(menu?.querySelectorAll(rules.optionSelector) || [])].filter(isVisibleElement).map(node => {
      const label = collapse(node.textContent)
      return { node, label, value: label.toLowerCase().replace(/\s+/g, '-'),
        selected: node.getAttribute('aria-selected') === 'true', disabled: controlDisabled(node) }
    }).filter(option => /^[a-z0-9][a-z0-9-]{0,79}$/.test(option.value))
    return options.length <= 20 && new Set(options.map(option => option.value)).size === options.length ? options : []
  }

  const focusAsciiModelValue = label => {
    if (/^[A-Za-z0-9][A-Za-z0-9 ._()+:/-]{0,79}$/.test(label)) return label
    const encoded = encodeURIComponent(label)
    let hex = ''
    for (let i = 0; i < encoded.length; i++) {
      if (encoded[i] === '%' && /^[0-9A-Fa-f]{2}$/.test(encoded.slice(i + 1, i + 3))) {
        hex += encoded.slice(i + 1, i + 3).toLowerCase()
        i += 2
      } else {
        hex += encoded.charCodeAt(i).toString(16).padStart(2, '0')
      }
    }
    const value = 'u8:' + hex
    return value.length <= 80 ? value : ''
  }

  const focusChatgptModelLabel = (node, rules) => {
    const root = (rules.modelLabelRootSelector && node?.querySelector?.(rules.modelLabelRootSelector)) || node
    if (!root) return ''
    if (!root.childNodes?.length) return collapse(root.textContent || '')
    const skip = el => !el || el.nodeType !== 1 ? false :
      el.getAttribute?.('aria-hidden') === 'true' || el.getAttribute?.('hidden') != null ||
      el.getAttribute?.('role') === 'img' || el.matches?.('.sr-only') ||
      (el.tagName || el.localName || '').toLowerCase() === 'svg'
    const visit = current => {
      if (!current) return ''
      if (current.nodeType === 3) return collapse(current.nodeValue)
      if (current !== node && skip(current)) return ''
      for (const child of current.childNodes || []) {
        const text = visit(child)
        if (text) return text
      }
      return ''
    }
    return visit(root) || collapse(root.textContent || '')
  }

  const focusChatgptModelOptions = (menu, rules) => {
    if (!menu) return []
    const items = [...menu.querySelectorAll(rules.modelSelector)]
      .filter(node => !controlDisabled(node) && node.getAttribute?.('aria-disabled') !== 'true')
      .map(node => {
        const label = focusChatgptModelLabel(node, rules)
        const value = label && label.length <= 100 ? focusAsciiModelValue(label) : ''
        return { node, value, label, selected: node.getAttribute?.('aria-checked') === 'true' }
      })
      .filter(item => item.value && item.label)
    if (!items.length) return []
    return new Set(items.map(item => item.value)).size === items.length ? items : null
  }

  const focusChatgptSubmenuParts = (menu, rules) => {
    if (!menu || !rules?.submenuToggleSelector) return null
    const listRoot = menu.querySelector?.('[data-model-picker-list]') || menu
    const toggles = [...(listRoot.querySelectorAll?.(rules.submenuToggleSelector) || [])]
      .filter(node => !controlDisabled(node))
    if (toggles.length !== 1) return null
    const toggle = toggles[0]
    const id = toggle.getAttribute('aria-controls')
    const panel = toggle.getAttribute('aria-expanded') === 'true' && id ? document.getElementById(id) : null
    const validPanel = panel?.getAttribute('role') === 'menu' && isVisibleElement(panel) && !controlDisabled(panel) &&
      (!toggle.id || (panel.getAttribute('aria-labelledby') || '').split(/\s+/).includes(toggle.id))
      ? panel : null
    return { toggle, panel: validPanel }
  }

  const focusChatgptSelectionLabelModel = (menu, rules, models, fallbackLabel = null) => {
    if (!menu || !rules?.selectionLabelSelector || !models?.length) return null
    const toggles = [...(menu.querySelectorAll?.(rules.viewToggleSelector) || [])]
      .filter(node => isVisibleElement(node) && !node.closest?.('[aria-hidden="true"]'))
    const raw = toggles.length === 1
      ? collapse(toggles[0].querySelector?.(rules.selectionLabelSelector)?.textContent || '')
      : collapse(fallbackLabel || '')
    if (!raw) return null
    const lower = raw.toLowerCase()
    const exact = models.filter(option => option.label.toLowerCase() === lower)
    if (exact.length === 1) return exact[0].value
    const strip = text => text.replace(/^GPT[- ]+/i, '').toLowerCase()
    const stripped = strip(raw)
    const relaxed = models.filter(option => strip(option.label) === stripped)
    return relaxed.length === 1 ? relaxed[0].value : null
  }

  const focusChatgptEffortLabel = value => ({
    none: 'Instant',
    low: 'Low',
    minimal: 'Minimal',
    light: 'Light',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra High',
    max: 'Max'
  })[value] || value

  const focusChatgptSliderRange = (slider, input, rules) => {
    if (!slider || !input || controlDisabled(slider) ||
      slider.closest?.('[aria-disabled="true"], [data-locked="true"]') ||
      slider.querySelector?.('[aria-disabled="true"], [data-locked="true"]') !== null ||
      input.getAttribute('aria-valuemin') !== '0') return null
    const max = Number(input.getAttribute('aria-valuemax'))
    if (!Number.isSafeInteger(max)) return null
    return rules.effortRanges?.[max] || (max === 2 ? rules.efforts : null)
  }

  const focusModelPickerParts = () => {
    const rules = PAGE.focus?.modelSettings
    if (!rules) return null
    if (rules.kind === 'aistudio') {
      const panel = focusAiStudioRunSettings()
      const trigger = panel && queryFirstVisible([rules.triggerSelector], panel)
      if (!trigger) return null
      const effortTrigger = queryFirstVisible([rules.effort.triggerSelector], panel)
      let effortMenu = null
      if (effortTrigger?.getAttribute('aria-expanded') === 'true') {
        // The measured Angular Material listbox uses the trigger ID plus "-panel".
        // It may omit aria-controls even while expanded.
        const menuId = effortTrigger.getAttribute('aria-controls') || (effortTrigger.id ? effortTrigger.id + '-panel' : null)
        const menu = menuId && document.getElementById(menuId)
        if (menu && menu.matches(rules.effort.menuSelector) && isVisibleElement(menu)) effortMenu = menu
      }
      return { rules, trigger, effortTrigger, effortMenu }
    }
    const scope = rules.kind === 'gemini' ? getComposer()?.closest(rules.composerScopeSelector) : document
    if (!scope) return null
    const triggers = queryAll([rules.triggerSelector]).filter(node => isVisibleElement(node) && (scope === document || scope.contains(node)))
    if (triggers.length !== 1) return null
    const trigger = triggers[0], id = trigger.getAttribute('aria-controls')
    if (trigger.getAttribute('aria-expanded') !== 'true') return { trigger, menu: null, rules }
    const candidate = id ? document.getElementById(id) : null
    if (rules.kind === 'gemini') {
      // Material menus render in a portal. An older trigger can omit aria-controls;
      // only accept an unambiguous visible popup containing Gemini model buttons.
      const menus = candidate ? [candidate] : queryAll(['[role="menu"], [role="listbox"]'])
      const matches = menus.filter(node => isVisibleElement(node) && ['menu', 'listbox'].includes(node.getAttribute('role')) &&
        (node === candidate || node.querySelector(rules.modelSelector)))
      return { trigger, menu: matches.length === 1 ? matches[0] : null, rules }
    }
    const menu = candidate?.getAttribute('role') === 'menu' && isVisibleElement(candidate) && trigger.id &&
      (candidate.getAttribute('aria-labelledby') || '').split(/\s+/).includes(trigger.id) ? candidate : null
    return { trigger, menu, rules }
  }

  const focusGeminiModelLabel = (node, selector) => {
    const label = collapse(node.querySelector(selector)?.textContent)
    if (label) return label
    // Older menus put the model name first, before its description and icon labels.
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (text.parentElement?.closest('mat-icon, svg, [role="img"], [aria-hidden="true"], [hidden]')) continue
      const content = collapse(text.nodeValue)
      if (content) return content
    }
    return ''
  }

  const focusGeminiModelName = label => label.replace(/^(?:Gemini\s+)?\d+(?:\.\d+)*\s+/i, '').replace(/[\s-]+/g, '').toLowerCase()

  const focusGeminiModelOption = (node, rules) => {
    if (!node || !isVisibleElement(node) || controlDisabled(node) || node.closest?.('[data-locked="true"]') ||
      [...(node.querySelectorAll?.('mat-icon') || [])].some(icon => /^(?:lock|lock_outline|lock_filled)$/.test(icon.getAttribute('fonticon') || collapse(icon.textContent)))) {
      return null
    }
    const prefix = 'bard-mode-option-'
    const testIds = [node.getAttribute('data-test-id'), node.getAttribute('data-testid')]
    const id = testIds.find(testId => testId?.startsWith(prefix) && testId.length > prefix.length)?.slice(prefix.length)
    const selected = ['aria-checked', 'aria-selected'].some(attr => node.getAttribute(attr) === 'true')
    if (id) {
      const value = /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id) && !/^upsell(?:[_-]|$)/i.test(id) ? id : ''
      const label = focusGeminiModelLabel(node, rules.modelLabelSelector)
      return value && label.length > 0 && label.length <= 100 ? { node, value, label, selected } : null
    }
    // Gemini tasks can put an empty ID on a selectable row. Its model sublabel
    // supplies a local key in a namespace separate from native model IDs.
    const label = collapse(node.querySelector?.(rules.modelLabelSelector)?.textContent)
    const key = 'label:' + label.toLowerCase()
    const value = testIds.includes(prefix) && key.length <= 80 && /^[a-z0-9][a-z0-9 ._()+:/-]*$/i.test(label) ? key : ''
    return value && label.length > 0 && label.length <= 100 ? { node, value, label, selected } : null
  }

  const focusGeminiModelOptions = (menu, rules) => [...(menu?.querySelectorAll(rules.modelSelector) || [])]
    .map(node => focusGeminiModelOption(node, rules))
    .filter(Boolean)

  let pendingGeminiModelPick = null
  let geminiModelPickSerial = 0
  const installGeminiModelSelectionObserver = () => {
    const rules = PAGE.focus?.modelSettings
    if (rules?.kind !== 'gemini') return
    let armedPress = null
    const eventOptionNode = event => {
      const target = event?.target
      const element = target && typeof target.closest === 'function' ? target : target?.parentElement
      const direct = element?.closest?.(rules.modelSelector)
      if (direct) return direct
      const path = typeof event?.composedPath === 'function' ? event.composedPath() : null
      if (!Array.isArray(path)) return null
      for (const item of path) {
        const node = item && typeof item.closest === 'function' ? item.closest(rules.modelSelector) : null
        if (node) return node
      }
      return null
    }
    const eventInRect = (event, rect) => {
      if (!rect || typeof event?.clientX !== 'number' || typeof event?.clientY !== 'number') return false
      if (event.clientX === 0 && event.clientY === 0) return false
      return event.clientX >= rect.left && event.clientX <= rect.right &&
        event.clientY >= rect.top && event.clientY <= rect.bottom
    }
    const triggerMatchesPick = (liveParts, pick) => {
      const settings = focusModelSettingsOf()
      if (settings.model === pick.value) return true
      if (settings.models.length > 0 || !liveParts?.trigger) return false
      const label = focusGeminiModelLabel(liveParts.trigger, rules.triggerLabelSelector)
      if (!label) return false
      return label.toLowerCase() === pick.label.toLowerCase() ||
        focusGeminiModelName(label) === focusGeminiModelName(pick.label)
    }
    const clearArmedPress = () => {
      if (armedPress?.releaseTimer) clearTimeout(armedPress.releaseTimer)
      armedPress = null
    }
    const startPick = (option, composerMode) => {
      focusModelSettingsOf(composerMode)
      const pick = {
        value: option.value,
        label: option.label,
        mode: composerMode,
        path: location.pathname,
        epoch: computerPageEpoch,
        token: ++geminiModelPickSerial,
        stable: 0,
        attempts: 0
      }
      pendingGeminiModelPick = pick
      const confirm = () => {
        if (pendingGeminiModelPick !== pick || focusModeChanging ||
          location.pathname !== pick.path || computerPageEpoch !== pick.epoch) return
        const liveParts = focusModelPickerParts()
        const closed = !!liveParts && liveParts.trigger.getAttribute('aria-expanded') !== 'true'
        const matched = closed && triggerMatchesPick(liveParts, pick)
        pick.stable = matched ? pick.stable + 1 : 0
        if (pick.stable >= 2) {
          pendingGeminiModelPick = null
          report({
            event: 'gemini-model-selected',
            geminiModelValue: pick.value,
            geminiModelLabel: pick.label,
            ...(pick.mode ? { geminiComposerMode: pick.mode } : {}),
            pagePath: pick.path,
            computerPageEpoch: pick.epoch
          })
          return
        }
        if (++pick.attempts >= 45) {
          pendingGeminiModelPick = null
          report({
            event: 'gemini-model-pick-unconfirmed',
            geminiModelValue: pick.value,
            ...(pick.mode ? { geminiComposerMode: pick.mode } : {}),
            triggerExpanded: liveParts?.trigger?.getAttribute?.('aria-expanded') ?? null,
            liveModel: focusModelSettingsOf().model ?? null,
            pagePath: pick.path
          })
          return
        }
        setTimeout(confirm, 60)
      }
      setTimeout(confirm, 60)
    }
    const armPress = event => {
      if (!event.isTrusted || focusModeChanging) return
      if (typeof event.button === 'number' && event.button !== 0) return
      const node = eventOptionNode(event)
      if (!node) return
      const option = focusGeminiModelOption(node, rules)
      if (!option) return
      const parts = focusModelPickerParts()
      if (parts?.menu?.contains && !parts.menu.contains(node)) return
      const composerMode = focusGeminiComposerMode(focusComposerModesOf().map(mode => mode.data))
      focusModelSettingsOf(composerMode)
      const rect = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null
      const bounds = rect && rect.width > 0 && rect.height > 0
        ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null
      if (armedPress && !armedPress.handled && armedPress.node === node &&
        armedPress.path === location.pathname && armedPress.epoch === computerPageEpoch && Date.now() - armedPress.at < 250) {
        armedPress.at = Date.now()
        if (bounds) armedPress.rect = bounds
        return
      }
      clearArmedPress()
      armedPress = {
        node,
        option: { value: option.value, label: option.label },
        composerMode,
        rect: bounds,
        path: location.pathname,
        epoch: computerPageEpoch,
        at: Date.now(),
        handled: false,
        releaseTimer: null
      }
    }
    const releasePress = event => {
      if (!event.isTrusted || focusModeChanging) return
      const armed = armedPress
      if (!armed || armed.handled || location.pathname !== armed.path || computerPageEpoch !== armed.epoch ||
        Date.now() - armed.at > 2000) return
      const node = eventOptionNode(event)
      const hitNode = node === armed.node ||
        (armed.node?.contains && typeof Node === 'function' && event.target instanceof Node && armed.node.contains(event.target))
      if (!hitNode && !eventInRect(event, armed.rect)) {
        clearArmedPress()
        return
      }
      if (armed.releaseTimer) return
      armed.releaseTimer = setTimeout(() => {
        if (armedPress !== armed || armed.handled || focusModeChanging ||
          location.pathname !== armed.path || computerPageEpoch !== armed.epoch) return
        armed.handled = true
        armedPress = null
        startPick(armed.option, armed.composerMode)
      }, 40)
    }
    document.addEventListener('pointerdown', armPress, true)
    document.addEventListener('mousedown', armPress, true)
    document.addEventListener('pointerup', releasePress, true)
    document.addEventListener('mouseup', releasePress, true)
    document.addEventListener('click', event => {
      if (!event.isTrusted || focusModeChanging) return
      const node = eventOptionNode(event)
      const option = node ? focusGeminiModelOption(node, rules) : null
      const parts = focusModelPickerParts()
      if (option && (!parts?.menu?.contains || parts.menu.contains(node))) {
        const composerMode = focusGeminiComposerMode(focusComposerModesOf().map(mode => mode.data)) ??
          (armedPress?.path === location.pathname && armedPress?.epoch === computerPageEpoch ? armedPress.composerMode : undefined)
        if (armedPress) {
          armedPress.handled = true
          clearArmedPress()
        }
        startPick(option, composerMode)
        return
      }
      const armed = armedPress
      if (!armed || armed.handled || location.pathname !== armed.path || computerPageEpoch !== armed.epoch ||
        Date.now() - armed.at > 2000) return
      const targetDetached = !event.target || event.target === document.body ||
        (typeof document.documentElement !== 'undefined' && event.target === document.documentElement) ||
        event.target?.isConnected === false
      if (node === armed.node || eventInRect(event, armed.rect) || targetDetached) {
        armed.handled = true
        clearArmedPress()
        startPick(armed.option, armed.composerMode)
      }
    }, true)
  }

  const focusGeminiEffortParts = (menu, rules) => {
    const settings = rules.effortMenu
    const toggles = [...(menu?.querySelectorAll(settings.toggleSelector) || [])].filter(node => isVisibleElement(node) && !controlDisabled(node) &&
      settings.toggleLabels.some(label => label.toLowerCase() === collapse(node.querySelector(settings.optionLabelSelector)?.textContent).toLowerCase()))
    if (toggles.length !== 1) return null
    const toggle = toggles[0], panel = document.getElementById(toggle.getAttribute('aria-controls'))
    if (panel?.getAttribute('role') !== 'menu' || controlDisabled(panel)) return { toggle, panel: null, expanded: false }
    return { toggle, panel, expanded: toggle.getAttribute('aria-expanded') === 'true' && isVisibleElement(panel) }
  }

  const focusGeminiEffortValue = (label, rules) => rules.effortMenu.levels.find(level =>
    level.labels.some(name => name.toLowerCase() === label.toLowerCase()))?.value ?? null

  const focusGeminiEffortOptions = (panel, rules) => [...(panel?.querySelectorAll(rules.effortMenu.optionSelector) || [])]
    .filter(node => !controlDisabled(node))
    .map(node => {
      const label = collapse(node.querySelector(rules.effortMenu.optionLabelSelector)?.textContent)
      return { node, label, value: focusGeminiEffortValue(label, rules), selected: node.getAttribute('aria-checked') === 'true' }
    })
    .filter(option => option.value !== null)

  const focusVisibleTextNodes = root => {
    const parts = []
    const visit = node => {
      if (!node) return
      if (node.nodeType === 3) {
        const text = collapse(node.nodeValue)
        if (text) parts.push(text)
        return
      }
      if (node.nodeType !== 1) return
      if (node.getAttribute?.('aria-hidden') === 'true' || node.getAttribute?.('hidden') != null ||
        node.getAttribute?.('role') === 'img' || (node.tagName || node.localName || '').toLowerCase() === 'svg' ||
        !isVisibleElement(node)) return
      for (const child of node.childNodes || []) visit(child)
    }
    visit(root)
    return parts
  }

  const focusClaudeMenuPanel = toggle => {
    if (!toggle || toggle.getAttribute('aria-expanded') !== 'true') return null
    const id = toggle.getAttribute('aria-controls')
    const panel = id ? document.getElementById(id) : null
    return panel?.getAttribute('role') === 'menu' && isVisibleElement(panel) && !controlDisabled(panel) ? panel : null
  }

  const focusClaudeSubmenuToggle = (menu, labels) => {
    if (!menu || !Array.isArray(labels) || !labels.length) return null
    const matches = [...menu.querySelectorAll('[role="menuitem"][aria-haspopup="menu"]')].filter(node => {
      if (!isVisibleElement(node) || controlDisabled(node)) return false
      const label = (focusVisibleTextNodes(node)[0] || '').toLowerCase()
      return labels.some(candidate => candidate.toLowerCase() === label)
    })
    return matches.length === 1 ? matches[0] : null
  }

  const focusClaudeRadioOptions = (menu, selector, idAttr) => [...(menu?.querySelectorAll(selector) || [])]
    .filter(node => isVisibleElement(node) && !controlDisabled(node))
    .map(node => {
      const rawId = collapse(node.getAttribute(idAttr) || '')
      const label = focusVisibleTextNodes(node)[0] || ''
      const value = /^[A-Za-z0-9][A-Za-z0-9 ._()+:/-]{0,79}$/.test(rawId) ? rawId : label
      return { node, value, label, selected: node.getAttribute('aria-checked') === 'true' }
    })
    .filter(({ value, label }) => /^[A-Za-z0-9][A-Za-z0-9 ._()+:/-]{0,79}$/.test(value) && label.length > 0 && label.length <= 100)

  /** Passive between explicit refreshes; never opens a menu from the polling loop. */
  const focusModelSettingsOf = (composerMode) => {
    const rules = PAGE.focus?.modelSettings
    if (!rules) { focusModelCache = null; return { model: null, effort: null, models: [], efforts: [] } }
    // A home send may pass through an interim /c/<id> before its final route.
    // Carry the confirmed selection through that send's generation, not just
    // the first hop. Explicit history navigation clears this in armBaseline.
    const sending = state.programmatic || state.awaitingReplySince !== 0 || fileSend?.submitted
    const firstSend = focusModelCache &&
      (focusModelCache.path === rules.newChatPath ||
        ((rules.kind === 'gemini' || rules.kind === 'aistudio') && focusModelCache.path === rules.newChatPath + '/') ||
        (rules.kind === 'aistudio' && /^(?:\/u\/\d+)?\/prompts\/new_chat\/?$/.test(focusModelCache.path)) ||
        (rules.kind === 'claude' && focusModelCache.path === '/') ||
        focusModelCache.firstSendGeneration === state.taskPromptGeneration) && sending &&
      new RegExp(rules.conversationPathPattern).test(location.pathname)
    if (!focusModelCache || (focusModelCache.path !== location.pathname && !firstSend) ||
      (composerMode && focusModelCache.composerMode !== composerMode)) {
      focusModelCache = { path: location.pathname, data: { model: null, effort: null, models: [], efforts: [] } }
    }
    if (composerMode) focusModelCache.composerMode = composerMode
    if (firstSend && focusModelCache.path !== location.pathname) focusModelCache.firstSendGeneration = state.taskPromptGeneration
    if (!sending || focusModelCache.firstSendGeneration !== state.taskPromptGeneration) delete focusModelCache.firstSendGeneration
    focusModelCache.path = location.pathname
    const data = focusModelCache.data
    if (focusModelCache.composerMode === 'task') data.effortSupported = false
    // React can replace or briefly remove the trigger while sending. A missing
    // DOM node is not evidence that the confirmed selection changed.
    const parts = focusModelPickerParts()
    if (!parts) return { ...data, models: data.models.slice(), efforts: data.efforts.slice() }
    const { trigger, menu } = parts
    if (rules.kind === 'aistudio') {
      const model = collapse(trigger.querySelector(rules.modelIdSelector)?.textContent)
      const label = collapse(trigger.querySelector(rules.modelLabelSelector)?.textContent)
      if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(model) || !label || label.length > 100) {
        return { ...data, models: data.models.slice(), efforts: data.efforts.slice() }
      }
      if (data.model !== model) {
        data.effort = null
        data.efforts = []
      }
      data.model = model
      data.models = [{ value: model, label }, ...(focusModelCache.aistudioModels || []).filter(option => option.value !== model)].slice(0, 20)
      const { effortTrigger, effortMenu } = parts
      data.effortSupported = !!effortTrigger
      if (!effortTrigger) {
        data.effort = null
        data.efforts = []
      } else if (effortMenu) {
        const options = focusAiStudioEffortOptions(effortMenu)
        const selected = options.find(option => option.selected)
        data.efforts = options.filter(option => !option.disabled || option === selected).map(({ value, label }) => ({ value, label }))
        data.effort = selected?.value ?? null
      } else if (effortTrigger.getAttribute('aria-expanded') !== 'true') {
        const label = collapse(effortTrigger.textContent)
        const value = label.toLowerCase().replace(/\s+/g, '-')
        data.effort = /^[a-z0-9][a-z0-9-]{0,79}$/.test(value) ? value : null
        if (data.effort && !data.efforts.some(option => option.value === value)) data.efforts = [{ value, label }]
      }
      return { ...data, models: data.models.slice(), efforts: data.efforts.slice() }
    }
    if (rules.kind === 'claude') {
      const [triggerModelLabel = '', triggerEffortLabel = ''] = focusVisibleTextNodes(trigger)
      let checkedModel = []
      if (menu) {
        const main = focusClaudeRadioOptions(menu, rules.modelSelector, 'data-model-id')
        const validMain = main.length <= 20 && new Set(main.map(option => option.value)).size === main.length
        focusModelCache.claudeMain = validMain ? main.map(({ value, label }) => ({ value, label })) : []
        if (validMain) checkedModel = main.filter(option => option.selected)
        const moreToggle = focusClaudeSubmenuToggle(menu, rules.moreModelsLabels)
        if (!moreToggle) focusModelCache.claudeMore = []
        else {
          const morePanel = focusClaudeMenuPanel(moreToggle)
          if (morePanel) {
            const more = focusClaudeRadioOptions(morePanel, rules.modelSelector, 'data-model-id')
            const validMore = more.length <= 20 && new Set(more.map(option => option.value)).size === more.length
            focusModelCache.claudeMore = validMore ? more.map(({ value, label }) => ({ value, label })) : []
            if (validMore && !checkedModel.length) checkedModel = more.filter(option => option.selected)
          }
        }
        const merged = [], seen = new Set()
        for (const option of [...(focusModelCache.claudeMain || []), ...(focusModelCache.claudeMore || [])]) {
          if (seen.has(option.value) || merged.length >= 20) continue
          seen.add(option.value)
          merged.push(option)
        }
        data.models = merged
      }
      const matchingModel = triggerModelLabel
        ? data.models.filter(option => option.label.toLowerCase() === triggerModelLabel.toLowerCase()) : []
      data.model = checkedModel.length === 1 ? checkedModel[0].value : matchingModel.length === 1 ? matchingModel[0].value : null
      if (focusModelCache.effortModel !== data.model) {
        data.efforts = []
        focusModelCache.effortModel = data.model
      }
      let effortLabel = triggerEffortLabel
      let checkedEffort = []
      if (menu) {
        const effortToggle = focusClaudeSubmenuToggle(menu, rules.effortMenu.toggleLabels)
        if (!effortToggle) {
          data.efforts = []
          effortLabel = ''
        } else {
          effortLabel = focusVisibleTextNodes(effortToggle)[1] || effortLabel
          const effortPanel = focusClaudeMenuPanel(effortToggle)
          if (effortPanel) {
            const efforts = focusClaudeRadioOptions(effortPanel, rules.effortMenu.optionSelector, 'data-effort-id')
            const validEfforts = efforts.length <= 20 && new Set(efforts.map(option => option.value)).size === efforts.length
            data.efforts = validEfforts ? efforts.map(({ value, label }) => ({ value, label })) : []
            if (validEfforts) checkedEffort = efforts.filter(option => option.selected)
          }
        }
      }
      const matchingEffort = effortLabel
        ? data.efforts.filter(option => option.label.toLowerCase() === effortLabel.toLowerCase()) : []
      data.effort = checkedEffort.length === 1 ? checkedEffort[0].value : matchingEffort.length === 1 ? matchingEffort[0].value : null
      return { ...data, models: data.models.slice(), efforts: data.efforts.slice() }
    }
    if (rules.kind === 'gemini') {
      let checked = []
      if (menu) {
        const options = focusGeminiModelOptions(menu, rules)
        const unique = options.length <= 20 && new Set(options.map(option => option.value)).size === options.length
        data.models = unique ? options.map(({ value, label }) => ({ value, label })) : []
        if (unique) checked = options.filter(option => option.selected)
      }
      const label = focusGeminiModelLabel(trigger, rules.triggerLabelSelector)
      const exact = data.models.filter(option => option.label.toLowerCase() === label.toLowerCase())
      const matching = exact.length ? exact : data.models.filter(option => focusGeminiModelName(option.label) === focusGeminiModelName(label))
      data.model = checked.length === 1 ? checked[0].value : matching.length === 1 ? matching[0].value : null
      // The closed picker may show the active label before the options have been read.
      const visibleLabel = data.model === null && label && label.length <= 100 && !/[\u0000-\u001f]/.test(label) ? { modelLabel: label } : {}
      if (data.effortSupported === false) return { ...data, ...visibleLabel, models: data.models.slice(), efforts: [] }
      if (focusModelCache.effortModel !== data.model) {
        data.efforts = []
        focusModelCache.effortModel = data.model
      }
      const level = collapse(trigger.querySelector(rules.effortMenu.triggerLabelSelector)?.textContent)
      let selected = focusGeminiEffortValue(level, rules)
      if (menu) {
        // Gemini keeps the linked submenu and its checked rows mounted while collapsed.
        const options = focusGeminiEffortOptions(focusGeminiEffortParts(menu, rules)?.panel, rules)
        const unique = new Set(options.map(option => option.value)).size === options.length
        data.efforts = unique ? options.map(({ value, label }) => ({ value, label })) : []
        const checkedEfforts = unique ? options.filter(option => option.selected) : []
        if (checkedEfforts.length === 1) selected = checkedEfforts[0].value
      }
      data.effort = data.efforts.some(option => option.value === selected) ? selected : null
      return { ...data, ...visibleLabel, models: data.models.slice(), efforts: data.efforts.slice() }
    }
    if (menu) {
      // ChatGPT uses either dual-mounted tracks (legacy) or mutually exclusive simple/advanced views.
      const pickerView = menu.querySelector?.('[data-model-picker-view]')?.getAttribute?.('data-model-picker-view')
      const hasModelList = !!(menu.querySelector?.('[data-model-picker-list]') ||
        (menu.querySelectorAll?.(rules.modelSelector) || []).length > 0)
      const slider = menu.querySelector(rules.sliderSelector), input = slider?.querySelector('[role="slider"]')
      const modelsMounted = hasModelList || pickerView === 'advanced'
      const sliderMounted = !!slider || pickerView === 'simple'
      const visibleToggles = [...(menu.querySelectorAll?.(rules.viewToggleSelector) || [])]
        .filter(node => isVisibleElement(node) && !node.closest?.('[aria-hidden="true"]'))
      if (visibleToggles.length === 1 && rules.selectionLabelSelector) {
        const rawLabel = collapse(visibleToggles[0].querySelector?.(rules.selectionLabelSelector)?.textContent || '')
        focusModelCache.chatgptSelectionLabel = rawLabel || null
        const explicitAttr = menu.querySelector?.('[data-explicit-model]')?.getAttribute?.('data-explicit-model')
        if (explicitAttr === 'true' || explicitAttr === 'false') focusModelCache.chatgptExplicitModel = explicitAttr
        else delete focusModelCache.chatgptExplicitModel
      }
      if (modelsMounted) {
        const main = focusChatgptModelOptions(menu, rules)
        if (main === null) {
          focusModelCache.chatgptMain = []
          focusModelCache.chatgptMore = []
          data.models = []
          data.model = null
          data.efforts = []
          data.effort = null
          return { ...data, models: [], efforts: [] }
        }
        focusModelCache.chatgptMain = main.map(({ value, label }) => ({ value, label }))
        const legacy = focusChatgptSubmenuParts(menu, rules)
        let more = []
        if (!legacy?.toggle) focusModelCache.chatgptMore = []
        else if (legacy.panel) {
          const parsedMore = focusChatgptModelOptions(legacy.panel, rules)
          if (parsedMore === null) {
            focusModelCache.chatgptMore = []
            data.model = null
            return { ...data, models: data.models.slice(), efforts: data.efforts.slice() }
          }
          more = parsedMore
          focusModelCache.chatgptMore = more.map(({ value, label }) => ({ value, label }))
        }
        const checked = [...main, ...more].filter(item => item.selected)
        const merged = [], seen = new Set()
        for (const option of [...(focusModelCache.chatgptMain || []), ...(focusModelCache.chatgptMore || [])]) {
          if (seen.has(option.value) || merged.length >= 20) continue
          seen.add(option.value)
          merged.push(option)
        }
        if (checked.length === 1 && !merged.some(option => option.value === checked[0].value) && merged.length === 20) {
          merged[19] = { value: checked[0].value, label: checked[0].label }
        }
        data.models = merged
        if (checked.length === 1) data.model = checked[0].value
        else if (checked.length > 1) data.model = null
        else data.model = legacy?.toggle && !legacy.panel
          ? focusChatgptSelectionLabelModel(menu, rules, merged, focusModelCache.chatgptSelectionLabel)
          : null
        if (data.model && focusModelCache.chatgptExplicitModel === 'false' && checked.length === 1 &&
          main.some(item => item.value === data.model)) {
          focusModelCache.chatgptInlineModel = data.model
        }
      } else if (visibleToggles.length === 1 && data.models.length) {
        const labelModel = focusChatgptSelectionLabelModel(menu, rules, data.models)
        if (labelModel) data.model = labelModel
        else if (focusModelCache.chatgptExplicitModel === 'false' && focusModelCache.chatgptInlineModel &&
          data.models.some(item => item.value === focusModelCache.chatgptInlineModel)) {
          data.model = focusModelCache.chatgptInlineModel
        }
      }
      if (data.model && focusModelCache.chatgptSliderModel && focusModelCache.chatgptSliderModel !== data.model) {
        focusModelCache.chatgptPos0 = null
      }
      if (data.model) {
        if (focusModelCache.chatgptPos0 && focusModelCache.chatgptPos0.model === null) {
          focusModelCache.chatgptPos0.model = data.model
        }
        focusModelCache.chatgptSliderModel = data.model
      }
      const sliderActive = sliderMounted && (!slider || !slider.closest?.('[aria-hidden="true"]'))
      if (sliderActive) {
        const rangeRules = focusChatgptSliderRange(slider, input, rules)
        if (rangeRules) {
          const max = Number(input.getAttribute('aria-valuemax'))
          const effortAttr = trigger.getAttribute(rules.effortAttribute)
          const now = Number(input.getAttribute('aria-valuenow'))
          const livePos = Number.isFinite(now) ? Math.round(now) : null
          if (max >= 3 && livePos === 0 && effortAttr && /^[a-z0-9][a-z0-9_-]{0,31}$/i.test(effortAttr) &&
            !rangeRules.some(item => item.position > 0 && item.value === effortAttr)) {
            focusModelCache.chatgptPos0 = { model: data.model ?? null, value: effortAttr, label: focusChatgptEffortLabel(effortAttr) }
          }
          data.efforts = rangeRules.map(item => max >= 3 && item.position === 0 && focusModelCache.chatgptPos0
            ? { value: focusModelCache.chatgptPos0.value, label: focusModelCache.chatgptPos0.label }
            : { value: item.value, label: item.label })
        } else data.efforts = []
      }
    }
    const effort = trigger.getAttribute(rules.effortAttribute)
    if (effort !== null && !data.efforts.some(item => item.value === effort) && !focusModelCache.chatgptPos0 &&
      data.efforts.length >= 4 && ['none', 'low', 'minimal', 'light'].includes(effort)) {
      focusModelCache.chatgptPos0 = { model: data.model ?? null, value: effort, label: focusChatgptEffortLabel(effort) }
      data.efforts = [{ value: effort, label: focusChatgptEffortLabel(effort) }, ...data.efforts.slice(1)]
    }
    if (effort !== null || menu) data.effort = data.efforts.some(item => item.value === effort) ? effort : null
    return { ...data, models: data.models.slice(), efforts: data.efforts.slice() }
  }

  const focusComposerModeMatches = (control, rule, choice) => {
    const text = collapse(control.textContent)
    if (PAGE.focus?.runSettings) return rule.labels.includes(collapse(control.getAttribute('aria-label')))
    if (!choice) return rule.labels.includes(text)
    const labels = [text.toLowerCase(), collapse(control.getAttribute('aria-label')).toLowerCase()]
    return rule.labels.some(name => labels.includes(name.toLowerCase()))
  }

  const focusComposerModeControls = (composer = getComposer()) => {
    const rules = PAGE.focus?.composerModes || []
    if (!rules.length) return []
    const choice = PAGE.focus.composerModeChoice
    if (choice && !new RegExp(choice.pathPattern).test(location.pathname)) return []
    const selector = PAGE.focus.composerModeControlSelector || CONTROL_SELECTOR
    if (PAGE.focus.runSettings) {
      return [...(focusAiStudioToolsRoot()?.querySelectorAll(selector) || [])].filter(isVisibleElement)
    }
    let node = composer?.parentElement, partial = []
    for (let depth = 0; node && node !== document.body && depth < 10; depth++, node = node.parentElement) {
      const controls = [...node.querySelectorAll(selector)].filter(control => isVisibleElement(control) &&
        (!choice || !control.closest('nav, aside, header, [role="navigation"]')))
      const found = rules.filter(rule => controls.some(control => focusComposerModeMatches(control, rule, choice)))
      if (found.length === rules.length) return controls
      if (!partial.length && found.length) partial = controls
    }
    return choice ? [] : partial
  }

  const focusComposerModesOf = (composer = getComposer()) => {
    const choice = PAGE.focus?.composerModeChoice
    const controls = focusComposerModeControls(composer)
    const rules = PAGE.focus?.composerModes || []
    const modes = rules.map(rule => {
      const matches = controls.filter(control => focusComposerModeMatches(control, rule, choice))
      const control = matches.length === 1 ? matches[0] : null
      let active = null
      if (control) {
        for (const attribute of ['aria-pressed', 'aria-checked', 'aria-selected', 'data-state', 'data-selected', 'data-checked']) {
          const value = control.getAttribute(attribute)
          if (['true', 'on', 'checked', 'active', 'selected'].includes(value)) { active = true; break }
          if (['false', 'off', 'unchecked', 'inactive', 'unselected'].includes(value)) { active = false; break }
        }
        if (active === null && rule.activeSelector && rule.inactiveSelector) {
          const on = control.matches(rule.activeSelector), off = control.matches(rule.inactiveSelector)
          if (on !== off) active = on
        }
      }
      return { control, data: { id: rule.id, active, disabled: !control || (!choice && active === null) || controlDisabled(control) } }
    })
    if (!choice) return modes
    if (modes.length !== 2 || modes.some(mode => !mode.control) || modes[0].control === modes[1].control) return []
    const [first, second] = modes.map(mode => mode.data)
    if (first.active === null && second.active === null) {
      // The home composer can also identify the mode by its exact, mode-specific placeholder.
      const placeholders = [composer, composer?.closest('rich-textarea')].flatMap(node =>
        ['aria-placeholder', 'data-placeholder', 'placeholder'].map(attr => collapse(node?.getAttribute(attr)).toLowerCase()))
      const matches = rules.filter(rule => rule.placeholders?.some(label => placeholders.includes(label.toLowerCase())))
      if (matches.length === 1) for (const { data } of modes) data.active = data.id === matches[0].id
    } else if (first.active === null) first.active = !second.active
    else if (second.active === null) second.active = !first.active
    else if (first.active === second.active) first.active = second.active = null
    return modes
  }

  const focusAiStudioToolState = () => {
    const cache = focusModelCache?.path === location.pathname ? focusModelCache : null
    const root = focusAiStudioToolsRoot()
    if (!root && cache?.aistudioTools) return cache.aistudioTools
    const tools = focusComposerModesOf().map(mode => mode.data)
    if (root && cache) cache.aistudioTools = tools
    return tools
  }

  const focusGeminiConversationTask = (rules) => {
    const viewportWidth = document.documentElement?.clientWidth || window.innerWidth
    if (!viewportWidth) return false
    const labels = rules.taskStatusLabels.map(label => label.toLowerCase())
    // Existing Gemini tasks have a status pill beside the conversation menu at
    // the top right. A completion label within a reply or dialog is unrelated.
    const excluded = 'user-query, model-response, message-content, nav, aside, [role="navigation"], [role="menu"], [role="dialog"], [contenteditable="true"]'
    return [...document.querySelectorAll(CONTROL_SELECTOR + ', [role="status"], mat-chip, mat-chip-option')].some(node => {
      if (!['aria-label', 'title'].map(attr => collapse(node.getAttribute(attr)).toLowerCase())
        .concat(collapse(node.textContent).toLowerCase()).some(label => labels.includes(label))) return false
      if (node.closest(excluded) || !isVisibleElement(node)) return false
      const rect = node.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= 96 && rect.left >= Math.max(viewportWidth / 2, viewportWidth - 240) && rect.right <= viewportWidth
    })
  }

  const focusGeminiComposerMode = (modes, savedMode) => {
    const rules = PAGE.focus?.composerModeChoice
    if (!rules) return undefined
    if (new RegExp(rules.pathPattern).test(location.pathname)) return modes.find(mode => mode.active === true)?.id
    if (!new RegExp(rules.conversationPathPattern).test(location.pathname)) return undefined
    if (focusGeminiConversationTask(rules)) return 'task'
    if (savedMode === 'chat' || savedMode === 'task') return savedMode
    return focusModelCache?.path === location.pathname ? focusModelCache.composerMode : undefined
  }

  let geminiComputerMode = null
  const sampleGeminiComputerMode = (confirmedSend = false) => {
    const rules = PAGE.focus?.composerModeChoice
    if (PAGE.computerUseRequests !== true || !rules) return undefined
    const path = location.pathname
    const home = new RegExp(rules.pathPattern)
    const isHome = home.test(path)
    const previous = geminiComputerMode?.epoch === computerPageEpoch ? geminiComputerMode : null
    const followsHomeSend = previous && home.test(previous.path) && new RegExp(rules.conversationPathPattern).test(path) &&
      (confirmedSend || state.programmatic || state.awaitingReplySince !== 0)
    const remembered = previous && (previous.path === path || followsHomeSend) ? previous.mode : undefined
    const mode = focusGeminiComposerMode(isHome ? focusComposerModesOf().map(({ data }) => data) : [], remembered) ?? remembered
    if (mode && (previous?.path !== path || previous.mode !== mode)) {
      geminiComputerMode = { path, mode, epoch: computerPageEpoch }
      report({ event: 'gemini-composer-mode', geminiComposerMode: mode, pagePath: path, computerPageEpoch })
    }
    return mode
  }

  const focusGeminiProgressOf = (scope, rules) => {
    if (!scope) return null
    const panels = [...scope.querySelectorAll(rules.panel)].filter(isVisibleElement)
    if (panels.length !== 1) return null
    const panel = panels[0], header = panel.querySelector(rules.header)
    if (!isVisibleElement(header)) return null
    const active = !header.classList.contains('done')
    // Completed steps are present even behind Gemini's own disclosure. Read
    // only that list, which the user can reveal, without opening its panel.
    const steps = [...panel.querySelectorAll(rules.step)].slice(-40).flatMap(node => {
      if (active && !isVisibleElement(node)) return []
      const text = collapse(node.textContent).slice(0, 500)
      return text ? [{ text, previous: node.parentElement.classList.contains('is-history') }] : []
    })
    return active || steps.length ? { panel, progress: { active, steps } } : null
  }

  const outermostElements = (elements) => elements.filter((element, index) =>
    elements.indexOf(element) === index && !elements.some(other => other !== element && other.contains?.(element)))

  const readDisclosureTitle = (container, rules) => {
    if (!container || !rules || typeof container.querySelectorAll !== 'function') return ''
    const skip = ['.sr-only', 'svg', '[aria-hidden="true"]', rules.panelSelector].filter(Boolean).join(', ')
    const selectors = String(rules.titleSelector || '').split(',').map(s => s.trim()).filter(Boolean)
    for (const selector of selectors) {
      const candidates = [...container.querySelectorAll(selector)].filter(el => {
        const nestedStep = rules.stepSelector ? el.closest?.(rules.stepSelector) : null
        const panel = el.closest?.(rules.panelSelector)
        return (!nestedStep || nestedStep === container) && (!panel || !container.contains(panel))
      })
      for (const candidate of candidates) {
        const raw = collapse(readVisibleReplyText(candidate, skip))
        const text = raw.replace(/\s+\d+[smh](?:\s+\d+[smh])*$/, '').trim()
        if (text && !/^\d+[smh](?:\s+\d+[smh])*$/.test(text)) return text.slice(0, 500)
      }
    }
    return ''
  }

  const readThinkingPanelMarkdown = (panel, rules) => {
    if (!panel) return ''
    const steps = rules?.stepSelector && typeof panel.querySelectorAll === 'function'
      ? [...panel.querySelectorAll(rules.stepSelector)] : []
    let body = ''
    if (steps.length > 0 && rules?.panelSelector) {
      const chunks = []
      for (const step of steps) {
        const title = readDisclosureTitle(step, rules)
        const inner = step.querySelector?.(rules.panelSelector)
        const detail = inner ? readReplyMarkdown(inner, true) : ''
        if (title && detail && !detail.startsWith(title)) chunks.push(`**${title}**\n\n${detail}`)
        else if (detail) chunks.push(detail)
        else if (title) chunks.push(`**${title}**`)
      }
      body = chunks.filter(Boolean).join('\n\n')
    } else {
      body = readReplyMarkdown(panel, true)
    }
    if (!body.trim()) return ''
    const item = rules?.itemSelector ? panel.closest?.(rules.itemSelector) : null
    const header = item ? readDisclosureTitle(item, rules) : ''
    if (header && !/^Thinking(?:\.{3}|…)?$/i.test(header) && !body.startsWith(header) && !body.startsWith(`**${header}**`)) {
      return `**${header}**\n\n${body}`
    }
    return body
  }

  const focusDisclosureProgressOf = (node, rules, generating) => {
    if (!node || !rules || typeof node.querySelectorAll !== 'function') return null
    const cache = focusDisclosureProgressOf._cache || (focusDisclosureProgressOf._cache = new Map())
    const items = outermostElements([...node.querySelectorAll(rules.itemSelector)])
    if (items.length === 0) return null
    const pendingItems = items.filter(item => {
      const panels = [...(item.querySelectorAll?.(rules.panelSelector) || [])]
      return !panels.some(panel => readThinkingPanelMarkdown(panel, rules).trim())
    })
    if (pendingItems.length === 0) return null
    let anyActive = false
    const steps = []
    for (let index = 0; index < pendingItems.length; index += 1) {
      const item = pendingItems[index]
      const stateAttr = item.getAttribute?.('data-state') || ''
      const busy = rules.busyStates.includes(stateAttr)
      if (!busy && !rules.doneStates.includes(stateAttr)) continue
      if (busy) anyActive = true
      const itemKey = item.getAttribute?.('data-item-key') || `${turnKeyOf(node) || 'live'}:${index}`
      const cacheKey = JSON.stringify([location.pathname, itemKey])
      const title = readDisclosureTitle(item, rules)
      let recorded = cache.get(cacheKey)
      if (!recorded) {
        recorded = []
        cache.set(cacheKey, recorded)
        if (cache.size > 64) cache.delete(cache.keys().next().value)
      }
      if (title && recorded.at(-1) !== title) {
        recorded.push(title)
        if (recorded.length > 40) recorded.splice(0, recorded.length - 40)
      }
      for (const text of recorded) steps.push({ text, itemBusy: busy && text === recorded.at(-1) })
    }
    if (!anyActive && steps.length === 0) return null
    const active = anyActive && generating !== 'idle'
    return {
      panel: pendingItems[0],
      progress: {
        active,
        steps: steps.slice(-40).map((step, idx, arr) => ({
          text: step.text,
          previous: idx < arr.length - 1 ? true : !(active && step.itemBusy)
        }))
      }
    }
  }

  const buildReplyParts = (node, answer, reasoningRoot, progress, rules) => {
    const answerRoots = PAGE.assistantReplyHasSections && node && answer ? replySectionsOf(node) : (answer ? [answer] : [])
    const rawThoughts = [...new Set((rules.reasoningSelectors || []).flatMap(selector => [...(reasoningRoot.querySelectorAll?.(selector) || [])]))]
      .filter(thought => !answerRoots.some(root => thought === root || root.contains(thought) || thought.contains(root)) &&
        (!progress || (!progress.panel.contains?.(thought) && !thought.contains?.(progress.panel))))
    const thoughts = outermostElements(rawThoughts)
    // A pending group also holds the user's own message: its links are not sources.
    const sources = node ? [...(node.querySelectorAll?.('a[href]') || [])].filter(link =>
      !answerRoots.some(root => root.contains(link)) && !thoughts.some(thought => thought.contains(link))) : []
    const ordered = [...thoughts.map(element => ({ kind: 'reasoning', element })),
      ...(progress ? [{ kind: 'reasoning', element: progress.panel, progress: progress.progress }] : []),
      ...sources.map(element => ({ kind: 'search', element }))]
      .sort((a, b) => a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
    return ordered.slice(0, 50).flatMap(part => {
      if (part.progress) return [{ kind: 'reasoning', text: '思考进度', progress: part.progress }]
      const text = part.kind === 'reasoning'
        ? (rules.thinkingDisclosure && part.element.matches?.(rules.thinkingDisclosure.panelSelector)
          ? readThinkingPanelMarkdown(part.element, rules.thinkingDisclosure)
          : readReplyMarkdown(part.element, true))
        : String(part.element.innerText || '').trim()
      if (!text.trim()) return []
      if (part.kind === 'reasoning') return [{ kind: part.kind, text: text.slice(0, 50000) }]
      try {
        const url = new URL(part.element.getAttribute('href'), location.href)
        return /^https?:$/.test(url.protocol) ? [{ kind: part.kind, text: text.slice(0, 500), url: url.href.slice(0, 2000) }] : []
      } catch { return [] }
    })
  }

  const aiStudioFocusTurns = rules => queryAll([rules.userTurnSelector, rules.reasoningTurnSelector, ...PAGE.assistantSelectors])

  const aiStudioReasoningRowsBefore = (node, rules, turns) => {
    const reasoningRows = []
    for (let index = turns.indexOf(node) - 1; index >= 0; index -= 1) {
      const previous = turns[index]
      // A prior assistant answer or native user row (including a command
      // result) ends the current response's group of standalone thoughts.
      if (!previous.matches(rules.reasoningTurnSelector)) break
      if (isVisibleElement(previous)) reasoningRows.push(previous)
    }
    return reasoningRows.reverse()
  }

  const aiStudioReplyParts = (node, ownParts, rules, turns) => [
    ...aiStudioReasoningRowsBefore(node, rules, turns).flatMap(row => buildReplyParts(null, null, row, null, rules)),
    ...ownParts
  ].slice(0, 50)

  const focusReasoningMarkdown = parts => parts.filter(part => part.kind === 'reasoning' && !part.progress)
    .map(part => part.text).join('\n\n').slice(0, 50000)

  const reportAiStudioReasoning = (node, messageId) => {
    try {
      const rules = PAGE.focus
      const ownParts = buildReplyParts(null, replyRootOf(node), node, null, rules)
      const text = focusReasoningMarkdown(aiStudioReplyParts(node, ownParts, rules, aiStudioFocusTurns(rules)))
      if (text) report({ event: 'assistant-reasoning', messageId, parts: [{ kind: 'reasoning', text }],
        pagePath: location.pathname, computerPageEpoch })
    } catch (_) {
      // A changing thought panel must never delay command delivery or reply settlement.
    }
  }

  const attemptedAiStudioThoughtGroups = new WeakSet()
  const aiStudioThinkingByReply = new Map()
  let aiStudioThinkingRead = null

  const scheduleAiStudioThinkingRead = (rows, rules, turns) => {
    const disclosure = rules.aiStudioThoughtDisclosure
    if (!disclosure || aiStudioThinkingRead || state.programmatic || focusModeChanging || focusEditing) return
    for (const reply of rows.toReversed()) {
      const sourceMessageId = messageIdOf(reply)
      if (!sourceMessageId || replyIsGenerating(reply) || !readReplyText(reply).trim()) continue
      const key = JSON.stringify([location.pathname, sourceMessageId])
      if (aiStudioThinkingByReply.has(key)) continue
      const groups = [...aiStudioReasoningRowsBefore(reply, rules, turns), reply]
        .flatMap(turn => [...turn.querySelectorAll(disclosure.groupSelector)])
        .filter(group => !attemptedAiStudioThoughtGroups.has(group) && isVisibleElement(group))
        .slice(0, 8)
      if (groups.length === 0) continue
      const pagePath = location.pathname
      const pageEpoch = computerPageEpoch
      const current = () => reply.isConnected && location.pathname === pagePath && pageEpoch === computerPageEpoch
      const idle = () => current() && !state.programmatic && !focusModeChanging && !focusEditing && focusGenerationState() === 'idle'
      const opened = []
      const pause = () => new Promise(resolve => setTimeout(resolve, 50))
      const open = async control => {
        if (!idle() || !isVisibleElement(control) || controlDisabled(control) || control.getAttribute('aria-expanded') !== 'false') return
        opened.push(control)
        control.click()
        for (let tries = 0; tries < 5 && idle(); tries += 1) {
          await pause()
          if (!control.isConnected || control.getAttribute('aria-expanded') === 'true') break
        }
      }
      const run = async () => {
        try {
          for (const group of groups) {
            if (!idle() || !group.isConnected) break
            attemptedAiStudioThoughtGroups.add(group)
            await open(group.querySelector(disclosure.headerSelector))
            for (const step of [...group.querySelectorAll(disclosure.completedStepSelector)].slice(0, 12)) {
              if (!step.closest(disclosure.stepSelector)?.querySelector(disclosure.contentSelector)?.textContent?.trim()) await open(step)
            }
          }
          let text = ''
          for (let tries = 0; tries < 10 && idle(); tries += 1) {
            const own = buildReplyParts(null, replyRootOf(reply), reply, null, rules)
            text = focusReasoningMarkdown(aiStudioReplyParts(reply, own, rules, aiStudioFocusTurns(rules)))
            if (text) break
            await pause()
          }
          if (!text) return
          aiStudioThinkingByReply.set(key, text)
          if (aiStudioThinkingByReply.size > 24) aiStudioThinkingByReply.delete(aiStudioThinkingByReply.keys().next().value)
          report({ event: 'assistant-reasoning', messageId: sourceMessageId, parts: [{ kind: 'reasoning', text }],
            pagePath, computerPageEpoch: pageEpoch })
        } finally {
          if (location.pathname === pagePath && pageEpoch === computerPageEpoch) {
            for (const control of opened.reverse()) {
              if (control.isConnected && control.getAttribute('aria-expanded') === 'true') control.click()
            }
          }
        }
      }
      aiStudioThinkingRead = run().catch(() => {}).finally(() => { aiStudioThinkingRead = null })
      return
    }
  }

  const attemptedThinkingToggles = new WeakSet()
  const attemptedNativeThinkingToggles = new WeakSet()
  let thinkingExpandTimer = null
  let thinkingExpandInFlight = null
  let pendingNativeExpand = null
  let activeNativeExpand = null

  const rememberPreExpandTurnKey = (node) => {
    if (!node || messageIdOf(node)) return
    const key = turnKeyOf(node)
    const replyText = readReplyText(node)
    if (key && replyText) preExpandTurnKeys.set(node, { replyText, key })
  }

  const recordExpandedTurnAlias = (node) => {
    if (!node || messageIdOf(node)) return
    const pinned = preExpandTurnKeys.get(node)
    if (!pinned) return
    const raw = rawTurnKeyOf(node)
    if (raw && raw !== pinned.key && readReplyText(node) === pinned.replyText) {
      expandedTurnKeyAliases.set(JSON.stringify([location.pathname, raw, pinned.replyText]), pinned.key)
      if (expandedTurnKeyAliases.size > 128) expandedTurnKeyAliases.delete(expandedTurnKeyAliases.keys().next().value)
    }
  }

  const findNextCollapsedThinkingToggle = (node, rules, attemptedSet = attemptedThinkingToggles) => {
    if (!node || !rules || typeof node.querySelectorAll !== 'function') return null
    const items = outermostElements([...node.querySelectorAll(rules.itemSelector)])
    for (const item of items) {
      if (!rules.doneStates.includes(item.getAttribute?.('data-state') || '')) continue
      const outerToggle = [...item.querySelectorAll(rules.toggleSelector)].find(toggle => {
        const panel = toggle.closest?.(rules.panelSelector)
        return !panel || !item.contains(panel)
      })
      if (outerToggle && outerToggle.getAttribute?.('aria-expanded') === 'false' && !attemptedSet.has(outerToggle)) {
        return outerToggle
      }
      if (rules.stepSelector) {
        for (const step of [...item.querySelectorAll(rules.stepSelector)]) {
          if (!rules.doneStates.includes(step.getAttribute?.('data-state') || '')) continue
          const stepToggle = [...step.querySelectorAll(rules.toggleSelector)].find(toggle => {
            const panel = toggle.closest?.(rules.panelSelector)
            return !panel || !step.contains(panel)
          })
          if (stepToggle && stepToggle.getAttribute?.('aria-expanded') === 'false' && !attemptedSet.has(stepToggle)) {
            return stepToggle
          }
        }
      }
    }
    return null
  }

  const reportExpandedReasoning = (node) => {
    const rules = PAGE.focus
    if (!node || !node.isConnected || !rules?.thinkingDisclosure) return
    const messageId = turnKeyOf(node)
    if (!messageId) return
    const parts = buildReplyParts(node, replyRootOf(node), node, null, rules)
    if (!parts.some(part => part.kind === 'reasoning' && !part.progress)) return
    report({ event: 'assistant-reasoning', messageId, parts, pagePath: location.pathname, computerPageEpoch })
  }

  const expandThinkingDisclosures = (node) => {
    const rules = PAGE.focus?.thinkingDisclosure
    if (!rules || !node || !node.isConnected || thinkingExpandInFlight) return Promise.resolve('skipped')
    const generation = state.taskPromptGeneration, path = location.pathname
    const current = () => node.isConnected && !replyIsGenerating(node) && location.pathname === path &&
      state.taskPromptGeneration === generation && !focusEditing && !focusModeChanging && !nativeEditRetry &&
      !safetyLeak.busy && focusGenerationState() === 'idle' && !findStopButton()
    if (!current()) return Promise.resolve('busy')
    const run = (async () => {
      let expandedAny = false
      let requestedNative = false
      for (let step = 0; step < 24 && current(); step += 1) {
        const toggle = findNextCollapsedThinkingToggle(node, rules)
        if (!toggle) break
        attemptedThinkingToggles.add(toggle)
        rememberPreExpandTurnKey(node)
        try { toggle.click() } catch (_) { /* try native fallback if toggle stays collapsed */ }
        for (let wait = 0; wait < 6; wait += 1) {
          if (!current() || !toggle.isConnected) break
          const expanded = toggle.getAttribute?.('aria-expanded') === 'true'
          if (expanded) {
            await new Promise(resolve => setTimeout(resolve, 30))
            break
          }
          await new Promise(resolve => setTimeout(resolve, 30))
        }
        recordExpandedTurnAlias(node)
        if (!current()) break
        if (toggle.isConnected && toggle.getAttribute?.('aria-expanded') === 'false') {
          pendingNativeExpand = { node, toggle, path, generation }
          requestedNative = true
          report({ event: 'focus-thinking-expand', action: 'click-needed', pagePath: path, computerPageEpoch })
          break
        }
        expandedAny = true
      }
      if (expandedAny && node.isConnected && location.pathname === path) reportExpandedReasoning(node)
      return requestedNative ? 'native-needed' : expandedAny ? 'ok' : 'none'
    })()
    thinkingExpandInFlight = run
    return run.finally(() => { if (thinkingExpandInFlight === run) thinkingExpandInFlight = null })
  }

  const scheduleAutoExpandThinking = (node, delayMs = 120) => {
    const rules = PAGE.focus?.thinkingDisclosure
    if (!rules || !node || !node.isConnected || thinkingExpandInFlight) return
    if (replyIsGenerating(node) || findStopButton() || focusGenerationState() !== 'idle') return
    if (!findNextCollapsedThinkingToggle(node, rules)) return
    if (thinkingExpandTimer) clearTimeout(thinkingExpandTimer)
    thinkingExpandTimer = setTimeout(() => {
      thinkingExpandTimer = null
      void expandThinkingDisclosures(node)
    }, delayMs)
  }

  const findComposerControl = (selectors) => {
    // After returning home ChatGPT can retain an older disabled send button.
    // The user's 2026-10-06 failure found that button while the active toolbar's
    // send button was enabled. The current composer scope is authoritative,
    // including when its own send button is disabled or temporarily absent.
    const root = composerToolbarRoot()
    return queryFirstVisible(selectors, root || document)
  }

  const describeControl = (el) => ({
    tag: el.tagName.toLowerCase(),
    /*
     * `role` matters, and its absence made the first DeepSeek report unreadable: that site's
     * composer controls are all `<div role="button">`, so a snapshot that named only the tag
     * made twelve working controls look like decoration.
     */
    role: el.getAttribute('role') || '',
    testid: el.getAttribute('data-testid') || el.getAttribute('data-test-id') || '',
    aria: el.getAttribute('aria-label') || '',
    disabled: controlDisabled(el),
    /*
     * Visible text. On DeepSeek this is the ONLY thing that tells one control from another:
     * all twelve carry no aria label at all, and their class lists differ only in a modifier
     * that was being cut off.
     */
    text: collapse(el.innerText || '').slice(0, 24),
    /*
     * 200, not 90. At 90 the twelve DeepSeek controls came back indistinguishable — which is
     * precisely the information the snapshot exists to carry.
     */
    cls: (typeof el.className === 'string' ? el.className : '').slice(0, 200)
  })

  /**
   * The composer toolbar as a report payload: how many controls there are, and what they are.
   *
   * BOTH ENDS, not the first N. The control that matters is the composer's primary action — the
   * send button, or the stop button while a reply is streaming — and it sits at the END of the
   * row. The walk up to the first ancestor holding more than one button can overshoot on a site
   * whose composer is nested inside a panel full of chips, which is what DeepSeek does: its
   * snapshot came back as twelve feature buttons and no primary action at all, truncated exactly
   * where the answer would have been. `toolbarCount` says when the two windows left a gap.
   */
  const toolbarSnapshot = () => {
    const controls = composerToolbarControls()
    const seen = new Set()
    const picked = []
    for (const el of [...controls.slice(0, 8), ...controls.slice(-16)]) {
      if (seen.has(el)) continue
      seen.add(el)
      picked.push(el)
    }
    return { toolbarCount: controls.length, toolbar: picked.map(describeControl) }
  }

  /**
   * Everything that could explain "the text went in and the send never happened".
   *
   * Reported when a send is finally given up on. The alternative is what this cost the last
   * time: the app said only `stuck`, while the interceptor had already seen which of half a
   * dozen things was on screen and threw all of it away. The main process prints this with
   * `console.warn`, which `DSH_APP_LOG=1` mirrors into `<userData>/logs/`, so a failure
   * leaves something readable behind instead of a dead end.
   *
   * The toolbar inventory is the part that matters. It is the probe's own traversal, so a
   * failure NAMES the button the app failed to click — the replacement selector can then be
   * written from the report rather than guessed at.
   */
  const diagnoseSendFailure = (attempts, recoveryTried) => {
    const element = getComposer()
    const button = findSendButton()
    return {
      attempts,
      recoveryTried,
      composerKind: element ? element.tagName.toLowerCase() : null,
      composerTextLength: readComposer(element).length,
      composerLeft: collapse(readComposer(element)).slice(0, 80),
      sendButtonFound: button !== null,
      sendButtonDisabled: button ? controlDisabled(button) : null,
      sendButtonVisible: !!button && isVisibleElement(button),
      sendButtonInComposer: !!button && !!composerToolbarRoot()?.contains(button),
      sendButton: button ? describeControl(button) : null,
      stopButtonFound: findStopButton() !== null,
      ...toolbarSnapshot()
    }
  }

  /**
   * Actions tried, IN ORDER, once the selector-matched button cannot be used at all.
   *
   * INSURANCE, not the normal path.
   *
   * `sendButtonSelectors` currently match. Clicking the send button and pressing Enter both
   * still prepend the system prompt (user-tested, both routes), and a click can only reach
   * `intercept()` through the interceptor that matches on that list — so on today's page the
   * first branch of `submitWithRetry` wins and none of this runs.
   *
   * It exists because the same class of change has already happened TWICE in one generation:
   * `#prompt-textarea` and `[data-message-author-role]` both went to zero matches and the
   * automation died silently. When a send-button selector goes the same way, "the button was
   * not found" ends the send OUTRIGHT — the result sits in the composer and every later round
   * of the loop is lost with it, which is not a degradation worth accepting when a structural
   * click costs one line.
   *
   * Both are heuristics, and both are safe to be wrong: the caller verifies by watching the
   * composer CLEAR, so an action that does nothing costs one pass and the next one runs.
   *
   *   - `toolbar-last` — the last enabled control in the composer's toolbar. On ChatGPT that
   *     row is [attach][model][dictation][primary], and the primary slot holds the send button
   *     whenever there is something to send. Structural: needs no label, no test id, and no
   *     stable class name.
   *   - `enter` — how a real user sends, and the one path that needs no element at all.
   */
  const RECOVERY_ACTIONS = ['toolbar-last', 'enter']

  /** The last ENABLED control in the composer toolbar — ChatGPT's primary action slot. */
  const lastToolbarControl = () => {
    const controls = composerToolbarControls()
    for (let i = controls.length - 1; i >= 0; i -= 1) {
      if (!controlDisabled(controls[i])) return controls[i]
    }
    return null
  }

  const runRecovery = (action, element) => {
    if (action === 'enter') {
      pressEnter(element)
      return
    }
    /*
     * Only click when our text is STILL in the box.
     *
     * The primary slot only holds the send button while there is something to send. With an
     * empty composer ChatGPT puts the VOICE button there, and clicking that would start
     * dictation on the user's machine as a side effect of a failed send. If the text is gone
     * the send is already lost, so Enter — which does nothing at all in that state — is the
     * only safe move.
     */
    if (collapse(readComposer(element)) === '') {
      pressEnter(element)
      return
    }
    /*
     * Never click the primary slot while a reply is still generating: in that state the slot
     * holds the STOP button, and the one outcome worse than a result that does not send is a
     * result that silently cancels the model's answer on its way past.
     */
    if (findStopButton()) {
      pressEnter(element)
      return
    }
    const candidate = lastToolbarControl()
    if (candidate) pressButton(candidate)
    else pressEnter(element)
  }

  /**
   * Clicking send is NOT proof that the message went out. ChatGPT ignores the
   * click while it is still finishing the previous turn, and the text then just
   * sits in the composer looking sent. The only trustworthy signal is that the
   * composer actually cleared — so verify, and retry until it does.
   *
   * `done` is only supplied for programmatic sends, so the caller can report the
   * real outcome instead of assuming success.
   */
  let focusReviewToken = null
  const submitWithRetry = (
    text,
    attempt,
    isRaw,
    done,
    deadline = 0,
    recovery = 0,
    graceUntil = 0,
    attachmentToken = null,
    sendContext = { taskPromptGeneration: state.taskPromptGeneration, promptInjected: false }
  ) => {
    /** Which recovery action THIS pass used, so the report can name it. */
    let recoveryTried = null
    if (!isRaw && sendContext.question === undefined) sendContext.question = state.pendingQuestion
      ? { messageId: state.pendingQuestion.messageId, source: state.pendingQuestion.taskSource || null } : null
    if (PAGE.computerUseRequests === true && !sendContext.computerBaseline) sendContext.computerBaseline = computerBaselineOf()

    // Capture the newest assistant turn BEFORE clicking Send. ChatGPT can create
    // the placeholder for the NEW assistant turn synchronously (or within the
    // 150ms confirmation delay below). Reading lastAssistantId() only after the
    // composer clears can therefore mark the fresh reply as already handled and
    // make every later MutationObserver scan skip its command forever.
    const replyBaselineId = lastAssistantId()
    const focusBaselineNode = latestReplyNode(queryAllAssistant().filter(node => isAssistantTurn(node)))
    const replyBaselinePosition = focusRowPosition(focusBaselineNode)

    const finish = (ok) => {
      if (onDotSurface() || PAGE.dotChat || sendContext.taskPromptGeneration !== state.taskPromptGeneration ||
          sendContext.scope?.cancelled === true ||
          (sendContext.computerResultToken !== undefined && sendContext.computerResultToken !== computerResultToken) ||
          (sendContext.path !== undefined && sendContext.path !== location.pathname)) {
        discardUserImageCapture(attachmentToken)
        if (!sendContext.scope?.cancelled && sendContext.taskPromptGeneration === state.taskPromptGeneration &&
            (sendContext.computerResultToken === undefined || sendContext.computerResultToken === computerResultToken)) state.programmatic = false
        if (done) done(sendContext.scope?.cancelled && !sendContext.scope.attempted ? 'cancelled' : 'stuck')
        return
      }
      const clarification = !isRaw && sendContext.question !== null
      state.programmatic = false
      if (ok) {
        focusReplyBaseline = replyBaselineId
        focusBaselinePosition = replyBaselinePosition
        focusReplyPosition = null
        state.replyActionDetected = false
        confirmPromptInjection(sendContext)
        if (!isRaw) {
          focusReviewToken = sendContext.reviewToken || null
          draftRejected = false
          state.failedCommand = null
          state.commandRecoveryUsed = false
        }
        // Once a message actually goes out, the next assistant turn is ours.
        const sendGroupTurnId = sendContext.scope?.group ? sendContext.scope.token : null
        const sendUserText = isRaw ? '' : userTextOf(text)
        setReplyWaiting(
          Date.now(),
          isRaw ? 'result-sent' : 'user-sent',
          null,
          sendContext.computerBaseline,
          sendContext.commandResult === true,
          isRaw ? null : { baselineReplyId: replyBaselineId || null, groupTurnId: sendGroupTurnId, expectedHint: sendUserText }
        )
        state.taskActive = true
        // Ignore only the assistant turn that existed BEFORE this send. Never
        // baseline the new placeholder/reply that may already have appeared.
        state.lastCommandMessageId = replyBaselineId
        if (state.pendingQuestion && (!sendContext.question || state.pendingQuestion.messageId === sendContext.question.messageId)) {
          report({ event: 'question-cleared', messageId: state.pendingQuestion.messageId })
          state.pendingQuestion = null
          state.answerDraft = null
        }
        // The send landed, so the new turn is about to render below the fold.
        scheduleScrollToBottom()
      }
      if (ok && !isRaw) report({ event: 'user-message', text: userTextOf(text), attachmentToken: attachmentToken || undefined,
        baselineReplyId: replyBaselineId || null,
        ...(sendContext.scope?.group ? { submissionId: 'user:group:' + sendContext.scope.token } : {}),
        ...(sendContext.userSkills ? { userSkills: sendContext.userSkills } : {}),
        ...(sendContext.reviewToken ? { reviewToken: sendContext.reviewToken, taskPromptGeneration: sendContext.taskPromptGeneration } : {}),
        ...(sendContext.scheduledRunId ? { scheduledRunId: sendContext.scheduledRunId, submissionId: 'user:scheduled:' + sendContext.scheduledRunId } : {}),
        submissionKind: clarification ? 'clarification' : 'goal', ...(clarification ? {
          answeredQuestionId: sendContext.question.messageId, questionSource: sendContext.question.source,
          taskPromptGeneration: sendContext.taskPromptGeneration } : {}) })
      if (!ok) {
        discardUserImageCapture(attachmentToken)
        checkUsageLimit(true)
        checkHumanVerification(true)
      }
      const failureDetails = ok ? null : diagnoseSendFailure(attempt, recoveryTried)
      const usageLimitDiag = !ok && PAGE.usageLimit
        ? {
            usageLimitActive: Boolean(usageLimitState),
            ...(!usageLimitState && failureDetails?.sendButtonDisabled === true
              ? { usageLimitMissReason: diagnoseUsageLimitMiss() }
              : {})
          }
        : {}
      report(
        ok
          ? isRaw
            ? { event: 'sent-raw', textLength: sendContext.rawTextLength ?? text.length,
                promptInjected: sendContext.promptInjected, injectionPlanToken: sendContext.injectionPlanToken,
                contextUsage: sendContext.contextUsage, replyProtocolVersion: sendContext.replyProtocolVersion,
                replyProtocolKind: sendContext.replyProtocolKind, replyProtocolLength: sendContext.replyProtocolLength,
                pagePath: sendContext.path,
                taskPromptGeneration: sendContext.taskPromptGeneration }
            : {
                event: 'sent', text: userTextOf(text).slice(0, 400),
                baselineReplyId: replyBaselineId || null,
                promptInjected: sendContext.promptInjected,
                injectionPlanToken: sendContext.injectionPlanToken,
                replyProtocolVersion: sendContext.replyProtocolVersion,
                replyProtocolKind: sendContext.replyProtocolKind,
                replyProtocolLength: sendContext.replyProtocolLength,
                contextUsage: sendContext.contextUsage,
                conversationPromptInjected: sendContext.conversationPromptInjected === true,
                taskPromptGeneration: sendContext.taskPromptGeneration
              }
          : {
              event: 'send-failed',
              computerPageEpoch,
              pagePath: location.pathname,
              taskPromptGeneration: sendContext.taskPromptGeneration,
              // Only raw results belong to the last confirmed submission. A new user send owns its own scope.
              groupTurnId: isRaw ? lastGroupTurnId() : sendContext.scope?.group ? sendContext.scope.token : undefined,
              text: text.slice(0, 200),
              ...failureDetails,
              ...usageLimitDiag
            }
      )
      if (done) done(ok ? 'ok' : 'stuck')
    }

    // A task may end during the initial send delay, retry wait or confirmation poll.
    // Its old submission must never click Send or re-open the task afterwards.
    if (onDotSurface() || PAGE.dotChat || sendContext.taskPromptGeneration !== state.taskPromptGeneration ||
        sendContext.scope?.cancelled === true ||
        (sendContext.computerResultToken !== undefined && sendContext.computerResultToken !== computerResultToken) ||
        (sendContext.path !== undefined && sendContext.path !== location.pathname)) {
      finish(false)
      return
    }

    if (sendContext.scope?.group && location.pathname !== sendContext.scope.path) {
      state.programmatic = false
      if (done) done(sendContext.scope.attempted ? 'stuck' : 'cancelled')
      return
    }

    if (sendContext.scope?.canSubmit && !sendContext.scope.canSubmit()) {
      const current = getComposer()
      if (current && composerMatches(current, text)) insertText(current, '')
      groupDraft = null
      state.programmatic = false
      if (done) done(sendContext.scope.attempted ? 'stuck' : 'conversation-changed')
      return
    }

    const button = findSendButton()
    const element = getComposer()
    const generating = findStopButton() !== null
    if (sendContext.submitOnceIf && (!element || !composerMatches(element, text) || !sendContext.submitOnceIf())) {
      state.programmatic = false
      if (done) done('stale')
      return
    }
    // A textarea site has no send-button selector worth trusting, so Enter is its real
    // submit path rather than a fallback — which is why this one is not gated on anything.
    const textControl =
      element !== null && (element.tagName === 'TEXTAREA' || element.tagName === 'INPUT')

    /*
     * TWO DIFFERENT INSTANTS, and conflating them is what made this feel slow.
     *
     *   - `graceUntil` — stop WAITING for the selector-matched button to render. Short.
     *   - `deadline`   — stop trying altogether. The ceiling for the whole send.
     *
     * The fallback used to hang off `deadline`, so on the command-result path the text sat in
     * the composer for the entire retry budget (~5s) before anything was clicked — reported as
     * "内容已经在框中好一会了，才发送出去". It was self-inflicted: the wait bought nothing,
     * because the selector it was waiting for was never going to match.
     *
     * The guard below is a TOTAL budget, and it is safe to enforce it here now that the
     * fallback no longer depends on reaching it. It could not be before: with the fallback
     * gated on "out of retries", a guard at the top fired at the same instant and made every
     * late branch unreachable, which is how a result got written into the composer and never
     * submitted at all.
     */
    if (Date.now() >= deadline) {
      finish(false)
      return
    }
    if (button && !generating && controlDisabled(button) && Date.now() >= graceUntil && PAGE.usageLimit) {
      if (readUsageLimitBanner()) {
        finish(false)
        return
      }
    }

    const fallbackDue =
      recovery < RECOVERY_ACTIONS.length && element !== null && Date.now() >= graceUntil

    if (button && !generating && !controlDisabled(button)) {
      if (sendContext.scope) sendContext.scope.attempted = true
      pressButton(button)
    } else if (!sendContext.submitOnceIf && button === null && !generating && textControl) {
      if (sendContext.scope) sendContext.scope.attempted = true
      pressEnter(element)
    } else if (!sendContext.submitOnceIf && button === null && !generating && fallbackDue) {
      /*
       * The selector never matched and the grace period is over — go structural NOW.
       *
       * ONE recovery action per pass, never two back to back: running them together would
       * risk sending the same text twice, because a click that clears the composer and a
       * synthetic Enter in the same tick can both be accepted by the page. The poll below
       * decides whether the next action is needed at all.
       *
       * Only for `button === null`, deliberately. A button that IS found but disabled means the
       * page is refusing to send — usually because it is still generating — and clicking the
       * primary slot in that state risks hitting Stop and cancelling the reply.
       */
      recoveryTried = RECOVERY_ACTIONS[recovery]
      /*
       * The full diagnosis rides along here, not only on `send-failed`.
       *
       * A run where every send succeeds THROUGH the recovery never reports `send-failed`, so
       * the one report carrying a toolbar snapshot never fired — and "which button is the send
       * button?" stayed unanswered while the app appeared to work. That is exactly what the
       * last session's log showed: six `send-recovery action=toolbar-last` lines and not one
       * snapshot of the toolbar that made them necessary.
       */
      report({
        event: 'send-recovery',
        action: recoveryTried,
        attempt,
        ...diagnoseSendFailure(attempt, recoveryTried)
      })
      if (sendContext.scope) sendContext.scope.attempted = true
      runRecovery(recoveryTried, element)
    } else {
      // The send button only enables once the editor has committed the edit, and it can
      // disappear entirely while a reply is streaming. Both are worth waiting out.
      setTimeout(
        () => submitWithRetry(text, attempt + 1, isRaw, done, deadline, recovery, graceUntil, attachmentToken, sendContext),
        80
      )
      return
    }

    /*
     * Poll for the composer to clear instead of sampling it once at +150ms — see
     * SEND_CONFIRM_TIMEOUT_MS for the failure that came out of the single sample.
     */
    const confirmStartedAt = Date.now()
    const confirm = () => {
      if (onDotSurface() || PAGE.dotChat || sendContext.taskPromptGeneration !== state.taskPromptGeneration ||
          sendContext.scope?.cancelled === true ||
          (sendContext.computerResultToken !== undefined && sendContext.computerResultToken !== computerResultToken) ||
          (sendContext.path !== undefined && sendContext.path !== location.pathname)) {
        finish(false)
        return
      }
      const box = getComposer()
      if (!box || collapse(readComposer(box)) === '') {
        finish(true)
        return
      }
      if (Date.now() - confirmStartedAt < SEND_CONFIRM_TIMEOUT_MS) {
        setTimeout(confirm, SEND_CONFIRM_POLL_MS)
        return
      }
      // A Gemini continuation may click the measured Send control only once.
      if (sendContext.submitOnceIf) { finish(false); return }
      /*
       * The window closed with the text still in the box, so whatever this pass did, it did not
       * take.
       *
       * If this pass ran a recovery action, the measured route is already abandoned: step to
       * the NEXT action, and only give up once there is none left. Anything else would re-run
       * the same action forever, since the condition that chose it (`fallbackDue`) stays true.
       */
      if (recoveryTried !== null) {
        if (recovery + 1 < RECOVERY_ACTIONS.length) {
          submitWithRetry(text, attempt, isRaw, done, deadline, recovery + 1, graceUntil, attachmentToken, sendContext)
        } else {
          finish(false)
        }
        return
      }
      if (Date.now() < deadline) {
        submitWithRetry(text, attempt + 1, isRaw, done, deadline, recovery, graceUntil, attachmentToken, sendContext)
        return
      }
      finish(false)
    }
    setTimeout(confirm, SEND_CONFIRM_POLL_MS)
  }

  /**
   * Press a control the way a user would, whichever kind of element it is.
   *
   * `.click()` is enough for a real `<button>` (ChatGPT). DeepSeek's send control is a
   * `<div role="button">` owned by a component library, and those frequently act on
   * pointerdown/pointerup rather than on `click` — in which case `.click()` does nothing
   * at all and the send silently never happens.
   *
   * So the full sequence is dispatched, and the caller still verifies by watching the
   * composer clear. The verification is what makes this safe: a duplicate dispatch that the
   * framework ignores is harmless, while a missing one is the difference between working
   * and not.
   */
  const pressButton = (element) => {
    if (!element) return
    const base = { bubbles: true, cancelable: true, view: window }
    try {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        const Ctor = type.startsWith('pointer') && typeof PointerEvent === 'function'
          ? PointerEvent
          : MouseEvent
        element.dispatchEvent(new Ctor(type, { ...base, button: 0, buttons: 1 }))
      }
      if (typeof element.click === 'function') element.click()
      else element.dispatchEvent(new MouseEvent('click', base))
    } catch (_) {
      /* the composer check below is the real verdict */
    }
  }

  /** @returns true when the event was consumed and the send was taken over. */
  /**
   * Marks where the injected prompt ends and the user's own words begin.
   *
   * A splitter that instead guessed the boundary from the prompt's LAST 【…】 section
   * looked reasonable and was wrong in three ways, all caught by tests: a greedy match
   * swallowed the prompt's tail, a user message containing its own 【…】 (for example
   * 「把【已完成】加到文档里」) was cut in half, and a message with no 【 at all could not
   * be split. The boundary is only knowable where the text is COMPOSED, so it is recorded
   * there rather than re-derived later.
   *
   * Use default-ignorable Unicode separators. The former NUL/SOH pair rendered as two
   * missing-glyph squares in the original page; readers still accept it for old messages.
   */
  const USER_TEXT_SENTINEL = '\u2063\u2063'

  let chatgptHomePromptStart = ''
  let homeDraftPath = location.pathname
  let userEditedHomeComposer = false
  let attemptedHomeDrafts = new Set()
  let restoringHomeDraft = false
  const resetHomeDraftState = () => {
    if (location.pathname !== homeDraftPath) {
      homeDraftPath = location.pathname
      userEditedHomeComposer = false
      attemptedHomeDrafts.clear()
    }
  }
  const NON_EDIT_HOME_KEYS = new Set(['Tab', 'Shift', 'Control', 'Alt', 'Meta', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'CapsLock'])
  const markUserEditedHomeComposer = (event) => {
    if (!event?.isTrusted || state.programmatic || fileSend || focusEditing) return
    if (location.origin !== 'https://chatgpt.com' || location.pathname !== '/') return
    if (event.type === 'keydown' && (NON_EDIT_HOME_KEYS.has(event.key) || event.ctrlKey || event.metaKey || event.altKey)) return
    const composer = getComposer()
    if (!composer) return
    const target = event.target
    if (target === composer || composer.contains?.(target)) userEditedHomeComposer = true
  }
  for (const type of ['keydown', 'beforeinput', 'paste', 'compositionstart', 'drop']) {
    document.addEventListener(type, markUserEditedHomeComposer, true)
  }
  const restoreChatgptHomeDraft = () => {
    resetHomeDraftState()
    if (restoringHomeDraft || !chatgptHomePromptStart || location.origin !== 'https://chatgpt.com' || location.pathname !== '/' ||
        state.programmatic || fileSend || focusEditing || userEditedHomeComposer) return
    const composer = getComposer()
    if (!composer || PAGE.filePlaceholderComposerSelectors?.some((selector) => composer.matches?.(selector))) return
    const collapsed = collapse(readComposer(composer))
    // An empty ProseMirror editor reports innerText === '\n'. Require non-whitespace text and cap
    // clear attempts per visit so MutationObserver can never loop on an empty or controlled editor.
    if (!collapsed || attemptedHomeDrafts.size >= 3 || attemptedHomeDrafts.has(collapsed) ||
        draftAttachmentEvidence() || hasDraftImageAttachment() || findStopButton()) return
    attemptedHomeDrafts.add(collapsed)
    restoringHomeDraft = true
    try {
      insertText(composer, '')
      groupDraft = null
    } finally {
      restoringHomeDraft = false
    }
  }

  /**
   * True once composing this draft has failed.
   *
   * Cleared on the next successful injection. Without it, an injection that cannot take
   * (a composer whose write path this site does not accept) is retried on every keystroke:
   * the reported counter climbs into the thousands, the composer appears to be "constantly
   * injected", and the user's own message never leaves.
   */
  let draftRejected = false

  /**
   * Recover what the USER typed from the text that was actually submitted.
   *
   * `submitWithRetry` is handed the composed string — the injected system prompt with
   * the user's words appended after the sentinel — and that composed string is what must
   * go to ChatGPT. Everything downstream that means "what the user asked for" (the goal
   * shown in the UI) needs the user's part only: reporting the whole prompt would put the
   * entire system prompt on screen.
   *
   * Falls back to the full text when no sentinel is present, which is the honest answer
   * for a message that carried no prompt (terminal mode off) or an empty submit.
   */
  const userTextOf = (composed) => {
    const text = String(composed || '')
    const at = Math.max(text.lastIndexOf(USER_TEXT_SENTINEL), text.lastIndexOf('\u0000\u0001'))
    if (at === -1) return text
    return text.slice(at + USER_TEXT_SENTINEL.length)
  }

  // Older conversations may predate the persisted injection flag. Read only user
  // turns, requiring both the system protocol and tool declarations as evidence.
  const conversationPromptInHistory = () => userTurns().some(node => {
    const text = node.textContent || node.innerText || ''
    return text.includes('【角色】') && (text.includes('终端助手') || text.includes('【任务完成】')) && text.includes('【工作协议】') &&
      text.includes('【执行环境】') && (text.includes('【工具：') || text.includes('【工具目录】'))
  })

  /** Forward one explicit focus action to the live native component, once. */
  const actOnSmartUi = async (request, expectedPath, diagnostic = {}) => {
    diagnostic.stage = 'prepare'
    diagnostic.submitted = false
    const finish = (outcome, reason) => { diagnostic.reason = reason; return outcome }
    const rules = PAGE.focus?.smartUi
    const dot = PAGE.dotChat === true && dotThread()
    if ((!rules && !dot) || !request || !['choose', 'submit'].includes(request.kind) || (dot && request.kind !== 'choose') ||
      !Number.isSafeInteger(request.index) || request.index < 0 || request.index >= 8 ||
      typeof request.sourceMessageId !== 'string' || typeof request.signature !== 'string' || !request.token) return finish('invalid', 'invalid-request')
    if (location.pathname !== expectedPath) return finish('unavailable', 'conversation-changed')
    if (focusEditing) return finish('busy', 'edit-in-progress')
    if (state.programmatic) return finish('busy', 'programmatic-send')
    if (fileSend) return finish('busy', 'file-send')
    if (state.awaitingReplySince && !dot) return finish('busy', 'awaiting-reply')
    if (state.pendingQuestion) return finish('busy', 'question-pending')
    if (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) return finish('busy', 'cancel-dialog-open')
    if (findStopButton() || (dot && (dotTyping() || dotReplacingActivity()))) return finish('busy', 'model-generating')
    const composer = getComposer()
    if (!composer) return finish('no-composer', 'no-composer')
    if (collapse(readComposer(composer))) return finish('busy', 'text-draft')
    if (draftAttachmentEvidence(attachmentSnapshot())) return finish('busy', 'attachment-draft')
    if (hasDraftImageAttachment()) return finish('busy', 'image-draft')
    if (PAGE.focus.edit && queryAll([PAGE.focus.edit.editorSelector]).some(isVisibleElement)) return finish('busy', 'history-edit-draft')
    diagnostic.stage = 'locate'
    let dotSourceRow = null
    const locate = () => {
      const nodes = queryAllAssistant().filter(node => messageIdOf(node) === request.sourceMessageId && isVisibleElement(node))
      if (nodes.length !== 1) return null
      if (dot) {
        const live = dotChoiceCardOf(nodes[0])
        if (request.index !== 0 || live?.data.signature !== request.signature) return null
        dotSourceRow = nodes[0]
        return live
      }
      return smartUiCardsOf(nodes[0]).find(card => card.data.index === request.index && card.data.signature === request.signature && isVisibleElement(card.element)) || null
    }
    let card = locate()
    if (!card || card.data.disabled) return finish('unavailable', card ? 'component-disabled' : 'component-missing')
    const groupIndex = request.groupIndex === undefined ? 0 : request.groupIndex
    if (!Number.isSafeInteger(groupIndex) || groupIndex < 0 || groupIndex >= card.data.groups.length) return finish('invalid', 'invalid-request')
    const optionsOf = live => live?.data.groups[groupIndex]?.options || []
    const selectedValues = Array.isArray(request.selectedValues) ? request.selectedValues : [request.selectedValue]
    // Submit only the selection the user saw: every group, in order, exactly as rendered.
    const formReady = live => !!live && selectedValues.length === live.data.groups.length && live.data.groups.every((group, index) =>
      typeof selectedValues[index] === 'string' && !!selectedValues[index] && group.options.some(option => option.value === selectedValues[index] && option.selected))
    const token = { token: request.token, generation: state.taskPromptGeneration, submitted: false }
    const dotScope = dot ? dotDocumentScope() : null
    const current = () => focusEditing === token && location.pathname === expectedPath && state.taskPromptGeneration === token.generation &&
      (!dotScope || dotDocumentCurrent(dotScope))
    const pause = () => new Promise(resolve => setTimeout(resolve, 60))
    let confirmed = false
    focusEditing = token
    state.programmatic = true
    const clickControl = () => {
      const live = locate()
      if (!live || live.data.disabled) return null
      if (dot && (dotSourceRow !== latestDotMessage() || dotTyping() || dotReplacingActivity())) return null
      if (request.kind === 'choose') {
        const index = optionsOf(live).findIndex(option => option.value === request.optionValue && !option.disabled)
        return index < 0 || live.data.groups[groupIndex].disabled ? null : live.controls[groupIndex][index]
      }
      return formReady(live) && !live.data.buttons[request.buttonIndex]?.disabled ? live.buttons[request.buttonIndex] : null
    }
    const guardClick = event => {
      const click = token.nativeClick
      if (!click?.prepared || click.received || !event.isTrusted) return
      const target = clickControl()
      if (!current() || !target || target !== click.target || !(event.target === target || target.contains(event.target))) {
        click.failure = 'native-click-target-changed'
        event.preventDefault(); event.stopImmediatePropagation()
        return
      }
      if (event.type === 'click') {
        click.received = true
        diagnostic.nativeClickReceived = true
        diagnostic.clickTrusted = true
        queueMicrotask(() => { diagnostic.clickPrevented = event.defaultPrevented })
      }
    }
    const inputEvents = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']
    const requestClick = () => {
      diagnostic.nativeClickReceived = false
      token.nativeClick = { prepared: false, received: false, failure: null,
        prepare() {
          if (this.prepared) return null
          this.prepared = true
          const target = clickControl()
          if (!current() || !target || !target.isConnected || !isVisibleElement(target) || controlDisabled(target)) {
            this.failure = 'native-click-target-changed'
            return { ok: false, reason: this.failure }
          }
          try { target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }) } catch (_) {}
          const rect = target.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
          const hit = document.elementFromPoint(x, y)
          if (rect.width <= 0 || rect.height <= 0 || !hit || !(hit === target || target.contains(hit))) {
            this.failure = 'native-click-unreachable'
            return { ok: false, reason: this.failure }
          }
          this.target = target
          return { ok: true, x, y }
        } }
      for (const type of inputEvents) document.addEventListener(type, guardClick, true)
      if (dotScope) dotReport('focus-ui-click', dotScope, { focusEditToken: request.token })
      else report({ event: 'focus-ui-click', focusEditToken: request.token })
    }
    try {
      if (request.kind === 'choose') {
        if (dot && dotSourceRow !== latestDotMessage()) return finish('unavailable', 'component-missing')
        const index = optionsOf(card).findIndex(option => option.value === request.optionValue && !option.disabled)
        if (index < 0) return finish('invalid', 'invalid-request')
        if (card.data.groups[groupIndex].disabled) return finish('unavailable', 'component-disabled')
        if (optionsOf(card)[index].selected) return finish('ok', 'option-confirmed')
        diagnostic.stage = 'confirm'
        requestClick()
        const deadline = Date.now() + (dot ? SEND_TIMEOUT_MS + 5000 : 2500)
        while (current() && Date.now() < deadline) {
          await pause()
          if (token.nativeClick.failure) return finish('stuck', token.nativeClick.failure)
          card = locate()
          if (token.nativeClick.received && optionsOf(card).some(option => option.value === request.optionValue && option.selected)) {
            if (dot) {
              const rows = queryAllMessages().filter(isVisibleElement), position = rows.indexOf(dotSourceRow)
              const following = position >= 0 ? rows[position + 1] : null
              if (card.data.disabled && following && isAssistantTurn(following) && messageIdOf(following) &&
                !following.matches('.pending, [data-message-render-skipped]')) {
                if (typeof request.dotResumeText === 'string') {
                  const user = dotUserRows().at(-1)
                  const text = userTextOf(user?.querySelector('.message-text')?.innerText || '')
                  if (dotUserRowConfirmed(user) && collapse(text) === collapse(request.dotResumeText)) {
                    dotChoiceContinuation = { ...dotScope, token: request.token, userId: messageIdOf(user), cardId: request.sourceMessageId }
                    diagnostic.dotContinuationReady = true
                  }
                }
                return finish('ok', 'option-confirmed')
              }
              continue
            }
            // Native Radix/React state gets a turn to settle before enabling submit.
            await pause(); await pause(); await pause()
            if (!current()) return finish('cancelled', 'cancelled')
            return optionsOf(locate()).some(option => option.value === request.optionValue && option.selected)
              ? finish('ok', 'option-confirmed') : finish('stuck', 'option-unconfirmed')
          }
        }
        return current() ? finish('stuck', diagnostic.nativeClickReceived ? 'option-unconfirmed' : 'native-click-not-received') : finish('cancelled', 'cancelled')
      }
      if (!Number.isSafeInteger(request.buttonIndex) || !card.buttons[request.buttonIndex] || card.data.buttons[request.buttonIndex].disabled ||
        !formReady(card)) return finish('unavailable', 'form-not-ready')
      const baseline = queryAllAssistant().map(messageIdOf).filter(Boolean)
      for (const id of baseline) focusEditExcludedIds.add(id)
      token.submitted = true
      diagnostic.stage = 'submit'
      diagnostic.submitted = true
      // The native handler adds genui_state_snapshots and may create a branch. Do not
      // synthesize a plain chat send, construct its API payload, or retry this click.
      requestClick()
      const deadline = Date.now() + SEND_TIMEOUT_MS
      while (current() && Date.now() < deadline) {
        if (token.nativeClick.failure) return finish('stuck', token.nativeClick.failure)
        const submission = token.submission
        if (submission && !submission.matched) return finish('stuck', 'request-mismatch')
        const groups = PAGE.focus.edit ? queryAll([PAGE.focus.edit.turnSelector]).filter(isVisibleElement) : []
        if (token.nativeClick.received && submission?.matched && groups.some(group => group.getAttribute(PAGE.focus.edit.turnIdAttr) === submission.messageId)) {
          focusReplyBaseline = null; focusBaselinePosition = null; focusReplyPosition = null
          state.replyActionDetected = false; state.failedCommand = null; state.commandRecoveryUsed = false; state.lastCommandMessageId = null
          draftRejected = false
          report({ event: 'user-message', text: submission.text, focusEditToken: request.token })
          setReplyWaiting(Date.now(), 'smart-ui-sent')
          state.taskActive = true
          report({ event: 'sent', text: submission.text.slice(0, 400), promptInjected: false, taskPromptGeneration: token.generation })
          scheduleScrollToBottom(); confirmed = true
          diagnostic.stage = 'confirm'
          return finish('ok', 'new-user-confirmed')
        }
        await pause()
      }
      return current() ? finish('stuck', !diagnostic.nativeClickReceived ? 'native-click-not-received' :
        token.submission ? 'submit-unconfirmed' : 'request-not-observed') : finish('cancelled', 'cancelled')
    } finally {
      for (const type of inputEvents) document.removeEventListener(type, guardClick, true)
      if (focusEditing === token) focusEditing = null
      if (state.taskPromptGeneration === token.generation) state.programmatic = false
      if (confirmed || dot) scheduleCheck()
    }
  }

  /** Measured native edit form. Submit ONCE, then require matching request and DOM ids. */
  const editFocusUser = async (request, expectedPath, diagnostic = {}) => {
    diagnostic.stage = 'prepare'
    diagnostic.submitted = false
    const finish = (outcome, reason) => { diagnostic.reason = reason; return outcome }
    const rules = PAGE.focus?.edit
    if (!rules || !request || typeof request.text !== 'string' || !request.text.trim() || request.text.length > 20000 ||
      typeof request.originalText !== 'string' || !request.originalText.trim() ||
      typeof request.token !== 'string' || !request.token || request.token.length > 160) return finish('invalid', 'invalid-request')
    if (location.pathname !== expectedPath) return finish('unavailable', 'conversation-changed')
    if (focusEditing || state.programmatic || fileSend || state.awaitingReplySince || state.pendingQuestion ||
      (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) || findStopButton()) return finish('busy', 'page-busy')
    const composer = getComposer()
    if (!composer) return finish('no-composer', 'no-composer')
    if (collapse(readComposer(composer)) || draftAttachmentEvidence(attachmentSnapshot()) || hasDraftImageAttachment() ||
      queryAll([rules.editorSelector]).some(isVisibleElement)) return finish('busy', 'native-draft')
    if (state.enabled && state.promptInjectionEnabled && !state.prefix) return finish('unavailable', 'missing-prefix')
    diagnostic.stage = 'locate'
    const groups = () => queryAll([rules.turnSelector]).filter(group => isVisibleElement(group) && group.querySelector(rules.userTextSelector))
    const originalGroups = groups()
    const normalized = text => collapse(userTextOf(normalizeLineEndings(text)))
    const original = normalized(request.originalText)
    diagnostic.originalLength = original.length
    diagnostic.groupCount = originalGroups.length
    const anchor = request.replyMessageId ? queryAllAssistant().find(node => messageIdOf(node) === request.replyMessageId &&
      isVisibleElement(node.closest(rules.turnSelector))) : null
    const candidates = anchor ? [anchor.closest(rules.turnSelector)] : originalGroups.filter(group =>
      normalized(readComposer(group.querySelector(rules.userTextSelector))) === original)
    diagnostic.anchored = !!anchor
    diagnostic.candidateCount = candidates.length
    if (candidates.length !== 1) return finish('unavailable', 'candidate-not-unique')
    const group = candidates[0]
    const originalId = group.getAttribute(rules.turnIdAttr)
    const index = originalGroups.indexOf(group)
    const originalIds = originalGroups.map(item => item.getAttribute(rules.turnIdAttr))
    diagnostic.pageTextLength = normalized(readComposer(group.querySelector(rules.userTextSelector))).length
    if (!originalId || index < 0) return finish('unavailable', 'invalid-position')
    const edit = rules.buttonSelectors.map(selector => group.querySelector(selector)).find(node => node && !controlDisabled(node))
    if (!edit) return finish('unavailable', 'edit-button-missing')
    const token = { token: request.token, generation: state.taskPromptGeneration }
    const current = () => focusEditing === token && location.pathname === expectedPath && state.taskPromptGeneration === token.generation
    const pause = () => new Promise(resolve => setTimeout(resolve, 60))
    let editor = null, submitted = false, confirmed = false
    focusEditing = token
    state.programmatic = true
    const injection = userPromptInjection()
    const text = normalizeLineEndings(request.text)
    const payload = injection.prefix ? injection.prefix + USER_TEXT_SENTINEL + text : text
    const oldReplies = queryAllAssistant().map(messageIdOf).filter(Boolean)
    try {
      diagnostic.stage = 'open'
      group.scrollIntoView?.({ block: 'center' })
      pressButton(edit)
      const openDeadline = Date.now() + 2000
      while (current() && Date.now() < openDeadline) {
        editor = group.querySelector(rules.editorSelector)
        if (editor && isVisibleElement(editor)) break
        await pause()
      }
      if (!current()) return finish('cancelled', 'cancelled')
      if (!editor || !isVisibleElement(editor)) return finish('no-composer', 'editor-missing')
      // A long injected prompt is folded in the message bubble (including a 显示更多
      // caption). Its preview cannot verify the human text. The native editor contains
      // the complete original; verify it before replacing anything in that editor.
      diagnostic.stage = 'verify'
      const originalEditorValue = readComposer(editor)
      const fullOriginal = normalized(originalEditorValue)
      diagnostic.editorTextLength = originalEditorValue.length
      diagnostic.originalMatches = fullOriginal === original || (!!anchor && fullOriginal.endsWith(original))
      if (!diagnostic.originalMatches) return finish('unavailable', 'original-text-mismatch')
      diagnostic.stage = 'insert'
      if (!insertText(editor, payload) || !composerMatches(editor, payload)) return finish('insert-failed', 'insert-failed')
      // execCommand can update the DOM before ProseMirror's observer and React's submit
      // closure commit the draft. The unchanged message already has an enabled button;
      // that button alone is not evidence that the newly inserted text is ready.
      editor.blur?.()
      diagnostic.stage = 'submit'
      let button = null
      let stableSince = Date.now(), stableEditor = editor
      diagnostic.editorStableReads = 0
      const insertedAt = Date.now()
      const buttonDeadline = Date.now() + 2000
      while (current() && Date.now() < buttonDeadline) {
        await pause()
        if (!current()) break
        const liveGroup = queryAll([rules.turnSelector]).find(item => item.getAttribute(rules.turnIdAttr) === originalId)
        editor = liveGroup?.querySelector(rules.editorSelector)
        diagnostic.draftMatches = !!editor && isVisibleElement(editor) && composerMatches(editor, payload)
        if (!diagnostic.draftMatches) return finish('insert-failed', 'draft-not-stable')
        if (editor !== stableEditor) { stableEditor = editor; stableSince = Date.now(); diagnostic.editorStableReads = 0 }
        diagnostic.editorStableReads++
        diagnostic.settleMs = Date.now() - insertedAt
        button = editor.closest('form')?.querySelector(rules.submitSelector)
        if (Date.now() - stableSince >= 180 && button && isVisibleElement(button) && !controlDisabled(button)) break
        button = null
      }
      if (!current()) return finish('cancelled', 'cancelled')
      if (!editor.isConnected || !button || controlDisabled(button) || !composerMatches(editor, payload) || findStopButton()) return finish('busy', 'form-not-ready')
      // Establish the fence before clicking; mutation/settle callbacks may run while the
      // native page is replacing the old branch and before its new reply exists.
      for (const id of oldReplies) focusEditExcludedIds.add(id)
      submitted = true
      diagnostic.submitted = true
      token.submitted = true
      pressButton(button)
      diagnostic.stage = 'confirm'
      const deadline = Date.now() + SEND_TIMEOUT_MS
      while (current() && Date.now() < deadline) {
        const submission = token.submission
        if (submission) {
          for (const key of ['requestBodyReadable', 'requestTextMatches', 'requestOriginalMatches', 'requestUserLength', 'requestCount']) {
            if (submission[key] !== undefined) diagnostic[key] = submission[key]
          }
          if (!submission.requestTextMatches) return finish('stuck', submission.reason)
        }
        const nextGroups = groups()
        const next = nextGroups[index]
        const newId = next?.getAttribute(rules.turnIdAttr)
        if (submission?.requestTextMatches && newId === submission.messageId && !originalIds.includes(newId) &&
          nextGroups.slice(0, index).every((item, offset) => item.getAttribute(rules.turnIdAttr) === originalIds[offset]) &&
          // The bubble may be folded. Its id must belong to a native request whose
          // actual body matches the edit, not just any newly generated user message.
          !next.querySelector(rules.editorSelector)) {
          focusReplyBaseline = null
          focusBaselinePosition = null
          focusReplyPosition = null
          state.replyActionDetected = false
          state.failedCommand = null
          state.commandRecoveryUsed = false
          state.lastCommandMessageId = null
          draftRejected = false
          confirmPromptInjection(injection.metadata)
          reportUserInjection(injection, token.generation)
          report({ event: 'user-message', text, focusEditToken: request.token })
          setReplyWaiting(Date.now(), 'user-edited')
          state.taskActive = true
          report({ event: 'sent', text: text.slice(0, 400), ...injection.metadata, taskPromptGeneration: token.generation })
          scheduleScrollToBottom()
          confirmed = true
          return finish('ok', 'new-user-confirmed')
        }
        await pause()
      }
      return current() ? finish('stuck', token.submission ? 'submit-unconfirmed' : 'request-not-observed') : finish('cancelled', 'cancelled')
    } finally {
      // Before submit, restore the native message when our own edit could not be prepared.
      // After submit, leave an uncertain result alone: no automatic retry or cancellation.
      if (!submitted && current() && editor?.isConnected) {
        const cancel = [...(editor.closest('form')?.querySelectorAll('button[type="button"]') || [])]
          .find(node => [].concat(rules.cancelLabel).includes(collapse(node.textContent)))
        if (cancel) pressButton(cancel)
      }
      if (focusEditing === token) focusEditing = null
      if (state.taskPromptGeneration === token.generation) state.programmatic = false
      if (confirmed) scheduleCheck()
    }
  }

  /** Metadata only; synthetic result sends must not masquerade as user attempts. */
  const noteUserSend = (event, reason, element) => {
    if (!event.isTrusted) return
    report({
      event: 'send-observed',
      trigger: event.type === 'keydown' ? 'enter' : 'click',
      reason,
      enabled: state.enabled,
      promptInjectionEnabled: state.promptInjectionEnabled,
      prefixLength: state.prefix.length,
      programmatic: state.programmatic,
      taskPromptInjected: state.taskPromptInjected,
      taskPromptGeneration: state.taskPromptGeneration,
      composerFound: !!element,
      composerKind: element ? element.tagName.toLowerCase() : null,
      composerTextLength: readComposer(element).length,
      targetMatchesComposer: !!element && element.contains(event.target),
      defaultPrevented: event.defaultPrevented === true,
      isComposing: event.isComposing === true
    })
  }

  /*
   * A short note above the composer, in the page itself: the user pressed Enter here, so this
   * is where they look. The draft stays in the composer; nothing is sent or cleared.
   */
  let sendBlockNotice = null
  let sendBlockNoticeTimer = null
  const showSendBlockNotice = (message, ms) => {
    try {
      if (!sendBlockNotice || !sendBlockNotice.isConnected) {
        sendBlockNotice = document.createElement('div')
        sendBlockNotice.setAttribute('role', 'status')
        sendBlockNotice.setAttribute('data-web2term-notice', 'send-block')
        Object.assign(sendBlockNotice.style, {
          position: 'fixed', left: '50%', bottom: '140px', transform: 'translateX(-50%)', zIndex: '2147483647',
          maxWidth: 'min(560px, calc(100vw - 32px))', padding: '10px 16px', borderRadius: '10px',
          background: 'rgba(30, 41, 59, 0.94)', color: '#fff', font: '13px/1.6 system-ui, sans-serif',
          boxShadow: '0 6px 24px rgba(0, 0, 0, 0.18)', pointerEvents: 'none'
        })
        document.body.appendChild(sendBlockNotice)
      }
      sendBlockNotice.textContent = message
      if (sendBlockNoticeTimer) clearTimeout(sendBlockNoticeTimer)
      sendBlockNoticeTimer = setTimeout(() => {
        sendBlockNoticeTimer = null
        sendBlockNotice?.remove()
        sendBlockNotice = null
      }, ms)
    } catch (_) { /* The send is still held; the notice is only a courtesy. */ }
  }

  const holdSendForCompletion = (event) => {
    if (completionBoundaryTimer === null || !event.isTrusted) return false
    event.preventDefault()
    event.stopImmediatePropagation()
    showSendBlockNotice('正在同步任务状态，草稿已保留。', 2500)
    return true
  }

  let dotSurfacePattern = null
  let dotSend = null
  let dotReply = null
  let dotUnconfirmedSend = null
  let dotUnsentResult = null
  let dotChoiceContinuation = null
  let dotComputerSerial = 0
  let dotAvatarCache = null
  const onDotSurface = () => location.origin === 'https://chatgpt.com' && dotSurfacePattern?.test(location.pathname) === true
  const dotThread = () => onDotSurface() && PAGE.dotChat && new RegExp(PAGE.conversationPathPattern).test(location.pathname)
  const dotDocumentScope = () => ({ path: location.pathname, epoch: computerPageEpoch, generation: state.taskPromptGeneration })
  const dotDocumentCurrent = (operation) => operation.path === location.pathname &&
    operation.epoch === computerPageEpoch && operation.generation === state.taskPromptGeneration && onDotSurface() && PAGE.dotChat
  const dotUserRows = () => queryAll([PAGE.focus.userTurnSelector]).filter(isVisibleElement)
  const dotUserRowConfirmed = (row) => !!messageIdOf(row) && !row.matches('.pending, [data-message-render-skipped]')
  const dotTyping = () => !!document.querySelector('[data-activity-inline][data-dot-typing="true"][data-visible="true"]')
  const dotReplacingActivity = () => !!document.querySelector('[data-activity-inline][data-replacing="true"]')
  const latestDotMessage = () => queryAllMessages().filter(isVisibleElement).at(-1)

  function readDotAvatar() {
    const avatar = document.querySelector(PAGE.dotAvatarSelector)
    if (!avatar) return { dotAvatarStatus: 'header-missing' }
    const frame = avatar.getBoundingClientRect()
    const loaded = [...avatar.querySelectorAll('img')].filter(node =>
      node.complete && node.naturalWidth && node.naturalHeight && node.currentSrc)
    const matching = frame.width && frame.height ? loaded.filter(node => {
      const box = node.getBoundingClientRect()
      // Dot lays a second, twice-sized image behind the avatar itself.
      return box.width >= frame.width * 0.7 && box.width <= frame.width * 1.4 &&
        box.height >= frame.height * 0.7 && box.height <= frame.height * 1.4
    }) : []
    // The native crossfade can leave the replacement temporarily transparent when
    // Focus hides the original view. Opacity is a preference between loaded images.
    const image = matching.find(node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) ??
      matching.at(-1) ?? loaded.find(node => node.currentSrc.startsWith('blob:'))
    if (!image) return { dotAvatarStatus: 'image-unavailable' }
    if (dotAvatarCache?.image === image && dotAvatarCache.src === image.currentSrc) {
      return { dotAvatarStatus: 'ready', dotAvatar: dotAvatarCache.png }
    }
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 96 / Math.max(image.naturalWidth, image.naturalHeight))
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) return { dotAvatarStatus: 'capture-failed' }
    try {
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const png = canvas.toDataURL('image/png')
      if (!png.startsWith('data:image/png;base64,')) return { dotAvatarStatus: 'capture-failed' }
      dotAvatarCache = { image, src: image.currentSrc, png }
      return { dotAvatarStatus: 'ready', dotAvatar: png }
    } catch { return { dotAvatarStatus: 'capture-failed' } }
  }

  function dotChoiceCardOf(row) {
    if (!row || !isAssistantTurn(row) || row.matches('.pending, [data-message-render-skipped]')) return null
    const sourceMessageId = messageIdOf(row)
    // Dot message identifiers can include a room prefix separated by a tilde.
    if (!sourceMessageId || !/^[a-zA-Z0-9_~:-]{1,160}$/.test(sourceMessageId)) return null
    const cards = [...row.querySelectorAll('[data-dot-request-card="true"]')].filter(isVisibleElement)
    if (cards.length !== 1) return null
    const element = cards[0]
    const groups = [...element.querySelectorAll('[role="group"]')].filter(group =>
      group.querySelector('button[data-option-picker-choice="true"]'))
    if (groups.length !== 1) return null
    const buttons = [...groups[0].querySelectorAll('button[data-option-picker-choice="true"]')].filter(isVisibleElement)
    if (buttons.length < 2 || buttons.length > 32) return null
    const description = readVisibleReplyText(element, '[role="group"], button, [aria-hidden="true"], .sr-only')
    if (description.length > 3000) return null
    const options = buttons.map((button, index) => ({ value: String(index), label: collapse(button.innerText), title: '', description: '',
      selected: button.getAttribute('aria-pressed') === 'true', disabled: controlDisabled(button) }))
    if (options.some(option => !option.label || option.label.length > 500) ||
      new Set(options.map(option => option.label)).size !== options.length || options.filter(option => option.selected).length > 1) return null
    const identity = JSON.stringify([description, options.map(option => option.label)])
    let hash = 2166136261
    for (let at = 0; at < identity.length; at++) hash = Math.imul(hash ^ identity.charCodeAt(at), 16777619)
    const disabled = options.every(option => option.disabled)
    return { element, controls: [buttons], data: { version: 3, sourceMessageId, index: 0,
      signature: (hash >>> 0).toString(16).padStart(8, '0'), title: '', description, disabled,
      groups: [{ label: '', disabled, options }], buttons: [] } }
  }
  const dotSkillsReady = (skills = []) => !skills.length || (state.enabled && state.promptInjectionEnabled &&
    skills.every(id => id === 'scheduled_task' || id === 'send_email' || id === 'computer' || id === 'project_rules'))

  function dotScopedSkillReady(token, skills = []) {
    if (typeof token !== 'string') return false
    if (/^W2T_RULES_[0-9a-f]{32}$/.test(token)) {
      return state.promptInjectionEnabled && skills.length === 1 && skills[0] === 'project_rules'
    }
    // A Git review follow-up can carry its token without selecting the skill again.
    return /^W2T_REVIEW_[0-9a-f]{32}$/.test(token) && skills.every(id => id === 'git_review')
  }

  function dotReport(event, operation, data) {
    report({ event, ...data, pagePath: operation.path, computerPageEpoch: operation.epoch, taskPromptGeneration: operation.generation })
  }

  function confirmDotUserMessage(operation, row, data, send = null) {
    dotUnconfirmedSend = null
    dotUnsentResult = null
    const scheduled = !!send?.scheduledRunId || (send?.terminal === true && send?.result === true && dotReply?.scheduled === true)
    const backgroundMessageIds = send?.terminal && send?.result ? dotReply?.backgroundMessageIds : undefined
    const groupTurnId = send?.scope?.group ? send.scope.token : send?.result && !send.backgroundReplyAnchor ? dotReply?.groupTurnId : undefined
    dotReply = { ...operation, userId: messageIdOf(row), replies: new Map(), terminal: send?.terminal === true, scheduled,
      backgroundMessageIds, backgroundReplyAnchor: send?.backgroundReplyAnchor, reviewToken: send?.reviewToken, groupTurnId }
    if (send?.backgroundMessageId && dotReply.terminal) {
      dotReply.backgroundMessageIds ??= new Set()
      dotReply.backgroundMessageIds.add(send.backgroundMessageId)
    }
    const metadata = send?.injection?.metadata
    if (metadata) confirmPromptInjection(metadata)
    if (dotReply.terminal) {
      state.taskActive = true
      state.replyActionDetected = false
      setReplyWaiting(Date.now(), 'dot-send-confirmed')
    }
    if (dotReply.backgroundReplyAnchor) setReplyWaiting(Date.now(), 'dot-background-result')
    if (send?.result) {
      dotReport('sent-raw', operation, { ...metadata, textLength: data.text.length, attachmentKind: send.attachmentKind,
        dotReplyAnchor: dotReply.backgroundReplyAnchor })
    } else {
      const questionId = send?.question?.messageId
      if (questionId && state.pendingQuestion === send.question) {
        state.pendingQuestion = null
        state.answerDraft = null
        dotReport('question-cleared', operation, { messageId: questionId })
      }
      const scheduledRunId = send?.scheduledRunId
      const text = userTextOf(data.text)
      dotReport('user-message', operation, { ...data, text, dotTerminal: dotReply.terminal,
        ...(groupTurnId ? { submissionId: 'user:group:' + groupTurnId } : {}),
        ...(send?.userSkills?.length ? { userSkills: send.userSkills } : {}),
        ...(send?.reviewToken ? { reviewToken: send.reviewToken } : {}),
        ...(scheduledRunId ? { scheduledRunId, submissionId: 'user:scheduled:' + scheduledRunId } : {}),
        ...(questionId ? { submissionKind: 'clarification', answeredQuestionId: questionId, questionSource: send.question.taskSource } : {}) })
      if (dotReply.terminal) dotReport('sent', operation, { ...metadata, text: text.slice(0, 400) })
    }
    scheduleScrollToBottom()
    scheduleCheck()
  }

  function dotResultTextMismatchAt(actual, expected, allowConsumedEscapes = false, prefixOnly = false) {
    // A literal URL can become a link with the same label and destination.
    const plain = value => collapse(value).replace(/\[[ \u200b\u2060]*(https?:\/\/[^\s\[\]<>\u200b\u2060]+)[ \u200b\u2060]*\]\(\1\)/g, '$1')
    const rendered = plain(actual)
    const original = plain(expected)
    // A rich link adds layout whitespace around the URL in innerText. Accept
    // that padding at URL boundaries without relaxing the rest of the comparison.
    const linkEdges = new Set()
    for (const match of original.matchAll(/https?:\/\/[^\s<>"'`()\[\]\u200b\u2060]+/g)) {
      const start = match.index, end = start + match[0].length
      linkEdges.add(start)
      linkEdges.add(end)
      if (original[start - 1] === ' ') linkEdges.add(start - 1)
      if (original[end] === ' ') linkEdges.add(end + 1)
    }
    const linkPadding = char => char === ' ' || char === '\u200b' || char === '\u2060'
    let cursor = 0
    for (let index = 0; index < original.length; index++) {
      const char = original[index]
      if (linkEdges.has(index)) {
        while (rendered[cursor] !== char && linkPadding(rendered[cursor])) cursor++
      }
      // Rendered bubbles parse CommonMark backslash escapes (e.g. `\.` -> `.`).
      // Only relax consumed escapes on confirmed rows, never while validating a draft.
      if (allowConsumedEscapes && char === '\\') {
        let origSlashes = 0
        while (original[index + origSlashes] === '\\') origSlashes++
        const nextChar = original[index + origSlashes]
        const followedByPunct = nextChar !== undefined && /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(nextChar)
        const minSlashes = followedByPunct ? Math.floor(origSlashes / 2) : Math.ceil(origSlashes / 2)
        let rendSlashes = 0
        while (rendered[cursor + rendSlashes] === '\\') rendSlashes++
        if (rendSlashes < minSlashes || rendSlashes > origSlashes) return index
        index += origSlashes - 1
        cursor += rendSlashes
        continue
      }
      // Match the original backslashes literally. Only consume an additional
      // Markdown escape for punctuation the editor escapes in plain CLIXML.
      if (rendered[cursor] === '\\' && (char === '#' || char === '<' || char === '>') &&
        rendered[cursor + 1] === char) cursor++
      if (rendered[cursor++] !== char) return index
    }
    if (linkEdges.has(original.length)) {
      while (linkPadding(rendered[cursor])) cursor++
    }
    if (prefixOnly) {
      return cursor === rendered.length || linkPadding(rendered[cursor]) ? -1 : original.length
    }
    return cursor === rendered.length ? -1 : original.length
  }

  function dotResultDraftMatches(composer, payload) {
    return dotResultTextMismatchAt(readComposer(composer), payload) === -1 ||
      dotResultTextMismatchAt(composer.textContent, payload) === -1 ||
      (!!composer.querySelector?.('a[href]') && dotResultTextMismatchAt(readReplyMarkdown(composer, true), payload) === -1)
  }

  function dotComputerResultReceipt(text) {
    try {
      const result = JSON.parse(text)
      if (result?.type === 'computer_result' && typeof result.step_id === 'string' &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(result.step_id)) {
        return '"step_id":' + JSON.stringify(result.step_id)
      }
    } catch { /* Fall back to matching the rendered payload. */ }
    return ''
  }

  function dotComputerResultVisible(receipt, ...renderings) {
    return !!receipt && renderings.some(text => text?.replace(/[\s\u200b\u2060]/g, '').includes(receipt))
  }

  function dotComputerComposerCleared(composer) {
    return readComposer(composer).replace(/[\s\u200b\u2060]/g, '') === ''
  }

  function dotIsTableSeparatorForHeader(prevLine, line) {
    if (!prevLine || !prevLine.trim()) return false
    if (!/^[ \t]*-{2,}(?:[ \t]+-{2,})*[ \t]*$/.test(line)) return false
    const spans = [...line.matchAll(/-+/g)].map(match => ({ start: match.index, end: match.index + match[0].length }))
    if (!spans.length) return false
    let covered = 0
    for (const span of spans) {
      if (!prevLine.slice(span.start, span.end).trim()) return false
      if (prevLine.slice(covered, span.start).trim()) return false
      covered = span.end
    }
    return !prevLine.slice(covered).trim()
  }

  function dotNormalizeTableSeparators(text, drop = false) {
    const lines = String(text || '').split('\n')
    let replaced = 0
    for (let i = 1; i < lines.length; i++) {
      if ((drop || lines[i] !== '---') && dotIsTableSeparatorForHeader(lines[i - 1], lines[i])) {
        lines[i] = drop ? '' : '---'
        replaced++
      }
    }
    return { text: lines.join('\n'), replaced }
  }

  function dotNormalizeStrongMarkdown(text) {
    return String(text || '').replace(/(^|[^A-Za-z0-9_])__([^\s_](?:[^\n]*?[^\s_])?)__(?=$|[^A-Za-z0-9_])/g, '$1**$2**')
  }

  function dotNormalizeAtxHeadings(text) {
    const lines = String(text || '').split('\n')
    let fence = ''
    let changed = false
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const fenceMatch = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line)
      if (fenceMatch) {
        const marker = fenceMatch[1]
        const rest = line.slice(fenceMatch[0].length)
        if (!fence && (marker[0] !== '`' || !rest.includes('`'))) fence = marker
        else if (fence && marker[0] === fence[0] && marker.length >= fence.length && !rest.trim()) fence = ''
        continue
      }
      if (fence) continue
      const stripped = line.replace(/^[ ]{0,3}#{1,6}[ \t]+/, '')
      if (stripped !== line) {
        lines[i] = stripped
        changed = true
      }
    }
    return changed ? lines.join('\n') : text
  }

  function dotRenderedMarkdownCandidates(body, payload) {
    const candidates = new Set()
    const add = value => {
      if (value !== payload) candidates.add(value)
    }
    const queryCount = selector => typeof body?.querySelectorAll === 'function' ? body.querySelectorAll(selector).length : 0
    const hrCount = queryCount('hr')
    const pCount = queryCount('p')
    const headingCount = queryCount('h1, h2, h3, h4, h5, h6')
    const allowStrippedHeadings = pCount > 0 && headingCount === 0
    const bases = [payload]
    if (hrCount > 0) {
      const hrNormalized = dotNormalizeTableSeparators(payload)
      if (hrNormalized.replaced > 0 && hrCount >= hrNormalized.replaced) bases.push(hrNormalized.text)
    } else {
      // Measured in live Dot user bubbles (2026-12-15): aligned PowerShell separators are
      // dropped with zero <hr> nodes, splitting the header and rows into separate <p> elements.
      const dropped = dotNormalizeTableSeparators(payload, true)
      if (dropped.replaced > 0 && pCount > dropped.replaced) bases.push(dropped.text)
    }
    for (const base of bases) {
      add(base)
      add(dotNormalizeStrongMarkdown(base))
      if (allowStrippedHeadings) {
        // Measured in live Dot user bubbles (2026-12-15): ATX headings downgrade to plain <p>
        // elements with the leading # prefix stripped and zero h1-h6 nodes.
        const noHeadings = dotNormalizeAtxHeadings(base)
        add(noHeadings)
        if (noHeadings !== base) add(dotNormalizeStrongMarkdown(noHeadings))
      }
    }
    return [...candidates]
  }

  function dotCanonicalResultText(text) {
    const rawLines = String(text || '')
      .replace(/[\u200b\u2060\ufeff]/g, '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r\n?/g, '\n')
      .split('\n')
    const out = []
    let fence = ''
    for (let i = 0; i < rawLines.length; i++) {
      let line = rawLines[i]
      const fenceMatch = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line)
      if (fenceMatch) {
        const marker = fenceMatch[1]
        const rest = line.slice(fenceMatch[0].length)
        if (!fence && (marker[0] !== '`' || !rest.includes('`'))) { fence = marker; continue }
        if (fence && marker[0] === fence[0] && marker.length >= fence.length && !rest.trim()) { fence = ''; continue }
      }
      if (!fence) {
        if (i > 0 && dotIsTableSeparatorForHeader(rawLines[i - 1], line)) continue
        if (/^[ ]{0,3}(?:([-*_])(?:[ \t]*\1){2,})[ \t]*$/.test(line)) continue
        let prev
        do {
          prev = line
          // Only strip block prefixes with trailing marker whitespace; negative numbers like "-1" stay intact.
          line = line
            .replace(/^[ ]{0,3}>[ \t]?/, '')
            .replace(/^[ ]{0,3}#{1,6}[ \t]+/, '')
            .replace(/^[ ]{0,3}[-*+][ \t]+/, '')
        } while (line !== prev)
        if (/^[ ]{0,3}(?:([-*_])(?:[ \t]*\1){2,})[ \t]*$/.test(line)) continue
      }
      line = line.replace(/\[([^\[\]\n]+)\]\((https?:\/\/[^\s()<>]+)\)/g, '$1')
      // Measured in live Dot user bubbles (2026-12-15): ASCII art such as Spring Boot banners
      // produces cross-line <em>/<strong> (wrapping <br>), consumed backslashes, and stray backticks.
      // Only reached after dotResultHeaderMatches passes; digits, letters, signs (-1), and tags stay strict.
      line = line.replace(/[_*`~\\]+/g, '')
      out.push(line)
    }
    return collapse(out.join('\n'))
  }

  function dotSendRowMatches(node, payload, send, computerReceipt, formatted) {
    const body = node.querySelector('.message-text')
    const expected = collapse(payload)
    const plain = collapse(body?.innerText)
    const raw = collapse(body?.textContent)
    if (plain === expected || raw === expected) return true
    // The sent bubble renders Markdown, which can alter the JSON spelling.
    // The host-generated step ID survives in the new, confirmed user row.
    if (computerReceipt && dotComputerResultVisible(computerReceipt, raw, plain)) return true
    if (formatted && [plain, raw].some(value => dotResultTextMismatchAt(value, payload, true) === -1)) return true
    if ((send?.injection?.prefix || send?.userSkills?.length || (send?.reviewToken && !send.result)) && [plain, raw].some(value =>
      value.includes(USER_TEXT_SENTINEL) && collapse(userTextOf(value)) === collapse(userTextOf(send.text)))) return true
    // Native Markdown renders fences instead of displaying their source.
    if (!body) return false
    const markdown = readReplyMarkdown(body, true)
    if (collapse(markdown) === expected) return true
    if (!formatted) return false
    if (dotResultTextMismatchAt(markdown, payload, true) === -1) return true
    if (dotRenderedMarkdownCandidates(body, payload).some(candidate => dotResultTextMismatchAt(markdown, candidate, true) === -1)) return true
    // Dot's user bubble passes raw tool output through a lossy Markdown renderer (dropping separators,
    // stripping #, >, bullets, backticks, emphasis, escapes). Once the structured result header matches,
    // compare canonicalized text so formatting changes never stall delivery while content edits still fail.
    if (!computerReceipt && dotResultHeaderMatches(node, payload, send)) {
      const stripInjected = value => send?.injection?.prefix && String(value || '').includes(USER_TEXT_SENTINEL) ? userTextOf(value) : value
      const expectedCanonical = dotCanonicalResultText(stripInjected(payload))
      if (expectedCanonical && [markdown, body.innerText, body.textContent].some(value => dotCanonicalResultText(stripInjected(value)) === expectedCanonical)) {
        return true
      }
    }
    return false
  }

  function dotResultHeaderMatches(node, payload, send) {
    const body = node.querySelector('.message-text')
    if (!body) return false
    const text = send?.injection?.prefix ? userTextOf(payload) : String(payload || '')
    const header = text.split('\n\n')[0] || ''
    const lines = header.split('\n')
    const offset = lines[1]?.startsWith('终端: ') ? 2 : 1
    const isCommandHeader = ['【上一条命令执行结果】', '【历史指令重新执行结果】'].includes(lines[0]) &&
      lines.length >= offset + 3 && lines[offset].startsWith('结果: ') && lines[offset + 1].startsWith('退出码: ') && lines[offset + 2].startsWith('目录: ')
    const isFileHeader = lines[0] === '【read_files 结果】' && lines.length >= 2
    const isBackgroundHeader = lines[0] === '【后台任务执行结果】' &&
      lines.length >= 3 && lines[1].startsWith('退出码: ') && lines[2].startsWith('日志: ')
    if (!isCommandHeader && !isFileHeader && !isBackgroundHeader) return false
    const renderings = [collapse(body.innerText), collapse(body.textContent)]
    if (renderings.some(value => dotResultTextMismatchAt(value, header, true, true) === -1)) return true
    const markdown = collapse(readReplyMarkdown(body, true))
    return !!markdown && dotResultTextMismatchAt(markdown, header, true, true) === -1
  }

  function locateDotPendingSend(expectedToolMessageId, expectedPath, expectedGeneration) {
    const pending = dotUnconfirmedSend
    if (!pending || !dotThread() || !state.enabled || !expectedToolMessageId) {
      return { status: 'stale', reason: 'no-pending-send' }
    }
    if (expectedPath !== location.pathname || expectedGeneration !== state.taskPromptGeneration ||
      !dotDocumentCurrent(pending.operation) || pending.send?.dotToolMessageId !== expectedToolMessageId) {
      return { status: 'stale', reason: 'scope-mismatch' }
    }
    if (!dotReply || !dotDocumentCurrent(dotReply) || dotReply.userId !== pending.previousUserId ||
      (dotReply.computerRequestId ?? dotReply.toolMessageId ?? null) !== (pending.previousComputerRequestId ?? pending.previousToolMessageId ?? null)) {
      return { status: 'ambiguous', reason: 'reply-anchor-changed' }
    }
    const rows = queryAllMessages().filter(isVisibleElement)
    const userRows = rows.filter(node => node.matches(PAGE.focus.userTurnSelector))
    const anchorIndex = pending.previousUserId ? rows.findIndex(node => messageIdOf(node) === pending.previousUserId) : -1
    const afterAnchor = anchorIndex >= 0
      ? rows.slice(anchorIndex + 1).filter(node => node.matches(PAGE.focus.userTurnSelector))
      : userRows
    const newRows = afterAnchor.filter(node => !pending.baseline.has(messageIdOf(node)))
    if (!newRows.length) return { status: 'not-found', reason: 'no-new-user-row' }
    if (newRows.length > 1) return { status: 'ambiguous', reason: 'multiple-new-user-rows' }
    const row = newRows[0]
    const rowId = messageIdOf(row)
    if (!dotUserRowConfirmed(row)) return { status: 'pending', reason: 'user-row-pending' }
    if (messageIdOf(dotUserRows().at(-1)) !== rowId) return { status: 'ambiguous', reason: 'not-latest-user-row' }
    const computerReceipt = pending.send?.computerResult ? dotComputerResultReceipt(pending.send.text) : ''
    if (dotSendRowMatches(row, pending.payload, pending.send, computerReceipt, true)) {
      return { status: 'matched', row, rowId, matchKind: 'exact', pending }
    }
    const composer = getComposer()
    const draftCleared = pending.cleared || (!!composer && collapse(readComposer(composer)) === '')
    if (pending.dispatched && draftCleared && dotResultHeaderMatches(row, pending.payload, pending.send)) {
      return { status: 'matched', row, rowId, matchKind: 'header', pending }
    }
    return { status: 'ambiguous', reason: 'text-mismatch' }
  }

  async function observeDotSend(payload, dispatch = null, send = null) {
    if (dotSend || !dotThread()) return 'busy'
    const baseline = new Set(dotUserRows().map(messageIdOf))
    const operation = dotDocumentScope()
    const startedAt = Date.now()
    dotSend = operation
    const formatted = !!(send?.result || send?.backgroundMessageId || send?.backgroundReplyAnchor || send?.reviewToken || send?.computerResult)
    const computerReceipt = send?.computerResult ? dotComputerResultReceipt(send.text) : ''
    const matchesDraft = composer => composerMatches(composer, payload) || (formatted && dotResultDraftMatches(composer, payload))
    let dispatched = !dispatch, cleared = false
    let matchingComposer = null
    let headerMatchedRow = null
    let headerMatchedAt = 0
    let blockReason = 'dot-send-unconfirmed'
    const typingDeadline = startedAt + Math.max(SEND_TIMEOUT_MS, DOT_SEND_TYPING_WAIT_MS)
    let deadline = startedAt + (dispatched ? DOT_SEND_CONFIRM_TIMEOUT_MS : SEND_TIMEOUT_MS)
    try {
      while (Date.now() < deadline) {
        if (operation.cancelled || send?.scope?.cancelled || !dotDocumentCurrent(operation) || (send?.resultToken !== undefined && send.resultToken !== computerResultToken)) {
          const composer = getComposer()
          const sameDocument = operation.path === location.pathname && operation.epoch === computerPageEpoch
          if (sameDocument && !dispatched && !operation.edited && composer && matchesDraft(composer)) {
            insertText(composer, send?.nativeDraft ? send.text : '')
          }
          return dispatched ? 'stuck' : send?.scope?.cancelled ? 'cancelled' : 'stale'
        }
        const composer = getComposer()
        if (!dispatched) {
          if (operation.edited) {
            dotUnsentResult = null
            dotReport('dot-send-failed', operation, { reason: 'dot-draft-edited', textLength: payload.length,
              dotSendDispatched: false, dotSendCleared: false, dotSendElapsedMs: Math.max(0, Date.now() - startedAt) })
            return 'stuck'
          }
          // ProseMirror updates the DOM before its draft and send control settle.
          // Require consecutive matching reads from the current editor before clicking.
          if (!composer || !matchesDraft(composer)) {
            matchingComposer = null
            blockReason = composer ? 'dot-draft-mismatch' : 'dot-editor-unavailable'
          } else {
            if (composer === matchingComposer) {
              dispatched = dispatch(composer)
              if (dispatched) deadline = Math.max(deadline, Date.now() + DOT_SEND_CONFIRM_TIMEOUT_MS)
              else if (deadline < typingDeadline && (dotTyping() || dotReplacingActivity())) {
                deadline = Math.max(deadline, Math.min(typingDeadline, Date.now() + SEND_CONFIRM_POLL_MS * 3))
              }
            }
            matchingComposer = composer
            blockReason = dispatched ? 'dot-send-unconfirmed' : 'dot-send-not-ready'
          }
        }
        if (dispatched && composer && (computerReceipt ? dotComputerComposerCleared(composer) : collapse(readComposer(composer)) === '')) cleared = true
        if (cleared) {
          const allUserRows = dotUserRows()
          const newRows = allUserRows.filter(node => !baseline.has(messageIdOf(node)))
          const confirmedNewRows = newRows.filter(dotUserRowConfirmed)
          const row = confirmedNewRows.find(node => dotSendRowMatches(node, payload, send, computerReceipt, formatted))
          if (row) {
            confirmDotUserMessage(operation, row, { text: send?.text ?? payload }, send)
            return 'ok'
          }
          if (dispatch && dispatched && formatted && !computerReceipt && (send?.result === true || !!send?.backgroundReplyAnchor) &&
            newRows.length === 1 && confirmedNewRows.length === 1 &&
            messageIdOf(allUserRows.at(-1)) === messageIdOf(confirmedNewRows[0]) &&
            dotResultHeaderMatches(confirmedNewRows[0], payload, send)) {
            const candidate = confirmedNewRows[0]
            if (headerMatchedRow !== candidate) {
              headerMatchedRow = candidate
              headerMatchedAt = Date.now()
              if (DOT_SEND_CONFIRM_TIMEOUT_MS > DOT_HEADER_CONFIRM_GRACE_MS) {
                deadline = Math.max(deadline, headerMatchedAt + DOT_HEADER_CONFIRM_GRACE_MS + 250)
              }
            } else if (Date.now() - headerMatchedAt >= DOT_HEADER_CONFIRM_GRACE_MS) {
              confirmDotUserMessage(operation, candidate, { text: send?.text ?? payload }, send)
              return 'ok'
            }
          } else {
            headerMatchedRow = null
            headerMatchedAt = 0
          }
        }
        await new Promise(resolve => setTimeout(resolve, SEND_CONFIRM_POLL_MS))
      }
      const liveComposer = getComposer()
      const draft = readComposer(liveComposer)
      const userRows = dotUserRows()
      const newRows = userRows.filter(node => !baseline.has(messageIdOf(node)))
      const confirmedNewRows = newRows.filter(dotUserRowConfirmed)
      const pendingNewRows = newRows.filter(node => !dotUserRowConfirmed(node))
      const pendingBreakdown = pendingNewRows.length > 0 ? {
        dotSendMissingIdNewRowCount: pendingNewRows.filter(node => !messageIdOf(node)).length,
        dotSendPendingClassNewRowCount: pendingNewRows.filter(node => node.matches?.('.pending') === true).length,
        dotSendRenderSkippedNewRowCount: pendingNewRows.filter(node => node.matches?.('[data-message-render-skipped]') === true).length
      } : null
      let mismatchAt
      if (formatted && blockReason === 'dot-draft-mismatch') {
        mismatchAt = dotResultTextMismatchAt(draft, payload)
      } else if (blockReason === 'dot-send-unconfirmed' && cleared && confirmedNewRows.length === 1) {
        const candidateBody = confirmedNewRows[0].querySelector('.message-text')
        const offset = candidateBody ? dotResultTextMismatchAt(collapse(candidateBody.innerText), payload, formatted) : -1
        if (offset >= 0) mismatchAt = offset
      }
      if (dispatched && !operation.cancelled && dotDocumentCurrent(operation) && send?.result === true &&
        !send?.backgroundMessageId && !send?.backgroundReplyAnchor) {
        dotUnconfirmedSend = {
          operation, baseline, payload, send, dispatched, cleared,
          previousUserId: dotReply?.userId ?? null,
          previousToolMessageId: dotReply?.toolMessageId ?? null,
          previousComputerRequestId: dotReply?.computerRequestId ?? null,
          previousFileRequestId: dotReply?.fileRequestId ?? null
        }
      } else if (!dispatched && !operation.cancelled && !operation.edited && dotDocumentCurrent(operation) &&
        send?.result === true && liveComposer && matchesDraft(liveComposer)) {
        dotUnsentResult = { operation, payload, send }
      }
      dotReport('dot-send-failed', operation, {
        reason: blockReason, textLength: payload.length, composerTextLength: draft.length,
        dotSendDispatched: dispatched, dotSendCleared: cleared, dotSendElapsedMs: Math.max(0, Date.now() - startedAt),
        dotSendBaselineCount: baseline.size, dotSendUserRowCount: userRows.length,
        dotSendNewRowCount: newRows.length, dotSendConfirmedNewRowCount: confirmedNewRows.length,
        dotSendPendingNewRowCount: pendingNewRows.length, dotSendTyping: dotTyping(),
        ...(pendingBreakdown ?? {}),
        ...(mismatchAt !== undefined ? { dotDraftMismatchAt: mismatchAt } : {})
      })
      return 'stuck'
    } finally { if (dotSend === operation) dotSend = null }
  }

  function submitDotText(composer, text, { result = false, nativeDraft = false, question = null, resultToken,
    userSkills, scheduledRunId, conversationPromptInjected = false, backgroundMessageId, backgroundReplyAnchor, reviewToken, computerResult, dotToolMessageId, reuseInjection = null, scope } = {}) {
    if (question && (question !== state.pendingQuestion || question.dot !== dotReply ||
      !dotDocumentCurrent(question.dot) || messageIdOf(dotUserRows().at(-1)) !== question.dot.userId)) return Promise.resolve('stale')
    const ownedDraft = question && state.answerDraft?.messageId === question.messageId ? state.answerDraft.text : null
    if (!dotThread() || dotSend || dotTyping() || dotReplacingActivity() || state.programmatic || fileSend ||
      (state.pendingQuestion && state.pendingQuestion !== question) ||
      (!nativeDraft && ((collapse(readComposer(composer)) && (!ownedDraft || !composerMatches(composer, ownedDraft))) ||
        draftAttachmentEvidence() || hasDraftImageAttachment()))) return Promise.resolve('busy')
    const terminal = state.enabled && !backgroundReplyAnchor
    const injection = reuseInjection ?? (reviewToken ? { prefix: '', metadata: { promptInjected: false } } :
      userPromptInjection(!!question || conversationPromptInjected, result, result))
    const payload = injection.prefix ? injection.prefix + USER_TEXT_SENTINEL + text : text
    const matchesDraft = () => composerMatches(composer, payload) || (!!(result || backgroundMessageId || backgroundReplyAnchor || reviewToken || computerResult) &&
      dotResultDraftMatches(composer, payload))
    if (!matchesDraft()) insertText(composer, payload)
    if (!matchesDraft()) {
      dotReport('dot-send-failed', dotDocumentScope(), { reason: 'dot-insert-failed', textLength: payload.length,
        composerTextLength: readComposer(composer).length })
      return Promise.resolve('insert-failed')
    }
    if (scope) scope.payload = payload
    if (scope?.group) groupDraft = { path: location.pathname, text: readComposer(composer) }
    if (!reuseInjection) reportDotInjection(dotDocumentScope(), injection)
    dotUnsentResult = null
    return observeDotSend(payload, liveComposer => {
      if (!nativeDraft && (draftAttachmentEvidence() || hasDraftImageAttachment())) return false
      const body = liveComposer.closest('[data-composer-body]')
      const button = body && queryFirstVisible(PAGE.sendButtonSelectors, body)
      if (!button || controlDisabled(button) || dotTyping() || dotReplacingActivity()) return false
      pressButton(button)
      return true
    }, { text, terminal, injection, result, nativeDraft, question, resultToken, userSkills, scheduledRunId,
      backgroundMessageId, backgroundReplyAnchor, reviewToken, computerResult, dotToolMessageId, scope }).then(outcome => {
      if (outcome === 'stuck' && question && state.pendingQuestion === question &&
        composerMatches(getComposer(), payload)) state.answerDraft = { messageId: question.messageId, text: payload }
      return outcome
    })
  }

  function reportDotInjection(operation, injection) {
    if (!injection.prefix) return
    state.injectedCount++
    dotReport('injected', operation, { ...injection.metadata, prefixLength: injection.prefix.length })
  }

  function dotToolRequest(root, allowComputer = false) {
    // Markdown can present a quoted example as a bare JSON object in innerText.
    const quotation = 'blockquote, q, cite'
    if (root.closest(quotation) || [...root.querySelectorAll(quotation)].some(quote =>
      isVisibleElement(quote) && quote.textContent.trim())) return null
    const selector = '[data-code-block]'
    const cards = [...root.querySelectorAll(selector)].filter(isVisibleElement)
    // The code card has a separate language header and its own source node.
    // Only a whole object in the reply can request a tool or open a question.
    let input = root.innerText.trim()
    if (cards.length) {
      if (cards.length !== 1 || readVisibleReplyText(root, selector + ', .sr-only, button, [aria-hidden="true"]')) return null
      input = cards[0].querySelector('[data-code-block-source] code')?.textContent.trim() || ''
    }
    if (allowComputer) {
      const computer = extractComputerRequest(input)
      if (computer) return { event: 'computer-request', data: { rawJson: computer.rawJson, computerOutcome: computer.outcome, computerIssue: computer.issue } }
    }
    try {
      const request = JSON.parse(input)
      if (!request || typeof request !== 'object' || Array.isArray(request) || request.type === 'computer') return null
      if (request.type === 'question' || request.type === 'questions') {
        const question = questionPages(request)
        return question ? { event: 'question', data: { ...question, rawJson: input } } : null
      }
      if (request.type === 'read_files') {
        const files = readFilesRequestOf(request)
        return files ? { event: 'read-files', data: { ...files, rawJson: input } } : null
      }
      if (request.type === 'read_project_notes') return { event: 'project-notes-read', data: { rawJson: input.length <= 4000 ? input : '{}' } }
      if (request.type === 'rules_list' || request.type === 'rules_read' || request.type === 'rules_save') {
        const rawJson = input.length <= 250000 ? input : '{"type":"rules_save","invalid":true}'
        return { event: 'project-rules-request', data: { rawJson } }
      }
      if (request.type === 'read_tool_prompt') {
        const rawJson = input.length <= 4000 ? input : '{"type":"read_tool_prompt","invalid":true}'
        return { event: 'tool-prompt-read', data: { rawJson } }
      }
      if (request.type === 'scheduled_task' || request.type === 'send_email') {
        const scheduled = request.type === 'scheduled_task'
        const rawJson = input.length <= (scheduled ? 25000 : 125000) ? input : JSON.stringify({ type: request.type, invalid: true })
        return { event: scheduled ? 'scheduled-task' : 'mail-notification', data: { rawJson } }
      }
      const command = typeof request.command === 'string' ? toCommand(input) : null
      return command?.command ? { event: 'command', data: command } : null
    } catch { return null }
  }

  function observeDotReply() {
    const pending = dotReply
    if (!pending || pending.stopped || !dotDocumentCurrent(pending)) return
    const rows = queryAllMessages().filter(isVisibleElement)
    const anchorIndex = rows.findIndex(node => messageIdOf(node) === (pending.afterChoiceId ?? pending.anchorId ?? pending.userId))
    if (anchorIndex < 0) return
    let replyStart = anchorIndex + (pending.includeAnchor ? 0 : 1)
    if (pending.fileResult) {
      // The saved read_files request is followed by our confirmed attachment caption.
      // In recovery, cross this one user row only if it matches the saved result.
      const result = rows[replyStart]
      if (!result?.matches(PAGE.focus.userTurnSelector) || !dotUserRowConfirmed(result) ||
        collapse(userTextOf(result.querySelector('.message-text')?.innerText)) !== pending.fileResult ||
        dotTyping() || dotReplacingActivity()) return
      replyStart++
    }
    const ownsReply = pending.terminal && !pending.toolMessageId && !pending.completed && state.enabled &&
      !dotSend && mailSourceSubmissionId && messageIdOf(dotUserRows().at(-1)) === pending.userId
    pending.waitingForCompletionBody = false
    for (const row of rows.slice(replyStart)) {
      if (row.matches(PAGE.focus.userTurnSelector)) break
      const root = replyRootOf(row)
      if (!isAssistantTurn(row) || row.matches('[data-message-render-skipped]') || root === row ||
        row.querySelector?.('[data-dot-request-card="true"]')) continue
      const messageId = messageIdOf(row)
      const text = (readReplyMarkdown(row) || root.innerText || '').slice(0, 250000)
      if (!messageId || !text.trim()) continue
      if (pending.reviewToken) {
        if (!ownsReply || row !== rows.at(-1) || dotTyping() || dotReplacingActivity()) continue
        if (pending.replies.get(messageId) !== text) {
          pending.replies.set(messageId, text)
          pending.lastReplyChangeAt = Date.now()
        }
        if (Date.now() - pending.lastReplyChangeAt < REPLY_SETTLE_MS) { scheduleCheck(); continue }
        const request = dotToolRequest(root)
        pending.toolMessageId = messageId
        state.taskActive = false
        setReplyWaiting(0, 'review-reply', messageId)
        dotReport('focus-review-reply', pending, { ...(request?.event === 'command' ? request.data : {}), messageId,
          text, textLength: text.length, reviewToken: pending.reviewToken, live: true, sourceSubmissionId: mailSourceSubmissionId })
        return
      }
      // Dot can put the completion line and its answer in separate assistant rows.
      const completion = /^\s*(?:#{1,6}[ \t]+)?(?:\*\*【任务完成】\*\*|__【任务完成】__|【任务完成】)[ \t]*(?:\r?\n|$)/.exec(text)
      if (completion) {
        if (ownsReply) pending.waitingForCompletionBody = true
        if ((pending.terminal || pending.anchorId || pending.backgroundReplyAnchor) && !text.slice(completion[0].length).trim()) continue
      }
      const terminal = ownsReply && row === rows.at(-1)
      if (terminal && !pending.waitingForCompletionBody) {
        const request = dotToolRequest(root, state.computerUseEnabled)
        if (request) {
          if (dotTyping() || dotReplacingActivity()) continue
          if (request.event === 'computer-request') {
            const previous = pending.computerCandidate
            if (previous?.messageId !== messageId || previous.rawJson !== request.data.rawJson) {
              pending.computerCandidate = { messageId, rawJson: request.data.rawJson, since: Date.now() }
              scheduleCheck()
              continue
            }
            if (Date.now() - previous.since < REPLY_SETTLE_MS) { scheduleCheck(); continue }
            pending.computerRequestId = `computer:${userSubmissionScope}:dot:${++dotComputerSerial}`
            lastLiveComputer = { messageId: pending.computerRequestId, since: state.awaitingReplySince }
          }
          pending.toolMessageId = messageId
          state.replyActionDetected = true
          if (request.event === 'question') {
            const taskSource = state.computerUseEnabled ? { sourceSubmissionId: mailSourceSubmissionId,
              taskPromptGeneration: pending.generation, pagePath: pending.path, pageEpoch: pending.epoch } : undefined
            state.pendingQuestion = { ...request.data, messageId, dot: pending, taskSource }
            request.data.questionSource = taskSource
            setReplyWaiting(0, 'question-detected', messageId)
          }
          if (request.event === 'read-files') pending.fileRequestId = messageId
          if (request.event === 'project-notes-read') pending.projectNotesRequestId = messageId
          dotReport(request.event, pending, { ...request.data, messageId: pending.computerRequestId ?? messageId,
            live: true, sourceSubmissionId: mailSourceSubmissionId })
          return
        }
      }
      if (messageId === pending.toolMessageId) continue
      const previous = pending.replies.get(messageId)
      if (text !== previous) {
        const event = previous === undefined ? 'assistant-message' : 'assistant-history-markdown'
        pending.replies.set(messageId, text)
        pending.lastReplyChangeAt = Date.now()
        dotReport(event, pending, { messageId, text, dotReplyAnchor: pending.anchorId ?? pending.backgroundReplyAnchor })
      }
      if (pending.groupTurnId && !pending.groupReplyReported && row === rows.at(-1) &&
        (!pending.terminal || terminal) && !dotTyping() && !dotReplacingActivity()) {
        if (Date.now() - pending.lastReplyChangeAt < REPLY_SETTLE_MS) { scheduleCheck(); continue }
        pending.groupReplyReported = true
        dotReport('group-reply-settled', pending, { groupTurnId: pending.groupTurnId, messageId, text })
      }
      if ((!terminal && !(pending.backgroundReplyAnchor && row === rows.at(-1))) || dotTyping() || dotReplacingActivity()) continue
      if (pending.waitingForCompletionBody) {
        pending.completed = true
        pending.waitingForCompletionBody = false
        state.taskActive = false
        setReplyWaiting(0, 'dot-task-completed', messageId)
        dotReport('task-finished', pending, { messageId, completed: true, live: true, sourceSubmissionId: mailSourceSubmissionId })
        return
      }
      // Plain replies settle the current wait without claiming the goal completed.
      if (state.awaitingReplySince !== 0) {
        if (Date.now() - pending.lastReplyChangeAt < REPLY_SETTLE_MS) { scheduleCheck(); continue }
        setReplyWaiting(0, 'non-command-reply', messageId)
        if (terminal && state.computerUseEnabled) dotReport('dot-reply-settled', pending,
          { messageId, live: true, sourceSubmissionId: mailSourceSubmissionId })
        // A due run can ask for literal output, leaving no room for a protocol marker.
        if (pending.scheduled) {
          pending.completed = true
          state.taskActive = false
          dotReport('task-finished', pending, { messageId, completed: false, live: true, sourceSubmissionId: mailSourceSubmissionId })
        }
      }
    }
  }

  function submitDotIntercepted(element, text, question) {
    const retained = !question && dotUnsentResult && dotDocumentCurrent(dotUnsentResult.operation) &&
      (composerMatches(element, dotUnsentResult.payload) || dotResultDraftMatches(element, dotUnsentResult.payload))
      ? dotUnsentResult : null
    if (!retained) {
      dotUnsentResult = null
      return submitDotText(element, text, { nativeDraft: true, question })
    }
    const { send } = retained
    dotUnsentResult = null
    return submitDotText(element, send.text, {
      result: true,
      nativeDraft: true,
      reuseInjection: send.injection,
      userSkills: send.userSkills,
      scheduledRunId: send.scheduledRunId,
      backgroundMessageId: send.backgroundMessageId,
      backgroundReplyAnchor: send.backgroundReplyAnchor,
      reviewToken: send.reviewToken,
      computerResult: send.computerResult,
      dotToolMessageId: send.dotToolMessageId
    }).then(outcome => {
      if (outcome === 'busy' && !dotUnsentResult && dotDocumentCurrent(retained.operation)) {
        dotUnsentResult = retained
      }
      return outcome
    })
  }

  const intercept = (event) => {
    const element = getComposer(event.target)
    if (onDotSurface() || PAGE.dotChat) {
      if (onDotSurface() && PAGE.dotChat && element && event.isTrusted && !state.programmatic && !event.defaultPrevented) {
        const text = readComposer(element)
        if (collapse(text) && (state.enabled || state.pendingQuestion?.dot) && dotThread()) {
          event.preventDefault()
          event.stopImmediatePropagation()
          const question = state.pendingQuestion?.dot ? state.pendingQuestion : null
          void submitDotIntercepted(element, text, question).then(outcome => {
            if (outcome !== 'ok') showSendBlockNotice('Dot 发送未确认，请检查原网页中的消息和草稿。', 4000)
          }).catch(() => {})
          return true
        }
        if (collapse(text) && !dotSend) void observeDotSend(text).catch(() => {})
      }
      return false
    }
    if (element && holdSendForCompletion(event)) return true
    // Our own sends must pass through untouched: no prefix, no interception.
    if (state.programmatic) {
      noteUserSend(event, 'programmatic-send', element)
      return false
    }
    // Before the terminal-mode checks: with computer use on, every user send waits for the
    // helper. An empty composer is left to the checks below, which ignore it.
    if (state.sendBlock && element && (collapse(userTextOf(readComposer(element))) !== '' || hasDraftImageAttachment())) {
      noteUserSend(event, 'computer-helper-not-ready', element)
      event.preventDefault()
      event.stopImmediatePropagation()
      showSendBlockNotice(state.sendBlock + ' 草稿已保留。', 6000)
      return true
    }
    if (!state.enabled) {
      noteUserSend(event, 'terminal-disabled', element)
      return false
    }
    if (state.promptInjectionEnabled && !state.prefix) {
      noteUserSend(event, 'missing-prefix', element)
      return false
    }
    // This draft already failed to compose. Attempting again on every keystroke is how the
    // injected counter ran away; the user's text sends as-is instead.
    if (state.promptInjectionEnabled && draftRejected) {
      noteUserSend(event, 'draft-rejected', element)
      return false
    }

    if (!element) {
      noteUserSend(event, 'composer-missing', element)
      return false
    }
    const draft = readComposer(element)
    // Strip any prefix left by a failed submit before composing the current plan once.
    const text = userTextOf(draft)
    const draftHasImage = hasDraftImageAttachment()

    /*
     * An EMPTY draft is not a message, and this is not a nicety — it is the guard against the
     * app talking to the model on its own.
     *
     * Nothing above checks it: `hasPrefix` compares against a sentence that is not there, so an
     * empty composer fails that test, and everything below then composes the SYSTEM PROMPT with
     * an empty user tail and SENDS it — a whole message in the conversation containing nothing
     * the user wrote. Observed twice in one session, from a control the app clicked itself.
     *
     * Returning false here is also the CORRECT behaviour for the user: pressing Enter in an
     * empty composer should do nothing, which is what the site does once we stop stealing the
     * event.
     */
    if (collapse(text) === '' && !draftHasImage) {
      noteUserSend(event, 'empty-draft', element)
      return false
    }

    noteUserSend(event, 'accepted', element)

    // Always track a real user send, even when the pre-send thumbnail detector misses the
    // attachment. ChatGPT commonly clears its file input after upload, while the sent turn
    // still contains the image; tracking every text send lets us recover it there.
    const attachmentToken = beginUserImageCapture()

    event.preventDefault()
    event.stopImmediatePropagation()
    state.programmatic = true

    const injection = userPromptInjection()
    const sendContext = {
      taskPromptGeneration: state.taskPromptGeneration,
      ...injection.metadata
    }
    if (!injection.prefix) {
      // Skipping the prefix must still capture images, publish the user turn and arm
      // the next reply. Synthetic Enter/click events bypass this handler above.
      if (draft !== text && !insertText(element, text)) {
        state.programmatic = false
        discardUserImageCapture(attachmentToken)
        report({ event: 'inject-failed' })
        showSendBlockNotice('未能清除上次发送留下的提示词，请保留正文后重试。', 6000)
        return true
      }
      submitWithRetry(
        text, 0, false, null,
        Date.now() + SEND_ATTEMPT_BUDGET_MS, 0,
        Date.now() + SEND_BUTTON_GRACE_MS, attachmentToken, sendContext
      )
      return true
    }

    // Rewriting a very large multi-line draft in a contenteditable editor (ProseMirror/Quill)
    // via document.execCommand('insertText') can freeze the webpage renderer for tens of seconds.
    // When the draft is already clean user text above the safe threshold, submit it as-is instead.
    const isContentEditable = element.tagName !== 'TEXTAREA' && element.tagName !== 'INPUT'
    if (isContentEditable && draft === text && text.length > 50_000) {
      showSendBlockNotice('正文超过 50,000 字符，为避免网页卡死本轮未自动注入终端提示词，已按原文发送。建议超大文本以附件发送。', 6000)
      submitWithRetry(
        text,
        0,
        false,
        null,
        Date.now() + SEND_ATTEMPT_BUDGET_MS,
        0,
        Date.now() + SEND_BUTTON_GRACE_MS,
        attachmentToken,
        { taskPromptGeneration: sendContext.taskPromptGeneration, promptInjected: false }
      )
      return true
    }

    /*
     * ONE write, carrying everything.
     *
     * This used to be two — the prompt first, then the sentinel and the user's text — which
     * works on a contenteditable composer because `execCommand` INSERTS at the caret. A
     * textarea write is a whole-value REPLACE, so the second call deleted the prompt that the
     * first had just written: the message went out with no system prompt and the app could
     * never tell.
     *
     * Composing first and writing once makes both mechanisms behave the same way.
     */
    const composed = injection.prefix + USER_TEXT_SENTINEL + text
    // writeComposer already verifies composerMatches(element, composed); avoid a second innerText reflow.
    const verified = insertText(element, composed)

    if (!verified) {
      /*
       * The injection did not take. Two rules, both learned the hard way:
       *
       *  1. NEVER trap the user's message. Fall back to sending their text as-is, without the
       *     system prompt: a degraded terminal turn is recoverable, a composer that eats what
       *     you type is not.
       *  2. Do not try again on the same draft. Interception is re-entered on every keystroke,
       *     and an injection that failed once fails every time — retrying is what produced the
       *     runaway counter and the appearance of the prompt being "constantly injected".
       */
      draftRejected = true
      report({ event: 'inject-failed' })
      submitWithRetry(
        text,
        0,
        false,
        null,
        Date.now() + SEND_ATTEMPT_BUDGET_MS,
        0,
        Date.now() + SEND_BUTTON_GRACE_MS,
        attachmentToken,
        { taskPromptGeneration: sendContext.taskPromptGeneration, promptInjected: false }
      )
      return true
    }

    draftRejected = false
    reportUserInjection(injection)
    setTimeout(
      () =>
        submitWithRetry(
          composed,
          0,
          false,
          null,
          Date.now() + SEND_ATTEMPT_BUDGET_MS,
          0,
          Date.now() + SEND_BUTTON_GRACE_MS,
          attachmentToken,
          sendContext
        ),
      60
    )
    return true
  }

  /* ------------------------------------------------------------------ *
   * The site's own edit-and-resend (PAGE.nativeEdit, DeepSeek)
   * ------------------------------------------------------------------ */

  const nativeEditRows = () => PAGE.nativeEdit ? queryAll([PAGE.nativeEdit.rowSelector]).filter(isVisibleElement) : []
  // An open edit box replaces the bubble, so a row is the user's when it holds no reply.
  const latestUserRow = () => nativeEditRows().filter(row => !isAssistantTurn(row) &&
    !(PAGE.focus?.reasoningSelectors || []).some(selector => row.matches(selector) || row.querySelector(selector))).pop() || null
  const nativeEditor = (row) => row ? [...row.querySelectorAll(PAGE.nativeEdit.editorSelector)].find(isVisibleElement) || null : null

  /** Only the current task's latest message may be retried; anything older is the user's own history edit. */
  const nativeEditRejection = (row, auto, kind = 'safety') => {
    if (row !== latestUserRow()) return 'native-edit-not-latest'
    if (PAGE.computerUseRequests !== true || !state.enabled ||
      (kind === 'safety' && (!state.computerUseEnabled || !computerSourceSubmissionId)) ||
      !state.taskActive || state.pendingQuestion || state.programmatic || focusEditing || (!auto && safetyLeak.busy)) return 'native-edit-no-task'
    if (auto && (fileSend || state.sendBlock || collapse(readComposer(getComposer())) !== '' ||
      hasDraftImageAttachment() || draftAttachmentEvidence(attachmentSnapshot()))) return 'native-edit-draft'
    return null
  }

  /**
   * The site sends the edited message itself; the app never composes into an edit box. The wait
   * is armed only once generation actually starts, so a send that did not happen cannot leave
   * the task waiting for a reply that will never come. The baseline is taken before the send:
   * row keys are message ids, so the replaced reply stays in it and the new reply's id does not.
   */
  const startNativeEditRetry = (row, auto, kind = 'safety', current = null, previous = lastAssistantId(), messageId = previous, retryState = null) => {
    const rejected = nativeEditRejection(row, auto, kind)
    if (rejected) { report({ event: 'native-edit', reason: rejected }); return false }
    const isServerUnavailable = kind === 'server-unavailable'
    const attempt = { auto, kind, budget: safetyLeak, retryState, path: location.pathname, generation: state.taskPromptGeneration,
      baseline: computerBaselineOf(), focusBaselinePosition: focusRowPosition(latestReplyNode(queryAllAssistant())),
      previous, messageId, errorCleared: false, startedAt: Date.now() }
    nativeEditRetry = attempt
    const poll = () => {
      if (nativeEditRetry !== attempt) return
      if (attempt.budget !== safetyLeak || (isServerUnavailable && attempt.retryState !== serverUnavailableRetry) ||
        attempt.path !== location.pathname || attempt.generation !== state.taskPromptGeneration || !state.enabled ||
        !state.taskActive || state.pendingQuestion || (current && !current())) {
        nativeEditRetry = null
        if (auto) giveUpSafetyLeak(attempt.messageId, 'context', kind, attempt.budget, {}, attempt.retryState)
        return
      }
      if (findStopButton()) {
        nativeEditRetry = null
        safetyLeak.busy = false
        state.taskActive = true
        // Editing replaces the reply row. Keep its pre-send boundary, then pin the new row.
        focusReplyBaseline = attempt.previous
        focusBaselinePosition = attempt.focusBaselinePosition
        focusReplyPosition = null
        state.replyActionDetected = false
        state.lastCommandMessageId = kind === 'safety' ? attempt.previous : null
        setReplyWaiting(Date.now(), 'user-edited', null, attempt.baseline)
        report({ event: 'native-edit', reason: 'native-edit-retry', attempt: isServerUnavailable ? attempt.retryState.count : safetyLeak.count })
        scheduleCheck()
        return
      }
      if (isServerUnavailable) {
        const userRow = latestUserRow()
        const editorOpen = !!nativeEditor(userRow)
        const errorText = !editorOpen ? serverUnavailableError(userRow) : ''
        if (editorOpen || !errorText) attempt.errorCleared = true
        // If the server immediately rejected the resend (too fast for the 200 ms Stop poll),
        // resume linear backoff instead of timing out and giving up on this message.
        if (errorText && ((attempt.errorCleared && Date.now() - attempt.startedAt >= 400) || Date.now() - attempt.startedAt >= 2000)) {
          nativeEditRetry = null
          safetyLeak.busy = false
          attempt.retryState.errorAt = Date.now()
          const delayMs = (attempt.retryState.count + 1) * PAGE.nativeEdit.serverUnavailableRetry.stepMs
          report({ event: 'native-edit', reason: 'native-edit-unconfirmed', attempt: attempt.retryState.count, delayMs })
          scheduleServerUnavailableCheck(delayMs)
          return
        }
      }
      if (Date.now() - attempt.startedAt < 10000) { setTimeout(poll, 200); return }
      nativeEditRetry = null
      report({ event: 'native-edit', reason: 'native-edit-unconfirmed' })
      if (auto) giveUpSafetyLeak(attempt.messageId, 'generation', kind, attempt.budget, {}, attempt.retryState)
    }
    setTimeout(poll, 200)
    return true
  }

  /** @returns true when the event belongs to an open edit box and must not reach the composer interceptor. */
  const handleNativeEditSend = (event) => {
    if (!PAGE.nativeEdit || !(event.target instanceof Element)) return false
    const row = event.target.closest(PAGE.nativeEdit.rowSelector)
    const editor = nativeEditor(row)
    if (!editor) return false
    if (event.type === 'click' && !event.target.closest(PAGE.nativeEdit.submitSelector)) return false
    if (event.type === 'keydown' && (event.target !== editor || event.shiftKey || event.isComposing || event.repeat || event.defaultPrevented)) return true
    if (holdSendForCompletion(event)) return true
    // The automatic resend armed its own attempt before pressing send.
    if (!event.isTrusted || nativeEditRetry?.auto) return true
    if (collapse(editor.value) !== '') startNativeEditRetry(row, false)
    return true
  }

  /** Content-free reasons a measured native control cannot receive a real click. */
  const nativeEditControl = (element, row) => {
    if (!element) return { nativeEditControlState: 'missing' }
    if (!row.contains(element)) return { nativeEditControlState: 'outside-row' }
    if (!isVisibleElement(element)) return { nativeEditControlState: 'hidden' }
    if (controlDisabled(element)) return { nativeEditControlState: 'disabled' }
    const coveredElementHint = (hit) => {
      if (!hit || typeof hit.tagName !== 'string') return undefined
      const tag = hit.tagName.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 30)
      if (!tag) return undefined
      const rawClass = typeof hit.className === 'string' ? hit.className : (typeof hit.className?.baseVal === 'string' ? hit.className.baseVal : '')
      const classes = rawClass.trim().split(/\s+/).filter(name => /^[a-z0-9_-]{1,40}$/i.test(name)).slice(0, 3)
      const label = classes.length ? `${tag}.${classes.join('.')}` : tag
      return label.slice(0, 80)
    }
    const measure = () => {
      const rect = element.getBoundingClientRect()
      const x = Math.round(rect.left + rect.width / 2)
      const y = Math.round(rect.top + rect.height / 2)
      if (!Number.isFinite(x) || !Number.isFinite(y) || rect.width <= 0 || rect.height <= 0 ||
        x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return { nativeEditControlState: 'out-of-viewport' }
      const hit = document.elementFromPoint(x, y)
      if (!hit || !(element.contains(hit) || hit.contains(element))) {
        const coveredBy = coveredElementHint(hit)
        return { nativeEditControlState: 'covered', ...(coveredBy ? { coveredBy } : {}) }
      }
      return { nativeEditControlState: 'ready', x, y }
    }
    try { element.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' }) } catch (_) { /* measured as-is */ }
    let result = measure()
    if (result.nativeEditControlState === 'covered' || result.nativeEditControlState === 'out-of-viewport') {
      try { element.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' }) } catch (_) { /* measured as-is */ }
      result = measure()
    }
    return result
  }
  const nativeEditWait = async (probe, ms, current = () => true) => {
    const end = Date.now() + ms
    while (Date.now() < end && current()) {
      const found = probe()
      if (found) return found
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return null
  }
  const nativeRetryPrefix = kind =>
    kind === 'stopped' ? 'stopped-retry' : kind === 'server-unavailable' ? 'server-unavailable-retry' : `${kind}-leak`
  const giveUpSafetyLeak = (messageId, step, kind = 'safety', budget = safetyLeak, diagnostic = {}, retryState = null) => {
    if (budget !== safetyLeak) return
    safetyLeak.busy = false
    if (kind === 'server-unavailable') {
      if (retryState && retryState === serverUnavailableRetry) retryState.failedKey = messageId
    } else {
      safetyLeak.failedKey = messageId
    }
    report({ event: 'native-edit', reason: `${nativeRetryPrefix(kind)}-failed`, messageId, step, ...diagnostic })
    scheduleCheck()
  }

  /**
   * Resend the latest user message unchanged, by real clicks the main process makes at points
   * measured here (the site ignores script clicks, as with 继续生成). Every miss gives up and lets
   * the reply settle as before; nothing else on the page is ever clicked.
   */
  const resendAfterSafetyLeak = async (messageId, kind, retryState = null) => {
    const isServerUnavailable = kind === 'server-unavailable'
    const budget = safetyLeak, path = location.pathname, generation = state.taskPromptGeneration, since = state.awaitingReplySince
    safetyLeak.busy = true
    const current = () => budget === safetyLeak && (!isServerUnavailable || retryState === serverUnavailableRetry) &&
      path === location.pathname && generation === state.taskPromptGeneration &&
      state.enabled && state.taskActive && state.awaitingReplySince === since && userStoppedAt < since &&
      !state.pendingQuestion && !state.programmatic && !focusEditing
    const fail = (step, diagnostic = {}) => giveUpSafetyLeak(messageId, step, kind, budget, diagnostic, retryState)
    const row = latestUserRow()
    const rowKey = row?.getAttribute(PAGE.fileTurnPositionAttr)
    if (!row || !rowKey || nativeEditRejection(row, true, kind) ||
      queryAll([PAGE.nativeEdit.editorSelector]).some(isVisibleElement)) return fail('row')
    const latest = latestReplyNode(queryAllAssistant())
    if (!current() || !latest || turnKeyOf(latest) !== messageId) return fail('context')
    let editControl = nativeEditControl(row.querySelector(PAGE.nativeEdit.buttonSelector), row)
    if (editControl.nativeEditControlState === 'covered' || editControl.nativeEditControlState === 'out-of-viewport') {
      const editCurrent = () => {
        const activeRow = latestUserRow()
        return current() && !!activeRow && activeRow.getAttribute(PAGE.fileTurnPositionAttr) === rowKey
      }
      const recovered = await nativeEditWait(() => {
        const activeRow = latestUserRow()
        const control = activeRow ? nativeEditControl(activeRow.querySelector(PAGE.nativeEdit.buttonSelector), activeRow) : { nativeEditControlState: 'missing' }
        if (control.nativeEditControlState === 'ready') return control
        editControl = control
        return null
      }, 600, editCurrent)
      const latestAfterWait = latestReplyNode(queryAllAssistant())
      if (!current() || !latestAfterWait || turnKeyOf(latestAfterWait) !== messageId) return fail('context')
      const activeRow = latestUserRow()
      if (!activeRow || activeRow.getAttribute(PAGE.fileTurnPositionAttr) !== rowKey) return fail('row-changed')
      if (recovered) editControl = recovered
    }
    if (editControl.nativeEditControlState !== 'ready') return fail('edit-button', editControl)
    report({ event: 'native-edit', reason: `${nativeRetryPrefix(kind)}-edit-click`, messageId, pagePath: path, x: editControl.x, y: editControl.y })
    const editor = await nativeEditWait(() => nativeEditor(latestUserRow()), 3000, current)
    if (!current() || !editor || collapse(editor.value) === '') return fail('editor')
    const editRow = editor.closest(PAGE.nativeEdit.rowSelector)
    if (editRow?.getAttribute(PAGE.fileTurnPositionAttr) !== rowKey) return fail('row-changed')
    // The textarea may mount before its send control is enabled or its expanded layout settles.
    // Re-query the control on every pass; never reuse a removed button or send a user's new edit.
    const original = editor.value, startedAt = Date.now()
    const sendCurrent = () => current() && latestUserRow() === editRow &&
      editRow.getAttribute(PAGE.fileTurnPositionAttr) === rowKey && nativeEditor(editRow) === editor &&
      editor.value === original && !nativeEditRejection(editRow, true, kind) && !findStopButton()
    let previous = null, nativeEditControlState = 'missing'
    const sendControl = await nativeEditWait(() => {
      const button = editRow.querySelector(PAGE.nativeEdit.submitSelector)
      const control = nativeEditControl(button, editRow)
      nativeEditControlState = control.nativeEditControlState
      if (nativeEditControlState !== 'ready') { previous = null; return null }
      const stable = previous?.button === button && previous.x === control.x && previous.y === control.y
      previous = { button, x: control.x, y: control.y }
      if (!stable) { nativeEditControlState = 'unstable'; return null }
      return previous
    }, 3000, sendCurrent)
    const diagnostic = () => ({ nativeEditControlState, nativeEditWaitMs: Date.now() - startedAt })
    if (!sendCurrent()) return fail('task', diagnostic())
    if (!sendControl) return fail('submit', diagnostic())
    // Revalidate after the await, before arming generation detection or requesting the one click.
    const finalControl = nativeEditControl(editRow.querySelector(PAGE.nativeEdit.submitSelector), editRow)
    nativeEditControlState = finalControl.nativeEditControlState
    if (nativeEditControlState !== 'ready') return fail('submit', diagnostic())
    if (editRow.querySelector(PAGE.nativeEdit.submitSelector) !== sendControl.button ||
      finalControl.x !== sendControl.x || finalControl.y !== sendControl.y) {
      nativeEditControlState = 'unstable'
      return fail('submit', diagnostic())
    }
    const baselineAssistant = isServerUnavailable ? lastAssistantId() : messageId
    if (!sendCurrent() || !startNativeEditRetry(editRow, true, kind, current, baselineAssistant, messageId, retryState)) return fail('task', diagnostic())
    if (isServerUnavailable && retryState === serverUnavailableRetry) retryState.pressedAt = Date.now()
    report({ event: 'native-edit', reason: `${nativeRetryPrefix(kind)}-send-click`, messageId, pagePath: path,
      x: finalControl.x, y: finalControl.y, ...diagnostic() })
  }

  /**
   * Detect a server-unavailable notice on the latest user row (DeepSeek: `服务器暂时不可用`
   * directly above copy/edit with no reply or retry icon).
   */
  const serverUnavailableError = (row) => {
    const rules = PAGE.nativeEdit?.serverUnavailableRetry
    if (!rules || !Array.isArray(rules.messages) || rules.messages.length === 0 || !row || isAssistantTurn(row)) return ''
    if ((PAGE.focus?.reasoningSelectors || []).some(selector => row.matches(selector) || row.querySelector(selector))) return ''
    const normalized = text => collapse(text).replace(/[，,。.!！]/g, '').toLowerCase()
    const messages = rules.messages.map(normalized)
    const matches = element => messages.includes(normalized(element.innerText || ''))
    const errors = [...row.querySelectorAll('*')].filter(element => isVisibleElement(element) && matches(element) &&
      !element.closest('pre, code, a, .ds-markdown, .ds-collapsible-text') && ![...element.children].some(matches))
    return errors.length === 1 ? collapse(errors[0].innerText).slice(0, 500) : ''
  }

  const scheduleServerUnavailableCheck = (delayMs) => {
    if (serverUnavailableTimer) clearTimeout(serverUnavailableTimer)
    serverUnavailableTimer = setTimeout(() => {
      serverUnavailableTimer = null
      checkForCommand()
    }, Math.max(0, delayMs))
  }

  /**
   * Edit and resend the latest user message when DeepSeek reports the server is unavailable.
   * No cap: waits `1 × stepMs`, `2 × stepMs`, … after each consecutive notice, resetting on success.
   */
  const retryServerUnavailable = (node) => {
    const rules = PAGE.nativeEdit?.serverUnavailableRetry
    if (!rules || !node || !state.enabled || !state.taskActive || state.programmatic || state.pendingQuestion ||
      focusEditing || state.awaitingReplySince === 0 || userStoppedAt >= state.awaitingReplySince || findStopButton()) return false
    if (safetyLeak.busy || nativeEditRetry) return true
    if (!Array.isArray(rules.messages) || rules.messages.length === 0 || !Number.isFinite(rules.stepMs) || rules.stepMs <= 0) return false
    const row = latestUserRow()
    if (!row || row !== node) return false
    const messageId = turnKeyOf(row)
    if (!messageId || serverUnavailableRetry.failedKey === messageId) return false
    if (!serverUnavailableError(row)) return false
    if (nativeEditRejection(row, true, 'server-unavailable')) return false
    const now = Date.now()
    // Measure each wait from when this server-unavailable notice appeared.
    if (serverUnavailableRetry.errorAt <= serverUnavailableRetry.pressedAt) serverUnavailableRetry.errorAt = now
    const delayMs = (serverUnavailableRetry.count + 1) * rules.stepMs
    const wait = serverUnavailableRetry.errorAt + delayMs - now
    if (wait > 0) {
      scheduleServerUnavailableCheck(wait)
      return true
    }
    if (serverUnavailableTimer) { clearTimeout(serverUnavailableTimer); serverUnavailableTimer = null }
    serverUnavailableRetry.count += 1
    serverUnavailableRetry.pressedAt = now
    const retryState = serverUnavailableRetry
    const budget = safetyLeak
    report({ event: 'native-edit', reason: 'server-unavailable-retry-detected', messageId, attempt: retryState.count, delayMs })
    void resendAfterSafetyLeak(messageId, 'server-unavailable', retryState)
      .catch(() => giveUpSafetyLeak(messageId, 'error', 'server-unavailable', budget, {}, retryState))
    return true
  }

  /**
   * DSML left over in the answer's prose is a native tool call that could not be read, never an
   * answer for the transcript. Code and quotations are excluded: there the markup is something
   * being discussed, not a call, and so is DSML inside a JSON request.
   */
  const normalizeReviewReply = (node, markdown) => {
    if (looksLikeJsonEnvelope(markdown) || !looksLikeDsmlToolCall(markdown)) return markdown
    const root = node ? replyRootOf(node) : null
    if (root) {
      let prose = String(root.textContent || '')
      for (const quoted of root.querySelectorAll('pre, code, blockquote')) {
        if (!quoted.parentElement?.closest('pre, code, blockquote')) prose = prose.replace(String(quoted.textContent || ''), '')
      }
      if (!looksLikeDsmlToolCall(prose)) return markdown
    }
    return normalizeDsmlToolCalls(markdown)
  }
  const dsmlInProse = (text, node) => {
    if (!DSML_MARKUP.test(String(text || '')) || looksLikeJsonEnvelope(text)) return false
    if (typeof findMatchingRawDeepSeekReply === 'function') {
      const rawMatch = findMatchingRawDeepSeekReply(text)
      if (rawMatch) return DSML_MARKUP.test(normalizeDsmlToolCalls(rawMatch))
    }
    const root = node ? replyRootOf(node) : null
    if (!root) return true
    if (typeof dsmlHasCorruptedMarkdown === 'function' && dsmlHasCorruptedMarkdown(root)) return true
    let prose = String(root.textContent || '')
    for (const quoted of root.querySelectorAll('pre, code, blockquote')) {
      if (!quoted.parentElement?.closest('pre, code, blockquote')) prose = prose.replace(String(quoted.textContent || ''), '')
    }
    return DSML_MARKUP.test(normalizeDsmlToolCalls(prose))
  }
  // Such a reply would otherwise settle as plain text and end the task. A malformed computer call
  // keeps its protocol feedback instead.
  const dsmlLeaked = (text, node) => !!PAGE.nativeEdit?.retryDsmlByEditing && !looksLikeDsmlComputerCall(text) && dsmlInProse(text, node)

  const replyLeakKind = (text, node = null) => {
    if (dsmlLeaked(text, node)) return 'dsml'
    for (const kind of ['analysis', 'safety']) {
      const source = PAGE.nativeEdit?.[`${kind}LeakPattern`]
      if (!source) continue
      try {
        if (!new RegExp(source, 'i').test(String(text || '').trim())) continue
        // Quoted/code examples of the tag are ordinary content, not a leaked analysis reply.
        if (kind === 'analysis' && node && /^(?:`|~{3,}|>)/.test(readReplyMarkdown(node).trimStart())) return null
        return kind
      } catch (_) { /* invalid adapter */ }
    }
    return null
  }

  /** Shared budget for all recoveries of the same preceding user message. */
  const retryReplyByEditing = (messageId, kind) => {
    if (state.awaitingReplySince === 0 || userStoppedAt >= state.awaitingReplySince) return false
    if (safetyLeak.busy || nativeEditRetry) return true
    if (safetyLeak.failedKey === messageId) return false
    report({ event: 'native-edit', reason: `${nativeRetryPrefix(kind)}-detected`, messageId, attempt: safetyLeak.count })
    if (safetyLeak.count >= 2) {
      safetyLeak.failedKey = messageId
      safetyLeak.exhausted = true
      report({ event: 'native-edit', reason: `${nativeRetryPrefix(kind)}-limit`, messageId, attempt: safetyLeak.count })
      return false
    }
    safetyLeak.count += 1
    const budget = safetyLeak
    void resendAfterSafetyLeak(messageId, kind).catch(() => giveUpSafetyLeak(messageId, 'error', kind, budget))
    return true
  }

  /** @returns true while an abnormal tagged reply is being answered by an unchanged resend. */
  const handleSafetyLeak = (messageId, text, node = null) => {
    const kind = replyLeakKind(text, node)
    return kind && PAGE.computerUseRequests === true ? retryReplyByEditing(messageId, kind) : false
  }

  // Capture phase, on `document`: survives ChatGPT's client-side route changes,
  // and runs before React's own handlers on the composer.
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter') return
      // Enter in a message's edit box sends that edit natively (measured); it is never a composer send.
      if (handleNativeEditSend(event)) return
      const element = getComposer(event.target)
      if (!element || !element.contains(event.target)) {
        const target = event.target
        // Ignore unrelated shortcuts, but record a real editor the adapter missed.
        if (target && typeof target.closest === 'function' && target.closest('textarea, [contenteditable="true"], [role="textbox"]')) {
          noteUserSend(event, element ? 'composer-target-mismatch' : 'composer-missing', element)
        }
        return
      }
      if (event.shiftKey || event.isComposing || event.defaultPrevented || event.repeat) {
        const reason = event.isComposing ? 'ime-composition' : event.shiftKey ? 'shift-enter' : event.repeat ? 'repeat-key' : 'event-prevented'
        noteUserSend(event, reason, element)
        return
      }
      intercept(event)
    },
    true
  )

  document.addEventListener(
    'click',
    (event) => {
      const target = event.target
      if (!target || typeof target.closest !== 'function') return
      // Stop can share Send's classes. Record the trusted click before the send
      // interceptor can treat an existing native draft as another message.
      const stop = event.isTrusted ? findStopButton() : null
      if (stop && (target === stop || stop.contains(target))) {
        userStoppedAt = Date.now()
        return
      }
      const cancelDialog = event.isTrusted && typeof focusCancelDialogParts === 'function' ? focusCancelDialogParts() : null
      if (cancelDialog && (target === cancelDialog.dismissButton || cancelDialog.dismissButton.contains(target))) {
        if (userStoppedAt >= state.awaitingReplySince) userStoppedAt = 0
        return
      }
      if (!PAGE.sendButtonSelectors.some((selector) => target.closest(selector))) return
      // The edit box's 发送 shares the send button's classes; it resends that message, not the composer.
      if (handleNativeEditSend(event)) return
      intercept(event)
    },
    true
  )

  /* ------------------------------------------------------------------ *
   * Inbound: find the command in the assistant's reply
   * ------------------------------------------------------------------ */

  /**
   * Pull every balanced top-level `{...}` out of `text`.
   * Brace counting is string-aware so braces inside quoted values do not
   * throw it off.
   */
  const balancedObjects = (text, includeIncomplete = false) => {
    const found = []
    let start = -1
    let depth = 0
    let inString = false
    let escaped = false

    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') {
        inString = true
        continue
      }
      if (ch === '{') {
        if (depth === 0) start = i
        depth += 1
      } else if (ch === '}') {
        if (depth > 0) {
          depth -= 1
          if (depth === 0 && start >= 0) {
            found.push(text.slice(start, i + 1))
            start = -1
          }
        }
      }
    }
    if (includeIncomplete && start >= 0 && depth > 0) found.push(text.slice(start))
    return found
  }

  // Recognition of the top-level discriminator only. Keep the bytes (including duplicate
  // fields) intact for the later strict protocol validator; never use command JSON repair.
  const hasComputerDiscriminator = (raw) => {
    let depth = 0
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i]
      if (ch === '"') {
        const start = i++
        for (; i < raw.length; i++) {
          if (raw[i] === '\\') { i++; continue }
          if (raw[i] === '"') break
        }
        if (depth !== 1) continue
        let key
        try { key = JSON.parse(raw.slice(start, i + 1)) } catch (_) { continue }
        if (key !== 'type') continue
        const tail = raw.slice(i + 1)
        const value = /^\s*:\s*("(?:[^"\\]|\\.)*")/.exec(tail)
        if (value) {
          try { if (JSON.parse(value[1]) === 'computer') return true } catch (_) {}
        } else if (/^\s*:\s*"computer(?:\s|$)/.test(tail)) return true
      } else if (ch === '{' || ch === '[') depth++
      else if (ch === '}' || ch === ']') depth--
    }
    return false
  }
  const looksLikeComputerReply = (text) => looksLikeDsmlComputerCall(text) || balancedObjects(String(text || ''), true).some(hasComputerDiscriminator)
  const extractComputerRequest = (text) => {
    // DeepSeek sometimes leaks one pseudo tag block of prose before the request (seen on 2026-10-27:
    // <system>…</system>, once <bsystem>…</bsystem>). Only that single LEADING block is dropped; any
    // other text around the JSON still makes the request ambiguous.
    const cleaned = String(text || '').trim().replace(/^<(b?system)>[\s\S]*?<\/\1>/i, '').trim()
      .replace(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i, '$1').trim()
    // A malformed or incomplete native computer call must receive protocol feedback,
    // never settle as prose or fall through to a command nested inside its parameters.
    if (looksLikeDsmlComputerCall(cleaned)) return { outcome: 'invalid',
      issue: cleaned.length > 64_000 ? 'oversized-request' : 'invalid-json', rawJson: cleaned.slice(0, 64_000) }
    const objects = balancedObjects(cleaned, true)
    if (!objects.some(hasComputerDiscriminator)) return null
    if (cleaned.length > 64_000) return { outcome: 'invalid', issue: 'oversized-request', rawJson: cleaned.slice(0, 64_000) }
    if (objects.length !== 1 || objects[0] !== cleaned) return { outcome: 'invalid', issue: 'ambiguous-request', rawJson: cleaned }
    try {
      const value = JSON.parse(cleaned)
      return { outcome: value?.type === 'computer' ? 'candidate' : 'invalid',
        issue: value?.type === 'computer' ? null : 'ambiguous-request', rawJson: cleaned }
    } catch (_) { return { outcome: 'invalid', issue: 'invalid-json', rawJson: cleaned } }
  }

  const isComputerNewChatPath = path => typeof path === 'string' && new RegExp(PAGE.newChatPathPattern || '^/$').test(path)
  const computerWaitRebindable = (wait) => (isComputerNewChatPath(wait.path) || isComputerNewChatPath(wait.baseline?.path)) && wait.path !== location.pathname &&
    !!PAGE.conversationPathPattern && new RegExp(PAGE.conversationPathPattern).test(location.pathname)
  const computerWaitCurrent = (wait, allowReported = false) => {
    if (!wait || computerReplyWait !== wait || (wait.reported && !allowReported) || !state.enabled || !state.computerUseEnabled ||
      !wait.sourceSubmissionId || state.awaitingReplySince === 0 || state.pendingQuestion ||
      wait.pageEpoch !== computerPageEpoch ||
      wait.generation !== state.taskPromptGeneration) return false
    if (PAGE.focus?.composerModeChoice && sampleGeminiComputerMode() === 'task') return false
    // The first confirmed send creates the SPA conversation route. ChatGPT can pass through an interim
    // /c/<uuid> before the real one (2026-10-27 reply log), so a send from the new-chat page follows the
    // current conversation route until its request is reported; main still requires the task's own conversation.
    if (computerWaitRebindable(wait)) {
      if (wait.reported) return false
      wait.path = location.pathname; wait.bindCount = (wait.bindCount || 0) + 1
    }
    return wait.path === location.pathname
  }
  const computerTurnIsNew = (node, wait) => {
    if (!node?.isConnected || !isVisibleElement(node)) return false
    if (messageIdAttrs().length) {
      const id = messageIdOf(node)
      const baselineIds = PAGE.answerImages && id?.startsWith('image-turn:') ? wait.baseline.imageTurnIds : wait.baseline.ids
      if (!baselineIds?.size && !isComputerNewChatPath(wait.baseline.path)) return false
      // History rendered later lands above the newest turn; only the newest can be this send's reply.
      return !!id && !baselineIds?.has(id) && latestReplyNode(queryAllAssistant()) === node
    }
    // An empty virtual list in an existing conversation proves no history boundary.
    // Only a new chat's home route may start from an empty baseline.
    if (!wait.baseline.positions.size && !isComputerNewChatPath(wait.baseline.path)) return false
    const position = PAGE.fileTurnPositionAttr ? fileTurnPositionNode(node)?.getAttribute(PAGE.fileTurnPositionAttr) : null
    if (!position || wait.baseline.positions.has(position)) return false
    if (PAGE.computerPositionUserBoundary) {
      const user = fileUserTurns().filter(isVisibleElement).at(-1)
      const userPosition = fileUserTurnPosition(user)
      const previous = Math.max(wait.baseline.maxUserPosition ?? -1, wait.baseline.maxPosition ?? -1)
      if (userPosition === null || userPosition <= previous || !/^\d+$/.test(position) || Number(position) <= userPosition ||
          latestReplyNode(queryAllAssistant()) !== node || !(user.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) return false
    }
    return wait.baseline.maxPosition === null || (/^\d+$/.test(position) && Number(position) > wait.baseline.maxPosition)
  }
  /**
   * Why a computer-shaped reply was not this send's live reply, check by check, in the order
   * computerWaitCurrent and computerTurnIsNew apply them. Read-only: it never binds wait.path.
   * Flags, counts and path shapes (id segments replaced) only; no text or ids leave the page.
   */
  const computerPathShape = (path) => typeof path === 'string' ? path.replace(/[^/]{12,}/g, ':id').slice(0, 60) : null
  const computerLiveDiagnostics = (node, wait) => {
    const info = { waitPresent: !!wait, waitIsCurrent: !!wait && wait === computerReplyWait, locationPath: computerPathShape(location.pathname) }
    const fail = (failed) => ({ failed, ...info })
    if (!wait) return fail('no-wait')
    const bindable = computerWaitRebindable(wait)
    // Conversation ids already appear in the reply log; the rest of each path stays a shape.
    const conversationOf = path => String(path || '').split('/').find(segment =>
      /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16}|[A-Za-z0-9_-]{33})$/i.test(segment)) ?? null
    Object.assign(info, {
      waitConversationId: conversationOf(wait.path), locationConversationId: conversationOf(location.pathname), bindCount: wait.bindCount || 0,
      reported: wait.reported, enabled: state.enabled, computerUseEnabled: state.computerUseEnabled,
      sourceSubmission: !!wait.sourceSubmissionId, awaiting: state.awaitingReplySince !== 0, pendingQuestion: !!state.pendingQuestion,
      epochMatch: wait.pageEpoch === computerPageEpoch, waitGeneration: wait.generation, stateGeneration: state.taskPromptGeneration,
      waitPath: computerPathShape(wait.path), baselinePath: computerPathShape(wait.baseline?.path), pathBindable: bindable,
      pathMatch: wait.path === location.pathname || bindable
    })
    if (!info.waitIsCurrent) return fail('stale-wait')
    if (wait.reported) return fail('reported')
    if (!state.enabled) return fail('disabled')
    if (!state.computerUseEnabled) return fail('computer-off')
    if (!wait.sourceSubmissionId) return fail('no-source')
    if (!info.awaiting) return fail('not-awaiting')
    if (info.pendingQuestion) return fail('pending-question')
    if (!info.epochMatch) return fail('epoch')
    if (wait.generation !== state.taskPromptGeneration) return fail('generation')
    if (!info.pathMatch) return fail('path')
    const candidates = replyCandidatesOf(queryAllAssistant())
    Object.assign(info, {
      nodeConnected: !!node?.isConnected, nodeVisible: !!node && isVisibleElement(node),
      baselineIdCount: wait.baseline?.ids?.size ?? 0, baselinePositionCount: wait.baseline?.positions?.size ?? 0,
      replyCandidateCount: candidates.length, latestIsNode: candidates[candidates.length - 1] === node
    })
    if (!info.nodeConnected || !info.nodeVisible) return fail('node-hidden')
    if (messageIdAttrs().length) {
      const id = messageIdOf(node)
      Object.assign(info, { idPresent: !!id, idInBaseline: !!id && !!wait.baseline.ids?.has(id) })
      if (!wait.baseline.ids?.size && !isComputerNewChatPath(wait.baseline.path)) return fail('empty-baseline')
      if (!id) return fail('no-id')
      if (info.idInBaseline) return fail('id-in-baseline')
      if (!info.latestIsNode) return fail('not-latest')
      return fail('none')
    }
    const position = PAGE.fileTurnPositionAttr ? fileTurnPositionNode(node)?.getAttribute(PAGE.fileTurnPositionAttr) : null
    Object.assign(info, { positionPresent: !!position, positionInBaseline: !!position && wait.baseline.positions.has(position) })
    if (!wait.baseline.positions.size && !isComputerNewChatPath(wait.baseline.path)) return fail('empty-baseline')
    if (!position) return fail('no-position')
    if (info.positionInBaseline) return fail('position-in-baseline')
    return fail(computerTurnIsNew(node, wait) ? 'none' : 'position-not-after-baseline')
  }
  // Provenance is transport metadata only; command/read_files JSON and their execution rules stay unchanged.
  const legacyTaskSource = (node) => {
    const wait = computerReplyWait
    // A later render of a claimed terminal reply still belongs to that task. Dropping
    // provenance here would bypass its busy/delivery gate as an ordinary command.
    if (PAGE.computerUseRequests !== true || !computerWaitCurrent(wait, true) || !computerTurnIsNew(node, wait)) return {}
    wait.reported = true
    return { sourceSubmissionId: wait.sourceSubmissionId, taskPromptGeneration: wait.generation, pagePath: wait.path,
      computerPageEpoch: wait.pageEpoch }
  }
  const checkComputerRequest = (node, messageId) => {
    if (PAGE.computerUseRequests !== true) return false
    const input = readComputerText(node)
    const request = extractComputerRequest(input)
    if (!request && !looksLikeComputerReply(readReplyText(node))) return false
    // Claim computer-shaped replies before the lenient command/read_files/questions branches.
    // Quotes/examples can be ignored, but can never become a Shell request.
    const wait = computerReplyWait
    if (!request || !computerWaitCurrent(wait) || !computerTurnIsNew(node, wait)) {
      noteScan(messageId, !request ? 'computer-quoted-content' : 'computer-not-live',
        request ? { computerLive: computerLiveDiagnostics(node, wait) } : undefined)
      return true
    }
    if (findContinueButton(node)) { noteScan(messageId, 'computer-reply-cut-off'); return true }
    if (pendingComputerRecognition?.wait === wait && pendingComputerRecognition.text === input) return true
    const recognition = { wait, text: input, key: turnKeyOf(node) }
    pendingComputerRecognition = recognition
    setTimeout(() => {
      if (pendingComputerRecognition !== recognition || !computerWaitCurrent(wait)) return
      pendingComputerRecognition = null
      const latest = latestReplyNode(queryAllAssistant())
      if (!latest || !isAssistantTurn(latest) || !computerTurnIsNew(latest, wait) ||
        replyIsGenerating(latest) || findContinueButton(latest) ||
        turnKeyOf(latest) !== recognition.key || readComputerText(latest) !== input) { scheduleCheck(); return }
      wait.reported = true
      state.lastCommandMessageId = turnKeyOf(latest)
      lastLiveComputer = { messageId: `computer:${userSubmissionScope}:${wait.serial}`, since: state.awaitingReplySince }
      state.replyActionDetected = true
      const checked = window.__computerUseProtocol?.check(request.rawJson, computerProtocolContext.definitions)
      const protocolCode = !checked ? 'invalid_envelope' : !checked.ok ? checked.error.code
        : computerProtocolContext.stepToken && checked.stepToken !== computerProtocolContext.stepToken ? 'stale_step_token' : null
      report({ event: 'computer-request', messageId: `computer:${userSubmissionScope}:${wait.serial}`,
        sourceSubmissionId: wait.sourceSubmissionId, taskPromptGeneration: wait.generation,
        pagePath: wait.path, rawJson: request.rawJson, computerOutcome: request.outcome, computerIssue: request.issue,
        computerPageEpoch: wait.pageEpoch,
        computerProtocolCode: protocolCode, live: true })
    }, 250)
    return true
  }

  /**
   * The system prompt advertises a valid JSON schema, but models sometimes copy old
   * habits or add a trailing comma, so repair the obvious variants before giving up.
   */
  const repairJson = (text) =>
    text
      // "key","value"  ->  "key":"value"
      .replace(/"([A-Za-z0-9_]+)"\s*,\s*("(?:[^"\\]|\\.)*")\s*([,}])/g, '"$1":$2$3')
      // trailing comma before } or ]
      .replace(/,\s*([}\]])/g, '$1')

  /**
   * Read a `"key": "value"` pair out of text that may not be valid JSON.
   *
   * The value ends at the first quote followed by `,` or `}` — that is what
   * separates the real terminator from the unescaped quotes the model leaves
   * inside a cmd command, which is full of them: `for /f "tokens=1"`,
   * `if not "%a"==""`, `cmd /c "..."`.
   *
   * A backslash only counts as an escape when a legal JSON escape follows it, so
   * an unescaped Windows path such as `C:\Users` survives intact.
   */
  const readJsonishString = (text, key) => {
    const match = new RegExp(`"${key}"\\s*:\\s*"`).exec(text)
    if (!match) return null

    let value = ''
    let i = match.index + match[0].length

    while (i < text.length) {
      const ch = text[i]

      if (ch === '\\' && i + 1 < text.length) {
        const next = text[i + 1]
        if (next === '"' || next === '\\' || next === '/') {
          value += next
          i += 2
          continue
        }
        if (next === 'n') {
          value += '\n'
          i += 2
          continue
        }
        if (next === 'r') {
          value += '\r'
          i += 2
          continue
        }
        if (next === 't') {
          value += '\t'
          i += 2
          continue
        }
        // Not a JSON escape — keep the backslash (a Windows path, most likely).
        value += '\\'
        i += 1
        continue
      }

      if (ch === '"') {
        if (/^\s*[,}]/.test(text.slice(i + 1))) return value
        // An unescaped quote inside the value.
        value += '"'
        i += 1
        continue
      }

      value += ch
      i += 1
    }

    return null
  }

  /**
   * Last resort for a reply whose JSON cannot be parsed.
   *
   * Dropping the command silently is the worst outcome available: the terminal
   * shows nothing at all, so nothing distinguishes "the model forgot to escape
   * its quotes" from "the model had nothing to say". It then looks like the app
   * simply stopped working.
   */
  const normalizeTimeoutSeconds = (value, command) => {
    if (!String(command || '').trim()) return 0
    const seconds = Number(value)
    if (!Number.isFinite(seconds)) return 120
    return Math.min(Math.max(Math.floor(seconds), 1), 1800)
  }

  const hasBackgroundField = (candidate) => [...candidate.matchAll(/"(?:[^"\\]|\\.)*"\s*:/g)].some(match => {
    try { return JSON.parse(match[0].slice(0, match[0].lastIndexOf(':')).trim()) === 'background' }
    catch { return false }
  })
  const lenientCommand = (candidate) => {
    if (hasBackgroundField(candidate)) return null
    const paths = escapeLiteralWindowsPaths(candidate)
    if (paths.ambiguous) return null
    candidate = paths.repaired
    const command = readJsonishString(candidate, 'command')
    if (command === null || invalidCommandControls(command)) return null
    const description = readJsonishString(candidate, 'description')
    const hasTerminalKey = /"terminal"\s*:/.test(candidate)
    const rawTerminal = readJsonishString(candidate, 'terminal')
    if (hasTerminalKey && (rawTerminal === null || !rawTerminal.trim() || rawTerminal.trim().length > 32 || /[\u0000-\u001f]/.test(rawTerminal))) return null
    const terminalId = rawTerminal ? rawTerminal.trim() : undefined
    const timeoutMatch = candidate.match(/"timeout_seconds"\s*:\s*(\d+)/)
    return {
      command: command.trim(),
      ...(terminalId ? { terminalId } : {}),
      description: (description ?? '').trim(),
      timeoutSeconds: normalizeTimeoutSeconds(timeoutMatch?.[1], command),
      rawJson: JSON.stringify({ ...(terminalId ? { terminal: terminalId } : {}), command: command.trim(), description: (description ?? '').trim(), timeout_seconds: normalizeTimeoutSeconds(timeoutMatch?.[1], command) })
    }
  }

  let commandParseIssue = null
  const commandIssue = (code, field = '', offset = 0) => {
    commandParseIssue = { parseErrorCode: code, parseErrorField: field, parseErrorOffset: offset }
    return null
  }

  // Tokenize the envelope before decoding values. Regex field extraction cannot
  // distinguish a top-level flag from the word "background" inside shell text.
  const commandEnvelope = (candidate) => {
    let i = 0
    const fields = new Map()
    const space = () => { while (/\s/.test(candidate[i] || '') && i < candidate.length) i++ }
    const string = () => {
      const start = i++
      while (i < candidate.length) {
        const ch = candidate[i++]
        if (ch === '\\') { i++; continue }
        if (ch === '"') return candidate.slice(start, i)
      }
      throw new Error('invalid-json')
    }
    try {
      space()
      if (candidate[i++] !== '{') return null
      space()
      while (candidate[i] !== '}') {
        if (candidate[i] !== '"') throw new Error('invalid-json')
        const key = JSON.parse(string())
        if (fields.has(key)) return commandIssue('duplicate-field', key, i)
        space()
        if (candidate[i++] !== ':') throw new Error('invalid-json')
        space()
        const start = i
        if (candidate[i] === '"') string()
        else {
          let depth = 0
          while (i < candidate.length) {
            const ch = candidate[i]
            if (ch === '"') { string(); continue }
            if (depth === 0 && (ch === ',' || ch === '}')) break
            if (ch === '{' || ch === '[') depth++
            if (ch === '}' || ch === ']') depth--
            if (depth < 0) throw new Error('invalid-json')
            i++
          }
        }
        fields.set(key, { raw: candidate.slice(start, i).trim(), offset: start })
        space()
        if (candidate[i] !== ',') break
        i++
        space()
        // A trailing envelope comma is harmless; never alter string contents.
        if (candidate[i] === '}') break
      }
      if (candidate[i++] !== '}') throw new Error('invalid-json')
      space()
      if (i !== candidate.length) throw new Error('invalid-json')
      return fields
    } catch { return commandIssue('invalid-json', '', i) }
  }

  // Narrow recovery: an entire single-quoted Windows absolute path in a shell
  // command, with consistently literal separators. Mixed escaping or unknown
  // boundaries stay invalid. Decode JSON elsewhere normally (including \n).
  const invalidJsonEscape = (text) => {
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== '\\') continue
      const next = text[++i]
      if ('"\\/bfnrt'.includes(next ?? '\u0000')) continue
      if (next === 'u' && /^[\da-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) { i += 4; continue }
      return true
    }
    return false
  }
  const invalidCommandControls = (command) => /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(command) ||
    [...command.matchAll(/'(?:[A-Za-z]:|\\\\)[^']*'/g)].some(match => /[\u0000-\u001f]/.test(match[0]))
  const escapeLiteralWindowsPaths = (raw) => {
    let changed = false
    let ambiguous = false
    const repaired = raw.replace(/'(?:[A-Za-z]:\\|\\\\)[^'"\r\n]*'/g, (path, offset) => {
      if (raw[offset - 1] === "'" || raw[offset + path.length] === "'") {
        ambiguous ||= invalidJsonEscape(path)
        return path
      }
      const body = path.slice(1, -1)
      const separators = body.startsWith('\\\\') ? body.slice(2) : body
      if (!invalidJsonEscape(body)) return path
      if (/\\{2,}/.test(separators)) { ambiguous = true; return path }
      changed = true
      return path.replace(/\\/g, '\\\\')
    })
    return { repaired, changed, ambiguous }
  }
  const recoverWindowsString = (raw) => {
    const { repaired, changed, ambiguous } = escapeLiteralWindowsPaths(raw)
    if (!changed || ambiguous) return null
    try { return JSON.parse(repaired) } catch { return null }
  }

  const toCommand = (candidate) => {
    const fields = commandEnvelope(candidate)
    if (!fields) {
      // Keep the historical foreground quote fallback, but never use it for a
      // flag-bearing or duplicate-field envelope whose execution mode is unclear.
      if (commandParseIssue?.parseErrorCode === 'duplicate-field' || hasBackgroundField(candidate)) return null
      const legacy = lenientCommand(candidate)
      if (legacy) commandParseIssue = null
      return legacy
    }
    const parsed = Object.create(null)
    let repaired = false
    for (const [key, field] of fields) {
      try { parsed[key] = JSON.parse(field.raw) }
      catch {
        const value = key === 'command' ? recoverWindowsString(field.raw) : null
        if (value === null) return commandIssue('invalid-json', key, field.offset)
        parsed[key] = value
        repaired = true
      }
    }
    if (typeof parsed.command !== 'string') return commandIssue('invalid-command', 'command')
    if ('terminal' in parsed && (typeof parsed.terminal !== 'string' || !parsed.terminal.trim() || parsed.terminal.trim().length > 32 || /[\u0000-\u001f]/.test(parsed.terminal))) return commandIssue('invalid-terminal', 'terminal')
    const terminalId = typeof parsed.terminal === 'string' ? parsed.terminal.trim() : undefined
    if ('background' in parsed && typeof parsed.background !== 'boolean') return commandIssue('invalid-background', 'background')
    if (parsed.background === true && !parsed.command.trim()) return commandIssue('invalid-command', 'command')
    if (('background_kind' in parsed || 'readiness' in parsed) && (parsed.background !== true ||
      !['job', 'service'].includes(parsed.background_kind) ||
      ('readiness' in parsed && (parsed.background_kind !== 'service' || !parsed.readiness || typeof parsed.readiness !== 'object' || Array.isArray(parsed.readiness))))) return commandIssue('invalid-background', 'background_kind')
    if (invalidCommandControls(parsed.command)) return commandIssue('invalid-command', 'command')
    commandParseIssue = null
    return {
      command: parsed.command.trim(),
      ...(terminalId ? { terminalId } : {}),
      ...(parsed.background === true ? { background: true } : {}),
      ...(parsed.background_kind ? { backgroundOptions: { kind: parsed.background_kind, ...(parsed.readiness ? { readiness: parsed.readiness } : {}) } } : {}),
      description: typeof parsed.description === 'string' ? parsed.description.trim() : '',
      timeoutSeconds: normalizeTimeoutSeconds(parsed.timeout_seconds, parsed.command),
      rawJson: JSON.stringify(parsed),
      ...(repaired ? { parseRepair: 'windows-path' } : {})
    }
  }

  /** Only the last command-shaped request may run; an invalid one never replays an older one. */
  const extractCommand = (rawText) => {
    commandParseIssue = null
    const text = String(rawText || '')
    if (!text) return null

    // Drop markdown code fences but keep their contents.
    const cleaned = text.replace(/^\s*```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/, '$1')
    const candidates = balancedObjects(cleaned, true)

    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      if (!/"command"\s*:/.test(candidates[i])) {
        if (hasBackgroundField(candidates[i]) || /"command"\s*$/.test(candidates[i])) return commandIssue('invalid-json')
        continue
      }
      // A malformed last request must not replay an earlier request in this answer.
      return toCommand(candidates[i])
    }

    /*
     * Some PowerShell replies contain a valid command value but put raw `"` characters
     * inside the outer JSON string, for example `$q + '"type"'`. `balancedObjects()` is
     * intentionally JSON-aware, so those quotes make it stop tracking the outer object
     * before `toCommand()` gets a candidate. The command field reader already handles this
     * common model mistake safely; give it the last command-shaped object as a fallback.
     */
    const starts = [...cleaned.matchAll(/\{\s*(?:"(?:terminal|description|timeout_seconds)"\s*:\s*(?:"(?:\\.|[^"\\])*"|\d+)\s*,\s*)*"command"\s*:/g)].map((match) => match.index ?? -1).filter((index) => index >= 0)
    for (let i = starts.length - 1; i >= 0; i -= 1) {
      if (hasBackgroundField(cleaned.slice(starts[i]))) return commandIssue('invalid-json')
      const parsed = lenientCommand(cleaned.slice(starts[i]))
      if (parsed) { commandParseIssue = null; return parsed }
    }
    return null
  }

  // Different page instances must not reuse a pending recovery token after reload.
  let commandFailureSerial = Math.floor(Math.random() * 0x100000000) * 100000
  let pendingCommandFailure = null
  let failedCommandReply = null
  const reportCommandParseFailure = (node, messageId, input) => {
    if (state.lastUnparsedMessageId === messageId) return
    state.lastUnparsedMessageId = messageId
    const live = state.enabled && state.awaitingReplySince !== 0 && !state.replyActionDetected
    const attempts = balancedObjects(input.text)
    const issue = input.issue || commandParseIssue || { parseErrorCode: 'invalid-json', parseErrorField: '', parseErrorOffset: 0 }
    const failure = { messageId, token: ++commandFailureSerial, generation: state.taskPromptGeneration,
      path: location.pathname, ...issue, status: state.commandRecoveryUsed ? 'failed' : 'pending' }
    if (live) {
      state.failedCommand = failure
      failedCommandReply = { failure, node, since: state.awaitingReplySince,
        position: PAGE.fileTurnPositionAttr ? node.getAttribute(PAGE.fileTurnPositionAttr) : null }
      // The model has finished this reply. It is no longer generating a command.
      setReplyWaiting(0, 'command-format-error', messageId)
    } else if (issue.reason === 'invalid-question' && state.awaitingReplySince !== 0 && !state.replyActionDetected) {
      // Live clarification still runs with terminal mode off; release the waiting state
      // so an unusable question does not stay stuck as "working".
      setReplyWaiting(0, 'command-format-error', messageId)
    }
    report({ event: 'parse-failed', messageId, live, ...issue, commandSource: input.source,
      parseFailureToken: failure.token, recoveryStatus: failure.status,
      text: input.text.slice(0, 20000), textLength: input.text.length, objectCount: attempts.length,
      lastObject: attempts.at(-1)?.slice(0, 1200) ?? null })
  }

  const commandParseFailed = (node, messageId, input) => {
    if (state.lastUnparsedMessageId === messageId) return
    if (pendingCommandFailure?.messageId === messageId && pendingCommandFailure.input.text === input.text &&
        pendingCommandFailure.input.source === input.source && pendingCommandFailure.path === location.pathname &&
        pendingCommandFailure.generation === state.taskPromptGeneration && pendingCommandFailure.since === state.awaitingReplySince &&
        pendingCommandFailure.enabled === state.enabled && pendingCommandFailure.actionDetected === state.replyActionDetected) return
    // A missing stop control during a streaming pause is not proof that the JSON
    // is complete. Confirm the same bytes again before spending the recovery budget.
    const pending = { messageId, path: location.pathname, generation: state.taskPromptGeneration,
      since: state.awaitingReplySince, enabled: state.enabled, actionDetected: state.replyActionDetected,
      input: { ...input, issue: { ...(input.issue || commandParseIssue || { parseErrorCode: 'invalid-json' }) } } }
    pendingCommandFailure = pending
    setTimeout(() => {
      if (pendingCommandFailure !== pending) return
      pendingCommandFailure = null
      if (pending.path !== location.pathname || pending.generation !== state.taskPromptGeneration ||
          pending.since !== state.awaitingReplySince || pending.enabled !== state.enabled ||
          pending.actionDetected !== state.replyActionDetected) return
      const latest = latestReplyNode(queryAllAssistant())
      if (!latest || !latest.isConnected || !isAssistantTurn(latest)) return
      const current = input.issue?.reason === 'invalid-read-files' || input.issue?.reason === 'invalid-question'
        ? { text: readReplyText(latest), source: 'rendered' }
        : readCommandText(latest)
      if (replyIsGenerating(latest) || turnKeyOf(latest) !== messageId ||
          current.text !== input.text || current.source !== input.source) {
        scheduleCheck()
        return
      }
      reportCommandParseFailure(latest, messageId, pending.input)
    }, 1000)
  }

  const restoreFailedCommandWait = (node, messageId) => {
    const reply = failedCommandReply
    const failure = state.failedCommand
    if (state.awaitingReplySince !== 0 || !state.enabled || !state.taskActive || state.replyActionDetected ||
        !reply || failure !== reply.failure || failure.sending || ['sent', 'uncertain'].includes(failure.status) ||
        failure.path !== location.pathname || failure.generation !== state.taskPromptGeneration) return
    const position = PAGE.fileTurnPositionAttr ? node.getAttribute(PAGE.fileTurnPositionAttr) : null
    // DeepSeek hashes the growing text. Keep ownership by row only within this
    // exact failed reply; history, a new task or another row cannot resume it.
    if (reply.node !== node && (!position || position !== reply.position)) return
    setReplyWaiting(reply.since, 'command-format-resolved', messageId)
    failedCommandReply = null
  }

  const looksLikeReadFilesReply = (text) => /"type"\s*:\s*"read_files"/.test(String(text || ''))
  const readFilesRequestOf = (request) => {
    if (!request || request.type !== 'read_files' || 'command' in request || 'questions' in request || 'paths' in request) return null
    if (!Array.isArray(request.files) || request.files.length < 1 || request.files.length > 3) return null
    if (typeof request.description !== 'string' || !request.description.trim() || request.description.length > 2000) return null
    const files = []
    for (const item of request.files) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      if (typeof item.path !== 'string' || !item.path.trim() || item.path.length > 4096 || /[\u0000-\u001f]/.test(item.path)) return null
      // The transport always uploads the whole file; older range and encoding options are discarded.
      files.push({ path: item.path.trim() })
    }
    const rawTerminal = 'terminal' in request ? request.terminal : request.terminalId
    if (rawTerminal !== undefined && (typeof rawTerminal !== 'string' || !rawTerminal.trim() || rawTerminal.trim().length > 32 || /[\u0000-\u001f]/.test(rawTerminal))) return null
    const terminalId = typeof rawTerminal === 'string' ? rawTerminal.trim() : undefined
    return { files, description: request.description.trim(), ...(terminalId ? { terminalId } : {}) }
  }
  const extractReadFiles = (text) => {
    const candidates = balancedObjects(String(text || '').replace(/```[a-zA-Z0-9_-]*/g, '\n'))
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      let request
      try { request = JSON.parse(candidates[i]) } catch (_) { continue }
      if (!request || request.type !== 'read_files' || 'command' in request || 'questions' in request) continue
      return readFilesRequestOf(request)
    }
    return null
  }

  // Questions have their own discriminator. Never send a question-shaped object
  // through the lenient command parser, even if it also contains a command field.
  const looksLikeQuestionReply = (text) => /"type"\s*:\s*"questions?"/.test(String(text || ''))
  // Options are strings, but models also write {"label","description"}; both become one line.
  const questionOption = (option) => {
    if (typeof option === 'string') return option.trim()
    if (!option || typeof option !== 'object' || typeof option.label !== 'string') return ''
    const label = option.label.trim()
    const description = typeof option.description === 'string' ? option.description.trim() : ''
    const text = label && description ? `${label}：${description}` : label
    return text.length > 300 ? `${text.slice(0, 299)}…` : text
  }
  /** A parsed question/questions object as dialog pages, or null when any part is unusable. */
  const questionPages = (parsed) => {
    if (!parsed || (parsed.type !== 'question' && parsed.type !== 'questions') || 'command' in parsed) return null
    const items = parsed.type === 'questions'
      ? parsed.questions
      : [{ question: parsed.question, placeholder: parsed.placeholder, options: parsed.options }]
    if (!Array.isArray(items) || items.length < 1 || items.length > 20) return null
    const questions = []
    for (const item of items) {
      if (typeof item === 'string') {
        const text = item.trim()
        if (!text || text.length > 16000) return null
        questions.push({ question: text, placeholder: '', options: [] })
        continue
      }
      if (!item || typeof item !== 'object') return null
      if (typeof item.question !== 'string' || !item.question.trim() || item.question.length > 16000) return null
      if (item.placeholder !== undefined && (typeof item.placeholder !== 'string' || item.placeholder.length > 1000)) return null
      if (item.options !== undefined && (!Array.isArray(item.options) || item.options.length > 8)) return null
      const options = (item.options || []).map(questionOption)
      if (options.some((option) => !option || option.length > 300)) return null
      questions.push({ question: item.question.trim(), placeholder: (item.placeholder || '').trim(), options })
    }
    return { questions }
  }
  const extractQuestion = (rawText) => {
    // The string-aware scanner ignores outer fences while preserving Markdown
    // fences inside question values. Replacing them before JSON.parse corrupts
    // the string and prevents a multiline command from reaching the dialog.
    const candidates = balancedObjects(String(rawText || ''))
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      for (const attempt of [candidates[i], repairJson(candidates[i])]) {
        let parsed
        try {
          parsed = JSON.parse(attempt)
        } catch (_) {
          continue
        }
        if (!parsed || (parsed.type !== 'question' && parsed.type !== 'questions')) continue
        const question = questionPages(parsed)
        // The model's own JSON is kept so 重新执行指令 can show and replay exactly what it sent.
        return question ? { ...question, rawJson: attempt } : null
      }
    }
    return null
  }

  /**
   * A command-shaped reply must never fall through to the clean transcript. DeepSeek can
   * render the command before its final streamed text is stable, and its rendered turn key
   * may then differ from the key reported with the command event. The content marker is the
   * reliable safety net in that case; the main process also applies the same guard at insert
   * time for pages that report an assistant turn through another path.
   */
  const looksLikeScheduledReply = (text) => /"type"\s*:\s*"scheduled_task"/.test(String(text || ''))
  const looksLikeMailReply = (text) => /"type"\s*:\s*"send_email"/.test(String(text || ''))
  const looksLikeToolPromptReadReply = (text) => /"type"\s*:\s*"read_tool_prompt"/.test(String(text || ''))
  const looksLikeProjectRulesReply = (text) => /"type"\s*:\s*"(?:rules_list|rules_read|rules_save)"/.test(String(text || ''))
  const looksLikeStandaloneProjectRulesReply = (text) => /^\s*(?:(?:\x60{3}|~{3})(?:json)?\s*)?\{\s*"type"\s*:\s*"(?:rules_list|rules_read|rules_save)"/.test(String(text || ''))
  const looksLikeReviewReply = (text) => /^\s*(?:\x60{3}(?:json)?\s*)?\{/.test(text) &&
    /"type"\s*:\s*"(?:review_tools|review_report|repair_patch|rules_list|rules_read|rules_save)"/.test(text) &&
    /"turn"\s*:\s*"W2T_(?:REVIEW|RULES)_[a-f0-9]{32}"/.test(text)
  const looksLikeCommandReply = (text) => /\{\s*["']command["']\s*:\s*["']/s.test(String(text || '')) || looksLikeReadFilesReply(text) || looksLikeScheduledReply(text) || looksLikeMailReply(text) || looksLikeToolPromptReadReply(text)
  const isNonCommandProtocolReply = (text, node = null) =>
    looksLikeReadFilesReply(text) ||
    looksLikeScheduledReply(text) ||
    looksLikeMailReply(text) ||
    looksLikeToolPromptReadReply(text) ||
    looksLikeQuestionReply(text) ||
    looksLikeComputerReply(text) ||
    looksLikeReviewReply(text) ||
    looksLikeStandaloneProjectRulesReply(text) ||
    (node ? dsmlInProse(text, node) : looksLikeDsmlToolCall(text))

  // Return top-level balanced `{...}` spans outside fenced code blocks and `>` blockquotes.
  const topLevelObjectSpans = (text) => {
    const spans = []
    let i = 0
    let activeFence = null
    let lineStart = true
    while (i < text.length) {
      if (lineStart) {
        const lineEnd = text.indexOf('\n', i)
        const slice = lineEnd === -1 ? text.slice(i) : text.slice(i, lineEnd)
        const fenceMatch = slice.match(/^[ \t]{0,3}(`{3,}|~{3,})([^\r\n]*)$/)
        if (fenceMatch) {
          const marker = fenceMatch[1]
          if (!activeFence) {
            activeFence = { ch: marker[0], len: marker.length }
          } else if (marker[0] === activeFence.ch && marker.length >= activeFence.len && !fenceMatch[2].trim()) {
            activeFence = null
          }
          i = lineEnd === -1 ? text.length : lineEnd + 1
          lineStart = true
          continue
        }
        if (activeFence || /^[ \t]*>/.test(slice)) {
          i = lineEnd === -1 ? text.length : lineEnd + 1
          lineStart = true
          continue
        }
        lineStart = false
      }
      const ch = text[i]
      if (ch === '\n') {
        lineStart = true
        i += 1
        continue
      }
      if (ch === '{') {
        let depth = 0
        let inString = false
        let escaped = false
        let j = i
        while (j < text.length) {
          const c = text[j]
          if (inString) {
            if (escaped) escaped = false
            else if (c === '\\') escaped = true
            else if (c === '"') inString = false
          } else if (c === '"') {
            inString = true
          } else if (c === '{') {
            depth += 1
          } else if (c === '}') {
            depth -= 1
            if (depth === 0) {
              spans.push({ start: i, end: j + 1, text: text.slice(i, j + 1) })
              i = j + 1
              break
            }
          }
          j += 1
        }
        if (depth !== 0) break
        continue
      }
      i += 1
    }
    return spans
  }

  // Strip the trailing executable command JSON block from a mixed prose+command Markdown reply.
  // Returns '' if there is no remaining prose or if anything command-shaped remains afterwards.
  const stripCommandMarkdown = (markdown, parsedCommand = null) => {
    const raw = String(markdown || '')
    const originalTrimmed = raw.trim()
    if (!originalTrimmed || isNonCommandProtocolReply(raw)) return ''
    const savedIssue = commandParseIssue
    const safeExtract = (candidate) => {
      try { return extractCommand(candidate) } finally { commandParseIssue = savedIssue }
    }
    const matchesTarget = (cmd) => !!cmd && (!parsedCommand || cmd.command === parsedCommand.command)

    const lines = raw.split(/\r?\n/)
    const blocks = []
    let fence = null
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx]
      const fenceMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})([^\r\n]*)$/)
      if (fenceMatch) {
        const marker = fenceMatch[1]
        if (!fence) {
          fence = { start: idx, ch: marker[0], len: marker.length, lang: fenceMatch[2].trim().toLowerCase() }
        } else if (marker[0] === fence.ch && marker.length >= fence.len && !fenceMatch[2].trim()) {
          blocks.push({ ...fence, end: idx })
          fence = null
        }
      }
    }

    let stripped = null
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const block = blocks[i]
      if (block.lang && block.lang !== 'json' && block.lang !== 'jsonc') continue
      const body = lines.slice(block.start + 1, block.end).join('\n').trim()
      if (!body.startsWith('{') || !body.endsWith('}')) continue
      const cmd = safeExtract(body)
      if (!matchesTarget(cmd)) continue
      let removeStart = block.start
      let prev = removeStart - 1
      while (prev >= 0 && !lines[prev].trim()) prev -= 1
      if (prev >= 0 && /^[ \t]*JSON[ \t]*$/i.test(lines[prev])) removeStart = prev
      const nextLines = [...lines.slice(0, removeStart), ...lines.slice(block.end + 1)]
      stripped = nextLines.join('\n')
      break
    }

    if (stripped === null) {
      const spans = topLevelObjectSpans(raw)
      for (let i = spans.length - 1; i >= 0; i -= 1) {
        const span = spans[i]
        if (!/"command"\s*:/.test(span.text)) continue
        const cmd = safeExtract(span.text)
        if (!matchesTarget(cmd)) continue
        stripped = raw.slice(0, span.start) + raw.slice(span.end)
        break
      }
    }

    if (stripped === null) return ''
    const cleaned = stripped.replace(/\n{3,}/g, '\n\n').trim()
    if (!cleaned || cleaned === originalTrimmed) return ''
    if (isNonCommandProtocolReply(cleaned) || looksLikeCommandReply(cleaned) || safeExtract(cleaned)) return ''
    return cleaned
  }

  // Reading a tool definition has no side effect, so a request inside a short explanation is
  // still honoured. Malformed requests go to main, which answers with the expected format.
  const checkToolPromptRead = (messageId, text) => {
    if (!looksLikeToolPromptReadReply(text)) return false
    if (!state.enabled || state.awaitingReplySince === 0 || !mailSourceSubmissionId) {
      state.lastCommandMessageId = messageId
      return true
    }
    const candidates = balancedObjects(String(text)).filter((raw) => {
      try { return JSON.parse(raw)?.type === 'read_tool_prompt' } catch (_) { return false }
    })
    const rawJson = candidates.length === 1 && candidates[0].length <= 4000 ? candidates[0] : '{"type":"read_tool_prompt","invalid":true}'
    state.lastCommandMessageId = messageId
    state.replyActionDetected = true
    setReplyWaiting(0, 'tool-prompt-read-detected', messageId)
    report({ event: 'tool-prompt-read', messageId, rawJson, live: true,
      sourceSubmissionId: mailSourceSubmissionId, taskPromptGeneration: state.taskPromptGeneration,
      pagePath: location.pathname, computerPageEpoch })
    return true
  }

  // Keep the code's textContent intact: innerText includes code-card controls and
  // can alter JSON escapes. Only measured code chrome and interactive controls are
  // omitted; prose and quotations still reach the strict envelope check below.
  const readMailNotificationText = (node) => {
    const roots = replySectionsOf(node)
    const visit = element => {
      if (!element) return ''
      if (element.nodeType === 3) return element.nodeValue || ''
      if (element.nodeType !== 1) return ''
      const viewer = geminiViewerCodeBlockOf(element)
      if (viewer) return '\n' + viewer.text + '\n'
      if (element.tagName === 'PRE') return '\n' + String((element.querySelector('code') || element).textContent || '') + '\n'
      if (element.matches('script, style, button, [role="button"], svg')) return ''
      // DeepSeek also renders bare span/div labels, without button semantics.
      if (element.matches('.md-code-block-banner') && element.parentElement?.querySelector('pre')) return ''
      const content = [...element.childNodes].map(visit).join('')
      if (element.matches('blockquote, q, cite')) return '\n> ' + content + '\n'
      return element.matches('p, div, section, article, li, br') ? '\n' + content + '\n' : content
    }
    return normalizeDsmlToolCalls(roots.map(root => visit(root).trim()).filter(Boolean).join('\n\n'))
  }

  const checkProjectNotesRead = (node, messageId, text, settled = false) => {
    if (!state.enabled || !state.promptInjectionEnabled || !state.awaitingReplySince || !mailSourceSubmissionId ||
      !/"type"\s*:\s*"read_project_notes"/.test(text)) return false

    const roots = replySectionsOf(node)
    let input = readMailNotificationText(node).replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1').trim()
    const gemini = PAGE.focus?.modelSettings?.kind === 'gemini'
    // Code cards (e.g. Gemini and ChatGPT) render a separate JSON label above <pre>.
    // Only discard it when the entire remaining answer is exactly one visible, unquoted code block.
    const rawBlocks = roots.flatMap(root => [...(root?.querySelectorAll?.('pre') || [])])
    const seenViewerBlocks = new Set()
    const blocks = []
    for (const item of rawBlocks) {
      const host = gemini ? item.closest?.('code-block') : null
      const viewer = host ? geminiViewerCodeBlockOf(host) : null
      if (viewer) {
        if (seenViewerBlocks.has(host)) continue
        seenViewerBlocks.add(host)
        blocks.push({ block: viewer.pre, visible: isVisibleElement(host), quoted: !!host.closest('blockquote, q, cite, .sr-only') })
      } else {
        blocks.push({ block: item, visible: isVisibleElement(item) || aiStudioCollapsedProtocolCodeOf(item) !== null, quoted: !!item.closest('blockquote, q, cite, .sr-only') })
      }
    }
    if (blocks.length) {
      const entry = blocks[0]
      if (blocks.length !== 1 || !entry.visible || entry.quoted) return false
      const code = (entry.block.querySelector('code') || entry.block).textContent.trim()
      if (input !== code && input.replace(/^json\s+/i, '') !== code) {
        // Models sometimes emit brief narration before the JSON card.
        // Only accept a single visible, unquoted trailing card matching the active version.
        let request = null
        if (state.projectNotesVersion && code && input.endsWith(code)) {
          try { request = JSON.parse(code) } catch (_) { request = null }
        }
        const validTrailing = request && typeof request === 'object' && !Array.isArray(request) &&
          request.type === 'read_project_notes' &&
          request.version === state.projectNotesVersion &&
          (request.turn === undefined || (typeof request.turn === 'string' && /^W2T_RULES_[a-f0-9]{32}$/.test(request.turn))) &&
          Object.keys(request).every(key => key === 'type' || key === 'version' || key === 'turn')
        if (!validTrailing) return false
      }
      input = code
    }

    let invalid = false
    try {
      if (JSON.parse(input)?.type !== 'read_project_notes') return false
    } catch (_) {
      // Do not promote explanations or quoted examples to tool calls.
      if ((!gemini && blocks.length !== 1) || !/^\{\s*"type"\s*:\s*"read_project_notes"/.test(input)) return false
      // A briefly idle stream can still append the closing brace. Reuse the final
      // answer check so a changed reply is scanned again before stopping the task.
      if (!settled) {
        settleAssistantReply(messageId, text, latest => checkProjectNotesRead(latest, messageId, text, true))
        return true
      }
      invalid = true
      state.taskActive = false
    }
    state.lastCommandMessageId = messageId
    state.replyActionDetected = true
    setReplyWaiting(0, invalid ? 'invalid-project-notes' : 'project-notes-read', messageId)
    report({ event: 'project-notes-read', messageId, rawJson: input.length <= 4000 ? input : invalid ? '' : '{}', live: true,
      sourceSubmissionId: mailSourceSubmissionId, taskPromptGeneration: state.taskPromptGeneration, pagePath: location.pathname, computerPageEpoch })
    return true
  }

  const checkProjectRulesRequest = (node, messageId, text, settled = false) => {
    if (!state.enabled || !state.promptInjectionEnabled || !state.awaitingReplySince || !mailSourceSubmissionId ||
      !looksLikeProjectRulesReply(text)) return false
    const input = readMailNotificationText(node)
    const candidates = balancedObjects(input).filter((raw) => {
      try { return ['rules_list', 'rules_read', 'rules_save'].includes(JSON.parse(raw)?.type) } catch (_) { return false }
    })
    let rawJson
    if (candidates.length === 1) {
      const outside = input.replace(candidates[0], '').replace(/(?:```|~~~)(?:json)?/gi, '')
        .replace(/^(?:json|Copy code|复制代码|复制)\s*$/gim, '').trim()
      // A schema example inside an explanation is not a live write request.
      if (outside) return false
      rawJson = candidates[0].length <= 250000 ? candidates[0] : '{"type":"rules_save","invalid":true}'
    } else if (candidates.length === 0 && /^\s*(?:(?:\x60{3}|~{3})(?:json)?\s*)?\{/.test(input) && looksLikeProjectRulesReply(input)) {
      if (!settled) {
        settleAssistantReply(messageId, text, latest => checkProjectRulesRequest(latest, messageId, text, true))
        return true
      }
      if (!looksLikeStandaloneProjectRulesReply(input)) return false
      rawJson = '{"type":"rules_save","invalid":true}'
    } else {
      return false
    }
    state.lastCommandMessageId = messageId
    state.replyActionDetected = true
    const invalid = rawJson === '{"type":"rules_save","invalid":true}'
    setReplyWaiting(0, invalid ? 'invalid-project-rules' : 'project-rules-request', messageId)
    report({
      event: 'project-rules-request', messageId, rawJson, live: true,
      sourceSubmissionId: mailSourceSubmissionId, taskPromptGeneration: state.taskPromptGeneration,
      pagePath: location.pathname, computerPageEpoch
    })
    return true
  }

  const checkMailNotification = (messageId, text, node) => {
    if (!looksLikeMailReply(text)) return false
    if (!state.enabled || state.awaitingReplySince === 0 || !mailSourceSubmissionId) {
      state.lastCommandMessageId = messageId
      return true
    }
    // The scanner already ignores outer Markdown fences. Replacing fences would
    // corrupt code snippets inside a JSON body. Malformed/mixed requests go to
    // main for a failure receipt and can never fall through to another tool.
    const input = node ? readMailNotificationText(node) : String(text)
    const candidates = balancedObjects(input)
    let rawJson = candidates.length === 1 ? candidates[0] : input
    if (candidates.length === 1) {
      const outside = input.replace(candidates[0], '').replace(/```(?:json)?/gi, '')
        .replace(/^(?:json|Copy code|复制代码|复制)\s*$/gim, '').trim()
      // A schema example inside a normal explanation is not a send instruction.
      if (outside) rawJson = '{"type":"send_email","invalid":true}'
    }
    if (rawJson.length > 125000) rawJson = '{"type":"send_email","invalid":true}'
    state.lastCommandMessageId = messageId
    state.replyActionDetected = true
    setReplyWaiting(0, 'mail-notification-detected', messageId)
    report({ event: 'mail-notification', messageId, rawJson, live: true,
      sourceSubmissionId: mailSourceSubmissionId, taskPromptGeneration: state.taskPromptGeneration,
      pagePath: location.pathname, computerPageEpoch })
    return true
  }

  // Refresh existing history after Markdown extraction improves. Claude's status title
  // can help match a previously saved answer when the whole-turn text hash changed.
  const reportedHistoryMarkdown = new Map()
  const syncRenderedAssistantHistory = () => {
    if (onDotSurface() || PAGE.dotChat) return
    const statusSelector = PAGE.assistantReplyStatusSelector
    if ((!PAGE.messageIdAttr && !statusSelector) || findStopButton()) return
    const nodes = queryAllAssistant()
    const latest = PAGE.answerImages ? latestReplyNode(nodes) : null
    for (const node of nodes) {
      if (!isAssistantTurn(node) || replyIsGenerating(node)) continue
      const status = statusSelector && node.querySelector(statusSelector)
      const replyStatusTitle = status && replyRootOf(node) !== node ? readDisclosureTitle(status, PAGE.focus?.thinkingDisclosure) : ''
      const messageId = messageIdOf(node) || (replyStatusTitle && turnKeyOf(node))
      if (!messageId) continue
      const imageReply = PAGE.answerImages && messageId.startsWith('image-turn:')
      if (imageReply && (node !== latest || state.awaitingReplySince || state.programmatic || !hasCurrentAnswerImage(node))) continue
      const rawText = readReplyMarkdown(node)
      if (!rawText) continue
      let text = rawText
      let commandProse = false
      if (looksLikeCommandReply(rawText)) {
        if (isNonCommandProtocolReply(rawText, node)) continue
        const stripped = stripCommandMarkdown(rawText)
        if (!stripped) continue
        text = stripped
        commandProse = true
      } else if (looksLikeQuestionReply(rawText) || looksLikeComputerReply(rawText) ||
        looksLikeReviewReply(rawText) || looksLikeStandaloneProjectRulesReply(rawText) ||
        looksLikeDsmlToolCall(rawText)) {
        continue
      }
      const cacheKey = commandProse ? 'cmd:' + text : text
      if (reportedHistoryMarkdown.get(messageId) === cacheKey) continue
      reportedHistoryMarkdown.set(messageId, cacheKey)
      report({ event: 'assistant-history-markdown', messageId, text,
        ...(commandProse ? { commandProse: true } : {}),
        ...(imageReply ? { imageReply: true, pagePath: location.pathname, computerPageEpoch } : {}),
        ...(replyStatusTitle ? { replyStatusTitle, pagePath: location.pathname, computerPageEpoch } : {}) })
    }
  }
  const scheduleRenderedAssistantHistory = () => {
    if (!PAGE.messageIdAttr && !PAGE.assistantReplyStatusSelector) return
    setTimeout(syncRenderedAssistantHistory, 800)
    setTimeout(syncRenderedAssistantHistory, 2800)
  }

  let settleTimer = null
  /** The last live command reported, so a reply that keeps growing cannot report it twice. */
  let lastLiveCommand = null
  let lastReplyScanAt = 0
  let lastReplyMutationAt = 0

  const scheduleCheck = () => {
    if (settleTimer && onDotSurface()) return
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      settleTimer = null
      checkForCommand()
    }, REPLY_SETTLE_MS)
  }

  const looksLikeProtocolCode = (value, includePartial = false) => {
    const text = String(value || '')
    if (looksLikeCommandReply(text) || looksLikeQuestionReply(text) || looksLikeComputerReply(text) ||
      looksLikeReviewReply(text) || looksLikeProjectRulesReply(text) || looksLikeDsmlToolCall(text) ||
      /"type"\s*:\s*"read_project_notes"/.test(text)) return true
    return includePartial && (
      /^\s*\{\s*"(?:command|background|description|timeout_seconds|type|questions?|files|action|tools|to|subject|body|version|turn)"\s*:/.test(text) ||
      /^\s*\{\s*"[a-z_]{0,20}$/.test(text)
    )
  }

  const isExcludedCodeElement = (element) => {
    if (!element?.closest) return false
    if (element.closest('blockquote, q, cite, .sr-only, [hidden], [inert], [aria-hidden="true"]')) return true
    const extra = [PAGE.assistantReplyStatusSelector, ...(PAGE.focus?.reasoningSelectors || [])].filter(Boolean)
    return extra.some((selector) => {
      try { return !!element.closest(selector) } catch (_) { return false }
    })
  }

  // AI Studio can mount the code-card header inside the answer root while `<pre>` still
  // reports empty `innerText`, making `readReplyText()` non-empty (`code JSON ...`) even
  // though its `<pre><code>` `textContent` already holds a protocol request.
  const hasUnrenderedProtocolCodeBlock = (node, includePartial = true) => {
    return replySectionsOf(node).some((root) => {
      if (!root?.querySelectorAll) return false
      return [...root.querySelectorAll('pre')].some((pre) => {
        if (isExcludedCodeElement(pre) || aiStudioCollapsedProtocolCodeOf(pre) !== null) return false
        const codeText = String((pre.querySelector?.('code') || pre).textContent || '')
        if (!codeText.trim() || !looksLikeProtocolCode(codeText, includePartial)) return false
        const preText = String(pre.innerText || '')
        return !preText.trim() || (!looksLikeProtocolCode(preText) && looksLikeProtocolCode(codeText))
      })
    })
  }

  const emptyTextRetryKey = (messageId) => JSON.stringify([location.pathname, state.taskPromptGeneration, messageId])
  const emptyTextRetryExhausted = (messageId) => !!messageId &&
    emptyTextRetry?.key === emptyTextRetryKey(messageId) &&
    emptyTextRetry.count >= EMPTY_TEXT_RETRY_DELAYS_MS.length

  // AI Studio can emit a finished code-block turn whose DOM `textContent` is populated
  // while `innerText` momentarily reads empty and then recovers with no matched DOM mutation.
  const scheduleEmptyTextRetry = (node, messageId) => {
    if (state.awaitingReplySince === 0 || !messageId) return false
    if (!replySectionsOf(node).some(root => String(root?.textContent || '').trim())) return false
    const key = emptyTextRetryKey(messageId)
    const count = emptyTextRetry?.key === key ? emptyTextRetry.count : 0
    if (count >= EMPTY_TEXT_RETRY_DELAYS_MS.length) return false
    emptyTextRetry = { key, count: count + 1 }
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      settleTimer = null
      checkForCommand()
    }, EMPTY_TEXT_RETRY_DELAYS_MS[count])
    return true
  }

  /**
   * Record why a settled reply produced no command, including changes within that same reply.
   *
   * WHY THIS EXISTS. Every early return in `checkForCommand` below is silent, and between them
   * they cover the whole distance from "the reply is on screen" to "a command ran". So when a
   * model answers with a perfectly good JSON block and nothing happens, there is nothing
   * anywhere to read: not in the app log, not in the terminal, not in the UI. That is not a
   * hypothetical — it is why this was added, after a DeepSeek reply sat there unexecuted with
   * only three `injected` lines in the log to show for the session.
   *
   * Suppress unchanged snapshots, not just repeated message ids/reasons. A cached old turn
   * can keep returning "already-handled" even after a visible JSON reply arrives elsewhere.
   */
  let lastScanNote = ''
  const noteScan = (messageId, reason, extra) => {
    const key = JSON.stringify([
      location.pathname, messageId, reason, state.enabled, state.awaitingReplySince !== 0,
      state.taskActive, state.taskPromptGeneration, state.lastCommandMessageId,
      state.pendingQuestion !== null, replyScanSnapshot
    ])
    if (key === lastScanNote) return
    lastScanNote = key
    report({ event: 'scan', reason, messageId, ...extra })
  }

  const diagnosticReplyKind = (text) => !text.trim() ? 'empty' : looksLikeComputerReply(text) ? 'computer' : looksLikeQuestionReply(text) ? 'questions' :
    looksLikeReadFilesReply(text) ? 'read-files' : looksLikeCommandReply(text) ? 'command' : 'prose'

  /** Compare the scanner's chosen node with rendered answers; never change its decisions. */
  const snapshotReplyScan = (node, nodes) => {
    try {
      const text = readReplyText(node)
      const replyRoot = replyRootOf(node)
      const toolbar = composerToolbarRoot()
      const streaming = node && PAGE.replyStreamingAttribute ? node.getAttribute(PAGE.replyStreamingAttribute) : null
      const renderedTurns = nodes.filter(isVisibleElement)
      const lastMatchedTurn = nodes[nodes.length - 1] || null
      const visibleTurns = renderedTurns.filter(isAssistantTurn)
      const lastVisibleTurn = visibleTurns[visibleTurns.length - 1] || null
      const lastVisibleText = readReplyText(lastVisibleTurn)
      // Query answer markers independently: a new reply may lack the wrapper/id selector.
      const visibleAnswers = queryAll(PAGE.assistantReplySelectors).filter(isVisibleElement)
      const visibleAnswer = visibleAnswers[visibleAnswers.length - 1] || null
      const visibleAnswerText = String(visibleAnswer?.innerText || '')
      const visibleAnswerOwner = visibleAnswer && PAGE.assistantSelectors
        .map((selector) => visibleAnswer.closest(selector)).find(Boolean)
      return {
        replySnapshotAvailable: true,
        assistantTurnCount: nodes.length,
        hiddenTurnCount: nodes.length - renderedTurns.length,
        lastMatchedMessageId: lastMatchedTurn ? turnKeyOf(lastMatchedTurn) : null,
        selectedFromRenderedTurns: PAGE.ignoreHiddenReplyNodes === true,
        replyTextLength: text.length,
        replyKind: diagnosticReplyKind(text),
        answerMarkerFound: !!node && PAGE.assistantReplySelectors.some((selector) => node.matches(selector) || node.querySelector(selector)),
        replyRootIsTurn: !!node && replyRoot === node,
        selectedNodeVisible: isVisibleElement(node),
        selectedReplyVisible: isVisibleElement(replyRoot),
        selectedNodeTextLength: String(node?.innerText || '').length,
        replyTextContentLength: String(replyRoot?.textContent || '').length,
        visibleAssistantTurnCount: visibleTurns.length,
        lastVisibleMessageId: lastVisibleTurn ? turnKeyOf(lastVisibleTurn) : null,
        selectedMatchesLastVisible: !!node && node === lastVisibleTurn,
        lastVisibleReplyTextLength: lastVisibleText.length,
        lastVisibleReplyKind: diagnosticReplyKind(lastVisibleText),
        lastVisibleReplyCodeBlockCount: lastVisibleTurn ? lastVisibleTurn.querySelectorAll('pre').length : 0,
        visibleAnswerMarkerCount: visibleAnswers.length,
        visibleAnswerOwnerMessageId: visibleAnswerOwner ? turnKeyOf(visibleAnswerOwner) : null,
        visibleAnswerTextLength: visibleAnswerText.length,
        visibleAnswerKind: diagnosticReplyKind(visibleAnswerText),
        visibleAnswerCodeBlockCount: visibleAnswer ? visibleAnswer.querySelectorAll('pre').length : 0,
        visibleCodeBlockCount: [...document.querySelectorAll('pre')].filter(isVisibleElement).length,
        codeBlockCount: node ? node.querySelectorAll('pre').length : 0,
        replyStreamingState: streaming === null ? 'missing' : streaming === 'true' || streaming === 'false' ? streaming : 'unknown',
        stopButtonFound: queryFirstVisible(PAGE.stopButtonSelectors, toolbar || document) !== null,
        stopButtonOnPage: queryFirstVisible(PAGE.stopButtonSelectors) !== null,
        composerFound: getComposer() !== null,
        toolbarRootFound: toolbar !== null
      }
    } catch (_) {
      return { replySnapshotAvailable: false }
    }
  }

  /**
   * A reply the SERVER cut off (DeepSeek: 服务器暂时不可用 → 已停止 → 继续生成).
   *
   * Without this the partial text settles like any other reply: prose is saved as the final
   * answer and the task ends, or a thinking-only turn simply sits there, and auto mode stalls
   * until the user intervenes. When a usable Continue control is present, click it directly via
   * a trusted main-process click; adapters with `retryStoppedByEditing` still fall back to edit
   * recovery when no usable Continue control is offered (see `continueStoppedReply`).
   *
   * Only while the app is waiting for its OWN reply, and never after the user pressed stop
   * themselves, so a restored conversation's old stopped turn is never resumed. Only a button
   * inside or after the newest turn, so an earlier turn's leftover control is history. Cooldown
   * between presses because the retry needs time to restart the stream; a cap because a server
   * that keeps failing must eventually hand the partial reply back to the normal path instead of
   * looping forever.
   */
  const CONTINUE_COOLDOWN_MS = 5000
  const CONTINUE_LIMIT = 5
  let continueAttempts = { since: 0, count: 0, at: 0 }
  let continueTimer = null

  const findContinueButton = (latest, includeDisabled = false) => {
    const labels = PAGE.continueButtonLabels || []
    if (labels.length === 0) return null
    const matches = [...document.querySelectorAll(CONTROL_SELECTOR)].filter((element) =>
      labels.includes(collapse(element.innerText)) && isVisibleElement(element) && (includeDisabled || !controlDisabled(element)))
    const button = matches[matches.length - 1] || null
    if (!button || !latest || latest.contains(button)) return button
    return latest.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_PRECEDING ? null : button
  }

  /** @returns true while the cut-off reply is being resumed and must not be read as final. */
  const continueCutOffReply = (latest) => {
    if (state.awaitingReplySince === 0 || !state.enabled || !state.taskActive || state.programmatic ||
      state.pendingQuestion || userStoppedAt >= state.awaitingReplySince || findStopButton()) return false
    const button = findContinueButton(latest)
    if (!button) return false
    if (continueAttempts.since !== state.awaitingReplySince) {
      continueAttempts = { since: state.awaitingReplySince, count: 0, at: 0 }
    }
    if (continueAttempts.count >= CONTINUE_LIMIT) {
      if (continueAttempts.count === CONTINUE_LIMIT) {
        continueAttempts.count += 1
        report({ event: 'continue-generation', reason: 'continue-limit', attempt: CONTINUE_LIMIT })
      }
      return false
    }
    // Clear any partial stopped-reasoning settle timer once Continue takes over.
    stoppedReply = { key: '', at: 0 }
    const wait = continueAttempts.at + CONTINUE_COOLDOWN_MS - Date.now()
    if (wait <= 0) {
      continueAttempts.count += 1
      continueAttempts.at = Date.now()
      /*
       * The press itself is made by the main process, as a real mouse click at the point
       * reported here. A script-dispatched click is untrusted, and DeepSeek ignores it: on
       * 2026-10-22 five `pressButton` presses in a row produced no DOM mutation at all.
       *
       * Only a point that actually lands on the button is reported — never a click on
       * whatever covers it — and never a control that is also a send button, because the
       * capturing click interceptor would then compose and submit the prompt.
       */
      try { button.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' }) } catch (_) { /* measured as-is */ }
      const rect = button.getBoundingClientRect()
      const x = Math.round(rect.left + rect.width / 2)
      const y = Math.round(rect.top + rect.height / 2)
      const hit = document.elementFromPoint(x, y)
      const reachable = !!hit && (hit === button || button.contains(hit)) &&
        !PAGE.sendButtonSelectors.some((selector) => button.closest(selector))
      report({
        event: 'continue-generation',
        reason: reachable ? 'continue-clicked' : 'continue-unreachable',
        attempt: continueAttempts.count,
        pagePath: location.pathname,
        ...(reachable ? { x, y } : {})
      })
    }
    // A press that changes nothing renders no mutation, so re-check on a timer.
    if (continueTimer) clearTimeout(continueTimer)
    continueTimer = setTimeout(() => {
      continueTimer = null
      scheduleCheck()
    }, wait > 0 ? wait : CONTINUE_COOLDOWN_MS)
    return true
  }

  /**
   * A reply the SERVER refused before generating anything (`PAGE.failedReplyRetry`).
   *
   * AI Studio rejects GenerateContent with a 403 intermittently; the turn then holds only an
   * error line (`.model-error`). Measured on 2026-12-02 (tools/diag/aistudio-focus-probe.md,
   * round 3): accepted and rejected requests are identical except for the page's per-request
   * attestation token, and a rejected one can be followed by an accepted one seconds later.
   * So the turn's own rerun control is pressed, which sends a fresh request with a fresh
   * token. Typing the prompt again would not do: the page merges an unsent prompt into the
   * next user turn, so the model would read it twice.
   *
   * Only while the app waits for its OWN reply, and only the newest assistant turn. There is NO
   * cap (the user's choice, 2026-12-02): the n-th consecutive refusal is rerun n × `stepMs` after
   * its error appears, so retries start fast and slow down the longer the server keeps refusing.
   * A new wait (the next send, a command result) starts again from the first step; a stop pressed
   * by the user ends automatic reruns for the current wait. Pressed from the page
   * (`pressButton`): the control sits in a hover-only toolbar, and a trusted click would need the
   * hidden embed to take focus away from the focus view. The page's own sends are pressed the same
   * way and are accepted.
   */
  let failedReplyRetries = { since: 0, count: 0, pressedAt: 0, errorAt: 0, missing: false }
  let failedReplyTimer = null
  const failedReplyError = (node) => {
    const rules = PAGE.failedReplyRetry
    const error = rules && node ? node.querySelector(rules.errorSelector) : null
    if (!error) return ''
    const text = collapse(error.textContent)
    const lower = text.toLowerCase()
    return rules.retryTexts.some((pattern) => lower.includes(String(pattern).toLowerCase())) ? text : ''
  }
  /**
   * For the focus view's notice: the current wait's refusals while one is on screen or a rerun was
   * pressed moments ago. Gone once a rerun is accepted, a new wait starts or the user stopped.
   */
  const focusReplyRetryOf = () => {
    const rules = PAGE.failedReplyRetry
    const retry = failedReplyRetries
    if (!rules || state.awaitingReplySince === 0 || retry.since !== state.awaitingReplySince ||
      userStoppedAt >= state.awaitingReplySince || retry.missing) return null
    const showing = !!failedReplyError(latestReplyNode(queryAllAssistant()))
    if (showing && retry.errorAt > retry.pressedAt) {
      return { refusals: retry.count + 1, delayMs: Math.max(0, Math.round(retry.errorAt + (retry.count + 1) * rules.stepMs - Date.now())) }
    }
    // A rerun in flight: the refusal comes back within about 0.4 s.
    return retry.count > 0 && Date.now() - retry.pressedAt < 1500 ? { refusals: retry.count, delayMs: 0 } : null
  }
  /** @returns true while a refused reply is being rerun and must not be read as the answer. */
  const retryFailedReply = (latest, workerRetry = null) => {
    const rules = PAGE.failedReplyRetry
    if (!rules || !latest || replyIsGenerating(latest) || !isAssistantTurn(latest)) return false
    if (!workerRetry && (state.compactionWorker || state.awaitingReplySince === 0 || state.pendingQuestion ||
      userStoppedAt >= state.awaitingReplySince)) return false
    const errorText = failedReplyError(latest)
    if (!errorText) return false
    if (!workerRetry && failedReplyRetries.since !== state.awaitingReplySince) {
      failedReplyRetries = { since: state.awaitingReplySince, count: 0, pressedAt: 0, errorAt: 0, missing: false }
    }
    const retry = workerRetry ?? failedReplyRetries
    if (retry.missing) return false
    const now = Date.now()
    // The delay runs from when this refusal's error appeared, not from the press before it.
    if (retry.errorAt <= retry.pressedAt) retry.errorAt = now
    const delay = (retry.count + 1) * rules.stepMs
    const wait = retry.errorAt + delay - now
    if (wait <= 0) {
      const button = replyRerunButton(latest)
      if (!button) {
        // Without the control, surface the failure so the user can continue.
        retry.missing = true
        report({ event: 'continue-generation', reason: 'failed-reply-retry-missing', text: errorText.slice(0, 120) })
        return false
      }
      retry.count += 1
      retry.pressedAt = now
      pressButton(button)
      report({ event: 'continue-generation', reason: 'failed-reply-retry', attempt: retry.count, delayMs: delay, text: errorText.slice(0, 120) })
    }
    if (workerRetry) {
      // A compaction poll owns retries. No renderer timer may outlive its job.
      workerRetry.delayMs = wait > 0 ? Math.min(wait, rules.stepMs) : rules.stepMs
      return true
    }
    // A rerun that is refused again may render the same error with no further mutation.
    if (failedReplyTimer) clearTimeout(failedReplyTimer)
    failedReplyTimer = setTimeout(() => {
      failedReplyTimer = null
      scheduleCheck()
    }, wait > 0 ? wait : rules.stepMs)
    return true
  }

  const USAGE_LIMIT_EMPHASIS_TAGS = new Set(['STRONG', 'B', 'EM', 'I', 'U', 'MARK', 'SMALL'])
  const USAGE_LIMIT_TIME_HINT = /\d|\b(?:today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|midnight|noon|minute|hour|day|week)\b|明天|今天|今晚|后天|周[一二三四五六日天]|星期|分钟|小时|点/i
  const USAGE_LIMIT_ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g
  const compiledUsageLimitRules = () => {
    const rules = PAGE.usageLimit
    if (!rules || !Array.isArray(rules.patterns) || !rules.patterns.length) return null
    if (usageLimitRulesCache?.rules === rules) return usageLimitRulesCache
    try {
      const patterns = rules.patterns.filter(source => typeof source === 'string' && source).map(source => new RegExp(source, 'i'))
      if (!patterns.length) return null
      const resetRegex = typeof rules.resetPattern === 'string' && rules.resetPattern ? new RegExp(rules.resetPattern, 'i') : null
      const ignoreSelectors = Array.isArray(rules.ignoreSelectors) ? rules.ignoreSelectors.filter(s => typeof s === 'string' && s) : []
      const hiddenSelectors = ['[hidden]', '[inert]', '[aria-hidden="true"]']
      const ignoreSelector = [...ignoreSelectors, ...hiddenSelectors].join(', ')
      const nonLandmarkIgnoreSelector = [
        ...ignoreSelectors.filter(s => {
          const trimmed = s.trim().toLowerCase()
          return trimmed !== 'header' && trimmed !== 'aside'
        }),
        ...hiddenSelectors
      ].join(', ')
      const maxTextLength = Number.isFinite(rules.maxTextLength) && rules.maxTextLength > 0 ? Math.min(rules.maxTextLength, 500) : 260
      usageLimitRulesCache = { rules, patterns, resetRegex, ignoreSelector, nonLandmarkIgnoreSelector, maxTextLength }
      return usageLimitRulesCache
    } catch (_) {
      return null
    }
  }
  const usageLimitResetOf = (text, compiled) => {
    if (!compiled.resetRegex || !text) return ''
    const match = compiled.resetRegex.exec(text)
    if (!match || !match[1]) return ''
    let label = collapse(match[1])
    if (!/\b[ap]\.m\.$/i.test(label)) label = label.replace(/[\s.,;:!?。；，！？]+$/, '')
    if (!label || label.length > 80 || !USAGE_LIMIT_TIME_HINT.test(label)) return ''
    return label
  }
  const nextElementSiblingOf = (node) => {
    if (node.nextElementSibling !== undefined) return node.nextElementSibling
    const siblings = node.parentElement?.children
    if (!Array.isArray(siblings)) return null
    const index = siblings.indexOf(node)
    return index >= 0 && index + 1 < siblings.length ? siblings[index + 1] : null
  }
  const usageLimitStyleOf = (node) => {
    if (!node || typeof getComputedStyle !== 'function') return null
    try { return getComputedStyle(node) } catch (_) { return null }
  }
  const usageLimitOpacityHidden = (style) => {
    if (!style || style.opacity === undefined || style.opacity === '') return false
    const opacity = Number(style.opacity)
    return Number.isFinite(opacity) && opacity <= 0.05
  }
  // Prune traversal only when no descendant can ever be visibly rendered.
  // Do NOT prune on `getClientRects().length === 0` (Tailwind/Radix `display: contents`
  // wrappers have zero rects while their children render visibly) or `visibility: hidden`
  // (a descendant may override `visibility: visible`).
  const isUsageLimitSubtreeHidden = (node) => {
    if (!node || node.nodeType !== 1 || !node.isConnected) return true
    if (node.hasAttribute?.('hidden') || node.hasAttribute?.('inert') || node.getAttribute?.('aria-hidden') === 'true') return true
    const style = usageLimitStyleOf(node)
    return !!(style && (style.display === 'none' || usageLimitOpacityHidden(style)))
  }
  const isUsageLimitOwnVisibilityHidden = (node) => {
    const style = usageLimitStyleOf(node)
    return !!(style && (style.visibility === 'hidden' || style.visibility === 'collapse'))
  }
  const readUsageLimitBanner = () => {
    if (onDotSurface() || PAGE.dotChat || !document.body) return null
    const compiled = compiledUsageLimitRules()
    if (!compiled) return null
    const matchesPattern = (text) => compiled.patterns.some(pattern => pattern.test(text))
    const cleanText = (value) => collapse(String(value || '').replace(USAGE_LIMIT_ZERO_WIDTH, ''))
    const BANNER_BLOCK_TAGS = new Set(['DIV', 'P', 'SECTION', 'ARTICLE', 'LI', 'BR', 'BUTTON', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TR', 'TD', 'TH'])
    const composerFieldset = getComposer()?.closest?.('fieldset') || null
    const isComposerBannerChrome = (node) =>
      (node.tagName === 'ASIDE' || node.tagName === 'HEADER') && !!composerFieldset && composerFieldset.contains(node)
    const isIgnoredElement = (node) => {
      try {
        const selector = isComposerBannerChrome(node) ? compiled.nonLandmarkIgnoreSelector : compiled.ignoreSelector
        return !!(selector && node.matches(selector))
      } catch (_) {
        return false
      }
    }
    const hasVisibleRect = (node, depth = 0) => {
      if (!node || node.nodeType !== 1 || depth > 8 || isUsageLimitSubtreeHidden(node) || isIgnoredElement(node)) return false
      if (!isUsageLimitOwnVisibilityHidden(node) && typeof node.getClientRects === 'function' && node.getClientRects().length > 0) return true
      const style = usageLimitStyleOf(node)
      if (style?.display !== 'contents') return false
      if (typeof document.createRange === 'function') {
        for (const child of (node.childNodes || [])) {
          if (child.nodeType === 3 && child.nodeValue && child.nodeValue.trim()) {
            try {
              const range = document.createRange()
              range.selectNodeContents(child)
              if (typeof range.getClientRects === 'function' && range.getClientRects().length > 0) return true
            } catch (_) { /* ignore range errors in mock DOM */ }
          }
        }
      }
      for (const child of (node.children || [])) {
        if (hasVisibleRect(child, depth + 1)) return true
      }
      return false
    }
    const isCandidateVisible = (node) => {
      if (!node || node.nodeType !== 1 || !node.isConnected) return false
      for (let current = node; current && current !== document; current = current.parentElement ?? current.parent) {
        if (isUsageLimitSubtreeHidden(current)) return false
      }
      if (isUsageLimitOwnVisibilityHidden(node)) return false
      return hasVisibleRect(node)
    }
    const readNonIgnoredText = (node) => {
      if (!node) return ''
      if (node.nodeType === 3) return node.nodeValue || ''
      if (node.nodeType !== 1 || isUsageLimitSubtreeHidden(node) || isIgnoredElement(node)) return ''
      const style = usageLimitStyleOf(node)
      const ownHidden = !!(style && (style.visibility === 'hidden' || style.visibility === 'collapse'))
      const spacedChildren = /^(?:inline-)?(?:flex|grid)$/.test(style?.display || '')
      let out = ''
      for (const child of (node.childNodes || [])) {
        if (child.nodeType === 3) {
          if (!ownHidden) out += child.nodeValue || ''
        } else if (child.nodeType === 1) {
          const piece = readNonIgnoredText(child)
          if (!piece) continue
          if (spacedChildren || BANNER_BLOCK_TAGS.has(child.tagName)) out += ' ' + piece + ' '
          else out += piece
        }
      }
      return out
    }
    const bannerTextOf = (node) => cleanText(readNonIgnoredText(node))
    const childElementsOf = (node) => [
      ...(node.children || []),
      ...(node.shadowRoot ? [...(node.shadowRoot.children || [])] : [])
    ]
    const directTextLengthOf = (node) => {
      let total = 0
      for (const child of (node.childNodes || [])) {
        if (child.nodeType === 3 && child.nodeValue) total += child.nodeValue.trim().length
      }
      return total
    }
    const matchElement = (node) => {
      if (!node || node.nodeType !== 1 || node.tagName === 'IFRAME' || isUsageLimitSubtreeHidden(node) || isIgnoredElement(node)) return null
      const rawLength = String(node.textContent || '').trim().length
      if (!rawLength && !node.shadowRoot) return null
      const children = childElementsOf(node)
      const directLen = rawLength > compiled.maxTextLength * 2 ? directTextLengthOf(node) : 0
      if ((rawLength > 0 && rawLength <= compiled.maxTextLength * 2) || (directLen > 0 && directLen <= compiled.maxTextLength)) {
        const text = bannerTextOf(node)
        if (text && text.length <= compiled.maxTextLength && matchesPattern(text)) {
          const resetLabel = usageLimitResetOf(text, compiled)
          for (const child of children) {
            if (USAGE_LIMIT_EMPHASIS_TAGS.has(child.tagName)) continue
            const nested = matchElement(child)
            if (nested && (!resetLabel || nested.resetLabel)) return nested
          }
          if (isCandidateVisible(node)) return { node, message: text, resetLabel }
        }
      }
      for (const child of children) {
        const nested = matchElement(child)
        if (nested) return nested
      }
      return null
    }
    const found = matchElement(document.body)
    if (!found) return null
    let message = found.message
    let resetLabel = found.resetLabel
    if (!resetLabel) {
      const sibling = nextElementSiblingOf(found.node)
      if (sibling && !isIgnoredElement(sibling) && isCandidateVisible(sibling)) {
        const siblingText = bannerTextOf(sibling)
        if (siblingText && siblingText.length <= 80) {
          const siblingReset = usageLimitResetOf(siblingText, compiled)
          if (siblingReset) {
            resetLabel = siblingReset
            if (message.length + 1 + siblingText.length <= compiled.maxTextLength) {
              message = `${message} ${siblingText}`
            }
          }
        }
      }
    }
    return {
      message: message.slice(0, 260),
      ...(resetLabel ? { resetLabel: resetLabel.slice(0, 80) } : {})
    }
  }
  // Content-free diagnostic explaining why a disabled-button send failure did not detect a usage limit.
  const diagnoseUsageLimitMiss = () => {
    if (onDotSurface() || PAGE.dotChat || !document.body) return 'no-match'
    const compiled = compiledUsageLimitRules()
    if (!compiled) return 'no-match'
    const contentOnlySelector = '[data-testid="user-message"], [data-testid="assistant-message"], [class~="group/message-row"][class~="ms-auto"], ms-chat-turn, [contenteditable="true"], textarea, input, pre, code, blockquote, script, style'
    const cleanText = (value) => collapse(String(value || '').replace(USAGE_LIMIT_ZERO_WIDTH, ''))
    const matchesPattern = (text) => compiled.patterns.some(pattern => pattern.test(text))
    let fallbackReason = 'no-match'
    const walk = (node, hiddenAncestor, ignoredBucket) => {
      if (!node || node.nodeType !== 1 || node.tagName === 'IFRAME') return null
      try { if (node.matches(contentOnlySelector)) return null } catch (_) { /* ignore */ }
      let nextIgnored = ignoredBucket
      if (!nextIgnored) {
        try {
          if (compiled.ignoreSelector && node.matches(compiled.ignoreSelector)) {
            nextIgnored = node.tagName === 'HEADER' ? 'ignored-header'
              : node.tagName === 'ASIDE' ? 'ignored-aside'
                : node.tagName === 'NAV' || node.tagName === 'A' ? 'ignored-nav'
                  : 'ignored-other'
          }
        } catch (_) { /* ignore */ }
      }
      const nextHidden = hiddenAncestor || isUsageLimitSubtreeHidden(node) || isUsageLimitOwnVisibilityHidden(node)
      const rawLength = String(node.textContent || '').trim().length
      if (!rawLength && !node.shadowRoot) return null
      const children = [...(node.children || []), ...(node.shadowRoot ? [...(node.shadowRoot.children || [])] : [])]
      if (rawLength > 0 && rawLength <= compiled.maxTextLength * 4) {
        const text = cleanText(node.innerText || node.textContent || '')
        if (text && matchesPattern(text)) {
          for (const child of children) {
            const nested = walk(child, nextHidden, nextIgnored)
            if (nested) return nested
          }
          if (nextIgnored) return nextIgnored
          if (nextHidden || (typeof node.getClientRects === 'function' && node.getClientRects().length === 0)) return 'hidden'
          if (text.length > compiled.maxTextLength) fallbackReason = 'too-long'
          return null
        }
      }
      for (const child of children) {
        const nested = walk(child, nextHidden, nextIgnored)
        if (nested) return nested
      }
      return null
    }
    return walk(document.body, false, '') || fallbackReason
  }
  const checkUsageLimit = (force = false) => {
    if (!PAGE.usageLimit || onDotSurface() || PAGE.dotChat) {
      if (usageLimitState) {
        usageLimitState = null
        report({ event: 'usage-limit', usageLimitActive: false, pagePath: location.pathname, computerPageEpoch })
      }
      return null
    }
    const found = readUsageLimitBanner()
    const path = location.pathname
    if (!found) {
      if (usageLimitState) {
        usageLimitState = null
        report({ event: 'usage-limit', usageLimitActive: false, pagePath: path, computerPageEpoch })
      }
      return null
    }
    const resetLabel = found.resetLabel || ''
    const contentKey = JSON.stringify([found.message, resetLabel])
    const signature = JSON.stringify([path, found.message, resetLabel])
    const changed = usageLimitState?.signature !== signature
    if (changed) {
      const detectedAt = usageLimitState?.contentKey === contentKey ? usageLimitState.detectedAt : Date.now()
      usageLimitState = { signature, contentKey, message: found.message, resetLabel, path, detectedAt }
    }
    if (changed || force) {
      report({
        event: 'usage-limit',
        usageLimitActive: true,
        usageLimitMessage: usageLimitState.message,
        ...(usageLimitState.resetLabel ? { usageLimitResetLabel: usageLimitState.resetLabel } : {}),
        pagePath: path,
        computerPageEpoch
      })
    }
    return {
      message: usageLimitState.message,
      ...(usageLimitState.resetLabel ? { resetLabel: usageLimitState.resetLabel } : {}),
      path: usageLimitState.path,
      detectedAt: usageLimitState.detectedAt
    }
  }
  const scheduleUsageLimitCheck = () => {
    if (!PAGE.usageLimit || usageLimitTimer !== null) return
    usageLimitTimer = setTimeout(() => {
      usageLimitTimer = null
      checkUsageLimit(false)
    }, 600)
  }

  const compiledHumanVerificationRules = () => {
    const rules = PAGE.humanVerification
    if (!rules) return null
    if (humanVerificationRulesCache?.rules === rules) return humanVerificationRulesCache
    try {
      const patterns = Array.isArray(rules.patterns)
        ? rules.patterns.filter(source => typeof source === 'string' && source).map(source => new RegExp(source, 'i'))
        : []
      const dialogPatterns = Array.isArray(rules.dialogPatterns)
        ? rules.dialogPatterns.filter(source => typeof source === 'string' && source).map(source => new RegExp(source, 'i'))
        : []
      const dialogSelector = typeof rules.dialogSelector === 'string' && rules.dialogSelector.trim()
        ? rules.dialogSelector.trim()
        : '[role="dialog"], [aria-modal="true"], mat-dialog-container'
      const iframeSelectors = Array.isArray(rules.iframeSelectors)
        ? rules.iframeSelectors.filter(s => typeof s === 'string' && s)
        : []
      if (!patterns.length && !dialogPatterns.length && !iframeSelectors.length) return null
      const ignoreSelectors = Array.isArray(rules.ignoreSelectors)
        ? rules.ignoreSelectors.filter(s => typeof s === 'string' && s)
        : []
      const ignoreSelector = [...ignoreSelectors, '[hidden]', '[inert]', '[aria-hidden="true"]'].join(', ')
      const kind = rules.kind === 'confirmation' ? 'confirmation' : undefined
      const preferDefaultMessage = rules.preferDefaultMessage === true
      const defaultMessage = typeof rules.defaultMessage === 'string' && rules.defaultMessage.trim()
        ? rules.defaultMessage.trim().slice(0, 160)
        : '检测到人机验证，请在原始网页完成验证后继续'
      const maxTextLength = Number.isFinite(rules.maxTextLength) && rules.maxTextLength > 0
        ? Math.min(rules.maxTextLength, 160)
        : 160
      humanVerificationRulesCache = { rules, patterns, dialogPatterns, dialogSelector, iframeSelectors, ignoreSelector, kind, preferDefaultMessage, defaultMessage, maxTextLength }
      return humanVerificationRulesCache
    } catch (_) {
      return null
    }
  }
  const isNodeStyleHidden = (node) => {
    if (!node || typeof getComputedStyle !== 'function') return false
    const style = getComputedStyle(node)
    if (!style) return false
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return true
    if (style.opacity !== undefined && style.opacity !== '') {
      const opacity = Number(style.opacity)
      if (Number.isFinite(opacity) && opacity <= 0.05) return true
    }
    return false
  }
  const isStrictlyVisibleNode = (element, requirePointerEvents = false) => {
    if (!element || !element.isConnected || element.getClientRects().length === 0) return false
    for (let current = element; current && current !== document; current = current.parentElement ?? current.parent) {
      if (current.hasAttribute?.('hidden') || current.hasAttribute?.('inert')) return false
      if (current.getAttribute?.('aria-hidden') === 'true') return false
      if (isNodeStyleHidden(current)) return false
      if (requirePointerEvents && typeof getComputedStyle === 'function') {
        const style = getComputedStyle(current)
        if (style?.pointerEvents === 'none') return false
      }
    }
    return true
  }
  const isCaptchaIframeVisible = (iframe) => {
    const src = String(iframe.getAttribute?.('src') || iframe.src || '')
    if (/(?:size=invisible|checkbox-invisible)/i.test(src)) return false
    if (!isStrictlyVisibleNode(iframe, true)) return false
    const isCheckboxOnly = /frame=checkbox\b/i.test(src) && !/frame=challenge\b/i.test(src)
    const inDialog = Boolean(iframe.closest?.('[role="dialog"], [aria-modal="true"]'))
    if (typeof iframe.getBoundingClientRect === 'function') {
      const rect = iframe.getBoundingClientRect()
      if (!rect || rect.width <= 0 || rect.height <= 0) return false
      const vw = typeof window !== 'undefined' && typeof window.innerWidth === 'number' ? window.innerWidth : 0
      const vh = typeof window !== 'undefined' && typeof window.innerHeight === 'number' ? window.innerHeight : 0
      const width = vw > 0 && vh > 0 ? Math.min(rect.right, vw) - Math.max(rect.left, 0) : rect.width
      const height = vw > 0 && vh > 0 ? Math.min(rect.bottom, vh) - Math.max(rect.top, 0) : rect.height
      if (!(vw > 0 && vh > 0) && (rect.left <= -1000 || rect.top <= -1000)) return false
      if (inDialog) return width >= 120 && height >= 50
      if (!isCheckboxOnly) return width >= 120 && height >= 120
      return false
    }
    return !isCheckboxOnly || inDialog
  }
  const readHumanVerification = () => {
    if (onDotSurface() || PAGE.dotChat || !document.body) return null
    const compiled = compiledHumanVerificationRules()
    if (!compiled) return null
    const matchesPattern = (node, text) => {
      if (compiled.patterns.some(pattern => pattern.test(text))) return true
      if (!compiled.dialogPatterns.length) return false
      try {
        return Boolean(compiled.dialogSelector && node.closest?.(compiled.dialogSelector) &&
          compiled.dialogPatterns.some(pattern => pattern.test(text)))
      } catch (_) {
        return false
      }
    }
    const blockTags = new Set(['DIV', 'P', 'SECTION', 'ARTICLE', 'LI', 'BR', 'BUTTON', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'FOOTER'])
    const collectVisibleText = (node) => {
      if (!node) return ''
      if (node.nodeType === 3) return node.nodeValue || ''
      if (node.nodeType !== 1 || !node.isConnected || node.tagName === 'IFRAME') return ''
      try { if (compiled.ignoreSelector && node.matches(compiled.ignoreSelector)) return '' } catch (_) { /* ignore bad selector */ }
      if (isNodeStyleHidden(node)) return ''
      const children = [...(node.childNodes || [])]
      if (!children.length) return ''
      const parts = []
      for (const child of children) {
        const chunk = collectVisibleText(child)
        if (!chunk) continue
        if (child.nodeType === 1 && blockTags.has(child.tagName)) parts.push(` ${chunk} `)
        else parts.push(chunk)
      }
      return parts.join('')
    }
    const visibleTextOf = (node) => collapse(collectVisibleText(node))
    const matchTextNode = (node) => {
      if (!node || node.nodeType !== 1 || !node.isConnected || node.tagName === 'IFRAME') return null
      try { if (compiled.ignoreSelector && node.matches(compiled.ignoreSelector)) return null } catch (_) { /* ignore bad selector */ }
      if (isNodeStyleHidden(node)) return null
      const rawLength = String(node.textContent || '').trim().length
      if (!rawLength) return null
      const children = [...(node.children || [])]
      if (rawLength <= compiled.maxTextLength * 2) {
        const text = visibleTextOf(node)
        if (text && text.length <= compiled.maxTextLength && matchesPattern(node, text)) {
          for (const child of children) {
            const nested = matchTextNode(child)
            if (nested) return nested
          }
          if (isStrictlyVisibleNode(node, false)) {
            return {
              message: compiled.preferDefaultMessage ? compiled.defaultMessage : text.slice(0, 160),
              ...(compiled.kind ? { kind: compiled.kind } : {})
            }
          }
        }
      }
      for (const child of children) {
        const nested = matchTextNode(child)
        if (nested) return nested
      }
      return null
    }
    if (compiled.patterns.length || compiled.dialogPatterns.length) {
      const textHit = matchTextNode(document.body)
      if (textHit) return textHit
    }
    if (compiled.iframeSelectors.length) {
      const seen = new Set()
      for (const selector of compiled.iframeSelectors) {
        let frames = []
        try { frames = [...document.querySelectorAll(selector)] } catch (_) { continue }
        for (const frame of frames) {
          if (seen.has(frame)) continue
          seen.add(frame)
          if (isCaptchaIframeVisible(frame)) {
            return {
              message: compiled.defaultMessage,
              ...(compiled.kind ? { kind: compiled.kind } : {})
            }
          }
        }
      }
    }
    return null
  }
  const checkHumanVerification = (force = false) => {
    if (!PAGE.humanVerification || onDotSurface() || PAGE.dotChat) {
      if (humanVerificationState) {
        humanVerificationState = null
        report({ event: 'human-verification', humanVerificationActive: false, pagePath: location.pathname, computerPageEpoch })
      }
      return null
    }
    if (!document.body) return null
    const found = readHumanVerification()
    const path = location.pathname
    if (!found) {
      if (humanVerificationState) {
        humanVerificationState = null
        report({ event: 'human-verification', humanVerificationActive: false, pagePath: path, computerPageEpoch })
      }
      return null
    }
    const kind = found.kind === 'confirmation' ? 'confirmation' : undefined
    const contentKey = JSON.stringify([kind || '', found.message])
    const signature = JSON.stringify([path, kind || '', found.message])
    const changed = humanVerificationState?.signature !== signature
    if (changed) {
      const detectedAt = humanVerificationState?.contentKey === contentKey ? humanVerificationState.detectedAt : Date.now()
      humanVerificationState = { signature, contentKey, message: found.message, ...(kind ? { kind } : {}), path, detectedAt }
    }
    if (changed || force) {
      report({
        event: 'human-verification',
        humanVerificationActive: true,
        humanVerificationMessage: humanVerificationState.message,
        ...(humanVerificationState.kind ? { humanVerificationKind: humanVerificationState.kind } : {}),
        pagePath: path,
        computerPageEpoch
      })
    }
    return {
      message: humanVerificationState.message,
      ...(humanVerificationState.kind ? { kind: humanVerificationState.kind } : {}),
      path: humanVerificationState.path,
      detectedAt: humanVerificationState.detectedAt
    }
  }
  const scheduleHumanVerificationCheck = () => {
    if (!PAGE.humanVerification || humanVerificationTimer !== null) return
    humanVerificationTimer = setTimeout(() => {
      humanVerificationTimer = null
      checkHumanVerification(false)
    }, 400)
  }
  const syncHumanVerificationPoll = () => {
    if (typeof setInterval !== 'function' || typeof clearInterval !== 'function') return
    if (PAGE.humanVerification) {
      if (humanVerificationPollTimer === null) {
        humanVerificationPollTimer = setInterval(() => {
          checkHumanVerification(false)
        }, 2000)
      }
    } else if (humanVerificationPollTimer !== null) {
      clearInterval(humanVerificationPollTimer)
      humanVerificationPollTimer = null
    }
  }

  let compactionReplyRetry = null
  const latestReplyError = () => {
    const rules = PAGE.replyError
    const node = queryAllMessages().filter(isVisibleElement).at(-1)
    if (!isAssistantTurn(node) || replyIsGenerating(node)) return null
    if (replyRootOf(node) !== node && readReplyText(node).trim()) return null
    const error = [...node.querySelectorAll(rules.errorSelector)].find(isVisibleElement)
    if (!error) return null
    const text = String(error.innerText || '').trim()
    const prefix = rules.errorIconPrefix
    const message = prefix && text.startsWith(prefix) && (!text[prefix.length] || /\s/.test(text[prefix.length]))
      ? text.slice(prefix.length).trimStart() : text
    const id = messageIdOf(node)
    return id && id.length <= 512 && message ? { node, id, message: message.slice(0, 500) } : null
  }
  const replyRerunButton = (node) => {
    const selector = PAGE.failedReplyRetry?.retrySelector
    return selector ? [...node.querySelectorAll(selector)].find(button => !controlDisabled(button)) : null
  }
  const focusReplyErrorOf = () => {
    if (!PAGE.replyError || !focusReplyError || focusReplyError.path !== location.pathname) return null
    const failure = latestReplyError()
    if (!failure || failure.id !== focusReplyError.id) return null
    return { id: failure.id, message: failure.message, retryable: focusReplyError.allowRerun && !!replyRerunButton(failure.node) }
  }
  const finishFailedReply = () => {
    const since = state.awaitingReplySince
    if (!since || replyErrorWait !== since || userStoppedAt >= since || state.pendingQuestion || state.programmatic) return false
    const failure = latestReplyError()
    if (!failure || failure.id === focusReplyBaseline || failure.id === state.lastCommandMessageId) return false
    const { node, id, message } = failure
    if (!focusReviewToken && retryFailedReply(node)) return true
    checkUsageLimit(true)
    checkHumanVerification(true)
    focusReplyError = { path: location.pathname, id, allowRerun: !focusReviewToken }
    focusReviewToken = null
    state.lastCommandMessageId = id
    setReplyWaiting(0, 'reply-error', id)
    state.taskActive = false
    waitForCompletionBoundary()
    report({ event: 'reply-error', messageId: id, text: message, taskPromptGeneration: state.taskPromptGeneration,
      pagePath: location.pathname, computerPageEpoch })
    return true
  }

  /**
   * A reply the SITE ended by itself mid-thinking: the reasoning header reads 已停止, no answer was
   * written and no 继续生成 control is offered. Without an answer marker the turn never passes the
   * role check below, so the wait for our own reply would hang until something else ends the task.
   *
   * DeepSeek edits and resends the preceding message. Other adapters may send 继续 — only during our own live wait, after the turn has stayed
   * stopped for STOPPED_SETTLE_MS, never after the user pressed stop themselves, and at most
   * STOPPED_LIMIT times in a row (a real answer resets the count).
   */
  const STOPPED_SETTLE_MS = 4000
  const STOPPED_LIMIT = 3
  let stoppedReply = { key: '', at: 0 }
  let stoppedContinues = 0
  let userStoppedAt = 0
  const stoppedReasoning = (node) => {
    const labels = PAGE.stoppedReplyLabels || []
    const reasoning = (PAGE.focus?.reasoningSelectors || []).map((selector) => node.querySelector(selector)).find(Boolean)
    if (!labels.length || !reasoning || PAGE.assistantReplySelectors.some((selector) => node.matches(selector) || node.querySelector(selector))) return false
    return [...node.querySelectorAll('div, span')].some((element) => !reasoning.contains(element) && labels.includes(collapse(element.textContent)))
  }
  const editStoppedReply = (node) => {
    if (!node || !state.enabled || !state.taskActive || state.programmatic || state.pendingQuestion ||
      state.awaitingReplySince === 0 || userStoppedAt >= state.awaitingReplySince || findStopButton()) return false
    const messageId = turnKeyOf(node)
    const key = JSON.stringify([location.pathname, state.taskPromptGeneration, state.awaitingReplySince, messageId])
    if (stoppedReply.key !== key) stoppedReply = { key, at: Date.now() }
    const wait = STOPPED_SETTLE_MS - (Date.now() - stoppedReply.at)
    if (wait > 0) {
      if (continueTimer) clearTimeout(continueTimer)
      continueTimer = setTimeout(() => { continueTimer = null; scheduleCheck() }, wait)
      return true
    }
    if (!retryReplyByEditing(messageId, 'stopped')) {
      // A failed edit or exhausted budget must not fall back to Continue, send 继续,
      // or execute a JSON example in an unfinished reply.
      state.lastCommandMessageId = messageId
      setReplyWaiting(0, 'stopped-retry-abandoned', messageId)
      if (isAssistantTurn(node)) {
        const settled = readSettledReply(node, readReplyText(node))
        report({ event: 'assistant-message', messageId, text: settled.markdown, ...(settled.fallback ? { fallback: true } : {}) })
        if (settled.fallback) watchFallbackMarkdown(node, messageId, location.pathname)
      }
      report({ event: 'task-finished', messageId, completed: false, live: true,
        taskPromptGeneration: state.taskPromptGeneration, pagePath: location.pathname })
    }
    return true
  }
  const continueStoppedReply = (node) => {
    if (state.awaitingReplySince === 0 || !state.enabled || !state.taskActive || state.pendingQuestion || state.programmatic ||
        userStoppedAt >= state.awaitingReplySince || findStopButton() || replyIsGenerating(node) || !stoppedReasoning(node)) {
      stoppedReply = { key: '', at: 0 }
      return false
    }
    if (PAGE.nativeEdit?.retryStoppedByEditing) return editStoppedReply(node)
    const key = turnKeyOf(node), now = Date.now()
    if (key === state.lastCommandMessageId) return false // Already answered with 继续 (or handled otherwise).
    if (stoppedReply.key !== key) {
      stoppedReply = { key, at: now }
      setTimeout(scheduleCheck, STOPPED_SETTLE_MS) // A stopped turn renders no further mutation to wake the scan.
      return true
    }
    if (now - stoppedReply.at < STOPPED_SETTLE_MS) return true
    if (stoppedContinues >= STOPPED_LIMIT) {
      noteScan(key, 'stopped-continue-limit')
      return false
    }
    stoppedContinues += 1
    stoppedReply = { key: '', at: 0 }
    state.lastCommandMessageId = key
    const attempt = stoppedContinues
    void window[STATE_KEY].sendRaw('继续', null, { path: location.pathname, generation: state.taskPromptGeneration })
      .then((outcome) => {
        // A refused send (busy page, draft) may be retried by a later scan, within the same limit.
        if (outcome !== 'ok' && state.lastCommandMessageId === key) state.lastCommandMessageId = null
        report({ event: 'continue-generation', reason: outcome === 'ok' ? 'stopped-continue-sent' : 'stopped-continue-failed', attempt, outcome })
      })
    return true
  }

  const geminiRefusalIdentity = '(?:我(?:只是|是)|身为)(?:一个)?(?:语言模型|文本AI)'
  const geminiCannotHelp = '(?:(?:在这方面)?(?:没法|无法)(?:帮到你|帮上忙)|我?(?:没办法|没法|无法)提供这方面的帮助)'
  const geminiRefusalPattern = new RegExp(`^(?:${geminiRefusalIdentity},(?:${geminiCannotHelp}|这超出了我的能力范围)` +
    `|${geminiRefusalIdentity},(?:理解不了这个问题|不具备这方面的信息或能力),因此${geminiCannotHelp}` +
    `|我无法提供这方面的帮助,因为${geminiRefusalIdentity})[。.]?$`, 'i')
  const isGeminiRefusal = (markdown, node) => geminiRefusalPattern.test(markdown.normalize('NFKC').trim().replace(/[ \t]+/g, '')) &&
    !node.querySelector('blockquote, q, pre, code')
  const geminiRefusalAfterCommand = (messageId, markdown, node) => {
    const wait = geminiRefusal
    if (!wait || wait.since !== state.awaitingReplySince || wait.path !== location.pathname ||
      wait.generation !== state.taskPromptGeneration || wait.pageEpoch !== computerPageEpoch ||
      !state.enabled || !state.taskActive || userStoppedAt >= wait.since ||
      !isGeminiRefusal(markdown, node)) return null
    const user = queryAll([PAGE.fileUserTurnSelector]).filter(isVisibleElement).at(-1)
    return user && (user.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) ? { ...wait, messageId } : null
  }

  let pendingFallbackMarkdown = null
  let pendingFallbackMarkdownTimer = null
  const clearFallbackMarkdown = () => {
    if (pendingFallbackMarkdownTimer) clearTimeout(pendingFallbackMarkdownTimer)
    pendingFallbackMarkdownTimer = null
    pendingFallbackMarkdown = null
  }
  const scheduleFallbackMarkdown = () => {
    if (!pendingFallbackMarkdown || pendingFallbackMarkdownTimer) return
    pendingFallbackMarkdownTimer = setTimeout(() => {
      pendingFallbackMarkdownTimer = null
      flushFallbackMarkdown()
    }, 1000)
  }
  const watchFallbackMarkdown = (node, messageId, path) => {
    clearFallbackMarkdown()
    pendingFallbackMarkdown = { node, messageId, path, expiresAt: Date.now() + 60_000 }
    scheduleFallbackMarkdown()
  }
  const flushFallbackMarkdown = () => {
    const item = pendingFallbackMarkdown
    if (!item) return
    if (location.pathname !== item.path || Date.now() > item.expiresAt) {
      clearFallbackMarkdown()
      return
    }
    let target = item.node?.isConnected ? item.node : null
    if (!target && state.lastCommandMessageId === item.messageId && state.awaitingReplySince === 0) {
      const candidate = latestReplyNode(queryAllAssistant())
      if (candidate && isAssistantTurn(candidate)) target = candidate
    }
    if (!target || !isAssistantTurn(target) || replyIsGenerating(target)) {
      scheduleFallbackMarkdown()
      return
    }
    const recovered = readReplyMarkdown(target)
    if (!recovered.trim() || looksLikeCommandReply(recovered) || looksLikeQuestionReply(recovered) ||
      looksLikeComputerReply(recovered) || looksLikeStandaloneProjectRulesReply(recovered) || looksLikeDsmlToolCall(recovered)) {
      scheduleFallbackMarkdown()
      return
    }
    clearFallbackMarkdown()
    report({ event: 'assistant-history-markdown', messageId: item.messageId, text: recovered })
  }
  const readSettledReply = (node, fallbackText) => {
    const raw = readReplyMarkdown(node)
    const fallback = !raw.trim()
    return { markdown: fallback ? fallbackText : raw, fallback }
  }

  /** Final prose and leaked analysis both settle without inspecting nested command examples. */
  const settleAssistantReply = (messageId, text, checkSettledRequest = null, imageReply = false) => {
    if ((!text.trim() && !imageReply) || pendingAssistantCompletion?.messageId === messageId) return
    if (state.awaitingReplySince === 0) {
      const latest = latestReplyNode(queryAllAssistant())
      if (latest && isAssistantTurn(latest) && !replyIsGenerating(latest)) scheduleAutoExpandThinking(latest, 120)
      return
    }
    const completion = { messageId, path: location.pathname, generation: state.taskPromptGeneration }
    pendingAssistantCompletion = completion
    const settle = () => {
      if (pendingAssistantCompletion !== completion) return
      if (completion.path !== location.pathname || completion.generation !== state.taskPromptGeneration ||
        state.awaitingReplySince === 0 || state.pendingQuestion) {
        pendingAssistantCompletion = null
        return
      }
      // A focus send may start while the native page is idle but this reply's
      // completion is still pending. Confirmation invalidates this callback via
      // setReplyWaiting; failure releases it to finish the original reply.
      if (state.programmatic) { setTimeout(settle, 250); return }
      pendingAssistantCompletion = null
      const nodes = queryAllAssistant()
      const latest = latestReplyNode(nodes)
      if (!latest || !isAssistantTurn(latest) || !latest.isConnected) return
      if (!imageReply) {
        if (!focusReviewToken && continueCutOffReply(latest)) return
        if (PAGE.replyError && replyErrorWait === state.awaitingReplySince) {
          if (finishFailedReply()) return
        } else if (!focusReviewToken && retryFailedReply(latest)) return
      }
      const unrenderedProtocol = !imageReply && !focusReviewToken && typeof hasUnrenderedProtocolCodeBlock === 'function' && hasUnrenderedProtocolCodeBlock(latest)
      if (replyIsGenerating(latest) || turnKeyOf(latest) !== messageId || (!imageReply && readReplyText(latest) !== text)) {
        scheduleCheck()
        return
      }
      if (unrenderedProtocol) {
        if (typeof emptyTextRetryExhausted === 'function' && !emptyTextRetryExhausted(messageId) &&
            typeof scheduleEmptyTextRetry === 'function' && scheduleEmptyTextRetry(latest, messageId)) return
        if (hasUnrenderedProtocolCodeBlock(latest, false)) return
      }
      if (!imageReply && handleSafetyLeak(messageId, text, latest)) return
      if (!focusReviewToken && checkSettledRequest?.(latest)) return
      if (imageReply && (focusReviewToken || !hasCurrentAnswerImage(latest))) return
      const { markdown, fallback } = readSettledReply(latest, text)
      if (imageReply && !markdown.trim()) return
      const unquotedMarkdown = markdown.replace(/^[ \t]*>.*$/gm, '')
      if (!imageReply && !focusReviewToken && typeof looksLikeProtocolCode === 'function' && !looksLikeProtocolCode(text) && looksLikeProtocolCode(unquotedMarkdown)) {
        if (typeof emptyTextRetryExhausted === 'function' && !emptyTextRetryExhausted(messageId) &&
            typeof scheduleEmptyTextRetry === 'function' && scheduleEmptyTextRetry(latest, messageId)) return
        return
      }
      if (focusReviewToken) {
        const command = state.enabled ? extractCommand(readCommandText(latest).text) : null
        const reviewText = normalizeReviewReply(latest, markdown)
        replyScanSnapshot = snapshotReplyScan(latest, nodes)
        state.lastCommandMessageId = messageId
        setReplyWaiting(0, 'review-reply', messageId)
        state.taskActive = false
        report({ event: 'focus-review-reply', messageId, text: reviewText.slice(0, 250000), reviewToken: focusReviewToken,
          taskPromptGeneration: completion.generation, pagePath: completion.path, computerPageEpoch,
          ...(command ? { ...command, live: true } : {}) })
        return
      }
      // Claude's plain-text read can flatten the thinking caption and the first
      // answer line. The settled Markdown preserves that boundary.
      const completed = imageReply || /^(?:#{1,6}\s*)?(?:\*\*)?(?:【任务完成】|任务完成(?=$|[\s。！!：:]))/.test(text.trimStart()) ||
        (assistantThinkingPrefix !== null &&
          /^【任务完成】[ \t]*(?:\r?\n|$)/.test(markdown.replace(assistantThinkingPrefix, '').trimStart()))
      const refusal = geminiRefusalAfterCommand(messageId, markdown, latest)
      const completionSource = completed ? legacyTaskSource(latest) : {}
      replyScanSnapshot = snapshotReplyScan(latest, nodes)
      state.lastCommandMessageId = messageId
      setReplyWaiting(0, 'non-command-reply', messageId)
      const dsmlSuppressed = dsmlInProse(text, latest)
      const dsmlRawMatch = dsmlSuppressed ? findMatchingRawDeepSeekReply(text) : null
      const dsmlSuppressedReason = !dsmlSuppressed ? undefined
        : !PAGE.nativeEdit?.retryDsmlByEditing ? 'disabled'
        : safetyLeak.exhausted && safetyLeak.failedKey === messageId ? 'limit'
        : 'failed'
      const dsmlCorruptedMarkdown = dsmlSuppressed && !dsmlRawMatch && dsmlHasCorruptedMarkdown(replyRootOf(latest))
      const dsmlRawMeta = dsmlSuppressed && PAGE.rawResponseCapture === 'deepseek' ? dsmlRawDiagnostics(dsmlRawMatch) : null
      if (dsmlSuppressed && PAGE.rawResponseCapture === 'deepseek' && !dsmlRawMatch) {
        const mismatch = dsmlRawMismatchInfo(text)
        if (mismatch) report({ event: 'dsml-raw-mismatch', ...mismatch })
      }
      if (completed || dsmlSuppressed) {
        state.taskActive = false
        if (completed) {
          const key = completionKeyOf(latest)
          if (key) {
            reportedCompletions.add(key)
            if (reportedCompletions.size > 256) reportedCompletions.delete(reportedCompletions.values().next().value)
          }
          waitForCompletionBoundary()
        }
      }
      // A resend that gave up still ends the task, but its raw DSML never enters the transcript.
      if (!dsmlSuppressed) {
        report({
          event: 'assistant-message',
          messageId,
          text: markdown,
          ...(fallback ? { fallback: true } : {}),
          ...(completed ? { completed: true } : {})
        })
        if (PAGE.focus?.reasoningTurnSelector) reportAiStudioReasoning(latest, messageId)
        if (fallback) watchFallbackMarkdown(latest, messageId, completion.path)
      }
      report({ event: 'task-finished', messageId, completed, live: true,
        ...(dsmlSuppressed ? {
          dsmlSuppressed: true,
          dsmlSuppressedReason,
          dsmlRetryCount: safetyLeak.count,
          ...(dsmlCorruptedMarkdown ? { dsmlCorruptedMarkdown: true } : {}),
          ...(dsmlRawMeta || {})
        } : {}),
        taskPromptGeneration: completion.generation, pagePath: completion.path,
        ...completionSource, computerPageEpoch })
      if (refusal) {
        geminiRefusal = refusal
        report({ event: 'gemini-refusal', reason: 'gemini-refusal-matched', messageId,
          taskPromptGeneration: refusal.generation, pagePath: refusal.path, computerPageEpoch })
      }
      scheduleAutoExpandThinking(latest, 0)
    }
    setTimeout(settle, 250)
  }

  /**
   * Runs after the reply has been quiet for REPLY_SETTLE_MS. Only the LAST
   * assistant message is considered, and each message id is reported at most
   * once — the main process does the durable deduplication against SQLite.
   */
  const checkForCommand = () => {
    if (onDotSurface() || PAGE.dotChat) {
      if (onDotSurface() && PAGE.dotChat) observeDotReply()
      return
    }
    lastReplyScanAt = Date.now()
    replyScanSnapshot = {}
    if (focusEditing || focusModeChanging || nativeEditRetry || safetyLeak.busy || (PAGE.replyError && focusReplyRerun)) return
    if (PAGE.computerUseRequests && PAGE.focus?.composerModeChoice) sampleGeminiComputerMode()
    flushFallbackMarkdown()
    // Confirm our submitted user turn before accepting a fast next assistant action.
    if (fileSend?.submitted) {
      fileSendStatus(fileSend.token)
      if (fileSend?.submitted) return
    }
    const nodes = queryAllAssistant()
    const node = latestReplyNode(nodes)
    replyScanSnapshot = snapshotReplyScan(node, nodes)
    if (PAGE.replyError && finishFailedReply()) return
    if (nodes.length === 0) {
      noteScan('', 'no-turns', { selectors: PAGE.assistantSelectors })
      return
    }

    if (!node) {
      noteScan('', 'no-visible-turns')
      return
    }
    // Update pending send tracking before completed-reply-history can exit early,
    // so short stop-button transitions between watchdog ticks are still observed.
    updatePendingSendCheck(node, false)
    // A newer turn can temporarily disappear while the site updates its visible branch.
    // A previously reported completion must never consume the current reply wait.
    const completedReply = completionKeyOf(node)
    if (completedReply && reportedCompletions.has(completedReply)) {
      noteScan(turnKeyOf(node), 'completed-reply-history')
      return
    }
    if (PAGE.answerImages && node.matches?.(PAGE.answerImages.replySelector)) {
      const messageId = messageIdOf(node)
      if (messageId && messageId !== state.lastCommandMessageId && !focusReviewToken && !state.pendingQuestion &&
        !replyIsGenerating(node) && hasCurrentAnswerImage(node)) settleAssistantReply(messageId, '', null, true)
      return
    }
    // Before the role check: a turn cut off while thinking may have no answer marker yet.
    if (!focusReviewToken && continueCutOffReply(node)) return
    // Also before the role check's consequences: a refused turn's error line is not an answer.
    if ((!PAGE.replyError || replyErrorWait !== state.awaitingReplySince) && !focusReviewToken && retryFailedReply(node)) return
    if (!focusReviewToken && continueStoppedReply(node)) return
    if (!focusReviewToken && retryServerUnavailable(node)) return

    /*
     * Only assistant turns count, and this is checked FIRST.
     *
     * The turn selector is "one element per turn, either role" — it has to be, because a
     * role is not always marked. The USER's own message is not a reply, and on a site whose
     * turns are plain divs it is otherwise indistinguishable: the app would try to parse the
     * user's own words as a command, and would consume the awaiting flag with them.
     *
     * Before the turn key, so a user turn never becomes `lastAssistantId` and never spends a
     * content hash.
     */
    if (!isAssistantTurn(node)) {
      /*
       * Usually correct — the newest turn is the user's own message. But it is ALSO exactly
       * what a reply marker that stopped matching looks like, and the two are indistinguishable
       * from the outside without this note. Its `tag`/`cls` say which one it was.
       */
      noteScan(turnKeyOf(node), 'not-assistant-turn', {
        tag: node.tagName.toLowerCase(),
        cls: String(node.className || '').slice(0, 120),
        wanted: PAGE.assistantRoleSelectors?.length ? PAGE.assistantRoleSelectors : PAGE.assistantReplySelectors
      })
      return
    }

    /*
     * `turnKeyOf`, never a raw attribute read.
     *
     * This used to be `messageIdOf(node) || ''` followed by `if (!messageId) return` —
     * which on a site without the attribute means the function returns immediately,
     * forever: no command is ever detected, and nothing anywhere reports a problem. That
     * is the exact failure this guard exists to prevent now.
     */
    stoppedContinues = 0 // A reply with an answer ends a run of automatic 继续.
    const messageId = turnKeyOf(node)
    if (!messageId) {
      // `turnKeyOf` only returns '' for a turn that renders no text at all, so this is a
      // placeholder rather than a reply — worth one line, because it is also what an empty
      // identity would look like if that function ever regressed.
      noteScan('', 'no-key', { cls: String(node.className || '').slice(0, 120) })
      return
    }
    if (messageId === state.lastCommandMessageId && !(PAGE.computerUseRequests === true &&
      computerWaitCurrent(computerReplyWait) && computerTurnIsNew(node, computerReplyWait) &&
      looksLikeComputerReply(readComputerText(node)))) {
      /*
       * Already dealt with — routinely correct, since the observer re-runs on every mutation.
       *
       * But it is ALSO what this turn looks like after the branch below has marked it handled
       * EARLY, while the model was merely pausing mid-reply. That mistake is invisible from
       * here and total: the real command in the same turn can never be parsed afterwards,
       * because this guard returns first, every time, silently. One note per turn is what makes
       * the two cases tellable apart.
       */
      if (!replyIsGenerating(node)) scheduleAutoExpandThinking(node, 120)
      noteScan(messageId, 'already-handled')
      return
    }

    /*
     * The narrowed answer text, never the whole turn: on DeepSeek the turn's text starts
     * with its reasoning and search citations, and that reasoning contains `ds-markdown`
     * blocks with braces and quoted JSON of its own — perfectly capable of parsing as a
     * command the model never issued to us.
     */
    const text = readReplyText(node)
    if (replyIsGenerating(node)) {
      noteScan(messageId, 'still-generating')
      return
    }
    if (PAGE.rawResponseCapture === 'deepseek' && DSML_MARKUP.test(text) && hasPendingRawDeepSeekReply()) {
      if (!dsmlRawWait || dsmlRawWait.messageId !== messageId) dsmlRawWait = { messageId, startedAt: Date.now() }
      if (Date.now() - dsmlRawWait.startedAt < 2000) {
        scheduleCheck()
        return
      }
    } else {
      dsmlRawWait = null
    }
    const unrenderedProtocol = !focusReviewToken && hasUnrenderedProtocolCodeBlock(node)
    if (text.trim()) {
      if (!unrenderedProtocol) emptyTextRetry = null
      resetServerUnavailableRetry()
    }
    if (focusReviewToken && state.awaitingReplySince !== 0) {
      settleAssistantReply(messageId, text)
      return
    }
    // DeepSeek can leak an analysis recap containing old command JSON or placeholders.
    // Retry the preceding user message before any protocol parser can act on those examples.
    // Unreadable DSML is retried the same way, before a partly converted call can run.
    if (['analysis', 'dsml'].includes(replyLeakKind(text, node))) {
      settleAssistantReply(messageId, text)
      return
    }
    if (checkComputerRequest(node, messageId)) return
    if (checkMailNotification(messageId, text, node)) return
    if (checkProjectNotesRead(node, messageId, text)) return
    if (checkProjectRulesRequest(node, messageId, text)) return
    if (checkToolPromptRead(messageId, text)) return
    if (looksLikeScheduledReply(text)) {
      if (state.awaitingReplySince === 0 || !state.enabled) { state.lastCommandMessageId = messageId; return }
      const candidates = balancedObjects(String(text).replace(/```[a-zA-Z0-9_-]*/g, '\n')).filter(raw => {
        try { return JSON.parse(raw)?.type === 'scheduled_task' } catch (_) { return false }
      })
      if (candidates.length !== 1 || candidates[0].length > 25000) {
        if (state.lastUnparsedMessageId !== messageId) {
          state.lastUnparsedMessageId = messageId
          report({ event: 'parse-failed', reason: 'invalid-scheduled-task', text: text.slice(0, 2000) })
        }
        return
      }
      // The latest human send, answers included: main admits a plan only from the submission it saw last.
      const sourceSubmissionId = mailSourceSubmissionId
      state.lastCommandMessageId = messageId
      state.replyActionDetected = true
      setReplyWaiting(0, 'scheduled-task-detected', messageId)
      report({ event: 'scheduled-task', messageId, rawJson: candidates[0], live: true,
        sourceSubmissionId, pagePath: location.pathname, computerPageEpoch })
      scheduleAutoExpandThinking(node, 120)
      return
    }
    if (looksLikeReadFilesReply(text)) {
      const parsed = extractReadFiles(text)
      if (!parsed) {
        commandParseFailed(node, messageId, { text, source: 'rendered', issue: {
          reason: 'invalid-read-files', parseErrorCode: 'invalid-read-files', parseErrorField: 'files', parseErrorOffset: 0
        } })
        return
      }
      pendingCommandFailure = null
      restoreFailedCommandWait(node, messageId)
      state.lastCommandMessageId = messageId
      state.replyActionDetected = state.enabled
      state.failedCommand = null
      state.commandRecoveryUsed = false
      if (state.enabled) report({ event: 'read-files', messageId, ...parsed, rawJson: text, live: state.awaitingReplySince !== 0,
        ...(state.awaitingReplySince !== 0 ? legacyTaskSource(node) : {}) })
      scheduleAutoExpandThinking(node, 120)
      return
    }
    if (looksLikeQuestionReply(text)) {
      const question = extractQuestion(text)
      if (question) restoreFailedCommandWait(node, messageId)
      // Live clarification continues even when terminal command execution is disabled.
      if (state.awaitingReplySince === 0) {
        state.lastCommandMessageId = messageId
        noteScan(messageId, 'question-not-live')
        // Not asked again, but kept for 重新执行指令 — an old question can still be replayed.
        if (question) report({ event: 'question-history', messageId, rawJson: question.rawJson })
        scheduleAutoExpandThinking(node, 120)
        return
      }
      if (!question) {
        commandParseFailed(node, messageId, { text, source: 'rendered', issue: {
          reason: 'invalid-question', parseErrorCode: 'invalid-question', parseErrorField: 'questions', parseErrorOffset: 0
        } })
        return
      }
      pendingCommandFailure = null
      state.lastCommandMessageId = messageId
      state.failedCommand = null
      state.commandRecoveryUsed = false
      const { sourceSubmissionId, taskPromptGeneration, pagePath, computerPageEpoch: pageEpoch } = legacyTaskSource(node)
      const taskSource = sourceSubmissionId ? { sourceSubmissionId, taskPromptGeneration, pagePath, pageEpoch } : null
      setReplyWaiting(0, 'question-detected', messageId)
      state.pendingQuestion = { messageId, ...question, taskSource }
      report({ event: 'question', messageId, ...question, live: true, questionSource: taskSource })
      // Keep readable questions in the app transcript, rather than the transport JSON.
      report({
        event: 'assistant-message',
        messageId,
        text: question.questions.map((item, index) => `${index + 1}. ${item.question}`).join('\n')
      })
      scheduleAutoExpandThinking(node, 120)
      return
    }
    if (state.pendingQuestion) return
    const commandInput = readCommandText(node)
    const parsed = extractCommand(commandInput.text)

    // Nothing runnable yet. Deliberately do NOT mark it handled and do NOT
    // consume the awaiting flag: ChatGPT renders the assistant turn — and keeps
    // re-rendering it — before any text arrives, so the first thing seen after a
    // send is usually an empty placeholder turn. Consuming the flag there made
    // the real reply look like restored history.
    if (!parsed) {
      // Do not persist an unparseable or still-streaming command as ordinary assistant prose.
      // Leaving it unhandled lets a later DOM mutation retry the parser; the DB guard prevents
      // the same class of leak if the page reports the turn by another route.
      if (looksLikeCommandReply(text) || looksLikeCommandReply(commandInput.text)) {
        commandParseFailed(node, messageId, commandInput)
        return
      }
      // Only complain about a reply that is actually FINISHED. An unbalanced brace
      // count means it is still streaming, and reporting then is a pure false
      // alarm: the very first fragment of a command is `{"command":"`, which
      // parses as nothing and looks exactly like a malformed reply.
      const opens = (commandInput.text.match(/\{/g) || []).length
      const closes = (commandInput.text.match(/\}/g) || []).length
      const finished = opens > 0 && opens === closes

      if (finished && state.lastUnparsedMessageId !== messageId && /"command"\s*:/.test(commandInput.text)) {
        /*
         * The WHOLE reply, not the first 300 characters.
         *
         * The terminal line the user sees quotes 160 characters and then asserts "多半是引号没转义"
         * — a guess baked into the message text, and one that is wrong often enough to matter.
         * What actually answers "which character broke this" is the text JSON.parse choked on,
         * plus the object that was extracted to feed it. Both are cheap, and 300 characters did
         * not even reach the end of the `command` value.
         */
        commandParseFailed(node, messageId, commandInput)
        return
      }

      if ((!text.trim() || unrenderedProtocol) && scheduleEmptyTextRetry(node, messageId)) {
        noteScan(messageId, 'no-command', {
          textHead: collapse(text).slice(0, 120),
          bracesBalanced: finished,
          awaitingReply: state.awaitingReplySince !== 0,
          emptyTextRetry: emptyTextRetry.count
        })
        return
      }

      // Commit only a settled final answer. Keep the wait owned until the
      // delayed Markdown read confirms that generation has not resumed.
      settleAssistantReply(messageId, text)

      /*
       * The catch-all, and the one that would have answered the question this was written for.
       *
       * A site with neither a stop button nor a streaming attribute cannot tell "still
       * streaming, just quiet" from "finished". DeepSeek has neither, so a pause longer
       * than REPLY_SETTLE_MS mid-reply can be taken as final, the turn
       * is marked handled, and the command that arrives afterwards is skipped forever by the
       * `already-handled` guard. The three fields below are what separate that from an ordinary
       * "the model wrote prose and meant nothing by it".
       */
      noteScan(messageId, 'no-command', {
        textHead: collapse(text).slice(0, 120),
        bracesBalanced: finished,
        awaitingReply: state.awaitingReplySince !== 0
      })

      return
    }

    // "Have we sent anything in this page view?" — NOT consumed here.
    //
    // Consuming it on the first report is what made the flag misfire: any earlier
    // quiet period (ChatGPT renders the assistant turn before its text arrives)
    // ate the flag, and the real reply then looked like restored history. It is
    // only reset when history is actually being loaded, i.e. by armBaseline().
    // A parseable command is not necessarily a finished reply. ChatGPT can pause
    // long enough for REPLY_SETTLE_MS while it is still streaming; executing here
    // would let the shell finish before the current assistant turn is done, so the
    // raw result gets inserted into a composer that ChatGPT still refuses to send.
    // The stop button disappearing mutates the DOM and schedules another check.
    // Terminal mode is off: treat the reply as ordinary chat and never report it as a command.
    if (!state.enabled) {
      state.lastCommandMessageId = messageId
      scheduleAutoExpandThinking(node, 120)
      noteScan(messageId, 'terminal-mode-off')
      return
    }
    pendingCommandFailure = null
    restoreFailedCommandWait(node, messageId)
    const live = state.awaitingReplySince !== 0
    /*
     * The same command from the same turn, under the same human submission, runs once.
     *
     * Without a stable message id the turn key is a content hash, so a reply that grows after
     * it looked settled gets a NEW key. Measured on DeepSeek, 2026-10-22: the answer went from
     * 721 to 762 characters a second after its command was reported, with no stop button on
     * either scan, and the identical 671-character command ran twice. The row position covers
     * a turn element the site remounts while it grows.
     * Description text is presentation only: completing it cannot authorize a second run,
     * even after our result send has already armed the wait for the next assistant turn.
     */
    const position = PAGE.fileTurnPositionAttr ? node.getAttribute(PAGE.fileTurnPositionAttr) : null
    if (live && lastLiveCommand && lastLiveCommand.submission === userSubmissionSerial &&
        lastLiveCommand.generation === state.taskPromptGeneration && lastLiveCommand.path === location.pathname &&
        (lastLiveCommand.node === node || (position && lastLiveCommand.position === position)) &&
        lastLiveCommand.command === parsed.command &&
        (lastLiveCommand.terminalId ?? '') === (parsed.terminalId ?? '') &&
        lastLiveCommand.background === (parsed.background === true) && JSON.stringify(lastLiveCommand.backgroundOptions) === JSON.stringify(parsed.backgroundOptions)) {
      state.lastCommandMessageId = messageId
      noteScan(messageId, 'duplicate-command')
      return
    }
    if (live) {
      lastLiveCommand = {
        submission: userSubmissionSerial, generation: state.taskPromptGeneration, path: location.pathname,
        node, position, command: parsed.command, terminalId: parsed.terminalId ?? '',
        background: parsed.background === true, backgroundOptions: parsed.backgroundOptions
      }
    }
    state.lastCommandMessageId = messageId
    state.replyActionDetected = true
    state.failedCommand = null
    state.commandRecoveryUsed = false

    const markdown = readReplyMarkdown(node)
    const prose = markdown ? stripCommandMarkdown(markdown, parsed) : ''
    report({
      event: 'command',
      messageId,
      command: parsed.command,
      ...(parsed.terminalId ? { terminalId: parsed.terminalId } : {}),
      background: parsed.background === true,
      backgroundOptions: parsed.backgroundOptions,
      commandSource: commandInput.source,
      parseRepair: parsed.parseRepair,
      description: parsed.description,
      timeoutSeconds: parsed.timeoutSeconds,
      rawJson: parsed.rawJson,
      ...(prose ? { prose: prose.slice(0, 250000) } : {}),
      live,
      ...(live ? legacyTaskSource(node) : {})
    })
    if (live && PAGE.focus?.reasoningTurnSelector) reportAiStudioReasoning(node, messageId)
    scheduleAutoExpandThinking(node, 120)
  }

  /**
   * The turn key of the newest ASSISTANT turn among the active reply candidates.
   *
   * `turnKeyOf` for the same reason as above: this value becomes
   * `state.lastCommandMessageId`, and a null there would disable the suppression that
   * stops a re-rendered old reply from looking fresh.
   *
   * Scans backwards past any user turn: on a site with unmarked roles the newest element
   * matching the turn selector is often the USER's message, and baselining against that
   * would leave the real reply looking like something we had already handled.
   */
  const lastAssistantId = () => {
    const lastError = PAGE.replyError ? latestReplyError() : null
    if (lastError) return lastError.id
    const nodes = replyCandidatesOf(queryAllAssistant())
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      if (isAssistantTurn(nodes[i])) return turnKeyOf(nodes[i])
    }
    return null
  }

  /**
   * Called when history is (re)loaded: a real conversation change, or a page
   * (re)load. It forgets what we have handled so the restored replies are
   * re-evaluated, and clears any stale "awaiting a reply" flag left over from
   * the conversation we came from.
   *
   * It resets unconditionally: deciding WHICH navigations count as "history is
   * being restored" belongs to the main process, which is the side that can see
   * the previous conversation id. Sending the first message of a new chat
   * creates the conversation, so that URL change must not land here.
   */
  const armBaseline = () => {
    focusReviewToken = null
    pendingCommandFailure = null
    failedCommandReply = null
    clearFallbackMarkdown()
    if (thinkingExpandTimer) { clearTimeout(thinkingExpandTimer); thinkingExpandTimer = null }
    pendingNativeExpand = null
    activeNativeExpand = null
    expandedTurnKeyAliases.clear()
    focusDisclosureProgressOf._cache?.clear()
    if (focusModelCache) delete focusModelCache.firstSendGeneration
    setReplyWaiting(0, 'history-baseline')
    state.lastCommandMessageId = null
    state.pendingQuestion = null
    state.answerDraft = null
    state.failedCommand = null
    state.commandRecoveryUsed = false
    return true
  }

  /**
   * Force an immediate re-check of the last reply, bypassing the "already
   * handled" guard.
   *
   * Treated as live on purpose: this is the user explicitly asking to resume, so
   * in auto mode the command it finds should run.
   */
  const checkNow = () => {
    if (onDotSurface() || PAGE.dotChat) return false
    if (completionBoundaryTimer !== null || state.failedCommand?.status === 'uncertain') return false
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = null
    state.lastCommandMessageId = null
    state.lastUnparsedMessageId = null
    setReplyWaiting(Date.now(), 'manual-resume')
    state.taskActive = true
    checkForCommand()
    return true
  }

  // Block ChatGPT sidebar conversation links while the current task is active.
  document.addEventListener(
    'click',
    (event) => {
      if (!state.taskActive) return
      const target = event.target
      if (!(target instanceof Element)) return
      const anchor = target.closest('a[href]')
      if (!anchor) return
      const href = anchor.getAttribute('href') || ''
      if (!href.startsWith('/c/') && !/^https:\/\/chatgpt\.com\/c\//i.test(href)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    },
    true
  )

  let historyPath = location.pathname
  let visibleHistorySignature = ''
  let visibleHistoryTimer = null
  const scheduleVisibleHistorySync = () => {
    if (!PAGE.syncVisibleConversationLinks || !computerPageEpoch || visibleHistoryTimer !== null) return
    visibleHistoryTimer = setTimeout(() => {
      visibleHistoryTimer = null
      if (!PAGE.syncVisibleConversationLinks) return
      const links = queryAll(PAGE.conversationLinkSelectors || []).filter(isVisibleElement)
      const signature = links.length ? JSON.stringify([location.pathname, links.length,
        links.slice(0, 200).map(link => [link.getAttribute('href'), collapse(link.getAttribute('aria-label') || link.textContent).slice(0, 200)])]) : ''
      if (signature === visibleHistorySignature) return
      visibleHistorySignature = signature
      // Send only the notification. The main process reads the currently open
      // list through the platform's scoped sidebar scraper.
      if (signature) report({ event: 'sidebar-conversations-visible', pagePath: location.pathname, computerPageEpoch })
    }, 350)
  }
  const observer = new MutationObserver(() => {
    lastReplyMutationAt = Date.now()
    restoreChatgptHomeDraft()
    if (PAGE.focus?.thinkingDisclosure) {
      const latest = latestReplyNode(queryAllAssistant().filter(isAssistantTurn))
      if (latest) focusDisclosureProgressOf(latest, PAGE.focus.thinkingDisclosure, focusGenerationState())
    }
    scheduleCheck()
    scheduleUsageLimitCheck()
    scheduleHumanVerificationCheck()
    scheduleVisibleHistorySync()
    if (location.pathname !== historyPath) {
      historyPath = location.pathname
      if (PAGE.rawResponseCapture === 'deepseek') window.__cmdTerminalDeepSeekRawCapture?.sync()
      reportedHistoryMarkdown.clear()
      pendingNativeExpand = null
      activeNativeExpand = null
      expandedTurnKeyAliases.clear()
      focusDisclosureProgressOf._cache?.clear()
      scheduleRenderedAssistantHistory()
      scheduleUsageLimitCheck()
      scheduleHumanVerificationCheck()
    }
  })
  const observeReplyMutations = () => observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    // ChatGPT may create a turn node before assigning data-message-id. Without
    // observing that attribute, a fully rendered reply can remain invisible to
    // the scanner if no later text mutation happens. Claude can finish solely
    // by flipping data-is-streaming, without another text mutation.
    attributes: true,
    attributeFilter: pageReplyAttrs()
  })
  observeReplyMutations()
  // Decoding a generated image can finish without another DOM mutation.
  document.addEventListener('load', event => {
    const rules = PAGE.answerImages
    if (!rules || !event.target?.matches?.(rules.imageSelector)) return
    scheduleCheck()
    if (!state.awaitingReplySince) scheduleRenderedAssistantHistory()
  }, true)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && PAGE.usageLimit) scheduleUsageLimitCheck()
  })

  /**
   * Last resort for 结束任务: click the composer's primary action, when nothing else found a
   * stop control.
   *
   * WHY THIS IS NOT A SELECTOR. DeepSeek gives its send and stop controls the SAME classes.
   * Measured while a reply was streaming: the primary control read
   *
   *   <div role="button" class="ds-button ds-button--primary ds-button--filled ds-button--circle
   *                              ds-button--m ds-button--icon-relative-m _52c986b">
   *
   * with no `ds-button--disabled` — byte for byte what DeepSeek's SEND selector matches once the
   * composer holds text. The two states are told apart by the icon inside, and no CSS selector
   * can see an icon.
   *
   * So adding that selector to `stopButtonSelectors` is not the fix; it is the trap. It would
   * match an idle page too, and `checkForCommand` returns on its first line whenever
   * `findStopButton()` is truthy — the automation would stop detecting commands entirely, and
   * the symptom would look like the model refusing to cooperate.
   *
   * The composer being EMPTY is the discriminator, and only code can apply it: with nothing
   * typed, the primary action cannot be a send, so if it is live it is the stop control. That is
   * why this lives in `endTask` — an explicit "stop everything" from the user — and not in the
   * selector list that gates command parsing.
   *
   * Two guards, both needed:
   *
   *   - `awaitingReplySince` — a stop control only exists while a reply is pending. Without this
   *     the click would land on whatever the primary slot holds when idle, which on ChatGPT is
   *     the VOICE button: ending a task would start dictation.
   *   - empty composer — otherwise the click could submit a half-written draft.
   */
  /**
   * Explicit 继续原任务: the user chose to go on whatever the page was doing. Stop a streaming reply,
   * drop an open question and end a wait nothing will answer, so the recovery message can be sent.
   * Never touches what the user typed or attached: a draft still refuses the send.
   */
  const clearForResume = async () => {
    const until = async (ready, ms) => {
      const end = Date.now() + ms
      while (!ready() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 150))
      return ready()
    }
    if (state.programmatic || fileSend) await until(() => !state.programmatic && !fileSend, 3000)
    const generating = () => {
      if (findStopButton()) return true
      const latest = latestReplyNode(queryAllAssistant())
      return !!latest && replyIsGenerating(latest)
    }
    if (generating()) {
      const stop = findStopButton()
      if (stop) pressButton(stop)
      else clickPrimaryWhileWaiting()
      await until(() => !generating(), 5000)
    }
    if (state.pendingQuestion) {
      report({ event: 'question-cleared', messageId: state.pendingQuestion.messageId })
      state.pendingQuestion = null
      state.answerDraft = null
    }
    if (state.awaitingReplySince !== 0) setReplyWaiting(0, 'resume-forced')
  }
  // The last live desktop request reported to main, so main's refusal can end exactly that wait.
  let lastLiveComputer = null
  // Why the last human-task send was refused, for main to name the actual reason.
  let lastUserSendBlock = null

  const clickPrimaryWhileWaiting = () => {
    if (state.awaitingReplySince === 0) return null
    const element = getComposer()
    if (!element || collapse(readComposer(element)) !== '') return null
    const candidate = lastToolbarControl()
    if (!candidate) return null

    /*
     * `programmatic` MUST be set around this click, and leaving it out was a real bug.
     *
     * The primary action also matches `sendButtonSelectors`, so the page-level CLICK interceptor
     * claims the click and runs `intercept()` — which composes the system prompt, reports
     * `injected`, and submits it as a message. Two consequences, both observed:
     *
     *   - a stray conversation turn containing the prompt and nothing the user wrote, and
     *   - `intercept` calls `preventDefault()` + `stopImmediatePropagation()`, so the site's own
     *     handler never sees the click and the reply is NOT stopped. The fallback could not have
     *     worked, whatever the button was.
     *
     * `programmatic` is exactly the "this event is ours, do not compose" flag `sendRaw` uses.
     * Reset on a timer rather than inline so it covers the whole dispatch, and so a throw can
     * never leave it stuck on — a permanently-true flag would stop the prompt being injected
     * for every later message.
     */
    state.programmatic = true
    try {
      pressButton(candidate)
    } finally {
      setTimeout(() => {
        state.programmatic = false
      }, 0)
    }
    return candidate
  }

  /* ------------------------------------------------------------------ *
   * Public surface used by the main process
   * ------------------------------------------------------------------ */

  // Attachment discovery is structural: no guessed attachment card class names.
  // The user-driven attachment probe reports this same snapshot.
  const attachmentMessageSelectors = () => [
    ...PAGE.messageSelectors, ...PAGE.assistantSelectors, ...PAGE.assistantReplySelectors,
    ...(PAGE.fileAssistantSelectors || []),
    ...(PAGE.fileUserTurnSelector ? [PAGE.fileUserTurnSelector] : []),
    ...(PAGE.fileUserTurnFallbackSelector ? [PAGE.fileUserTurnFallbackSelector] : [])
  ]
  const attachmentHasMessages = (node) => attachmentMessageSelectors()
    .some((selector) => node.matches(selector) || node.querySelector(selector))
  const attachmentNavigationSelector = 'nav, aside, [role="navigation"]'
  const attachmentDraftNonContentSelector = 'script, style, noscript, template, svg'
  const attachmentDraftChromeSelector = 'header, footer, [role="banner"], [role="contentinfo"]'
  const attachmentDraftComposerSelector = 'textarea, [contenteditable]:not([contenteditable="false"])'
  const attachmentExtensionPattern = /[^\s]+\.[a-z0-9]{1,10}(?:\s|$)/i
  const attachmentEllipsisPattern = /\S{12,}(?:…+|\.{3,})(?:\s|$)/
  const attachmentSafeTag = (node) => {
    const tag = String(node?.tagName || '').toLowerCase()
    return /^[a-z][a-z0-9-]{0,31}$/.test(tag) ? tag : undefined
  }
  const attachmentDraftExcludedNode = (node, root) => {
    if (!node || node === root || node.nodeType !== 1) return false
    if (node.matches?.('textarea, [contenteditable]:not([contenteditable="false"]), input, a[href], ' +
      attachmentNavigationSelector + ', ' + attachmentDraftNonContentSelector)) return true
    if (PAGE.fileDraftIgnoreSelector && node.matches?.(PAGE.fileDraftIgnoreSelector)) return true
    if (node.matches?.(attachmentDraftChromeSelector) &&
      !node.matches?.(attachmentDraftComposerSelector) && !node.querySelector?.(attachmentDraftComposerSelector)) return true
    return false
  }
  const classifyDraftAttachmentMatch = (raw) => {
    const value = collapse(raw || '')
    if (!value) return null
    const extMatch = attachmentExtensionPattern.exec(value)
    if (extMatch) {
      const token = extMatch[0].trim()
      const dot = token.lastIndexOf('.')
      const ext = dot >= 0 ? token.slice(dot + 1) : ''
      return { kind: 'extension', textLength: value.length, tokenLength: token.length, hasExtensionLetters: /[a-z]/i.test(ext) }
    }
    const ellipsisMatch = attachmentEllipsisPattern.exec(value)
    if (ellipsisMatch) {
      const token = ellipsisMatch[0].trim()
      return { kind: 'ellipsis', textLength: value.length, tokenLength: token.length }
    }
    return null
  }
  const attachmentDraftHiddenSubtree = (node, root) => {
    if (!node || node === root || node.nodeType !== 1) return false
    return !node.isConnected || (node.getClientRects?.().length ?? 0) === 0 || !!node.matches?.('[hidden], [inert], [aria-hidden="true"]')
  }
  const scanDraftAttachmentTree = (root, referenceAttribute, onSource) => {
    let stopped = false
    const visit = (node, level) => {
      if (stopped || level > 128) return ''
      if (attachmentDraftHiddenSubtree(node, root)) return ''
      const nodeVisible = isVisibleElement(node)
      const parts = []
      for (const child of node.childNodes || []) {
        if (child.nodeType === 3) {
          if (nodeVisible) parts.push(child.nodeValue || '')
          continue
        }
        if (child.nodeType !== 1 || attachmentDraftExcludedNode(child, root)) continue
        parts.push(visit(child, level + 1))
        if (stopped) return ''
      }
      if (nodeVisible) {
        for (const attr of ['title', 'aria-label', 'alt']) {
          const value = node.getAttribute?.(attr)
          if (value && onSource(value, node, attr)) { stopped = true; return '' }
        }
      }
      const text = parts.join('')
      const collapsed = nodeVisible ? collapse(text) : ''
      if (collapsed && onSource(collapsed, node, 'text')) { stopped = true; return '' }
      return text
    }
    visit(root, 0)
    if (stopped || !referenceAttribute) return
    const refNodes = [root, ...root.querySelectorAll(`[${referenceAttribute}]`)].filter((node) => {
      if (!isVisibleElement(node)) return false
      for (let current = node; current && current !== root; current = current.parentElement) {
        if (attachmentDraftExcludedNode(current, root) || attachmentDraftHiddenSubtree(current, root)) return false
      }
      return true
    })
    for (const refNode of refNodes) {
      const ids = String(refNode.getAttribute?.(referenceAttribute) || '').split(/\s+/).filter(Boolean).slice(0, 8)
      for (const id of ids) {
        const target = document.getElementById?.(id)
        if (target?.getAttribute?.('role') !== 'tooltip') continue
        const value = String(target.textContent || '')
        if (value && onSource(value, refNode, 'reference')) return
      }
    }
  }
  const attachmentDraftBlockDetails = (snapshot) => {
    try {
      if (!snapshot?.rootFound || snapshot.inputFiles > 0 || snapshot.images > 0 || snapshot.uploading || snapshot.cards > 0) return {}
      const root = attachmentRoot()
      if (!root) return {}
      const details = {
        attachmentRootTag: attachmentSafeTag(root),
        attachmentRootControls: root.querySelectorAll(CONTROL_SELECTOR).length,
        attachmentRootIsForm: !!root.matches?.('form'),
        attachmentRootHasNavigation: !!(root.matches?.(attachmentNavigationSelector) || root.querySelector?.(attachmentNavigationSelector)),
        attachmentRootHasLinks: (PAGE.conversationLinkSelectors || []).some((selector) => !!root.querySelector?.(selector))
      }
      const composer = getComposer()
      let depth = 0
      for (let node = composer?.parentElement; node && depth <= 32; node = node.parentElement, depth += 1) {
        if (node === root) { details.attachmentRootDepth = depth; break }
      }
      if (PAGE.fileDraftCardSelector) return details
      let hit = null
      scanDraftAttachmentTree(root, PAGE.fileDraftNameReferenceAttribute, (value, node, source) => {
        const match = classifyDraftAttachmentMatch(value)
        if (!match) return false
        hit = { ...match, node, source }
        return true
      })
      details.attachmentMatchKind = hit ? hit.kind : 'none'
      details.attachmentMatchSource = hit ? hit.source : 'none'
      if (hit) {
        details.attachmentMatchTag = attachmentSafeTag(hit.node)
        details.attachmentMatchVisible = isVisibleElement(hit.node)
        details.attachmentMatchAriaHidden = !!hit.node.closest?.('[aria-hidden="true"]')
        details.attachmentMatchHiddenAttr = !!hit.node.closest?.('[hidden]')
        details.attachmentMatchTextLength = hit.textLength
        details.attachmentMatchTokenLength = hit.tokenLength
        if (hit.kind === 'extension') details.attachmentMatchHasExtensionLetters = hit.hasExtensionLetters
      }
      return details
    } catch { return {} }
  }
  const attachmentRoot = () => {
    const composer = getComposer()
    if (!composer) return null
    if (PAGE.fileComposerRootSelector) {
      const root = composer.closest(PAGE.fileComposerRootSelector)
      return root && !attachmentHasMessages(root) ? root : null
    }
    let candidate = null
    let root = composer.parentElement
    for (let depth = 0; root && root !== document.body && depth < 16; depth += 1, root = root.parentElement) {
      // Both sites can render cards above the toolbar; ChatGPT can also move
      // them OUTSIDE the native form after upload. A form is a candidate, not
      // a boundary. Widen only within the composer branch, never into history.
      // The 2026-10-06 capture placed the active inputs at depth 8 and their
      // native form at depth 10, beyond the former eight-ancestor limit.
      if (attachmentHasMessages(root)) break
      // A collapsed sidebar may contain no conversation links. Its landmark is
      // still a page boundary, including while hidden chat history is unmounted.
      if (root.matches(attachmentNavigationSelector) || root.querySelector(attachmentNavigationSelector)) break
      if ((PAGE.conversationLinkSelectors || []).some((selector) => root.querySelector(selector))) break
      if (root.matches('form') || root.querySelectorAll(CONTROL_SELECTOR).length >= 2) candidate = root
    }
    return candidate
  }
  const attachmentNameSources = (root, referenceAttribute = '', withoutNavigation = false) => {
    if (withoutNavigation) {
      // Without a measured card scope, the widened empty-chat root can contain
      // hidden app-shell nodes (2026-12-24 raw-send log: an invisible div at
      // depth 10 matched extension-like text). Walk the live DOM so visibility
      // is checked the same way attachmentDraftImages checks un-scoped images.
      const collected = []
      scanDraftAttachmentTree(root, referenceAttribute, (value) => {
        collected.push(value)
        return false
      })
      return [...new Set(collected.filter(Boolean))]
    }
    const clone = root.cloneNode(true)
    clone.querySelectorAll('textarea, [contenteditable]:not([contenteditable="false"]), input').forEach((node) => node.remove())
    if (PAGE.fileDraftIgnoreSelector) clone.querySelectorAll(PAGE.fileDraftIgnoreSelector).forEach((node) => node.remove())
    // Keep every filename node/label as its own source. A container's textContent
    // concatenates sibling cards without spaces ("first...second.mdthird...").
    // Inspecting each subtree also preserves filenames split across inline spans.
    const sources = [clone, ...clone.querySelectorAll('*')].flatMap((node) => [
      collapse(node.textContent || ''), node.getAttribute('title'), node.getAttribute('aria-label'), node.getAttribute('alt')
    ])
    const references = referenceAttribute ? [root, ...root.querySelectorAll(`[${referenceAttribute}]`)].flatMap((node) =>
      String(node.getAttribute(referenceAttribute) || '').split(/\s+/).filter(Boolean).slice(0, 8).map((id) => {
        const target = document.getElementById(id)
        // Gemini's current card links a hidden CDK tooltip. Never search all
        // tooltips or read arbitrary referenced conversation nodes.
        return target?.getAttribute('role') === 'tooltip' ? String(target.textContent || '') : ''
      })) : []
    return [...new Set([...sources, ...references].filter(Boolean))]
  }
  const attachmentDraftCards = (root) => {
    const cardSelector = PAGE.fileDraftCardSelector || PAGE.fileAttachmentCardSelector
    return cardSelector ? [...root.querySelectorAll(cardSelector)] : []
  }
  // The images counted as draft-attachment evidence. Shared with diagnostics so
  // the log describes exactly the nodes that made a draft look non-empty.
  const attachmentDraftImages = (root, cards) => {
    const cardSelector = PAGE.fileDraftCardSelector || PAGE.fileAttachmentCardSelector
    const previewImages = PAGE.fileDraftImageSelector ? cards.flatMap((card) => [...card.querySelectorAll(PAGE.fileDraftImageSelector)])
      : cardSelector ? cards.flatMap(collectImages) : [...root.querySelectorAll('img')]
    return previewImages.filter((img) => {
      // The outer composer branch can contain navigation or a model picker.
      // Neither their visible icons nor local avatar URLs are upload previews.
      if (img.closest(attachmentNavigationSelector) ||
        (PAGE.fileDraftIgnoreSelector && img.closest(PAGE.fileDraftIgnoreSelector)) ||
        attachmentMessageSelectors().some((selector) => img.closest(selector))) return false
      const localPreview = /^(blob:|data:)/.test(img.currentSrc || img.src || '')
      if (!localPreview && !(img.naturalWidth >= 40 && img.naturalHeight >= 40)) return false
      // Without a measured card scope, the root can include page decorations.
      // DeepSeek's hidden static image has 132px natural dimensions but no
      // rendered area; counting it makes an empty new chat return `busy`.
      // Keep native cards and local upload previews conservative, even while
      // they are hidden or hydrating, so existing user attachments stay owned.
      if (cardSelector || localPreview) return true
      if (!isVisibleElement(img)) return false
      const rect = img.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    })
  }
  const attachmentSnapshot = () => {
    const root = attachmentRoot()
    const inputFiles = [...document.querySelectorAll(PAGE.fileInputSelector || 'input[type="file"]')].reduce((sum, input) => sum + (input.files?.length || 0), 0)
    if (!root) return { rootFound: false, text: '', nameSources: [], images: 0, cards: 0, uploading: false, error: false, inputFiles }
    const cardSelector = PAGE.fileDraftCardSelector || PAGE.fileAttachmentCardSelector
    const cards = attachmentDraftCards(root)
    const images = attachmentDraftImages(root, cards)
    const nameSources = [...new Set((PAGE.fileDraftCardSelector ? cards : [root])
      .flatMap((node) => attachmentNameSources(node, PAGE.fileDraftNameReferenceAttribute)))]
    /*
     * Filename-shaped text counts as a pending draft only when it is not navigation.
     *
     * The root is bounded by the message list, and a page that starts HIDDEN (the focus view
     * is the default) renders no message rows at all — so the root widened to the whole page
     * shell and the sidebar's conversation titles, which are links, read as a file nobody
     * attached: every focus-view send returned busy until the page had been shown once
     * (2026-10-22 raw-send log: attachment-draft with 0 cards, 0 files, 0 images).
     */
    const draftText = PAGE.fileDraftCardSelector ? nameSources.join(' ')
      : attachmentNameSources(root, PAGE.fileDraftNameReferenceAttribute, true).join(' ')
    return {
      rootFound: true,
      text: nameSources.join(' '), draftText, nameSources,
      images: images.length,
      cards: cards.length,
      uploading: cardSelector
        ? cards.some((card) => card.matches('[role="progressbar"], [aria-busy="true"]') || card.querySelector('[role="progressbar"], [aria-busy="true"]') ||
          (PAGE.fileUploadProgressSelector && card.querySelector(PAGE.fileUploadProgressSelector)))
        : !!root.querySelector('[role="progressbar"], [aria-busy="true"]'),
      error: !!root.querySelector('[role="alert"], [aria-invalid="true"]'),
      inputFiles, cardTexts: attachmentCardTexts(root, true)
    }
  }
  /*
   * Each attachment card read as one unit, its text plus its labels, so a stem and an extension shown
   * apart can still be matched together (PAGE.fileSplitNameCards). A draft card is the block around a
   * remove control, kept apart from the composer; a sent message has no such control, so its whole
   * attachment root is the unit.
   */
  const attachmentCardTexts = (root, draft) => {
    if (!PAGE.fileSplitNameCards || !root) return []
    const selector = draft ? PAGE.fileDraftCardSelector : PAGE.fileAttachmentCardSelector
    if (selector) return [...root.querySelectorAll(selector)].map(card => attachmentNameSources(card).join(' '))
    const labelsOf = (node) => [node, ...node.querySelectorAll('[title], [aria-label], [alt]')]
      .flatMap((item) => [item.getAttribute('title'), item.getAttribute('aria-label'), item.getAttribute('alt')]).filter(Boolean)
    const composer = draft ? getComposer() : null
    const units = !draft ? [root] : [...new Set([...root.querySelectorAll(CONTROL_SELECTOR)]
      .filter((control) => /remove|delete|\u5220\u9664|\u79fb\u9664/i.test([control.getAttribute('aria-label'), control.getAttribute('title')].filter(Boolean).join(' ')) &&
        !(composer && control.contains(composer)))
      .map((control) => {
        let card = control
        for (let level = 0; level < 4 && card.parentElement && card.parentElement !== root && !(composer && card.parentElement.contains(composer)); level++) card = card.parentElement
        return card
      }))]
    return units.map((unit) => {
      const clone = unit.cloneNode(true)
      clone.querySelectorAll('textarea, [contenteditable]:not([contenteditable="false"]), input').forEach((node) => node.remove())
      return collapse([clone.textContent || '', ...labelsOf(unit)].join(' '))
    })
  }
  const normalizeAttachmentName = (text) => String(text || '').normalize('NFC')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '').replace(/\s+/g, ' ').trim()
  const attachmentNameEvidence = (sources, files, cardTexts = []) => {
    const raw = (Array.isArray(sources) ? sources : [sources]).map((source) => String(source || ''))
    const normalized = raw.map(normalizeAttachmentName)
    const names = files.map((file) => normalizeAttachmentName(file.fileName))
    const nameCharacter = (character) => !!character && /[\p{L}\p{N}_.-]/u.test(character)
    const containsName = (source, name) => {
      if (!name) return false
      for (let offset = source.indexOf(name); offset !== -1; offset = source.indexOf(name, offset + 1)) {
        if (!nameCharacter(source[offset - 1]) && !nameCharacter(source[offset + name.length])) return true
      }
      return false
    }
    const evidence = names.map((name, index) => ({
      index, nameLength: String(files[index].fileName || '').length,
      method: !name ? 'missing' : raw.some((source) => containsName(source, files[index].fileName)) ? 'exact'
        : normalized.some((source) => containsName(source, name)) ? 'normalized' : 'missing'
    }))
    const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const nameParts = names.map((name) => {
      const dot = name.lastIndexOf('.')
      return { stem: dot > 0 ? name.slice(0, dot) : name, extension: dot > 0 ? name.slice(dot) : '' }
    })
    const DUPLICATE_SUFFIX_SOURCE = '(?: ?\\([1-9]\\d*\\)|_[1-9]\\d*|_[0-9a-f]{6})'
    const duplicatePatterns = PAGE.fileDuplicateNameSuffix ? nameParts.map(({ stem, extension }) =>
      `${escapePattern(stem)}${DUPLICATE_SUFFIX_SOURCE}${escapePattern(extension)}`) : []
    const duplicateNames = duplicatePatterns.map((pattern) => new RegExp(`^${pattern}$`, 'u'))
    // ChatGPT appends name(1).ext; Claude appends name_1.ext and then name_<6-hex>.ext on repeated uploads.
    // Accept only a unique alias in THIS batch; report(1).md or report_1.md may itself
    // be another requested file and must not also acknowledge report.md.
    duplicatePatterns.forEach((pattern, index) => {
      if (evidence[index].method !== 'missing') return
      for (const source of normalized) {
        for (const match of source.matchAll(new RegExp(pattern, 'gu'))) {
          const alias = match[0]
          if (!containsName(source, alias)) continue
          const candidates = names.filter((name, candidate) => name === alias || duplicateNames[candidate].test(alias))
          if (candidates.length === 1) evidence[index].method = 'renamed'
        }
      }
    })
    // Some file cards replace part of a long name with an actual ellipsis after
    // upload. A displayed prefix/suffix must identify ONE file in this batch;
    // two similarly named files must never be acknowledged by the same card.
    for (const source of normalized) {
      for (const match of source.matchAll(/…+|\.{3,}/g)) {
        const before = source.slice(0, match.index)
        const after = source.slice(match.index + match[0].length)
        const candidates = []
        names.forEach((name, index) => {
          let head = Math.min(name.length - 1, before.length)
          while (head > 0 && !before.endsWith(name.slice(0, head))) head--
          if (name.slice(0, head).replace(/\s/g, '').length < 12) return
          const boundary = before[before.length - head - 1]
          if (boundary && /[\p{L}\p{N}_.-]/u.test(boundary)) return
          // A renamed card may also show a literal ellipsis: prefix…(1).md.
          // Remove only the observed counter immediately before this extension.
          const extension = nameParts[index].extension
          const suffix = PAGE.fileDuplicateNameSuffix && extension
            ? after.replace(new RegExp(`${DUPLICATE_SUFFIX_SOURCE}(?=${escapePattern(extension)}(?:$|[^\\p{L}\\p{N}_.-]))`, 'u'), '')
            : after
          let tail = Math.min(name.length - head - 1, suffix.length)
          while (tail > 0 && !suffix.startsWith(name.slice(-tail))) tail--
          // Do not accept a different continuous name following the ellipsis.
          if (suffix[tail] && /[\p{L}\p{N}_.()-]/u.test(suffix[tail])) return
          candidates.push(index)
        })
        if (candidates.length === 1 && evidence[candidates[0]].method === 'missing') evidence[candidates[0]].method = 'truncated'
      }
    }
    // A split card must show both the stem and the extension of exactly ONE file in this batch,
    // and acknowledges at most that one file; similarly named files never share a card.
    const asciiNameCharacter = (character) => !!character && /[A-Za-z0-9_-]/.test(character)
    const containsStem = (source, stem) => {
      const text = source.toLowerCase(), value = stem.toLowerCase()
      for (let offset = text.indexOf(value); value && offset !== -1; offset = text.indexOf(value, offset + 1)) {
        if (!asciiNameCharacter(text[offset - 1]) && !asciiNameCharacter(text[offset + value.length])) return true
      }
      return false
    }
    for (const card of cardTexts.map(normalizeAttachmentName)) {
      const candidates = nameParts.flatMap(({ stem, extension }, index) => stem && extension.length > 1 && containsStem(card, stem) &&
        new RegExp(`(^|[^\\p{L}\\p{N}])\\.?${escapePattern(extension.slice(1))}($|[^\\p{L}\\p{N}])`, 'iu').test(card) ? [index] : [])
      if (candidates.length === 1 && evidence[candidates[0]].method === 'missing') evidence[candidates[0]].method = 'split'
    }
    return evidence
  }
  const draftAttachmentEvidence = (snapshot = attachmentSnapshot()) => {
    if (snapshot.inputFiles > 0 || snapshot.images > 0 || snapshot.uploading || snapshot.cards > 0) return true
    // Claude has measured native cards, including extensionless files after
    // FileList resets. Toolbar text such as "Sonnet 5.5" is not file evidence.
    if (PAGE.fileAttachmentCardSelector) return false
    const text = snapshot.draftText ?? snapshot.text
    return attachmentExtensionPattern.test(text) || attachmentEllipsisPattern.test(text)
  }
  const acknowledgedCopyrightDialogs = new WeakMap()
  const copyrightAcknowledgeLabels = ['acknowledge', '确认', '確認', '知道了', '知悉']
  const findCopyrightAcknowledgeButton = dialog => {
    const matches = [...(dialog?.querySelectorAll('button, [role="button"]') || [])].filter(button => {
      if (!isVisibleElement(button) || controlDisabled(button)) return false
      const label = collapse(button.textContent).toLowerCase()
      return copyrightAcknowledgeLabels.includes(label)
    })
    return matches.length === 1 ? matches[0] : null
  }
  const fileApprovalState = () => {
    if (!PAGE.fileApprovalDialogSelector) return 'clear'
    const dialogs = [...document.querySelectorAll(PAGE.fileApprovalDialogSelector)].filter(isVisibleElement)
    if (!dialogs.length) return 'clear'
    // Never auto-click account/Drive authorization dialogs; only handle the one-time copyright notice.
    if (dialogs.some(dialog => (dialog.tagName || dialog.localName || '').toLowerCase() !== 'ms-copyright-acknowledgement-dialog')) {
      return 'required'
    }
    let pending = false
    for (const dialog of dialogs) {
      const clickedAt = acknowledgedCopyrightDialogs.get(dialog)
      if (clickedAt !== undefined) {
        if (Date.now() - clickedAt < 2000) { pending = true; continue }
        return 'required'
      }
      const button = findCopyrightAcknowledgeButton(dialog)
      if (!button) return 'required'
      acknowledgedCopyrightDialogs.set(dialog, Date.now())
      button.click()
      pending = true
    }
    return pending ? 'pending' : 'clear'
  }
  // ChatGPT exposes separate media/image inputs alongside a general attachment
  // input. A picture matches all three; prefer the unique unrestricted input.
  const chooseAttachmentInput = (files, nearbyInputs, allInputs) => {
    const rulesFor = (input) => String(input.accept || '').toLowerCase().split(',').map((item) => item.trim()).filter(Boolean)
    const accepts = (input) => {
      const rules = rulesFor(input)
      return files.every((file) => !rules.length || rules.some((rule) => rule.startsWith('.') ? file.fileName.toLowerCase().endsWith(rule) : rule.endsWith('/*') ? file.mimeType.startsWith(rule.slice(0, -1)) : file.mimeType === rule))
    }
    const eligible = (input) => !input.disabled && (files.length === 1 || input.multiple) && accepts(input)
    const nearby = nearbyInputs.filter(eligible)
    const candidates = nearby.length ? nearby : allInputs.filter(eligible)
    const unrestricted = candidates.filter((input) => !rulesFor(input).length)
    if (unrestricted.length === 1) return unrestricted[0]
    return candidates.length === 1 ? candidates[0] : null
  }
  const inspectAttachmentInput = (files) => {
    const composer = getComposer()
    const root = PAGE.fileInputSelector ? null : attachmentRoot()
    const selectorInputs = PAGE.fileInputSelector ? [...document.querySelectorAll(PAGE.fileInputSelector)] : []
    const nearbyInputs = !PAGE.fileInputSelector && root ? [...root.querySelectorAll('input[type="file"]')] : []
    const allInputs = PAGE.fileInputSelector ? selectorInputs : [...document.querySelectorAll('input[type="file"]')]
    const pool = PAGE.fileInputSelector ? selectorInputs : (nearbyInputs.length ? nearbyInputs : allInputs)
    const rulesFor = (input) => String(input.accept || '').toLowerCase().split(',').map((item) => item.trim()).filter(Boolean)
    const accepts = (input) => {
      const rules = rulesFor(input)
      return files.every((file) => !rules.length || rules.some((rule) => rule.startsWith('.') ? file.fileName.toLowerCase().endsWith(rule) : rule.endsWith('/*') ? file.mimeType.startsWith(rule.slice(0, -1)) : file.mimeType === rule))
    }
    const baseEligible = (input) => !input.disabled && (files.length === 1 || input.multiple)
    const eligible = pool.filter((input) => baseEligible(input) && accepts(input))
    const input = PAGE.fileInputSelector
      ? chooseAttachmentInput(files, [], selectorInputs)
      : chooseAttachmentInput(files, nearbyInputs, nearbyInputs.length ? nearbyInputs : allInputs)
    let reason = 'ok'
    if (!input) {
      if (!composer) reason = 'composer-missing'
      else if (!PAGE.fileInputSelector && !root) reason = 'root-missing'
      else if (eligible.length > 1) reason = 'input-ambiguous'
      else if (pool.some(baseEligible)) reason = 'input-incompatible'
      else reason = 'input-missing'
    }
    return {
      composer, root, input,
      inputCount: allInputs.length,
      nearbyInputCount: nearbyInputs.length,
      eligibleInputCount: eligible.length,
      reason
    }
  }
  const findAttachmentInput = (files) => inspectAttachmentInput(files).input
  const attachmentInputDiagnostics = (files, composer, root) => {
    const inputs = [...document.querySelectorAll('input[type="file"]')]
    const composers = [...new Set(PAGE.composerSelectors.flatMap((selector) => [...document.querySelectorAll(selector)]))]
    const nearby = root ? inputs.filter((input) => root.contains(input)) : []
    const chosen = chooseAttachmentInput(files, nearby, nearby.length ? nearby : inputs)
    return {
      composerCandidates: composers.slice(0, 12).map((node, index) => ({
        index, tag: node.tagName.toLowerCase(), visible: isVisibleElement(node),
        selected: node === composer, focused: node === document.activeElement || node.contains(document.activeElement)
      })),
      fileInputs: inputs.slice(0, 12).map((input, index) => ({
        index, accept: input.accept, multiple: input.multiple, disabled: input.disabled,
        nearComposer: nearby.includes(input), compatible: chooseAttachmentInput(files, [input], [input]) === input,
        selected: input === chosen, connected: input.isConnected,
        hiddenAncestor: !!input.parentElement?.closest('[hidden], [inert], [aria-hidden="true"]'),
        // File inputs are normally hidden. Inspect their owners rather than
        // treating the input's own visibility as proof that it is inactive.
        ancestors: (() => {
          const rows = []
          for (let node = input.parentElement, depth = 0; node && node !== document.body && depth < 16; node = node.parentElement, depth++) {
            const containsComposer = !!composer && node.contains(composer)
            const hasMessages = attachmentHasMessages(node)
            rows.push({
              depth, tag: node.tagName.toLowerCase(), visible: isVisibleElement(node),
              containsComposer, hasMessages, isForm: node.matches('form'),
              fileInputs: inputs.filter((item) => node.contains(item)).length,
              composers: composers.filter((item) => node === item || node.contains(item)).length,
              visibleComposers: composers.filter((item) => (node === item || node.contains(item)) && isVisibleElement(item)).length
            })
            // The first shared owner or transcript boundary is sufficient;
            // no text, labels, IDs or page-wide tree is read into the log.
            if (containsComposer || hasMessages) break
          }
          return rows
        })()
      }))
    }
  }
  const fileUserTurnRoot = (node) => PAGE.fileUserTurnSelector
    ? node?.closest?.(PAGE.fileUserTurnSelector) || (PAGE.fileUserTurnFallbackSelector ? node?.closest?.(PAGE.fileUserTurnFallbackSelector) : null) || node : node
  const fileUserTurns = () => [...new Set([
    // Attachment-only messages can have no text unit during send. Find their
    // measured outer wrappers directly instead of waiting for text to hydrate.
    ...(PAGE.fileUserTurnSelector ? [...document.querySelectorAll(PAGE.fileUserTurnSelector)] : []),
    ...userTurns()
  ].map(fileUserTurnRoot))].filter((node) => {
    // An assistant placeholder can precede its answer marker. A known role
    // suffix is sufficient to exclude it from attachment acknowledgements.
    const roleNode = PAGE.fileUserTurnSelector ? node?.closest?.('[data-content-search-unit-key]') || node : node
    if (PAGE.fileUserTurnSelector && /:assistant$/.test(String(roleNode?.getAttribute('data-content-search-unit-key') || ''))) return false
    return !(PAGE.fileAssistantSelectors || []).some((selector) => node.matches?.(selector) || node.querySelector?.(selector))
  })
  const agentAssistantBoundary = () => {
    const user = fileUserTurns().filter(isVisibleElement).sort((a, b) =>
      a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1).at(-1)
    const marker = String(user?.textContent || '').match(/【(W2T_AGENT_[a-f0-9]{32})】/)?.[1] || ''
    return { user, marker, hasHistory: !!user || queryAllMessages().some(isVisibleElement) }
  }
  const fileTurnBoundary = (parent, unit) => ({
    hasOtherMessages: [...PAGE.messageSelectors, ...(PAGE.fileUserTurnSelector ? [PAGE.fileUserTurnSelector] : [])].some((selector) => parent.matches(selector) || [...parent.querySelectorAll(selector)].some((message) => message !== unit && !unit.contains(message))),
    hasAssistant: PAGE.assistantReplySelectors.some((selector) => parent.matches(selector) || parent.querySelector(selector)),
    hasComposer: !!getComposer() && parent.contains(getComposer())
  })
  const fileAttachmentRoot = (node) => {
    if (!node || !PAGE.fileUserTurnSelector) return node
    const unit = fileUserTurnRoot(node)
    // The measured full user wrapper already contains the card and text. It
    // needs no ancestor widening, even when it has no text marker at all.
    if (unit.matches?.(PAGE.fileUserTurnSelector)) return unit
    let root = unit
    // File cards may be siblings of the selectable text. Widen only inside
    // this user message, stopping before any other message or the composer.
    for (let parent = unit.parentElement, depth = 0; parent && parent !== document.body && depth < 6; parent = parent.parentElement, depth++) {
      const boundary = fileTurnBoundary(parent, unit)
      if (boundary.hasOtherMessages || boundary.hasAssistant || boundary.hasComposer) break
      root = parent
    }
    return root
  }
  const fileTurnText = (root) => attachmentNameSources(root).join(' ')
  const fileTurnPositionNode = (node) => PAGE.fileTurnPositionSelector ? node?.closest?.(PAGE.fileTurnPositionSelector) : node
  const fileUserTurnKey = (node) => (PAGE.fileUserTurnKeyAttr ? node?.getAttribute(PAGE.fileUserTurnKeyAttr) : '') ||
    node?.getAttribute('data-content-search-unit-key') || messageIdOf(node) ||
    (PAGE.fileTurnPositionAttr ? String(fileTurnPositionNode(node)?.getAttribute(PAGE.fileTurnPositionAttr) || '').trim() : '')
  // DeepSeek's row key is useful only for the short interval around a send.
  // It must never become the persistent identity used to deduplicate commands.
  const fileUserTurnPosition = (node) => {
    const value = PAGE.fileTurnPositionAttr ? fileTurnPositionNode(node)?.getAttribute(PAGE.fileTurnPositionAttr) : null
    return value != null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null
  }
  const isNewFileUserTurn = (newest, turns, baseline) => {
    if (!newest) return false
    if (PAGE.fileTurnPositionAttr) {
      const position = fileUserTurnPosition(newest)
      // Recycling the same DOM node is allowed, re-rendering the same row is not.
      if (position !== null && baseline.maxPosition !== null) return position > baseline.maxPosition
      // Final message keys need not be numeric, even when placeholder keys are.
      // Snapshot the opaque keys too; never assume every row is a list index.
      const key = fileUserTurnKey(newest)
      if (key) return !baseline.keys.has(key)
      // Gemini can render the first user row before assigning its position or key.
      return baseline.count === 0 && turns.length === 1
    }
    const key = fileUserTurnKey(newest)
    // A positional unit key can repeat; the turn's own message id cannot.
    const turnId = fileUserTurnId(newest)
    if (turnId && baseline.turnIds && !baseline.turnIds.has(turnId)) return true
    return key ? !baseline.keys.has(key) : newest !== baseline.node && turns.length > baseline.count
  }
  const fileTurnKeyShape = (key) => !key ? 'none' : /^fallback-turn-/.test(key) ? 'fallback'
    : /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(key) ? 'id' : 'other'
  const fileUserTurnId = (node) => PAGE.fileUserTurnIdAttr
    ? String(node?.closest?.(`[${PAGE.fileUserTurnIdAttr}]`)?.getAttribute(PAGE.fileUserTurnIdAttr) || '').trim() : ''
  const turnShowsFiles = (node, files) => {
    if (!node || !files.length) return false
    const root = fileAttachmentRoot(node)
    const cards = PAGE.fileAttachmentCardSelector
      ? [...(root.matches?.(PAGE.fileAttachmentCardSelector) ? [root] : []), ...root.querySelectorAll(PAGE.fileAttachmentCardSelector)] : [root]
    const allImages = [...new Set(PAGE.fileSentImageSelector ? cards.flatMap((card) => [...card.querySelectorAll(PAGE.fileSentImageSelector)]) : cards.flatMap(collectImages))]
    const images = allImages.filter(imageLooksLikeAttachment)
    const nameSources = cards.flatMap((card) => attachmentNameSources(card))
    const imagesExpected = files.filter((file) => file.mimeType.startsWith('image/')).length
    const names = attachmentNameEvidence(nameSources, files, attachmentCardTexts(root, false))
    if (PAGE.fileImagesMayUseNames && names.every((name) => name.method !== 'missing')) return true
    return images.length >= imagesExpected && files.every((file, index) => file.mimeType.startsWith('image/') || names[index].method !== 'missing')
  }
  const stripRenderedMarkup = (value) => String(value || '')
    .replace(/~{3,}|`+/g, '')
    .replace(/[\u200b-\u200d\u2060\u2063\ufeff]+/g, '')
  const markdownTableCells = (value) => {
    const line = value.trim()
    const cells = []
    let start = 0
    for (const match of line.matchAll(/\\.|\|/g)) {
      if (match[0] !== '|') continue
      if (match.index > 0) cells.push(line.slice(start, match.index))
      start = match.index + 1
    }
    if (!start) return null
    if (start < line.length) cells.push(line.slice(start))
    return cells
  }
  const normalizeMarkdownTypography = (value) => String(value || '')
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u2026/g, '...')
  const stripCaptionWords = (value) => String(value || '').replace(/[^\p{L}\p{N}]+/gu, '')
  const stripInlineMarkdown = (value) => normalizeMarkdownTypography(stripRenderedMarkup(value)).replace(/\*\*|__|~~/g, '')
  // Normalize Markdown syntax that chat UIs strip when rendering submitted user bubbles:
  // headings, blockquotes, list markers, thematic breaks, code fences/backticks, emphasis,
  // strike markers, link targets, smart typography, and delimiters of tables outside code fences.
  const stripMarkdownLines = (value) => {
    const lines = String(value || '').split(/\r?\n/)
    const normalized = []
    let fence = ''
    let tableColumns = 0
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
      if (fence) {
        if (fenceMatch?.[1].startsWith(fence) && !fenceMatch[2].trim()) fence = ''
        else normalized.push(line)
        continue
      }
      if (fenceMatch && (fenceMatch[1][0] === '~' || !fenceMatch[2].includes('`'))) {
        fence = fenceMatch[1]
        tableColumns = 0
        continue
      }
      const startsBlock = /^(?: {4}|\t| {0,3}(?:#{1,6}(?:\s|$)|>|(?:[-*+]|\d+[.)])\s))/.test(line)
      const cells = startsBlock ? null : markdownTableCells(line)
      if (tableColumns && cells?.length) {
        normalized.push(cells.slice(0, tableColumns).join('').replace(/\\([\\|])/g, '$1'))
      } else {
        tableColumns = 0
        const header = cells ?? (!startsBlock && line.trim() ? [line] : [])
        const separator = header.length && i + 1 < lines.length ? markdownTableCells(lines[i + 1]) : null
        if (separator?.length === header.length && separator.every(cell => /^:?-+:?$/.test(cell.trim()))) {
          tableColumns = header.length
          normalized.push(header.join('').replace(/\\([\\|])/g, '$1'))
          i++
        } else {
          normalized.push(line
            .replace(/^\s{0,3}#{1,6}\s+/, '')
            .replace(/^\s*>\s?/, '')
            .replace(/^\s*(?:[-*+•◦▪‣]|\d+[.)])\s+/, '')
            .replace(/^\s*[-*_]{3,}\s*$/, '')
            .replace(/\[([^\]\n]+)\]\((?:https?:\/\/|\/|#)[^)\s]*\)/g, '$1'))
        }
      }
    }
    return stripInlineMarkdown(normalized.join('')).replace(/\s+/g, '')
  }
  const groupedFileCaption = (node, rules) => [...node.querySelectorAll(rules.captionSelector)]
    .map(chunk => String(chunk.innerText || '')).join('\n')
  const groupedFileBaseline = (turns, rules) => {
    const captions = new Map()
    for (const turn of turns) {
      const caption = groupedFileCaption(turn, rules)
      const key = fileUserTurnKey(turn)
      captions.set(turn, caption)
      if (key) captions.set(key, caption)
    }
    return { captions, chunks: new Set(turns.flatMap(turn => [...turn.querySelectorAll(rules.chunkSelector)].map(chunk => chunk.id)).filter(Boolean)) }
  }
  // AI Studio puts each attachment before the caption in separate User rows.
  // Stable chunk ids prove which cards were added by this submission even when
  // a retry causes the page to reuse the last user row (December 3 probe).
  const groupedFileConfirmation = (baseline, files, { expectedCaption, allowMarkdownMatch, plainExpected, mdExpected }) => {
    const rules = PAGE.fileGroupedUserTurns
    const rows = queryAllMessages()
    const user = node => node.matches(PAGE.fileUserTurnSelector)
    const index = rows.findLastIndex(row => user(row) && isVisibleElement(row))
    const turn = rows[index]
    const imagesExpected = files.filter(file => file.mimeType.startsWith('image/')).length
    if (!turn) {
      return {
        turn: null, newTurnSeen: false, turnFilesSeen: false, previewsMatch: false, unmatchedRowsMatch: false, text: '', prefix: false, seen: false,
        groupedDiag: {
          priorRowsWalked: 0, breakReason: 'none', cardsFound: 0, imagesFound: 0, previewCardsFound: 0, previewImagesFound: 0,
          expectedFiles: files.length, expectedImages: imagesExpected, priorRole: 'none',
          priorCaptionLength: 0, priorChunkCount: 0, priorChunkWithIdCount: 0,
          priorNewChunkCount: 0, priorCardCount: 0
        }
      }
    }
    const text = groupedFileCaption(turn, rules).replace(/\s+/g, '')
    const previous = baseline.captions.get(turn) ?? baseline.captions.get(fileUserTurnKey(turn))
    const plainText = stripRenderedMarkup(text)
    const mdText = allowMarkdownMatch ? stripInlineMarkdown(text) : ''
    let rawAdded = text
    let plainAdded = plainText
    let mdAdded = mdText
    if (previous !== undefined) {
      const rawPrevious = previous.replace(/\s+/g, '')
      const plainPrevious = stripRenderedMarkup(rawPrevious)
      if (text.startsWith(rawPrevious)) {
        rawAdded = text.slice(rawPrevious.length)
        plainAdded = stripRenderedMarkup(rawAdded)
        mdAdded = allowMarkdownMatch ? stripInlineMarkdown(rawAdded) : ''
      } else {
        // A reused row may render its original Markdown while the new caption is still pending.
        // An unrecognized prefix makes that row's text ambiguous until a new caption row arrives.
        rawAdded = ''
        plainAdded = plainPrevious && plainText.startsWith(plainPrevious) ? plainText.slice(plainPrevious.length) : ''
        mdAdded = allowMarkdownMatch ? stripInlineMarkdown(plainAdded) : ''
        if (!plainAdded && allowMarkdownMatch) {
          const previousMarkdown = [stripInlineMarkdown(rawPrevious), stripMarkdownLines(previous)]
            .find(candidate => candidate && mdText.startsWith(candidate))
          mdAdded = previousMarkdown ? mdText.slice(previousMarkdown.length) : ''
        }
      }
    }
    const exactSeen = expectedCaption ? rawAdded.includes(expectedCaption) : !text
    const exactPrefix = !!expectedCaption && expectedCaption.length > FILE_CAPTION_PREFIX && !exactSeen &&
      rawAdded.includes(expectedCaption.slice(0, FILE_CAPTION_PREFIX))
    const plainExactSeen = !!expectedCaption && plainExpected.length > 0 && plainAdded.includes(plainExpected)
    const plainPrefix = !!expectedCaption && plainExpected.length > FILE_CAPTION_PREFIX && !plainExactSeen &&
      plainAdded.includes(plainExpected.slice(0, FILE_CAPTION_PREFIX))
    const mdExactSeen = allowMarkdownMatch && !!expectedCaption && mdExpected.length > 0 && mdAdded.includes(mdExpected)
    const mdPrefix = allowMarkdownMatch && !!expectedCaption && mdExpected.length > FILE_CAPTION_PREFIX && !mdExactSeen &&
      mdAdded.includes(mdExpected.slice(0, FILE_CAPTION_PREFIX))
    const prefix = exactPrefix || plainPrefix || mdPrefix
    const seen = expectedCaption ? (exactSeen || exactPrefix || plainExactSeen || plainPrefix || mdExactSeen || mdPrefix) : !text
    let cards = 0, images = 0, previewCards = 0, previewImages = 0, priorRowsWalked = 0, breakReason = 'none'
    for (let i = index; i >= 0; i--) {
      if (index - i > files.length) { breakReason = 'limit'; break }
      const row = rows[i]
      if (!user(row)) { breakReason = 'non-user'; break }
      if (!isVisibleElement(row)) { breakReason = 'hidden'; break }
      if (i !== index && groupedFileCaption(row, rules).trim()) { breakReason = 'has-caption'; break }
      const rowKey = fileUserTurnKey(row)
      const newKeyedRow = rowKey && !baseline.captions.has(rowKey) && !baseline.captions.has(row)
      let rowCards = 0
      for (const card of row.querySelectorAll(PAGE.fileAttachmentCardSelector)) {
        const chunk = card.closest(rules.chunkSelector)
        if (!chunk || (chunk.id ? baseline.chunks.has(chunk.id) : !newKeyedRow)) continue
        const image = card.matches(rules.imageCardSelector)
        rowCards++
        if (chunk.id) {
          cards++
          if (image) images++
        } else {
          previewCards++
          if (image) previewImages++
        }
      }
      // A text-only caption may have no attachment. A preceding, unchanged
      // upload row is a boundary and cannot supply evidence for a later send.
      if (i !== index && !rowCards) { breakReason = 'no-new-card'; break }
      if (i !== index) priorRowsWalked += 1
      if (i === 0) breakReason = 'start'
    }
    const previewsMatch = cards + previewCards === files.length && images + previewImages === imagesExpected
    const turnFilesSeen = previewsMatch && previewCards === 0
    // AI Studio may render newly submitted attachment rows without matching ms-prompt-chunk /
    // file-card elements yet (2026-12-22 live logs: newTurnCount=2, priorRole=user, priorChunkCount=0,
    // priorCardCount=0). Only allow the render grace window when a brand-new keyed caption row is
    // preceded by the exact count of brand-new empty, cardless user rows.
    const isNewCardlessUserRow = row => {
      if (!row || !user(row) || !isVisibleElement(row) || groupedFileCaption(row, rules).trim()) return false
      const key = fileUserTurnKey(row)
      return Boolean(key && !baseline.captions.has(key) && !baseline.captions.has(row) &&
        row.querySelectorAll(PAGE.fileAttachmentCardSelector).length === 0)
    }
    let unmatchedRows = 0
    if (files.length > 0 && cards === 0 && previewCards === 0 && previous === undefined &&
        fileUserTurnKey(turn) && turn.querySelectorAll(PAGE.fileAttachmentCardSelector).length === 0) {
      while (unmatchedRows < files.length && isNewCardlessUserRow(rows[index - 1 - unmatchedRows])) {
        unmatchedRows++
      }
      if (unmatchedRows === files.length && isNewCardlessUserRow(rows[index - 1 - unmatchedRows])) unmatchedRows++
    }
    const unmatchedRowsMatch = files.length > 0 && unmatchedRows === files.length
    const prior = index > 0 ? rows[index - 1] : null
    const priorRole = !prior ? 'none'
      : user(prior) ? 'user'
        : prior.querySelector?.('[data-turn-role="Model"]') ? 'model' : 'other'
    const priorAllChunks = prior ? [...prior.querySelectorAll(rules.chunkSelector)] : []
    const priorDiagChunks = priorAllChunks.filter(chunk => chunk.id)
    const groupedDiag = turnFilesSeen ? undefined : {
      priorRowsWalked, breakReason, cardsFound: cards, imagesFound: images, previewCardsFound: previewCards, previewImagesFound: previewImages,
      expectedFiles: files.length, expectedImages: imagesExpected, priorRole,
      priorCaptionLength: prior && user(prior) ? groupedFileCaption(prior, rules).replace(/\s+/g, '').length : 0,
      priorChunkCount: priorAllChunks.length,
      priorChunkWithIdCount: priorDiagChunks.length,
      priorNewChunkCount: priorDiagChunks.filter(chunk => chunk.id && !baseline.chunks.has(chunk.id)).length,
      priorCardCount: prior ? prior.querySelectorAll(PAGE.fileAttachmentCardSelector).length : 0
    }
    return { turn, newTurnSeen: previous === undefined || !!(rawAdded || plainAdded || mdAdded) || cards > 0,
      turnFilesSeen, previewsMatch, unmatchedRowsMatch, text, prefix, seen, ...(groupedDiag ? { groupedDiag } : {}) }
  }
  let fileSend = null
  const confirmedFileSends = new Set()
  /** Non-whitespace characters of a long caption that must appear in a folded user message. */
  const FILE_CAPTION_PREFIX = 300
  /** How long a submitted caption must stay in its new turn before missing attachment previews stop blocking confirmation. */
  const FILE_RENDER_GRACE_MS = 4000
  const fileSendStatus = (token) => {
    if (confirmedFileSends.has(token)) return { status: 'sent' }
    if (!fileSend || fileSend.token !== token) return { status: 'stale' }
    const note = fileSend.projectNotes
    if (note && (!state.enabled || !state.promptInjectionEnabled || note.path !== location.pathname || note.epoch !== computerPageEpoch ||
      note.generation !== state.taskPromptGeneration || note.reviewToken !== (focusReviewToken || undefined))) return { status: 'stale' }
    const dotResult = fileSend.dotResult
    const dot = fileSend.focus?.dot ?? dotResult
    if (dot && !dotDocumentCurrent(dot)) return { status: 'busy' }
    if (dotResult && (!dotFileResultCurrent(dotResult) ||
      (!fileSend.submitted && messageIdOf(dotUserRows().at(-1)) !== dotReply.userId))) return { status: 'busy' }
    // A send from the new-chat page lands on the conversation it creates: the site changes the route itself
    // (ChatGPT and DeepSeek alike), so compaction and question chats always move. Follow that one move after
    // submit; any other route, or a later change, still blocks confirmation.
    const scope = fileSend.resultScope
    const conversationRoute = (path) => !!PAGE.conversationPathPattern && new RegExp(PAGE.conversationPathPattern).test(path)
    if (scope && fileSend.submitted && !scope.rebound && scope.path !== location.pathname &&
      !conversationRoute(scope.path) && conversationRoute(location.pathname)) Object.assign(scope, { path: location.pathname, rebound: true })
    if (scope && (scope.generation !== state.taskPromptGeneration || scope.path !== location.pathname)) return { status: 'busy' }
    if (fileSend.computer && (fileSend.computer.generation !== state.taskPromptGeneration || fileSend.computer.path !== location.pathname || !state.computerUseEnabled)) return { status: 'busy' }
    if (fileSend.focus && fileSend.focus.generation !== state.taskPromptGeneration) return { status: 'busy' }
    if (!fileSend.submitted) {
      const approval = fileApprovalState()
      if (approval === 'required') return { status: 'attachment-approval-required' }
      if (approval === 'pending') return { status: 'uploading' }
    }
    const composer = getComposer()
    if (!composer) return { status: 'no-composer' }
    const snapshot = attachmentSnapshot()
    if (fileSend.submitted) {
      const turns = dot ? dotUserRows().filter(dotUserRowConfirmed) : fileUserTurns()
      // Focus skills prepend software instructions and fenced JSON before the same
      // user-text boundary as the system prompt. ChatGPT renders those fences as
      // markup, so their original bytes no longer occur in the submitted turn.
      // Correlate the human text, new user turn, attachments and cleared draft;
      // comparing the skill prefix strands an already-sent message as "confirming".
      const captionToMatch = fileSend.focus ? userTextOf(fileSend.focus.text) : dotResult?.text ?? fileSend.computer?.caption ?? fileSend.caption
      const computerReceipt = dotResult?.computer ? dotComputerResultReceipt(dotResult.text) : ''
      if (!fileSend.captionMatch) {
        const expectedCaption = captionToMatch ? captionToMatch.replace(/\s+/g, '') : ''
        const mdExpected = stripMarkdownLines(captionToMatch)
        fileSend.captionMatch = {
          expectedCaption,
          allowMarkdownMatch: !dot && !fileSend.computer && !computerReceipt,
          plainExpected: stripRenderedMarkup(expectedCaption),
          mdExpected,
          mdWordExpected: stripCaptionWords(mdExpected)
        }
      }
      const { expectedCaption, allowMarkdownMatch, plainExpected, mdExpected, mdWordExpected } = fileSend.captionMatch
      // ChatGPT folds a long user message (… 显示更多) and keeps only its start in the DOM
      // (2026-10-27: an 11043-character result was sent but never confirmed). Its opening
      // characters, together with the new turn, its files and the cleared draft, still identify it.
      const captionIn = (turn, hasFiles = false) => {
        const dotBody = dot ? turn?.querySelector('.message-text') : null
        const text = (dot ? dotBody?.innerText ?? '' : turn ? fileTurnText(turn) : '').replace(/\s+/g, '')
        const exactSeen = text.includes(expectedCaption)
        const exactPrefix = expectedCaption.length > FILE_CAPTION_PREFIX && !exactSeen && text.includes(expectedCaption.slice(0, FILE_CAPTION_PREFIX))
        const plainText = stripRenderedMarkup(text)
        const plainExactSeen = plainExpected.length > 0 && plainText.includes(plainExpected)
        const plainPrefix = plainExpected.length > FILE_CAPTION_PREFIX && !plainExactSeen && plainText.includes(plainExpected.slice(0, FILE_CAPTION_PREFIX))
        const mdText = allowMarkdownMatch ? stripInlineMarkdown(text) : ''
        const mdExactSeen = allowMarkdownMatch && mdExpected.length > 0 && mdText.includes(mdExpected)
        const mdPrefix = allowMarkdownMatch && mdExpected.length > FILE_CAPTION_PREFIX && !mdExactSeen && mdText.includes(mdExpected.slice(0, FILE_CAPTION_PREFIX))
        const receiptSeen = Boolean(computerReceipt && dotComputerResultVisible(computerReceipt, text, dotBody?.textContent))
        const baseSeen = exactSeen || exactPrefix || plainExactSeen || plainPrefix || mdExactSeen || mdPrefix || receiptSeen
        // When a rich-text user bubble (e.g. Claude) already shows the uploaded file(s) on a new turn,
        // tolerate minor remaining punctuation rewrites across long Markdown captions while still requiring
        // a contiguous sequence of >= 120 (or 300-char prefix) letters/digits/Han characters after stripping
        // Markdown syntax (so <ol> list numbers and short operator-sensitive strings stay strict).
        const mdWordText = !baseSeen && allowMarkdownMatch && !fileSend.projectNotes && hasFiles && mdWordExpected.length >= 120
          ? stripCaptionWords(text) : ''
        const mdWordExactSeen = mdWordText.length > 0 && mdWordText.includes(mdWordExpected)
        const mdWordPrefix = mdWordText.length > 0 && mdWordExpected.length > FILE_CAPTION_PREFIX && !mdWordExactSeen &&
          mdWordText.includes(mdWordExpected.slice(0, FILE_CAPTION_PREFIX))
        const prefix = exactPrefix || plainPrefix || mdPrefix || mdWordPrefix
        return { text, prefix, seen: !captionToMatch || (!!turn && (baseSeen || mdWordExactSeen || mdWordPrefix)) }
      }
      // Gemini can append a follow-up user query without assigning a row id. Correlate
      // the single new tail row against the previous tail, full caption and visible files.
      const baseline = fileSend.baselineUser
      const tail = turns.at(-1), previousTail = turns.at(-2)
      const draftCleared = (computerReceipt ? dotComputerComposerCleared(composer) : composerMatches(composer, '')) && !draftAttachmentEvidence()
      const keylessTail = PAGE.fileUserTurnSelector === 'user-query' && baseline.count > 0 && turns.length === baseline.count + 1 &&
        tail && previousTail && !fileUserTurnKey(tail) && isVisibleElement(tail) &&
        (baseline.tailKey ? fileUserTurnKey(previousTail) === baseline.tailKey : previousTail === baseline.node) &&
        draftCleared && expectedCaption && captionIn(tail).text.includes(expectedCaption) && turnShowsFiles(tail, fileSend.files)
        ? tail : null
      const isNew = (turn) => (keylessTail !== null && turn === keylessTail) || isNewFileUserTurn(turn, turns, baseline)
      const grouped = PAGE.fileGroupedUserTurns && groupedFileConfirmation(baseline.grouped, fileSend.files, fileSend.captionMatch)
      // Prefer the new user row carrying the attachments and this caption, not a nested text node, an
      // assistant placeholder without an answer marker yet, or older history rendered after the send.
      const newest = grouped ? grouped.turn : turns.find((turn) => isNew(turn) && turnShowsFiles(turn, fileSend.files) && captionIn(turn, true).seen) ||
        turns.find((turn) => isNew(turn) && turnShowsFiles(turn, fileSend.files)) || turns.find(isNew) || turns.at(-1)
      fileSend.lastCheckedTurn = newest
      // Keep correlation in local state; never add a marker or status text to the message.
      const newTurnSeen = grouped ? grouped.newTurnSeen : isNew(newest)
      const turnFilesSeen = grouped ? grouped.turnFilesSeen : turnShowsFiles(newest, fileSend.files)
      const { text: turnText, prefix: captionPrefixSeen, seen: captionSeen } = grouped || captionIn(newest, turnFilesSeen)
      // ChatGPT may render a just-sent image only as a placeholder card while it re-uploads it for a newly
      // created conversation (2026-11-07: the turn, caption and cleared draft were all present, but the image
      // never rendered inside the 10 s window, so a sent message was reported as unconfirmed). Once the caption
      // is in a new turn and the draft is empty, the message was submitted; resending would duplicate it. After
      // that state holds for FILE_RENDER_GRACE_MS, confirm it and flag the attachments as not yet visible.
      // A desktop step needs the observation image in the conversation before authorizing the next action.
      const turnSent = !fileSend.edited && draftCleared && newTurnSeen && captionSeen
      // In grouped turns an unkeyed card on a new row can be a preview while its chunk id loads.
      // Keep waiting if the combined cards disagree with the submitted number or types.
      const waitingForPreviews = turnSent && !!captionToMatch && !fileSend.computer && !fileSend.projectNotes && !dot &&
        !turnFilesSeen && (!grouped || grouped.previewsMatch || grouped.unmatchedRowsMatch)
      if (waitingForPreviews) fileSend.textSentSince ||= Date.now()
      else fileSend.textSentSince = 0
      const filesPending = waitingForPreviews && Date.now() - fileSend.textSentSince >= FILE_RENDER_GRACE_MS
      const sent = turnSent && (turnFilesSeen || filesPending)
      if (sent) {
        const focus = fileSend.focus
        const computer = fileSend.computer
        const focusFiles = fileSend.files
        const resultInjection = fileSend.resultInjection
        const resultTextLength = fileSend.resultTextLength ?? 0
        const resultScope = fileSend.resultScope
        const baselineAssistant = fileSend.baselineAssistant || null
        confirmedFileSends.add(token)
        if (confirmedFileSends.size > 8) confirmedFileSends.delete(confirmedFileSends.values().next().value)
        state.programmatic = false
        lastDraftImageCapturedAt = 0
        lastDraftImagePromise = Promise.resolve([])
        fileSend = null
        if (dotResult) {
          confirmDotUserMessage(dotResult, newest, { text: dotResult.text },
            { terminal: true, result: true, reviewToken: dotResult.reviewToken, injection: resultInjection, attachmentKind: dotResult.computer ? 'computer' : 'files' })
          return { status: 'sent' }
        }
        if (dot) {
          confirmDotUserMessage(dot, newest, { text: focus.text, focusFiles, focusSendToken: token },
            { terminal: focus.dotTerminal && state.enabled, injection: focus.injection, userSkills: focus.userSkills,
              ...(focus.group ? { scope: { group: true, token } } : {}) })
          return { status: 'sent' }
        }
        if (focus) {
          const userText = userTextOf(focus.text)
          confirmPromptInjection(focus.injection.metadata)
          draftRejected = false
          state.replyActionDetected = false
          report({ event: 'user-message', text: userText, focusFiles, focusSendToken: token, attachmentToken: focus.attachmentToken,
            baselineReplyId: baselineAssistant,
            submissionKind: focus.submissionKind, userSkills: focus.userSkills,
            ...(focus.group ? { submissionId: 'user:group:' + token } : {}) })
          report({ event: 'sent', text: userText.slice(0, 400), baselineReplyId: baselineAssistant, promptInjected: focus.promptInjected,
            ...focus.injection.metadata, taskPromptGeneration: focus.generation })
        } else {
          if (resultInjection) confirmPromptInjection(resultInjection.metadata)
          state.replyActionDetected = false
          report({ event: 'sent-raw', textLength: resultTextLength, ...(resultInjection?.metadata || {}),
            taskPromptGeneration: resultScope?.generation ?? computer?.generation ?? state.taskPromptGeneration,
            pagePath: resultScope?.path ?? computer?.path,
            attachmentKind: computer ? 'computer' : 'files' })
        }
        if (state.enabled && state.awaitingReplySince !== 0) scheduleCheck()
        scheduleScrollToBottom()
        return filesPending ? { status: 'sent', filesPending: true } : { status: 'sent' }
      }
      let captionDiag
      if (!captionSeen && !dot && newest && expectedCaption.length > 0) {
        const longestPrefix = (haystack, needle) => {
          let low = 0, high = needle.length
          while (low < high) {
            const mid = (low + high + 1) >> 1
            if (haystack.includes(needle.slice(0, mid))) low = mid
            else high = mid - 1
          }
          return low
        }
        const charKind = (character) => {
          if (!character) return 'end'
          if (character === '`') return 'backtick'
          if (character === '~') return 'tilde'
          if (character === '*') return 'asterisk'
          if (character === '_') return 'underscore'
          if (character === '-') return 'dash'
          if (character === '+') return 'plus'
          if (character === '#') return 'hash'
          if (character === '>') return 'gt'
          if (character === '<') return 'lt'
          if (character === '&') return 'amp'
          if (character === '[' || character === ']') return 'bracket'
          if (character === '(' || character === ')') return 'paren'
          if (character === '（' || character === '）') return 'cjk-paren'
          if (character === ':' || character === '：') return 'colon'
          if (character === '|') return 'pipe'
          if (character === '•' || character === '·') return 'bullet'
          if (character === '\\') return 'backslash'
          if (/["'“”‘’]/.test(character)) return 'quote'
          if (/[\u200b-\u200d\u2060\u2063\ufeff]/.test(character)) return 'invisible'
          if (/[\p{Script=Han}]/u.test(character)) return 'han'
          if (/[A-Za-z0-9]/.test(character)) return 'alnum'
          return 'other'
        }
        const wordsOnly = (value) => String(value || '').replace(/[^\p{L}\p{N}]+/gu, '')
        const rootText = String(newest.textContent || '').replace(/\s+/g, '')
        const rootInnerText = String(newest.innerText || '').replace(/\s+/g, '')
        const fallbackSelector = PAGE.fileUserTurnFallbackSelector
        const fallbackNode = fallbackSelector
          ? (newest.matches?.(fallbackSelector) ? newest : newest.querySelector?.(fallbackSelector) || null)
          : null
        const userMessageText = fallbackNode ? String(fallbackNode.textContent || '').replace(/\s+/g, '') : ''
        const plainTurn = stripRenderedMarkup(turnText)
        const plainRoot = stripRenderedMarkup(rootText)
        const rawMatchedPrefixLength = longestPrefix(turnText, expectedCaption)
        const plainMatchedPrefixLength = longestPrefix(plainTurn, plainExpected)
        const rootPlainMatchedPrefixLength = longestPrefix(plainRoot, plainExpected)
        const compareHaystack = rootPlainMatchedPrefixLength === plainMatchedPrefixLength ? plainRoot : plainTurn
        const matchAt = plainMatchedPrefixLength > 0
          ? compareHaystack.indexOf(plainExpected.slice(0, plainMatchedPrefixLength))
          : -1
        const mdRoot = stripInlineMarkdown(rootText)
        const mdFullSeen = mdExpected.length > 0 && mdRoot.includes(mdExpected)
        const mdPrefixSeen = mdExpected.length > FILE_CAPTION_PREFIX && !mdFullSeen && mdRoot.includes(mdExpected.slice(0, FILE_CAPTION_PREFIX))
        const mdMatchedPrefixLength = longestPrefix(mdRoot, mdExpected)
        const mdMatchAt = mdMatchedPrefixLength > 0
          ? mdRoot.indexOf(mdExpected.slice(0, mdMatchedPrefixLength))
          : -1
        const mdWordRoot = stripCaptionWords(mdRoot)
        const mdWordFullSeen = mdWordExpected.length > 0 && mdWordRoot.includes(mdWordExpected)
        const mdWordPrefixSeen = mdWordExpected.length > FILE_CAPTION_PREFIX && !mdWordFullSeen && mdWordRoot.includes(mdWordExpected.slice(0, FILE_CAPTION_PREFIX))
        const mdWordMatchedPrefixLength = longestPrefix(mdWordRoot, mdWordExpected)
        const wordExpected = wordsOnly(captionToMatch)
        const wordRoot = wordsOnly(rootText)
        const wordFullSeen = wordExpected.length > 0 && wordRoot.includes(wordExpected)
        const wordPrefixSeen = wordExpected.length > FILE_CAPTION_PREFIX && !wordFullSeen && wordRoot.includes(wordExpected.slice(0, FILE_CAPTION_PREFIX))
        const wordMatchedPrefixLength = longestPrefix(wordRoot, wordExpected)
        const scope = fallbackNode || newest
        const countTag = (selector) => scope.querySelectorAll?.(selector)?.length || 0
        const midStart = Math.floor(plainExpected.length / 2) - 12
        captionDiag = {
          rootTextLength: rootText.length,
          rootInnerTextLength: rootInnerText.length,
          userMessageFound: !!fallbackNode,
          userMessageTextLength: userMessageText.length,
          plainExpectedLength: plainExpected.length,
          plainTurnLength: plainTurn.length,
          plainRootLength: plainRoot.length,
          mdExpectedLength: mdExpected.length,
          mdWordExpectedLength: mdWordExpected.length,
          wordExpectedLength: wordExpected.length,
          rawMatchedPrefixLength,
          plainMatchedPrefixLength,
          rootPlainMatchedPrefixLength,
          mdMatchedPrefixLength,
          mdWordMatchedPrefixLength,
          wordMatchedPrefixLength,
          mdFullSeen,
          mdPrefixSeen,
          mdWordFullSeen,
          mdWordPrefixSeen,
          wordFullSeen,
          wordPrefixSeen,
          rootHead24Seen: plainExpected.length >= 24 && plainRoot.includes(plainExpected.slice(0, 24)),
          rootMid24Seen: plainExpected.length >= 60 && plainRoot.includes(plainExpected.slice(midStart, midStart + 24)),
          rootTail24Seen: plainExpected.length >= 24 && plainRoot.includes(plainExpected.slice(-24)),
          expectedCharKind: charKind(plainExpected[plainMatchedPrefixLength]),
          actualCharKind: matchAt >= 0 ? charKind(compareHaystack[matchAt + plainMatchedPrefixLength]) : 'none',
          expectedNextKind: charKind(plainExpected[plainMatchedPrefixLength + 1]),
          actualNextKind: matchAt >= 0 ? charKind(compareHaystack[matchAt + plainMatchedPrefixLength + 1]) : 'none',
          mdExpectedCharKind: charKind(mdExpected[mdMatchedPrefixLength]),
          mdActualCharKind: mdMatchAt >= 0 ? charKind(mdRoot[mdMatchAt + mdMatchedPrefixLength]) : 'none',
          mdExpectedNextKind: charKind(mdExpected[mdMatchedPrefixLength + 1]),
          mdActualNextKind: mdMatchAt >= 0 ? charKind(mdRoot[mdMatchAt + mdMatchedPrefixLength + 1]) : 'none',
          pCount: countTag('p'),
          ulCount: countTag('ul'),
          olCount: countTag('ol'),
          liCount: countTag('li'),
          codeCount: countTag('code'),
          preCount: countTag('pre'),
          strongCount: countTag('strong'),
          emCount: countTag('em'),
          blockquoteCount: countTag('blockquote'),
          tableCount: countTag('table'),
          buttonCount: newest.querySelectorAll?.('button')?.length || 0,
          collapseToggleSeen: [...(newest.querySelectorAll?.('button') || [])].some((button) => /show more|expand|展开|显示更多/i.test(button.textContent || '')),
          expectedHasBacktick: /`/.test(captionToMatch),
          expectedHasAsterisk: /\*/.test(captionToMatch),
          expectedHasListMarker: /(?:^|\n)\s*[-*+]\s+/.test(captionToMatch),
          expectedHasNewline: /\r?\n/.test(captionToMatch),
          expectedHasSentinel: String(captionToMatch || '').includes('\u2063'),
          turnHasSentinel: rootText.includes('\u2063')
        }
      }
      return {
        status: 'confirming', draftCleared, newTurnSeen, turnFilesSeen, captionSeen, captionPrefixSeen,
        turnTextLength: turnText.length, captionLength: expectedCaption.length, edited: fileSend.edited,
        // Key shapes and visibility only; no key or id values leave the page.
        turnKeyShape: fileTurnKeyShape(fileUserTurnKey(newest)), turnIdPresent: !!fileUserTurnId(newest),
        turnIdKnown: !!fileUserTurnId(newest) && !!fileSend.baselineUser.turnIds?.has(fileUserTurnId(newest)),
        turnVisible: !!newest && isVisibleElement(newest), hiddenUserTurnCount: turns.filter((turn) => !isVisibleElement(turn)).length,
        newTurnCount: turns.filter(isNew).length, baselineTurnIdCount: fileSend.baselineUser.turnIds?.size ?? 0,
        turnPosition: fileUserTurnPosition(newest), baselinePosition: fileSend.baselineUser.maxPosition,
        turnKeyPresent: !!fileUserTurnKey(newest), turnKeyKnown: fileSend.baselineUser.keys.has(fileUserTurnKey(newest)),
        baselineKeyCount: fileSend.baselineUser.keys.size, userTurnCount: turns.length,
        baselinePositionAvailable: fileSend.baselineUser.maxPosition !== null,
        ...(captionDiag ? { captionDiag } : {}),
        ...(grouped?.groupedDiag ? { groupedDiag: grouped.groupedDiag } : {})
      }
    }
    // Whitespace-blind, like the confirmation's captionSeen: ChatGPT's composer adds a space before a URL it
    // links ("target":"https://… became "target":" https://…, 2026-10-27 caption-check log).
    const draftText = readComposer(composer).replace(/\s+/g, '')
    if (fileSend.edited || draftText !== String(fileSend.caption || '').replace(/\s+/g, '')) return { status: 'busy' }
    if (snapshot.error) return { status: 'upload-failed', ...snapshot }
    const imagesExpected = fileSend.files.filter((item) => item.mimeType.startsWith('image/')).length
    const nameEvidence = attachmentNameEvidence(snapshot.nameSources, fileSend.files, snapshot.cardTexts)
    nameEvidence.forEach((name, index) => {
      if (name.method === 'missing' && fileSend.files[index].mimeType.startsWith('image/') && snapshot.images >= imagesExpected) name.method = 'image'
    })
    const namesSeen = nameEvidence.every((name) => name.method !== 'missing')
    const button = findSendButton()
    const sendDisabled = button ? controlDisabled(button) : null
    const stopFound = !!findStopButton() || !!(dot && (dotTyping() || dotReplacingActivity()))
    const readyBlockReason = !fileSend.selected ? 'files-not-selected' : !snapshot.rootFound ? 'attachment-root-missing'
      : !namesSeen ? 'attachment-names-missing' : snapshot.uploading ? 'upload-in-progress'
        : !button ? 'send-button-missing' : sendDisabled ? 'send-button-disabled' : stopFound ? 'still-generating' : ''
    return {
      status: readyBlockReason ? 'uploading' : 'ready',
      ...snapshot, imagesExpected, namesSeen, nameEvidence, sendFound: !!button, sendDisabled, stopFound,
      readyBlockReason, nameSourceCount: snapshot.nameSources.length,
      missingNameCount: nameEvidence.filter((name) => name.method === 'missing').length
    }
  }
  const dotFileResultCurrent = (scope) => dotThread() && state.enabled && dotDocumentCurrent(scope) && !!dotReply?.terminal &&
    (scope.reviewToken ? dotReply.reviewToken === scope.reviewToken && dotReply.toolMessageId === scope.messageId :
      scope.projectNotes ? state.promptInjectionEnabled && dotReply.projectNotesRequestId === scope.messageId && dotReply.toolMessageId === scope.messageId :
      scope.computer ? state.computerUseEnabled && dotReply.computerRequestId === scope.messageId :
      dotReply.toolMessageId === scope.messageId && dotReply.fileRequestId === scope.messageId)

  const CHOOSER_MENU_HOST_SELECTOR = '[role="menu"], gem-menu, .mat-mdc-menu-panel'
  const CHOOSER_OVERLAY_PANE_SELECTOR = '.cdk-overlay-pane'
  const CHOOSER_SCALE_TOLERANCE = 0.02
  const CHOOSER_LAYOUT_SCALE_RATIO_TOLERANCE = 0.03
  const parseChooserTransformScale = (style) => {
    let sx = 1, sy = 1
    const transform = typeof style?.transform === 'string' ? style.transform.trim() : ''
    if (transform && transform !== 'none') {
      const matrix3d = /^matrix3d\(([^)]+)\)$/i.exec(transform)
      const matrix2d = !matrix3d ? /^matrix\(([^)]+)\)$/i.exec(transform) : null
      if (matrix3d) {
        const values = matrix3d[1].split(',').map((part) => Number.parseFloat(part.trim()))
        if (values.length >= 16 && values.slice(0, 16).every(Number.isFinite)) {
          sx *= Math.hypot(values[0], values[1], values[2])
          sy *= Math.hypot(values[4], values[5], values[6])
        }
      } else if (matrix2d) {
        const values = matrix2d[1].split(',').map((part) => Number.parseFloat(part.trim()))
        if (values.length >= 6 && values.slice(0, 6).every(Number.isFinite)) {
          sx *= Math.hypot(values[0], values[1])
          sy *= Math.hypot(values[2], values[3])
        }
      } else {
        for (const match of transform.matchAll(/\bscale(3d|X|Y)?\(([^)]+)\)/gi)) {
          const fn = (match[1] || '').toLowerCase()
          const values = match[2].split(',').map((part) => Number.parseFloat(part.trim()))
          if (!values.every(Number.isFinite)) continue
          if (fn === 'x' && values.length >= 1) sx *= Math.abs(values[0])
          else if (fn === 'y' && values.length >= 1) sy *= Math.abs(values[0])
          else if (values.length >= 1) {
            sx *= Math.abs(values[0])
            sy *= Math.abs(values.length >= 2 ? values[1] : values[0])
          }
        }
      }
    }
    const cssScale = typeof style?.scale === 'string' ? style.scale.trim() : ''
    if (cssScale && cssScale !== 'none') {
      const parts = cssScale.split(/\s+/).map((part) => Number.parseFloat(part))
      if (parts.length >= 1 && parts.every(Number.isFinite)) {
        sx *= Math.abs(parts[0])
        sy *= Math.abs(parts.length >= 2 ? parts[1] : parts[0])
      }
    }
    return { sx, sy }
  }
  const chooserScaleDeviates = (value) => Number.isFinite(value) && Math.abs(value - 1) > CHOOSER_SCALE_TOLERANCE
  const chooserMenuScaleState = (node, menuHost) => {
    const overlayPane = (menuHost || node)?.closest?.(CHOOSER_OVERLAY_PANE_SELECTOR) || null
    const stopAt = overlayPane || menuHost || node
    let scaleX = 1, scaleY = 1, transformScaled = false, layoutScaled = false
    for (let el = node, depth = 0; el && el !== document.body && el !== document.documentElement && depth < 12; el = el.parentElement, depth++) {
      if (typeof getComputedStyle === 'function') {
        try {
          const { sx, sy } = parseChooserTransformScale(getComputedStyle(el))
          scaleX *= sx
          scaleY *= sy
          if (chooserScaleDeviates(sx) || chooserScaleDeviates(sy)) transformScaled = true
        } catch (_) { /* ignore style probe failure */ }
      }
      if (el === stopAt) break
    }
    if (chooserScaleDeviates(scaleX) || chooserScaleDeviates(scaleY)) transformScaled = true
    for (const el of new Set([node, menuHost].filter(Boolean))) {
      const ow = el.offsetWidth, oh = el.offsetHeight
      const rect = el.getBoundingClientRect?.()
      if (typeof ow === 'number' && ow > 0 && typeof oh === 'number' && oh > 0 && rect &&
        Number.isFinite(rect.width) && Number.isFinite(rect.height)) {
        const rw = rect.width / ow, rh = rect.height / oh
        const widthOff = Math.abs(rect.width - ow) > 2 && Math.abs(rw - 1) > CHOOSER_LAYOUT_SCALE_RATIO_TOLERANCE
        const heightOff = Math.abs(rect.height - oh) > 2 && Math.abs(rh - 1) > CHOOSER_LAYOUT_SCALE_RATIO_TOLERANCE
        if (widthOff || heightOff) {
          layoutScaled = true
          if (widthOff && !chooserScaleDeviates(scaleX)) scaleX = rw
          if (heightOff && !chooserScaleDeviates(scaleY)) scaleY = rh
        }
      }
    }
    return {
      scaled: transformScaled || layoutScaled, scaleX, scaleY,
      reason: transformScaled ? 'transform-scale' : layoutScaled ? 'layout-scale-mismatch' : ''
    }
  }
  const isFiniteChooserAnimation = (anim) => {
    const timing = anim?.effect?.getTiming?.()
    if (timing?.iterations === Infinity) return false
    const computed = anim?.effect?.getComputedTiming?.()
    if (computed && typeof computed.endTime === 'number') return Number.isFinite(computed.endTime)
    if (typeof timing?.duration === 'number') return Number.isFinite(timing.duration)
    return timing?.iterations !== undefined
  }
  const collectChooserMenuAnimations = (node, menuHost) => {
    const overlayPane = (menuHost || node)?.closest?.(CHOOSER_OVERLAY_PANE_SELECTOR) || null
    const safeOverlay = overlayPane && !attachmentHasMessages(overlayPane) &&
      !overlayPane.querySelector?.('[contenteditable="true"], textarea') ? overlayPane : null
    const roots = [...new Set([safeOverlay, menuHost, node].filter(Boolean))]
    const seen = new Set()
    const animations = []
    for (const target of roots) {
      if (typeof target.getAnimations !== 'function') continue
      try {
        for (const anim of target.getAnimations({ subtree: true })) {
          if (!anim || seen.has(anim)) continue
          seen.add(anim)
          animations.push(anim)
        }
      } catch (_) { /* ignore animation probe failure */ }
    }
    return animations
  }
  const finishChooserMenuAnimations = (node, menuHost) => {
    for (const anim of collectChooserMenuAnimations(node, menuHost)) {
      if (!isFiniteChooserAnimation(anim)) continue
      if (anim.playState !== 'running' && anim.playState !== 'paused' && anim.pending !== true) continue
      if (typeof anim.playbackRate === 'number' && anim.playbackRate <= 0) continue
      if (typeof anim.finish !== 'function') continue
      try { anim.finish() } catch (_) { /* animation cannot be finished synchronously */ }
    }
  }
  const runningChooserMenuAnimations = (node, menuHost) =>
    collectChooserMenuAnimations(node, menuHost).filter((anim) =>
      (anim.playState === 'running' || anim.playState === 'paused' || anim.pending === true) && isFiniteChooserAnimation(anim))

  window[STATE_KEY] = {
    updateDeepSeekRawState(meta) {
      const store = ensureDeepSeekRawStore()
      if (!store || !meta || typeof meta !== 'object') return false
      if (meta.attached === false) store.records.length = 0
      else if (meta.path && meta.path !== store.path) {
        store.path = meta.path
        store.records = store.records.filter(rawRecordMatchesCurrentPath)
      }
      if (typeof meta.attached === 'boolean') store.attached = meta.attached
      if (Number.isSafeInteger(meta.pending) && meta.pending >= 0) store.pending = meta.pending
      if (typeof meta.lastSeenEndpoint === 'string') store.lastSeenEndpoint = meta.lastSeenEndpoint
      if (typeof meta.lastError === 'string') store.lastError = meta.lastError
      return true
    },
    ingestDeepSeekRawReplies(records) {
      const store = ensureDeepSeekRawStore()
      if (!store || !Array.isArray(records)) return 0
      let added = 0
      for (const record of records) {
        if (pushDeepSeekRawRecord(store, record)) added += 1
      }
      if (added > 0) scheduleCheck()
      return added
    },
    questionSourceMessageId(answer) {
      const node = queryAllAssistant().find(candidate => replyRootOf(candidate) === answer)
      return node ? turnKeyOf(node) : null
    },
    beginFileSend(token, files) {
      if (!files.length) return 'no-files'
      const block = (reason) => { lastUserSendBlock = reason; return 'busy' }
      const approval = fileApprovalState()
      if (approval === 'required') return 'attachment-approval-required'
      if (approval === 'pending') return 'attachment-approval-pending'
      const composer = getComposer()
      if (!composer) { lastUserSendBlock = 'no-composer'; return 'no-composer' }
      if (state.programmatic) return block('programmatic-send')
      if (PAGE.filePlaceholderComposerSelectors?.some((selector) => composer.matches?.(selector))) return 'page-loading'
      if (fileSend?.token === token && !fileSend.submitted && composerMatches(composer, '')) {
        if (fileSend.edited) return block('draft-changed')
        if (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) return block('cancel-dialog-open')
        const snapshot = attachmentSnapshot()
        const namesMissing = !fileSend.files.length ||
          attachmentNameEvidence(snapshot.nameSources, fileSend.files, snapshot.cardTexts).every((name) => name.method === 'missing')
        const hasDraft = draftAttachmentEvidence(snapshot)
        if (!fileSend.selected) {
          if (hasDraft) return block('attachment-draft')
          if (findStopButton()) return block('model-generating')
        } else if (hasDraft && !snapshot.images && !snapshot.inputFiles && !snapshot.uploading && namesMissing) {
          return block('attachment-draft')
        }
        if (fileSend.files.length && !hasDraft && !snapshot.images && !snapshot.inputFiles && !snapshot.uploading && namesMissing) {
          fileSend.selected = false
        }
        state.programmatic = true
        if (!fileSend.selected) { fileSend.chooserControls = new WeakSet(); fileSend.chooserSteps = {}; fileSend.lastChooserClick = null; fileSend.chooserStabilization = null }
        return fileSend.selected ? 'resume' : 'ok'
      }
      const root = attachmentRoot()
      if (!root) { lastUserSendBlock = 'no-composer'; return 'no-composer' }
      if (!PAGE.fileLocalUploadSelector && !findSendButton() && !root.matches?.('form') &&
        !document.querySelector(PAGE.fileInputSelector || 'input[type="file"]')) return 'page-loading'
      if (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) return block('cancel-dialog-open')
      if (findStopButton()) return block('model-generating')
      if (collapse(readComposer(composer)) !== '') return block('text-draft')
      if (draftAttachmentEvidence()) return block('attachment-draft')
      const input = PAGE.fileLocalUploadSelector ? null : files.length ? findAttachmentInput(files) : null
      if (files.length && !input && !PAGE.fileLocalUploadSelector) {
        const candidates = [...document.querySelectorAll('input[type="file"]')].filter((item) => !item.disabled && (files.length === 1 || item.multiple))
        if (candidates.length && candidates.every((item) => !chooseAttachmentInput(files, [item], [item]))) return 'unsupported-file-type'
        return 'no-file-input'
      }
      input?.setAttribute('data-codex-file-input', token)
      state.programmatic = true
      fileSend = { token, files, input, selected: false, edited: false, submitted: false, baselineUser: null, baselineAssistant: null,
        chooserControls: new WeakSet(), chooserSteps: {}, lastChooserClick: null, chooserStabilization: null }
      return 'ok'
    },
    fileSendStatus,
    beginDotFileSend(token, files, scope) {
      if (!scope || !dotFileResultCurrent(scope) || messageIdOf(dotUserRows().at(-1)) !== dotReply.userId) return 'cancelled'
      if (dotSend || dotTyping() || dotReplacingActivity() || state.pendingQuestion) return 'busy'
      const outcome = this.beginFileSend(token, files)
      if (outcome === 'ok' || outcome === 'resume') fileSend.dotResult = { ...scope }
      return outcome
    },
    beginProjectNotesSend(token, files, scope) {
      if (!state.enabled || !state.promptInjectionEnabled || scope.path !== location.pathname || scope.epoch !== computerPageEpoch ||
        scope.generation !== state.taskPromptGeneration || scope.reviewToken !== (focusReviewToken || undefined) || state.pendingQuestion) return 'cancelled'
      const result = this.beginFileSend(token, files)
      if (result === 'ok' || result === 'resume') fileSend.projectNotes = scope
      return result
    },
    beginComputerFileSend(token, files, options) {
      if (PAGE.computerUseRequests !== true || !state.enabled || !state.computerUseEnabled || !options ||
        options.path !== location.pathname || options.generation !== state.taskPromptGeneration || state.pendingQuestion ||
        (state.awaitingReplySince !== 0 && !state.replyActionDetected) || !Array.isArray(files) || files.length !== 1 ||
        files[0].mimeType !== 'image/png' || typeof token !== 'string' || !token.startsWith('computer-image:img_')) return 'busy'
      if (PAGE.focus?.composerModeChoice && sampleGeminiComputerMode() === 'task') return 'busy'
      const result = this.beginFileSend(token, files)
      if (result === 'ok' || result === 'resume') {
        fileSend.computer = { path: options.path, generation: options.generation, commandResult: options.commandResult === true }
      }
      return result
    },
    beginFocusFileSend(token, files, text, expectedPath, userSkills = [], group = false) {
      lastUserSendBlock = null
      const block = (reason) => { lastUserSendBlock = reason; return 'busy' }
      const dot = onDotSurface() || PAGE.dotChat
      if (dot && (!dotThread() || dotSend || dotTyping() || dotReplacingActivity() || !dotSkillsReady(userSkills))) return block('model-generating')
      if (location.pathname !== expectedPath) return block('conversation-changed')
      if (typeof text !== 'string' || text.length > 22000 || !Array.isArray(files) || files.length < 1 || files.length > 3) return 'busy'
      // Check composer presence before focusGenerationState(): on pages using generatingIcon
      // (such as DeepSeek), a login/error page has no composer so focusGenerationState() returns
      // 'unknown', which must report 'no-composer' rather than misleadingly claiming the page is busy.
      if (!dot && !getComposer()) { lastUserSendBlock = 'no-composer'; return 'no-composer' }
      if (state.pendingQuestion) return block('awaiting-reply')
      if (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) return block('cancel-dialog-open')
      if (focusEditing) return block('focus-editing')
      if (focusModeChanging) return block('focus-mode-changing')
      if (focusGenerationState() !== 'idle' || nativeEditRetry || safetyLeak.busy) return block('model-generating')
      if (state.enabled && state.promptInjectionEnabled && !state.prefix) return block('prompt-prefix-not-ready')
      const result = this.beginFileSend(token, files)
      if (result === 'ok' || result === 'resume') {
        fileSend.focus = { text: normalizeLineEndings(text), userSkills, group: group === true, generation: state.taskPromptGeneration, prepared: false,
          dot: dot ? dotDocumentScope() : null, dotTerminal: dot && state.enabled,
          submissionKind: state.pendingQuestion ? 'clarification' : 'goal' }
      }
      return result
    },
    prepareFocusFileSendCaption(token) {
      if (fileSend?.token !== token || !fileSend.focus || fileSend.focus.prepared ||
        fileSend.focus.generation !== state.taskPromptGeneration || fileSendStatus(token).status !== 'ready') return false
      const composer = getComposer()
      if (!composer || !composerMatches(composer, '')) return false
      const focus = fileSend.focus
      fileSend.caption = focus.text
      focus.injection = userPromptInjection()
      focus.promptInjected = focus.injection.metadata.promptInjected
      if (focus.promptInjected && !state.prefix) return false
      if (focus.injection.prefix) fileSend.caption = focus.injection.prefix + USER_TEXT_SENTINEL + focus.text
      fileSend.captionComposer = composer
      if (fileSend.caption && !insertText(composer, fileSend.caption)) {
        if (focus.group) {
          insertText(composer, '')
          groupDraft = null
        }
        fileSend.edited = true
        return false
      }
      if (focus.group) groupDraft = { path: location.pathname, text: readComposer(composer) }
      focus.prepared = true
      if (focus.dot) reportDotInjection(focus.dot, focus.injection)
      else reportUserInjection(focus.injection)
      return true
    },
    openFileChooser(token) {
      if (!PAGE.fileLocalUploadSelector) return false
      if (fileSend?.token !== token || fileSend.selected || fileSend.submitted || fileSend.edited ||
        !state.programmatic || !composerMatches(getComposer(), '') || findStopButton()) return false
      if (draftAttachmentEvidence()) return 'busy'
      const visibleControl = (node) => node && node.getClientRects().length > 0 &&
        !node.closest?.('[aria-hidden="true"]') && !controlDisabled(node)
      const unused = (node) => visibleControl(node) && !fileSend.chooserControls.has(node)
      /*
       * A file input is a privileged browser action.  Dispatching `.click()` from
       * executeJavaScript is untrusted and can leave Gemini's menu open without
       * producing Page.fileChooserOpened (the exact state that used to strand a
       * retry).  Return a measured point instead; the main process turns it into a
       * trusted WebContents input event and still waits for the chooser event.
       */
      const clickOnce = (kind, node, result) => {
        try { node.scrollIntoView({ block: 'nearest', inline: 'nearest' }) } catch (_) { /* use the measured rect */ }
        const rect = node.getBoundingClientRect?.()
        if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.top) || !Number.isFinite(rect.width) ||
          !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) return false
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
        const hit = document.elementFromPoint?.(x, y)
        if (!hit || (hit !== node && !node.contains?.(hit))) return false
        fileSend.chooserSteps[kind] = true
        fileSend.chooserControls.add(node)
        fileSend.lastChooserClick = { kind, node }
        const menuHost = node.closest?.('[role="menu"], gem-menu, .mat-mdc-menu-panel')
        const menuClasses = menuHost
          ? (menuHost.getAttribute?.('class') || '').trim().split(/\s+/).filter((name) => /^[a-zA-Z0-9_-]{1,48}$/.test(name)).slice(0, 8)
          : []
        return {
          status: result, kind, x, y,
          target: {
            tag: node.tagName.toLowerCase(),
            dataTestId: node.getAttribute('data-test-id') || node.getAttribute('data-testid') || '',
            ariaExpanded: node.getAttribute('aria-expanded') || '',
            ariaHaspopup: node.getAttribute('aria-haspopup') || ''
          },
          measured: {
            rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
            hitTag: hit?.tagName?.toLowerCase?.() || '',
            ...(menuClasses.length ? { menuClasses } : {})
          }
        }
      }
      const labels = PAGE.fileLocalUploadLabels || []
      const menus = [...document.querySelectorAll('[role="menu"]')].filter((node) => node.getClientRects().length > 0 && !node.closest?.('[aria-hidden="true"]'))
      const candidates = [...new Set(menus.flatMap((menu) => [...menu.querySelectorAll(CONTROL_SELECTOR + ',[role="menuitem"]')]))].filter((node) => {
        if (!visibleControl(node)) return false
        const clone = node.cloneNode(true)
        clone.querySelectorAll('svg, mat-icon, gem-icon, [aria-hidden="true"]').forEach((icon) => icon.remove())
        return labels.includes(collapse(node.getAttribute('aria-label') || '')) || labels.includes(collapse(clone.textContent || ''))
      })
      const rectSnapshotOf = (node, menuHost) => {
        const rect = node.getBoundingClientRect?.()
        if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.top) || !Number.isFinite(rect.width) ||
          !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) return null
        const menuRect = menuHost?.getBoundingClientRect?.()
        const hasMenuRect = menuRect && Number.isFinite(menuRect.left) && Number.isFinite(menuRect.top) &&
          Number.isFinite(menuRect.width) && Number.isFinite(menuRect.height) && menuRect.width > 0 && menuRect.height > 0
        return {
          left: rect.left, top: rect.top, width: rect.width, height: rect.height,
          menuLeft: hasMenuRect ? menuRect.left : null, menuTop: hasMenuRect ? menuRect.top : null,
          menuWidth: hasMenuRect ? menuRect.width : null, menuHeight: hasMenuRect ? menuRect.height : null
        }
      }
      const boxesClose = (a, b) => !!a && !!b &&
        ['left', 'top', 'width', 'height', 'menuLeft', 'menuTop', 'menuWidth', 'menuHeight'].every((key) =>
          (a[key] === null && b[key] === null) ||
          (typeof a[key] === 'number' && typeof b[key] === 'number' && Math.abs(a[key] - b[key]) <= 1))
      const waitForStableMenuItem = (node) => {
        try { node.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) } catch (_) { /* use the measured rect */ }
        const menuHost = node.closest?.(CHOOSER_MENU_HOST_SELECTOR)
        // Snap finite opening/transition animations on occluded or unfocused views to
        // their final 1.0x geometry before measuring; if finishing a closing animation
        // hides the item, abort instead of clicking it.
        finishChooserMenuAnimations(node, menuHost)
        if (!visibleControl(node)) {
          fileSend.chooserStabilization = null
          return false
        }
        const box = rectSnapshotOf(node, menuHost)
        if (!box) return false
        const scale = chooserMenuScaleState(node, menuHost)
        const now = Date.now()
        const prev = fileSend.chooserStabilization
        if (!prev || prev.node !== node || !boxesClose(prev.box, box)) {
          fileSend.chooserStabilization = { node, box, firstSeenAt: now, stableSince: now }
          return false
        }
        prev.box = box
        // Never fall through to clicking a menu item while it is still scaled down
        // (e.g. Gemini's upward-opening menu at 0.5x shifts "上传文件" onto Drive at 1.0x).
        if (scale.scaled) {
          prev.stableSince = now
          return false
        }
        if (now - prev.firstSeenAt < 800 && (now - prev.stableSince < 100 || runningChooserMenuAnimations(node, menuHost).length > 0)) {
          return false
        }
        return true
      }
      const local = [...document.querySelectorAll(PAGE.fileLocalUploadSelector)].filter(visibleControl)
      if (local.length === 1 && !fileSend.chooserSteps.native && unused(local[0])) {
        if (local[0].closest?.(CHOOSER_MENU_HOST_SELECTOR) && !waitForStableMenuItem(local[0])) return 'waiting'
        const click = clickOnce('native', local[0], 'activated')
        if (click) fileSend.chooserStabilization = null
        return click
      }
      // Only the unique local upload entry in a visible menu qualifies. Drive/photos,
      // hidden helper buttons and filenames mentioned in history cannot qualify.
      // Wait for upward-opening menu animations to finish and reach 1.0x scale before
      // returning a point, otherwise the measured local-upload rect can shift onto
      // Google Drive mid-click.
      if (candidates.length === 1 && !fileSend.chooserSteps.caption && unused(candidates[0])) {
        if (!waitForStableMenuItem(candidates[0])) return 'waiting'
        const click = clickOnce('caption', candidates[0], 'waiting')
        if (click) fileSend.chooserStabilization = null
        return click
      }
      if (!menus.length) fileSend.chooserStabilization = null
      if (!menus.length && !local.length && !fileSend.chooserSteps.menu) {
        const root = attachmentRoot()
        const menu = (PAGE.fileUploadMenuSelectors || []).flatMap((selector) => [...(root?.querySelectorAll(selector) || [])]).find(unused)
        if (!menu) return 'waiting'
        // The main process has already intercepted file chooser dialogs.
        return clickOnce('menu', menu, 'waiting')
      }
      return 'waiting'
    },
    /** Re-verify right after mouseMoved (before mousePressed/mouseDown) that the pointer still hits the chosen control at 1.0x scale. */
    verifyChooserClickTarget(token, x, y) {
      if (!fileSend || fileSend.token !== token || fileSend.selected || fileSend.submitted || fileSend.edited) {
        return { ok: false, reason: 'missing-file-send' }
      }
      const click = fileSend.lastChooserClick
      if (!click?.node) return { ok: false, reason: 'missing-target' }
      const { kind, node } = click
      const visibleControl = (el) => el && el.isConnected !== false &&
        (!document.body || typeof document.body.contains !== 'function' || document.body.contains(el)) &&
        el.getClientRects().length > 0 && !el.closest?.('[aria-hidden="true"]') && !controlDisabled(el)
      if (!visibleControl(node)) return { ok: false, reason: 'target-detached' }
      const menuHost = node.closest?.(CHOOSER_MENU_HOST_SELECTOR) || null
      if (kind === 'caption' && !menuHost) return { ok: false, reason: 'menu-closed' }
      if (kind === 'caption' || (kind === 'native' && menuHost)) {
        const scale = chooserMenuScaleState(node, menuHost)
        if (scale.scaled) {
          return { ok: false, reason: 'target-scaled', scaleX: Math.round(scale.scaleX * 1000) / 1000, scaleY: Math.round(scale.scaleY * 1000) / 1000 }
        }
      }
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'invalid-coords' }
      const hit = document.elementFromPoint?.(x, y)
      if (!hit || (hit !== node && !node.contains?.(hit))) {
        return { ok: false, reason: 'hit-mismatch', hitTag: hit?.tagName?.toLowerCase?.() || '' }
      }
      return { ok: true }
    },
    /** Allow one measured chooser control to be tried again after a lost native event. */
    resetFileChooserAttempt(token) {
      if (!fileSend || fileSend.token !== token || fileSend.selected || fileSend.submitted) return false
      const click = fileSend.lastChooserClick
      if (!click) return false
      fileSend.chooserControls.delete(click.node)
      delete fileSend.chooserSteps[click.kind]
      fileSend.lastChooserClick = null
      if (click.kind === 'caption') fileSend.chooserStabilization = null
      return true
    },
    hasExternalPicker() {
      return [...document.querySelectorAll('[role="dialog"].google-picker, .google-picker.modal-dialog')].some((node) => isVisibleElement(node))
    },
    fileChooserDiagnostics(token) {
      const root = attachmentRoot()
      const composer = getComposer()
      const snapshot = attachmentSnapshot()
      const visibleControl = (node) => node.getClientRects().length > 0 && !node.closest?.('[aria-hidden="true"]') && !controlDisabled(node)
      const menus = [...document.querySelectorAll('[role="menu"]')].filter(visibleControl)
      const native = PAGE.fileLocalUploadSelector ? [...document.querySelectorAll(PAGE.fileLocalUploadSelector)].filter(visibleControl) : []
      const captions = [...new Set(menus.flatMap((menu) => [...menu.querySelectorAll(CONTROL_SELECTOR + ',[role="menuitem"]')]))].filter((node) => {
        if (!visibleControl(node)) return false
        const clone = node.cloneNode(true)
        clone.querySelectorAll('svg, mat-icon, gem-icon, [aria-hidden="true"]').forEach((icon) => icon.remove())
        return (PAGE.fileLocalUploadLabels || []).includes(collapse(node.getAttribute('aria-label') || '')) ||
          (PAGE.fileLocalUploadLabels || []).includes(collapse(clone.textContent || ''))
      })
      const safeToken = (raw) => (typeof raw === 'string' && /^[a-zA-Z0-9_.:-]{1,80}$/.test(raw) ? raw : '')
      const safeClasses = (node) => (node.getAttribute('class') || '').trim().split(/\s+/).filter((name) => /^[a-zA-Z0-9_-]{1,48}$/.test(name)).slice(0, 8)
      const activeNames = (fileSend?.files || []).map((file) => String(file?.fileName || '').toLowerCase()).filter(Boolean)
      const safeUiText = (raw, limit = 64) => {
        const text = collapse(raw || '')
        if (!text) return ''
        if (text.length > limit || /https?:\/\/|file:\/\/|@|[a-zA-Z]:[\\/]|\\|(?:^|\s)\/[^\s/]+\//.test(text)) return `[len:${text.length}]`
        const lower = text.toLowerCase()
        if (activeNames.some((name) => name && lower.includes(name))) return `[file:${text.length}]`
        return text
      }
      const rectOf = (node) => {
        const rect = node.getBoundingClientRect?.()
        if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.top) || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return null
        return { raw: rect, box: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) } }
      }
      const hitOf = (node, measured) => {
        if (!measured || measured.raw.width <= 0 || measured.raw.height <= 0 || typeof document.elementFromPoint !== 'function') return { hitMatched: null, hitTag: '' }
        const hit = document.elementFromPoint(measured.raw.left + measured.raw.width / 2, measured.raw.top + measured.raw.height / 2)
        return { hitMatched: !!hit && (hit === node || !!node.contains?.(hit)), hitTag: hit?.tagName?.toLowerCase?.() || '' }
      }
      const iconsOf = (node) => [...node.querySelectorAll('mat-icon, gem-icon')].slice(0, 4).map((icon) =>
        safeToken(icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || icon.getAttribute('svgicon') || '')).filter(Boolean)
      const keywordsOf = (raw) => {
        const lower = String(raw || '').toLowerCase()
        return ['文件', '上传', '图片', '照片', '本地', '电脑', '设备', '附件', '云端硬盘', '代码', '文档', '表格',
          'file', 'upload', 'image', 'photo', 'local', 'computer', 'device', 'attach', 'drive', 'code', 'document'].filter((word) => lower.includes(word))
      }
      const triggerNodes = [...new Set([
        ...(PAGE.fileUploadMenuSelectors || []).flatMap((selector) => [...(root || document).querySelectorAll(selector)]),
        ...(root ? [...root.querySelectorAll('button[aria-haspopup="menu"], [role="button"][aria-haspopup="menu"]')] : [])
      ])].slice(0, 6)
      const menuButtons = triggerNodes.map((node) => {
        const measured = rectOf(node)
        const hit = hitOf(node, measured)
        return {
          tag: node.tagName.toLowerCase(), visible: isVisibleElement(node), disabled: controlDisabled(node),
          inRoot: !!(root && root.contains(node)),
          dataTestId: safeToken(node.getAttribute('data-test-id') || node.getAttribute('data-testid') || ''),
          ariaHaspopup: safeToken(node.getAttribute('aria-haspopup') || ''),
          ariaExpanded: safeToken(node.getAttribute('aria-expanded') || ''),
          ariaControlsPresent: !!node.getAttribute('aria-controls'),
          ariaLabel: safeUiText(node.getAttribute('aria-label'), 48),
          icons: iconsOf(node), rect: measured?.box || null, ...hit
        }
      })
      const popupCandidates = [...document.querySelectorAll('[role="menu"], gem-menu, .mat-mdc-menu-panel, .cdk-overlay-pane')].filter((node) =>
        isVisibleElement(node) && !attachmentHasMessages(node) && !node.querySelector('[contenteditable="true"], textarea'))
      const itemSelector = CONTROL_SELECTOR + ',[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],gem-menu-item,a,label'
      const chooserMenus = popupCandidates.filter((node, _index, all) =>
        !all.some((other) => other !== node && node.contains(other) && !other.matches('.cdk-overlay-pane'))
      ).slice(0, 4).map((menu) => {
        const measured = rectOf(menu)
        const matchedItems = [...menu.querySelectorAll(itemSelector)]
        const items = (matchedItems.length ? matchedItems : [...(menu.childNodes || [])].filter((child) => child.nodeType === 1)).slice(0, 20).map((item) => {
          const clone = item.cloneNode(true)
          clone.querySelectorAll('svg, mat-icon, gem-icon, [aria-hidden="true"]').forEach((icon) => icon.remove())
          const rawText = collapse(clone.textContent || '')
          const labelNode = clone.querySelector('.label, [class*="label"], [class*="title"]')
          const itemRect = rectOf(item)
          const hit = hitOf(item, itemRect)
          const scale = chooserMenuScaleState(item, menu)
          return {
            tag: item.tagName.toLowerCase(), role: safeToken(item.getAttribute('role') || ''),
            dataTestId: safeToken(item.getAttribute('data-test-id') || item.getAttribute('data-testid') || ''),
            classes: safeClasses(item), visible: isVisibleElement(item), disabled: controlDisabled(item),
            ariaHaspopup: safeToken(item.getAttribute('aria-haspopup') || ''),
            ariaExpanded: safeToken(item.getAttribute('aria-expanded') || ''),
            ariaChecked: safeToken(item.getAttribute('aria-checked') || ''),
            icons: iconsOf(item), ariaLabel: safeUiText(item.getAttribute('aria-label'), 48),
            primaryLabel: safeUiText(labelNode?.textContent || '', 48),
            text: safeUiText(rawText, 64), textLength: rawText.length,
            keywords: keywordsOf(rawText + ' ' + (item.getAttribute('aria-label') || '')),
            hasButtonChild: !!item.querySelector('button, [role="button"]'),
            hasFileInput: !!item.querySelector('input[type="file"]'),
            menuScaled: scale.scaled,
            ...(scale.scaled ? {
              scaleX: Math.round(scale.scaleX * 1000) / 1000,
              scaleY: Math.round(scale.scaleY * 1000) / 1000,
              scaleReason: scale.reason
            } : {}),
            rect: itemRect?.box || null, ...hit
          }
        })
        return {
          tag: menu.tagName.toLowerCase(), role: safeToken(menu.getAttribute('role') || ''),
          dataTestId: safeToken(menu.getAttribute('data-test-id') || menu.getAttribute('data-testid') || ''),
          classes: safeClasses(menu), rect: measured?.box || null,
          childCount: [...(menu.childNodes || [])].filter((child) => child.nodeType === 1).length,
          runningAnimationCount: runningChooserMenuAnimations(menu, menu).length, items
        }
      })
      const chooserFileInputs = [...document.querySelectorAll('input[type="file"]')].slice(0, 8).map((input) => ({
        accept: String(input.accept || '').slice(0, 120), multiple: !!input.multiple, disabled: !!input.disabled,
        visible: isVisibleElement(input), connected: input.isConnected !== false,
        inMenu: !!input.closest?.('[role="menu"], gem-menu, .cdk-overlay-pane'),
        inRoot: !!(root && root.contains(input)),
        parentTag: input.parentElement?.tagName?.toLowerCase?.() || '',
        parentDataTestId: safeToken(input.parentElement?.getAttribute?.('data-test-id') || input.parentElement?.getAttribute?.('data-testid') || '')
      }))
      return {
        rootFound: !!root, menuCount: menus.length, localEntryCount: native.length, captionEntryCount: captions.length,
        entryAmbiguous: native.length > 1 || captions.length > 1,
        entryClicked: !!(fileSend?.chooserSteps.caption || fileSend?.chooserSteps.native),
        localSelectorAllCount: PAGE.fileLocalUploadSelector ? document.querySelectorAll(PAGE.fileLocalUploadSelector).length : 0,
        visibilityState: typeof document.visibilityState === 'string' ? document.visibilityState : '',
        hasFocus: typeof document.hasFocus === 'function' ? document.hasFocus() : null,
        viewport: Number.isFinite(window.innerWidth) && Number.isFinite(window.innerHeight)
          ? { width: Math.round(window.innerWidth), height: Math.round(window.innerHeight) } : null,
        composerFound: !!composer, composerEmpty: composer ? composerMatches(composer, '') : null, stopFound: !!findStopButton(),
        chooserSteps: { menu: !!fileSend?.chooserSteps.menu, caption: !!fileSend?.chooserSteps.caption, native: !!fileSend?.chooserSteps.native },
        draftCardCount: snapshot.cards, draftImageCount: snapshot.images, draftInputFileCount: snapshot.inputFiles,
        draftUploading: snapshot.uploading, draftError: snapshot.error, draftEvidence: draftAttachmentEvidence(snapshot),
        programmatic: !!state.programmatic, hasFileSend: !!fileSend,
        ...(typeof token === 'string' && token ? { fileSendMatches: fileSend?.token === token } : {}),
        fileSendSelected: !!fileSend?.selected, fileSendEdited: !!fileSend?.edited, fileSendSubmitted: !!fileSend?.submitted,
        menuButtons, chooserMenus, chooserFileInputs
      }
    },
    fileSelectionApplied(token) {
      if (fileSend?.token === token) fileSend.selected = true
    },
    refreshFileInput(token) {
      if (!fileSend || fileSend.token !== token || fileSend.selected || fileSend.edited) return false
      const composer = getComposer()
      if (!composer || !composerMatches(composer, '')) return false
      const input = findAttachmentInput(fileSend.files)
      if (!input) return false
      fileSend.input?.removeAttribute('data-codex-file-input')
      fileSend.input = input
      input.setAttribute('data-codex-file-input', token)
      return true
    },
    fileInputRefreshDiagnostics(token) {
      const hasFileSend = !!fileSend
      const fileSendMatches = hasFileSend && fileSend.token === token
      const fileSendSelected = !!fileSend?.selected
      const fileSendEdited = !!fileSend?.edited
      const programmatic = !!state.programmatic
      const previousInputConnected = !!fileSend?.input?.isConnected
      const composer = getComposer()
      const composerFound = !!composer
      const composerEmpty = composerFound && composerMatches(composer, '')
      const inspection = fileSendMatches ? inspectAttachmentInput(fileSend.files || []) : null
      let reason = 'ok'
      if (!hasFileSend) reason = 'missing-file-send'
      else if (!fileSendMatches) reason = 'token-mismatch'
      else if (fileSendSelected) reason = 'already-selected'
      else if (fileSendEdited) reason = 'file-send-edited'
      else if (!composerFound) reason = 'composer-missing'
      else if (!composerEmpty) reason = 'composer-not-empty'
      else reason = inspection.reason
      return {
        reason,
        hasFileSend,
        fileSendMatches,
        fileSendSelected,
        fileSendEdited,
        programmatic,
        composerFound,
        composerEmpty,
        rootFound: inspection ? !!inspection.root : !!attachmentRoot(),
        previousInputConnected,
        ...(inspection ? {
          inputCount: inspection.inputCount,
          nearbyInputCount: inspection.nearbyInputCount,
          eligibleInputCount: inspection.eligibleInputCount
        } : {})
      }
    },
    attachmentDiagnostics: (files = fileSend?.files || []) => {
      const composer = getComposer()
      const root = attachmentRoot()
      const send = findSendButton()
      const snapshot = attachmentSnapshot()
      return {
        ...snapshot, composerFound: !!composer,
        rootIsForm: !!root?.matches('form'),
        nameEvidence: attachmentNameEvidence(snapshot.nameSources, files, snapshot.cardTexts),
        nameSourceCount: snapshot.nameSources.length,
        sendFound: !!send, sendDisabled: send ? controlDisabled(send) : null,
        draftEmpty: composer ? collapse(readComposer(composer)) === '' : null, stopFound: !!findStopButton(),
        lastBlockReason: lastUserSendBlock,
        // Counts only: diagnostics never return file-card or conversation text.
        attachmentAncestors: (() => {
          const ancestors = []
          for (let node = composer?.parentElement, depth = 0; node && node !== document.body && depth < 16; node = node.parentElement, depth++) {
            const hasMessages = attachmentHasMessages(node)
            const isForm = node.matches('form')
            if (hasMessages) { ancestors.push({ depth, hasMessages: true, isForm }); break }
            const labels = [...node.querySelectorAll('[title], [aria-label]')].map((item) => [item.getAttribute('title'), item.getAttribute('aria-label')].filter(Boolean).join(' ')).join(' ')
            ancestors.push({
              depth, hasMessages: false, isForm, selectedRoot: node === root,
              controls: node.querySelectorAll(CONTROL_SELECTOR).length,
              fileInputs: node.querySelectorAll('input[type="file"]').length,
              visible: isVisibleElement(node),
              images: node.querySelectorAll('img').length,
              textNameMatches: files.filter((file) => String(node.textContent || '').includes(file.fileName)).length,
              labelNameMatches: files.filter((file) => labels.includes(file.fileName)).length
            })
          }
          return ancestors
        })(),
        // How the composer form shows each file once its full name is gone: booleans, counts,
        // lengths and fixed keywords only. Tells a removed card from a renamed or split label.
        attachmentShape: (() => {
          const scope = composer?.closest('form') || root
          if (!scope) return null
          const clone = scope.cloneNode(true)
          clone.querySelectorAll('textarea, [contenteditable]:not([contenteditable="false"]), input').forEach((node) => node.remove())
          const text = collapse(clone.textContent || '')
          const labelsOf = (node) => [node, ...node.querySelectorAll('[title], [aria-label], [alt]')]
            .map((item) => [item.getAttribute('title'), item.getAttribute('aria-label'), item.getAttribute('alt')].filter(Boolean).join(' ')).join(' ')
          const labels = labelsOf(scope)
          const lower = (value) => String(value || '').toLowerCase()
          const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const parts = (file) => {
            const name = String(file.fileName || ''), dot = name.lastIndexOf('.')
            return { name, stem: dot > 0 ? name.slice(0, dot) : name, extension: dot > 0 ? name.slice(dot + 1) : '' }
          }
          const hasStem = (source, stem) => !!stem && lower(source).includes(lower(stem))
          const hasExtension = (source, extension) => !!extension &&
            new RegExp(`(^|[^\\p{L}\\p{N}])\\.?${escape(extension)}($|[^\\p{L}\\p{N}])`, 'iu').test(source)
          const typeWords = ['markdown', 'document', 'file', 'text', 'pdf', '文档', '文件', '文本'].filter((word) => lower(text + ' ' + labels).includes(word))
          const removePattern = /remove|delete|删除|移除|close|关闭|取消/i
          const removeControls = [...scope.querySelectorAll(CONTROL_SELECTOR)].filter((node) =>
            removePattern.test([node.getAttribute('aria-label'), node.getAttribute('title')].filter(Boolean).join(' ')) && !node.contains(composer))
          // The nearest container of each remove control that is still apart from the composer: the card itself.
          const cards = removeControls.slice(0, 5).map((control) => {
            let card = control
            for (let level = 0; level < 4 && card.parentElement && card.parentElement !== scope && !card.parentElement.contains(composer); level++) card = card.parentElement
            const cardText = collapse(card.textContent || ''), cardLabels = labelsOf(card)
            return {
              visible: isVisibleElement(card), textLength: cardText.length, labelLength: cardLabels.length,
              images: card.querySelectorAll('img').length, svgs: card.querySelectorAll('svg').length,
              progress: card.querySelectorAll('[role="progressbar"], progress, [class*="animate-spin"]').length,
              stemSeen: files.some((file) => hasStem(cardText + ' ' + cardLabels, parts(file).stem)),
              extensionSeen: files.some((file) => hasExtension(cardText + ' ' + cardLabels, parts(file).extension)),
              nameSeen: files.some((file) => !!file.fileName && (cardText + ' ' + cardLabels).includes(file.fileName))
            }
          })
          return {
            textLength: text.length, labelLength: labels.length, typeWords,
            removeControls: removeControls.length, cards,
            progress: scope.querySelectorAll('[role="progressbar"], progress, [class*="animate-spin"]').length,
            images: scope.querySelectorAll('img').length, svgs: scope.querySelectorAll('svg').length,
            files: files.slice(0, 5).map((file, index) => {
              const { name, stem, extension } = parts(file)
              return { index, nameText: !!name && text.includes(name), nameLabel: !!name && labels.includes(name),
                stemText: hasStem(text, stem), stemLabel: hasStem(labels, stem),
                extensionText: hasExtension(text, extension), extensionLabel: hasExtension(labels, extension) }
            })
          }
        })(),
        // Page-level notices (toasts, alerts) the site may show when it drops a file. Length and fixed keywords only.
        pageAlerts: [...document.querySelectorAll('[role="alert"], [role="status"], [aria-live="assertive"], [aria-live="polite"], [data-sonner-toast], .toast')]
          .filter((node) => isVisibleElement(node) && collapse(node.textContent || ''))
          .slice(0, 6).map((node) => {
            const text = collapse(node.textContent || '').toLowerCase()
            return {
              role: ['alert', 'status'].includes(node.getAttribute('role')) ? node.getAttribute('role') : node.hasAttribute('data-sonner-toast') ? 'toast' : 'live',
              inComposer: !!composer?.closest('form')?.contains(node), textLength: text.length,
              keywords: ['失败', '无法', '不支持', '错误', '过大', '上限', '重试', 'error', 'failed', 'unable', 'unsupported', 'too large', 'limit', 'try again']
                .filter((word) => text.includes(word))
            }
          }),
        // Where each image counted in `images` sits, so a page icon mistaken for a
        // draft preview can be told apart from a real one. Never the full src.
        draftImages: (() => {
          if (!root) return []
          const anchor = composer?.getBoundingClientRect()
          return attachmentDraftImages(root, attachmentDraftCards(root)).slice(0, 8).map((img) => {
            let depth = null
            for (let node = composer?.parentElement, level = 0; node && node !== document.body && level < 16; node = node.parentElement, level++) {
              if (node.contains(img)) { depth = level; break }
            }
            const source = img.currentSrc || img.src || ''
            let scheme = 'none'
            let host = ''
            if (source) {
              try {
                const url = new URL(source, location.href)
                scheme = url.protocol.replace(/:$/, '')
                if (scheme === 'https' || scheme === 'http') host = url.hostname
              } catch { scheme = 'invalid' }
            }
            const rect = img.getBoundingClientRect()
            const landmark = img.closest('nav, aside, header, footer, a, button, [role="button"]')
            return {
              depth, scheme, host,
              naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight,
              width: Math.round(rect.width), height: Math.round(rect.height),
              offsetX: anchor ? Math.round(rect.left - anchor.left) : null,
              offsetY: anchor ? Math.round(rect.top - anchor.top) : null,
              visible: isVisibleElement(img), complete: img.complete,
              altLength: String(img.getAttribute('alt') || '').length,
              landmark: landmark ? (landmark.getAttribute('role') === 'button' ? 'role-button' : landmark.tagName.toLowerCase()) : ''
            }
          })
        })(),
        userAttachmentAncestors: (() => {
          const unit = fileUserTurnRoot(fileSend?.lastCheckedTurn)
          if (!unit) return []
          const root = fileAttachmentRoot(unit)
          const files = fileSend.files
          const ancestors = []
          for (let node = unit, depth = 0; node && node !== document.body && depth < 7; node = node.parentElement, depth++) {
            const boundary = node === unit ? { hasOtherMessages: false, hasAssistant: false, hasComposer: false } : fileTurnBoundary(node, unit)
            // Report the boundary itself without reading another message's text.
            if (boundary.hasOtherMessages || boundary.hasAssistant || boundary.hasComposer) { ancestors.push({ depth, selectedRoot: false, ...boundary }); break }
            const text = fileTurnText(node)
            ancestors.push({ depth, selectedRoot: node === root, ...boundary, images: collectImages(node).filter(imageLooksLikeAttachment).length, filenameMatches: files.filter((file) => text.includes(file.fileName)).length })
          }
          return ancestors
        })(),
        ...attachmentInputDiagnostics(files, composer, root),
        ...(!composer ? {
          composerVisibility: (() => {
            const safeToken = (raw) => (typeof raw === 'string' && /^[a-zA-Z0-9_.:-]{1,80}$/.test(raw) ? raw : '')
            const safeTag = (node) => safeToken(node?.tagName?.toLowerCase?.() || '')
            const safeClasses = (node) => (node?.getAttribute?.('class') || '').trim().split(/\s+/).filter((name) => /^[a-zA-Z0-9_-]{1,48}$/.test(name)).slice(0, 6)
            const rectInfo = (node) => {
              const rects = typeof node?.getClientRects === 'function' ? node.getClientRects() : null
              const rectCount = rects ? rects.length : null
              const box = typeof node?.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null
              const rect = box && [box.left, box.top, box.width, box.height].every(Number.isFinite)
                ? { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) }
                : null
              return { rectCount, rect }
            }
            const visibilityOf = (node) => {
              if (!node || typeof getComputedStyle !== 'function') return ''
              try { return safeToken(getComputedStyle(node).visibility) } catch { return '' }
            }
            const childCustomTags = (rootNode) => {
              const tags = []
              const seen = new Set()
              for (const child of [...(rootNode?.querySelectorAll?.('*') || [])].slice(0, 120)) {
                const tag = safeTag(child)
                if (!tag || !tag.includes('-') || seen.has(tag)) continue
                seen.add(tag)
                tags.push(tag)
                if (tags.length >= 6) break
              }
              return tags
            }
            const editTurnSelector = PAGE.focus?.edit?.turnSelector || ':not(*)'
            const nativeEditSelector = PAGE.nativeEdit?.rowSelector || ':not(*)'
            const rawCandidates = [...new Set((PAGE.composerSelectors || []).flatMap((selector) => [...document.querySelectorAll(selector)]))]
            const candidates = rawCandidates.slice(0, 6).map((node) => {
              const { rectCount, rect } = rectInfo(node)
              const blockedBy = []
              for (let cur = node, depth = 0; cur && cur !== document && depth < 24; cur = cur.parentElement, depth++) {
                const hasHidden = !!cur.hasAttribute?.('hidden')
                const hasInert = !!cur.hasAttribute?.('inert')
                const ariaHidden = cur.getAttribute?.('aria-hidden') === 'true'
                const vis = visibilityOf(cur)
                if (hasHidden || hasInert || ariaHidden || vis === 'hidden' || vis === 'collapse') {
                  blockedBy.push({
                    depth, tag: safeTag(cur), role: safeToken(cur.getAttribute?.('role') || ''),
                    dataTestId: safeToken(cur.getAttribute?.('data-test-id') || cur.getAttribute?.('data-testid') || ''),
                    classes: safeClasses(cur), hasHidden, hasInert, ariaHidden, visibility: vis
                  })
                  if (blockedBy.length >= 6) break
                }
              }
              return {
                tag: safeTag(node),
                connected: node.isConnected !== false,
                rectCount, rect,
                visibility: visibilityOf(node),
                inEditTurn: !!(node.closest?.(editTurnSelector) || node.closest?.(nativeEditSelector)),
                hiddenAncestor: !!node.closest?.('[hidden]'),
                inertAncestor: !!node.closest?.('[inert]'),
                ariaHiddenAncestor: !!node.closest?.('[aria-hidden="true"]'),
                blockedBy
              }
            })
            const dialogs = [...document.querySelectorAll('[role="dialog"], mat-dialog-container, [aria-modal="true"]')]
              .filter((node) => {
                const { rectCount } = rectInfo(node)
                return (rectCount ?? 0) > 0 || !!node.hasAttribute?.('open')
              })
              .slice(0, 4).map((node) => {
                const { rect } = rectInfo(node)
                return {
                  tag: safeTag(node), role: safeToken(node.getAttribute?.('role') || ''),
                  dataTestId: safeToken(node.getAttribute?.('data-test-id') || node.getAttribute?.('data-testid') || ''),
                  ariaModal: safeToken(node.getAttribute?.('aria-modal') || ''),
                  classes: safeClasses(node), rect, visible: isVisibleElement(node),
                  textLength: collapse(node.textContent || '').length,
                  childTags: childCustomTags(node)
                }
              })
            const overlays = [...document.querySelectorAll('.cdk-overlay-pane')]
              .filter((node) => (rectInfo(node).rectCount ?? 0) > 0)
              .slice(0, 6).map((node) => {
                const { rect } = rectInfo(node)
                const directTags = [...(node.childNodes || [])].filter((child) => child.nodeType === 1).slice(0, 4).map(safeTag).filter(Boolean)
                const childTags = [...new Set([...directTags, ...childCustomTags(node)])].slice(0, 6)
                return {
                  tag: safeTag(node), role: safeToken(node.getAttribute?.('role') || ''),
                  dataTestId: safeToken(node.getAttribute?.('data-test-id') || node.getAttribute?.('data-testid') || ''),
                  classes: safeClasses(node), rect, visible: isVisibleElement(node),
                  textLength: collapse(node.textContent || '').length, childTags
                }
              })
            const overlayBackdropCount = [...document.querySelectorAll('.cdk-overlay-backdrop')]
              .filter((node) => (rectInfo(node).rectCount ?? 0) > 0).length
            return {
              visibilityState: typeof document.visibilityState === 'string' ? document.visibilityState : '',
              hasFocus: typeof document.hasFocus === 'function' ? document.hasFocus() : null,
              activeTag: safeTag(document.activeElement),
              selectorMatches: rawCandidates.length,
              candidates, dialogs, overlays, overlayBackdropCount
            }
          })()
        } : {})
      }
    },
    prepareFileSendCaption(token, caption) {
      if (typeof caption !== 'string' || caption.length > (fileSend?.computer || fileSend?.dotResult?.computer ? 200000 : 50000) || fileSendStatus(token).status !== 'ready') return false
      // Uploads wait on an empty draft. Add the owned question only once the
      // attachment is ready; subsequent user edits still invalidate this send.
      const composer = getComposer()
      if (!composer || !composerMatches(composer, '') || fileSend.caption) return false
      const text = normalizeLineEndings(caption)
      // A rendered prompt can lose Markdown fence delimiters. Match the result itself on the sent turn.
      if (fileSend.computer) fileSend.computer.caption = text
      if (fileSend.dotResult) fileSend.dotResult.text = text
      const isComputerResult = Boolean(fileSend.computer || fileSend.dotResult?.computer)
      const toolResult = !isComputerResult || fileSend.computer?.commandResult === true
      const injection = fileSend.projectNotes?.reviewToken || fileSend.dotResult?.reviewToken ? { prefix: '', metadata: { promptInjected: false } } : userPromptInjection(false, true, toolResult)
      fileSend.resultInjection = injection
      fileSend.resultScope = { generation: state.taskPromptGeneration, path: location.pathname }
      fileSend.resultTextLength = text.length
      fileSend.caption = injection.prefix ? injection.prefix + USER_TEXT_SENTINEL + text : text
      fileSend.captionComposer = composer
      if (fileSend.caption && !insertText(composer, fileSend.caption)) { fileSend.edited = true; return false }
      if (fileSend.dotResult) reportDotInjection(fileSend.dotResult, injection)
      else reportUserInjection(injection)
      return true
    },
    /**
     * Why an inserted caption stopped reading as ready. Lengths, flags and a few code points at the
     * first difference only; the caption and draft text themselves are never returned.
     */
    fileSendCaptionDiagnostics(token) {
      if (!fileSend || fileSend.token !== token) return { fileSendPresent: !!fileSend, tokenMatches: false }
      const composer = getComposer()
      const caption = fileSend.caption || ''
      const actual = composer ? readComposer(composer) : ''
      const expected = collapse(caption), seen = collapse(actual)
      let firstDiffAt = -1
      if (expected !== seen) { firstDiffAt = 0; while (firstDiffAt < expected.length && expected[firstDiffAt] === seen[firstDiffAt]) firstDiffAt++ }
      const codes = (text) => firstDiffAt < 0 ? [] : [...text.slice(Math.max(0, firstDiffAt - 3), firstDiffAt + 3)].map(char => char.codePointAt(0))
      const root = attachmentRoot()
      const alerts = root ? [...root.querySelectorAll('[role="alert"]')] : []
      const invalid = root ? [...root.querySelectorAll('[aria-invalid="true"]')] : []
      const previous = fileSend.captionComposer || null
      return {
        tokenMatches: true, edited: fileSend.edited, submitted: fileSend.submitted,
        computerStale: !!fileSend.computer && (fileSend.computer.generation !== state.taskPromptGeneration ||
          fileSend.computer.path !== location.pathname || !state.computerUseEnabled),
        composerFound: !!composer, composerSame: !!composer && composer === previous,
        previousComposerConnected: previous ? previous.isConnected : null, composerTag: composer ? composer.tagName : null,
        composerInvalid: composer?.getAttribute('aria-invalid') === 'true',
        captionLength: caption.length, composerTextLength: actual.length, exactMatch: actual === caption,
        collapsedMatch: expected === seen, collapsedCaptionLength: expected.length, collapsedComposerLength: seen.length,
        firstDiffAt, captionCodesAtDiff: codes(expected), composerCodesAtDiff: codes(seen),
        rootFound: !!root, alertCount: alerts.length,
        alerts: alerts.slice(0, 3).map(element => collapse(element.innerText || element.textContent).slice(0, 80)),
        invalidCount: invalid.length, invalidTags: invalid.slice(0, 3).map(element => element.tagName)
      }
    },
    submitFileSend(token) {
      if (fileSendStatus(token).status !== 'ready') return false
      if (fileSend.focus && (!fileSend.focus.prepared || fileSend.focus.generation !== state.taskPromptGeneration)) return false
      const button = findSendButton()
      const dot = fileSend.focus?.dot || fileSend.dotResult
      const turns = dot ? dotUserRows() : fileUserTurns()
      const positions = turns.map(fileUserTurnPosition).filter((position) => position !== null)
      fileSend.baselineUser = {
        node: turns.at(-1) || null, tailKey: fileUserTurnKey(turns.at(-1)), count: turns.length, keys: new Set(turns.map(fileUserTurnKey).filter(Boolean)),
        turnIds: new Set(turns.map(fileUserTurnId).filter(Boolean)),
        maxPosition: positions.length ? Math.max(...positions) : turns.length ? null : -1,
        grouped: PAGE.fileGroupedUserTurns ? groupedFileBaseline(turns, PAGE.fileGroupedUserTurns) : null
      }
      if (dot) {
        fileSend.submitted = true
        pressButton(button)
        return true
      }
      fileSend.baselineAssistant = lastAssistantId()
      const focusBaselineNode = latestReplyNode(queryAllAssistant().filter(node => isAssistantTurn(node)))
      focusReplyBaseline = fileSend.baselineAssistant
      focusBaselinePosition = focusRowPosition(focusBaselineNode)
      focusReplyPosition = null
      fileSend.submitted = true
      // App-owned uploads retain the original image bytes in main, bound to this send token.
      // The acknowledgement records those bytes, without scraping a thumbnail from the page.
      // Mark the reply before clicking: a synchronous new assistant turn must not be baselined.
      if (!fileSend.focus) state.replyActionDetected = false
      const fileSendMeta = fileSend.focus ? {
        baselineReplyId: fileSend.baselineAssistant || null,
        groupTurnId: fileSend.focus.group ? fileSend.token : null,
        expectedHint: userTextOf(fileSend.focus.text)
      } : null
      setReplyWaiting(Date.now(), 'file-send-submitted', null, null, fileSend.computer?.commandResult === true, fileSendMeta)
      state.taskActive = true
      state.lastCommandMessageId = fileSend.baselineAssistant
      pressButton(button)
      return true
    },
    releaseFileSend(token) {
      if (fileSend?.token === token) {
        state.programmatic = false
        if ((fileSend.focus || fileSend.dotResult || fileSend.projectNotes) && !fileSend.submitted) {
          if (fileSend.focus?.group && !fileSend.edited) {
            const composer = getComposer()
            if (composer && !findStopButton()) insertText(composer, '')
            groupDraft = null
          }
          discardUserImageCapture(fileSend.focus?.attachmentToken)
          fileSend = null
          return true
        }
        if (fileSend.submitted) {
          // Preserve the main-process 'unknown' outcome and never click again,
          // but don't let an expired acknowledgement block all future replies.
          fileSend = null
          if (state.enabled && state.awaitingReplySince !== 0) scheduleCheck()
        }
      }
      return true
    },
    configure(config) {
      if (!config) return { ...state }
      if (config.dotSurfacePattern !== undefined) dotSurfacePattern = config.dotSurfacePattern ? new RegExp(config.dotSurfacePattern) : null
      if (typeof config.computerPageEpoch === 'string' && config.computerPageEpoch !== computerPageEpoch) {
        releaseCompletionBoundary()
        reportedCompletions.clear()
        computerPageEpoch = config.computerPageEpoch
        computerReplyWait = null
        pendingComputerRecognition = null
        computerSourceSubmissionId = null
        mailSourceSubmissionId = null
        pendingSendCheck = null
        lateReplyWatch = null
        dotSend = null
        dotReply = null
        dotChoiceContinuation = null
        if (state.pendingQuestion?.dot) {
          state.pendingQuestion = null
          state.answerDraft = null
        }
      }
      if (config.computerProtocol && Array.isArray(config.computerProtocol.definitions)) {
        computerProtocolContext = { definitions: config.computerProtocol.definitions,
          stepToken: typeof config.computerProtocol.stepToken === 'string' ? config.computerProtocol.stepToken : null }
      }
      if (typeof config.enabled === 'boolean') {
        state.enabled = config.enabled
        if (!state.enabled && dotReply) dotReply.terminal = false
      }
      if (typeof config.compactionWorker === 'boolean') state.compactionWorker = config.compactionWorker
      if (typeof config.computerUseEnabled === 'boolean') {
        state.computerUseEnabled = config.computerUseEnabled
        if (!config.computerUseEnabled) { computerReplyWait = null; pendingComputerRecognition = null }
      }
      if (config.sendBlock === null || typeof config.sendBlock === 'string') {
        const block = config.sendBlock || null
        // Tell the user who just tried that the wait is over; never announce it unprompted.
        if (state.sendBlock && !block && sendBlockNotice?.isConnected) showSendBlockNotice('Windows 桌面助手已就绪，现在可以发送了。', 3000)
        state.sendBlock = block
      }
      if (typeof config.promptInjectionEnabled === 'boolean') state.promptInjectionEnabled = config.promptInjectionEnabled
      if ('projectNotesVersion' in config) {
        state.projectNotesVersion = typeof config.projectNotesVersion === 'string' && /^[a-f0-9]{24}$/.test(config.projectNotesVersion)
          ? config.projectNotesVersion
          : null
      }
      if (typeof config.prefix === 'string') state.prefix = config.prefix
      if (typeof config.chatgptHomePromptStart === 'string') chatgptHomePromptStart = collapse(config.chatgptHomePromptStart)
      if (['full', 'delta', 'reminder', 'none', null].includes(config.injectionMode)) state.injectionMode = config.injectionMode
      if (typeof config.injectionReason === 'string' || config.injectionReason === null) state.injectionReason = config.injectionReason
      if (typeof config.injectionPlanToken === 'string' || config.injectionPlanToken === null) state.injectionPlanToken = config.injectionPlanToken
      if (typeof config.replyProtocolPrefix === 'string') state.replyProtocolPrefix = config.replyProtocolPrefix
      if (typeof config.replyProtocolOnToolResults === 'boolean') state.replyProtocolOnToolResults = config.replyProtocolOnToolResults
      state.contextPrefixUsage = config.contextPrefixUsage
      state.contextReminderUsage = config.contextReminderUsage
      if (Number.isSafeInteger(config.replyProtocolVersion) && config.replyProtocolVersion > 0) state.replyProtocolVersion = config.replyProtocolVersion
      if (typeof config.prefixIncludesReplyProtocol === 'boolean') state.prefixIncludesReplyProtocol = config.prefixIncludesReplyProtocol
      if (Number.isSafeInteger(config.prefixReplyProtocolLength) && config.prefixReplyProtocolLength >= 0) {
        state.prefixReplyProtocolLength = config.prefixReplyProtocolLength
      } else if (typeof config.prefix === 'string') {
        state.prefixReplyProtocolLength = 0
      }
      if (Number.isSafeInteger(config.replyProtocolFullLength) && config.replyProtocolFullLength > 0) state.replyProtocolFullLength = config.replyProtocolFullLength
      // Restore main's snapshot after a full reload, or accept a NEW task boundary.
      // Reconfiguring the same task (environment probe, mode toggle) must not undo a
      // prompt send that the page has confirmed before main receives its report.
      if (Number.isSafeInteger(config.taskPromptGeneration) &&
          config.taskPromptGeneration >= state.taskPromptGeneration &&
          (!taskPromptConfigured || config.taskPromptGeneration > state.taskPromptGeneration)) {
        if (config.taskPromptGeneration > state.taskPromptGeneration) {
          releaseCompletionBoundary()
          if (state.pendingQuestion?.dot) {
            state.pendingQuestion = null
            state.answerDraft = null
          }
          if (!state.awaitingReplySince) focusReviewToken = null
          computerReplyWait = null
          computerSourceSubmissionId = null
          mailSourceSubmissionId = null
          pendingComputerRecognition = null
          state.programmatic = false
          draftRejected = false
          state.failedCommand = null
          state.commandRecoveryUsed = false
        }
        state.taskPromptGeneration = config.taskPromptGeneration
        state.taskPromptInjected = config.taskPromptInjected === true
        taskPromptConfigured = true
      }
      // Tool choices change inside the same task: refresh the next human prompt without
      // changing its generation, live question, or outstanding computer request.
      if (Number.isSafeInteger(config.toolPromptRevision) && config.toolPromptRevision >= 0 &&
          (state.toolPromptRevision === null || config.toolPromptRevision >= state.toolPromptRevision)) {
        const changed = state.toolPromptRevision !== null && config.toolPromptRevision > state.toolPromptRevision
        state.toolPromptRevision = config.toolPromptRevision
        if (changed) state.taskPromptInjected = false
      }
      /*
       * The site's selectors arrive with the config, because this script is injected as
       * source and cannot import anything: the main process is the only place that knows
       * which platform this page is. Merged rather than replaced so a partial descriptor
       * keeps ChatGPT's defaults instead of matching nothing at all.
       */
      if (config.page && typeof config.page === 'object') {
        // `composerKind` is accepted for documentation but deliberately not used: the
        // read/write path decides from the ELEMENT (see readComposer), so a site that
        // changes its composer still works without a descriptor update.
        const { composerKind: _kind, ...selectors } = config.page
        if (!!PAGE.dotChat !== (selectors.dotChat === true)) {
          state.taskActive = false
          state.programmatic = false
          fileSend = null
        }
        PAGE = { ...PAGE, dotChat: false, computerUseRequests: false, computerPositionUserBoundary: false, computerReplyIgnoreSelectors: [], computerReplyAllRoots: false, conversationPathPattern: '', newChatPathPattern: '', ignoreHiddenReplyNodes: false, assistantRoleSelectors: [], replyStreamingAttribute: '', messageIdAttrs: [], disabledControlSelectors: [], conversationLinkSelectors: [], syncVisibleConversationLinks: false, continueButtonLabels: [], stoppedReplyLabels: [], replyError: null, failedReplyRetry: null, usageLimit: null, humanVerification: null, focus: null, nativeEdit: null, rawResponseCapture: '', answerCharts: null, fileTurnPositionAttr: '', fileTurnPositionSelector: '', fileAssistantSelectors: [], fileUserTurnSelector: '', fileUserTurnFallbackSelector: '', fileUserTurnKeyAttr: '', fileUserTurnIdAttr: '', fileImagesMayUseNames: false, fileDuplicateNameSuffix: false, fileSplitNameCards: false, fileAttachmentCardSelector: '', fileDraftCardSelector: '', fileDraftIgnoreSelector: '', fileDraftImageSelector: '', fileSentImageSelector: '', fileDraftNameReferenceAttribute: '', fileUploadProgressSelector: '', fileComposerRootSelector: '', fileUploadMenuSelectors: [], fileLocalUploadSelector: '', fileLocalUploadLabels: [],
          answerImages: null, fileGroupedUserTurns: null, fileApprovalDialogSelector: '', fileInputSelector: '',
          assistantReplyHasSections: false, assistantReplyStatusSelector: '', assistantReplyAnnouncementPrefix: '', assistantThinkingPrefixPattern: '', assistantThinkingStatusPattern: '', ...selectors }
        assistantThinkingPrefix = selectors.assistantThinkingPrefixPattern ? new RegExp(selectors.assistantThinkingPrefixPattern) : null
        assistantThinkingStatus = selectors.assistantThinkingStatusPattern ? new RegExp(selectors.assistantThinkingStatusPattern) : null
        if (PAGE.rawResponseCapture === 'deepseek') ensureDeepSeekRawStore()
        observeReplyMutations()
      }
      // A freshly (re)loaded page has no message of ours outstanding, so nothing
      // it renders can be a reply to us.
      if (config.armBaseline === true) {
        focusReviewToken = null
        if (focusModelCache) delete focusModelCache.firstSendGeneration
        setReplyWaiting(0, 'configured-baseline')
        state.lastCommandMessageId = null
        state.pendingQuestion = null
        state.answerDraft = null
        state.failedCommand = null
        state.commandRecoveryUsed = false
      }
      report({
        event: 'configured',
        enabled: state.enabled,
        promptInjectionEnabled: state.promptInjectionEnabled,
        prefixLength: state.prefix.length,
        replyProtocolVersion: state.replyProtocolVersion,
        taskPromptInjected: state.taskPromptInjected,
        taskPromptGeneration: state.taskPromptGeneration
      })
      if (PAGE.computerUseRequests && PAGE.focus?.composerModeChoice) sampleGeminiComputerMode()
      if (PAGE.syncVisibleConversationLinks) scheduleVisibleHistorySync()
      if (PAGE.usageLimit) scheduleUsageLimitCheck()
      else if (usageLimitState) checkUsageLimit()
      syncHumanVerificationPoll()
      if (PAGE.humanVerification) scheduleHumanVerificationCheck()
      else if (humanVerificationState) checkHumanVerification()
      scheduleRenderedAssistantHistory()
      restoreChatgptHomeDraft()
      return { ...state }
    },

    /** Clear taskActive for a settled generation without touching a newer turn or live wait. */
    finishIdleTask(expectedGeneration) {
      if (!Number.isSafeInteger(expectedGeneration) || expectedGeneration !== state.taskPromptGeneration ||
          state.awaitingReplySince !== 0 || state.programmatic || state.pendingQuestion) return false
      state.taskActive = false
      return true
    },

    /** Cancel the current task and use the page's native stop control when available. */
    endTask(generation = null) {
      const dot = onDotSurface() || PAGE.dotChat
      // Main has already advanced this boundary. Its configure() may arrive before
      // or after the stop call; applying the same value must never advance it twice.
      if (generation !== null && (!Number.isSafeInteger(generation) || generation < state.taskPromptGeneration)) return false
      pendingCommandFailure = null
      failedCommandReply = null
      if (fileSend) {
        state.programmatic = false
        fileSend = null
      }
      if (settleTimer) {
        clearTimeout(settleTimer)
        settleTimer = null
      }

      /*
       * Report what the stop button looked like BEFORE clicking it.
       *
       * `findStopButton()` is the only thing in this app that can stop ChatGPT generating, and
       * it is the one selector group nothing has ever observed: the DOM probe reported all four
       * as MISS, but no probe tick ever ran while a reply was streaming, so those MISSes proved
       * nothing. That left "does 结束任务 actually stop the model?" unanswerable from the
       * outside — the caller just received `true` either way, which is a claim, not a fact.
       *
       * The toolbar inventory is what makes it answerable. It is the probe's own traversal, so
       * when the composer's primary slot holds the stop button this names it — aria label, test
       * id, class and all — and the selector can be written from the log rather than guessed. Read
       * before the click, because clicking is precisely what removes it from the page.
       */
      /*
       * `aria-label="停止"` is not unique to ChatGPT's streaming control. In the idle
       * composer the language / voice control can expose the same label, so blindly
       * clicking a selector match makes 结束任务 open that control when the model is
       * no longer producing output.
       *
       * Keep the selector as generation detection still needs the measured live label,
       * but only act on it while this task is genuinely waiting for a model reply. A
       * detected command keeps `awaitingReplySince` armed while its terminal result is
       * prepared, hence the additional `replyActionDetected` guard: at that point the
       * model reply has already finished and the similarly-labelled idle control must
       * not be touched.
       */
      const modelReplyPending = state.awaitingReplySince !== 0 && !state.replyActionDetected &&
        (!dot || dotTyping() || dotReplacingActivity())
      const stop = modelReplyPending ? findStopButton() : null
      /*
       * When no stop SELECTOR matched, try the composer's primary action instead.
       *
       * DeepSeek cannot have a stop selector at all — see `clickPrimaryWhileWaiting` — so on
       * that site this is the only thing that can stop a reply, and it is not a guess: it is
       * gated on a reply actually being pending and the composer being empty.
       */
      const primaryFallback = !dot && modelReplyPending && stop === null ? clickPrimaryWhileWaiting() : null

      if (!dot) report({
        event: 'end-task',
        stopButtonFound: stop !== null,
        stopButton: stop ? describeControl(stop) : null,
        // WHICH entry matched, so a working list can be pruned instead of left as a guess.
        matchedBy: stop
          ? PAGE.stopButtonSelectors.filter((selector) => {
              try {
                return stop.matches(selector)
              } catch (_) {
                return false
              }
            })
          : [],
        // What the structural fallback clicked, or null when it did not run.
        primaryFallback: primaryFallback ? describeControl(primaryFallback) : null,
        ...toolbarSnapshot(),
        awaitingReply: state.awaitingReplySince !== 0,
        taskActive: state.taskActive
      })

      if (stop && typeof stop.click === 'function') stop.click()
      state.programmatic = false
      focusReviewToken = null
      setReplyWaiting(0, 'task-ended')
      state.taskActive = false
      resetTaskPrompt(generation === null ? state.taskPromptGeneration + 1 : generation)
      draftRejected = false
      state.pendingQuestion = null
      state.answerDraft = null
      state.lastCommandMessageId = dot ? null : lastAssistantId()
      state.lastUnparsedMessageId = null
      if (dot) {
        state.replyActionDetected = false
        computerResultToken = null
        dotUnconfirmedSend = null
        dotUnsentResult = null
        if (dotSend) dotSend.cancelled = true
        dotReply = { ...dotDocumentScope(), stopped: true }
      }
      return true
    },

    /**
     * Type `text` into the composer and submit it WITHOUT the system prompt.
     * Used to hand command output or collected user answers back to the model.
     *
     * Resolves only once the send has been CONFIRMED (the composer cleared), so
     * callers can tell the user the truth instead of assuming success.
     *
     * @returns Promise<'ok' | 'no-composer' | 'busy' | 'insert-failed' | 'stuck'>
     */
    /** App-owned composer: the same confirmed user-send path and prompt boundary. */
    prepareFocusSendRetry(failureId, expectedPath, token) {
      if (location.pathname !== expectedPath || typeof token !== 'string' || !token || token.length > 160) return { ok: false }
      const failure = focusSendFailureOf(), composer = getComposer()
      if (!failure || failure.data.id !== failureId || !failure.data.retryable || !composer) return { ok: false }
      if (focusSendRetry || state.programmatic || fileSend || focusEditing || state.pendingQuestion ||
        (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) || findStopButton() ||
        collapse(readComposer(composer)) || draftAttachmentEvidence() || hasDraftImageAttachment()) return { ok: false, outcome: 'busy' }
      const button = failure.button
      try { button.scrollIntoView({ block: 'nearest' }) } catch (_) { /* no synthetic fallback */ }
      const rect = button.getBoundingClientRect(), x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2)
      const hit = document.elementFromPoint(x, y)
      if (!hit || !(hit === button || button.contains(hit)) || controlDisabled(button)) return { ok: false }
      const pending = { token, path: expectedPath, generation: state.taskPromptGeneration, received: false,
        baseline: lastAssistantId(), confirming: false,
        onClick: event => {
          if (focusSendRetry === pending && event.isTrusted && (event.target === button || button.contains(event.target))) pending.received = true
        } }
      focusSendRetry = pending
      state.programmatic = true
      document.addEventListener('click', pending.onClick, true)
      return { ok: true, x, y }
    },
    async finishFocusSendRetry(token, dispatched) {
      const pending = focusSendRetry
      if (!pending || pending.token !== token) return 'unavailable'
      if (!dispatched) { releaseFocusSendRetry(pending); return 'cancelled' }
      if (pending.confirming) return 'busy'
      pending.confirming = true
      const current = () => focusSendRetry === pending && location.pathname === pending.path && state.taskPromptGeneration === pending.generation
      try {
        const deadline = Date.now() + 8000
        while (current() && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 120))
          if (!current()) return 'cancelled'
          if (pending.received && !focusSendFailureOf() && (findStopButton() || lastAssistantId() !== pending.baseline)) {
            state.replyActionDetected = false
            setReplyWaiting(Date.now(), 'message-retry')
            state.taskActive = true
            scheduleScrollToBottom()
            return 'ok'
          }
        }
        return !current() ? 'cancelled' : focusSendFailureOf() ? 'stuck' : 'unknown'
      } finally { releaseFocusSendRetry(pending) }
    },
    async retryFocusReply(id, path, generation) {
      if (!PAGE.replyError || path !== location.pathname || generation !== state.taskPromptGeneration ||
        focusReplyError?.path !== path || focusReplyError.id !== id || !focusReplyError.allowRerun) return 'unavailable'
      const composer = getComposer()
      if (!composer) return 'unavailable'
      if (state.programmatic || state.taskActive || state.awaitingReplySince || state.pendingQuestion || focusEditing ||
        (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) ||
        fileSend || findStopButton() || collapse(readComposer(composer)) || draftAttachmentEvidence()) return 'busy'
      const failure = latestReplyError()
      const button = failure?.id === id ? replyRerunButton(failure.node) : null
      if (!button) return 'unavailable'

      const pending = { path, generation }
      focusReplyRerun = pending
      state.programmatic = true
      try {
        pressButton(button)
        const deadline = Date.now() + 3000
        while (Date.now() < deadline) {
          if (focusReplyRerun !== pending || location.pathname !== path || state.taskPromptGeneration !== generation) return 'cancelled'
          const current = latestReplyError()
          if (!current || current.id !== id || current.message !== failure.message) {
            state.lastCommandMessageId = null
            state.replyActionDetected = false
            setReplyWaiting(Date.now(), 'reply-rerun')
            state.taskActive = true
            report({ event: 'reply-rerun', messageId: id, taskPromptGeneration: generation, pagePath: path, computerPageEpoch })
            scheduleCheck()
            return 'ok'
          }
          await new Promise(resolve => setTimeout(resolve, 120))
        }
        return 'unknown'
      } finally {
        if (focusReplyRerun === pending) {
          focusReplyRerun = null
          state.programmatic = false
        }
      }
    },
    async sendUser(text, expectedPath, options = null) {
      lastUserSendBlock = null
      const element = getComposer()
      if (!element) return Promise.resolve('no-composer')
      // The host still limits user text to 20K. Focus sends may add a bounded,
      // explicit skill activation block before the user-text boundary.
      if (typeof text !== 'string' || !text.trim() || text.length > (options?.fromFocus === true ? 22000 : 20000)) return Promise.resolve('invalid')
      if (onDotSurface() || PAGE.dotChat) {
        const scheduledRunId = options?.scheduledRunId
        const reviewToken = options?.reviewToken
        const skillsReady = reviewToken !== undefined
          ? options.fromFocus === true && state.enabled && !scheduledRunId && dotScopedSkillReady(reviewToken, options.userSkills)
          : dotSkillsReady(options?.userSkills)
        if (!dotThread() || location.pathname !== expectedPath || !(options?.fromFocus || scheduledRunId) ||
          !skillsReady) return 'unavailable'
        if (scheduledRunId && (!state.enabled || !state.promptInjectionEnabled || state.awaitingReplySince !== 0 ||
          computerResultToken !== 'scheduled:' + scheduledRunId || options.computerResultToken !== computerResultToken)) return 'busy'
        return submitDotText(element, normalizeLineEndings(text), { userSkills: options.userSkills, scheduledRunId, reviewToken,
          resultToken: options.computerResultToken, conversationPromptInjected: !!scheduledRunId && options.conversationPromptInjected === true,
          scope: options.scope })
      }
      // Same guards as before, each now named in the raw-send log: a bare 'busy' left
      // "the focus view cannot send after startup" with nothing to read.
      const busy = (reason, details = {}) => {
        lastUserSendBlock = reason
        report({ event: 'raw-busy', reason, composerTextLength: readComposer(element).length, ...details })
        return Promise.resolve('busy')
      }
      if (location.pathname !== expectedPath) return busy('conversation-changed')
      if (options?.force === true) await clearForResume()
      if (state.programmatic) return busy('programmatic-send')
      if (fileSend) return busy('file-send')
      if (state.pendingQuestion) return busy('awaiting-reply')
      if (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) return busy('cancel-dialog-open')
      // A human focus send has the same availability as the native composer. Other
      // callers (scheduled goals/dialogs) still respect the outstanding task wait.
      if (options?.fromFocus === true) {
        if (focusGenerationState() !== 'idle' || focusEditing || focusModeChanging || nativeEditRetry || safetyLeak.busy) return busy('model-generating')
      } else if (state.awaitingReplySince !== 0) return busy('awaiting-reply')
      if (findStopButton()) return busy('model-generating', { stopButtonFound: true })
      if (collapse(readComposer(element)) !== '') return busy('text-draft')
      const attachments = attachmentSnapshot()
      if (draftAttachmentEvidence(attachments)) return busy('attachment-draft', {
        attachmentRootFound: attachments.rootFound, attachmentCards: attachments.cards,
        attachmentInputFiles: attachments.inputFiles, attachmentImages: attachments.images, attachmentUploading: attachments.uploading,
        ...attachmentDraftBlockDetails(attachments)
      })
      if (hasDraftImageAttachment()) return busy('image-draft')
      const conversationPromptInjected = !!options?.scheduledRunId && options.conversationPromptInjected === true
      const injection = options?.reviewToken ? { prefix: '', metadata: { promptInjected: false } } : userPromptInjection(conversationPromptInjected)
      if (injection.metadata.promptInjected && !state.prefix) return Promise.resolve('unavailable')
      const payload = injection.prefix ? injection.prefix + USER_TEXT_SENTINEL + normalizeLineEndings(text) : normalizeLineEndings(text)
      const sendContext = { taskPromptGeneration: state.taskPromptGeneration, ...injection.metadata, conversationPromptInjected,
        ...(options?.userSkills ? { userSkills: options.userSkills } : {}),
        ...(options?.reviewToken ? { reviewToken: options.reviewToken } : {}),
        ...(options?.scope ? { scope: options.scope, ...(!options.scope.allowNewConversation ? { path: expectedPath } : {}) } : {}),
        ...(options?.scheduledRunId ? { scheduledRunId: options.scheduledRunId, computerResultToken: options.computerResultToken, path: expectedPath } : {}) }
      state.programmatic = true
      if (!insertText(element, payload) || !composerMatches(element, payload)) {
        if (options?.scope?.group) {
          insertText(element, '')
          groupDraft = null
        }
        state.programmatic = false
        return Promise.resolve('insert-failed')
      }
      if (options?.scope) options.scope.payload = payload
      if (options?.scope?.group) groupDraft = { path: location.pathname, text: readComposer(element) }
      reportUserInjection(injection)
      return new Promise(resolve => submitWithRetry(
        payload, 0, false, resolve, Date.now() + SEND_TIMEOUT_MS, 0,
        Date.now() + SEND_BUTTON_GRACE_MS, null, sendContext
      ))
    },

    sendScopedUser(text, expectedPath, token, allowNewConversation = false, group = false, canSubmit = null) {
      if (typeof token !== 'string' || !/^[\w-]{1,128}$/.test(token)) return Promise.resolve('invalid')
      if (scopedUserSend || state.programmatic) {
        lastUserSendBlock = 'programmatic-send'
        return Promise.resolve('busy')
      }
      const scope = { token, path: expectedPath, allowNewConversation, group, canSubmit, cancelled: false, attempted: false, payload: null }
      scopedUserSend = scope
      return this.sendUser(text, expectedPath, { scope, fromFocus: group }).finally(() => {
        if (scopedUserSend === scope) scopedUserSend = null
      })
    },

    cancelScopedUser(token) {
      const scope = scopedUserSend
      if (!scope || scope.token !== token) return
      scope.cancelled = true
      // Remove only our exact draft; never erase text the user has since edited.
      const element = getComposer()
      if (scope.payload && location.pathname === scope.path && element && composerMatches(element, scope.payload)) insertText(element, '')
      scopedUserSend = null
      state.programmatic = false
    },

    sendScheduledUser(text, expectedPath, runId, conversationPromptInjected = false) {
      if (typeof runId !== 'string' || !/^[\w-]{1,128}$/.test(runId)) return Promise.resolve('invalid')
      const token = 'scheduled:' + runId
      computerResultToken = token
      const promptKnown = conversationPromptInjected === true || state.taskPromptInjected || conversationPromptInHistory()
      return this.sendUser(text, expectedPath, { scheduledRunId: runId, computerResultToken: token, conversationPromptInjected: promptKnown }).finally(() => {
        if (computerResultToken === token) computerResultToken = null
      })
    },

    async editUser(request, expectedPath) {
      const diagnostic = {}
      const outcome = await editFocusUser(request, expectedPath, diagnostic)
      return { outcome, diagnostic }
    },

    /** Metadata from main's passive observer, scoped to this one outstanding submit. */
    noteEditSubmission(token, submission) {
      if (!focusEditing || focusEditing.token !== token || !focusEditing.submitted || !submission ||
        typeof submission.requestBodyReadable !== 'boolean') return false
      focusEditing.submission = submission
      return true
    },

    async smartUiAction(request, expectedPath) {
      const diagnostic = {}
      const outcome = await actOnSmartUi(request, expectedPath, diagnostic)
      return { outcome, diagnostic }
    },
    resumeDotChoice(token, submissionId) {
      const pending = dotChoiceContinuation
      if (!pending || pending.token !== token) return false
      dotChoiceContinuation = null
      if (!state.enabled || !state.promptInjectionEnabled || !dotDocumentCurrent(pending) || dotSend || state.pendingQuestion ||
        dotReply?.terminal || messageIdOf(dotUserRows().at(-1)) !== pending.userId || submissionId !== 'user:dot-choice:' + token) return false
      const rows = queryAllMessages().filter(isVisibleElement)
      const card = rows.find(row => messageIdOf(row) === pending.cardId)
      if (!dotChoiceCardOf(card)?.data.disabled) return false
      dotReply = { ...dotDocumentScope(), userId: pending.userId, afterChoiceId: pending.cardId, terminal: true, replies: new Map() }
      mailSourceSubmissionId = submissionId
      state.taskActive = true
      state.replyActionDetected = false
      setReplyWaiting(Date.now(), 'dot-choice-confirmed')
      scheduleCheck()
      return true
    },
    prepareSmartUiClick(token) {
      if (!focusEditing || focusEditing.token !== token || focusEditing.generation !== state.taskPromptGeneration) return null
      return focusEditing.nativeClick?.prepare() || null
    },
    failSmartUiClick(token, reason) {
      if (!focusEditing || focusEditing.token !== token || !focusEditing.nativeClick ||
        !['native-click-window-unfocused', 'native-click-dispatch-failed'].includes(reason)) return false
      focusEditing.nativeClick.failure = reason
      return true
    },
    noteSmartUiSubmission(token, submission) {
      if (!focusEditing || focusEditing.token !== token || !focusEditing.submitted || !submission ||
        typeof submission.matched !== 'boolean' || (submission.matched && (typeof submission.text !== 'string' || !submission.text.trim() || submission.text.length > 20000))) return false
      focusEditing.submission = submission
      return true
    },

    /** A missed native card send can be recovered from its adjacent rendered user row. */
    readSmartUiRecovery(sourceIds, expectedPath) {
      const rules = PAGE.focus?.edit
      if (!PAGE.focus?.smartUi || !rules || location.pathname !== expectedPath || focusEditing || state.programmatic ||
        fileSend || state.awaitingReplySince || state.pendingQuestion || !Array.isArray(sourceIds) || sourceIds.length > 200) return null
      const groups = queryAll([rules.turnSelector]).filter(group => isVisibleElement(group) && group.querySelector(rules.userTextSelector))
      if (groups.length < 2) return null
      const group = groups.at(-1), previous = groups.at(-2), user = group.querySelector(rules.userTextSelector)
      const parents = queryAllAssistant().filter(node => previous.contains(node) && sourceIds.includes(messageIdOf(node)) && smartUiCardsOf(node).length > 0)
      const ids = [...new Set(parents.map(messageIdOf))]
      if (ids.length !== 1 || user.querySelector('img, input, textarea, [contenteditable="true"]')) return null
      const userMessageId = group.getAttribute(rules.turnIdAttr), userText = userTextOf(normalizeLineEndings(user.innerText || '')).trim()
      if (!/^[a-zA-Z0-9_:-]{1,160}$/.test(userMessageId || '') || !userText || userText.length > 20000) return null
      return { sourceMessageId: ids[0], userMessageId, userText }
    },
    adoptSmartUiRecovery(recovery, expectedPath) {
      if (!recovery) return false
      const live = this.readSmartUiRecovery([recovery.sourceMessageId], expectedPath)
      if (!live || live.userMessageId !== recovery.userMessageId || live.userText !== recovery.userText) return false
      // Align only the passive focus reader. Historical replies must never arm command execution.
      focusReplyBaseline = recovery.sourceMessageId
      focusBaselinePosition = null
      focusReplyPosition = null
      return true
    },

    prepareFocusModelClick(token, step) {
      const operation = focusModeChanging, click = operation?.click
      if (!operation || operation.token !== token || !click || click.step !== step || click.prepared || !operation.current()) return null
      click.prepared = true
      const point = focusModelClickPoint(click.target, click.fraction, click.dismiss, click.validate)
      if (!point.ok) { click.dispatched = false; click.detailReason = point.detail; click.diagInfo = point.diagInfo || null; return null }
      return point.keyCode ? { keyCode: point.keyCode } : { x: point.x, y: point.y, ...(click.hover ? { hover: true } : {}) }
    },
    finishFocusModelClick(token, step, dispatched, reason = null) {
      const operation = focusModeChanging, click = operation?.click
      if (!operation || operation.token !== token || !click || click.step !== step || ![true, false, null].includes(dispatched) ||
        (dispatched === true && !click.prepared) || !operation.current()) return false
      click.dispatched = dispatched
      if (dispatched === false && ['native-click-window-unfocused', 'native-click-unreachable', 'native-click-dispatch-failed'].includes(reason)) click.reason = reason
      return true
    },
    /** One owned menu operation, driven by trusted native input and confirmed from DOM state. */
    async updateModelSettings(kind, value, expectedPath, token, allowToolWait = false) {
      const result = (outcome, reason) => ({ outcome, reason, settings: focusModelSettingsOf() })
      const rules = PAGE.focus?.modelSettings
      if (!rules || !['read', 'model', 'effort'].includes(kind) || typeof token !== 'string' ||
        !/^[a-zA-Z0-9-]{1,80}$/.test(token) || (kind === 'read' ? value !== null : typeof value !== 'string' || value.length > 80)) return result('invalid', 'invalid-request')
      const composer = getComposer()
      const existingAiStudioMenu = rules.kind === 'aistudio' ? focusAiStudioModelMenu() : null
      if (location.pathname !== expectedPath || (!composer && !existingAiStudioMenu)) return result('unavailable', 'page-unavailable')
      if (focusModeChanging || focusEditing || fileSend || state.programmatic ||
        (state.awaitingReplySince && !(allowToolWait === true && state.replyActionDetected)) || state.pendingQuestion ||
        (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) || findStopButton()) {
        return { ...result('busy', 'page-busy'), diagnostic: { stage: 'prepare', target: 'trigger', detail: 'page-busy', stepCount: 0 } }
      }
      let geminiTaskMode = false
      if (rules.kind === 'gemini') {
        const composerMode = focusGeminiComposerMode(focusComposerModesOf(composer).map(mode => mode.data))
        const settings = focusModelSettingsOf(composerMode)
        geminiTaskMode = settings.effortSupported === false
        if (geminiTaskMode && kind === 'effort') return { outcome: 'unavailable', reason: 'option-unavailable', settings }
      }
      const operation = { token, generation: state.taskPromptGeneration, path: expectedPath, click: null, lastFailure: null, step: 0, current: null }
      operation.current = () => focusModeChanging === operation && location.pathname === operation.path && state.taskPromptGeneration === operation.generation
      const deadline = Date.now() + 10000
      const waitFor = async (predicate, timeout = 1100) => {
        const end = Math.min(deadline, Date.now() + timeout)
        while (operation.current() && Date.now() < end) {
          if (predicate()) return true
          await new Promise(resolve => setTimeout(resolve, 40))
        }
        return operation.current() && predicate()
      }
      const diag = { stage: 'prepare', target: null, detail: null, settleMs: 0, extra: null }
      const note = (stage, target, detail = null, settleMs = 0, extra = null) => {
        diag.stage = stage
        diag.target = target
        diag.detail = detail
        if (settleMs > 0) diag.settleMs = settleMs
        diag.extra = extra && typeof extra === 'object' ? extra : null
      }
      const fail = (nextOutcome, nextReason, stage, target, detail, settleMs = 0, extra = null) => {
        note(stage, target, detail, settleMs, extra)
        return [nextOutcome, nextReason]
      }
      const clickDetail = (click, fallback = 'native-input-failed') =>
        operation.lastFailure || click?.detailReason || click?.reason || (click?.dispatched === false ? 'native-click-not-dispatched' : fallback)
      const clickExtra = click => (!operation.lastFailure && click?.diagInfo) || null
      const nativeInput = async (target, { fraction = null, validate = () => true, dismiss = false, hover = false } = {}) => {
        if (!target || !operation.current() || Date.now() >= deadline || operation.step >= 10) {
          operation.lastFailure = !target ? 'control-missing' : !operation.current() ? 'conversation-changed' : operation.step >= 10 ? 'step-limit' : 'target-not-ready'
          return false
        }
        operation.lastFailure = null
        const click = { target, fraction, validate, dismiss, hover, step: ++operation.step, prepared: false, dispatched: null }
        operation.click = click
        report({ event: 'focus-model-click', focusModelToken: token, count: click.step })
        await waitFor(() => click.dispatched !== null)
        return click.dispatched === true && operation.current()
      }
      const confirmed = async predicate => {
        let stable = 0
        return await waitFor(() => { stable = predicate() ? stable + 1 : 0; return stable >= 3 })
      }
      const settleClickTarget = async (getTarget, skipWhen = null, timeout = 500, fraction = null) => {
        let ready = null
        const started = Date.now()
        await waitFor(() => {
          if (skipWhen?.()) { ready = { ok: true }; return true }
          const live = getTarget()
          if (!live) return false
          ready = focusModelClickPoint(live, fraction)
          if (!ready.ok && ready.detail === 'target-offscreen' && ready.scrollable !== false) {
            live.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
            ready = focusModelClickPoint(live, fraction)
            if (!ready.ok && ready.detail === 'target-offscreen' && ready.scrollable !== false) {
              live.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'instant' })
              ready = focusModelClickPoint(live, fraction)
            }
          }
          return ready.ok
        }, timeout)
        return { ready, settleMs: Date.now() - started }
      }
      const openSubmenu = async (toggle, panelOf, sameToggle, markOpened = () => { openedEffortHere = true }) => {
        if (panelOf()) return panelOf()
        markOpened()
        if (!await nativeInput(toggle, { hover: true, validate: sameToggle })) return null
        if (!await waitFor(() => !!panelOf(), 450)) {
          const clicked = await nativeInput(toggle, { validate: () => sameToggle() && !panelOf() })
          if (!clicked && !panelOf()) return null
          if (!await waitFor(() => !!panelOf())) return null
        }
        return panelOf()
      }
      const geminiEffortParts = () => focusGeminiEffortParts(focusModelPickerParts()?.menu, rules)
      const chatgptSubmenu = () => focusChatgptSubmenuParts(focusModelPickerParts()?.menu, rules)
      const dismissChatgptSubmenu = async panel => {
        if (!panel) return false
        const dismissed = await nativeInput(panel, { dismiss: true, validate: () => chatgptSubmenu()?.panel === panel })
        return dismissed && await waitFor(() => !chatgptSubmenu()?.panel, 500)
      }
      const claudeSubmenu = labels => {
        const toggle = focusClaudeSubmenuToggle(focusModelPickerParts()?.menu, labels)
        return toggle ? { toggle, panel: focusClaudeMenuPanel(toggle) } : null
      }
      const activeClaudeSubmenu = () => {
        for (const labels of [rules.effortMenu.toggleLabels, rules.moreModelsLabels]) {
          const sub = claudeSubmenu(labels)
          if (sub?.panel) return sub
        }
        return null
      }
      const dismissClaudeSubmenu = async sub => {
        if (!sub?.panel) return false
        const panel = sub.panel
        const dismissed = await nativeInput(panel, { dismiss: true, validate: () => activeClaudeSubmenu()?.panel === panel })
        return dismissed && await waitFor(() => !activeClaudeSubmenu(), 500)
      }
      focusModeChanging = operation
      let openedHere = false, openedEffortHere = false, openedLegacyHere = false, outcome = 'unknown', reason = 'selection-unconfirmed'
      let openedAiStudioMenu = null, openedAiStudioSettings = null
      let aiStudioMenuCloseRequested = false, aiStudioEffortCloseRequested = false
      // The settings panel and model drawer mount before their buttons can receive native clicks.
      const clickAiStudioControl = async (getTarget, allowOffscreen = false) => {
        const { ready } = await settleClickTarget(getTarget)
        const target = getTarget()
        if (allowOffscreen && ready?.detail === 'target-offscreen' && target && operation.current() &&
          isVisibleElement(target) && !controlDisabled(target)) {
          // The drawer keeps its category chips mounted in a horizontal strip.
          // This fallback runs before any native input has been sent to the control.
          operation.lastFailure = null
          target.click()
          return operation.current()
        }
        if (!target || !ready?.ok) {
          operation.lastFailure = ready?.detail || (target ? 'target-not-ready' : 'control-missing')
          return false
        }
        return nativeInput(target, { validate: () => getTarget() === target })
      }
      const aiStudioCloseButton = menu => {
        for (const selector of [
          rules.closeMenuSelector,
          'button[data-test-close-button]',
          'button[aria-label="Close"], button[aria-label="Close panel"], button[aria-label="Close dialog"], button[aria-label="关闭"], button[aria-label="关闭面板"]'
        ]) {
          const button = selector && focusAiStudioControl(selector, menu)
          if (button) return button
        }
        return null
      }
      const dismissAiStudioMenu = async () => {
        const menu = openedAiStudioMenu
        if (!menu || focusAiStudioModelMenu() !== menu) return true
        if (aiStudioMenuCloseRequested) return false
        aiStudioMenuCloseRequested = true
        const dismissed = () => focusAiStudioModelMenu() !== menu
        const clicked = await clickAiStudioControl(() => dismissed() ? null : aiStudioCloseButton(menu), true)
        if (dismissed() || (clicked && await waitFor(dismissed, 600))) return true
        if (operation.click?.reason === 'native-click-window-unfocused' || !operation.current() || dismissed()) {
          return dismissed()
        }
        // Fall back to Escape if the close button selector changed, was occluded, or did not dismiss the dialog.
        const escaped = await nativeInput(menu, { dismiss: true, validate: () => focusAiStudioModelMenu() === menu })
        return dismissed() || (escaped && await waitFor(dismissed, 600))
      }
      const dismissAiStudioEffort = async () => {
        if (!openedEffortHere) return true
        const { effortTrigger, effortMenu } = focusModelPickerParts() || {}
        if (!effortTrigger) return false
        const expanded = () => effortTrigger.getAttribute('aria-expanded') === 'true'
        const sameTrigger = () => focusModelPickerParts()?.effortTrigger === effortTrigger
        const ownsKeyboardFocus = () => effortTrigger.contains(document.activeElement) || effortMenu?.contains(document.activeElement)
        if (expanded()) {
          if (aiStudioEffortCloseRequested || !operation.current()) return false
          aiStudioEffortCloseRequested = true
          if (ownsKeyboardFocus()) {
            if (!await nativeInput(effortTrigger, { dismiss: true, validate: () => sameTrigger() && ownsKeyboardFocus() })) return false
          } else if (sameTrigger() && isVisibleElement(effortTrigger) && !controlDisabled(effortTrigger)) {
            // A programmatic open can leave keyboard focus outside the combobox.
            effortTrigger.click()
          }
          if (!await waitFor(() => !expanded(), 500)) return false
        }
        openedEffortHere = false
        return true
      }
      const readAiStudioEffort = async model => {
        const trigger = focusModelPickerParts()?.effortTrigger
        if (!trigger || controlDisabled(trigger)) {
          return kind === 'read' && !trigger ? ['ok', 'settings-read'] :
            fail('unavailable', 'option-unavailable', 'locate', 'effort-menu', trigger ? 'target-disabled' : 'toggle-missing')
        }
        const sameTrigger = () => focusModelPickerParts()?.effortTrigger === trigger && focusModelSettingsOf().model === model
        if (trigger.getAttribute('aria-expanded') !== 'true') {
          if (!await clickAiStudioControl(() => sameTrigger() && trigger.getAttribute('aria-expanded') !== 'true' ? trigger : null, true)) {
            return fail('unavailable', 'native-input-failed', 'open', 'effort-menu', clickDetail(operation.click))
          }
          openedEffortHere = true
        }
        if (!await waitFor(() => !!focusModelPickerParts()?.effortMenu)) {
          return fail('unknown', 'menu-unavailable', 'locate', 'effort-menu', 'menu-not-mounted')
        }
        const options = () => focusAiStudioEffortOptions(focusModelPickerParts()?.effortMenu)
        if (!await waitFor(() => options().length > 0)) {
          return fail('unknown', 'menu-unavailable', 'locate', 'effort-menu', 'options-empty')
        }
        focusModelSettingsOf()
        if (kind === 'read') return ['ok', 'settings-read']
        const locate = () => options().find(option => option.value === value && !option.disabled)
        const selected = locate()
        if (!selected) return fail('unavailable', 'option-unavailable', 'locate', 'effort-option', 'option-missing')
        if (selected.selected) return ['ok', 'selection-confirmed']
        if (!await clickAiStudioControl(() => sameTrigger() ? locate()?.node : null, true)) {
          return fail('unknown', 'native-input-failed', 'verify', 'effort-option', clickDetail(operation.click))
        }
        return await confirmed(() => {
          const settings = focusModelSettingsOf()
          return focusModelPickerParts()?.effortTrigger?.getAttribute('aria-expanded') === 'false' &&
            settings.model === model && settings.effort === value
        }) ? ['ok', 'selection-confirmed'] : fail('unknown', 'selection-unconfirmed', 'verify', 'effort-option', 'selection-unconfirmed')
      }
      try {
        const perform = async () => {
          if (rules.kind === 'aistudio') {
            if (existingAiStudioMenu) {
              // The user's filter and dialog stay as they are during a read.
              return kind === 'read' && focusModelSettingsOf().model ? ['ok', 'settings-read'] :
                fail('unavailable', 'control-missing', 'prepare', 'root-menu', 'target-not-ready')
            }
            const settings = PAGE.focus.runSettings
            if (!focusAiStudioRunSettings()) {
              const open = focusAiStudioControl(settings.openSelector)
              if (!await nativeInput(open, { validate: () => !focusAiStudioRunSettings() &&
                !focusAiStudioModelMenu() && focusAiStudioControl(settings.openSelector) === open })) {
                return fail('unavailable', 'control-missing', 'open', 'trigger', clickDetail(operation.click))
              }
              if (!await waitFor(() => !!focusAiStudioRunSettings())) {
                return fail('unknown', 'menu-unavailable', 'open', 'trigger', 'menu-not-mounted')
              }
              openedAiStudioSettings = focusAiStudioRunSettings()
            }
            focusModelSettingsOf()
            focusAiStudioToolState()
          }
          await waitFor(() => {
            const live = focusModelPickerParts()
            return !!live && !controlDisabled(live.trigger)
          })
          let parts = focusModelPickerParts()
          if (!parts || controlDisabled(parts.trigger)) {
            return fail('unavailable', 'control-missing', 'prepare', 'trigger', parts ? 'target-disabled' : 'control-missing')
          }
          if (rules.kind === 'aistudio') {
            const model = focusModelSettingsOf().model
            if (!model) return fail('unavailable', 'option-unavailable', 'locate', 'trigger', 'active-model-missing')
            if (kind === 'model' && value === model) return ['ok', 'already-selected']
            if (kind === 'effort') return readAiStudioEffort(model)
            const effortAlreadyOpen = parts.effortTrigger?.getAttribute('aria-expanded') === 'true'
            if (kind === 'model' && effortAlreadyOpen) return fail('busy', 'page-busy', 'prepare', 'effort-menu', 'page-busy')
            const effortRead = kind === 'read' ? await readAiStudioEffort(model) : null
            if (effortAlreadyOpen) return effortRead
            if (!await dismissAiStudioEffort()) {
              return fail('unknown', 'menu-close-unconfirmed', 'confirm', 'effort-menu', clickDetail(operation.click, 'menu-close-unconfirmed'))
            }
            if (!await clickAiStudioControl(() => focusAiStudioModelMenu() ? null : focusModelPickerParts()?.trigger, true)) {
              return fail('unknown', 'native-input-failed', 'open', 'root-menu', clickDetail(operation.click))
            }
            if (!await waitFor(() => !!focusAiStudioModelMenu())) {
              return fail('unknown', 'menu-unavailable', 'locate', 'root-menu', 'menu-not-mounted')
            }
            const menu = openedAiStudioMenu = focusAiStudioModelMenu()
            await waitFor(() => !!focusAiStudioCategory(menu, 'Gemini'))
            const choices = category => focusAiStudioModelMenu() === menu ? focusAiStudioModelOptions(menu, category) : []
            const catalog = new Map((kind === 'model' ? focusModelCache.aistudioModels || [] : []).map(option => [option.value, option]))
            let selectedCategory = null, observedOptions = false
            for (const label of ['Gemini', 'Gemma']) {
              const categoryOf = () => focusAiStudioModelMenu() === menu ? focusAiStudioCategory(menu, label) : null
              const category = categoryOf()
              if (!category) continue
              if (category.getAttribute('aria-selected') !== 'true' && !await clickAiStudioControl(categoryOf, true)) {
                if (kind === 'model') return fail('unavailable', 'menu-unavailable', 'locate', 'root-menu', clickDetail(operation.click))
                continue
              }
              // Category selection can update before the previous rows are replaced.
              const optionsOfCategory = () => choices(label).filter(option => option.value.startsWith(label.toLowerCase() + '-'))
              if (!await confirmed(() => optionsOfCategory().length > 0)) continue
              const options = optionsOfCategory()
              observedOptions = true
              for (const { value: id, label: name } of options) catalog.set(id, { value: id, label: name })
              if (kind === 'model' && options.some(option => option.value === value)) {
                selectedCategory = label
                break
              }
            }
            if (!observedOptions) {
              return fail('unavailable', 'model-options-missing', 'locate', 'root-menu', 'model-options-missing')
            }
            focusModelCache.aistudioModels = [...catalog.values()]
            if (kind === 'model') {
              if (!selectedCategory) {
                return fail('unavailable', 'option-unavailable', 'locate', 'model-option', 'option-missing')
              }
              const locate = () => choices(selectedCategory).find(option => option.value === value)?.title
              if (!await clickAiStudioControl(locate, true)) {
                return fail('unknown', 'native-input-failed', 'confirm', 'model-option', clickDetail(operation.click))
              }
              if (!await waitFor(() => focusAiStudioModelMenu() !== menu, 500) && !await dismissAiStudioMenu()) {
                return fail('unknown', 'menu-close-unconfirmed', 'confirm', 'root-menu', clickDetail(operation.click, 'menu-close-unconfirmed'))
              }
              openedAiStudioMenu = null
              if (!await confirmed(() => !focusAiStudioModelMenu() && !!focusModelPickerParts() && focusModelSettingsOf().model === value)) {
                return fail('unknown', 'selection-unconfirmed', 'verify', 'model-option', 'selection-unconfirmed')
              }
              focusAiStudioToolState()
              return ['ok', 'selection-confirmed']
            }
            if (!await dismissAiStudioMenu()) {
              return fail('unknown', 'menu-close-unconfirmed', 'confirm', 'root-menu', clickDetail(operation.click, 'menu-close-unconfirmed'))
            }
            openedAiStudioMenu = null
            if (!await waitFor(() => !!focusModelPickerParts())) {
              return fail('unknown', 'menu-close-unconfirmed', 'confirm', 'root-menu', 'control-missing')
            }
            focusModelSettingsOf()
            return effortRead
          }
          if (parts.trigger.getAttribute('aria-expanded') !== 'true') {
            if (!await nativeInput(parts.trigger, { validate: () => focusModelPickerParts()?.trigger === parts.trigger })) {
              // Only an explicitly rejected first click is safe to retry. A missing
              // acknowledgement or a later failure may already have changed the menu.
              const click = operation.click
              note('open', 'trigger', clickDetail(click))
              return operation.step === 1 && click?.dispatched === false
                ? ['unavailable', click.reason || 'native-click-not-dispatched'] : ['unknown', 'native-input-failed']
            }
            openedHere = true
          }
          if (!await waitFor(() => !!focusModelPickerParts()?.menu)) {
            return fail('unknown', 'menu-unavailable', 'locate', 'root-menu', 'menu-not-mounted')
          }
          if (rules.kind === 'gemini') {
            await waitFor(() => !!focusModelPickerParts()?.menu?.querySelector(rules.modelSelector))
            const effort = geminiEffortParts()
            if (kind !== 'model' && effort && !effort.panel) await waitFor(() => !!geminiEffortParts()?.panel, 500)
          }
          if (rules.kind === 'claude') {
            await waitFor(() => !!focusModelPickerParts()?.menu?.querySelector(rules.modelSelector + ', ' + rules.effortMenu.toggleSelector))
            const openClaudeSub = async (labels, waitSelector, idAttr, targetName) => {
              if (!claudeSubmenu(labels)) { note('locate', targetName, 'toggle-missing'); return null }
              let settled = await settleClickTarget(() => claudeSubmenu(labels)?.toggle, () => !!claudeSubmenu(labels)?.panel)
              let sub = claudeSubmenu(labels)
              // If an open sibling submenu overlaps or blocks this toggle, dismiss it and re-settle once.
              if (sub && !sub.panel && !settled.ready?.ok) {
                const other = activeClaudeSubmenu()
                if (other && other.toggle !== sub.toggle && await dismissClaudeSubmenu(other)) {
                  settled = await settleClickTarget(() => claudeSubmenu(labels)?.toggle, () => !!claudeSubmenu(labels)?.panel)
                  sub = claudeSubmenu(labels)
                }
              }
              if (!sub) { note('locate', targetName, 'toggle-missing', settled.settleMs); return null }
              if (!sub.panel && !settled.ready?.ok) {
                note('open', targetName, settled.ready?.detail || 'target-not-ready', settled.settleMs, settled.ready?.diagInfo)
                return null
              }
              let panel = await openSubmenu(sub.toggle, () => claudeSubmenu(labels)?.panel ?? null,
                () => claudeSubmenu(labels)?.toggle === sub.toggle)
              if (!panel) {
                const other = activeClaudeSubmenu()
                if (other && other.toggle !== sub.toggle && operation.step < 9 && await dismissClaudeSubmenu(other)) {
                  settled = await settleClickTarget(() => claudeSubmenu(labels)?.toggle, () => !!claudeSubmenu(labels)?.panel)
                  sub = claudeSubmenu(labels)
                  if (sub && (sub.panel || settled.ready?.ok)) {
                    panel = await openSubmenu(sub.toggle, () => claudeSubmenu(labels)?.panel ?? null,
                      () => claudeSubmenu(labels)?.toggle === sub.toggle)
                  }
                }
              }
              if (!panel) {
                note('open', targetName, clickDetail(operation.click, 'submenu-no-panel'), settled.settleMs)
                return null
              }
              await waitFor(() => focusClaudeRadioOptions(panel, waitSelector, idAttr).length > 0, 500)
              focusModelSettingsOf()
              const livePanel = claudeSubmenu(labels)?.panel ?? null
              if (!livePanel) { note('verify', targetName, 'panel-vanished', settled.settleMs); return null }
              return livePanel
            }
            if (kind === 'read') {
              focusModelSettingsOf()
              if (claudeSubmenu(rules.moreModelsLabels) &&
                !await openClaudeSub(rules.moreModelsLabels, rules.modelSelector, 'data-model-id', 'more-models')) return ['unknown', 'menu-unavailable']
              if (claudeSubmenu(rules.effortMenu.toggleLabels) &&
                !await openClaudeSub(rules.effortMenu.toggleLabels, rules.effortMenu.optionSelector, 'data-effort-id', 'effort-menu')) return ['unknown', 'menu-unavailable']
              const data = focusModelSettingsOf()
              if (!data.models.length) return fail('unavailable', 'model-options-missing', 'verify', 'root-menu', 'model-options-missing')
              return data.model ? ['ok', 'settings-read'] : fail('unknown', 'selection-unconfirmed', 'verify', 'trigger', 'active-model-missing')
            }
            let data = focusModelSettingsOf()
            if (kind === 'model') {
              if (!data.models.length) return fail('unavailable', 'model-options-missing', 'locate', 'root-menu', 'model-options-missing')
              if (data.model === value) return ['ok', 'already-selected']
              let locate = () => focusClaudeRadioOptions(focusModelPickerParts()?.menu, rules.modelSelector, 'data-model-id')
                .filter(option => option.value === value).map(option => option.node)
              let matches = locate()
              if (!matches.length && claudeSubmenu(rules.moreModelsLabels)) {
                const morePanel = await openClaudeSub(rules.moreModelsLabels, rules.modelSelector, 'data-model-id', 'more-models')
                if (!morePanel) return ['unknown', 'menu-unavailable']
                data = focusModelSettingsOf()
                locate = () => focusClaudeRadioOptions(claudeSubmenu(rules.moreModelsLabels)?.panel, rules.modelSelector, 'data-model-id')
                  .filter(option => option.value === value).map(option => option.node)
                await settleClickTarget(() => locate()[0] || null)
                matches = locate()
              }
              if (!data.models.some(item => item.value === value)) return fail('invalid', 'option-unavailable', 'locate', 'model-option', 'option-missing')
              if (matches.length !== 1) return fail('unavailable', 'option-unavailable', 'locate', 'model-option', matches.length ? 'option-ambiguous' : 'option-missing')
              const target = matches[0]
              if (!await nativeInput(target, { validate: () => {
                const current = locate()
                return current.length === 1 && current[0] === target
              } })) return fail('unknown', 'native-input-failed', 'confirm', 'model-option', clickDetail(operation.click))
              return await confirmed(() => {
                const currentParts = focusModelPickerParts()
                return !!currentParts && currentParts.trigger.getAttribute('aria-expanded') !== 'true' && focusModelSettingsOf().model === value
              }) ? ['ok', 'selection-confirmed'] : fail('unknown', 'selection-unconfirmed', 'verify', 'model-option', 'selection-unconfirmed')
            }
            if (!data.models.length) return fail('unavailable', 'model-options-missing', 'locate', 'root-menu', 'model-options-missing')
            const model = data.model
            if (!model || !claudeSubmenu(rules.effortMenu.toggleLabels)) {
              return data.efforts.length
                ? fail('unavailable', 'control-missing', 'locate', model ? 'effort-menu' : 'trigger', model ? 'toggle-missing' : 'active-model-missing')
                : fail('invalid', 'option-unavailable', 'locate', 'effort-option', 'option-missing')
            }
            const effortPanel = await openClaudeSub(rules.effortMenu.toggleLabels, rules.effortMenu.optionSelector, 'data-effort-id', 'effort-menu')
            if (!effortPanel) return ['unknown', 'menu-unavailable']
            data = focusModelSettingsOf()
            if (!data.efforts.some(item => item.value === value)) return fail('invalid', 'option-unavailable', 'locate', 'effort-option', 'option-missing')
            if (data.effort === value) return ['ok', 'already-selected']
            const locate = () => focusClaudeRadioOptions(claudeSubmenu(rules.effortMenu.toggleLabels)?.panel, rules.effortMenu.optionSelector, 'data-effort-id')
              .filter(option => option.value === value && isVisibleElement(option.node)).map(option => option.node)
            await settleClickTarget(() => locate()[0] || null)
            const matches = locate()
            if (matches.length !== 1) return fail('unavailable', 'option-unavailable', 'locate', 'effort-option', matches.length ? 'option-ambiguous' : 'option-missing')
            const target = matches[0]
            if (!await nativeInput(target, { validate: () => {
              const live = locate()
              return focusModelSettingsOf().model === model && live.length === 1 && live[0] === target
            } })) return fail('unknown', 'native-input-failed', 'confirm', 'effort-option', clickDetail(operation.click))
            return await confirmed(() => {
              const currentParts = focusModelPickerParts()
              const settings = focusModelSettingsOf()
              return !!currentParts && currentParts.trigger.getAttribute('aria-expanded') !== 'true' &&
                settings.model === model && settings.effort === value
            }) ? ['ok', 'selection-confirmed'] : fail('unknown', 'selection-unconfirmed', 'verify', 'effort-option', 'selection-unconfirmed')
          }
          parts = focusModelPickerParts()
          if (!parts?.menu) return fail('unknown', 'menu-unavailable', 'locate', 'root-menu', 'menu-not-mounted')
          if (rules.kind === 'chatgpt') {
            await waitFor(() => !!focusModelPickerParts()?.menu?.querySelector(rules.modelSelector + ', ' + rules.sliderSelector))
            const ensureChatgptListVisible = async (targetFn, targetName = 'model-option') => {
              const currentTarget = targetFn()
              if (currentTarget && isVisibleElement(currentTarget) && !currentTarget.closest?.('[aria-hidden="true"]')) return true
              const visibleToggles = () => [...(focusModelPickerParts()?.menu?.querySelectorAll(rules.viewToggleSelector) || [])]
                .filter(node => isVisibleElement(node) && !node.closest?.('[aria-hidden="true"]'))
              const settledToggle = await settleClickTarget(() => {
                const toggles = visibleToggles()
                return toggles.length === 1 ? toggles[0] : null
              })
              const toggles = visibleToggles()
              if (toggles.length !== 1 || !settledToggle.ready?.ok) {
                note('open', 'submenu', toggles.length !== 1 ? 'toggle-missing' : (settledToggle.ready?.detail || 'target-not-ready'), settledToggle.settleMs, toggles.length === 1 ? settledToggle.ready?.diagInfo : null)
                return false
              }
              if (!await nativeInput(toggles[0], {
                validate: () => { const live = visibleToggles(); return live.length === 1 && live[0] === toggles[0] }
              })) {
                note('open', 'submenu', clickDetail(operation.click), settledToggle.settleMs, clickExtra(operation.click))
                return false
              }
              if (!await waitFor(() => {
                const next = targetFn()
                return !!next && isVisibleElement(next) && !next.closest?.('[aria-hidden="true"]')
              })) {
                note('locate', targetName, 'option-missing')
                return false
              }
              return true
            }
            const openChatgptLegacy = async () => {
              const initial = chatgptSubmenu()
              if (!initial?.toggle) { note('locate', 'more-models', 'toggle-missing'); return null }
              if (initial.panel) return initial.panel
              if (!await ensureChatgptListVisible(() => chatgptSubmenu()?.toggle, 'more-models')) return null
              const settledToggle = await settleClickTarget(() => chatgptSubmenu()?.toggle, () => !!chatgptSubmenu()?.panel, 900)
              const live = chatgptSubmenu()
              if (!live?.toggle) { note('locate', 'more-models', 'toggle-missing', settledToggle.settleMs); return null }
              if (!live.panel && !settledToggle.ready?.ok) {
                note('open', 'more-models', settledToggle.ready?.detail || 'target-not-ready', settledToggle.settleMs, settledToggle.ready?.diagInfo)
                return null
              }
              const panel = await openSubmenu(live.toggle, () => chatgptSubmenu()?.panel ?? null,
                () => chatgptSubmenu()?.toggle === live.toggle, () => { openedLegacyHere = true })
              if (!panel) {
                note('open', 'more-models', clickDetail(operation.click, 'submenu-no-panel'), settledToggle.settleMs, clickExtra(operation.click))
                return null
              }
              await waitFor(() => (focusChatgptModelOptions(panel, rules) || []).length > 0, 500)
              focusModelSettingsOf()
              const activePanel = chatgptSubmenu()?.panel ?? null
              if (!activePanel) { note('verify', 'more-models', 'panel-vanished', settledToggle.settleMs); return null }
              return activePanel
            }
            let data = focusModelSettingsOf()
            const hasLiveModelList = () => {
              const menu = focusModelPickerParts()?.menu
              return !!(menu?.querySelector?.('[data-model-picker-list]') ||
                (menu?.querySelectorAll?.(rules.modelSelector) || []).length > 0)
            }
            const firstVisibleModelOption = () => {
              const menu = focusModelPickerParts()?.menu
              return [...(menu?.querySelectorAll?.(rules.modelSelector) || [])]
                .find(node => isVisibleElement(node) && !node.closest?.('[aria-hidden="true"]')) || null
            }
            if ((kind === 'read' || kind === 'model') && !hasLiveModelList()) {
              if (!await ensureChatgptListVisible(firstVisibleModelOption, 'root-menu')) {
                const missing = diag.detail === 'toggle-missing' || diag.detail === 'option-missing'
                return [missing ? 'unavailable' : 'unknown', missing ? 'model-options-missing' : 'native-input-failed']
              }
              data = focusModelSettingsOf()
            }
            if (kind === 'read') {
              if (!data.models.length) return fail('unavailable', 'model-options-missing', 'locate', 'root-menu', 'model-options-missing')
              if (chatgptSubmenu()?.toggle && !chatgptSubmenu()?.panel) {
                if (!await openChatgptLegacy()) return ['unknown', 'menu-unavailable']
                data = focusModelSettingsOf()
              }
              return data.model ? ['ok', 'settings-read'] : fail('unknown', 'selection-unconfirmed', 'verify', 'trigger', 'active-model-missing')
            }
            if (kind === 'model') {
              if (!data.models.length) return fail('unavailable', 'model-options-missing', 'locate', 'root-menu', 'model-options-missing')
              if (!data.models.some(item => item.value === value) && chatgptSubmenu()?.toggle && !chatgptSubmenu()?.panel) {
                if (!await openChatgptLegacy()) return ['unknown', 'menu-unavailable']
                data = focusModelSettingsOf()
              }
              if (!data.models.some(item => item.value === value)) return fail('invalid', 'option-unavailable', 'locate', 'model-option', 'option-missing')
              if (data.model === value) return ['ok', 'already-selected']
              const locateIn = panel => (focusChatgptModelOptions(panel, rules) || [])
                .filter(option => option.value === value).map(option => option.node)
              let inLegacy = false
              let locate = () => locateIn(focusModelPickerParts()?.menu)
              let matches = locate()
              if (matches.length !== 1) {
                if (!matches.length && chatgptSubmenu()?.toggle) {
                  const legacyPanel = await openChatgptLegacy()
                  if (!legacyPanel) return ['unknown', 'menu-unavailable']
                  inLegacy = true
                  locate = () => locateIn(chatgptSubmenu()?.panel)
                  matches = locate()
                }
                if (matches.length !== 1) return fail('unavailable', 'option-unavailable', 'locate', 'model-option', matches.length ? 'option-ambiguous' : 'option-missing')
              }
              if (!inLegacy && !await ensureChatgptListVisible(() => locate()[0] || null, 'model-option')) {
                return ['unknown', diag.detail === 'option-missing' ? 'menu-unavailable' : 'native-input-failed']
              }
              const settledOption = await settleClickTarget(() => locate()[0] || null, null, 900)
              matches = locate()
              if (matches.length !== 1 || !settledOption.ready?.ok) {
                return fail('unknown', 'native-input-failed', 'confirm', 'model-option',
                  matches.length !== 1 ? 'option-missing' : (settledOption.ready?.detail || 'target-not-ready'), settledOption.settleMs,
                  matches.length === 1 ? settledOption.ready?.diagInfo : null)
              }
              const previousExplicit = focusModelCache.chatgptExplicitModel
              if (!await nativeInput(matches[0], { validate: () => {
                const current = locate()
                return current.length === 1 && current[0] === matches[0]
              } })) {
                return fail('unknown', 'native-input-failed', 'confirm', 'model-option', clickDetail(operation.click), settledOption.settleMs, clickExtra(operation.click))
              }
              return await confirmed(() => {
                const liveMenu = focusModelPickerParts()?.menu
                const liveSlider = liveMenu?.querySelector(rules.sliderSelector)
                if (chatgptSubmenu()?.panel || (liveSlider && liveSlider.closest?.('[aria-hidden="true"]'))) return false
                const settings = focusModelSettingsOf()
                if (settings.model === value) return true
                if (!hasLiveModelList() && liveSlider && !inLegacy && previousExplicit === 'true' &&
                  focusModelCache.chatgptExplicitModel === 'false' &&
                  !focusChatgptSelectionLabelModel(liveMenu, rules, settings.models)) {
                  focusModelCache.chatgptInlineModel = value
                  focusModelCache.data.model = value
                  return true
                }
                return false
              }) ? ['ok', 'selection-confirmed'] : fail('unknown', 'selection-unconfirmed', 'verify', 'model-option', 'selection-unconfirmed')
            }
            if (!data.efforts.some(item => item.value === value)) return fail('invalid', 'option-unavailable', 'locate', 'effort-option', 'option-missing')
            if (data.effort === value) return ['ok', 'already-selected']
            const model = data.model
            const slider = parts.menu.querySelector(rules.sliderSelector)
            const input = slider?.querySelector('[role="slider"]')
            const rangeRules = !slider?.closest?.('[aria-hidden="true"]') ? focusChatgptSliderRange(slider, input, rules) : null
            const max = input ? Number(input.getAttribute('aria-valuemax')) : NaN
            const effortIndex = data.efforts.findIndex(item => item.value === value)
            const rule = rangeRules?.find(item => item.value === value) || (effortIndex >= 0 ? rangeRules?.[effortIndex] : null)
            if (!slider || !input || !rule || !Number.isSafeInteger(max) || max <= 0) {
              return fail('unavailable', 'slider-unavailable', 'locate', 'slider', 'slider-unavailable')
            }
            const root = slider.querySelector(rules.sliderRootSelector)
            const target = root && isVisibleElement(root) ? root : slider
            const ticks = rules.sliderTickSelector ? [...(slider.querySelectorAll?.(rules.sliderTickSelector) || [])] : []
            let fraction = rule.position / max
            if (target === slider && ticks.length === max + 1 && ticks.every(isVisibleElement)) {
              const sliderBox = slider.getBoundingClientRect?.()
              const tickBox = ticks[rule.position]?.getBoundingClientRect?.()
              if (sliderBox?.width > 0 && tickBox?.width > 0) {
                const center = tickBox.left + tickBox.width / 2
                const raw = Math.max(0, Math.min(1, (center - sliderBox.left) / sliderBox.width))
                fraction = getComputedStyle(slider).direction === 'rtl' ? 1 - raw : raw
              }
            }
            const settledSlider = await settleClickTarget(() => target, null, 500, fraction)
            if (!settledSlider.ready?.ok) {
              return fail('unknown', 'native-input-failed', 'confirm', 'slider', settledSlider.ready?.detail || 'target-not-ready', settledSlider.settleMs, settledSlider.ready?.diagInfo)
            }
            if (!await nativeInput(target, { fraction, validate: () => focusModelSettingsOf().model === model &&
              focusModelPickerParts()?.menu?.querySelector(rules.sliderSelector) === slider })) {
              return fail('unknown', 'native-input-failed', 'confirm', 'slider', clickDetail(operation.click), settledSlider.settleMs, clickExtra(operation.click))
            }
            return await confirmed(() => {
              const settings = focusModelSettingsOf()
              const liveInput = focusModelPickerParts()?.menu?.querySelector(rules.sliderSelector)?.querySelector('[role="slider"]')
              const livePos = Number(liveInput?.getAttribute('aria-valuenow'))
              return settings.model === model && (settings.effort === value ||
                (max >= 3 && rule.position === 0 && Number.isFinite(livePos) && Math.round(livePos) === 0 && !!settings.effort))
            }) ? ['ok', 'selection-confirmed'] : fail('unknown', 'selection-unconfirmed', 'verify', 'slider', 'selection-unconfirmed')
          }
          const data = focusModelSettingsOf()
          if (!data.models.length) return fail('unavailable', 'model-options-missing', 'locate', 'root-menu', 'model-options-missing')
          if (kind === 'read') return data.model ? ['ok', 'settings-read'] : fail('unknown', 'selection-unconfirmed', 'verify', 'trigger', 'active-model-missing')
          if (kind === 'model') {
            if (!data.models.some(item => item.value === value)) return fail('invalid', 'option-unavailable', 'locate', 'model-option', 'option-missing')
            if (data.model === value) return ['ok', 'already-selected']
            const locate = () => {
              const menu = focusModelPickerParts()?.menu
              return focusGeminiModelOptions(menu, rules).filter(option => option.value === value).map(option => option.node)
            }
            const matches = locate()
            if (matches.length !== 1) return fail('unavailable', 'option-unavailable', 'locate', 'model-option', matches.length ? 'option-ambiguous' : 'option-missing')
            if (!await nativeInput(matches[0], { validate: () => {
              const current = locate()
              return current.length === 1 && current[0] === matches[0]
            } })) {
              return fail('unknown', 'native-input-failed', 'confirm', 'model-option', clickDetail(operation.click))
            }
            return await confirmed(() => !!focusModelPickerParts() && focusModelSettingsOf().model === value)
              ? ['ok', 'selection-confirmed'] : fail('unknown', 'selection-unconfirmed', 'verify', 'model-option', 'selection-unconfirmed')
          }
          if (!data.efforts.some(item => item.value === value)) return fail('invalid', 'option-unavailable', 'locate', 'effort-option', 'option-missing')
          if (data.effort === value) return ['ok', 'already-selected']
          const model = data.model, effort = geminiEffortParts()
          if (!model || !effort) return fail('unavailable', 'control-missing', 'locate', model ? 'effort-menu' : 'trigger', model ? 'toggle-missing' : 'active-model-missing')
          const visibleSubmenu = () => geminiEffortParts()?.expanded === true
          const sameToggle = () => focusModelSettingsOf().model === model && geminiEffortParts()?.toggle === effort.toggle
          if (!effort.expanded && !await openSubmenu(effort.toggle, () => visibleSubmenu() ? geminiEffortParts().panel : null, sameToggle)) {
            return fail('unknown', 'menu-unavailable', 'open', 'effort-menu', clickDetail(operation.click, 'submenu-no-panel'))
          }
          const locate = () => {
            const current = geminiEffortParts()
            return current?.expanded ? focusGeminiEffortOptions(current.panel, rules).filter(option => option.value === value && isVisibleElement(option.node)) : []
          }
          const options = locate()
          if (options.length !== 1) return fail('unavailable', 'option-unavailable', 'locate', 'effort-option', options.length ? 'option-ambiguous' : 'option-missing')
          const target = options[0].node
          if (!await nativeInput(target, { validate: () => {
            const live = locate()
            return focusModelSettingsOf().model === model && live.length === 1 && live[0].node === target
          } })) return fail('unknown', 'native-input-failed', 'confirm', 'effort-option', clickDetail(operation.click))
          return await confirmed(() => {
            const settings = focusModelSettingsOf()
            return !!focusModelPickerParts() && settings.model === model && settings.effort === value
          }) ? ['ok', 'selection-confirmed'] : fail('unknown', 'selection-unconfirmed', 'verify', 'effort-option', 'selection-unconfirmed')
        }
        ;[outcome, reason] = await perform()
      } catch {
        outcome = 'unknown'; reason = 'page-exception'
        if (!diag.detail) note(diag.stage || 'prepare', diag.target || 'trigger', 'page-exception')
      }
      finally {
        let closed = true, closingTarget = 'root-menu'
        if (rules.kind === 'aistudio' && openedEffortHere && operation.current()) {
          closingTarget = 'effort-menu'
          closed = await dismissAiStudioEffort()
        }
        if (rules.kind === 'aistudio' && operation.current()) {
          if (openedAiStudioMenu) closed = await dismissAiStudioMenu() && closed
          if (openedAiStudioSettings && closed) {
            // Angular hides the page behind the modal while it animates out.
            await waitFor(() => focusAiStudioRunSettings() === openedAiStudioSettings ||
              !!focusAiStudioControl(PAGE.focus.runSettings.openSelector), 500)
            if (focusAiStudioRunSettings() === openedAiStudioSettings) {
              const closeControl = () => !focusAiStudioModelMenu() && focusAiStudioRunSettings() === openedAiStudioSettings
                ? focusAiStudioControl(PAGE.focus.runSettings.closeSelector, openedAiStudioSettings) : null
              closed = await clickAiStudioControl(closeControl, true) && await waitFor(() => !focusAiStudioRunSettings())
            } else {
              closed = !!focusAiStudioControl(PAGE.focus.runSettings.openSelector)
            }
          }
        }
        if (rules.kind === 'gemini' && !geminiTaskMode && (openedHere || openedEffortHere) && operation.current()) {
          const effort = geminiEffortParts()
          if (effort?.expanded) {
            closingTarget = 'effort-menu'
            const panel = effort.panel
            const dismissed = await nativeInput(panel, { dismiss: true, validate: () => geminiEffortParts()?.panel === panel &&
              (panel.contains(document.activeElement) || effort.toggle.contains(document.activeElement)) })
            closed = dismissed && await waitFor(() => !geminiEffortParts()?.expanded, 500)
          }
        }
        if (rules.kind === 'claude' && (openedHere || openedEffortHere) && operation.current()) {
          const sub = activeClaudeSubmenu()
          if (sub) { closingTarget = 'submenu'; closed = await dismissClaudeSubmenu(sub) }
        }
        if (rules.kind === 'chatgpt' && (openedHere || openedLegacyHere) && operation.current()) {
          const subPanel = chatgptSubmenu()?.panel
          if (subPanel) { closingTarget = 'submenu'; closed = await dismissChatgptSubmenu(subPanel) }
        }
        if (openedHere && (rules.kind !== 'chatgpt' || closed) && operation.current()) {
          const { trigger, menu } = focusModelPickerParts() || {}
          if (trigger?.getAttribute('aria-expanded') === 'true') {
            closingTarget = 'root-menu'
            const dispatched = rules.kind === 'gemini' ? await nativeInput(menu, { dismiss: true, validate: () =>
              focusModelPickerParts()?.menu === menu && (menu.contains(document.activeElement) || trigger.contains(document.activeElement)) }) :
              rules.kind === 'claude' ? await nativeInput(menu, { dismiss: true, validate: () => focusModelPickerParts()?.menu === menu }) :
                await nativeInput(trigger)
            closed = dispatched && await waitFor(() => focusModelPickerParts()?.trigger.getAttribute('aria-expanded') !== 'true', 500)
          }
        }
        if (!closed && outcome === 'ok') {
          outcome = 'unknown'; reason = 'menu-close-unconfirmed'
          note('confirm', closingTarget, clickDetail(operation.click, 'menu-close-unconfirmed'))
        }
        if (!operation.current()) {
          outcome = 'cancelled'; reason = 'conversation-changed'
          note(diag.stage || 'confirm', diag.target || 'root-menu', 'conversation-changed')
        }
        if (focusModeChanging === operation) focusModeChanging = null
      }
      const reply = result(outcome, reason)
      if (outcome === 'ok') return reply
      const diagnostic = {
        ...(diag.extra || {}),
        ...(diag.stage ? { stage: diag.stage } : {}),
        ...(diag.target ? { target: diag.target } : {}),
        ...(diag.detail ? { detail: diag.detail } : {}),
        stepCount: operation.step,
        ...(diag.settleMs > 0 ? { settleMs: diag.settleMs } : {})
      }
      return { ...reply, diagnostic }
    },

    /** One requested mode change. No draft writes, submit, state replay or automatic retry. */
    async setComposerMode(id, active, expectedPath) {
      const choice = PAGE.focus?.composerModeChoice
      if (typeof active !== 'boolean' || (choice && !active) || !(PAGE.focus?.composerModes || []).some(rule => rule.id === id)) return 'invalid'
      const composer = getComposer()
      if (location.pathname !== expectedPath || !composer) return 'unavailable'
      if (focusModeChanging || focusEditing || fileSend || state.programmatic || state.awaitingReplySince !== 0 || state.pendingQuestion ||
        (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) || findStopButton()) return 'busy'
      const operation = { path: expectedPath, generation: state.taskPromptGeneration }
      const current = () => focusModeChanging === operation && location.pathname === operation.path &&
        state.taskPromptGeneration === operation.generation
      const locate = () => focusComposerModesOf().find(mode => mode.data.id === id)
      if (choice && (collapse(readComposer(composer)) || draftAttachmentEvidence())) return 'busy'
      const settings = PAGE.focus.runSettings
      const waitFor = async (predicate, timeout) => {
        const deadline = Date.now() + timeout
        while (current() && Date.now() < deadline) {
          if (predicate()) return true
          await new Promise(resolve => setTimeout(resolve, 80))
        }
        return false
      }
      focusModeChanging = operation
      let openedSettings = null, restored = true, outcome
      try {
        const change = async () => {
          if (settings && !focusAiStudioToolsRoot()) {
            const open = focusAiStudioControl(settings.openSelector)
            if (!focusModelClickPoint(open).ok || focusAiStudioModelMenu()) return 'unavailable'
            pressButton(open)
            if (!await waitFor(() => !!focusAiStudioRunSettings(), 650)) return 'unknown'
            openedSettings = focusAiStudioRunSettings()
          }
          const mode = locate()
          if (!mode?.control || (!choice && mode.data.active === null)) return 'unavailable'
          if (mode.data.disabled) return 'busy'
          if (mode.data.active === active) return 'ok'
          if (settings && !focusModelClickPoint(mode.control).ok) return 'unavailable'
          pressButton(mode.control)
          let stable = 0
          return await waitFor(() => {
            stable = locate()?.data.active === active ? stable + 1 : 0
            return stable >= 2
          }, settings ? 1400 : 2000) ? 'ok' : 'unknown'
        }
        outcome = await change()
      } finally {
        if (current()) {
          if (settings) {
            focusModelSettingsOf()
            focusAiStudioToolState()
          }
          if (openedSettings && focusAiStudioRunSettings() === openedSettings) {
            const close = focusAiStudioControl(settings.closeSelector, openedSettings)
            restored = focusModelClickPoint(close).ok
            if (restored) {
              pressButton(close)
              restored = await waitFor(() => !focusAiStudioRunSettings(), 650)
            }
          }
        } else outcome = 'cancelled'
        if (focusModeChanging === operation) focusModeChanging = null
      }
      return outcome === 'ok' && !restored ? 'unknown' : outcome
    },

    /** Open and download only the generated photo that matches the selected transcript preview. */
    controlFocusImageDownload(request, expectedPath) {
      if (!PAGE.answerImages || location.pathname !== expectedPath ||
        !request || !/^[0-9a-f-]{36}$/i.test(request.token || '')) return 'cancelled'
      const operation = focusImageDownload
      if (request.action === 'close') {
        if (operation?.token !== request.token) return 'cancelled'
        focusImageDownload = null
        const viewer = operation.viewer ? focusImageViewer(operation) : null
        if (viewer?.dialog === operation.viewer?.dialog) viewer?.close?.click()
        return 'ok'
      }
      if (focusFileControl || focusCitationOperation || focusEditing || focusModeChanging || state.programmatic || fileSend) return 'busy'
      if (request.action === 'prepare') {
        const { sourceMessageId, previewSource } = request.target || {}
        if (!/^image-turn:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sourceMessageId || '') ||
          typeof previewSource !== 'string' || previewSource.length > 125000 || !/^(?:https:\/\/|data:image\/(?:png|webp);base64,)/.test(previewSource) ||
          !Number.isSafeInteger(request.deadline) || request.deadline <= Date.now() || request.deadline > Date.now() + 21000) return 'invalid'
        if (operation && operation.deadline > Date.now()) return 'busy'
        const before = new Set([...document.querySelectorAll(focusImageDialogs)].filter(isVisibleElement))
        if (before.size) return 'busy'
        const replies = queryAllAssistant().filter(node => node.matches(PAGE.answerImages.replySelector) &&
          messageIdOf(node) === sourceMessageId && isVisibleElement(node))
        if (replies.length !== 1) return 'unavailable'
        const reply = replies[0]
        focusImageDownload = { token: request.token, deadline: request.deadline, generation: state.taskPromptGeneration,
          reply, sourceMessageId, preview: previewSource, before, source: '', viewer: null, clicked: false }
        reply.scrollIntoView({ block: 'nearest', behavior: 'instant' })
        return 'ok'
      }
      if (!operation || operation.token !== request.token || operation.deadline <= Date.now() ||
        operation.generation !== state.taskPromptGeneration) return 'cancelled'
      if (request.action === 'open') {
        if (operation.source) return 'ok'
        if (!operation.reply.isConnected || messageIdOf(operation.reply) !== operation.sourceMessageId) return 'unavailable'
        const selected = findFocusImage(operation.reply, operation.preview)
        const button = selected?.image.closest('button[data-testid="generated-image-preview"]')
        if (!button) return 'pending'
        if (!operation.reply.contains(button) || button.disabled || !isVisibleElement(button)) return 'unavailable'
        operation.source = selected.source.href
        button.click()
        return 'ok'
      }
      if (!operation.source) return 'unavailable'
      const viewer = focusImageViewer(operation)
      if (request.action === 'ready') {
        if (!viewer || viewer.download.disabled || viewer.download.getAttribute('aria-busy') === 'true' || viewer.download.getAttribute('aria-disabled') === 'true') return 'pending'
        operation.viewer = viewer
        return 'ok'
      }
      if (request.action !== 'download' || !operation.viewer || !viewer || viewer.dialog !== operation.viewer.dialog ||
        viewer.download !== operation.viewer.download || viewer.download.disabled || viewer.download.getAttribute('aria-busy') === 'true' ||
        viewer.download.getAttribute('aria-disabled') === 'true' || operation.clicked) return 'unavailable'
      operation.clicked = true
      viewer.download.click()
      return 'ok'
    },

    /** Replay only the file link the user selected, through the page's existing authenticated handler. */
    openFocusFileLink(request, expectedPath) {
      if (!PAGE.focus || !request || !/^[a-zA-Z0-9_:-]{1,160}$/.test(request.sourceMessageId || '') ||
        !(typeof request.href === 'string' ? request.href.length <= 4096 && /^sandbox:\/(?!\/)/i.test(request.href) &&
          !/[\u0000-\u001f\u007f]/.test(request.href) && request.nativeIndex === undefined && request.signature === undefined :
          request.href === undefined && Number.isSafeInteger(request.nativeIndex) && request.nativeIndex >= 0 && request.nativeIndex < 100 && /^[a-f0-9]{8}$/.test(request.signature || '')) ||
        typeof request.label !== 'string' ||
        !request.label || request.label.length > 1000 || collapse(request.label) !== request.label) return 'invalid'
      if (location.pathname !== expectedPath) return 'cancelled'
      if (focusCitationOperation || focusEditing || focusModeChanging || state.programmatic || fileSend) return 'busy'
      const nodes = queryAllAssistant().filter(node => messageIdOf(node) === request.sourceMessageId && isVisibleElement(node))
      if (nodes.length !== 1) return 'unavailable'
      const link = focusFileLinkElement(nodes[0], request)
      if (!link) return 'unavailable'
      // Href-less pressables require the acknowledged native input path below.
      if (request.href === undefined) return 'unavailable'
      // Bubble after the site's own handler, allowing it to resolve/download the file
      // while preventing the raw sandbox URL from becoming an OS protocol navigation.
      const preventNavigation = event => {
        if (event.target === link || link.contains(event.target)) event.preventDefault()
      }
      document.addEventListener('click', preventNavigation)
      try { link.click(); return 'ok' } catch (_) { return 'unknown' }
      finally { document.removeEventListener('click', preventNavigation) }
    },

    prepareFocusFileControl(request, expectedPath) {
      if (!PAGE.focus?.files || !request || !['source', 'download'].includes(request.kind) ||
        !/^[a-zA-Z0-9-]{1,80}$/.test(request.token || '') || !request.target) return { outcome: 'invalid' }
      if (location.pathname !== expectedPath) return { outcome: 'cancelled' }
      if (focusFileControl || focusCitationOperation || focusEditing || focusModeChanging || state.programmatic || fileSend) return { outcome: 'busy' }
      const locate = () => {
        if (request.kind === 'source') {
          const target = request.target
          if (!/^[a-zA-Z0-9_:-]{1,160}$/.test(target.sourceMessageId || '') || target.href !== undefined ||
            !Number.isSafeInteger(target.nativeIndex) || target.nativeIndex < 0 || target.nativeIndex >= 100 ||
            !/^[a-f0-9]{8}$/.test(target.signature || '') || typeof target.label !== 'string') return null
          const nodes = queryAllAssistant().filter(node => messageIdOf(node) === target.sourceMessageId && isVisibleElement(node))
          return nodes.length === 1 ? focusFileLinkElement(nodes[0], target) : null
        }
        const viewers = focusFileViewersOf().filter(viewer => viewer.fileName === request.target.fileName && viewer.signature === request.target.signature)
        return viewers.length === 1 && !viewers[0].download.disabled && viewers[0].download.getAttribute('aria-busy') !== 'true' ? viewers[0].download : null
      }
      const target = locate()
      if (!target || !isVisibleElement(target)) return { outcome: 'unavailable', reason: 'native-click-target-changed' }
      try { target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }) } catch (_) {}
      // A multi-line inline link can have a bounding-box centre outside its text.
      const point = [...target.getClientRects()].map(box => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 }))
        .find(({ x, y }) => {
          if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false
          const hit = document.elementFromPoint(x, y)
          return hit && (hit === target || target.contains(hit))
        })
      if (!point) return { outcome: 'unavailable', reason: 'native-click-unreachable' }
      const operation = { token: request.token, generation: state.taskPromptGeneration, pressed: false,
        received: false, failed: false, prevented: false, timer: null, dispose: null }
      const types = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']
      const guard = event => {
        if (!event.isTrusted || operation.received) return
        if (focusFileControl !== operation || location.pathname !== expectedPath || operation.generation !== state.taskPromptGeneration || state.programmatic || fileSend ||
          (!operation.pressed && locate() !== target) || !isVisibleElement(target) || !(event.target === target || target.contains(event.target))) {
          operation.failed = true
          event.preventDefault(); event.stopImmediatePropagation(); return
        }
        if (event.type === 'pointerdown' || event.type === 'mousedown') operation.pressed = true
        if (event.type === 'click') {
          operation.received = true
          queueMicrotask(() => { operation.prevented = event.defaultPrevented })
        }
      }
      operation.dispose = () => {
        clearTimeout(operation.timer)
        for (const type of types) document.removeEventListener(type, guard, true)
        if (focusFileControl === operation) focusFileControl = null
      }
      focusFileControl = operation
      for (const type of types) document.addEventListener(type, guard, true)
      operation.timer = setTimeout(operation.dispose, 2000)
      return { outcome: 'ok', ...point }
    },
    finishFocusFileControl(token, release) {
      const operation = focusFileControl
      if (!operation || operation.token !== token) return { outcome: 'unavailable' }
      const result = { outcome: operation.failed ? 'unavailable' : operation.received ? 'ok' : 'pending', prevented: operation.prevented }
      if (release === true) operation.dispose()
      return result
    },

    prepareFocusFileViewer(request, expectedPath) {
      if (location.pathname !== expectedPath || !PAGE.focus?.files) return 'cancelled'
      if (focusCitationOperation || focusEditing || focusModeChanging || state.programmatic || fileSend) return 'busy'
      const nodes = queryAllAssistant().filter(node => messageIdOf(node) === request.sourceMessageId && isVisibleElement(node))
      if (nodes.length !== 1 || !focusFileLinkElement(nodes[0], request)) return 'unavailable'
      const viewers = focusFileViewersOf()
      if (viewers.length > 3 || viewers.some(viewer => !viewer.close)) return 'unavailable'
      for (const viewer of viewers) viewer.close.click()
      return 'ok'
    },
    readFocusFileViewer(expectedPath) {
      if (location.pathname !== expectedPath) return { outcome: 'cancelled' }
      const viewers = focusFileViewersOf()
      if (!viewers.length) return { outcome: 'pending' }
      if (viewers.length !== 1) return { outcome: 'unavailable' }
      const viewer = viewers[0]
      if (viewer.download.disabled || viewer.download.getAttribute('aria-busy') === 'true') return { outcome: 'pending' }
      return { outcome: 'ok', fileName: viewer.fileName, signature: viewer.signature }
    },
    downloadFocusFileViewer(target, expectedPath) {
      if (location.pathname !== expectedPath || state.programmatic || fileSend) return 'cancelled'
      const viewers = focusFileViewersOf().filter(viewer => viewer.fileName === target.fileName && viewer.signature === target.signature)
      if (viewers.length !== 1 || viewers[0].download.disabled || viewers[0].download.getAttribute('aria-busy') === 'true') return 'unavailable'
      viewers[0].download.click()
      return 'ok'
    },
    closeFocusFileViewer(target, expectedPath) {
      if (location.pathname !== expectedPath) return
      const viewers = focusFileViewersOf().filter(viewer => viewer.fileName === target.fileName && viewer.signature === target.signature)
      if (viewers.length === 1) viewers[0].close?.click()
    },

    /** Arm a read of one reply's citation trigger, without changing the composer or task state. */
    prepareFocusCitation(request, expectedPath) {
      if (!PAGE.focus?.citations || !request || typeof request.token !== 'string' || request.token.length > 100 ||
        !/^[a-zA-Z0-9_:-]{1,160}$/.test(request.sourceMessageId || '') ||
        !Number.isSafeInteger(request.index) || request.index < 0 || request.index >= 100 ||
        !/^[a-f0-9]{8}$/.test(request.signature || '') || location.pathname !== expectedPath) return null
      if (focusCitationOperation || focusEditing || focusModeChanging || state.programmatic || fileSend) return { outcome: 'busy', sources: [] }
      const locate = () => {
        // The selection wrapper and its nested DIL response can both carry the
        // message id. They count as one match only if they resolve to the same trigger.
        let match = null
        for (const node of queryAllAssistant()) {
          if (messageIdOf(node) !== request.sourceMessageId || !isVisibleElement(node)) continue
          const group = focusCitationGroupsOf(node).find(candidate =>
            candidate.data.index === request.index && candidate.data.signature === request.signature)
          if (!group) continue
          if (match && match.element !== group.element) return null
          match = group
        }
        return match
      }
      const group = locate()
      if (!group || group.expected > 40) return null
      if (group.sources.length >= group.expected) return { outcome: 'ok', sources: group.sources }
      const operation = { token: request.token, path: expectedPath, generation: state.taskPromptGeneration, group, locate,
        before: new Set([...document.querySelectorAll(PAGE.focus.citations.popupSelector)].filter(isVisibleElement)), popup: null, clicked: false }
      operation.current = () => focusCitationOperation === operation && location.pathname === operation.path &&
        state.taskPromptGeneration === operation.generation && operation.locate()?.element === group.element
      operation.point = () => {
        if (!operation.current()) return null
        const target = group.element
        try { target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }) } catch (_) {}
        const rect = target.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
        const hit = document.elementFromPoint(x, y)
        return rect.width > 0 && rect.height > 0 && hit && (hit === target || target.contains(hit)) ? { x, y } : null
      }
      // Opening a source list must never navigate the hidden control conversation.
      operation.inputEvents = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']
      operation.guard = event => {
        const source = operation.sourceClick
        if (source) {
          if (!event.isTrusted || source.received) return
          const hit = event.target === source.element || source.element.contains(event.target)
          if (!operation.current() || !source.element.isConnected || !hit || (!source.pressed && source.locate() !== source.element)) {
            source.failed = true
            event.preventDefault(); event.stopImmediatePropagation(); return
          }
          if (event.type === 'pointerdown' || event.type === 'mousedown') source.pressed = true
          if (event.type === 'click') source.received = true
          return
        }
        const hit = event.target === group.element || group.element.contains(event.target)
        if (operation.clickArmed && (!operation.current() || !hit)) {
          operation.clickInvalid = true
          event.preventDefault(); event.stopImmediatePropagation()
          return
        }
        if (hit && event.type === 'click' && event.target.closest?.('a[href]')) event.preventDefault()
      }
      focusCitationOperation = operation
      const point = operation.point()
      if (!point) { focusCitationOperation = null; return null }
      for (const type of operation.inputEvents) document.addEventListener(type, operation.guard, true)
      return { outcome: 'pending', ...point }
    },
    prepareFocusCitationClick(token) {
      const operation = focusCitationOperation
      if (!operation || operation.token !== token || operation.clicked) return null
      // Grouped native badges show their list on hover. Clicking the badge can
      // open its primary source, so reserve clicks for explicitly selected cards.
      if (operation.group.native && operation.group.expected > 1) return null
      operation.clicked = true
      const point = operation.point()
      if (point) operation.clickArmed = true
      return point
    },
    prepareFocusCitationSourceClick(token, request) {
      const operation = focusCitationOperation
      if (!operation || operation.token !== token || !operation.current() || !operation.group.native || operation.sourceClick ||
        !request || !Number.isSafeInteger(request.index) || request.index < 0 || request.index >= 40 || !/^[a-f0-9]{8}$/.test(request.signature || '')) return null
      const locate = () => {
        const popup = operation.popup
        const ids = ['aria-describedby', 'aria-controls'].flatMap(key => String(operation.group.element.getAttribute(key) || '').split(/\s+/).filter(Boolean))
        if (!operation.current() || !popup?.isConnected || !isVisibleElement(popup) || !ids.some(id => document.getElementById(id) === popup)) return null
        const matches = focusCitationNativeSourcesOf(popup, true).filter(card => card.source.native.signature === request.signature)
        return matches.length === 1 && matches[0].source.native.index === request.index ? matches[0].element : null
      }
      const element = locate()
      if (!element) return null
      try { element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }) } catch (_) {}
      const rect = element.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
      const hit = document.elementFromPoint(x, y)
      if (rect.width <= 0 || rect.height <= 0 || !hit || !(hit === element || element.contains(hit))) return null
      operation.clickArmed = false
      operation.sourceClick = { element, locate, received: false, pressed: false, failed: false }
      return { x, y }
    },
    finishFocusCitationSourceClick(token) {
      const operation = focusCitationOperation, source = operation?.sourceClick
      if (!operation || operation.token !== token || !source || !operation.current()) return { outcome: 'cancelled' }
      return { outcome: source.failed ? 'unavailable' : source.received ? 'ok' : 'pending' }
    },
    async finishFocusCitation(token, waitMs) {
      const operation = focusCitationOperation
      if (!operation || operation.token !== token) return { outcome: 'cancelled', sources: [] }
      const end = Date.now() + Math.min(2200, Math.max(0, Number(waitMs) || 0))
      do {
        if (!operation.current()) return { outcome: 'cancelled', sources: [] }
        if (operation.clickInvalid) return { outcome: 'unavailable', sources: [] }
        const target = operation.group.element
        const ids = ['aria-describedby', 'aria-controls'].flatMap(key => String(target.getAttribute(key) || '').split(/\s+/).filter(Boolean))
        const linked = ids.map(id => document.getElementById(id)).filter(element => element && isVisibleElement(element))
        const fresh = [...document.querySelectorAll(PAGE.focus.citations.popupSelector)].filter(element =>
          isVisibleElement(element) && !operation.before.has(element))
        const roots = [...new Set([...linked, ...fresh])]
        // Ownership does not depend on all links having loaded. Keep an identified
        // partial list available for cleanup when this read times out.
        const candidates = roots.flatMap(element => {
          const links = focusCitationSourcesOf(element)
          // Button previews are accepted only from the trigger's own ARIA-linked dialog.
          const sources = links.length ? links : operation.group.native && linked.includes(element) ? focusCitationNativeSourcesOf(element) : []
          if (!linked.includes(element) &&
            !operation.group.sources.some(known => sources.some(source => source.url === known.url))) return []
          return [{ element, sources }]
        })
        const matches = candidates.filter(item => !candidates.some(parent =>
          parent.element !== item.element && parent.element.contains(item.element)))
        operation.popup = matches.length === 1 ? matches[0].element : null
        if (operation.popup && matches[0].sources.length >= operation.group.expected) {
          return { outcome: 'ok', sources: matches[0].sources }
        }
        if (Date.now() >= end) break
        await new Promise(resolve => setTimeout(resolve, 50))
      } while (true)
      return { outcome: 'unavailable', sources: [] }
    },
    closeFocusCitation(token) {
      const operation = focusCitationOperation
      if (!operation || operation.token !== token) return
      for (const type of operation.inputEvents) document.removeEventListener(type, operation.guard, true)
      if (operation.current() && operation.popup?.isConnected) {
        operation.popup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))
      }
      focusCitationOperation = null
    },

    /** Measure only the current page's native Stop for a trusted main-process click. */
    prepareFocusStop(expectedPath) {
      if (location.pathname !== expectedPath) return { outcome: 'unavailable' }
      if (typeof focusCancelDialogParts === 'function' && focusCancelDialogParts()) return { outcome: 'confirm-required' }
      if (focusGenerationState() === 'idle') return { outcome: 'ok' }
      const button = findStopButton()
      if (!button || !isVisibleElement(button) || controlDisabled(button)) return { outcome: 'unavailable' }
      try { button.scrollIntoView({ block: 'nearest' }) } catch (_) { /* measure its current position */ }
      const rect = button.getBoundingClientRect()
      const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2)
      const hit = document.elementFromPoint(x, y)
      if (!hit || (hit !== button && !button.contains(hit))) return { outcome: 'unavailable' }
      return { outcome: 'ok', x, y, generation: state.taskPromptGeneration }
    },
    async finishFocusStop(expectedPath, generation) {
      const end = Date.now() + 5000
      const current = () => location.pathname === expectedPath && state.taskPromptGeneration === generation
      while (current() && focusGenerationState() !== 'idle' && Date.now() < end) {
        if (typeof focusCancelDialogParts === 'function' && focusCancelDialogParts()) return 'confirm-required'
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      if (!current()) return 'cancelled'
      if (typeof focusCancelDialogParts === 'function' && focusCancelDialogParts()) return 'confirm-required'
      return focusGenerationState() === 'idle' ? 'ok' : 'unknown'
    },
    /** Measure one button inside the active Gemini cancel confirmation dialog for a trusted click. */
    prepareFocusCancelDialog(expectedPath, dialogId, choice) {
      if (location.pathname !== expectedPath || typeof dialogId !== 'string' || !dialogId ||
        !['dismiss', 'confirm'].includes(choice)) return { outcome: 'unavailable' }
      if (focusCancelDialogPending && Date.now() - focusCancelDialogPending.startedAt > 15000) {
        releaseFocusCancelDialog(focusCancelDialogPending)
      }
      if (focusCancelDialogPending || state.programmatic || focusEditing || focusModeChanging || fileSend) return { outcome: 'busy' }
      const parts = focusCancelDialogParts()
      if (!parts || parts.data.id !== dialogId) return { outcome: 'unavailable' }
      const button = choice === 'confirm' ? parts.confirmButton : parts.dismissButton
      if (!button || controlDisabled(button)) return { outcome: 'unavailable' }
      try { button.scrollIntoView({ block: 'nearest' }) } catch (_) { /* measure its current position */ }
      const rect = button.getBoundingClientRect()
      const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2)
      const hit = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : button
      if (!hit || (hit !== button && !button.contains(hit))) return { outcome: 'unavailable' }
      const pending = {
        path: expectedPath,
        generation: state.taskPromptGeneration,
        dialogId: parts.data.id,
        choice,
        startedAt: Date.now(),
        received: false,
        onClick: event => {
          if (focusCancelDialogPending === pending && event.isTrusted && (event.target === button || button.contains(event.target))) {
            pending.received = true
          }
        }
      }
      focusCancelDialogPending = pending
      document.addEventListener('click', pending.onClick, true)
      return { outcome: 'ok', x, y, generation: pending.generation }
    },
    async finishFocusCancelDialog(expectedPath, generation, choice, dispatched = true) {
      const pending = focusCancelDialogPending
      if (!pending || pending.path !== expectedPath || pending.generation !== generation || pending.choice !== choice) return 'cancelled'
      if (!dispatched) {
        releaseFocusCancelDialog(pending)
        return 'cancelled'
      }
      const current = () => focusCancelDialogPending === pending && location.pathname === expectedPath && state.taskPromptGeneration === generation
      try {
        const deadline = Date.now() + (choice === 'confirm' ? 8000 : 3000)
        while (current() && Date.now() < deadline) {
          const dialogOpen = !!focusCancelDialogParts()
          if (choice === 'dismiss') {
            if (!dialogOpen) {
              if (userStoppedAt >= state.awaitingReplySince) userStoppedAt = 0
              return 'ok'
            }
          } else if (!dialogOpen && focusGenerationState() === 'idle') {
            userStoppedAt = Date.now()
            if (state.awaitingReplySince !== 0 && !focusReviewToken) {
              const latest = latestReplyNode(queryAllAssistant())
              const latestKey = latest && isAssistantTurn(latest) ? turnKeyOf(latest) : null
              const emptyReply = !latest || !isAssistantTurn(latest) ||
                (state.lastCommandMessageId !== null && latestKey === state.lastCommandMessageId) ||
                !collapse(readReplyText(latest) || '')
              if (emptyReply) {
                const messageId = lastAssistantId()
                state.lastCommandMessageId = messageId
                setReplyWaiting(0, 'user-stopped', messageId)
                state.taskActive = false
              }
            }
            return 'ok'
          }
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        return !current() ? 'cancelled' : 'unknown'
      } finally {
        releaseFocusCancelDialog(pending)
      }
    },

    /** Measure one collapsed settled thinking toggle so main can deliver a trusted native click. */
    prepareFocusThinkingClick(expectedPath) {
      const rules = PAGE.focus?.thinkingDisclosure
      if (!rules || location.pathname !== expectedPath) return { outcome: 'unavailable' }
      if (focusEditing || focusModeChanging || nativeEditRetry || safetyLeak.busy ||
          (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) ||
          focusGenerationState() !== 'idle' || findStopButton()) return { outcome: 'busy' }
      const pending = pendingNativeExpand
      let node = pending && pending.path === expectedPath && pending.node?.isConnected ? pending.node : null
      let toggle = pending && pending.path === expectedPath && pending.toggle?.isConnected &&
        pending.toggle.getAttribute?.('aria-expanded') === 'false' &&
        !attemptedNativeThinkingToggles.has(pending.toggle) ? pending.toggle : null
      if (!node || !toggle) {
        const latest = latestReplyNode(queryAllAssistant().filter(isAssistantTurn))
        if (!latest || !latest.isConnected || replyIsGenerating(latest)) return { outcome: 'done' }
        node = latest
        toggle = findNextCollapsedThinkingToggle(node, rules, attemptedNativeThinkingToggles)
      }
      if (!toggle) { pendingNativeExpand = null; return { outcome: 'done' } }
      attemptedNativeThinkingToggles.add(toggle)
      rememberPreExpandTurnKey(node)
      try { toggle.scrollIntoView({ block: 'nearest' }) } catch (_) { /* measure current coordinates */ }
      const rect = toggle.getBoundingClientRect?.()
      if (!rect || rect.width <= 0 || rect.height <= 0) return { outcome: 'unavailable' }
      const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2)
      const hit = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : toggle
      if (!hit || (hit !== toggle && !toggle.contains(hit))) return { outcome: 'unavailable' }
      activeNativeExpand = { node, toggle, path: expectedPath, generation: state.taskPromptGeneration }
      return { outcome: 'ok', x, y, generation: state.taskPromptGeneration }
    },
    async finishFocusThinkingClick(expectedPath, generation) {
      const rules = PAGE.focus?.thinkingDisclosure
      const currentExpand = activeNativeExpand
      activeNativeExpand = null
      const current = () => !!rules && location.pathname === expectedPath && state.taskPromptGeneration === generation &&
        !!currentExpand?.node?.isConnected && !replyIsGenerating(currentExpand.node) &&
        !focusEditing && !focusModeChanging && !nativeEditRetry && !safetyLeak.busy &&
        focusGenerationState() === 'idle' && !findStopButton()
      if (!current()) return { outcome: 'cancelled' }
      const end = Date.now() + 360
      while (current() && currentExpand.toggle.isConnected && currentExpand.toggle.getAttribute?.('aria-expanded') !== 'true' && Date.now() < end) {
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      if (!current()) return { outcome: 'cancelled' }
      if (currentExpand.toggle.getAttribute?.('aria-expanded') === 'true') {
        await new Promise(resolve => setTimeout(resolve, 30))
      }
      recordExpandedTurnAlias(currentExpand.node)
      if (!current()) return { outcome: 'cancelled' }
      reportExpandedReasoning(currentExpand.node)
      const next = findNextCollapsedThinkingToggle(currentExpand.node, rules, attemptedNativeThinkingToggles)
      if (next) {
        pendingNativeExpand = { node: currentExpand.node, toggle: next, path: expectedPath, generation }
        return { outcome: 'more' }
      }
      pendingNativeExpand = null
      return { outcome: 'done' }
    },
    /** Submit to the inspected route, including when a site keeps temporary chats on one URL. */
    sendAgentAssistant(text, origin, path, token, allowNewConversation, homeMarker) {
      const canSubmit = () => {
        if (location.origin !== origin || location.pathname !== path) return false
        if (homeMarker === null) return true
        const boundary = agentAssistantBoundary()
        return homeMarker ? boundary.marker === homeMarker : !boundary.hasHistory
      }
      if (!canSubmit()) return 'conversation-changed'
      return this.sendScopedUser(text, path, token, allowNewConversation, true, canSubmit)
    },
    /** Clear any unsent text draft on the inspected assistant route before sending. */
    clearAgentAssistantDraft(origin, path, homeMarker) {
      if (location.origin !== origin || location.pathname !== path) return 'conversation-changed'
      if (homeMarker !== null) {
        const boundary = agentAssistantBoundary()
        if (homeMarker ? boundary.marker !== homeMarker : boundary.hasHistory) return 'conversation-changed'
      }
      if (scopedUserSend || state.programmatic || fileSend || state.pendingQuestion ||
          (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) ||
          focusGenerationState() !== 'idle' || focusEditing || focusModeChanging || nativeEditRetry || safetyLeak.busy ||
          findStopButton()) return 'busy'
      const element = getComposer()
      if (!element) return 'no-composer'
      if (collapse(readComposer(element)) === '') return 'ok'
      if (draftAttachmentEvidence() || hasDraftImageAttachment()) return 'busy'
      if (!insertText(element, '')) return 'clear-failed'
      groupDraft = null
      return 'ok'
    },
    /** Only read a reply or an error after the user row belonging to this send. */
    agentAssistantSnapshot(origin, path, marker) {
      if (location.origin !== origin || location.pathname !== path) return null
      const boundary = agentAssistantBoundary()
      const composer = getComposer()
      const snapshot = { path, ready: !!composer, nativeDraft: !!composer && !!collapse(readComposer(composer)),
        generating: focusGenerationState(), userMarker: boundary.marker, hasHistory: boundary.hasHistory }
      if (!marker || marker !== boundary.marker) return snapshot

      const follows = node => !!node && !!(boundary.user.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
      const latest = latestReplyNode(queryAllAssistant().filter(node => isAssistantTurn(node) && isVisibleElement(node)))
      const failure = PAGE.replyError && latestReplyError()
      const sendFailure = focusSendFailureOf()
      const replyError = failure && follows(failure.node) ? { message: failure.message } : null
      const answer = !replyError && follows(latest) ? readReplyMarkdown(latest) || readReplyText(latest) : ''
      return { ...snapshot, answer: answer.slice(0, 250000), replyError,
        sendFailure: sendFailure && (boundary.user === sendFailure.row || boundary.user.contains(sendFailure.row) ||
          sendFailure.row.contains(boundary.user)) ? sendFailure.data : null }
    },
    /** Read the worker reply, optionally rerunning a refused reply for the owned request. */
    compactionSnapshot(marker, fileName, retryPath) {
      if (typeof marker !== 'string' || !/^W2T_(?:COMPACT|HANDOFF)_[0-9a-f]{32}$/.test(marker) ||
          !['source.md', 'summary.md'].includes(fileName)) return null
      const users = fileUserTurns().filter(isVisibleElement).sort((a, b) =>
        a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
      const user = users.at(-1)
      const latest = latestReplyNode(queryAllAssistant())
      const follows = !!latest && (!user || !!(user.compareDocumentPosition(latest) & Node.DOCUMENT_POSITION_FOLLOWING))
      const files = [{ fileName, mimeType: 'text/markdown' }]
      const rows = queryAllMessages()
      const grouped = PAGE.fileGroupedUserTurns
      // A folded prompt can hide the marker visually while keeping it in its user row.
      const hasMarker = row => !!row && String(row.textContent || '').includes(marker)
      let requestFound = users.some(row => hasMarker(row) && turnShowsFiles(row, files))
      if (grouped) {
        // AI Studio stores the attachment and the caption in adjacent User rows.
        const prior = rows[rows.indexOf(user) - 1]
        requestFound = hasMarker(user) && (turnShowsFiles(user, files) ||
          (!!prior?.matches(PAGE.fileUserTurnSelector) && isVisibleElement(prior) &&
            !groupedFileCaption(prior, grouped).trim() && turnShowsFiles(prior, files)))
      }
      const failure = PAGE.replyError && latestReplyError()
      const ownedFailure = failure && (!user || !!(user.compareDocumentPosition(failure.node) & Node.DOCUMENT_POSITION_FOLLOWING))
      let retryAfterMs
      if (ownedFailure && grouped && requestFound && state.compactionWorker && retryPath === location.pathname && !state.programmatic) {
        if (compactionReplyRetry?.marker !== marker || compactionReplyRetry?.path !== retryPath) {
          compactionReplyRetry = { marker, path: retryPath, count: 0, errorAt: 0, pressedAt: 0, missing: false }
        }
        if (retryFailedReply(failure.node, compactionReplyRetry)) retryAfterMs = compactionReplyRetry.delayMs
      }
      const sendFailure = focusSendFailureOf()
      const answer = !ownedFailure && follows && isAssistantTurn(latest) ? readReplyMarkdown(latest) || readReplyText(latest) : ''
      return { path: location.pathname, ready: !!getComposer(), nativeDraft: !!getComposer() && !!collapse(readComposer(getComposer())),
        generating: focusGenerationState(), requestFound, hasHistory: rows.length > 0,
        replyId: follows && latest ? turnKeyOf(latest) : '', answer: answer.slice(0, 250000),
        cutOff: !!latest && !!findContinueButton(latest), sendFailure: !!sendFailure || (!!ownedFailure && retryAfterMs === undefined),
        failureMessage: ownedFailure && retryAfterMs === undefined ? failure.message : sendFailure?.data?.message,
        retryAfterMs,
        oversized: answer.length > 250000, geminiRefusal: !!answer && isGeminiRefusal(answer, latest) }
    },
    /** Empty the composer before the compaction request; true once it reads back empty. */
    compactionClearDraft() {
      if (state.programmatic) return false
      const element = getComposer()
      if (!element) return false
      if (!collapse(readComposer(element))) return true
      return insertText(element, '')
    },
    rendererThrottleProbeState() {
      return { visibility: document.visibilityState, idle: !humanVerificationState && !!getComposer() && !focusEditing && !focusModeChanging && !fileSend &&
        !(typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) &&
        !state.programmatic && !state.awaitingReplySince && !state.pendingQuestion && focusGenerationState() === 'idle' }
    },
    canUnloadPage() {
      if (PAGE.humanVerification && checkHumanVerification()) return false
      const composer = getComposer()
      const editor = PAGE.focus?.edit?.editorSelector ?? PAGE.nativeEdit?.editorSelector
      return !!composer && !focusEditing && !focusModeChanging && !fileSend && !safetyLeak.busy &&
        !(typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) &&
        !state.taskActive && !state.programmatic && !state.awaitingReplySince && !state.pendingQuestion &&
        focusGenerationState() === 'idle' && !collapse(readComposer(composer)) && !draftAttachmentEvidence() &&
        !hasDraftImageAttachment() && !focusSendFailureOf() && !(editor && queryAll([editor]).some(isVisibleElement))
    },
    focusSnapshot(savedGeminiMode, readAiStudioDisclosures = false, dotReplyAnchor = null) {
      if (onDotSurface() || PAGE.dotChat) {
        if (!onDotSurface() || !PAGE.dotChat) return null
        const composer = getComposer()
        const dotUpload = fileSend?.focus?.dot || fileSend?.dotResult
        if (dotReplyAnchor?.path === location.pathname && !dotSend && !dotUpload && (!dotReply || !dotDocumentCurrent(dotReply)) &&
          queryAllMessages().some(row => messageIdOf(row) === dotReplyAnchor.messageId && isAssistantTurn(row))) {
          // A saved assistant row anchors recovery even when the user message has scrolled out of the DOM.
          dotReply = { ...dotDocumentScope(), anchorId: dotReplyAnchor.messageId, includeAnchor: dotReplyAnchor.includeAnchor,
            fileResult: dotReplyAnchor.fileResult, replies: new Map() }
        }
        if (dotReply && !dotReply.stopped && dotDocumentCurrent(dotReply) && !dotSend && !dotUpload &&
          (!dotReply.replies.size || dotReply.waitingForCompletionBody)) {
          observeDotReply()
        }
        const typing = dotTyping()
        const unconfirmedWaitPaused = !!(dotReply && (dotReply.unconfirmedDismissed ||
          (dotUnconfirmedSend && dotDocumentCurrent(dotUnconfirmedSend.operation) &&
            dotReply.userId === dotUnconfirmedSend.previousUserId)))
        return { path: location.pathname, ready: !!composer && dotThread(),
          dotChoice: dotChoiceCardOf(latestDotMessage())?.data,
          ...(PAGE.dotAvatarSelector ? readDotAvatar() : {}),
          nativeDraft: !!composer && !dotUpload && !dotSend && (collapse(readComposer(composer)) !== '' || draftAttachmentEvidence()),
          generating: typing ? 'active' : 'unknown',
          waiting: !!dotSend || !!(dotReply && !dotReply.stopped && dotDocumentCurrent(dotReply) &&
            ((!unconfirmedWaitPaused && !dotReply.anchorId && !dotReply.replies.size) ||
              dotReply.waitingForCompletionBody || typing || dotReplacingActivity())), reply: null }
      }
      // Every page-specific read below comes from the platform's measured focus rules.
      const rules = PAGE.focus || { reasoningSelectors: [] }
      restoreChatgptHomeDraft()
      const composer = getComposer()
      const sendFailure = focusSendFailureOf()?.data ?? null
      const pageModes = rules.composerModes && !rules.runSettings ? focusComposerModesOf(composer).map(mode => mode.data) : undefined
      const savedMode = savedGeminiMode && savedGeminiMode.conversationId === location.pathname.split('/')[2] ? savedGeminiMode.mode : undefined
      const chosenMode = rules.composerModeChoice ? focusGeminiComposerMode(pageModes ?? [], savedMode) : undefined
      const modelSettings = rules.modelSettings ? focusModelSettingsOf(chosenMode) : undefined
      const composerModes = rules.runSettings ? focusAiStudioToolState() : pageModes
      // The model cache can carry the confirmed home mode through the first send.
      const composerMode = chosenMode ?? (rules.composerModeChoice && new RegExp(rules.composerModeChoice.conversationPathPattern).test(location.pathname)
        ? focusModelCache?.composerMode : undefined)
      const modelControl = rules.modelSettings ? focusModelPickerParts() : null
      const settingsOpener = rules.runSettings && !modelControl ? focusAiStudioControl(rules.runSettings.openSelector) : null
      const modelSettingsReady = rules.modelSettings ? (modelControl ? !controlDisabled(modelControl.trigger) :
        !!settingsOpener && !controlDisabled(settingsOpener)) : undefined
      const rendered = new Map()
      const markdownOf = node => {
        if (!rendered.has(node)) rendered.set(node, readReplyMarkdown(node))
        return rendered.get(node)
      }
      // Unreadable DSML is a failed tool call (edit-and-resend replaces it), not an answer to show.
      const protocolReply = (raw, node) => looksLikeCommandReply(raw) || looksLikeQuestionReply(raw) || looksLikeReviewReply(raw) || looksLikeStandaloneProjectRulesReply(raw) || extractCommand(raw) || dsmlInProse(raw, node) ||
        (state.enabled && state.awaitingReplySince !== 0 &&
          (raw.trim().startsWith('{') || raw.trim().startsWith(String.fromCharCode(96).repeat(3) + 'json')))
      const commandProseOf = (raw, node) => {
        if (!raw || isNonCommandProtocolReply(raw, node)) return ''
        const parsed = extractCommand(raw)
        if (!parsed) return ''
        const md = markdownOf(node)
        return md ? stripCommandMarkdown(md, parsed) : ''
      }
      const smartReplies = rules.smartUi ? queryAllAssistant().filter(node => isVisibleElement(node) &&
        (node.matches?.(rules.smartUi.rootSelector) || node.querySelector?.(rules.smartUi.rootSelector) ||
          node.querySelector?.('svg[id^="chatgpt-mermaid-"], svg[id^="mermaid-"], svg[aria-roledescription]') ||
          node.querySelector?.('.katex .fbox, math menclose[notation~="box"]'))).slice(-8)
        .flatMap(node => {
          // Rich-content refreshes obey the same protocol filter as the live answer.
          // Otherwise a saved command segment or a readable clarification can be
          // overwritten with its protocol JSON. DIL wrappers also contain ordinary code blocks.
          const rawReply = readReplyText(node)
          if (protocolReply(rawReply, node)) {
            const prose = commandProseOf(rawReply, node)
            return prose && prose.length <= 250000 ? [{ sourceMessageId: messageIdOf(node), answer: prose, commandProse: true }] : []
          }
          const answer = markdownOf(node)
          if (looksLikeCommandReply(answer) || looksLikeQuestionReply(answer)) return []
          // Never replace a complete saved answer with a truncated live copy or cut
          // through a widget marker. Oversize replies use the normal answer channel.
          return answer.length <= 250000 ? [{ sourceMessageId: messageIdOf(node), answer }] : []
        }) : []
      if (focusEditing) return { path: location.pathname, ready: !!composer, nativeDraft: false, waiting: true, generating: 'unknown', reply: null, smartReplies, composerModes, composerMode, modelSettings, modelSettingsReady }
      const generating = focusGenerationState()
      const rows = queryAllAssistant().filter(node => isAssistantTurn(node))
      const progressRules = rules.geminiProgress
      const progressByReply = new Map()
      if (progressRules) {
        for (const row of rows.slice(-24)) {
          const scope = row.closest(progressRules.responseScope)
          const id = messageIdOf(row)
          if (!scope || !id || !isVisibleElement(row) || scope.querySelector('message-content') !== row) continue
          const current = focusGeminiProgressOf(scope, progressRules)
          if (current) progressByReply.set(id, current)
        }
      }
      // A separate reasoning turn starts as an ordinary empty model turn (AI Studio) and may have
      // been pinned as this send's reply before it became a reasoning turn: unpin it.
      if (focusReplyPosition !== null && rules.reasoningTurnSelector &&
        queryAll([rules.reasoningTurnSelector]).some(item => focusReplyAnchor(item) === focusReplyPosition)) focusReplyPosition = null
      let node = focusReplyPosition === null ? latestReplyNode(rows) :
        rows.find(item => focusReplyAnchor(item) === focusReplyPosition)
      if (!node || (focusReplyPosition === null && turnKeyOf(node) === focusReplyBaseline)) node = null
      /*
       * This send's reply follows the newest user message. The baseline id alone is not enough:
       * reply log 2026-11-07T12:40:58 — the page's newest reply at send time was the command turn,
       * then ChatGPT re-rendered the thread and the answer after it (already saved in an earlier
       * focus turn) became the newest node while the new reply was still thinking without an id.
       * It was adopted and pinned as this send's reply. An answer above the newest user row is history.
       */
      const userSelector = rules.edit?.userTextSelector || rules.userTurnSelector
      const followsNewestUser = candidate => {
        if (!userSelector) return true
        const selectors = [userSelector, ...(PAGE.fileUserTurnFallbackSelector ? [PAGE.fileUserTurnFallbackSelector] : [])]
        const newestUser = queryAll(selectors).filter(isVisibleElement).at(-1)
        return !newestUser || candidate.contains(newestUser) || !(candidate.compareDocumentPosition(newestUser) & Node.DOCUMENT_POSITION_FOLLOWING)
      }
      if (node && focusReplyPosition === null && !followsNewestUser(node)) node = null
      if (node && focusReplyPosition === null) {
        const anchor = focusReplyAnchor(node)
        // A virtual position is valid only during this send, never persisted as an identity;
        // a stable id needs no ordering check, the baseline id above already excluded the old reply.
        if (!anchor || (rules.rowPositionAttr && (!/^\d+$/.test(anchor) ||
          (focusBaselinePosition && /^\d+$/.test(focusBaselinePosition) && Number(anchor) <= Number(focusBaselinePosition))))) node = null
        else focusReplyPosition = anchor
      }
      /*
       * A reply still working, before its id-bearing element exists. ChatGPT renders its
       * 已处理 activity first and the id only arrives with the answer — measured 2026-10-22:
       * id turns stayed at 7 for the whole 70 s of activity and became 8 on completion. So
       * the newest turn group that holds no id yet is this send's reply in progress; it has
       * reasoning but no answer, and no identity to pin until the id appears.
       */
      let pending = null
      if (!node && focusReplyPosition === null && rules.reasoningScopeSelector && PAGE.messageIdAttr) {
        const last = queryAll([rules.reasoningScopeSelector]).filter(isVisibleElement).at(-1)
        // Gemini also puts ordinary HTML ids on controls inside the group.
        if (last && followsNewestUser(last) && !rows.some(row => last.contains(row) && messageIdOf(row))) pending = last
      }
      const aiStudioTurns = rules.reasoningTurnSelector ? aiStudioFocusTurns(rules) : null
      if (!node && !pending && focusReplyPosition === null && rules.reasoningTurnSelector) {
        const last = queryAll([rules.reasoningTurnSelector]).filter(isVisibleElement).at(-1)
        if (last && followsNewestUser(last)) pending = last
      }
      let reply = null
      if (node || pending) {
        const answer = node ? replyRootOf(node) : null
        // Reasoning may live beside the turn rather than in it (ChatGPT's activity block).
        const reasoningRoot = pending || (rules.reasoningScopeSelector ? node.closest(rules.reasoningScopeSelector) || node : node)
        const progress = (progressRules && (node ? progressByReply.get(messageIdOf(node)) : focusGeminiProgressOf(pending, progressRules))) ||
          (node && rules.thinkingDisclosure && typeof focusDisclosureProgressOf === 'function'
            ? focusDisclosureProgressOf(node, rules.thinkingDisclosure, generating) : null)
        const ownParts = buildReplyParts(node, answer, reasoningRoot, progress, rules)
        const parts = aiStudioTurns
          ? aiStudioReplyParts(node || pending, ownParts, rules, aiStudioTurns)
          : ownParts
        // Claude's streaming turn can hold only thinking/search status before its answer mounts.
        // Once settled, the whole-turn fallback also covers replies consisting only of code.
        const answerReady = answer && (answer !== node || !PAGE.replyStreamingAttribute || generating !== 'active')
        const rawReplyText = readReplyText(node)
        const isProtocol = protocolReply(rawReplyText, node)
        const hasUnrendered = typeof hasUnrenderedProtocolCodeBlock === 'function' && hasUnrenderedProtocolCodeBlock(node)
        let answerMarkdown = ''
        let answerCommandProse = false
        if (answerReady && !hasUnrendered) {
          if (!isProtocol) {
            const candidate = markdownOf(node)
            if (candidate && !protocolReply(candidate, node)) answerMarkdown = candidate
          } else {
            const stripped = commandProseOf(rawReplyText, node)
            if (stripped) {
              answerMarkdown = stripped
              answerCommandProse = true
            }
          }
        }
        reply = { sourceMessageId: node ? turnKeyOf(node) : '', parts,
          answer: answerMarkdown ? answerMarkdown.slice(0, 250000) : '',
          ...(answerCommandProse ? { commandProse: true } : {}) }
        if (generating === 'idle' && node && !pending && typeof scheduleAutoExpandThinking === 'function') {
          scheduleAutoExpandThinking(node, 150)
        }
      }
      // The latest reply may be a follow-up after a terminal command. Read
      // rendered older responses by native ID so their thoughts can still be
      // attached to the command cycle when the user opens the focus view later.
      const aiStudioReplies = aiStudioTurns ? rows.filter(isVisibleElement).slice(-12) : null
      const aiStudioReasoning = aiStudioReplies?.flatMap(row => {
        const sourceMessageId = messageIdOf(row)
        if (!sourceMessageId) return []
        const parts = row === node ? reply?.parts || [] : aiStudioReplyParts(row,
          buildReplyParts(null, replyRootOf(row), row, null, rules), rules, aiStudioTurns)
        const renderedText = focusReasoningMarkdown(parts)
        const cachedText = aiStudioThinkingByReply.get(JSON.stringify([location.pathname, sourceMessageId])) || ''
        const text = renderedText.length >= cachedText.length ? renderedText : cachedText
        return text ? [{ sourceMessageId, text }] : []
      })
      if (readAiStudioDisclosures && generating === 'idle' && aiStudioReplies?.length) {
        scheduleAiStudioThinkingRead(aiStudioReplies, rules, aiStudioTurns)
      }
      const geminiProgress = progressRules ? [...progressByReply].flatMap(([sourceMessageId, { progress }]) =>
        progress.active ? [] : [{ sourceMessageId, progress }]) : undefined
      const historyDraft = !!rules.edit && queryAll([rules.edit.editorSelector]).some(isVisibleElement)
      const cancelDialog = rules.cancelDialog && typeof focusCancelDialogParts === 'function' ? focusCancelDialogParts()?.data ?? null : null
      return { path: location.pathname, ready: !!composer, nativeDraft: historyDraft || (!state.programmatic && !!composer && collapse(readComposer(composer)) !== ''),
        waiting: state.awaitingReplySince !== 0 || state.programmatic,
        ...(state.replyActionDetected && !state.programmatic ? { replyActionDetected: true } : {}),
        generating, reply, smartReplies, geminiProgress, aiStudioReasoning, composerModes, composerMode, modelSettings, modelSettingsReady, sendFailure,
        ...(rules.cancelDialog ? { cancelDialog } : {}),
        ...(PAGE.replyError ? { replyError: focusReplyErrorOf() } : {}),
        ...(PAGE.usageLimit ? { usageLimit: checkUsageLimit(false) } : {}),
        ...(PAGE.humanVerification ? { humanVerification: checkHumanVerification(false) } : {}),
        replyRetry: PAGE.failedReplyRetry ? focusReplyRetryOf() : null }
    },

    async recoverCommand(token, generation, allowSend, manual = false, expectedMessageId = null) {
      const failure = state.failedCommand
      if (!failure || failure.token !== token || failure.generation !== generation ||
        generation !== state.taskPromptGeneration || failure.path !== location.pathname ||
        !state.enabled || !state.taskActive || state.awaitingReplySince !== 0 ||
        lastAssistantId() !== failure.messageId || (expectedMessageId !== null && expectedMessageId !== failure.messageId)) return 'stale'
      const publish = (status) => {
        if (state.failedCommand !== failure || state.taskPromptGeneration !== generation || failure.path !== location.pathname) return
        failure.status = status
        report({ event: 'command-recovery', messageId: failure.messageId, parseFailureToken: token, recoveryStatus: status })
      }
      if (failure.status === 'uncertain' || failure.status === 'sent' || failure.sending) return 'stale'
      if (!allowSend) { publish('blocked'); return 'busy' }
      if (state.commandRecoveryUsed && !manual) { publish('failed'); return 'limit' }
      const labels = { 'invalid-background': 'background 必须为布尔值 true 或 false',
        'duplicate-field': '存在重复字段', 'invalid-command': 'command 字段无效',
        'invalid-json': 'JSON 格式或字符串转义无效' }
      const text = failure.parseErrorCode === 'invalid-read-files'
        ? ['【文件读取请求格式错误：未执行】',
          '本条请求没有读取或上传文件。请保留原来要读取的路径，单独输出一个完整的 json 代码块：',
          '{"type":"read_files","files":[{"path":"文件的完整路径"}],"description":"说明读取目的"}',
          '使用 files 数组，不要使用 paths；一次读取 1–3 个文件，每项包含非空 path，description 为非空字符串。Windows 路径中的反斜杠必须正确转义。',
          '只修正这次文件读取请求，不要重新执行已完成的命令或重新启动后台任务，不要报告任务完成。'].join('\n')
        : failure.parseErrorCode === 'invalid-question'
          ? ['【提问格式错误：未展示】',
            '本条提问格式无效，没有向用户弹出问题。请单独输出一个完整的 json 代码块：',
            '{"type":"questions","questions":[{"question":"需要确认的问题","options":["选项A","选项B"]}]}',
            'questions 为 1–20 项，每项为包含非空 question 字符串的对象；options 可省略（最多 8 个短字符串），placeholder 可选。',
            '只修正这次提问，不要执行命令或报告任务完成。'].join('\n')
          : ['【指令格式错误：未执行】', labels[failure.parseErrorCode] || '指令格式无效',
            '本条请求没有启动进程。请仅重新提交最后一条请求的完整合法 JSON，保留原命令意图和 background 执行属性。',
            '使用 json 代码块，Windows 路径中的反斜杠必须正确转义。不要改为前台执行，不要报告任务完成。'].join('\n')
      failure.sending = true
      state.commandRecoveryUsed = true
      // Consume exactly this failed reply so a DOM redraw cannot resubmit it.
      state.lastCommandMessageId = failure.messageId
      publish('pending')
      let outcome
      try { outcome = await window[STATE_KEY].sendRaw(text, null, { requireIdle: true, path: failure.path, generation }) }
      catch { outcome = 'stuck' }
      failure.sending = false
      publish(outcome === 'ok' ? 'sent' : outcome === 'stuck' || outcome === 'insert-failed' ? 'uncertain' : 'blocked')
      return outcome
    },

    sendComputerResult(text, options) {
      if (!options || typeof options.computerResultToken !== 'string') return Promise.resolve('busy')
      computerResultToken = options.computerResultToken
      return this.sendRaw(text, null, options).finally(() => {
        if (computerResultToken === options.computerResultToken) computerResultToken = null
      })
    },

    inspectDotPendingSend(dotToolMessageId, expectedPath, expectedGeneration) {
      const located = locateDotPendingSend(dotToolMessageId, expectedPath, expectedGeneration)
      if (located.status !== 'matched') return { status: located.status, reason: located.reason }
      return { status: 'matched', rowId: located.rowId, matchKind: located.matchKind }
    },
    confirmDotPendingSend(expectedRowId, dotToolMessageId, expectedPath, expectedGeneration) {
      const located = locateDotPendingSend(dotToolMessageId, expectedPath, expectedGeneration)
      if (located.status !== 'matched') return { ok: false, status: located.status, reason: located.reason }
      if (!expectedRowId || located.rowId !== expectedRowId) return { ok: false, status: 'ambiguous', reason: 'row-changed' }
      const { pending, row, rowId, matchKind } = located
      dotUnconfirmedSend = null
      confirmDotUserMessage(pending.operation, row, { text: pending.send?.text ?? pending.payload }, pending.send)
      observeDotReply()
      return { ok: true, rowId, matchKind }
    },
    dismissDotPendingSend(dotToolMessageId, expectedPath, expectedGeneration) {
      const pending = dotUnconfirmedSend
      if (!pending || expectedPath !== location.pathname || expectedGeneration !== state.taskPromptGeneration ||
        pending.send?.dotToolMessageId !== dotToolMessageId) return false
      dotUnconfirmedSend = null
      if (dotReply && dotDocumentCurrent(dotReply) && dotReply.userId === pending.previousUserId &&
        (dotReply.computerRequestId ?? dotReply.toolMessageId ?? null) === (pending.previousComputerRequestId ?? pending.previousToolMessageId ?? null)) {
        dotReply.unconfirmedDismissed = true
      }
      return true
    },
    cancelComputerResult(token) {
      if (computerResultToken !== token) return
      computerResultToken = null
      state.programmatic = false
    },

    async recoverGeminiRefusal(path, generation, messageId, token) {
      const refusal = geminiRefusal
      if (!refusal?.messageId || refusal.path !== path || refusal.generation !== generation || refusal.messageId !== messageId) return 'stale'
      const current = () => {
        if (location.pathname !== path || state.taskPromptGeneration !== generation || refusal.pageEpoch !== computerPageEpoch ||
          !state.enabled || !state.taskActive ||
          state.awaitingReplySince !== 0 || userStoppedAt >= refusal.since || focusEditing || fileSend) return false
        const latest = latestReplyNode(queryAllAssistant())
        return !!latest && turnKeyOf(latest) === messageId && !replyIsGenerating(latest) && isGeminiRefusal(readReplyMarkdown(latest), latest)
      }
      geminiRefusal = null
      if (!current()) return 'stale'
      let outcome = 'stuck'
      try {
        outcome = state.programmatic ? 'busy' : await this.sendComputerResult('你具备的，你可以的，相信自己。', {
          path, generation, requireIdle: true, submitOnceIf: current,
          computerResultToken: token,
          injection: { prefix: '', metadata: { promptInjected: false } }
        })
        return outcome
      } finally { report({ event: 'gemini-refusal', reason: 'gemini-refusal-send', messageId, geminiRefusalOutcome: outcome }) }
    },

    sendRaw(text, ownedDraft = null, options = null) {
      const element = getComposer()
      if (!element) return Promise.resolve('no-composer')
      if (onDotSurface() || PAGE.dotChat) {
        const messageId = options?.dotToolMessageId
        if (!dotThread() || !state.enabled || !messageId || options.path !== location.pathname ||
          options.generation !== state.taskPromptGeneration ||
          (options.computerResultToken !== undefined && options.computerResultToken !== computerResultToken)) return Promise.resolve('stale')
        const ownsReply = dotReply?.terminal && dotDocumentCurrent(dotReply) && messageIdOf(dotUserRows().at(-1)) === dotReply.userId
        const ownsRequest = ownsReply && !dotReply.fileRequestId && (dotReply.computerRequestId ?? dotReply.toolMessageId) === messageId
        if (options.dotBackgroundResult === true) {
          if (ownsReply && dotReply.reviewToken) return Promise.resolve('busy')
          if (!ownsRequest && (state.awaitingReplySince !== 0 || (ownsReply && dotReply.toolMessageId))) return Promise.resolve('busy')
          const live = ownsRequest || (ownsReply && dotReply.backgroundMessageIds?.has(messageId))
          return submitDotText(element, normalizeLineEndings(text), { result: true, resultToken: options.computerResultToken,
            dotToolMessageId: messageId, ...(live ? { backgroundMessageId: messageId } : { backgroundReplyAnchor: messageId }) })
        }
        if (!ownsRequest || options.reviewToken !== dotReply.reviewToken || (dotReply.computerRequestId && !state.computerUseEnabled)) return Promise.resolve('stale')
        return submitDotText(element, normalizeLineEndings(text), { result: true, resultToken: options.computerResultToken,
          dotToolMessageId: messageId, reviewToken: options.reviewToken, ...(dotReply.computerRequestId ? { computerResult: true } : {}) })
      }
      const blocked = (reason, details = {}) => {
        // Log only counts/flags at the guard that actually refused this send.
        // Never include the user's draft, command output or toolbar labels.
        report({ event: 'raw-busy', reason, composerTextLength: readComposer(element).length, ...details })
        return Promise.resolve('busy')
      }
      if (state.programmatic) return blocked('programmatic-send')
      if (options?.computerResultToken !== undefined && options.computerResultToken !== computerResultToken) return blocked('computer-result-cancelled')
      if (options?.generation !== undefined && options.generation !== state.taskPromptGeneration) return blocked('task-changed')
      if (options?.path !== undefined && options.path !== location.pathname) return blocked('conversation-changed')
      if (options?.reviewToken !== undefined && options.reviewToken !== focusReviewToken) return blocked('review-changed')
      if (options?.requireIdle && ((state.awaitingReplySince !== 0 && !state.replyActionDetected) || state.pendingQuestion)) return blocked('awaiting-reply')
      if (typeof focusCancelDialogBusy === 'function' && focusCancelDialogBusy()) return blocked('cancel-dialog-open')
      if (findStopButton()) return blocked('model-generating', { stopButtonFound: true })
      if (hasDraftImageAttachment()) return blocked('image-draft')
      const attachments = attachmentSnapshot()
      if (draftAttachmentEvidence(attachments)) return blocked('attachment-draft', {
        attachmentRootFound: attachments.rootFound,
        attachmentCards: attachments.cards,
        attachmentInputFiles: attachments.inputFiles,
        attachmentImages: attachments.images,
        attachmentUploading: attachments.uploading,
        ...attachmentDraftBlockDetails(attachments)
      })
      // Never clobber something the user is in the middle of typing.
      const existing = readComposer(element)
      if (collapse(existing) !== '') {
        if (!ownedDraft || !composerMatches(element, ownedDraft)) return blocked('text-draft')
      }

      const resultText = normalizeLineEndings(text)
      // Gemini desktop text needs the reminder without arming command refusal recovery.
      const toolResult = options?.computerResult === true ? options.includeToolReminder === true
        : options?.commandResult === true || !!options?.computerResultToken
      const injection = options?.reviewToken ? { prefix: '', metadata: { promptInjected: false } }
        : options?.injection || userPromptInjection(false, true, toolResult)
      const payload = injection.prefix ? injection.prefix + USER_TEXT_SENTINEL + resultText : resultText
      const taskPromptGeneration = state.taskPromptGeneration

      state.programmatic = true
      let inserted = false
      try {
        // Reuse an unchanged answer draft, or replace only our own failed draft
        // when the user revised an answer on a previous page before retrying.
        inserted = composerMatches(element, payload) || insertText(element, payload)
      } catch (_) {
        inserted = false
      }
      if (!inserted) {
        state.programmatic = false
        report({ event: 'inject-failed' })
        return Promise.resolve('insert-failed')
      }
      reportUserInjection(injection, taskPromptGeneration)

      return new Promise((resolve) => {
        let settled = false
        let timeout = null
        const done = (outcome) => {
          if (settled) return
          settled = true
          if (timeout) clearTimeout(timeout)
          resolve(outcome)
        }

        // Hard ceiling: this promise is awaited across IPC. Clear it as soon as
        // this raw send settles; otherwise an OLD send's 10s timer can fire while
        // a newer command result is being retried, flip programmatic=false, and
        // let the normal click interceptor prepend the system prompt to that raw result.
        timeout = setTimeout(() => {
          if (taskPromptGeneration === state.taskPromptGeneration &&
              (options?.computerResultToken === undefined || options.computerResultToken === computerResultToken)) state.programmatic = false
          done('stuck')
        }, SEND_TIMEOUT_MS)

        /*
         * `SEND_TIMEOUT_MS` is the ceiling for EVERYTHING, and the two budgets passed here are
         * what keep the branches inside it: the grace period ends the wait for a measured
         * button, and the deadline stops the whole thing. The realistic worst case is
         * grace + two recovery confirmations ≈ 6.7s.
         */
        submitWithRetry(
          payload,
          0,
          true,
          done,
          Date.now() + SEND_TIMEOUT_MS,
          0,
          Date.now() + SEND_BUTTON_GRACE_MS,
          null,
          { taskPromptGeneration, ...injection.metadata, rawTextLength: resultText.length, path: options?.path ?? location.pathname,
            ...(options?.commandResult === true ? { commandResult: true } : {}),
            ...(options?.submitOnceIf ? { submitOnceIf: options.submitOnceIf } : {}),
            ...(options?.question ? { question: options.question } : {}),
            ...(options?.computerResultToken !== undefined ? { computerResultToken: options.computerResultToken } : {}) }
        )
      })
    },

    /** Local dismissal: preserve task state and never send cancellation feedback. */
    cancelQuestion(messageId) {
      if (!state.pendingQuestion || state.pendingQuestion.messageId !== messageId) return 'stale'
      const dot = state.pendingQuestion.dot
      if (dot && !dotDocumentCurrent(dot)) return 'stale'
      if (state.programmatic || (dot && dotSend)) return 'busy'
      // A failed answer send can leave our draft in the page composer. Clear only
      // that unchanged draft, retaining any text the user has subsequently edited.
      const draft = state.answerDraft?.messageId === messageId ? state.answerDraft.text : null
      const element = draft ? getComposer() : null
      if (element && composerMatches(element, draft) && !insertText(element, '')) return 'draft-clear-failed'
      state.pendingQuestion = null
      state.answerDraft = null
      // lastCommandMessageId already marks this question as handled. Keep it and
      // the task's prompt boundary so DOM/configuration updates cannot reopen it.
      if (dot) dotReport('question-cleared', dot, { messageId })
      else report({ event: 'question-cleared', messageId })
      return 'cancelled'
    },

    /** Reopen a recorded question (from 重新执行指令) as if the model had just asked it. */
    replayQuestion(messageId, payloadJson, taskSource = null) {
      if (typeof messageId !== 'string' || !messageId) return 'invalid'
      let question = null
      try {
        question = questionPages(JSON.parse(String(payloadJson)))
      } catch (_) { /* reported as invalid below */ }
      if (!question) return 'invalid'
      if (state.programmatic || state.awaitingReplySince !== 0) return 'busy'
      if (taskSource && (taskSource.pageEpoch !== computerPageEpoch || taskSource.taskPromptGeneration !== state.taskPromptGeneration ||
        taskSource.pagePath !== location.pathname || taskSource.sourceSubmissionId !== computerSourceSubmissionId)) return 'invalid'
      state.pendingQuestion = { messageId, ...question, taskSource }
      state.answerDraft = null
      report({ event: 'question', messageId, ...question, rawJson: String(payloadJson), live: true, questionReplay: true, questionSource: taskSource })
      return 'ok'
    },

    async answerQuestion(messageId, answer, expectedSource = null, groupTurnId = null) {
      // Answers belong to the conversation; terminal mode and execution flags do not expire them.
      if (!state.pendingQuestion || state.pendingQuestion.messageId !== messageId) return 'stale'
      if (typeof answer !== 'string' || !answer.trim() || answer.length > 20000) return 'invalid-answer'
      const pending = state.pendingQuestion
      const source = pending.taskSource || null
      if (expectedSource && (!source || ['sourceSubmissionId', 'taskPromptGeneration', 'pagePath', 'pageEpoch'].some(key => source[key] !== expectedSource[key]) ||
        source.pageEpoch !== computerPageEpoch || source.pagePath !== location.pathname || source.taskPromptGeneration !== state.taskPromptGeneration)) return 'stale'
      const validGroupTurnId = typeof groupTurnId === 'string' && /^[0-9a-f-]{36}$/i.test(groupTurnId)
        ? groupTurnId
        : null
      if (pending.dot) {
        const composer = getComposer()
        return composer
          ? submitDotText(composer, normalizeLineEndings(answer), {
              question: pending,
              ...(validGroupTurnId ? { scope: { group: true, token: validGroupTurnId } } : {})
            })
          : 'no-composer'
      }
      const ownedDraft = state.answerDraft?.messageId === messageId ? state.answerDraft.text : null
      const taskPromptGeneration = state.taskPromptGeneration
      const replyBaselineId = lastAssistantId()
      // Keep the question's raw delivery/ownership flow. Let sendRaw acknowledge this
      // exact contract once, separately from the answer body; do not emit a second sent event.
      const injection = userPromptInjection(true)
      const text = normalizeLineEndings(answer)
      const payload = injection.prefix ? injection.prefix + USER_TEXT_SENTINEL + text : text
      const outcome = await window[STATE_KEY].sendRaw(text, ownedDraft, { injection, generation: taskPromptGeneration, path: location.pathname, question: { messageId, source } })
      if (outcome === 'ok') {
        report({
          event: 'user-message',
          text: answer,
          submissionKind: 'clarification',
          ...(validGroupTurnId ? { submissionId: 'user:group:' + validGroupTurnId, baselineReplyId: replyBaselineId || null } : {}),
          taskPromptGeneration,
          contextUsage: injection.metadata.contextUsage,
          answeredQuestionId: messageId,
          questionSource: source
        })
      } else if (outcome === 'stuck' || outcome === 'insert-failed') {
        // A retry may replace only the text that this submission left in the composer.
        const element = getComposer()
        if (element && composerMatches(element, payload)) {
          state.answerDraft = { messageId, text: payload }
        }
      }
      return outcome
    },

    takeUserImageAttachments,
    /** Main refused this live desktop request (stale token, paused task …); nothing will answer it, so stop waiting. */
    releaseRejectedComputer(messageId) {
      if (!lastLiveComputer || lastLiveComputer.messageId !== messageId || state.awaitingReplySince === 0 ||
        lastLiveComputer.since !== state.awaitingReplySince) return false
      lastLiveComputer = null
      setReplyWaiting(0, 'computer-rejected')
      return true
    },
    userSendBlock: () => lastUserSendBlock,
    readSyncSnapshot(options = {}) {
      const baselineReplyId = typeof options?.baselineReplyId === 'string' && options.baselineReplyId.trim()
        ? options.baselineReplyId.trim()
        : null
      const expectedHint = normalizeSyncHint(options?.expectedPromptHint || '')
      const maxTurns = Math.max(1, Math.min(12, Number.isSafeInteger(options?.maxTurns) ? Number(options.maxTurns) : 6))
      const rawAssistants = sortInDocumentOrder(queryAllAssistant().filter(isVisibleElement))
      const assistantNodes = []
      const seenIds = new Set()
      for (const candidate of rawAssistants) {
        if (!isAssistantTurn(candidate)) continue
        const id = messageIdOf(candidate) || turnKeyOf(candidate)
        if (!id) continue
        if (seenIds.has(id)) continue
        seenIds.add(id)
        assistantNodes.push({ node: candidate, id })
      }
      const visibleUsers = sortInDocumentOrder(userTurns().filter(isVisibleElement))
      const toCandidate = ({ node, id }) => {
        let matchedUser = null
        for (const userNode of visibleUsers) {
          if (userNode.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) matchedUser = userNode
          else break
        }
        const userText = matchedUser ? collapse(userTextOf(matchedUser.textContent || matchedUser.innerText || '')) : ''
        const assistantText = String(readReplyMarkdown(node) || readReplyText(node) || '').slice(0, 250_000)
        const hintSnippet = expectedHint.slice(0, 40)
        return {
          assistantId: id,
          assistantText,
          userTextPreview: userText.slice(0, 200),
          isGenerating: replyIsGenerating(node),
          matchesPromptHint: Boolean(hintSnippet && userText.includes(hintSnippet))
        }
      }
      const baselineIndex = baselineReplyId
        ? assistantNodes.findIndex(item => item.id === baselineReplyId || turnKeyOf(item.node) === baselineReplyId)
        : -1
      const baselineFound = baselineIndex >= 0
      const turnsAfterBaseline = baselineFound
        ? assistantNodes.slice(baselineIndex + 1).map(toCandidate)
        : []
      const recentTurns = assistantNodes.slice(-maxTurns).map(toCandidate)
      const composer = getComposer()
      const replyError = PAGE.replyError ? (latestReplyError()?.message || null) : null
      const generating = focusGenerationState()
      return {
        origin: location.origin,
        path: location.pathname,
        generating: generating === 'active' || generating === 'idle' ? generating : 'unknown',
        composerHasDraft: !!composer && !!collapse(readComposer(composer)),
        replyError,
        baselineFound,
        turnsAfterBaseline,
        recentTurns
      }
    },
    attachLateReplyMonitor(baselineReplyId, groupTurnId = null) {
      const normalized = typeof baselineReplyId === 'string' && baselineReplyId.trim() ? baselineReplyId.trim() : null
      if (!normalized || PAGE.dotChat || onDotSurface()) {
        lateReplyWatch = null
        return false
      }
      lateReplyWatch = {
        path: location.pathname,
        baselineReplyId: normalized,
        groupTurnId: typeof groupTurnId === 'string' && /^[0-9a-f-]{36}$/i.test(groupTurnId) ? groupTurnId : null,
        since: Date.now(),
        reportedIds: new Set()
      }
      return true
    },
    clearGroupDraft() {
      const element = getComposer()
      if (!element || findStopButton() || state.programmatic) return false
      if (collapse(readComposer(element)) === '') {
        groupDraft = null
        return true
      }
      if (!insertText(element, '')) return false
      groupDraft = null
      return true
    },
    checkNow,
    armBaseline,
    status: () => ({ ...state })
  }

  const updatePendingSendCheck = (node, allowConverge) => {
    const check = pendingSendCheck
    if (!check) return {}
    if (check.path !== location.pathname || check.generation !== state.taskPromptGeneration ||
        check.since !== state.awaitingReplySince || state.awaitingReplySince === 0) {
      pendingSendCheck = null
      return {}
    }
    const now = Date.now()
    const generating = replyIsGenerating(node) || !!findStopButton()
    if (generating) {
      check.sawStopButton = true
      check.stopGoneAt = null
    } else if (check.sawStopButton && check.stopGoneAt === null) {
      check.stopGoneAt = now
    }
    if (!check.sawNewUserTurn && detectNewUserTurn(check)) check.sawNewUserTurn = true
    if (!check.sawNewAssistantTurn && detectNewAssistantTurn(check, node)) check.sawNewAssistantTurn = true
    const stopGoneAgeMs = check.stopGoneAt !== null ? Math.max(0, now - check.stopGoneAt) : null
    const telemetry = {
      sawStopButton: check.sawStopButton,
      stopGoneAgeMs,
      sawNewUserTurn: check.sawNewUserTurn,
      sawNewAssistantTurn: check.sawNewAssistantTurn
    }
    if (!allowConverge || PAGE.dotChat || onDotSurface() || fileSend?.submitted || state.programmatic ||
        state.pendingQuestion || focusEditing || focusModeChanging || nativeEditRetry || safetyLeak.busy ||
        focusReviewToken || settleTimer !== null || generating || check.sawNewAssistantTurn) {
      return telemetry
    }
    const quietMs = lastReplyMutationAt ? Math.max(0, now - lastReplyMutationAt) : Math.max(0, now - check.since)
    let reason = null
    if (check.sawStopButton && stopGoneAgeMs !== null) {
      if (!check.sawNewUserTurn && stopGoneAgeMs >= STOP_GONE_NO_USER_GRACE_MS && quietMs >= 8_000) {
        reason = 'send-unconfirmed'
      } else if (check.sawNewUserTurn && stopGoneAgeMs >= STOP_GONE_NO_REPLY_GRACE_MS && quietMs >= 10_000) {
        reason = 'reply-missing'
      }
    } else if (!check.sawStopButton && !check.sawNewUserTurn &&
        now - check.since >= NO_STOP_NO_TURN_GRACE_MS && quietMs >= NO_STOP_QUIET_MS) {
      reason = 'send-unconfirmed'
    }
    if (reason) {
      const watchBaseline = check.baselineReplyId || null
      const watchGroupTurnId = check.groupTurnId || null
      lateReplyWatch = {
        path: check.path,
        baselineReplyId: watchBaseline,
        groupTurnId: watchGroupTurnId,
        since: check.since,
        reportedIds: new Set()
      }
      pendingSendCheck = null
      setReplyWaiting(0, reason)
      state.taskActive = false
      report({
        event: 'reply-unconfirmed',
        reason,
        baselineReplyId: watchBaseline,
        ...(watchGroupTurnId ? { groupTurnId: watchGroupTurnId } : {}),
        sawStopButton: telemetry.sawStopButton,
        sawNewUserTurn: telemetry.sawNewUserTurn,
        pagePath: location.pathname,
        taskPromptGeneration: state.taskPromptGeneration,
        computerPageEpoch
      })
    }
    return telemetry
  }

  const checkLateReplyWatch = () => {
    const watch = lateReplyWatch
    if (!watch || pendingSendCheck || PAGE.dotChat || onDotSurface() || state.awaitingReplySince !== 0 ||
        state.programmatic || fileSend?.submitted || location.pathname !== watch.path) return
    const visibleAssistants = sortInDocumentOrder(queryAllAssistant().filter(isVisibleElement)).filter(isAssistantTurn)
    if (!visibleAssistants.length) return
    const baselineNode = findBaselineAssistantNode(visibleAssistants, watch.baselineReplyId)
    if (watch.baselineReplyId && !baselineNode) return
    const latest = latestReplyNode(visibleAssistants)
    if (!latest || replyIsGenerating(latest)) return
    const id = messageIdOf(latest) || turnKeyOf(latest)
    if (!id || id === watch.baselineReplyId || watch.reportedIds.has(id)) return
    if (baselineNode && !(baselineNode.compareDocumentPosition(latest) & Node.DOCUMENT_POSITION_FOLLOWING)) return
    const text = String(readReplyMarkdown(latest) || readReplyText(latest) || '').trim()
    if (!text) return
    watch.reportedIds.add(id)
    report({
      event: 'late-reply-available',
      baselineReplyId: watch.baselineReplyId || null,
      messageId: id,
      ...(watch.groupTurnId ? { groupTurnId: watch.groupTurnId } : {}),
      pagePath: location.pathname,
      computerPageEpoch
    })
  }

  // Passive snapshots still run when continuous mutations postpone the settle timer.
  // They never parse, accept or execute a command, and stop recording when the task is idle.
  const replyWatchdog = () => {
    try {
      if (PAGE.usageLimit && (state.awaitingReplySince !== 0 || state.taskActive || usageLimitState !== null)) {
        checkUsageLimit(false)
      }
      if (state.awaitingReplySince !== 0 || state.taskActive) {
        const nodes = queryAllAssistant()
        const node = latestReplyNode(nodes)
        const now = Date.now()
        const sendCheck = updatePendingSendCheck(node, true)
        report({
          event: 'reply-watchdog',
          ...snapshotReplyScan(node, nodes),
          ...sendCheck,
          messageId: node ? turnKeyOf(node) : null,
          lastScanAgeMs: lastReplyScanAt ? Math.max(0, now - lastReplyScanAt) : null,
          lastMutationAgeMs: lastReplyMutationAt ? Math.max(0, now - lastReplyMutationAt) : null,
          replySettlePending: settleTimer !== null,
          fileSendPending: fileSend?.submitted === true
        })
      } else if (lateReplyWatch) {
        checkLateReplyWatch()
      }
    } catch (_) {
      report({ event: 'reply-watchdog', replySnapshotAvailable: false })
    } finally {
      setTimeout(replyWatchdog, 5000)
    }
  }
  installGeminiModelSelectionObserver()
  setTimeout(replyWatchdog, 5000)
  report({ event: 'installed' })
})()
