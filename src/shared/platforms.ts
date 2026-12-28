import { CHATGPT_DOT_THREAD, CHATGPT_ORIGIN, chatgptConversationIdFromPath, chatgptDotConversationPath, isConversationId } from './types'
import type { EnvironmentKind } from './types'
import type { FocusComposerModeId } from './focus-chat'

/**
 * What the app needs to know about a chat website to drive it.
 *
 * WHY THIS EXISTS
 * ---------------
 * Everything here used to be a literal in `embed.ts` / `send-interceptor.js`
 * (`chatgpt.com`, `/c/<uuid>`, `#prompt-textarea`, `data-message-author-role`). Those
 * literals are the whole reason a second site could not be added: the interceptor is
 * mostly platform-INDEPENDENT logic — brace-balanced JSON extraction, the three-stage
 * fallback parser, the settle-timer that avoids reading half a streamed reply — wrapped
 * around a handful of site-specific DOM touches. This splits those apart.
 *
 * Two descriptors because there are two worlds, and conflating them is how a value ends
 * up somewhere it cannot run:
 *
 *   - `ChatPlatform`  — main process only: URLs, navigation policy, id shape.
 *   - `PageAdapter`   — injected into the PAGE. It cannot reference anything from Node,
 *                       so every field must be a literal, a string, or a source snippet
 *                       evaluated inside the page.
 */

/**
 * How text is written into a composer and read back.
 *
 * Not a style preference — the wrong one silently does nothing:
 *
 *   - `contenteditable` — ChatGPT. ProseMirror owns the document, so assigning
 *     `innerHTML` is overwritten; only `document.execCommand('insertText')` goes through
 *     the editing pipeline it listens to. Text is read via `innerText`.
 *   - `textarea` — DeepSeek. A plain `<textarea>` with a React-controlled value, where
 *     `execCommand` does nothing useful and the value must be set through the native
 *     setter plus a dispatched `input` event, or React's state never updates and the send
 *     button stays disabled. Text is read via `.value`.
 */
export type ComposerKind = 'contenteditable' | 'textarea'

/**
 * One DOM change that a site's OWN theme switch performs.
 *
 * Data rather than code because the injected script is SOURCE TEXT: it cannot import a
 * helper, so these travel to it inside the config object.
 *
 * Modelled as "put the document into this state", not as "try this hook and see". The
 * difference is not cosmetic — DeepSeek's dark mode is a SET of coordinated changes (body
 * gains `dark`, loses `light`, gains `data-ds-dark-theme=dark`), and a mechanism that
 * applied them one at a time and stopped at the first that appeared to work would leave the
 * page in a state the site never produces.
 */
export type ThemeMutation =
  | { target: 'html' | 'body'; kind: 'class'; name: string; present: boolean }
  /** `value: ''` removes the attribute, which is how the site's own light mode leaves it. */
  | { target: 'html' | 'body'; kind: 'attr'; name: string; value: string }

/**
 * How one site's page is told which theme to render.
 *
 * This is only HALF of the theme sync. The other half is `nativeTheme.themeSource` in the
 * main process, which makes the page's `prefers-color-scheme` match the app — measured on
 * DeepSeek to reach the page correctly, and enough on its own for a site that evaluates that
 * query when it boots. What lives here covers the case it cannot: a page that is already
 * open when the app's theme changes, and a site whose appearance is PINNED to an explicit
 * value instead of "follow the system".
 *
 * EVERY VALUE HERE IS READ OFF A LIVE PAGE. `tools/diag/deepseek-theme-probe.js` prints a
 * diff of the whole document while the user switches the site's own theme, so what goes in
 * below is the site's own behaviour replayed — never a convention that was assumed. A hook
 * that matches nothing changes nothing, silently, which is indistinguishable from the
 * feature not existing.
 */
export interface PageThemeRules {
  /**
   * The document state the site's own DARK mode puts it in, exactly as measured.
   *
   * EMPTY MEANS "DO NOT TOUCH THE PAGE", and that is the state of every platform that has
   * not been measured yet. It is a real state rather than a placeholder: the injected script
   * then only reports what the page looks like against what the app asked for, and that
   * report is what says whether a platform needs this at all.
   */
  dark: ThemeMutation[]
  /** …and its light mode. Applied as one unit, like `dark`. */
  light: ThemeMutation[]
  /**
   * `localStorage` entries the site persists its OWN appearance under.
   *
   * Declared, never guessed — and deliberately EMPTY for DeepSeek even though its key is
   * measured, because writing it would change the user's setting for that site EVERYWHERE,
   * not just inside this app. See the note on `DEEPSEEK_THEME`.
   */
  storage: { key: string; dark: string; light: string }[]
}

export interface PageUsageLimitRules {
  /** Selectors whose subtrees are never inspected for a usage-limit banner. */
  ignoreSelectors: string[]
  /** Case-insensitive regex sources matching the full visible limit phrase. */
  patterns: string[]
  /** Optional case-insensitive regex source whose capture group 1 extracts a reset time/window. */
  resetPattern?: string
  /** Maximum collapsed character length of a matched banner element (defaults to 260). */
  maxTextLength?: number
}

export interface PageHumanVerificationRules {
  /** Distinguishes manual confirmation modals (e.g. welcome/terms dialogs) from CAPTCHAs; defaults to 'verification'. */
  kind?: 'verification' | 'confirmation'
  /** Selectors whose subtrees are never inspected for verification-modal text (chat turns, composer, etc.). */
  ignoreSelectors: string[]
  /** Case-insensitive regex sources matching a visible verification or confirmation modal prompt anywhere outside ignoreSelectors. */
  patterns: string[]
  /** Case-insensitive regex sources matched only inside dialogSelector containers (e.g. modal headings). */
  dialogPatterns?: string[]
  /** Modal container selector for dialogPatterns. Defaults to `[role="dialog"], [aria-modal="true"], mat-dialog-container`. */
  dialogSelector?: string
  /** CSS selectors for embedded CAPTCHA iframes checked strictly for visibility and on-screen size. */
  iframeSelectors: string[]
  /** Fallback (or preferred) message shown to the user when the popup is detected. */
  defaultMessage: string
  /** When true, always report defaultMessage instead of raw matched modal copy. */
  preferDefaultMessage?: boolean
  /** Maximum collapsed character length of a matched text element (defaults to 160). */
  maxTextLength?: number
}

/**
 * Selectors and DOM behaviour for one chat site's page.
 *
 * Selectors are LISTS. A site that renames a test id should degrade to the next entry
 * rather than silently stop matching — a silent non-match is the failure mode that costs
 * a whole debugging round, because the app looks like it simply stopped working.
 */
export interface PageAdapter {
  /** Dot supports plain conversation messages while its task lifecycle is unmeasured. */
  dotChat?: boolean
  dotAvatarSelector?: string
  /** Exact new-chat route permitted to start desktop recognition with an empty baseline. Defaults to `^/$`. */
  newChatPathPattern?: string
  /** Which composer mechanism this site uses. */
  composerKind: ComposerKind
  composerSelectors: string[]
  sendButtonSelectors: string[]
  /**
   * Stop-generating button. Also honor replyStreamingAttribute when the site
   * exposes it; otherwise a site without a stop signal uses the settle timer.
   */
  stopButtonSelectors: string[]
  /** One element per assistant turn. */
  assistantSelectors: string[]
  /** Exclude hidden cached turns when selecting replies and send baselines. */
  ignoreHiddenReplyNodes?: boolean
  /**
   * Explicit assistant-role markers on the turn itself, independent of answer markup.
   * Sites with unmarked turns continue to identify the role by assistantReplySelectors.
   */
  assistantRoleSelectors?: string[]
  /** Optional per-turn true/false streaming attribute; true prevents accepting a partial reply. */
  replyStreamingAttribute?: string
  /**
   * The element holding ONLY the assistant's answer, inside a turn.
   *
   * A turn's own text is not the answer. DeepSeek's turn carries its reasoning
   * ("已思考（用时 4 秒）" plus the whole think block) and search citations ("搜索到 22 个
   * 网页", then page titles) — and that reasoning contains `ds-markdown` blocks of its own.
   * Parsing the turn would hand all of it to the JSON extractor, which is the same class of
   * mistake as reading Markdown-rendered text: the app would be parsing words the model
   * never addressed to it.
   *
   * First match wins; empty means the turn's own text is the answer, which is the right
   * behaviour on a site that marks nothing at all. Neither platform ships empty today.
   */
  assistantReplySelectors: string[]
  /** Native activity outside the answer, including collapsed status headers. */
  assistantReplyStatusSelector?: string
  /** A terminal command can occupy a separate final section of the same assistant turn. */
  assistantReplyHasSections?: boolean
  /** Page-generated prefix of the accessibility announcement preceding the actual reply. */
  assistantReplyAnnouncementPrefix?: string
  /** Recognize desktop requests only on the supported control conversation. */
  computerUseRequests?: boolean
  /** Position-only transcripts must also prove the reply follows a user row created by this send. */
  computerPositionUserBoundary?: boolean
  /** Measured UI chrome that must be excluded from the computer request body. */
  computerReplyIgnoreSelectors?: string[]
  /** Read all visible answer chunks together when a page splits a single reply across siblings. */
  computerReplyAllRoots?: boolean
  /**
   * Path of a saved conversation, as a RegExp source. A desktop task started on the new-chat page
   * (`/`) binds once to the route its first send creates; any other path change ends the wait.
   * The id must have `isConversationId`'s shape: ChatGPT passes through an interim `/c/…` route
   * before the real one (2026-10-27 reply log: bound /c/:id, then a different /c/:id).
   */
  conversationPathPattern?: string
  /** One element per turn of either role — used to locate the scroll container. */
  messageSelectors: string[]
  /**
   * Attribute holding a stable per-message id.
   *
   * This is the idempotency key: an executed command is stored under it, so a reload that
   * re-renders every old message cannot re-run anything. Empty string means "no stable id
   * on this site", which is a real limitation to surface rather than paper over.
   */
  messageIdAttr: string
  /** Additional stable message id attributes used by a newer renderer during a migration. */
  messageIdAttrs?: string[]
  /** Additional disabled states used by custom controls instead of native buttons. */
  disabledControlSelectors?: string[]
  /**
   * The sidebar's links to other conversations — the same selector its `sidebarScript`
   * reads. The composer's attachment area never extends to an ancestor holding one: before
   * the message list renders, nothing else stops that walk short of the page shell.
   */
  conversationLinkSelectors?: string[]
  /** Sync history when links appear in an already-open client-side flyout. */
  syncVisibleConversationLinks?: boolean
  /**
   * What the focus view reads off this page. Present only on a platform listed in
   * `FOCUS_PLATFORMS` (shared/focus-chat.ts); measured like every selector here.
   */
  focus?: FocusPageRules
  /**
   * An answer component that is not Markdown: an interactive chart. Turned into Markdown, it
   * is written as its title, its accessible data list and its caption, never as the text
   * scattered through its SVG. Selectors inside `rootSelector` are queried from that root.
   */
  answerCharts?: { rootSelector: string; titleSelector: string; dataItemSelector: string; captionSelector?: string }
  answerImages?: { replySelector: string; imageSelector: string; turnIdAttr: string; userSelector: string }
  /**
   * Exact visible text of the control that resumes a reply the SERVER cut off.
   * While the app waits for its own reply, such a control is pressed instead of
   * accepting the partial text as the final answer.
   */
  continueButtonLabels?: string[]
  /** Dismiss the site's response comparison survey, identified by all three labels together. */
  responsePreference?: {
    promptLabels: string[]
    skipLabels: string[]
    chooseLabels: string[]
    /** Survey controls and headings must be outside conversation content and editors. */
    ignoreSelector: string
  }
  /**
   * Exact text of the reasoning header when the SITE ended a reply mid-thinking with no answer and
   * no resume control. During the app's own wait such a turn is answered with 继续.
   */
  stoppedReplyLabels?: string[]
  /**
   * A reply the SERVER refused before generating: the assistant turn holds only an error line.
   * While the app waits for its own reply, the turn's own rerun control is pressed instead of
   * accepting the error as the answer, with no cap: the n-th consecutive refusal is rerun
   * n × `stepMs` after its error appears. A new wait starts again from the first step.
   */
  replyError?: {
    errorSelector: string
    errorIconPrefix?: string
  }
  /** Visible message/usage limit banner detection outside conversation content and editors. */
  usageLimit?: PageUsageLimitRules
  /** Interactive human-verification / CAPTCHA popup detection outside conversation content and editors. */
  humanVerification?: PageHumanVerificationRules
  failedReplyRetry?: {
    /** Inside the assistant turn: the error line. */
    errorSelector: string
    /** Case-insensitive substrings of the error line that are worth a rerun, in every UI language seen. */
    retryTexts: string[]
    /** Inside the assistant turn: the control that regenerates this turn. */
    retrySelector: string
    /** Delay added per consecutive refusal: 1 × step, 2 × step, … */
    stepMs: number
  }
  /**
   * The site's own edit-and-resend on a sent user message, in the original page (not the focus
   * view). Lets an edit of the LAST user message continue the current computer task, and lets the
   * page resend that message unchanged when the reply is a leaked safety verdict. Absent: edits
   * stay invisible to the app, as before.
   */
  nativeEdit?: {
    /** One row per message, either role; the edit box and its buttons render inside the row. */
    rowSelector: string
    /** The edit control on a user row. */
    buttonSelector: string
    /** The inline editor that replaces the user bubble. Never the composer. */
    editorSelector: string
    /** The editor's send control, inside the same row. */
    submitSelector: string
    /** A whole reply consisting only of this is a leaked moderation verdict, not an answer. */
    safetyLeakPattern?: string
    /** A leading raw analysis tag in the answer is an abnormal reply, not an executable request. */
    analysisLeakPattern?: string
    /** Recover interrupted replies without a usable Continue button by editing the preceding user message. */
    retryStoppedByEditing?: boolean
    /** Resend the preceding user message when the answer holds native DSML tool-call markup that could not be read. */
    retryDsmlByEditing?: boolean
    /**
     * When the latest user row shows a server-unavailable notice (e.g. DeepSeek's
     * `服务器暂时不可用`), edit and resend that message automatically without a cap,
     * waiting `1 × stepMs`, `2 × stepMs`, … after each consecutive error and resetting on success.
     */
    serverUnavailableRetry?: {
      messages: string[]
      stepMs: number
    }
  }
  /** Passively capture unrendered raw response text from same-origin chat streams (DeepSeek). */
  rawResponseCapture?: 'deepseek'
  /** Attachment acknowledgements only; never used as command message identities. */
  fileTurnPositionAttr?: string
  /** The list position can live on a surrounding row rather than the user wrapper. */
  fileTurnPositionSelector?: string
  /** Exclude reasoning-only assistant rows from attachment acknowledgements. */
  fileAssistantSelectors?: string[]
  /** Normalize nested attachment message nodes to this user-only wrapper. */
  fileUserTurnSelector?: string
  /** Older text-only wrappers, used only when the full user wrapper is absent. */
  fileUserTurnFallbackSelector?: string
  /** Opaque full-user-wrapper identity for a single attachment acknowledgement. */
  fileUserTurnKeyAttr?: string
  /**
   * The message id of the turn holding a user message, on that message or an ancestor. A second identity
   * beside `fileUserTurnKeyAttr` when that key is positional and can repeat.
   */
  fileUserTurnIdAttr?: string
  /** A site may render uploaded images as filename cards rather than thumbnails. */
  fileImagesMayUseNames?: boolean
  /** The native uploader can insert a positive duplicate counter before the extension. */
  fileDuplicateNameSuffix?: boolean
  /** A card may show a file's stem and extension apart (stem in text, extension in labels), never "name.ext". */
  fileSplitNameCards?: boolean
  /** Restrict file evidence to measured native attachment cards, excluding message text. */
  fileAttachmentCardSelector?: string
  /** Some sites use different native cards in the composer and sent message. */
  fileDraftCardSelector?: string
  /** Measured toolbar controls whose text and labels are not attachment names. */
  fileDraftIgnoreSelector?: string
  /** Bootstrap placeholder composers shown before the real editor and upload controls hydrate. */
  filePlaceholderComposerSelectors?: string[]
  fileDraftImageSelector?: string
  fileSentImageSelector?: string
  /** Read filename hints only through references on the current native card. */
  fileDraftNameReferenceAttribute?: string
  fileUploadProgressSelector?: string
  /** Some pages render each submitted attachment and its caption as consecutive user rows. */
  fileGroupedUserTurns?: { captionSelector: string; chunkSelector: string; imageCardSelector: string }
  /** Visible permission or upload acknowledgement dialogs that require user action. */
  fileApprovalDialogSelector?: string
  fileComposerRootSelector?: string
  fileInputSelector?: string
  /** Local upload creates a transient file chooser rather than a persistent input. */
  fileUploadMenuSelectors?: string[]
  fileLocalUploadSelector?: string
  /** Compact upload menus may expose a Files tile before the local submenu. */
  fileLocalUploadLabels?: string[]
  /** How this site's page is told which theme to render. See `PageThemeRules`. */
  theme: PageThemeRules
}

/**
 * The focus view's reads of a page, beyond what the command loop already needs.
 *
 * The answer itself comes from `assistantReplySelectors` and the turns from
 * `assistantSelectors`; these are the parts only the focus view uses.
 */
export interface FocusPageRules {
  /** Labels accept one string or one per UI language (the page follows the account's language). */
  files?: { nativeLinkSelector: string; viewerSelector: string; headerSelector: string; downloadLabel: string | string[]; closeLabel: string | string[] }
  /** Citation popovers are read after the user hovers or opens the focus trigger. */
  citations?: {
    triggerSelector: string; popupSelector: string
    native?: { triggerSelector: string; badgeSelector: string; sourceSelector: string; titleSelector: string;
      rowSelector: string; textSelector: string; descriptionSelector: string; iconSelector: string; imageSelector: string }
  }
  /** Native error text observed below a failed user message, outside its content. */
  sendFailure?: { messages: string[]; retryLabels: string[]; controlSelector: string }
  modelSettings?: {
    newChatPath: string
    conversationPathPattern: string
    triggerSelector: string
  } & ({
    kind: 'chatgpt'
    modelSelector: string
    viewToggleSelector: string
    submenuToggleSelector: string
    selectionLabelSelector: string
    modelLabelRootSelector: string
    effortAttribute: string
    sliderSelector: string
    sliderRootSelector: string
    sliderTickSelector: string
    efforts: Array<{ value: string; label: string; position: number }>
    effortRanges: Record<number, Array<{ value: string; label: string; position: number }>>
  } | {
    kind: 'gemini'
    modelSelector: string
    composerScopeSelector: string
    modelLabelSelector: string
    triggerLabelSelector: string
    effortMenu: {
      toggleSelector: string
      toggleLabels: string[]
      optionSelector: string
      optionLabelSelector: string
      triggerLabelSelector: string
      levels: Array<{ value: string; labels: string[] }>
    }
  } | {
    kind: 'claude'
    modelSelector: string
    moreModelsLabels: string[]
    effortMenu: {
      toggleSelector: string
      toggleLabels: string[]
      optionSelector: string
    }
  } | {
    kind: 'aistudio'
    modelIdSelector: string
    modelLabelSelector: string
    menuSelector: string
    modelOptionSelector: string
    modelOptionLabelSelector: string
    categorySelector: string
    closeMenuSelector: string
    effort: {
      triggerSelector: string
      menuSelector: string
      optionSelector: string
    }
  })
  runSettings?: { panelSelector: string; openSelector: string; closeSelector: string; toolsDialogSelector: string }
  composerModeControlSelector?: string
  composerModeChoice?: { pathPattern: string; conversationPathPattern: string; taskStatusLabels: string[] }
  composerModes?: Array<{ id: FocusComposerModeId; labels: string[]; placeholders?: string[]; activeSelector?: string; inactiveSelector?: string }>
  smartUi?: {
    rootSelector: string
    sourceIdAttr: string
    cardSelector: string
    groupSelector: string
    optionSelector: string
    actionSelector: string
    submissionPath: string
  }
  edit?: {
    turnSelector: string
    turnIdAttr: string
    userTextSelector: string
    buttonSelectors: string[]
    editorSelector: string
    submitSelector: string
    cancelLabel: string | string[]
    submissionPath: string
  }
  /**
   * Generating vs idle read off the composer's primary action, for a site whose stop control
   * shares the send button's classes (DeepSeek). Other sites use the stop control and any
   * explicit reply streaming attribute.
   */
  generatingIcon?: {
    primaryControlSelector: string
    /**
     * Start of that icon's first SVG path while generating, and while idle. Any other icon —
     * a spinner, a disabled state — reads as 'unknown', never as finished.
     */
    generatingPrefixes: string[]
    idlePrefixes: string[]
  }
  /**
   * Per-turn attribute holding a numeric list position, for a site without stable message
   * ids (DeepSeek). Used only for the span of one send, to recognise the reply that follows
   * it; never stored. Absent: that reply is anchored by its `messageIdAttr` instead.
   */
  rowPositionAttr?: string
  /** Nearest row carrying `rowPositionAttr` if the attribute lives outside the reply. */
  rowPositionSelector?: string
  /** User rows that delimit the current reply when the page has no focus edit rules. */
  userTurnSelector?: string
  /** Reasoning blocks shown as 思考过程. Empty until measured. */
  reasoningSelectors: string[]
  /**
   * Where `reasoningSelectors` are queried when reasoning sits OUTSIDE the turn element: the
   * turn's closest ancestor matching this. Absent: inside the turn element itself.
   */
  reasoningScopeSelector?: string
  /**
   * A turn of its OWN that holds only reasoning, rendered as a sibling row before the answer row
   * (AI Studio). It must be left out of `assistantSelectors`; the focus view shows the reasoning
   * turns after the newest user row as the 思考过程 of the reply that follows them, and as the
   * reply in progress while no answer row exists yet.
   */
  reasoningTurnSelector?: string
  aiStudioThoughtDisclosure?: {
    groupSelector: string
    headerSelector: string
    completedStepSelector: string
    stepSelector: string
    contentSelector: string
  }
  geminiProgress?: { responseScope: string; panel: string; header: string; step: string }
  /** Collapsed thinking disclosures that capture live titles and expand once settled. */
  thinkingDisclosure?: {
    itemSelector: string
    stepSelector: string
    toggleSelector: string
    panelSelector: string
    titleSelector: string
    busyStates: string[]
    doneStates: string[]
  }
  /** Confirmation modal shown before cancelling an active response (Gemini task mode). */
  cancelDialog?: {
    containerSelector: string
    hostSelector: string
    titleSelector: string
    descriptionSelector: string
    dismissSelector: string
    confirmSelector: string
    /** Body-level sibling wrapper whose aria-hidden="true" hides underlying chrome only while open. */
    overlayContainerSelector?: string
  }
}

/**
 * The theme rules of a platform whose page has not been measured yet.
 *
 * Both lists empty, so the injected script only REPORTS what the page looks like against
 * what the app asked for. That is worth having on its own — `applied=agrees` says the media
 * query was enough, `applied=none` says the site pins its appearance and this platform still
 * needs its own mutation list — and it is the opposite of guessing, which is invisible when
 * wrong.
 */
const THEME_UNMEASURED: PageThemeRules = { dark: [], light: [], storage: [] }

/** `isConversationId`'s two shapes as a RegExp source, for patterns evaluated inside the page. */
const CONVERSATION_ID_PATTERN = '(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{16})'

/**
 * DeepSeek's theme — MEASURED, 2026-09-29, with `tools/diag/deepseek-theme-probe.js`.
 *
 * Everything below is a diff the probe printed while the user switched DeepSeek's own theme,
 * copied verbatim. Nothing was assumed and nothing was tried on the live page to find out.
 *
 * WHAT THE SITE DOES (one switch, light -> dark, from the probe log):
 *
 *   body class        "zh_CN light"  ->  "zh_CN dark"          (gains dark, LOSES light)
 *   body attribute    (absent)       ->  data-ds-dark-theme=dark
 *   body background   rgb(255,255,255) -> rgb(21, 21, 23)
 *   body colorScheme  normal         ->  dark
 *   localStorage      __appKit_@deepseek/chat_themePreference  system -> dark
 *
 * THREE THINGS WORTH STATING, because each one changes what the app should do:
 *
 *  1. `<html>` CARRIES NOTHING. Its entire attribute set through the switch was
 *     `class=notranslate, lang=zh-CN, translate=no`. The obvious hook — `<html class="dark">`,
 *     Tailwind's convention and the first thing anyone would try — does not exist here, which
 *     is exactly why this was measured instead of guessed.
 *
 *  2. IT IS A SET, NOT A HOOK. Dark mode gains `dark` AND loses `light` AND gains the
 *     attribute; light mode does the same in reverse. All three go in together, which is why
 *     `dark`/`light` are lists applied as a unit rather than candidates tried in turn.
 *
 *  3. THE MEDIA QUERY REACHES THE PAGE BUT IS NOT RE-EVALUATED LIVE. The probe drove
 *     `prefers-color-scheme` light -> dark and the page's own report changed accordingly,
 *     while the body stayed white and the class stayed `light`. DeepSeek resolves "system"
 *     when it BOOTS — which is why the app's `nativeTheme.themeSource` half is enough for a
 *     fresh load, and why this DOM replay exists for a page that is already open.
 *
 * WHY `storage` IS EMPTY ON PURPOSE
 * ---------------------------------
 * The site's own key is measured and it is the durable fix:
 *
 *   __appKit_@deepseek/chat_themePreference = {"value":"dark","__version":"0"}
 *
 * Writing it was rejected deliberately. That key is DeepSeek's own preference, not this
 * app's: on the measured run it held `system`, and overwriting it with `dark` would change
 * how the site behaves in the user's REAL browser too, permanently, from inside a terminal
 * app. The DOM replay has no such reach — it lasts until the page is reloaded — so that is
 * what ships. If a reload flash ever turns out to matter more than that boundary, the values
 * above are the ones to write.
 */
const DEEPSEEK_THEME: PageThemeRules = {
  dark: [
    { target: 'body', kind: 'class', name: 'light', present: false },
    { target: 'body', kind: 'class', name: 'dark', present: true },
    { target: 'body', kind: 'attr', name: 'data-ds-dark-theme', value: 'dark' }
  ],
  light: [
    { target: 'body', kind: 'class', name: 'light', present: true },
    { target: 'body', kind: 'class', name: 'dark', present: false },
    { target: 'body', kind: 'attr', name: 'data-ds-dark-theme', value: '' }
  ],
  storage: []
}

/** Everything the main process needs to embed and drive one chat site. */
export interface ChatPlatform {
  id: 'chatgpt' | 'deepseek' | 'claude' | 'gemini' | 'aistudio'
  /** Shown in the UI. */
  label: string
  /** Loaded when the view has no conversation to restore. */
  homeUrl: string
  /**
   * Electron session partition.
   *
   * One per site: the cookie jars must never mix, and a partition is also what carries
   * the proxy settings and login state independently.
   */
  partition: string
  /**
   * Hosts the embedded view is allowed to navigate to itself. Anything else is handed to
   * the system browser — which is also the OAuth escape hatch (providers refuse embedded
   * sign-in).
   */
  allowedOriginPattern: RegExp
  /**
   * Cookie-domain suffixes that belong to this platform's session.
   *
   * Explicit rather than derived from `allowedOriginPattern`: picking hostnames out of a
   * regex source with another regex is the kind of cleverness that breaks silently the
   * first time someone edits the pattern. This is also what the settings dialog uses to
   * report which session cookies the embedded jar actually holds.
   */
  cookieDomainSuffixes: string[]
  /**
   * Extract the conversation id from a URL PATH, or null.
   *
   * Path, not full URL: the two sites differ only in the path shape (`/c/<uuid>` versus
   * `/a/chat/s/<uuid>`), and passing the path keeps each pattern small enough to read.
   */
  conversationIdFromPath: (pathname: string) => string | null
  /**
   * A chat the site keeps on ONE fixed route with no id of its own (AI Studio's temporary chat).
   * While the route matches, `marker` text is on the page and a first turn exists, the
   * conversation is identified by that turn's element id with `turnIdPrefix` removed (a UUID).
   * Requiring the marker keeps an ordinary new chat — which sits on the same route for a few
   * seconds before the site saves it under a real id — from being split into two conversations.
   */
  ephemeralChat?: { pathPattern: string; markerTexts: string[]; firstTurnSelector: string; turnIdPrefix: string }
  /** Build the URL for a stored conversation id. */
  conversationUrl: (id: string) => string
  /**
   * Source of a page script that returns `[{ id, title }]` for the sidebar's
   * conversations. Empty disables the feature for this platform.
   */
  sidebarScript: string
  /**
   * Hosts this site uses that are unreachable from this machine and that the app does not
   * need, so Chromium stops dialling them.
   *
   * WHY THIS IS HERE AND NOT A STRAY SWITCH
   * ---------------------------------------
   * `hif-dliq.deepseek.com/query` — a background beacon the page fires on a timer. It has
   * **only AAAA records and no A record at all** (measured: it CNAMEs to a Huawei Cloud WAF
   * name with IPv6 addresses only), so on a machine with no IPv6 route every attempt ends in
   * `ERR_CONNECTION_CLOSED` and Chromium logs it as
   *
   *   handshake failed; returned -1, SSL error code 1, net_error -100
   *
   * every few seconds, **naming no host**, which is what made it expensive to diagnose. The
   * page itself is completely unaffected (verified: no error text in the DOM, sidebar and
   * message list normal while the beacon failed) — this is log noise, not a fault.
   *
   * Nothing the app can do makes that host reachable: the peer offers no IPv4 and the machine
   * has no IPv6. What it CAN do is stop asking. `--host-resolver-rules=MAP <host> ~NOTFOUND`
   * makes the lookup fail immediately instead of opening a doomed connection every few
   * seconds.
   *
   * REMOVE THE ENTRY when DeepSeek publishes an A record for it, or when the machine gets
   * IPv6 — at that point the beacon would start working and this would be suppressing real
   * traffic. That is also why it lives on the platform descriptor rather than beside the
   * `appendSwitch` call: it is a fact about the SITE, and it should be deleted by whoever
   * next edits the site's descriptor.
   */
  unresolvableHosts: string[]
  /** Injected-page descriptor, as JSON-serialisable data. */
  page: PageAdapter
}

/**
 * The id-shape rule lives in `types.ts`, and this re-exports it rather than keeping a second
 * copy.
 *
 * There WERE two definitions, identical, in two files. That is the kind of duplication that
 * survives right up until one of them is changed — and this one had to change: Gemini's ids are
 * 16 hex characters, not UUIDs, and the copy that mattered was the OTHER one, because
 * `purgeInvalidIds` imports from `types.ts`. Widening only this copy would have looked correct
 * and deleted every Gemini conversation at the next launch.
 */
export { isConversationId } from './types'

const EPHEMERAL_CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isEphemeralConversation(platform: Pick<ChatPlatform, 'ephemeralChat'>, id: string | null): boolean {
  return !!platform.ephemeralChat && !!id && EPHEMERAL_CONVERSATION_ID.test(id)
}

/**
 * Sidebar scrapers for both sites, kept here so the descriptor can stay data.
 *
 * Both are written to be tolerant: the class names on these sites are hashed and change
 * without notice, so they match on `href` SHAPE (the one thing the router must keep
 * stable, because it is what the address bar shows) and take the label from either the
 * aria-label or the text.
 */
const SIDEBAR_SCRIPT_BY_DEFAULT = (linkSelector: string, pathPrefix: string, visiblePathPattern?: string): string => `(() => {
  const found = []
  const seen = new Set()
  const anchors = document.querySelectorAll(${JSON.stringify(linkSelector)})

  for (const anchor of anchors) {
    const href = anchor.getAttribute('href') || ''
    if (!href.startsWith(${JSON.stringify(pathPrefix)})) continue
    ${visiblePathPattern ? `if (!anchor.getClientRects().length || anchor.closest('[hidden], [inert], [aria-hidden="true"]') ||
      ['hidden', 'collapse'].includes(getComputedStyle(anchor).visibility)) continue` : ''}
    const path = href.split(/[?#]/)[0]
    ${visiblePathPattern ? `if (!new RegExp(${JSON.stringify(visiblePathPattern)}).test(path)) continue` : ''}
    const id = path.slice(${pathPrefix.length})${visiblePathPattern ? ".replace(/\\/$/, '')" : ''}
    if (id === '' || seen.has(id)) continue

    const title = ((anchor.getAttribute('aria-label') || '') || (anchor.textContent || '')).trim()
    if (title === '') continue

    seen.add(id)
    found.push({ id, title })
  }

  return found
})()`

/**
 * The injected-page descriptor for ChatGPT — SECOND GENERATION of the markup.
 *
 * Measured 2026-09-26 with `tools/diag/chatgpt-dom-probe.js` (two runs). Everything below
 * was read off the live DOM; nothing here is a guess, and the one thing that could NOT be
 * measured is called out as such in its own comment.
 *
 * WHAT CHANGED. The `data-*-message*` family the app was written against is gone:
 *
 *   `#prompt-textarea`            MISS count=0  → the composer is now a bare `div.ProseMirror`
 *   `[data-message-author-role]`  MISS count=0  → the role is the SUFFIX of a unit key
 *   `data-message-id`             MISS count=0  → ids moved to a message wrapper
 *   `data-testid`                 count=1, page-wide (a header context menu)
 *
 * The first two going to zero is what broke the automation, and it broke it SILENTLY —
 * exactly the failure the file header warns about. The composer survived on the loose
 * fallback, but `queryAllAssistant()` returned an empty list, so `checkForCommand` exited
 * on its first line and no reply was ever parsed again.
 *
 * THE NEW SHAPE, innermost first, for a single assistant turn:
 *
 *   span.inline-markdown
 *   └ div.MarkdownRoot-*         [data-markdown-text-style="assistant-message"]
 *     └ div.group.flex.min-w-0…  [data-chatgpt-selection-message-id="0e8f9694-…"]
 *       └ div                    [data-content-search-unit-key="fallback-turn-0:2:assistant"]
 *                                [data-chatgpt-search-unit-key] [data-chatgpt-search-message-ids]
 *         └ div.block-*
 *           └ div.flex.flex-col… [data-content-search-turn-key="fallback-turn-0"]
 *             └ div              [data-turn-key="7d69faae-…"]  ← the USER message id of the turn
 *
 * TWO SHAPES COULD SERVE as "one assistant turn", and picking both would be a bug rather
 * than belt-and-braces:
 *
 *   - `[data-content-search-unit-key$=":assistant"]` is the only element whose ROLE is
 *     readable from its own attributes — but it carries no usable id. Its
 *     `data-chatgpt-search-message-ids` is a space-separated list with a repeated entry
 *     (`"0e8f9694-… 0e8f9694-…"`), which is not an identity.
 *   - `[data-chatgpt-selection-message-id]` carries the real per-message id, which is the
 *     idempotency key the whole once-per-command guarantee rests on.
 *
 * They nest, so they are two DIFFERENT elements for the SAME turn. `queryAll` de-duplicates
 * by element, not by turn, so listing both would hand one turn two nodes — and since only
 * the id-bearing one yields a real key, the other would fall through to the content hash.
 * One turn, two keys, one command executed twice.
 *
 * So the turn is the ID-BEARING element, and the role test comes from
 * `assistantReplySelectors` instead. That is the same split DeepSeek already uses, and it
 * stays correct whether or not the id attribute also appears on user messages: if it does,
 * the reply marker rejects them; if it does not, they were never in the list.
 */
export const CHATGPT_PAGE: PageAdapter = {
  responsePreference: {
    promptLabels: ['你更喜欢哪个选项？', 'Which response do you prefer?', 'Which option do you prefer?'],
    skipLabels: ['跳过', 'Skip'],
    chooseLabels: ['我更喜欢这个选项', 'I prefer this response', 'I prefer this option'],
    ignoreSelector: '[data-message-author-role], [data-chatgpt-selection-message-id], [data-content-search-unit-key], [data-markdown-text-style], [data-composer-markdown], #prompt-textarea'
  },
  /*
   * Desktop requests use the same reply reads as commands. A reply is new when its
   * `data-chatgpt-selection-message-id` was absent before the send (`computerBaselineOf`).
   */
  computerUseRequests: true,
  conversationPathPattern: `^/(?:g/[^/?#]+/)?c/${CONVERSATION_ID_PATTERN}/?$`,
  composerKind: 'contenteditable',
  // The sidebar selector CHATGPT_PLATFORM.sidebarScript reads.
  conversationLinkSelectors: ['a[href^="/c/"]'],
  /*
   * The live selector FIRST, because `queryFirst` returns the first match in list order and
   * the historical one is now dead weight. `[data-composer-markdown]` is the attribute the
   * probe found on the single composer (count=1); `[role="textbox"]` is the structural
   * restatement of the same element without depending on a ChatGPT-specific name;
   * The 2026-10-06 Enter probe also measured textarea#pending-home-input before the
   * full editor mounts. Include that exact bootstrap control so early user sends
   * cannot bypass injection. The historical/general selectors remain last.
   */
  composerSelectors: [
    'div[contenteditable="true"][data-composer-markdown]',
    'div[contenteditable="true"][role="textbox"]',
    'textarea#pending-home-input',
    '#prompt-textarea',
    'div[contenteditable="true"]'
  ],
  /*
   * MEASURED, finally, and the answer was not any of the three that stood here.
   *
   * A live `send-recovery` report — which now carries a toolbar snapshot precisely because
   * this question had gone unanswered twice — shows the composer's primary slot as:
   *
   *   <button aria-label="发送" class="cursor-interaction size-token-button-composer …">
   *
   * with `"testid":""` and `disabled:false`, while `composerLeft` confirms our text was
   * sitting in the box. So the button was present and enabled the whole time: this was
   * purely a wrong selector, not the render-latency theory that was the other candidate.
   *
   * Two consequences worth stating, because both were live bugs:
   *
   *   - Every programmatic send in two sessions went through the structural recovery instead
   *     of a click, because this list never matched. That also means the page-level CLICK
   *     interceptor never matched, so a message sent by clicking the button went out WITHOUT
   *     the system prompt. It looked fine only because the prompt from the first message is
   *     already in the conversation — which is why "but clicking still works" was not the
   *     proof it appeared to be.
   *   - `[data-testid="send-button"]` is dead: not one of the composer's buttons carries a
   *     test id. It stays last as a fallback for an older render.
   *
   * The label follows the STOP button's shape (`停止`, not `停止生成`) — the same shortening
   * that cost `结束任务` the ability to stop anything at all.
   *
   * Scoped entry first, for the same reason as the stop button: `queryFirst` searches the
   * whole document, and `data-composer-footer-responsive` is the footer the probe walked up to.
   */
  /*
   * English UI (2026-11-23, user screenshot: "Ask ChatGPT"): the labels follow the account
   * language. The English entries are NOT measured yet; they are kept after the measured
   * Chinese ones so a Chinese page resolves exactly as before.
   */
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
  /*
   * MEASURED, from a live `end-task` report taken while a reply was streaming:
   *
   *   <button aria-label="停止"
   *           class="cursor-interaction size-token-button-composer flex items-center
   *                  justify-center rounded-ful…">
   *
   * Not one of the four below matched it — the Chinese label is `停止`, not `停止生成`, and
   * the button carries no test id. The consequence was not cosmetic: `结束任务` could not stop
   * ChatGPT generating at all, because clicking this button is the ONLY thing in the app that
   * can. It was reporting `true` while doing nothing.
   *
   * It is not only end-task that depends on this. `findStopButton()` also gates "do not parse a
   * reply while it is still streaming", decides when a reply has settled, and keeps the send
   * recovery from clicking what would be the Stop button. All four were degraded.
   *
   * The scoped entry comes first on purpose. The unscoped one is what was actually measured,
   * but `queryFirst` searches the WHOLE document, and a false positive here is uniquely bad: a
   * stop button that is "always found" makes `checkForCommand` bail on its first line forever,
   * which is silent death for the automation. `data-composer-footer-responsive` is the footer
   * the probe walked up to, so scoping to it should hit; the unscoped entry is the fallback.
   */
  stopButtonSelectors: [
    '[data-composer-footer-responsive] button[aria-label="停止"]',
    'button[aria-label="停止"]',
    // English UI, unmeasured. A bare "Stop" stays scoped to the composer footer: an unscoped
    // false positive here silently stops the automation (see above).
    '[data-composer-footer-responsive] button[aria-label="Stop"]',
    '[data-composer-footer-responsive] button[aria-label="Stop streaming"]',
    '[data-testid="stop-button"]',
    'button[aria-label="Stop generating"]',
    'button[aria-label="Stop streaming"]',
    'button[aria-label="停止生成"]'
  ],
  /*
   * A DIL response can be nested inside a selection wrapper with the same
   * message id. Both nodes can match for one turn.
   */
  assistantSelectors: ['[data-chatgpt-selection-message-id]', '[data-dil-response][data-dil-message-id]'],
  // Cached ChatGPT turns can follow the active conversation in document order.
  ignoreHiddenReplyNodes: true,
  /*
   * NEW, and the reason the role can move out of the turn selector: the answer lives in a
   * marked markdown root, so `readReplyText` returns the reply and nothing else, and
   * `isAssistantTurn` gets a structural role test that does not depend on which element the
   * id happens to sit on.
   */
  assistantReplySelectors: ['[data-markdown-text-style="assistant-message"]', '[data-dil-response]'],
  /*
   * BOTH roles, for locating the scroll container only (`findScroller` takes the last match
   * and walks up).
   */
  messageSelectors: ['[data-content-search-unit-key]', '[data-chatgpt-selection-message-id]', '[data-dil-response][data-dil-message-id]'],
  messageIdAttr: 'data-chatgpt-selection-message-id',
  messageIdAttrs: ['data-chatgpt-selection-message-id', 'data-dil-message-id'],
  // 2026-12-19 image probe: the gallery has no assistant text or message ID marker.
  // Its response body follows the user row inside the same UUID-keyed turn.
  answerImages: {
    replySelector: '[data-response-body][data-chatgpt-search-message-ids]:has([data-testid="generated-image-gallery"])',
    imageSelector: '[data-testid="generated-image-gallery"] [data-testid="generated-image-preview"] img',
    turnIdAttr: 'data-turn-key',
    userSelector: '[data-message-author-role="user"], [data-content-search-unit-key$=":user"], [class~="group/user-message"]'
  },
  // 2026-10-05 attachment probe: cards are siblings of the empty text unit.
  // The text unit disappears during send; this outer user wrapper remains.
  fileUserTurnSelector: '[class~="group/user-message"][data-chatgpt-search-unit-key]',
  fileUserTurnFallbackSelector: '[data-content-search-unit-key$=":user"]',
  fileUserTurnKeyAttr: 'data-chatgpt-search-unit-key',
  /*
   * That unit key is positional ("fallback-turn-N:…", measured 2026-09-26). On 2026-10-27 a sent result
   * was never confirmed: 9 user turns shared 5 keys, and the new turn's key was already in the baseline.
   * The turn's own message id (measured for the focus view's edit) identifies the new turn regardless.
   */
  fileUserTurnIdAttr: 'data-turn-key',
  // 2026-10-11 upload: user_login_api.md becomes user_login_api(1).md.
  fileDuplicateNameSuffix: true,
  /*
   * 2026-11-03 compaction upload: once uploaded, the draft card for source.md kept "source" in its text and
   * "md" only in its labels; "source.md" appeared nowhere and the send waited out its 120 s deadline.
   */
  fileSplitNameCards: true,
  // 2026-10-05 attachment capture: this button contains the selected model.
  // Version text such as GPT-6.1 must not look like a file draft or uncleared upload.
  // The data attribute matches the same button whatever the UI language (2026-11-23 English page).
  fileDraftIgnoreSelector: 'button[aria-label="选择 ChatGPT 模型"], button[aria-haspopup="menu"][data-selected-reasoning-effort]',
  // 2026-12-22 live log: before ChatGPT hydrates, textarea#pending-home-input widened
  // attachmentRoot() to 13KB of page shell text and triggered a false busy/draft error.
  filePlaceholderComposerSelectors: ['textarea#pending-home-input'],
  /*
   * The focus view's reads. The stop button decides generating, and the stable message id
   * anchors the reply to a send.
   *
   * Reasoning, MEASURED 2026-10-22 (tools/diag/chatgpt-reasoning-probe.cjs, streaming,
   * expanded and collapsed): ChatGPT's 已处理 N秒 activity is NOT inside the id-bearing turn.
   * The turn group holds a block opening with `span[data-chatgpt-agent-turn-start]`, then a
   * sibling with the header button and a panel (`hidden` while collapsed, same content) of
   * steps; each step is its own assistant-styled Markdown root. The answer is in a later
   * block. When a reply has no activity, the marker sits directly before the answer's
   * `data-content-search-unit-key` unit — hence the `:not(...)`, which keeps the answer out.
   */
  /*
   * MEASURED 2026-10-22 (chatgpt-reasoning-probe.cjs, a five-point line chart): the chart is
   * `[data-testid="chatgpt-chart-content-reference"]`, holding a `section[aria-label]` (its
   * title), a recharts SVG (axis ticks, tooltip), `ul.sr-only` with one `li` per data point
   * for screen readers, a `p.line-clamp-2` caption, and share/more buttons. Read as text,
   * the SVG and list came out as "CPU内存0%25%50%…1234…" followed by every data point.
   */
  answerCharts: {
    rootSelector: '[data-testid="chatgpt-chart-content-reference"]',
    titleSelector: 'section[aria-label]',
    dataItemSelector: 'ul.sr-only > li',
    captionSelector: 'p.line-clamp-2'
  },
  focus: {
    // User-run file-preview probe 2026-11-02: pressable spans without href, a file
    // tabpanel with viewer-header, and its 下载 button producing the original Blob.
    files: { nativeLinkSelector: 'span[data-d-component="pressable"][role="link"][tabindex="0"]',
      viewerSelector: '[role="tabpanel"][data-app-shell-tab-panel-controller]', headerSelector: '[data-testid="viewer-header"]',
      // English labels are unmeasured; the page follows the account language.
      downloadLabel: ['下载', 'Download'], closeLabel: ['关闭', 'Close'] },
    // User-run model-settings probes 2026-10-24 and 2026-12-16:
    // one shared Radix menu with simple (slider 0..2 / 0..3 / 0..4) and advanced
    // (main model list + optional legacy submenu) views, plus selection label on toggle.
    modelSettings: {
      kind: 'chatgpt',
      newChatPath: '/', conversationPathPattern: '^/(?:g/[^/?#]+/)?c/[^/?#]+/?$',
      // User probe 2026-10-29T06-21: the legacy data-codex-intelligence-trigger is gone.
      // 2026-11-23 English page: aria-label is localized ("选择 ChatGPT 模型" only on a Chinese
      // page), so the trigger is found by its menu role and effort attribute alone. The lookup
      // still requires exactly one visible match and the aria-controls/aria-labelledby pairing.
      triggerSelector: 'button[aria-haspopup="menu"][data-selected-reasoning-effort]',
      modelSelector: '[role="menuitemradio"]', viewToggleSelector: '[data-model-picker-view-toggle]',
      submenuToggleSelector: '[role="menuitem"][aria-haspopup="menu"]',
      selectionLabelSelector: '[data-model-selection-label]',
      modelLabelRootSelector: '[data-menu-row-content]',
      effortAttribute: 'data-selected-reasoning-effort', sliderSelector: '[data-reasoning-slider]',
      sliderRootSelector: '[data-model-picker-power-slider] [data-orientation="horizontal"]',
      sliderTickSelector: '[data-selected]',
      efforts: [{ value: 'none', label: 'Instant', position: 0 }, { value: 'medium', label: 'Medium', position: 1 }, { value: 'high', label: 'High', position: 2 }],
      effortRanges: {
        2: [{ value: 'none', label: 'Instant', position: 0 }, { value: 'medium', label: 'Medium', position: 1 }, { value: 'high', label: 'High', position: 2 }],
        3: [{ value: 'low', label: 'Low', position: 0 }, { value: 'medium', label: 'Medium', position: 1 }, { value: 'high', label: 'High', position: 2 }, { value: 'xhigh', label: 'Extra High', position: 3 }],
        4: [{ value: 'low', label: 'Low', position: 0 }, { value: 'medium', label: 'Medium', position: 1 }, { value: 'high', label: 'High', position: 2 }, { value: 'xhigh', label: 'Extra High', position: 3 }, { value: 'max', label: 'Max', position: 4 }]
      }
    },
    // User-run smart-ui probe 2026-10-24: DIL cards inside the answer, Radix radio
    // buttons, separate state saves, and a native next request with state snapshots.
    citations: {
      triggerSelector: 'a[href], [data-citation-group], [data-citation-index], [data-testid*="citation"], [role="button"][data-state], button[aria-haspopup]',
      popupSelector: '[role="tooltip"], [role="dialog"], [data-radix-popper-content-wrapper], [data-state="open"][id]',
      // User-run citation probe 2026-11-02T06-20: href-less inline badge trigger;
      // aria-controls identifies a dialog containing pressable source previews.
      native: {
        triggerSelector: 'span[data-d-inline-text][role="button"][aria-haspopup="dialog"][tabindex="0"]',
        badgeSelector: '[data-d-component="badge"][data-pill]', sourceSelector: 'button[data-d-component="pressable"][aria-label]',
        titleSelector: '[data-d-component="text"][data-d-weight]', rowSelector: '[data-d-component="row"]',
        textSelector: '[data-d-component="text"]', descriptionSelector: '[data-d-component="col"]',
        iconSelector: '[data-d-component="favicon"]', imageSelector: '[data-d-component="image"]'
      }
    },
    smartUi: {
      rootSelector: '[data-dil-message-id]', sourceIdAttr: 'data-dil-message-id',
      cardSelector: '[data-d-has-border]', groupSelector: '[role="radiogroup"][data-d-component]',
      optionSelector: 'button[role="radio"]', actionSelector: 'button[data-d-component]:not([role])',
      submissionPath: '/backend-api/f/conversation'
    },
    // Measured 2026-10-23, chatgpt-edit-2026-10-23T14-35-02-142Z-644.log:
    // snapshots 90/92, request 33. The inline editor also matches the main composer.
    edit: {
      turnSelector: '[data-turn-key]', turnIdAttr: 'data-turn-key',
      userTextSelector: '[data-content-search-unit-key$=":user"]',
      // English labels are unmeasured; the page follows the account language.
      buttonSelectors: ['button[aria-label="编辑消息"]', 'button[aria-label="Edit message"]'],
      editorSelector: '[contenteditable="true"][data-composer-markdown][aria-label="编辑消息"], [contenteditable="true"][data-composer-markdown][aria-label="Edit message"]',
      submitSelector: 'button[type="submit"]', cancelLabel: ['取消', 'Cancel'],
      submissionPath: '/backend-api/f/conversation'
    },
    reasoningScopeSelector: '[data-content-search-turn-key]',
    reasoningSelectors: ['[data-chatgpt-agent-turn-start] ~ :not([data-content-search-unit-key]) [data-markdown-text-style="assistant-message"]']
  },
  // Not measured yet; DeepSeek is the platform the theme probe runs against first.
  theme: THEME_UNMEASURED
}

const DOT_MESSAGE = '.messages-scroll article.message-row[data-message-id]'
const DOT_USER_MESSAGE = `${DOT_MESSAGE}.self`

/** Measured by the user in chatgpt-dot-2026-12-10T12-25-00-992Z-35776.log. */
export const CHATGPT_DOT_PAGE: PageAdapter = {
  dotChat: true,
  dotAvatarSelector: '[class~="group/orbit-profile"] .reply-chain-room-avatar',
  computerUseRequests: true,
  conversationPathPattern: CHATGPT_DOT_THREAD,
  composerKind: 'contenteditable',
  composerSelectors: ['[data-composer-input] div[contenteditable="true"][data-composer-markdown]'],
  sendButtonSelectors: CHATGPT_PAGE.sendButtonSelectors,
  stopButtonSelectors: [],
  assistantSelectors: [DOT_MESSAGE],
  assistantRoleSelectors: [`${DOT_MESSAGE}[data-dot-message="true"]:not(.self)`],
  // A fitted prose bubble and a native code card can occupy different parts of one message.
  assistantReplySelectors: ['.message-text'],
  ignoreHiddenReplyNodes: true,
  messageSelectors: [DOT_MESSAGE],
  messageIdAttr: 'data-message-id',
  // Dot's file input and rendered draft cards live in different composer branches.
  fileComposerRootSelector: '[data-composer-body]',
  fileInputSelector: '.composer-wrap input[type="file"]',
  fileDraftCardSelector: '[data-composer-attachments-row] > [class~="group/composer-attachment"]',
  fileAttachmentCardSelector: '[data-attachment-id], [data-dot-file-card="true"]',
  fileSplitNameCards: true,
  fileUserTurnSelector: DOT_USER_MESSAGE,
  fileUserTurnIdAttr: 'data-message-id',
  focus: { reasoningSelectors: [], userTurnSelector: DOT_USER_MESSAGE },
  theme: THEME_UNMEASURED
}

export const CHATGPT_PLATFORM: ChatPlatform = {
  id: 'chatgpt',
  label: 'ChatGPT',
  homeUrl: 'https://chatgpt.com/',
  partition: 'persist:chatgpt',
  allowedOriginPattern:
    /^https:\/\/([a-z0-9-]+\.)*(chatgpt\.com|openai\.com|oaistatic\.com|oaiusercontent\.com)(\/|$)/i,
  cookieDomainSuffixes: ['chatgpt.com', 'openai.com'],
  conversationIdFromPath: chatgptConversationIdFromPath,
  conversationUrl: (id) => CHATGPT_ORIGIN + (chatgptDotConversationPath(id) ?? `/c/${id}`),
  sidebarScript: SIDEBAR_SCRIPT_BY_DEFAULT(
    'a[data-sidebar-item][href^="/c/"], a[href^="/c/"]',
    '/c/'
  ),
  // Nothing known to be unreachable: ChatGPT's hosts all resolve over IPv4.
  unresolvableHosts: [],
  page: CHATGPT_PAGE
}

/**
 * The injected-page descriptor for DeepSeek.
 *
 * Measured off the live page (tools/diag/deepseek-probe.js), not guessed. What the runs
 * established about the thread:
 *
 *   div.ds-virtual-list-visible-items                        ← the message list
 *   └ div[data-virtual-list-item-key="N"]                    ← ONE TURN, either role
 *     └ div.ds-message
 *       ├ div.ds-think-content                                (assistant only: reasoning)
 *       └ div.ds-markdown.ds-assistant-message-main-content   (the answer)
 *
 * Two consequences drive the values below:
 *
 *  - The per-turn wrapper carries the only stable per-item attribute, so that is what the
 *    turn selectors point at.
 *  - A turn's text is NOT the answer: it starts with 已思考（用时 4 秒）, then search
 *    citations, and the reasoning contains `ds-markdown` blocks of its own. The reply is
 *    therefore read from `.ds-assistant-message-main-content` — a SEMANTIC class, which is
 *    why it can be trusted where the hashed ones (`_9663006`, `_4f9bf79`) cannot.
 */
export const DEEPSEEK_PAGE: PageAdapter = {
  computerUseRequests: true,
  conversationPathPattern: `^/a/chat/s/${CONVERSATION_ID_PATTERN}/?$`,
  composerKind: 'textarea',
  composerSelectors: ['textarea[placeholder]', 'textarea'],
  disabledControlSelectors: ['.ds-button--disabled'],
  // The sidebar selector DEEPSEEK_PLATFORM.sidebarScript reads.
  conversationLinkSelectors: ['a[href^="/a/chat/s/"]'],
  /*
   * From the user's 2026-10-22 screenshot: after 服务器暂时不可用 the reply reads 已停止
   * and a 继续生成 button sits on its action row. Matched by text — its classes were
   * not captured.
   */
  rawResponseCapture: 'deepseek',
  continueButtonLabels: ['继续生成'],
  /*
   * From the user's 2026-10-26 screenshot and reply log: the reasoning header read 已停止, the
   * stop control disappeared and the turn kept its 3159 characters, with no answer and no 继续生成.
   */
  stoppedReplyLabels: ['已停止'],
  /*
   * Measured in deepseek-edit-2026-10-27T02-38-31-777Z-40428.log: the edit icon (path M9.94076…,
   * next to copy M6.14929…) has a box without hover; the editor is an in-row textarea WITHOUT a
   * placeholder; 发送 is the filled primary button in that row; Enter in the editor sends too;
   * the submit is POST /api/v0/chat/edit_message. The safety leak is from the user's 2026-10-27
   * screenshot: the whole answer read <ds_safety>…</ds_safety>Safe.
   *
   * Re-measured in deepseek-edit-2026-12-15T14-39-07-875Z-28960.log: user-row action icons moved
   * from inline `<svg><path>` to `<span aria-hidden="true">` without labels. In each user row
   * (rows 51 and 53), copy carries `.ds-cross-fade` with no `aria-disabled`, and edit sits right
   * after it as `.ds-button--icon[aria-disabled]` without `.ds-cross-fade`. Keep the old SVG
   * branch for compatibility; the editor/submit controls were not exercised in that capture.
   */
  nativeEdit: {
    rowSelector: '[data-virtual-list-item-key]',
    buttonSelector:
      '.ds-button--icon:has(svg path[d^="M9.94076 1.34942"]), .ds-button--icon:has(.ds-cross-fade) + .ds-button--icon[aria-disabled]:not(:has(.ds-cross-fade))',
    editorSelector: 'textarea.ds-textarea__textarea',
    submitSelector: '.ds-button--primary.ds-button--filled',
    safetyLeakPattern: '^<ds_safety>[\\s\\S]*</ds_safety>\\s*Safe$',
    // User screenshot 2026-10-31: the answer begins with literal <analysis> and a conversation recap.
    analysisLeakPattern: '^<analysis>\\s*\\S',
    retryStoppedByEditing: true,
    // User screenshot 2026-11-03: a malformed `<｜DSML｜invoke name="command">…` left as prose.
    retryDsmlByEditing: true,
    // User screenshot 2026-12-16: a failed user turn shows `服务器暂时不可用` above copy/edit
    // with no reply or retry icon; edit and resend automatically with +1 s linear backoff.
    serverUnavailableRetry: {
      messages: ['服务器暂时不可用', '服务器不可用', 'Server is temporarily unavailable', 'Server temporarily unavailable', 'Server unavailable'],
      stepMs: 1000
    }
  },
  /*
   * The focus view's reads, measured in the user's 2026-10-22 chat-view log: send and stop
   * share their classes and differ only in the icon (stop M2 4.88C2 3.68009, send
   * M8.3125 0.980206). Reasoning is `.ds-think-content`; the row key is the virtual list's.
   */
  focus: {
    // User screenshot 2026-10-26: a rejected result has this message below its
    // user bubble, with a retry icon before it and copy/edit actions after it.
    sendFailure: {
      messages: ['消息发送过于频繁，请稍后重试'],
      retryLabels: ['重试', '重新发送', '重试发送', 'Retry', 'Resend'],
      controlSelector: 'button, [role="button"], .ds-button, .ds-icon-button'
    },
    // User-run modes probe 2026-10-24T16-11: both controls are DIV.ds-toggle-button
    // without a role, and aria-pressed tracks all four combinations (lines 6/10/14/18).
    // Read the semantic state directly; hashed classes and animated colors are irrelevant.
    composerModes: [
      { id: 'thinking', labels: ['深度思考', '深度思考 (R1)', 'DeepThink', 'DeepThink (R1)'] },
      { id: 'search', labels: ['智能搜索', '联网搜索', '搜索', 'Search', 'Web search'] }
    ],
    composerModeControlSelector: 'button, [role="button"], .ds-button, .ds-toggle-button',
    generatingIcon: {
      primaryControlSelector: '.ds-button--primary.ds-button--circle',
      generatingPrefixes: ['M2 4.88C2 3.68009'],
      idlePrefixes: ['M8.3125 0.980206']
    },
    rowPositionAttr: 'data-virtual-list-item-key',
    reasoningSelectors: ['.ds-think-content']
  },
  // Virtual row keys (numeric or opaque) are used only across this one send.
  // Read each message inside the virtual row: a row containing both the user
  // message and its reply must not have the user's files classified as assistant content.
  fileUserTurnSelector: '[class~="ds-message"]',
  fileTurnPositionSelector: '[data-virtual-list-item-key]',
  fileTurnPositionAttr: 'data-virtual-list-item-key',
  fileAssistantSelectors: ['.ds-think-content', '.ds-assistant-message-main-content'],
  fileImagesMayUseNames: true,
  /*
   * From the earlier DOM capture, where the composer was empty and the control read
   * `ds-button ds-button--primary ds-button--filled ds-button--circle … ds-button--disabled`.
   * The disabled modifier is dropped once there is text, so it is not part of the match.
   * Narrowed by shape (circle + primary) because the page has dozens of `ds-button`
   * elements, and a bare class match would hit a sidebar row.
   */
  sendButtonSelectors: [
    '.ds-button--primary.ds-button--circle:not(.ds-button--disabled)',
    '.ds-button--primary.ds-button--filled',
    'button[type="submit"]'
  ],
  /*
   * Measured in the user's 2026-10-22 chat-view log: send and stop share their
   * outer classes, but stop's SVG path starts M2 4.88C2 3.68009; send starts
   * M8.3125 0.980206. Match that child explicitly rather than the shared class.
   * A disabled button or spinner remains unknown, never proof of completion.
   * clickPrimaryWhileWaiting remains the existing structural stop fallback.
   */
  stopButtonSelectors: [
    '.ds-button--primary.ds-button--circle:has(svg path[d^="M2 4.88C2 3.68009"])'
  ],
  // Turns of either role; the role is decided by the reply selector, not by a class.
  assistantSelectors: ['[data-virtual-list-item-key]'],
  assistantReplySelectors: ['.ds-assistant-message-main-content'],
  messageSelectors: ['[data-virtual-list-item-key]'],
  /*
   * EMPTY on purpose. `data-virtual-list-item-key` holds the server's message id ("2", "3", …),
   * with a temporary negative key ("-2") until the server assigns one, and an edit creates a
   * new id while the version pager can bring the old one back (deepseek-edit-2026-10-27 log).
   * A key that changes while the same reply renders is not an identity: declaring it here would
   * let the temporary and the final key name one reply twice. Leaving it empty routes both sides
   * through the content hash, which is exactly what `turnKeyOf` and `executionKeyOf` were built for.
   */
  messageIdAttr: '',
  /*
   * User screenshot 2026-12-24: DeepSeek pops up an in-page modal headed `请完成真人验证后继续`
   * containing an hCaptcha challenge iframe. Unlike a Cloudflare interstitial, this requires manual
   * user action and can appear mid-conversation or while running in the background.
   */
  humanVerification: {
    ignoreSelectors: [
      'textarea',
      'input',
      '[contenteditable="true"]',
      '[data-virtual-list-item-key]',
      '[class~="ds-message"]',
      '.ds-markdown',
      'pre',
      'code',
      'script',
      'style',
      'noscript',
      'svg',
      'nav',
      'aside',
      'a[href^="/a/chat/s/"]'
    ],
    patterns: [
      '请完成真人验证后继续',
      '请完成人机验证后继续',
      '请完成安全验证后继续',
      '完成真人验证后继续',
      'please complete (?:the )?(?:human|security) verification(?: to continue)?',
      'complete (?:the )?(?:human|security) verification to continue',
      'please verify (?:that )?you are human(?: to continue)?'
    ],
    iframeSelectors: [
      'iframe[src*="hcaptcha.com"]',
      'iframe[src*="challenges.cloudflare.com"]',
      'iframe[src*="recaptcha"]',
      'iframe[title*="hcaptcha" i]',
      'iframe[title*="human verification" i]',
      'iframe[title*="真人验证"]',
      'iframe[title*="人机验证"]'
    ],
    defaultMessage: '检测到人机验证，请在原始网页完成验证后继续',
    maxTextLength: 160
  },
  /*
   * MEASURED — the only platform whose theme rules are filled in, and the source of the
   * method used for the rest. See `DEEPSEEK_THEME` for the diff this was copied from.
   */
  theme: DEEPSEEK_THEME
}

export const DEEPSEEK_PLATFORM: ChatPlatform = {
  id: 'deepseek',
  label: 'DeepSeek',
  homeUrl: 'https://chat.deepseek.com/',
  partition: 'persist:deepseek',
  allowedOriginPattern: /^https:\/\/([a-z0-9-]+\.)*(deepseek\.com)(\/|$)/i,
  cookieDomainSuffixes: ['deepseek.com'],
  conversationIdFromPath: (pathname) => {
    const match = /^\/a\/chat\/s\/([^/?#]+)/.exec(pathname)
    if (!match) return null
    const id = decodeURIComponent(match[1])
    return isConversationId(id) ? id : null
  },
  conversationUrl: (id) => `https://chat.deepseek.com/a/chat/s/${id}`,
  sidebarScript: SIDEBAR_SCRIPT_BY_DEFAULT('a[href^="/a/chat/s/"]', '/a/chat/s/'),
  /*
   * Measured with DSH_NET_LOG=1: this host produced 24 `net_error -100` failures over 149
   * seconds, i.e. one doomed TLS handshake every ~6.5 seconds, while every other host the
   * page uses completed normally. It has AAAA records only, and this machine has no IPv6
   * default route — so it can never connect. See the field's own comment for when to delete
   * this.
   */
  unresolvableHosts: ['hif-dliq.deepseek.com'],
  page: DEEPSEEK_PAGE
}

/**
 * The injected-page descriptor for Claude — measured 2026-09-29 with
 * `tools/diag/claude-dom-probe.js`.
 *
 * Every value below came back as a direct HIT in that run, which is worth stating because it is
 * unusual: Claude marks its chat up with `data-testid`, so the probe's `data-testid VALUES` table
 * named the role markers outright rather than requiring them to be inferred from shape.
 *
 * THE DESKTOP UI IS IN ENGLISH. `Send message`, `Stop response`, `Write your prompt to Claude`.
 * The conversation titles are whatever the user wrote, but the CONTROLS are not localised — so
 * nothing here keys off Chinese text, and the two selectors that matter most are test ids.
 *
 * WHAT THE PAGE LOOKS LIKE:
 *
 *   div[data-testid="chat-input"]        contenteditable, class "tiptap ProseMirror"
 *                                        role=textbox, data-doc-empty while empty
 *   └ (toolbar, walked up to)
 *     button[data-testid="chat-input-send"]    aria-label="Send message"
 *     button[aria-label="Stop response"]       only while a reply is streaming
 *     button[data-testid="chat-input-attach"]  aria-label="Add files, connectors, and more"
 *     button[aria-label="Dictate"] / "Use voice mode" / "Microphone"
 *
 *   [data-testid="transcript-list"]      the thread
 *   ├ [data-testid="user-message"]       one per user turn
 *   ├ [data-testid="assistant-message"]  one per assistant turn, carries data-is-streaming
 *   └ [data-testid="last-message-sentinel"]   a zero-height marker at the end
 *   [data-autoscroll-container="true"]   the scroll container, as an explicit hook
 *
 * TWO TRAPS THIS SITE SETS, both measured:
 *
 *  1. The assistant turn's `innerText` starts with `"Claude responded: "`, from a
 *     `<span class="sr-only" role="status" aria-live="polite">` inside it. Tailwind's `sr-only`
 *     uses `clip`, not `display:none`, so `innerText` INCLUDES screen-reader text. The answer is
 *     therefore read from the narrower `font-claude-response` container — the same narrowing
 *     DeepSeek needs, for the same class of reason.
 *
 *  2. The composer's toolbar reports MORE controls than it has while a reply streams: the run
 *     caught counts of 5, 6 and 8, with `Dictate`/`Microphone`/`Use voice mode` appearing twice.
 *     So the toolbar container spans more than one composer-ish row, and anything that counts
 *     controls there must tolerate duplicates rather than assume one of each.
 */
export const CLAUDE_PAGE: PageAdapter = {
  computerUseRequests: true,
  conversationPathPattern: `^/chat/${CONVERSATION_ID_PATTERN}/?$`,
  newChatPathPattern: '^/new/?$',
  computerPositionUserBoundary: true,
  computerReplyIgnoreSelectors: ['.sr-only', '[role="toolbar"]'],
  composerKind: 'contenteditable',
  /*
   * The test id first, then the two structural restatements of the same element. It is TipTap
   * (a ProseMirror wrapper), so the contenteditable write path is the same one ChatGPT needs —
   * `execCommand('insertText')`, not an HTML assignment.
   */
  composerSelectors: [
    'div[contenteditable="true"][data-testid="chat-input"]',
    'div.ProseMirror[contenteditable="true"]',
    'div[contenteditable="true"]'
  ],
  /*
   * The test id is preferred over the label on purpose: `Send message` is a translation, the id
   * is not. Both were HITs; the label is kept as the fallback for a build that drops the id.
   */
  sendButtonSelectors: ['button[data-testid="chat-input-send"]', 'button[aria-label="Send message"]'],
  /*
   * MEASURED IN BOTH STATES, which is the only reason this list is trustworthy: `count=1` on the
   * tick where a reply was streaming, and every entry a MISS on ticks where nothing was. So it
   * is present only while generating, exactly like ChatGPT's — which means it can be used both to
   * stop generation and to answer "is this reply finished yet?", the question DeepSeek cannot
   * answer at all.
   *
   * It carries no test id, so the aria label is the only handle there is.
   */
  stopButtonSelectors: ['button[aria-label="Stop response"]'],
  assistantSelectors: ['[data-testid="assistant-message"]'],
  assistantRoleSelectors: ['[data-testid="assistant-message"]'],
  replyStreamingAttribute: 'data-is-streaming',
  /*
   * Claude now mounts the answer inside `[data-reply-words]`, beside `TurnStatus`.
   * Older layouts use the performance marker or the response font class.
   */
  assistantReplySelectors: ['[data-reply-words]', '[data-perf-reply-text]', '[class*="font-claude-response"]'],
  assistantReplyStatusSelector: '[data-testid="TurnStatus"]',
  assistantReplyHasSections: true,
  assistantReplyAnnouncementPrefix: 'Claude responded:',
  messageSelectors: ['[data-testid="user-message"]', '[data-testid="assistant-message"]'],
  /*
   * EMPTY, and this is a finding rather than an omission — the same conclusion DeepSeek's entry
   * records, reached the same way. The only id-ish attributes on a page full of turns were
   * `data-row-key` (the sidebar's rows), plus `data-rs-index` and `data-index`, which are
   * POSITIONS in a virtualised list and change meaning as rows are recycled. An index is not an
   * identity, so both sides fall through to the content hash in `turnKeyOf` — which is what that
   * function exists for.
   */
  messageIdAttr: '',
  /*
   * Attachment-only messages have no user-message text node. Measured 2026-10-06:
   * the ms-auto group/message-row contains sibling native file-thumbnail cards
   * and (only when present) user-message text. The surrounding transcript-row
   * carries data-rs-index; this is a temporary send position, not a command ID.
   * PDF previews can expose the original filename only in an image's alt.
   */
  fileUserTurnSelector: '[class~="group/message-row"][class~="ms-auto"]',
  fileUserTurnFallbackSelector: '[data-testid="user-message"]',
  fileTurnPositionSelector: '[data-testid="transcript-row"]',
  fileTurnPositionAttr: 'data-rs-index',
  fileAttachmentCardSelector: '[data-testid="file-thumbnail"]',
  fileImagesMayUseNames: true,
  // 2026-12-22 live logs: Claude renamed repeated uploads of group-context-10-20.md
  // to group-context-10-20_1.md (2nd) and group-context-10-20_71a8c6.md (3rd),
  // stalling upload-wait on attachment-names-missing.
  fileDuplicateNameSuffix: true,
  focus: {
    rowPositionAttr: 'data-rs-index',
    rowPositionSelector: '[data-testid="transcript-row"]',
    userTurnSelector: '[class~="group/message-row"][class~="ms-auto"]',
    reasoningSelectors: ['[data-cds-row-panel]'],
    thinkingDisclosure: {
      itemSelector: '[data-item-key]',
      stepSelector: '[data-step-key]',
      toggleSelector: 'button[data-cds-row-toggle]',
      panelSelector: '[data-cds-row-panel]',
      titleSelector: '[data-morph-key], [data-cds-row]',
      busyStates: ['pending', 'busy'],
      doneStates: ['done']
    },
    // User-run model-settings probe 2026-11-18: Base UI menu trigger with
    // menuitemradio[data-model-id] options, More models submenu, and Effort submenu.
    modelSettings: {
      kind: 'claude',
      newChatPath: '/new',
      conversationPathPattern: '^/chat/[^/?#]+/?$',
      triggerSelector: 'button[data-testid="model-selector-dropdown"][aria-haspopup="menu"]',
      modelSelector: '[role="menuitemradio"][data-model-id]',
      moreModelsLabels: ['More models', 'Legacy models', 'Other models', '更多模型', '旧版模型', '其他模型'],
      effortMenu: {
        toggleSelector: '[role="menuitem"][aria-haspopup="menu"]',
        toggleLabels: ['Effort', 'Thinking effort', 'Reasoning effort', '思考强度', '推理强度', '努力程度'],
        optionSelector: '[role="menuitemradio"][data-effort-id]'
      }
    }
  },
  // Detected from the user's screenshot ("You are out of free messages until 3:10 AM")
  // and standard Claude limit notices; excluded from messages/editors/nav to avoid false hits.
  usageLimit: {
    ignoreSelectors: [
      '[data-testid="user-message"]',
      '[data-testid="assistant-message"]',
      '[class~="group/message-row"][class~="ms-auto"]',
      '[contenteditable="true"]',
      'textarea',
      'input',
      'pre',
      'code',
      'blockquote',
      'nav',
      'aside',
      'header',
      'a[href^="/chat/"]',
      '[role="menu"]',
      '[role="listbox"]',
      'script',
      'style'
    ],
    patterns: [
      "\\byou(?:\\s+are|'re|\\u2019re)\\s+out\\s+of\\s+(?:free\\s+)?messages\\b",
      "\\bout\\s+of\\s+free\\s+messages\\b",
      "\\byou(?:\\s+are|'re|\\u2019re)\\s+out\\s+of\\s+extra\\s+usage\\b",
      "\\byou(?:\\s+have|'ve|\\u2019ve)\\s+(?:reached|hit)\\s+(?:your|the)(?:\\s+(?:free|daily|hourly|5[- ]hour|session|weekly|monthly|message|usage|chat|claude|opus|sonnet|haiku)){0,3}\\s+limit\\b",
      "\\b(?:message|usage)\\s+limit\\s+reached\\b",
      "\\byour\\s+(?:(?:free|message|usage|daily|weekly|session|5[- ]hour)\\s+){0,2}limit\\s+(?:resets|will\\s+reset)\\s+(?:at|in|on)\\b",
      '(?:您的|你的)?免费消息已用完',
      '已达到(?:消息|使用|对话|会话|每周|每日)?(?:上限|限额)',
      '超出使用限制'
    ],
    resetPattern:
      "(?:\\b(?:until|resets?(?:\\s+(?:at|on))?|will\\s+reset(?:\\s+(?:at|on))?|available\\s+again(?:\\s+(?:at|on))?|try\\s+again(?:\\s+(?:at|after))?)\\s+|恢复时间[:：]\\s*|将于\\s*)([^\\n·|]{1,60}?)(?=(?:\\.\\s|\\s+(?:Upgrade|Keep\\s+chatting)\\b|\\s*(?:恢复|重置)|[·|]|$))",
    maxTextLength: 260
  },
  // Not measured yet; DeepSeek is the platform the theme probe runs against first.
  theme: THEME_UNMEASURED
}

export const CLAUDE_PLATFORM: ChatPlatform = {
  id: 'claude',
  label: 'Claude',
  homeUrl: 'https://claude.ai/new',
  partition: 'persist:claude',
  /*
   * anthropic.com is included for the same reason openai.com is on ChatGPT's: the session's
   * own supporting hosts (static assets, auth endpoints) live there, and handing them to the
   * system browser would break the page.
   */
  allowedOriginPattern: /^https:\/\/([a-z0-9-]+\.)*(claude\.ai|anthropic\.com)(\/|$)/i,
  cookieDomainSuffixes: ['claude.ai', 'anthropic.com'],
  /*
   * `/chat/<uuid>`, measured from the navigation log: the probe walked
   * `/new` → Cloudflare → `/logout?involuntary=1` → `/login` → `/chat/fa4e73a6-92b9-4b7b-832c-2de7b09e48bd`.
   * Validated by shape like the other two, so a placeholder route can never reach the database.
   */
  conversationIdFromPath: (pathname) => {
    const match = /^\/chat\/([^/?#]+)/.exec(pathname)
    if (!match) return null
    const id = decodeURIComponent(match[1])
    return isConversationId(id) ? id : null
  },
  conversationUrl: (id) => `https://claude.ai/chat/${id}`,
  /*
   * Same shape as the other two sites, and the probe confirmed the links carry the title as
   * their text (8 of them, each `/chat/<uuid>` with the conversation's name).
   */
  sidebarScript: SIDEBAR_SCRIPT_BY_DEFAULT('a[href^="/chat/"]', '/chat/'),
  // Nothing measured as unreachable. Claude's Cloudflare is a different problem — see the
  // identity patch in src/main/embed.ts, which is what gets the page loaded at all.
  unresolvableHosts: [],
  page: CLAUDE_PAGE
}

/**
 * The injected-page descriptor for Gemini — measured 2026-09-29 with
 * `tools/diag/gemini-dom-probe.js`.
 *
 * Every value below came back as a direct HIT, and the two transient ones were caught by
 * shortening the probe's tick to 5s after a 15s tick stepped straight over the whole reply.
 *
 * THE THING TO KNOW FIRST: **Gemini is signed into inside the embed ONLY because the Google auth
 * hosts are shown a Firefox identity** (`GOOGLE_AUTH_HOSTS` in `main/embed.ts`). Under the
 * Chrome-shaped identity every other host gets, Google answered 无法登录 / "此浏览器或应用可能不安全"
 * — the third time this wall came up here, after third-party OAuth and Apple — and unlike
 * ChatGPT the sign-in cannot be handed to the system browser, because the site itself is a Google
 * host. With the Firefox identity the sign-in completed inside the embed (user-run, 2026-10-14).
 *
 * The fallback, if Google closes that door again, is importing the session from a real browser;
 * `tools/diag/gemini-cookie-probe.js` proved that works, including the part that is easy to get
 * wrong (cookies must be written with an expiry, or Chromium never persists them).
 *
 * WHAT THE PAGE LOOKS LIKE:
 *
 *   div.ql-editor[contenteditable="true"]     the composer. **Quill, not ProseMirror** —
 *                                             class "ql-editor textarea new-input-ui"
 *   └ (toolbar, walked up to)
 *     button[aria-label="上传和工具"]
 *     button[data-testid="bard-mode-menu-button"]      the model picker ("Flash")
 *     button[aria-label="语音输入 (^⇧D)"]
 *     button[aria-label="发送"]                        ONLY while the composer holds text
 *     button[aria-label="停止回答"]                    ONLY while a reply is generating
 *
 *   message-content        one per assistant turn, and it carries the id
 *   user-query             one per user turn
 *   model-response         the outer per-turn wrapper, both roles
 *   thinking-overlay       the reasoning panel — OUTSIDE message-content, which is why the
 *                          answer can be read without also reading the model's thinking
 *
 * TWO THINGS WORTH STATING PLAINLY:
 *
 *  1. The three toolbar states were each observed on several ticks, which is the only reason the
 *     buttons can be told apart: an empty composer shows THREE controls ending in 语音输入, a
 *     composer with text shows FOUR ending in 发送, and a generating reply shows FOUR ending in
 *     停止回答. A send button that is simply absent is not the same as one that failed to match —
 *     and the app's send confirmation depends on that difference.
 *
 *  2. **Neither the send nor the stop button has a test id** — the `data-testid` is empty on both.
 *     The aria labels are localised, so `发送` becomes `Send message` in an English UI. ChatGPT
 *     ends up in the same position for its stop button, and the structural `toolbar-last`
 *     recovery in submitWithRetry is what covers it.
 */
export const GEMINI_PAGE: PageAdapter = {
  computerUseRequests: true,
  newChatPathPattern: '^/app/?$',
  composerKind: 'contenteditable',
  conversationPathPattern: '^/app/[0-9a-fA-F]{16}/?$',
  composerSelectors: [
    'div.ql-editor[contenteditable="true"]',
    'rich-textarea div[contenteditable="true"]',
    'div[contenteditable="true"]'
  ],
  /*
   * The Chinese label first because that is the UI this was measured in, with the English one as
   * the fallback. A bare `button[aria-label="发送"]` search is document-wide, which is why the
   * structural last-control fallback exists rather than being relied on alone.
   */
  sendButtonSelectors: ['button[aria-label="发送"]', 'button[aria-label="Send message"]'],
  /*
   * Present only while generating — confirmed on four separate ticks. That matters beyond being
   * able to stop a reply: it is the signal that says "this reply is not finished yet", which
   * DeepSeek cannot answer at all and has to guess at with a settle timer.
   */
  stopButtonSelectors: ['button[aria-label="停止回答"]', 'button[aria-label="Stop response"]'],
  assistantSelectors: ['message-content'],
  /*
   * EMPTY, and measured rather than assumed: the thinking panel is a SIBLING overlay
   * (`thinking-overlay`), not a descendant, so a turn's own text IS the answer. Narrowing here
   * would be cargo-culting DeepSeek's rule onto a site that does not need it.
   *
   * Recorded as a caveat: inline citations ARE inside the turn — `sources-carousel-inline`,
   * `source-inline-chip`, `source-footnote`. They are small chips and footnote markers rather
   * than prose, so they have not been seen to interfere with extracting the JSON block, but a
   * reply that quotes a URL containing braces is the case to watch.
   */
  assistantReplySelectors: [],
  /*
   * Both roles, for locating the scroll container and for the newest-turn scan. `message-content`
   * is listed too: it is the element the id sits on, and `queryAll` de-duplicates by element, so
   * the three entries do not double-count a turn.
   */
  messageSelectors: ['model-response', 'user-query', 'message-content'],
  /*
   * `id`, because the assistant turn's own id attribute looks like
   * `message-content-id-r_4d72620b39f3e23f` — a real per-message identity, verified on two turns.
   * It is an HTML `id` rather than a `data-` attribute, which `messageIdOf` reads the same way;
   * the cost is that the MutationObserver's attribute filter now watches `id`, which changes more
   * often elsewhere on an Angular page and so re-arms the settle timer more than it needs to.
   */
  messageIdAttr: 'id',
  // User-driven captures 2026-10-06: draft chips expose full names through
  // linked CDK tooltips; sent document labels and uploaded-img are in user-query.
  fileComposerRootSelector: 'fieldset.input-area-fieldset',
  fileDraftCardSelector: 'uploader-file-preview',
  fileDraftImageSelector: 'img[class~="gem-attachment-style-img"]',
  fileDraftNameReferenceAttribute: 'aria-describedby',
  fileUploadProgressSelector: 'mat-progress-spinner, mat-spinner',
  fileAttachmentCardSelector: 'user-query-file-preview',
  fileSentImageSelector: 'img[data-test-id="uploaded-img"]',
  fileUserTurnSelector: 'user-query',
  fileAssistantSelectors: ['model-response', 'message-content'],
  fileTurnPositionSelector: '[class~="conversation-container"]',
  fileTurnPositionAttr: 'id',
  fileUploadMenuSelectors: ['button[aria-label="上传和工具"]', 'button[aria-label="Upload & tools"]', 'button[aria-label="Upload files"]'],
  fileLocalUploadSelector: 'button[data-test-id="local-images-files-uploader-button"]',
  // The visible gem-menu-item can say “上传文件” while the legacy button is hidden.
  fileLocalUploadLabels: ['文件', 'Files', '上传文件', 'Upload files'],
  focus: {
    userTurnSelector: 'user-query',
    reasoningScopeSelector: 'model-response',
    reasoningSelectors: ['thinking-overlay'],
    // User probe 2026-11-28, lines 10/14/19/25: the task timeline is mounted
    // before the answer and remains in the same response when collapsed.
    geminiProgress: { responseScope: '.response-content', panel: 'spark-thinking-steps',
      header: '.thinking-header', step: '.steps-list > .step-row > .step-text' },
    // User probe 2026-12-13, lines 70-77: <response-generation-cancel-dialog> has zero client rects,
    // so its enclosing mat-dialog-container[role="dialog"] holds the visible bounds while Angular
    // CDK marks <chat-app-orchestrator> under document.body with aria-hidden="true".
    cancelDialog: {
      containerSelector: 'mat-dialog-container[role="dialog"]',
      hostSelector: 'response-generation-cancel-dialog',
      titleSelector: '[mat-dialog-title], .mat-mdc-dialog-title',
      descriptionSelector: 'mat-dialog-content, .mat-mdc-dialog-content',
      dismissSelector: 'button[data-test-id="close-button"], button[data-testid="close-button"]',
      confirmSelector: 'button[data-test-id="confirm-cancel-button"], button[data-testid="confirm-cancel-button"]',
      overlayContainerSelector: '.cdk-overlay-container'
    },
    composerModeChoice: {
      pathPattern: '^/app/?$', conversationPathPattern: '^/app/[0-9a-fA-F]{16}/?$',
      taskStatusLabels: ['完成', '已完成', '任务已完成', '任務已完成', 'Done', 'Completed', 'Task completed', 'Mark as done']
    },
    composerModeControlSelector: 'button, [role="button"], [role="radio"], [role="tab"]',
    composerModes: [
      { id: 'chat', labels: ['对话', '對話', '聊天', 'Chat'], placeholders: ['问问 Gemini', '问问Gemini', '詢問 Gemini', 'Ask Gemini', 'Message Gemini'] },
      { id: 'task', labels: ['任务', '任務', 'Task', 'Tasks'], placeholders: ['描述任务', '描述任務', 'Describe a task'] }
    ],
    modelSettings: {
      kind: 'gemini', newChatPath: '/app', conversationPathPattern: '^/app/[0-9a-fA-F]{16}/?$',
      composerScopeSelector: 'input-area, fieldset.input-area-fieldset',
      triggerSelector: ':is(button, [role="button"]):is([data-test-id="bard-mode-menu-button"], [data-testid="bard-mode-menu-button"]), ' +
        ':is([data-test-id="bard-mode-menu-button"], [data-testid="bard-mode-menu-button"]) button[aria-haspopup]',
      // User probe 2026-11-17: the linked gem-mode-menu uses custom radio items.
      // The row shows a purpose and a full model name; the trigger shows the short name.
      modelSelector: 'gem-menu-item[role="menuitemradio"][data-test-id^="bard-mode-option-"], ' +
        'gem-menu-item[role="menuitemradio"][data-testid^="bard-mode-option-"], ' +
        'button[data-test-id^="bard-mode-option-"], button[data-testid^="bard-mode-option-"]',
      modelLabelSelector: 'gem-menu-item-content .sublabel',
      triggerLabelSelector: '[data-test-id="logo-pill-label-container"] .picker-primary-text',
      // The aria-controls menu stays mounted when closed. Only its radio rows
      // carry availability and checked state; the pill repeats the current level.
      effortMenu: {
        toggleSelector: 'gem-menu-item[role="menuitem"][aria-haspopup="true"][aria-controls]',
        toggleLabels: ['思考等级', 'Thinking level'],
        optionSelector: 'gem-menu-item[role="menuitemradio"]',
        optionLabelSelector: 'gem-menu-item-content .label',
        triggerLabelSelector: '[data-test-id="logo-pill-label-container"] .picker-secondary-text',
        levels: [{ value: 'low', labels: ['低', 'Low'] }, { value: 'medium', labels: ['中', 'Medium'] }, { value: 'high', labels: ['高', 'High'] }]
      }
    }
  },
  // Not measured yet; DeepSeek is the platform the theme probe runs against first.
  theme: THEME_UNMEASURED
}

export const GEMINI_PLATFORM: ChatPlatform = {
  id: 'gemini',
  label: 'Gemini',
  homeUrl: 'https://gemini.google.com/app',
  partition: 'persist:gemini',
  /*
   * Google hosts, and that is a deliberate departure from how the other platforms treat Google.
   * For ChatGPT, excluding accounts.google.com is what sends third-party OAuth to the system
   * browser; here the site IS a Google host, so there is nothing to hand off — and the probe
   * confirmed the sign-in hop stays inside the embed and is then refused. The allowlist only has
   * to keep the page's own assets loading.
   */
  allowedOriginPattern:
    /^https:\/\/([a-z0-9-]+\.)*(gemini\.google\.com|google\.com|googleusercontent\.com|gstatic\.com)(\/|$)/i,
  cookieDomainSuffixes: ['google.com'],
  /*
   * `/app/<16 hex>` — measured, ten samples, never a UUID. `isConversationId` accepts both
   * shapes; see the rule in `types.ts` for why widening it was not optional.
   */
  conversationIdFromPath: (pathname) => {
    const match = /^\/app\/([^/?#]+)/.exec(pathname)
    if (!match) return null
    const id = decodeURIComponent(match[1])
    return isConversationId(id) ? id : null
  },
  conversationUrl: (id) => `https://gemini.google.com/app/${id}`,
  sidebarScript: SIDEBAR_SCRIPT_BY_DEFAULT('a[href^="/app/"]', '/app/'),
  // Nothing measured as unreachable.
  unresolvableHosts: [],
  page: GEMINI_PAGE
}

/**
 * Google AI Studio's chat page — MEASURED, 2026-12-02, with `tools/diag/aistudio-focus-probe.cjs`
 * (user-run, five logs). Text chat and the command loop only: attachments and model settings
 * are not wired yet.
 *
 * THE THING TO KNOW FIRST: generation is gated by Google's web-app attestation, and inside the
 * embed it is refused intermittently. `GenerateContent` answered 403 "permission denied" on a
 * share of sends (2/8, 3/5, 3/4, then 2/2 accepted) while the same account in desktop Chrome was
 * never refused. Rewriting the brand hints (also through CDP, so the page saw "Google Chrome")
 * and filling in `window.chrome` changed nothing; the identity shipped here is the app's default.
 * Round 3 (CDP capture) found accepted and refused requests identical except for the per-request
 * attestation token; the 403 body is a bare `[7,"The caller does not have permission"]`.
 * A refused send shows a toast and a model turn holding only `.model-error` ("Permission denied.
 * Please check your account permissions and project settings." / 权限遭拒。…); `failedReplyRetry`
 * presses that turn's rerun control, which sends a fresh request with a fresh token.
 *
 * WHAT THE PAGE LOOKS LIKE:
 *
 *   ms-prompt-box textarea                 the composer, a plain Angular textarea
 *   ms-run-button button                   ONE control for both actions, no aria-label:
 *     └ span.run-button-label "Run"          idle (aria-disabled="true" while the box is empty)
 *     └ span.spin "progress_activity" Stop   generating
 *   ms-chat-turn#turn-<uuid>               one per turn, either role; role on [data-turn-role]
 *     ms-prompt-chunk > ms-thought-chunk   a thinking-only MODEL turn, mounted first (the turn
 *                                          starts without the chunk, then becomes this)
 *     ms-prompt-chunk > ms-text-chunk      the answer, in the NEXT model turn
 *
 * Plain Enter inserts a newline; Ctrl+Enter or the Run button sends. Turns scrolled out of view
 * keep their element and role but unload their content (only "more_vert" stays), so a reply is
 * read while it is on screen. The first send from `/prompts/new_chat` moves to
 * `/prompts/<33-character id>` (briefly with `?save`).
 */
const AISTUDIO_CONVERSATION_PATH = '^/prompts/[A-Za-z0-9_-]{33}/?$'
const AISTUDIO_ACCOUNT_CONVERSATION_PATH = '^(?:/u/\\d+)?/prompts/[A-Za-z0-9_-]{33}/?$'
const AISTUDIO_ACCOUNT_NEW_CHAT_PATH = '^(?:/u/\\d+)?/prompts/new_chat/?$'
const AISTUDIO_HISTORY_LINK = 'a.flyout-item-link[href^="/prompts/"]'

export const AISTUDIO_PAGE: PageAdapter = {
  computerUseRequests: true,
  computerReplyAllRoots: true,
  composerKind: 'textarea',
  conversationPathPattern: AISTUDIO_ACCOUNT_CONVERSATION_PATH,
  newChatPathPattern: AISTUDIO_ACCOUNT_NEW_CHAT_PATH,
  // Observed in the open history flyout. The library page is measured separately.
  conversationLinkSelectors: [AISTUDIO_HISTORY_LINK],
  syncVisibleConversationLinks: true,
  composerSelectors: ['ms-prompt-box textarea', 'textarea[aria-label="Enter a prompt"]'],
  // The same button changes content; `:has()` tells the two states apart.
  sendButtonSelectors: ['ms-run-button button:has(.run-button-label)'],
  stopButtonSelectors: ['ms-run-button button:has(.spin)'],
  disabledControlSelectors: ['ms-run-button button[aria-disabled="true"]'],
  /*
   * Reply rows: model turns that hold an answer chunk, i.e. never a thinking-only turn and never
   * the chunkless turn the page mounts first. Without an answer chunk `replyRootOf` falls back to
   * the whole turn, so the focus view showed a thinking turn's thoughts plus its "9.4s" footer as
   * the answer (2026-12-02 focus log: answerLength grew while reasoningCount stayed 0), and then a
   * bare "3.9s" for a turn that had no chunk yet. The scan could also settle on such a turn in the
   * idle gap before the answer mounts. Thoughts are read through `focus.reasoningTurnSelector`.
   * A refused (403) turn still renders an empty answer chunk beside `.model-error`, so it counts.
   */
  assistantSelectors: ['ms-chat-turn:has([data-turn-role="Model"]):has(ms-prompt-chunk > ms-text-chunk)'],
  // Matched against the turn element itself; the role attribute sits on a descendant div.
  // A bare `[data-turn-role="Model"]` made every reply `not-assistant-turn` (2026-12-02 run).
  assistantRoleSelectors: ['ms-chat-turn:has([data-turn-role="Model"])'],
  // The answer chunk only; the thinking chunk nests its own ms-text-chunk deeper inside.
  assistantReplySelectors: ['ms-prompt-chunk > ms-text-chunk'],
  messageSelectors: ['ms-chat-turn'],
  // `turn-<uuid>` on every turn, stable across reloads of the saved prompt.
  messageIdAttr: 'id',
  /*
   * The draft-attachment check must stay inside the prompt box. Unbounded, it widened to the
   * new-chat page and counted three page illustrations as a pending upload, so every focus send
   * waited for an idle page forever (2026-12-02 raw-send log: attachment-draft, 0 cards, 3 images).
   * The toolbar chips are controls, not attachment names.
   */
  fileComposerRootSelector: 'ms-prompt-box',
  fileDraftIgnoreSelector: 'ms-prompt-box-tools, ms-horizontal-scroll, ms-run-button, ms-stt-button, ms-add-media-button, ms-paid-api-key-button',
  // 2026-12-03 AI Studio probe, fileComposer and snapshots 12/51: one chunk per image, file, and caption.
  fileDraftCardSelector: 'ms-prompt-media',
  fileDraftImageSelector: 'ms-prompt-image img.loaded-image',
  fileAttachmentCardSelector: 'ms-image-chunk, ms-file-chunk',
  fileUserTurnSelector: 'ms-chat-turn:has([data-turn-role="User"])',
  fileUserTurnKeyAttr: 'id',
  fileAssistantSelectors: ['[data-turn-role="Model"]'],
  fileGroupedUserTurns: { captionSelector: 'ms-text-chunk', chunkSelector: 'ms-prompt-chunk', imageCardSelector: 'ms-image-chunk' },
  // The visible dialogs in the December 3 run. The background Drive nudge alone never blocks sending.
  fileApprovalDialogSelector: 'ms-copyright-acknowledgement-dialog, ms-auth-request-dialog',
  // 2026-12-02 AI Studio probe: `.model-error` starts with the icon ligature `error`.
  replyError: { errorSelector: '.model-error', errorIconPrefix: 'error' },
  // 2026-12-25 screenshot: bottom upgrade banner ("You've reached your Google AI Pro daily limit
  // for this model (resets in 2 hours, 30 minutes)…") and standard rate/quota limit notices.
  // Exclude chat turns, composer drafts/controls, model menus, history links, editors, and code.
  usageLimit: {
    ignoreSelectors: [
      'ms-chat-turn',
      'ms-prompt-media',
      'ms-prompt-box-tools',
      'ms-horizontal-scroll',
      'ms-model-carousel',
      '[contenteditable="true"]',
      'textarea',
      'input',
      'pre',
      'code',
      'blockquote',
      'nav',
      'aside',
      'header',
      'a[href^="/prompts/"]',
      '[role="menu"]',
      '[role="listbox"]',
      'script',
      'style'
    ],
    patterns: [
      "\\byou(?:\\s+have|'ve|\\u2019ve)\\s+(?:reached|hit)\\s+(?:your|the)(?:\\s+(?:google|ai|pro|ultra|free|paid|tier|rate|daily|hourly|minute|weekly|monthly|message|request|token|usage|api|quota|model)){0,5}\\s+(?:limit|quota)\\b",
      "\\byou(?:\\s+have|'ve|\\u2019ve)\\s+exceeded\\s+(?:your|the)(?:\\s+(?:google|ai|pro|ultra|free|paid|tier|rate|daily|hourly|minute|weekly|monthly|message|request|token|usage|api|quota|model)){0,5}\\s+(?:limit|quota)\\b",
      "\\b(?:rate|daily|usage|quota)\\s+limit\\s+reached\\b",
      "\\bquota\\s+exceeded\\b",
      "\\byour\\s+(?:(?:google|ai|pro|ultra|free|daily|hourly|weekly|monthly|rate|usage|quota)\\s+){0,4}(?:limit|quota)\\s+(?:resets|will\\s+reset)\\s+(?:at|in|on)\\b",
      '(?:您|你)?已达到(?:此模型的\\s*)?(?:Google\\s+AI\\s+(?:Pro|Ultra)\\s+)?(?:每日|每小时|每分钟|每周|每月|速率|请求|调用|使用|用量|免费|模型|当前)?(?:上限|限额|配额)',
      '(?:您|你)?已超出(?:每日|速率|请求|使用|用量|配额)?(?:上限|限额|配额|限制)',
      '暂时达到用量上限'
    ],
    resetPattern:
      "(?:\\b(?:until|resets?(?:\\s+(?:at|on))?|will\\s+reset(?:\\s+(?:at|on))?|available\\s+again(?:\\s+(?:at|on))?|try\\s+again(?:\\s+(?:at|after))?)\\s+|恢复时间[:：]\\s*|将于\\s*)([^\\n·|()（）]{1,60}?)(?=(?:\\.\\s|\\s+(?:Upgrade|Keep\\s+chatting)\\b|\\s*(?:恢复|重置)|[·|()（）]|$))",
    maxTextLength: 260
  },
  // 2026-12-28 screenshot: blocking "Welcome to AI Studio" terms confirmation modal
  // ("By clicking \"Continue\" you agree to the Gemini API Additional Terms of Service...").
  // Alert only — never auto-accept terms on the user's behalf.
  humanVerification: {
    kind: 'confirmation',
    preferDefaultMessage: true,
    ignoreSelectors: [
      'ms-chat-turn',
      'ms-prompt-media',
      'ms-prompt-box-tools',
      'ms-horizontal-scroll',
      'ms-model-carousel',
      '[contenteditable="true"]',
      'textarea',
      'input',
      'pre',
      'code',
      'blockquote',
      'nav',
      'aside',
      'a[href^="/prompts/"]',
      '[role="menu"]',
      '[role="listbox"]',
      'script',
      'style',
      'noscript',
      'svg'
    ],
    patterns: [
      'by\\s+clicking\\s*["“”\']?continue["“”\']?,?\\s*you\\s+agree\\s+to\\s+(?:the|our)\\s+gemini\\s+api\\s+(?:additional\\s+)?terms\\s+of\\s+service',
      '(?:点击|點擊)\\s*[「『"“”\']?(?:继续|繼續)[」』"“”\']?[，,]?\\s*即表示(?:您|你)同意\\s*gemini\\s*api\\s*(?:附加)?(?:服务|服務)(?:条款|條款)'
    ],
    dialogPatterns: [
      '^welcome\\s+to\\s+(?:google\\s+)?ai\\s+studio$',
      '^(?:欢迎使用|歡迎使用)\\s*(?:google\\s+)?ai\\s+studio$'
    ],
    dialogSelector: '[role="dialog"], [aria-modal="true"], mat-dialog-container',
    iframeSelectors: [],
    defaultMessage: 'AI Studio 弹出「Welcome to AI Studio」条款确认窗口，请切入原始网页查看并点击「Continue」后继续',
    maxTextLength: 160
  },
  /*
   * The intermittent attestation 403 (about two in three requests refused in the 2026-12-02 runs).
   * Rerun without a cap, 0.5 s, 1 s, 1.5 s, … apart (the user's choice). The error line reads in
   * the page's UI language: English in `persist:aistudio`, Simplified Chinese in `persist:gemini`.
   */
  failedReplyRetry: {
    errorSelector: '.model-error',
    retryTexts: ['permission denied', '权限遭拒', '權限遭拒'],
    retrySelector: 'button[name="rerun-button"], button.rerun-button',
    stepMs: 500
  },
  focus: {
    userTurnSelector: 'ms-chat-turn:has([data-turn-role="User"])',
    reasoningSelectors: ['ms-agent-activity-steps .natural-trace ms-conversation-markdown.thought-detail-text',
      'ms-thought-chunk .thought-content', 'ms-thought-chunk ms-text-chunk'],
    // 2026-12-03 thinking probe, lines 74, 78, 79 and 84: the current trace is a separate
    // Model row, and its detail Markdown mounts when the Thought header opens.
    reasoningTurnSelector: 'ms-chat-turn:has([data-turn-role="Model"]):has(ms-thought-chunk, ms-agent-activity-steps .natural-trace):not(:has(ms-prompt-chunk > ms-text-chunk))',
    aiStudioThoughtDisclosure: {
      groupSelector: 'ms-agent-activity-steps .agent-activity-steps-container.natural-trace',
      headerSelector: 'button.steps-header[aria-expanded]',
      completedStepSelector: 'button.tool-summary-row[aria-expanded]:has(.step-status-completed)',
      stepSelector: '.step-item',
      contentSelector: 'ms-conversation-markdown.thought-detail-text'
    },
    // 2026-12-03 focus probe (06-58-27), lines 118, 123, 149-172.
    runSettings: {
      panelSelector: 'ms-right-side-panel ms-run-settings.expanded',
      openSelector: 'button[aria-label="Toggle run settings panel"]',
      closeSelector: 'button[aria-label="Close run settings panel"]',
      toolsDialogSelector: '.cdk-overlay-pane xap-inline-dialog-container[role="dialog"][aria-label="Tools menu"]'
    },
    modelSettings: {
      kind: 'aistudio',
      newChatPath: '/prompts/new_chat',
      conversationPathPattern: AISTUDIO_ACCOUNT_CONVERSATION_PATH,
      triggerSelector: 'ms-model-selector button.model-selector-card',
      modelIdSelector: '[data-test-id="model-name"]',
      modelLabelSelector: '.title',
      menuSelector: '.cdk-overlay-pane mat-dialog-container:has(ms-model-carousel.in-model-selector)',
      modelOptionSelector: 'ms-model-carousel-row button.content-button[id^="model-carousel-row-"]',
      modelOptionLabelSelector: '.model-title-text',
      categorySelector: 'ms-model-carousel button[data-test-category-button]',
      closeMenuSelector: 'button[data-test-close-button][aria-label="Close panel"]',
      effort: {
        triggerSelector: 'mat-select[role="combobox"][aria-label="Thinking Level"]',
        menuSelector: '.cdk-overlay-pane [role="listbox"]',
        optionSelector: 'mat-option[role="option"]'
      }
    },
    composerModeControlSelector: 'mat-slide-toggle button[role="switch"]',
    composerModes: [
      { id: 'google-search', labels: ['Grounding with Google Search'] },
      { id: 'url-context', labels: ['URL context', 'Browse the url context'] }
    ]
  },
  theme: THEME_UNMEASURED
}

export const AISTUDIO_PLATFORM: ChatPlatform = {
  id: 'aistudio',
  label: 'AI Studio',
  homeUrl: 'https://aistudio.google.com/prompts/new_chat',
  partition: 'persist:aistudio',
  // Same Google allowlist as Gemini: the sign-in hop stays inside the embed (Firefox identity).
  allowedOriginPattern:
    /^https:\/\/([a-z0-9-]+\.)*(aistudio\.google\.com|google\.com|googleusercontent\.com|gstatic\.com)(\/|$)/i,
  cookieDomainSuffixes: ['google.com'],
  conversationIdFromPath: (pathname) => {
    const match = /^(?:\/u\/\d+)?\/prompts\/([^/?#]+)\/?$/.exec(pathname)
    if (!match) return null
    try {
      const id = decodeURIComponent(match[1])
      return id.length === 33 && isConversationId(id) ? id : null
    } catch { return null }
  },
  /*
   * Temporary chat (header "Temporary chat", user screenshots 2026-12-02): the route stays
   * `/prompts/new_chat` for the whole chat. Its id is the first turn's UUID; a saved prompt's id
   * is 33 base64url characters, so the two never collide.
   */
  ephemeralChat: {
    pathPattern: AISTUDIO_ACCOUNT_NEW_CHAT_PATH,
    markerTexts: ['Temporary chat', '临时对话', '臨時對話'],
    firstTurnSelector: 'ms-chat-turn[id^="turn-"]',
    turnIdPrefix: 'turn-'
  },
  // A temporary chat cannot be reopened; its stored URL starts a new chat instead.
  conversationUrl: (id) => EPHEMERAL_CONVERSATION_ID.test(id)
    ? 'https://aistudio.google.com/prompts/new_chat'
    : `https://aistudio.google.com/prompts/${id}`,
  // Only scan links that the site's history flyout has already rendered.
  sidebarScript: SIDEBAR_SCRIPT_BY_DEFAULT(AISTUDIO_HISTORY_LINK, '/prompts/', AISTUDIO_CONVERSATION_PATH),
  unresolvableHosts: [],
  page: AISTUDIO_PAGE
}

export const CHAT_PLATFORMS: ChatPlatform[] = [
  CHATGPT_PLATFORM,
  DEEPSEEK_PLATFORM,
  GEMINI_PLATFORM,
  CLAUDE_PLATFORM,
  AISTUDIO_PLATFORM
]

/**
 * The platform a new session starts on when settings name none (or name one that no longer exists).
 *
 * A session is created for a PURPOSE (this machine, or a host over SSH); which model it talks
 * to is a choice made inside the chat and can change later. So creation reads the default from
 * settings and no call site passes a platform id — a "default" that every caller overrode anyway
 * would only be a way to create the wrong site's session by forgetting to pass one.
 */
export const DEFAULT_PLATFORM_ID: ChatPlatform['id'] = CHATGPT_PLATFORM.id

export function platformById(id: string): ChatPlatform | null {
  return CHAT_PLATFORMS.find((platform) => platform.id === id) ?? null
}

const AUTH_PATH_PATTERN = /^\/(log[-_]?in|log[-_]?out|sign[-_]?in|sign[-_]?up|register|auth|oauth|sso|magic-link)(\/|$)/i
const AUTH_HOST_PREFIX_PATTERN = /^(?:auth|auth0|login|signin|sign-in|sso|accounts)\./i
const KNOWN_AUTH_HOSTS = new Set([
  'auth.openai.com',
  'auth0.openai.com',
  'accounts.google.com',
  'accounts.youtube.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'open.weixin.qq.com'
])

export interface PageAuthDetection {
  kind: 'login-required' | 'off-origin'
  host: string
  path: string
}

/** True when a URL pathname is a sign-in / sign-out / auth route (including hyphen & underscore forms such as `/sign_in` and `/log-in`). */
export function isAuthPagePath(pathname: string): boolean {
  return AUTH_PATH_PATTERN.test(pathname)
}

/**
 * Classifies whether a loaded page URL is sitting on a login/auth route (same-origin such as
 * `chat.deepseek.com/sign_in`, `claude.ai/login`, or off-origin such as `auth.openai.com/log-in`,
 * `accounts.google.com/...`) or on an unexpected third-party host.
 */
export function classifyPageAuthUrl(rawUrl: string, homeUrl: string): PageAuthDetection | null {
  if (!rawUrl || rawUrl === 'about:blank') return null
  let url: URL
  let home: URL
  try {
    url = new URL(rawUrl)
    home = new URL(homeUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (/[?&]reauth=/.test(url.search)) {
    return { kind: 'login-required', host: url.hostname, path: url.pathname }
  }
  if (url.origin === home.origin) {
    return isAuthPagePath(url.pathname)
      ? { kind: 'login-required', host: url.hostname, path: url.pathname }
      : null
  }
  const host = url.hostname.toLowerCase()
  if (KNOWN_AUTH_HOSTS.has(host) || AUTH_HOST_PREFIX_PATTERN.test(host) || isAuthPagePath(url.pathname)) {
    return { kind: 'login-required', host: url.hostname, path: url.pathname }
  }
  return { kind: 'off-origin', host: url.hostname, path: url.pathname }
}

/**
 * The prompt describes the machine the terminal drives, so it is per-SESSION, not
 * per-platform — but the two sites' prompts differ in one respect worth stating: the
 * command protocol is the same, because the app is what parses it.
 */
export type PromptDialect = EnvironmentKind
