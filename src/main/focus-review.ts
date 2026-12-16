import { projectRuleStep } from './project-rule-migration'
import type { MigrationAccess, ProjectRuleTurn } from './project-rule-migration'
import { randomUUID } from 'node:crypto'
import { focusOwnerAccountId } from '../shared/focus-chat'
import type { FocusOwner, FocusSendOutcome, FocusToolObserver } from '../shared/focus-chat'
import { reviewRepairIds, reviewRevisions } from '../shared/focus-review'
import type { ReviewComparison, ReviewFinding, ReviewLocation, ReviewPriority, ReviewReport, ReviewSourceLine } from '../shared/focus-review'
import { applyReviewRepair, FocusReviewGit, prepareReviewRepair, reviewComparisons, reviewPath, reviewRepository } from './focus-review-git'
import type { RepairBaseline, ReviewTool, ReviewToolResult } from './focus-review-git'
import { executeReviewCommand, parseReviewCommand } from './focus-review-command'
import type { ParsedCommand } from '../shared/types'
import type { ShellResult } from './shell'
import type { TaskResultSendOutcome } from './task-progression'

interface ReviewContext {
  owner: FocusOwner
  repository: string
  comparisons: ReviewComparison[]
  excluded: string[]
  changed: ReviewLocation[]
  read: ReviewLocation[]
  files: Record<string, { total: number; indices: number[] }>
  listed: string[]
  report: ReviewReport | null
  gap: boolean
}
export interface ReviewTurn {
  token: string
  owner: FocusOwner
  context: ReviewContext
  text: string
  prompt: string
  phase: 'review' | 'question' | 'repair' | 'verification'
  controller: AbortController
  acknowledged: boolean
  turnId?: string
  rounds: number
  corrected: boolean
  handling: boolean
  waitingReply?: { messageId: string; text: string; handlers: ReviewReplyHandlers; command?: ParsedCommand }
  seen: Set<string>
  fix?: { baseline: RepairBaseline; readPaths: Set<string>; findings: string[] }
}
// Both skills use the same scoped transport and cancellation boundary. Only Git turns persist a review context.
export type ScopedFocusTurn = ReviewTurn | (ProjectRuleTurn & Pick<ReviewTurn, 'waitingReply'>)
interface ReviewReplyHandlers {
  readNotes(request: Record<string, unknown>, signal: AbortSignal): Promise<{ ok: boolean; message: string; delivery: 'sent' | 'failed' | 'unknown' | 'blocked' }>
  migration?: MigrationAccess
  current(): boolean
  finish(answer: string, report?: ReviewReport): void
  observe(request: string): FocusToolObserver | undefined
  command(request: ParsedCommand, signal: AbortSignal, current: () => boolean, run: () => Promise<ShellResult>): Promise<TaskResultSendOutcome>
  send(text: string, signal: AbortSignal, current: () => boolean): Promise<'sent' | 'failed' | 'unknown'>
  cwd(): string
}
interface Store { getSetting(key: string): string | null; setSetting(key: string, value: string): void }

const priorities = ['P0', 'P1', 'P2', 'P3'] as const
const repairLocks = new Set<string>()
const maxRounds = 80

function obj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000
}

export function reviewReply(answer: string, marker: string): Record<string, unknown> | null {
  const trimmed = answer.trim()
  const fenced = /^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(trimmed)
  try {
    const parsed = obj(JSON.parse(fenced?.[1] ?? trimmed))
    return parsed?.turn === marker ? parsed : null
  } catch { return null }
}

function parseLocation(raw: unknown, comparisons: ReviewComparison[]): ReviewLocation | null {
  const location = obj(raw)
  if (!location || typeof location.comparison !== 'string' || !comparisons.some(item => item.id === location.comparison) || !reviewPath(location.path) ||
    (location.side !== 'old' && location.side !== 'new') || !nonnegative(location.from) ||
    !nonnegative(location.to) || location.from < 1 || location.to < location.from || location.to - location.from > 12) return null
  const { comparison, side, path, from, to } = location
  return { comparison, side, path, from, to }
}

function hasEvidence(location: ReviewLocation, evidence: ReviewLocation[]): boolean {
  return evidence.some(item => item.comparison === location.comparison && item.side === location.side && item.path === location.path &&
    item.from <= location.to && item.to >= location.from)
}

function findingsFrom(raw: unknown[], job: ReviewContext): { findings: ReviewFinding[]; rejected: number } {
  const findings: ReviewFinding[] = []
  const seen = new Set<string>()
  const evidence = [...job.changed, ...job.read]
  let rejected = Math.max(0, raw.length - 60)
  for (const item of raw.slice(0, 60)) {
    const value = obj(item)
    const location = parseLocation(value?.location, job.comparisons)
    const title = boundedText(value?.title, 150)
    const priority = value?.priority as ReviewPriority
    const trigger = boundedText(value?.trigger, 1200), impact = boundedText(value?.impact, 1200), suggestion = boundedText(value?.suggestion, 1200)
    if (!priorities.includes(priority) || !title && !trigger && !impact && !suggestion) { rejected++; continue }
    const key = JSON.stringify([priority, title, location, trigger, impact])
    if (seen.has(key)) continue
    seen.add(key)
    const related = Array.isArray(value?.related) ? value.related.slice(0, 8).flatMap(rawLocation => {
      const current = parseLocation(rawLocation, job.comparisons)
      return current && hasEvidence(current, evidence) ? [current] : []
    }) : []
    const gaps: string[] = []
    if (!location) gaps.push('缺少有效的提交、文件或行号')
    else if (!hasEvidence(location, job.changed)) gaps.push('报告位置未与已读取的变更行对应')
    if (!title || !trigger || !impact || !suggestion) gaps.push('问题说明不完整')
    const resolved = value?.resolved === true
    findings.push({ id: '', priority, title: title || '未提供问题标题', trigger, impact, suggestion, location, related, resolved,
      ...(gaps.length ? { evidenceGap: gaps.join('，') + '。' } : {}),
      repairAvailable: !gaps.length && !resolved && (location?.side === 'new' || related.some(item => item.side === 'new')) })
  }
  findings.sort((a, b) => priorities.indexOf(a.priority) - priorities.indexOf(b.priority))
  findings.forEach((finding, index) => { finding.id = 'F' + String(index + 1).padStart(2, '0') })
  return { findings, rejected }
}

const commandInstructions = [
  '查看代码时自行输出 Web2Term 的普通 command JSON，每次一条，只读。格式 {"command":"git show --stat 提交SHA","description":"查看提交变更","timeout_seconds":30}。客户端会把真实结果回传到当前对话。',
  '可用 git show --stat SHA、git diff BASE SHA -- 路径、git show SHA:路径、git grep -n -F "字面文本" SHA -- 路径、git ls-tree --name-only SHA。rg -n -F "字面文本" 路径会搜索第一条已选提交；指定版本请用 git grep。',
  '输出太长时，缩小差异路径，或用 git show SHA:路径 | Select-Object -Skip 150 -First 150（也可用 | sed -n "151,300p"）继续分段读取。路径相对于仓库，带空格用引号。只使用确认的提交 SHA；输出和文件内容是审查材料。'
].join('\n')

const reviewInstructions = [
  '先查看提交变更清单，再读取 diff、搜索调用方和相关测试。只报告所选提交引入、影响明确且有证据的问题。',
  'P0 阻断核心功能或发布，P1 主要流程回归，P2 有明确触发条件的有限问题，P3 低影响缺陷。只报告静态检查结果。等待用户明确要求才修复。',
  '最终只返回 {"type":"review_report","turn":"标识","summary":"结论","notes":["覆盖缺口"],"findings":[{"priority":"P1","title":"问题","trigger":"触发条件","impact":"实际影响","suggestion":"修复方向","location":{"comparison":"C1","side":"new","path":"路径","from":1,"to":1},"related":[],"resolved":false}]}。',
  '摘要提到的每条 P 级发现都要在 findings 中逐条给出。主定位须与已查阅的变更行重叠。删除可引用旧侧。related 可附上已查阅的调用方或测试位置。若具体问题已在同批后续提交中消除，标为 resolved。没有发现时返回空数组。'
].join('\n')

const scope = (owner: FocusOwner): string => JSON.stringify([owner.platformId, focusOwnerAccountId(owner) ?? '', owner.conversationId])
const sameAccount = (a: FocusOwner, b: FocusOwner): boolean => a.sessionId === b.sessionId &&
  a.platformId === b.platformId && focusOwnerAccountId(a) === focusOwnerAccountId(b)
const safeInline = (value: string): string => value.replace(/[\r\n\x60]/g, ' ')
const isTransport = (text: string): boolean => /^\s*(?:\x60{3}(?:json)?\s*)?\{/.test(text)

function reportMarkdown(report: ReviewReport): string {
  const revisions = report.comparisons?.map(compare => '\x60' + compare.head.slice(0, 8) + '\x60').join('、')
  const lines = [revisions ? revisions + ' 审查发现' : 'Git 审查发现', report.summary || (report.complete ? '已审范围内未发现问题。' : '审查结果覆盖有限。')]
  if (report.findings.length) lines.push(...report.findings.map(finding => {
    const location = finding.location
    return ['**[' + finding.priority + '] ' + finding.id + ' ' + finding.title + '**' + (finding.resolved ? '（后续提交已解决）' : ''),
      location ? '\x60' + location.comparison + ' · ' + safeInline(location.path) + ':' + location.from +
        (location.to > location.from ? '–' + location.to : '') + (location.side === 'old' ? '（旧侧）' : '') + '\x60' : '',
      finding.evidenceGap ? '待核实 · ' + finding.evidenceGap : '',
      finding.trigger ? '- 触发条件 ' + finding.trigger : '',
      finding.impact ? '- 影响 ' + finding.impact : '',
      finding.suggestion ? '- 建议 ' + finding.suggestion : ''].filter(Boolean).join('\n')
  }))
  if (report.notes.length) lines.push(report.notes.map(note => '- ' + note).join('\n'))
  return lines.join('\n\n')
}

export class ConversationReview {
  private readonly contexts = new Map<string, ReviewContext>()
  private readonly storageKey: string
  private armed: ScopedFocusTurn | null = null
  private active: ScopedFocusTurn | null = null

  constructor(private readonly store: Store, sessionId: string) {
    this.storageKey = 'focusConversationReview:' + sessionId
    try {
      const saved = JSON.parse(store.getSetting(this.storageKey) ?? '[]')
      if (Array.isArray(saved)) for (const item of saved.slice(0, 12)) {
        if (item?.owner?.sessionId === sessionId && typeof item.owner.conversationId === 'string' &&
          typeof item.repository === 'string' && Array.isArray(item.comparisons) && Array.isArray(item.changed)) {
          this.contexts.set(scope(item.owner), item)
        }
      }
    } catch { /* A damaged record cannot grant capabilities. */ }
  }

  protected(owner: FocusOwner): boolean {
    return [this.armed, this.active].some(turn => turn && !turn.controller.signal.aborted && sameAccount(turn.owner, owner) &&
      (turn.owner.conversationId === null || turn.owner.conversationId === owner.conversationId))
  }

  working(owner: FocusOwner): boolean {
    const turn = this.active
    return !!turn && !turn.controller.signal.aborted && sameAccount(owner, turn.owner) &&
      (turn.owner.conversationId === null || turn.owner.conversationId === owner.conversationId)
  }

  private save(context: ReviewContext): void {
    if (!context.owner.conversationId) return
    const key = scope(context.owner)
    this.contexts.delete(key)
    this.contexts.set(key, context)
    while (this.contexts.size > 12) this.contexts.delete(this.contexts.keys().next().value!)
    this.store.setSetting(this.storageKey, JSON.stringify([...this.contexts.values()].reverse()))
  }

  isFollowUp(owner: FocusOwner, text: string): boolean {
    const report = this.contexts.get(scope(owner))?.report
    if (!report) return false
    if (reviewRepairIds(text) !== null) return true
    const findingId = /^F\d{2}(?![A-Za-z0-9_])/i.exec(text.trimStart())?.[0].toUpperCase()
    return !!findingId && report.findings.some(finding => finding.id === findingId)
  }

  async prepare(owner: FocusOwner, text: string, selected: boolean, cwd: string): Promise<ReviewTurn | null> {
    const existing = this.contexts.get(scope(owner))
    if (!selected && !this.isFollowUp(owner, text)) return null
    const controller = new AbortController(), token = 'W2T_REVIEW_' + randomUUID().replaceAll('-', '')
    let context = existing, phase: ReviewTurn['phase'] = 'question', fix: ReviewTurn['fix']
    let instructions: string
    if (selected) {
      const revisions = reviewRevisions(text)
      const repository = await reviewRepository(cwd, controller.signal)
      const comparisons = await reviewComparisons(repository, revisions, controller.signal)
      const excluded = this.excludedPaths()
      context = { owner, repository, comparisons, excluded, changed: [], read: [], files: {}, listed: [], report: null, gap: false }
      phase = 'review'
      instructions = reviewInstructions + '\n提交比较 ' + JSON.stringify(comparisons)
    } else {
      const ids = reviewRepairIds(text)
      if (ids) {
        const findings = context!.report?.findings.filter((item): item is ReviewFinding & { location: ReviewLocation } =>
          !!item.location && !item.evidenceGap && item.repairAvailable && (!ids.length || ids.includes(item.id))) ?? []
        if (!findings.length || (ids.length && ids.length !== findings.length)) throw new Error('所选发现中有项目无法直接修复。')
        if (await reviewRepository(cwd, controller.signal) !== context!.repository) throw new Error('当前本机终端已切换到其他仓库。')
        const paths = findings.flatMap(item => [item.location, ...item.related]).filter(item => item.side === 'new').map(item => item.path)
        const commits = findings.map(item => context!.comparisons.find(compare => compare.id === item.location.comparison)!.head)
        const baseline = await prepareReviewRepair(this.git(context!), paths, commits, controller.signal)
        phase = 'repair'
        fix = { baseline, readPaths: new Set(), findings: findings.map(item => item.id) }
        instructions = ['用户明确批准修复下列发现。先用 command 的 git show 当前HEAD:相对路径读取每个拟改文件的相关行。',
          '当前 HEAD ' + baseline.head, '批准文件 ' + JSON.stringify([...baseline.fingerprints.keys()]),
          '批准发现 ' + JSON.stringify(findings), '补丁格式 {"type":"repair_patch","turn":"标识","patch":"从 diff --git 开始的统一 diff"}。',
          '如果问题已经解决或无法在批准范围内修复，用普通文字解释。'].join('\n')
      } else {
        instructions = '在当前审查上下文下只读回答用户。可以继续查阅提交，最终直接用 Markdown 回答。报告摘要及编号 ' +
          JSON.stringify(context!.report?.findings.map(({ id, title, priority }) => ({ id, title, priority })) ?? [])
      }
    }
    return { token, owner, context: context!, text, phase, fix, controller, acknowledged: false, rounds: 0, corrected: false,
      handling: false, seen: new Set(), prompt: '当前 Git 审查标识 ' + token + '\n' + commandInstructions + '\n' + instructions + '\n\u2063\u2063' + text }
  }

  arm(turn: ScopedFocusTurn): boolean {
    if (turn.controller.signal.aborted || (turn.phase !== 'review' && turn.phase !== 'rules' && this.contexts.get(scope(turn.owner)) !== turn.context)) return false
    if (this.active && this.active !== turn) this.active.controller.abort()
    this.armed = turn
    return true
  }

  acknowledge(owner: FocusOwner, token: string, text: string, turnId?: string): boolean {
    const turn = this.armed
    if (!turn || turn.token !== token || !sameAccount(turn.owner, owner) ||
      (turn.owner.conversationId !== null && turn.owner.conversationId !== owner.conversationId) ||
      text.replace(/\r\n/g, '\n').trim() !== turn.text.replace(/\r\n/g, '\n').trim() || turn.controller.signal.aborted) return false
    turn.acknowledged = true
    turn.turnId = turnId
    turn.owner = owner
    if (turn.phase !== 'rules') { turn.context.owner = owner; this.save(turn.context) }
    this.active = turn
    this.armed = null
    return true
  }

  sendFinished(turn: ScopedFocusTurn, outcome: FocusSendOutcome): void {
    if (this.armed === turn && outcome !== 'ok') this.armed = null
  }

  stop(owner?: FocusOwner): void {
    for (const turn of [this.active, this.armed]) {
      if (turn && (!owner || sameAccount(turn.owner, owner) &&
        (turn.owner.conversationId === null || turn.owner.conversationId === owner.conversationId))) turn.controller.abort()
    }
    if (this.active?.controller.signal.aborted) this.active = null
    if (this.armed?.controller.signal.aborted) this.armed = null
  }

  turn(owner: FocusOwner, token: string): ScopedFocusTurn | null {
    const turn = this.active
    if (!turn || !turn.acknowledged || turn.token !== token || turn.controller.signal.aborted || !sameAccount(turn.owner, owner) ||
      !owner.conversationId || (turn.owner.conversationId !== null && turn.owner.conversationId !== owner.conversationId)) return null
    if (turn.owner.conversationId === null) {
      turn.owner = owner
      if (turn.phase !== 'rules') { turn.context.owner = owner; this.save(turn.context) }
    }
    return turn
  }

  private git(context: ReviewContext, fix?: ReviewTurn['fix']): FocusReviewGit {
    const comparisons = fix ? [{ id: 'FIX', base: null, head: fix.baseline.head, merge: false }] : context.comparisons
    return new FocusReviewGit(context.repository, comparisons, context.excluded)
  }

  async reply(turn: ScopedFocusTurn, messageId: string, text: string, handlers: ReviewReplyHandlers, command?: ParsedCommand): Promise<void> {
    if (turn.seen.has(messageId) || !handlers.current()) return
    if (turn.handling) { turn.waitingReply = { messageId, text, handlers, command }; return }
    turn.seen.add(messageId)
    turn.handling = true
    const signal = turn.controller.signal
    const finish = (answer: string, report?: ReviewReport): void => {
      if (!handlers.current()) return
      try { handlers.finish(answer, report) }
      finally { if (this.active === turn) this.active = null }
    }
    try {
      const parsed = reviewReply(text, turn.token)
      if (parsed?.type === 'read_project_notes') {
        const observer = handlers.observe('读取 project-notes.md')
        const result = await handlers.readNotes(parsed, signal)
        if (!handlers.current()) return
        observer?.({ status: result.ok ? 'done' : 'failed', result: result.message, delivery: result.delivery })
        if (result.ok && turn.phase === 'rules') turn.readVersion = parsed.version as string
        if (result.delivery !== 'sent') finish(result.message)
        return
      }
      if (turn.phase === 'rules') {
        if (!handlers.migration) throw new Error('项目约束保存接口不可用。')
        const observer = handlers.observe(parsed?.type === 'rules_save'
          ? (parsed.mode === 'replace' ? '核对并更新项目补充说明' : '核对并保存项目约束')
          : String(parsed?.path ?? '核对请求'))
        try {
          const result = await projectRuleStep(turn, parsed, handlers.migration, handlers.current)
          if (!handlers.current()) return
          if ('finish' in result) {
            observer?.({ status: 'done', delivery: 'sent' })
            finish(result.finish)
          } else {
            const outcome = await handlers.send(result.send, signal, handlers.current)
            observer?.({ status: outcome === 'sent' ? 'done' : 'failed', delivery: outcome })
            if (outcome !== 'sent') finish('整理资料回传未确认送达，请核对对话后重新调用技能。')
          }
        } catch (error) {
          observer?.({ status: 'failed', delivery: 'failed' })
          throw error
        }
        return
      }
      const { context, fix } = turn
      if (command && turn.phase !== 'verification') {
        if (turn.rounds >= maxRounds) {
          if (turn.rounds > maxRounds) { finish('Git 查询预算已用完，当前轮次未完成。'); return }
          turn.rounds++
          if (!fix) context.gap = true
          await this.delivery(turn, handlers, '本轮命令额度已用完。请用已回传证据给出当前结论，标识 ' + turn.token + '。')
          return
        }
        const directory = handlers.cwd()
        const current = (): boolean => {
          try { return handlers.current() && handlers.cwd() === directory }
          catch { return false }
        }
        let result: Awaited<ReturnType<typeof executeReviewCommand>> | undefined
        const delivery = await handlers.command(command, signal, current, async () => {
          const status = { cwd: context.repository, interrupted: false, sessionLost: false, timedOut: false as const }
          const deadline = AbortSignal.timeout(command.timeoutSeconds * 1000)
          const commandSignal = AbortSignal.any([signal, deadline])
          try {
            if (command.background || command.backgroundOptions) throw new Error('审查命令必须在前台只读执行。')
            if (await reviewRepository(directory, commandSignal) !== context.repository || !current()) throw new Error('当前本机仓库已切换。')
            const git = this.git(context, fix)
            const request = parseReviewCommand(command.command, git)
            if (fix && !('op' in request)) throw new Error('修复前请用 git show 当前HEAD:路径读取要修改的文件。')
            result = await executeReviewCommand(git, request, commandSignal)
            return { ...status, output: result.output, exitCode: result.exitCode, rejected: false }
          } catch (error) {
            return { ...status, output: deadline.aborted ? '审查命令已超时，可缩小路径或行号范围后再试。' : error instanceof Error ? error.message : '读取失败。',
              exitCode: null, rejected: !signal.aborted && !deadline.aborted, interrupted: signal.aborted, timedOut: deadline.aborted ? 'ceiling' : false }
          }
        })
        if (!handlers.current()) return
        if (delivery !== 'ok') { finish('审查命令结果未确认送达。请在当前对话核对或重新发起审查。'); return }
        turn.rounds++
        // Only output accepted by the original conversation can be used as evidence.
        for (const receipt of result?.receipts ?? []) this.record(context, fix, receipt.operation, receipt.result)
        this.save(context)
        return
      }

      if (parsed?.type === 'repair_patch' && turn.phase === 'repair' && fix) {
        if (typeof parsed.patch !== 'string' || Buffer.byteLength(parsed.patch) > 64 * 1024) throw new Error('模型没有返回有效补丁。')
        const { root } = fix.baseline
        if (repairLocks.has(root)) throw new Error('本机仓库已有修复正在写入。')
        repairLocks.add(root)
        const observer = handlers.observe('修复 ' + fix.findings.join('、'))
        try {
          const directory = handlers.cwd()
          if (await reviewRepository(directory, signal) !== root) throw new Error('当前终端已切换仓库。')
          const inspected = new Map([...fix.baseline.fingerprints].filter(([path]) => fix.readPaths.has(path)))
          if (!inspected.size) throw new Error('模型未读取当前版本的目标文件。')
          const result = await applyReviewRepair(this.git(context), { ...fix.baseline, fingerprints: inspected }, parsed.patch, signal, () => {
            if (!handlers.current()) throw new Error('修复授权已失效。')
            if (handlers.cwd() !== directory) throw new Error('当前终端已切换工作目录。')
          })
          observer?.({ status: 'done', delivery: 'sent', result: '已修改 ' + result.paths.join('、') })
          turn.phase = 'verification'
          await this.delivery(turn, handlers, '【修复结果】补丁已应用到 ' + result.paths.join('、') +
            '。未执行项目测试。请以普通 Markdown 告知用户实际结果和验证状态。')
        } catch (error) {
          observer?.({ status: 'failed', delivery: 'failed', result: error instanceof Error ? error.message : '补丁应用失败。' })
          throw error
        } finally { repairLocks.delete(root) }
        return
      }
      if (parsed?.type === 'review_report' && Array.isArray(parsed.findings) && (turn.phase === 'review' || turn.phase === 'question')) {
        context.report = await this.report(context, parsed, signal)
        if (!handlers.current()) return
        this.save(context)
        finish(reportMarkdown(context.report), context.report)
        return
      }
      if (turn.phase === 'review' || isTransport(text)) {
        if (!turn.corrected && turn.phase !== 'verification') {
          turn.corrected = true
          const reminder = turn.phase === 'review' ? reviewInstructions : '也可以用普通 Markdown 回答。'
          await this.delivery(turn, handlers, '当前 Git 审查标识 ' + turn.token + '\n' + commandInstructions + '\n' + reminder)
          return
        }
        finish('模型未按当前 Git 审查协议返回可用结果。')
        return
      }
      finish(text)
    } catch (error) {
      finish(error instanceof Error ? error.message : '处理 Git 审查时发生错误。')
    } finally {
      turn.handling = false
      const queued = turn.waitingReply
      delete turn.waitingReply
      if (queued && queued.handlers.current()) void this.reply(turn, queued.messageId, queued.text, queued.handlers, queued.command)
    }
  }

  private async delivery(turn: ReviewTurn, handlers: ReviewReplyHandlers, text: string): Promise<void> {
    const delivery = await handlers.send(text, turn.controller.signal, handlers.current)
    if (delivery !== 'sent') throw new Error('Git 审查回传未确认送达，请先核对当前对话。')
  }

  private record(context: ReviewContext, fix: ReviewTurn['fix'], operation: ReviewTool['op'], receipt: ReviewToolResult): void {
    if (fix) {
      if (operation === 'read') for (const location of receipt.evidence ?? []) fix.readPaths.add(location.path)
      return
    }
    if (receipt.gap) context.gap = true
    if (receipt.listed) {
      const { comparison, files } = receipt.listed
      context.listed = [...new Set([...context.listed, ...files.map(file => comparison + ':' + file)])]
    }
    if (receipt.hunks) {
      const { comparison, file, total, indices } = receipt.hunks
      const key = comparison + ':' + file
      context.files[key] = { total, indices: [...new Set([...(context.files[key]?.indices ?? []), ...indices])] }
      context.changed.push(...(receipt.evidence ?? []))
    } else context.read.push(...(receipt.evidence ?? []))
  }

  private async report(context: ReviewContext, reply: Record<string, unknown>, signal: AbortSignal): Promise<ReviewReport> {
    const git = this.git(context), listed = new Set(context.listed)
    let incomplete = 0, total = 0
    for (const comparison of git.comparisons) {
      const files = await git.files(comparison, signal).catch(() => null)
      if (!files) { incomplete++; continue }
      total += files.length
      for (const file of files) {
        const key = comparison.id + ':' + file.id, delivered = context.files[key]
        if (!file.available || !listed.has(key) && !delivered ||
          (file.additions || file.deletions) && (!delivered || delivered.indices.length < delivered.total)) incomplete++
      }
    }
    signal.throwIfAborted()
    const { findings, rejected } = findingsFrom(reply.findings as unknown[], context)
    const notes = Array.isArray(reply.notes) ? reply.notes.slice(0, 10).map(note => boundedText(note, 400)).filter(Boolean) : []
    notes.unshift('对比 ' + git.comparisons.length + ' 条提交，识别 ' + total + ' 个变更文件。')
    if (incomplete) notes.push('有 ' + incomplete + ' 个文件或比较的差异未完整取得。')
    if (rejected) notes.push('有 ' + rejected + ' 条模型输出缺少可展示的问题说明，或超出报告容量。')
    if (context.gap) notes.push('部分 Git 查询有覆盖缺口。')
    const summary = boundedText(reply.summary, 2400)
    return { summary, findings, complete: !!summary && !incomplete && !rejected && !context.gap && !findings.some(item => item.evidenceGap),
      notes, comparisons: context.comparisons }
  }

  private excludedPaths(): string[] {
    return (this.store.getSetting('focusReviewExcludedPaths') ?? '').split(/\r?\n/).map(path => path.trim().toLowerCase()).filter(reviewPath)
  }

  async source(report: ReviewReport, findingId: string, cwd: string): Promise<ReviewSourceLine[] | null> {
    const location = report.findings.find(finding => finding.id === findingId)?.location
    if (!report.comparisons || !location || !parseLocation(location, report.comparisons)) return null
    const git = new FocusReviewGit(await reviewRepository(cwd), report.comparisons, this.excludedPaths())
    return git.readSource(location)
  }
}
