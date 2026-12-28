import { randomUUID } from 'node:crypto'
import type { FocusTurn, FocusSegment, FocusPageSnapshot, FocusPart, FocusDelivery, FocusAttachmentInfo, FocusToolCall, FocusToolKind, FocusToolObserver, FocusToolUpdate } from '../shared/focus-chat'
import type { GeminiFocusProgressReply } from '../shared/focus-chat'
import type { CommandRecoveryState, ExecutionRecord, InterceptorPageEvent } from '../shared/types'
import type { FocusSkillReference } from '../shared/focus-skills'
import { cleanFocusAnswer, cleanFocusUserText, focusReplyParts, isProjectRuleReceipt, geminiProgressPart, mergeSettledFocusParts, settleFocusParts, standaloneReviewReportMarkdown, supportsFocusView, validFocusToolCall } from '../shared/focus-chat'

interface FocusStore {
  listFocusTurns(sessionId: string, platformId: string, conversationId: string): FocusTurn[]
  saveFocusTurn(sessionId: string, platformId: string, conversationId: string, turn: FocusTurn): void
}
interface Entry {
  conversationId: string | null
  turns: FocusTurn[]
  current: string | null
  cycle: number
  dirty: Set<string>
  revision: number
  lastSave: number
  /** The newest turn that was still working when this entry was restored, until the task shows it is alive. */
  resumable: string | null
}
export interface DotReplyRecovery {
  conversationId: string
  messageId: string
  includeAnchor?: boolean
  fileResult?: string
}
function isGeneratedImageAnswer(answer: string): boolean {
  if (answer.trim() === '图片已生成，可在原始网页查看。') return true
  for (const match of answer.matchAll(/<!--focus-layout (\{[^\n]*\}) -->\n(?:>[^\n]*(?:\n|$))*/g)) {
    try {
      const data = JSON.parse(match[1]) as { version?: unknown; kind?: unknown; sourceMessageId?: unknown }
      if (data?.version === 1 && data.kind === 'gallery' && typeof data.sourceMessageId === 'string' &&
        /^image-turn:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(data.sourceMessageId)) return true
    } catch { /* Ignore malformed layout comments. */ }
  }
  return false
}

export class FocusChat {
  private readonly entries = new Map<string, Entry>()
  private revision = 0
  constructor(private readonly sessionId: string, private readonly store: FocusStore) {}
  context(platformId: string, conversationId: string | null): Entry {
    let entry = this.entries.get(platformId)
    if (entry && entry.conversationId === conversationId) return entry
    if (entry) this.persist(platformId, entry, true)
    if (entry && entry.conversationId === null && conversationId && entry.current) {
      entry.conversationId = conversationId
      this.changed(entry, ...entry.turns)
    } else {
      const turns = conversationId ? this.store.listFocusTurns(this.sessionId, platformId, conversationId) : []
      // Restored work is history. Never claim a previous process is still working.
      const last = turns.at(-1)
      const resumable = last && ['working', 'blocked'].includes(last.status) ? last.id : null
      for (const turn of turns) {
        if (turn.status === 'working') turn.status = 'stopped'
        if (turn.toolCalls) turn.toolCalls = (Array.isArray(turn.toolCalls) ? turn.toolCalls.filter(validFocusToolCall) : []).map(call => ({ ...call,
          status: call.status === 'running' ? 'unknown' : call.status,
          delivery: call.delivery === 'pending' ? 'blocked' : call.delivery,
          result: call.status === 'running' ? '上次调用已中断，执行结果尚未确认；请核对实际状态。' : call.result }))
        if (turn.commandRecovery && ['pending', 'sent'].includes(turn.commandRecovery.status)) {
          turn.commandRecovery = { ...turn.commandRecovery, status: 'blocked', message: '之前的指令格式恢复已中断，请在原始视图核对后继续。' }
        }
      }
      entry = { conversationId, turns, current: null, cycle: 0, dirty: new Set(), revision: ++this.revision, lastSave: 0, resumable }
    }
    this.entries.set(platformId, entry)
    return entry
  }
  begin(platformId: string, conversationId: string | null, text: string, files: FocusAttachmentInfo[] = [],
    userSkills: FocusSkillReference[] = [], reviewCommandScope?: true): string | undefined {
    if (!supportsFocusView(platformId)) return undefined
    const entry = this.context(platformId, conversationId)
    this.stop(platformId)
    const turn: FocusTurn = { id: randomUUID(), userMessageId: null, userText: cleanFocusUserText(text), createdAt: Date.now(),
      userAttachments: files, userSkills: [...userSkills],
      ...(reviewCommandScope ? { reviewCommandScope } : {}),
      updatedAt: Date.now(), status: 'working', segments: [], executionIds: [], executionCycles: {}, deliveries: {} }
    entry.turns.push(turn)
    entry.current = turn.id
    entry.resumable = null
    entry.cycle = 0
    this.changed(entry, turn)
    this.persist(platformId, entry, true)
    if (entry.turns.length > 80) entry.turns = entry.turns.filter((item, index) =>
      index >= entry.turns.length - 80 || entry.dirty.has(item.id))
    return turn.id
  }
  linkUser(platformId: string, turnId: string | undefined, messageId: string | null): void {
    const entry = this.entries.get(platformId)
    const turn = entry?.turns.find(item => item.id === turnId)
    if (!entry || !turn || !messageId) return
    turn.userMessageId = messageId
    this.changed(entry, turn)
    this.persist(platformId, entry, true)
  }
  ownsTurn(platformId: string, turnId: string): boolean {
    return this.entries.get(platformId)?.turns.some(turn => turn.id === turnId && !turn.supersededBy) === true
  }
  /** Called only by the page's confirmed edit acknowledgement, never optimistically. */
  revise(platformId: string, conversationId: string, text: string, turnIds: string[], messageIds: string[], userSkills: FocusSkillReference[] = []): string | undefined {
    const hidden = this.hiddenMessageIds(platformId, conversationId)
    const id = this.begin(platformId, conversationId, text, [], userSkills)
    const entry = this.entries.get(platformId)
    if (!id || !entry) return undefined
    const replaced = new Set(turnIds)
    for (const turn of entry.turns) if (replaced.has(turn.id)) {
      turn.supersededBy = id
      this.changed(entry, turn)
    }
    const replacement = entry.turns.find(turn => turn.id === id)!
    replacement.hiddenMessageIds = [...new Set([...hidden, ...messageIds])]
    this.changed(entry, replacement)
    this.persist(platformId, entry, true)
    return id
  }
  hiddenMessageIds(platformId: string, conversationId: string | null): string[] {
    return [...new Set(this.context(platformId, conversationId).turns.flatMap(turn => turn.hiddenMessageIds ?? []))]
  }
  supersededExecutionIds(platformId: string, conversationId: string | null): Set<string> {
    return new Set(this.context(platformId, conversationId).turns.filter(turn => turn.supersededBy).flatMap(turn => turn.executionIds))
  }
  parseFailed(platformId: string, failure?: InterceptorPageEvent): void {
    const current = failure?.live === true ? this.live(platformId) : this.current(platformId)
    if (!current || current.turn.status === 'stopped') return
    current.turn.notice = 'parse-failed'
    current.turn.status = 'blocked'
    if (failure?.messageId) {
      const failures = current.turn.parseFailures ??= []
      if (!failures.some(item => item.messageId === failure.messageId)) failures.push({
        messageId: failure.messageId, text: (failure.text ?? '').slice(0, 20000),
        code: failure.parseErrorCode ?? 'invalid-json', createdAt: Date.now(), cycle: current.entry.cycle
      })
      current.turn.parseFailures = failures.slice(-10)
    }
    this.changed(current.entry, current.turn)
    this.persist(platformId, current.entry, true)
  }
  commandRecovery(platformId: string, recovery: CommandRecoveryState): void {
    const current = this.current(platformId)
    if (!current || current.turn.status === 'stopped') return
    current.turn.commandRecovery = { ...recovery }
    current.turn.notice = 'parse-failed'
    current.turn.status = recovery.status === 'pending' || recovery.status === 'sent' ? 'working' : 'blocked'
    this.changed(current.entry, current.turn)
    this.persist(platformId, current.entry, true)
  }
  private current(platformId: string): { entry: Entry; turn: FocusTurn } | null {
    const entry = this.entries.get(platformId)
    const turn = entry?.turns.find(item => item.id === entry.current)
    return entry && turn ? { entry, turn } : null
  }
  /**
   * The current turn, or the restored one the task has just shown is still running.
   *
   * An app restart restores a working turn as stopped and forgets it as current, while the
   * page's task carries on (a 继续生成, the next command, a result sent back). Without this
   * every later event is dropped and the turn reads 已停止 while the loop is visibly running.
   * Only live task events call it, and only the newest turn qualifies; a turn the user ended
   * keeps `current` and stays stopped.
   */
  private live(platformId: string): { entry: Entry; turn: FocusTurn } | null {
    const current = this.current(platformId)
    if (current) return current
    const entry = this.entries.get(platformId)
    const turn = entry?.turns.at(-1)
    if (!entry || !turn || turn.id !== entry.resumable) return null
    entry.current = turn.id
    entry.resumable = null
    entry.cycle = Math.max(-1, ...turn.segments.map(segment => segment.cycle)) + 1
    turn.status = 'working'
    return { entry, turn }
  }
  private segment(entry: Entry, turn: FocusTurn): FocusSegment {
    let segment = turn.segments.find(item => item.cycle === entry.cycle)
    if (!segment) {
      segment = { cycle: entry.cycle, sourceMessageId: null, parts: [], answer: '', settled: false }
      turn.segments.push(segment)
    }
    return segment
  }
  token(platformId: string): string {
    const current = this.current(platformId)
    return current ? JSON.stringify([current.entry.conversationId, current.turn.id, current.entry.cycle]) : ''
  }
  currentTurnId(platformId: string): string | undefined {
    return this.current(platformId)?.turn.id
  }
  /** Statistics may observe a resumed turn, but must never load/reopen a task or cross conversations. */
  contextUsageTurnId(platformId: string, conversationId: string | null): string | undefined {
    const entry = this.entries.get(platformId)
    if (!entry || entry.conversationId !== conversationId && !(entry.conversationId === null && entry.current)) return undefined
    const turns = entry.turns.filter(turn => !turn.supersededBy)
    return turns.find(turn => turn.id === entry.current)?.id ?? turns.at(-1)?.id
  }
  snapshot(platformId: string, token: string, page: FocusPageSnapshot): string | undefined {
    if (token !== this.token(platformId)) return undefined
    const current = this.current(platformId)
    if (!current || !page.reply || current.turn.status === 'stopped') return undefined
    const { entry, turn } = current
    // An answer already owned by an earlier turn or earlier cycle is history the page re-rendered, never this cycle's reply.
    if (page.reply.sourceMessageId && entry.turns.some(other =>
      other.segments.some(item => (other !== turn || item.cycle !== entry.cycle) && item.sourceMessageId === page.reply!.sourceMessageId))) return undefined
    const segment = this.segment(entry, turn)
    let parts = focusReplyParts(page.reply.answer, platformId, page.reply.parts)
    if (platformId === 'gemini' && (!segment.sourceMessageId || segment.sourceMessageId === page.reply.sourceMessageId) &&
      !parts.some(part => part.progress)) {
      // The panel can briefly unmount when a response settles or the DOM redraws.
      parts = [...segment.parts.filter(part => part.progress), ...parts]
    }
    // A settled Markdown read is authoritative; a late streaming sample cannot replace it.
    if (segment.settled) {
      const settledParts = platformId === 'claude' || platformId === 'aistudio'
        ? mergeSettledFocusParts(segment.parts, parts) : parts
      if (segment.sourceMessageId === page.reply.sourceMessageId && JSON.stringify(segment.parts) !== JSON.stringify(settledParts)) {
        segment.parts = settledParts
        this.changed(entry, turn)
        this.persist(platformId, entry)
      }
      // If settle had to fall back to plain text while readReplyMarkdown was temporarily empty,
      // upgrade the settled answer once a complete non-streaming Markdown read succeeds.
      if (segment.fallback && page.generating !== 'active') {
        const upgraded = cleanFocusAnswer(page.reply.answer, platformId)
        if (upgraded.trim() && (!segment.sourceMessageId || !page.reply.sourceMessageId ||
          segment.sourceMessageId === page.reply.sourceMessageId || page.reply.sourceMessageId.startsWith('text:'))) {
          segment.sourceMessageId ||= page.reply.sourceMessageId
          segment.answer = upgraded
          segment.parts = settledParts
          delete segment.fallback
          turn.updatedAt = Date.now()
          this.changed(entry, turn)
          this.persist(platformId, entry, true)
          return segment.sourceMessageId ?? undefined
        }
      }
      return undefined
    }
    const next = { sourceMessageId: page.reply.sourceMessageId, parts, answer: cleanFocusAnswer(page.reply.answer, platformId) }
    const nextCommandProse = page.reply.commandProse === true && next.answer.trim().length > 0
    if (JSON.stringify([segment.sourceMessageId, segment.parts, segment.answer, Boolean(segment.commandProse)]) ===
      JSON.stringify([next.sourceMessageId, next.parts, next.answer, nextCommandProse])) return undefined
    Object.assign(segment, next)
    if (nextCommandProse) segment.commandProse = true
    else delete segment.commandProse
    turn.updatedAt = Date.now()
    this.changed(entry, turn)
    this.persist(platformId, entry)
    return undefined
  }

  /** Backfill completed page progress by native response ID, including after the tool advanced the cycle. */
  refreshGeminiProgress(conversationId: string, replies: GeminiFocusProgressReply[]): void {
    const entry = this.entries.get('gemini')
    if (!entry || entry.conversationId !== conversationId || replies.length === 0) return
    const byId = new Map(replies.map(reply => [reply.sourceMessageId, reply.progress]))
    let changed = false
    for (const turn of entry.turns) {
      if (turn.supersededBy) continue
      let turnChanged = false
      for (const segment of turn.segments) {
        const progress = segment.sourceMessageId && byId.get(segment.sourceMessageId)
        if (!progress) continue
        const previous = segment.parts.find(part => part.progress)
        if (JSON.stringify(previous?.progress) === JSON.stringify(progress)) continue
        const next = geminiProgressPart(progress)
        segment.parts = previous ? segment.parts.map(part => part === previous ? next : part) : [next, ...segment.parts]
        turnChanged = true
      }
      if (turnChanged) {
        this.changed(entry, turn)
        changed = true
      }
    }
    if (changed) this.persist('gemini', entry, true)
  }
  settled(platformId: string, messageId: string, text: string, options?: {
    fallback?: boolean; reviewReport?: import('../shared/focus-review').ReviewReport; appendReply?: boolean; anchorMessageId?: string
  }): boolean {
    const active = this.entries.get(platformId)
    const anchor = options?.anchorMessageId
    const anchored = anchor && active?.turns.find(turn => !turn.supersededBy &&
      turn.segments.some(segment => segment.sourceMessageId === anchor))
    const current = anchor ? (active && anchored ? { entry: active, turn: anchored } : null) : this.live(platformId)
    if (!current || (current.turn.status === 'stopped' &&
      !(options?.appendReply && anchor && current.entry.resumable === current.turn.id))) return false
    const { entry, turn } = current
    if (anchor && entry.resumable === turn.id) entry.resumable = null
    let segment: FocusSegment
    if (options?.appendReply) {
      const existing = turn.segments.find(item => item.sourceMessageId === messageId)
      const nextCycle = Math.max(entry.current === turn.id ? entry.cycle : 0,
        Math.max(-1, ...turn.segments.map(item => item.cycle)) + 1)
      segment = existing ?? { cycle: nextCycle,
        sourceMessageId: null, parts: [], answer: '', settled: false }
      if (!existing) {
        turn.segments.push(segment)
        if (entry.current === turn.id) entry.cycle = nextCycle
      }
    } else {
      segment = this.segment(entry, turn)
    }
    segment.sourceMessageId = messageId
    segment.parts = settleFocusParts(focusReplyParts(text, platformId, segment.parts))
    segment.answer = cleanFocusAnswer(text, platformId)
    segment.settled = true
    if (options?.reviewReport) segment.reviewReport = options.reviewReport
    else delete segment.reviewReport
    if (options?.fallback) segment.fallback = true
    else delete segment.fallback
    delete segment.commandProse
    delete turn.notice
    delete turn.commandRecovery
    turn.status = 'answered'
    turn.updatedAt = Date.now()
    this.changed(entry, turn)
    this.persist(platformId, entry, true)
    return true
  }
  /** Match an existing source even if Claude's disclosure or timestamp changed its text key. */
  claudeHistoryAnswerId(conversationId: string, messageId: string, text: string, statusTitle: string): string {
    if (!messageId.startsWith('text:')) return messageId
    const answer = cleanFocusAnswer(text, 'claude').trim()
    if (!answer) return messageId
    const segments = this.context('claude', conversationId).turns.filter(turn => !turn.supersededBy).flatMap(turn => turn.segments)
    if (segments.some(segment => segment.sourceMessageId === messageId)) return messageId
    const suffix = '\n\n' + answer
    const matches = segments.filter(segment => segment.settled && !segment.reviewReport &&
      segment.sourceMessageId?.startsWith('text:') && segment.answer.startsWith(statusTitle) &&
      segment.answer.trimEnd().endsWith(suffix))
    return matches.length === 1 ? matches[0].sourceMessageId! : messageId
  }

  /**
   * Re-read text for an answer already saved in a turn — the page re-rendered its history and
   * the Markdown conversion has since improved (a ChatGPT chart saved as spelled-out SVG text
   * before charts were understood). Only a settled prose answer is replaced; a command
   * segment's empty answer stays empty, and nothing else about the turn changes.
   */
  refreshAnswer(platformId: string, conversationId: string, messageId: string, text: string, options?: { commandProse?: boolean }): void {
    const entry = this.context(platformId, conversationId)
    const answer = cleanFocusAnswer(text, platformId)
    if (!answer.trim()) return
    let changed = false
    for (const turn of entry.turns) {
      for (const segment of turn.segments) {
        if (segment.sourceMessageId !== messageId || !segment.settled || segment.reviewReport || isProjectRuleReceipt(turn, segment)) continue
        const isCommandSegment = turn.executionIds.includes(messageId)
        if (options?.commandProse && !isCommandSegment) continue
        const fillCommandProse = options?.commandProse === true && isCommandSegment
        const fillEmpty = !segment.answer && turn.status === 'answered' &&
          !isCommandSegment &&
          !turn.toolCalls?.some(call => call.sourceMessageId === messageId) &&
          !turn.parseFailures?.some(failure => failure.messageId === messageId) &&
          (isGeneratedImageAnswer(answer) || !!standaloneReviewReportMarkdown(text, platformId))
        if (!fillCommandProse && !segment.answer && !fillEmpty) continue
        const parts = focusReplyParts(text, platformId, segment.parts)
        if (segment.answer === answer && !segment.fallback &&
          (!fillCommandProse || segment.commandProse === true) &&
          JSON.stringify(segment.parts) === JSON.stringify(parts)) continue
        segment.answer = answer
        segment.parts = parts
        if (fillCommandProse) segment.commandProse = true
        delete segment.fallback
        this.changed(entry, turn)
        changed = true
      }
    }
    if (!changed) return
    this.persist(platformId, entry, true)
  }
  /** Backfill expanded thinking/search parts by source message id, including across advanced cycles. */
  refreshReasoning(platformId: string, conversationId: string | null, messageId: string, incomingParts: FocusPart[]): void {
    if (!messageId || !incomingParts.length) return
    const entry = this.context(platformId, conversationId)
    const nextParts = settleFocusParts(incomingParts)
    let changed = false
    for (const turn of entry.turns) {
      if (turn.supersededBy) continue
      for (const segment of turn.segments) {
        if (segment.sourceMessageId !== messageId) continue
        let merged = nextParts
        if (platformId === 'claude') merged = mergeSettledFocusParts(segment.parts, nextParts)
        if (platformId === 'aistudio') {
          const previous = segment.parts.filter(part => part.kind === 'reasoning')
          const incoming = nextParts.filter(part => part.kind === 'reasoning')
          const markdown = (parts: FocusPart[]): string => parts.map(part => part.text).join('\n\n').slice(0, 50_000)
          if (!incoming.length || markdown(previous) === markdown(incoming)) continue
          merged = [...incoming, ...segment.parts.filter(part => part.kind !== 'reasoning')]
        }
        if (JSON.stringify(segment.parts) === JSON.stringify(merged)) continue
        segment.parts = merged
        this.changed(entry, turn)
        changed = true
      }
    }
    if (changed) this.persist(platformId, entry, true)
  }
  command(platformId: string, messageId: string, live: boolean, appendReply = false, prose?: string): void {
    const current = live ? this.live(platformId) : null
    if (!current || current.turn.status === 'stopped') return
    const { entry, turn } = current
    if (!turn.executionIds.includes(messageId)) {
      if (appendReply && turn.segments.some(item => item.cycle === entry.cycle && item.sourceMessageId !== null)) {
        entry.cycle = Math.max(...turn.segments.map(item => item.cycle)) + 1
      }
      turn.executionIds.push(messageId)
      turn.executionCycles[messageId] = entry.cycle
      turn.deliveries[messageId] = 'pending'
    }
    // A protocol response is represented by its execution; keep verified stripped prose when present.
    const segment = (appendReply ? turn.segments.find(item => item.cycle === turn.executionCycles[messageId]) : undefined)
      ?? this.segment(entry, turn)
    segment.sourceMessageId = messageId
    const cleanedProse = prose?.trim() ? cleanFocusAnswer(prose, platformId) : ''
    if (cleanedProse.trim()) {
      segment.answer = cleanedProse
      segment.commandProse = true
    } else if (!segment.commandProse) {
      segment.answer = ''
    }
    segment.settled = true
    delete turn.notice
    delete turn.commandRecovery
    turn.status = 'working'
    turn.updatedAt = Date.now()
    this.changed(entry, turn)
    this.persist(platformId, entry, true)
  }
  rawSent(platformId: string): void {
    const current = this.live(platformId)
    if (!current || current.turn.status === 'stopped') return
    const leaving = current.turn.segments.find(item => item.cycle === current.entry.cycle)
    if (leaving && !leaving.settled) leaving.settled = true
    current.entry.cycle++
    current.turn.status = 'working'
    current.turn.updatedAt = Date.now()
    this.changed(current.entry, current.turn)
    this.persist(platformId, current.entry, true)
  }
  delivery(platformId: string, conversationId: string | undefined, messageId: string | undefined, outcome: FocusDelivery): void {
    const entry = this.entries.get(platformId)
    if (!entry || !messageId || entry.conversationId !== conversationId) return
    const turn = entry.turns.find(item => item.executionIds.includes(messageId))
    if (!turn) return
    turn.deliveries[messageId] = outcome
    turn.updatedAt = Date.now()
    this.changed(entry, turn)
    this.persist(platformId, entry, true)
  }
  /** Capture the original owner and turn; late receipts can update history without touching a new goal. */
  observeTool(platformId: string, conversationId: string, sourceMessageId: string, tool: FocusToolKind,
    info: { title: string; request: string; status?: FocusToolCall['status']; working?: boolean }, turnId?: string): FocusToolObserver | undefined {
    let entry = this.entries.get(platformId)
    if (entry?.conversationId === null && entry.current && (!turnId || entry.current === turnId)) entry = this.context(platformId, conversationId)
    if (!entry || entry.conversationId !== conversationId || !sourceMessageId || sourceMessageId.length > 512) return undefined
    const owner = entry.turns.find(item => item.toolCalls?.some(call => call.sourceMessageId === sourceMessageId && call.tool === tool))
    const turn = owner ?? (turnId ? entry.turns.find(item => item.id === turnId && !item.supersededBy) : this.live(platformId)?.turn)
    if (!turn || !owner && turn.status === 'stopped' && !turnId) return undefined
    let call = turn.toolCalls?.find(item => item.sourceMessageId === sourceMessageId && item.tool === tool)
    if (!call) {
      let cycle = turn.segments.find(segment => segment.sourceMessageId === sourceMessageId)?.cycle ??
        (turn.id === entry.current ? entry.cycle : Math.max(-1, ...turn.segments.map(segment => segment.cycle)) + 1)
      const previous = turn.segments.find(segment => segment.cycle === cycle)
      if (previous?.answer.trim() && previous.sourceMessageId !== sourceMessageId) {
        cycle = Math.max(cycle, ...turn.segments.map(segment => segment.cycle)) + 1
        if (turn.id === entry.current) entry.cycle = cycle
      }
      const now = Date.now()
      call = { id: tool + ':' + sourceMessageId, sourceMessageId, tool, title: info.title.slice(0, 100), request: info.request.slice(0, 500),
        cycle, status: info.status ?? 'running', delivery: 'pending', result: '', createdAt: now, updatedAt: now }
      turn.toolCalls ??= []
      turn.toolCalls.push(call)
      let segment = turn.segments.find(item => item.cycle === cycle)
      if (!segment) { segment = { cycle, sourceMessageId, parts: [], answer: '', settled: true }; turn.segments.push(segment) }
      segment.sourceMessageId = sourceMessageId; segment.answer = ''; segment.settled = true
      if (turn.status !== 'stopped' && info.working !== false) turn.status = 'working'
      this.changed(entry, turn)
      this.persist(platformId, entry, true)
    }
    const ownerId = turn.id
    return update => this.updateTool(platformId, conversationId, sourceMessageId, update, { turnId: ownerId, tool })
  }
  updateTool(platformId: string, conversationId: string, messageId: string, update: FocusToolUpdate,
    owner?: { turnId: string; tool: FocusToolKind }): void {
    const entry = this.entries.get(platformId)
    const matchesCall = (call: FocusToolCall): boolean => call.sourceMessageId === messageId && (!owner || call.tool === owner.tool)
    const matchesTurn = (turn: FocusTurn): boolean => (!owner || turn.id === owner.turnId) && !!turn.toolCalls?.some(matchesCall)
    const cached = entry?.conversationId === conversationId ? entry.turns.find(matchesTurn) : undefined
    // A navigation replaces Entry objects. Merge into current history, including archived branches,
    // rather than writing the observer's old snapshot over a later edit or another receipt.
    const turn = cached ?? this.store.listFocusTurns(this.sessionId, platformId, conversationId).find(matchesTurn)
    const call = turn?.toolCalls?.find(matchesCall)
    if (!turn || !call) return
    const patch: FocusToolUpdate = { ...update }
    if (call.tool === 'computer') {
      // An interrupted task snapshot can outlive its late receipt. It cannot revoke known facts.
      if (['done', 'failed', 'blocked'].includes(call.status) && (patch.status === 'unknown' || patch.status === 'running')) {
        delete patch.status
        delete patch.result
      }
      if (call.delivery === 'sent' && patch.delivery !== 'sent') delete patch.delivery
    }
    if (patch.result !== undefined) patch.result = patch.result.length > 4000 ? patch.result.slice(0, 4000) + '\n（仅保留结果摘要）' : patch.result
    if (Object.entries(patch).every(([key, value]) => call[key as keyof FocusToolCall] === value)) return
    Object.assign(call, patch, { updatedAt: Date.now() })
    turn.updatedAt = call.updatedAt
    if (cached && entry) {
      this.changed(entry, turn)
      this.persist(platformId, entry, true)
    } else this.store.saveFocusTurn(this.sessionId, platformId, conversationId, turn)
  }
  stop(platformId: string, expectedTurnId?: string): void {
    const current = this.current(platformId)
    if (!current || !['working', 'blocked'].includes(current.turn.status) || (expectedTurnId && current.turn.id !== expectedTurnId)) return
    current.turn.status = 'stopped'
    for (const segment of current.turn.segments) {
      if (!segment.settled) segment.settled = true
      if (segment.parts?.length) segment.parts = settleFocusParts(segment.parts)
    }
    for (const call of current.turn.toolCalls ?? []) {
      if (call.status === 'running') call.status = 'unknown'
      if (call.delivery === 'pending') call.delivery = 'blocked'
    }
    current.turn.updatedAt = Date.now()
    this.changed(current.entry, current.turn)
    this.persist(platformId, current.entry, true)
  }
  rerunReply(platformId: string): void {
    const current = this.current(platformId)
    if (!current || current.turn.status !== 'stopped') return
    current.turn.status = 'working'
    current.turn.updatedAt = Date.now()
    this.changed(current.entry, current.turn)
    this.persist(platformId, current.entry, true)
  }
  turns(platformId: string, conversationId: string | null): FocusTurn[] {
    const entry = this.context(platformId, conversationId)
    this.persist(platformId, entry)
    return entry.turns.filter(turn => !turn.supersededBy)
  }
  pendingDotChoiceText(conversationId: string): string | undefined {
    const entry = this.context('chatgpt', conversationId)
    const turn = entry.turns.findLast(item => !item.supersededBy)
    if (turn && (turn.id === entry.resumable || turn.id === entry.current && turn.status === 'working')) return turn.userText
  }
  dotReplyAnchor(conversationId: string, getExecution: (messageId: string) => ExecutionRecord | null): DotReplyRecovery | undefined {
    const turn = this.turns('chatgpt', conversationId).at(-1)
    const resumable = !!turn && this.entries.get('chatgpt')?.resumable === turn.id
    if (!turn || (turn.status === 'stopped' && !resumable)) return undefined
    const messageId = turn.segments.at(-1)?.sourceMessageId
    if (messageId && turn.executionIds.includes(messageId)) {
      const record = getExecution(messageId)
      if (record?.conversationId === conversationId && record.kind === 'read_files' && record.deliveryStatus === 'sent' &&
        record.output.startsWith('【read_files 结果】\n') && record.output.length <= 10_000) {
        return { conversationId, messageId, fileResult: record.output.replace(/\s+/g, ' ').trim() }
      }
    }
    // Older Dot turns may have saved the completion line as an empty answer.
    const anchor = turn.segments.findLast(segment => {
      const id = segment.sourceMessageId
      return id && segment.settled && (segment.answer || turn.status === 'answered') && !turn.executionIds.includes(id) &&
        !turn.toolCalls?.some(call => call.sourceMessageId === id)
    })
    if (anchor?.sourceMessageId) return { conversationId, messageId: anchor.sourceMessageId, includeAnchor: !anchor.answer }
  }
  flush(platformId?: string): void {
    for (const [id, entry] of this.entries) if (!platformId || platformId === id) this.persist(id, entry, true)
  }
  resetContext(platformId: string): void {
    this.flush(platformId)
    this.entries.delete(platformId)
  }
  version(platformId: string, conversationId: string | null): number {
    return this.context(platformId, conversationId).revision
  }
  private changed(entry: Entry, ...turns: FocusTurn[]): void {
    for (const turn of turns) entry.dirty.add(turn.id)
    entry.revision = ++this.revision
  }
  private persist(platformId: string, entry: Entry, force = false): void {
    if (!entry.conversationId || !entry.dirty.size || (!force && Date.now() - entry.lastSave < 1500)) return
    try {
      for (const turn of entry.turns) if (entry.dirty.has(turn.id)) {
        this.store.saveFocusTurn(this.sessionId, platformId, entry.conversationId, turn)
        entry.dirty.delete(turn.id)
      }
      entry.lastSave = Date.now()
    } catch {
      // A first-send route can arrive before the conversation row. Retry after upsert.
      // Successfully written turns stay clean; retry only the remaining turns.
    }
  }
}
