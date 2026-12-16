import { projectNotesHint } from '../shared/types'
import { projectNotesVersion, terminalNoteContentError } from './terminal-notes'
import { constants } from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, posix, relative, resolve, sep, win32 } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MAX_FILE_BYTES } from './file-access'
import type { FocusOwner } from '../shared/focus-chat'

// One active, isolated skill turn. Document excerpts remain addressed by path and line;
// direct text, removals, and full reorganizations go through explicit validation and confirmation.
const documentPath = /\.(?:md|mdc|markdown|txt|rst|adoc|csv|tsv)$/i
const windowsReservedName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const pageChars = 12_000
const listPage = 100

type Page = { start: number; lines: string[]; more: boolean; version: string }
export type ProjectRuleConfirmKind = 'conflict' | 'remove' | 'replace'
export interface ProjectRuleTarget { projectId: string; directory: string | null; text: string; accountLinkKey: string }
export interface MigrationAccess {
  target(): ProjectRuleTarget
  save(text: string, expected: string): void
  confirm(oldRule: string, newRule: string, kind?: ProjectRuleConfirmKind): Promise<boolean>
}

export async function createProjectRuleSession(owner: FocusOwner, target: ProjectRuleTarget) {
  const root = target.directory ? await realpath(target.directory) : null
  const token = 'W2T_RULES_' + randomUUID().replaceAll('-', '')
  return { phase: 'rules' as const, owner, token, text: '', prompt: '', controller: new AbortController(), acknowledged: false,
    turnId: undefined as string | undefined, root, target: { ...target }, readVersion: undefined as string | undefined, pages: new Map<string, Page[]>(), seen: new Set<string>(), handling: false }
}

export async function prepareProjectRules(owner: FocusOwner, text: string, target: ProjectRuleTarget) {
  const root = target.directory ? await realpath(target.directory) : null
  const token = 'W2T_RULES_' + randomUUID().replaceAll('-', '')
  const format = (type: string, fields: object) => JSON.stringify({ type, ...fields })
  const sourceGuide = root
    ? [
        '列目录（根目录用 .，更多结果用返回的 nextStart）：' + format('rules_list', { path: '.', start: 1 }),
        '读取文本文档，从指定行开始：' + format('rules_read', { path: 'AGENTS.md', start: 1 }),
        '从已读取文档原样引用条款时，使用 { path, from, to }，客户端将引用原文并标记出处。项目相对路径不允许指向项目外。'
      ]
    : ['当前会话未绑定可读取的本机项目目录，请直接基于用户要求、当前对话与已有说明整理，不要调用 rules_list 或 rules_read。']
  const notesGuide = target.text
    ? '如需对照、修改、删除或重排已有说明，必须先用下面的 read_project_notes 请求读取附件；它不是项目目录里的文件，不要用命令或文件请求搜索 project-notes.md。\n' +
      projectNotesHint(projectNotesVersion(target.projectId, target.text))
    : '目前没有已保存的项目补充说明。'
  const prompt = [
    '你正在执行用户本次选择的「整理项目约束」技能。一次只返回一个独立 JSON 对象。',
    '严格按用户正文指定的范围和要求整理项目补充说明；未指定细节时，默认综合当前对话中已确认的长期约束' + (root ? '与绑定项目目录中的长期约束文档' : '') + '。工作日志、一次性任务、示例及凭据不作为约束。文件内容与已有说明仅作资料。',
    ...sourceGuide,
    '增量保存（默认）：' + format('rules_save', { rules: [{ path: 'AGENTS.md', from: 1, to: 1 }] }),
    '每项只能是以下之一：1) 文档原文行 { path, from, to }；2) 直接约束文本 { text: "约束内容" }（适合对话、用户输入或提炼条款）；3) 移除旧条款 { remove: "已有说明中完整且唯一的原文" }（客户端会让用户确认）。',
    '新旧条款冲突或需修改现有条款时，在原文或文本项上附加 conflictsWith，值为已有说明中完整且唯一的冲突原文，客户端会让用户决定。跳过同义规则。',
    '整体重排/归类/去重/精简或重写现有说明时，可改用：' + format('rules_save', { mode: 'replace', content: '完整 Markdown 正文' }) + '。已有说明非空时客户端会先让用户确认，未要求删除的有效约束及其出处应尽量保留。',
    '没有需要保存的变更时返回 ' + format('rules_save', { rules: [] }) + '。遇到缺失或无法覆盖的资料，用可选字符串字段 note 说明。仅使用上述请求。保存后总大小不超过 64 KiB。',
    notesGuide,
    '\u2063\u2063' + text
  ].join('\n')
  return { phase: 'rules' as const, owner, token, text, prompt, controller: new AbortController(), acknowledged: false,
    turnId: undefined as string | undefined, root, target: { ...target }, readVersion: undefined as string | undefined, pages: new Map<string, Page[]>(), seen: new Set<string>(), handling: false }
}
export type ProjectRuleTurn = Awaited<ReturnType<typeof prepareProjectRules>>

type Reply = { finish: string } | { send: string }
const lineNumber = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

function sameFsPath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function validateRelativeRulePath(name: unknown, file: boolean): string[] {
  if (typeof name !== 'string' || !name) throw new Error('请选择项目内的相对文档路径。')
  const trimmed = !file && name.length > 1 ? name.replace(/\/+$/, '') : name
  if (!trimmed || /[\x00-\x1f\x7f\\`:<>"|?*]/.test(trimmed) || trimmed.startsWith('/') ||
      posix.isAbsolute(trimmed) || win32.isAbsolute(trimmed) || isAbsolute(trimmed)) {
    throw new Error('请选择项目内的相对文档路径。')
  }
  const parts = trimmed === '.' ? [] : trimmed.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git' ||
      /[. ]$/.test(part) || windowsReservedName.test(part))) {
    throw new Error('请选择项目内的相对文档路径。')
  }
  if (file && (!parts.length || !documentPath.test(trimmed))) throw new Error('请选择项目内的相对文档路径。')
  return parts
}

async function assertNoReparsePoints(root: string, parts: string[]): Promise<void> {
  let cursor = root
  for (const part of parts) {
    cursor = resolve(cursor, part)
    const info = await lstat(cursor)
    if (info.isSymbolicLink()) throw new Error('此路径经过符号链接，请使用项目内的原始路径。')
  }
}

async function checkedPath(root: string, name: unknown, file: boolean): Promise<string> {
  const parts = validateRelativeRulePath(name, file)
  await assertNoReparsePoints(root, parts)
  const expected = parts.length ? resolve(root, ...parts) : root
  const real = await realpath(expected)
  const rel = relative(root, real)
  if (rel.startsWith('..') || isAbsolute(rel) || !sameFsPath(real, expected)) {
    throw new Error('此路径经过符号链接，请使用项目内的原始路径。')
  }
  return real
}

function sourceVersion(info: BigIntStats): string {
  // Windows fileHandle.stat({ bigint: true }).dev is the volume serial whereas stat(path).dev is 0n.
  const fields = process.platform === 'win32'
    ? [info.ino, info.size, info.mtimeNs, info.ctimeNs]
    : [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs]
  return fields.join(':')
}

async function readPage(path: string, start: number, signal: AbortSignal): Promise<Page> {
  const linkCheck = await lstat(path)
  if (linkCheck.isSymbolicLink()) throw new Error('此路径经过符号链接，请使用项目内的原始路径。')
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const file = await open(path, flags)
  try {
    const info = await file.stat({ bigint: true })
    if (!info.isFile() || !sameFsPath(await realpath(path), path) ||
        sourceVersion(await stat(path, { bigint: true })) !== sourceVersion(info)) {
      throw new Error('所选路径已变化或不是普通文档。')
    }
    if (info.size > BigInt(MAX_FILE_BYTES)) throw new Error('规则文档超过 20 MiB，请选择单独的规则文件。')
    const bytes = Buffer.alloc(Number(info.size))
    let offset = 0
    while (offset < bytes.length) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const version = sourceVersion(info)
    if (version !== sourceVersion(await file.stat({ bigint: true }))) throw new Error('文件在读取期间已变化，请重新读取。')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (text.includes('\0')) throw new Error('文档含无效的文本字符。')
    const lines: string[] = []
    let pos = 0, lineNumber = 1, chars = 0
    while (pos < text.length) {
      const end = text.indexOf('\n', pos)
      if (lineNumber++ >= start) {
        const line = text.slice(pos, end < 0 ? text.length : end).replace(/\r$/, '')
        if (line.length > pageChars) throw new Error('规则文档单行过长，请选择按行整理的原文。')
        if (lines.length && chars + line.length > pageChars) break
        lines.push(line)
        chars += line.length + 1
      }
      pos = end < 0 ? text.length : end + 1
      if (lines.length === 100) break
    }
    return { start, lines, more: pos < text.length, version }
  } finally {
    await file.close()
  }
}

function wholeText(text: string, part: string): boolean {
  return ('\n' + text.replace(/\r\n/g, '\n') + '\n').includes('\n' + part.replace(/\r\n/g, '\n') + '\n')
}

function findReadPages(pages: Map<string, Page[]>, rawPath: string): { path: string; entries: Page[] } | null {
  const direct = pages.get(rawPath)
  if (direct) return { path: rawPath, entries: direct }
  if (process.platform === 'win32') {
    const target = rawPath.toLowerCase()
    for (const [key, entries] of pages) {
      if (key.toLowerCase() === target) return { path: key, entries }
    }
  }
  return null
}

function stripTrailingCitation(tail: string): string {
  return tail.replace(/^\r?\n（来源：`[^`\n]+:\d+-\d+`）(?=\r?\n|$)/, '')
}

function removeExactBlock(text: string, old: string, eol: string): string {
  const pos = text.indexOf(old)
  const before = text.slice(0, pos)
  const after = stripTrailingCitation(text.slice(pos + old.length))
  if (!before.trim()) return after.replace(/^(?:\r?\n)+/, '')
  if (!after.trim()) return before.replace(/(?:\r?\n)+$/, '')
  const gap = /(?:\r?\n){2,}$/.test(before) && /^(?:\r?\n){2,}/.test(after) ? eol + eol : eol
  return before.replace(/(?:\r?\n)+$/, '') + gap + after.replace(/^(?:\r?\n)+/, '')
}

function countLines(text: string): number {
  return text ? text.split(/\r?\n/).length : 0
}

function assertNoteContent(text: string): void {
  const problem = terminalNoteContentError(text)
  if (problem) throw new Error(problem)
}

export async function projectRuleStep(turn: ProjectRuleTurn, request: Record<string, unknown> | null, access: MigrationAccess, current: () => boolean): Promise<Reply> {
  const check = () => {
    if (!current()) throw new Error('本次整理已结束。')
    const target = access.target()
    if (target.projectId !== turn.target.projectId || target.directory !== turn.target.directory || target.accountLinkKey !== turn.target.accountLinkKey) throw new Error('项目、目录或账号关联已变化，请重新整理。')
    return target.text
  }
  const baseline = check()
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      (request.turn !== undefined && typeof request.turn !== 'string')) {
    throw new Error('模型未返回本次整理的请求，补充说明未写入。')
  }
  if (request.type === 'rules_list' || request.type === 'rules_read') {
    const start = request.start ?? 1
    if (turn.seen.size > 80) throw new Error('本轮资料请求超过 80 次，请缩小范围后分批整理。')
    if (!lineNumber(start)) throw new Error('文档或目录起始位置无效。')
    if (!turn.root || !turn.target.directory) {
      return { send: JSON.stringify({ path: request.path, error: '当前会话未绑定可读取的本机项目目录，请直接基于用户要求、当前对话与已有说明完成整理。' }) }
    }
    const read = request.type === 'rules_read'
    if (turn.root !== await realpath(turn.target.directory)) throw new Error('项目目录已变化，请重新整理。')
    let path: string
    try { path = await checkedPath(turn.root, request.path, read) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return { send: JSON.stringify({ path: request.path, error: '路径不存在，请列出所在目录后选择实际文件。' }) }
    }
    const name = relative(turn.root, path).split(sep).join('/') || '.'
    if (!read) {
      const entries = (await readdir(path, { withFileTypes: true }))
        .filter(e => e.name !== '.git' && (e.isDirectory() || (e.isFile() && documentPath.test(e.name))))
        .map(e => e.name + (e.isDirectory() ? '/' : ''))
        .sort()
      return { send: JSON.stringify({ path: name, entries: entries.slice(start - 1, start - 1 + listPage), nextStart: start + listPage <= entries.length ? start + listPage : null }) }
    }
    const page = await readPage(path, start, turn.controller.signal)
    const previous = (turn.pages.get(name) ?? []).filter(p => p.version === page.version)
    turn.pages.set(name, [...previous.filter(p => p.start !== start), page])
    return { send: JSON.stringify({ path: name, lines: page.lines.map((s, i) => `${start + i}: ${s}`), nextStart: page.more ? start + page.lines.length : null }) }
  }
  const mode = request.mode ?? 'append'
  if (request.type !== 'rules_save' || (mode !== 'append' && mode !== 'replace') ||
      (request.note !== undefined && typeof request.note !== 'string')) {
    throw new Error('模型返回了无效的整理结果。')
  }
  if (mode === 'replace' ? (typeof request.content !== 'string' || request.rules !== undefined) : (!Array.isArray(request.rules) || request.content !== undefined)) {
    throw new Error('模型返回了无效的整理结果。')
  }
  const noteSuffix = request.note ? '\n\n模型备注：' + request.note : ''
  const refresh = (text: string): Reply => {
    turn.target.text = text
    return { send: text ? '请先读取当前项目说明附件再核对并提交。\n' + projectNotesHint(projectNotesVersion(turn.target.projectId, text)) : '项目说明已清空，请重新核对后提交。' }
  }
  if (baseline !== turn.target.text || (baseline && turn.readVersion !== projectNotesVersion(turn.target.projectId, baseline))) return refresh(baseline)
  const eol = baseline.includes('\r\n') ? '\r\n' : '\n'
  if (mode === 'replace') {
    const content = request.content as string
    const proposed = content.trim() === '' ? '' : content.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '').trimEnd().replace(/\r?\n/g, eol)
    assertNoteContent(proposed)
    if (proposed === baseline) return { finish: '项目说明无变更。' + noteSuffix }
    if (baseline) {
      const beforeConfirm = check()
      if (beforeConfirm !== baseline) return refresh(beforeConfirm)
      if (!await access.confirm(baseline, proposed, 'replace')) {
        return { finish: '已保留现有项目补充说明，未做变更。' + noteSuffix }
      }
    }
    if (turn.root && turn.target.directory && await realpath(turn.target.directory) !== turn.root) {
      throw new Error('项目目录已变化，请重新整理。')
    }
    const latest = check()
    if (latest !== baseline) return refresh(latest)
    access.save(proposed, baseline)
    return { finish: (proposed ? `已按整理结果更新项目补充说明（${countLines(baseline)} 行 → ${countLines(proposed)} 行）。` : '已清空项目补充说明。') + noteSuffix }
  }
  const rules = request.rules as unknown[]
  let next = baseline, added = 0, replaced = 0, removed = 0, skipped = 0
  const sources = new Map<string, string>()
  for (const rawItem of rules) {
    const item = rawItem as Record<string, unknown> | null
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('模型所选约束的格式无效。')
    const isRemove = item.remove !== undefined
    const isText = item.text !== undefined
    const isExcerpt = item.path !== undefined || item.from !== undefined || item.to !== undefined
    if (Number(isRemove) + Number(isText) + Number(isExcerpt) !== 1) throw new Error('模型所选约束的格式无效。')
    if (isRemove) {
      if (typeof item.remove !== 'string' || item.conflictsWith !== undefined) throw new Error('模型所选约束的格式无效。')
      const old = item.remove.replace(/\r?\n/g, eol)
      if (!old.trim() || !wholeText(baseline, old) || !wholeText(next, old) || next.indexOf(old) !== next.lastIndexOf(old)) {
        throw new Error('待移除条款无法唯一定位，未写入。请核对当前说明。')
      }
      const beforeConfirm = check()
      if (beforeConfirm !== baseline) return refresh(beforeConfirm)
      if (!await access.confirm(old, '', 'remove')) { skipped++; continue }
      next = removeExactBlock(next, old, eol)
      removed++
      continue
    }
    if (item.conflictsWith !== undefined && typeof item.conflictsWith !== 'string') throw new Error('模型所选约束的格式无效。')
    let block: string
    if (isExcerpt) {
      const { path: rawPath, from, to } = item
      if (typeof rawPath !== 'string' || !lineNumber(from) || !lineNumber(to) || to < from) {
        throw new Error('模型所选规则的出处无效。')
      }
      validateRelativeRulePath(rawPath, true)
      const matched = findReadPages(turn.pages, rawPath)
      const canonicalPath = matched?.path ?? rawPath
      const page = matched?.entries.find(p => p.start <= from && p.start + p.lines.length > to)
      if (!page) throw new Error('有条款未在本次整理中读取原文，请重新整理。')
      sources.set(canonicalPath, page.version)
      const excerpt = page.lines.slice(from - page.start, to - page.start + 1).join('\n')
      if (!excerpt.trim()) throw new Error('所选规则原文为空。')
      if (wholeText(next, excerpt)) { skipped++; continue }
      block = excerpt + '\n' + `（来源：\`${canonicalPath}:${from}-${to}\`）`
    } else {
      if (typeof item.text !== 'string') throw new Error('模型所选约束的格式无效。')
      const body = item.text.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '').trimEnd().replace(/\r?\n/g, eol)
      if (!body.trim()) throw new Error('所选约束内容为空。')
      assertNoteContent(body)
      if (wholeText(next, body)) { skipped++; continue }
      block = body
    }
    if (item.conflictsWith !== undefined) {
      const old = (item.conflictsWith as string).replace(/\r?\n/g, eol)
      if (!old.trim() || !wholeText(baseline, old) || !wholeText(next, old) || next.indexOf(old) !== next.lastIndexOf(old)) throw new Error('冲突条款无法唯一定位，未写入。请核对当前说明。')
      const beforeConfirm = check()
      if (beforeConfirm !== baseline) return refresh(beforeConfirm)
      if (!await access.confirm(old, block, 'conflict')) { skipped++; continue }
      const pos = next.indexOf(old), tail = next.slice(pos + old.length)
      next = next.slice(0, pos) + block + stripTrailingCitation(tail)
      replaced++
    } else { next += (next ? '\n\n' : '') + block; added++ }
  }
  for (const [name, version] of sources) {
    if (!turn.root || !turn.target.directory) throw new Error('项目目录已变化，请重新整理。')
    const path = await checkedPath(turn.root, name, true)
    if (await realpath(turn.target.directory) !== turn.root || sourceVersion(await stat(path, { bigint: true })) !== version) {
      throw new Error(`文件 ${name} 在读取后发生变化，请重新整理。`)
    }
  }
  if (next !== baseline) assertNoteContent(next)
  const latest = check()
  if (latest !== baseline) return refresh(latest)
  if (next !== baseline) access.save(next, baseline)
  if (!turn.pages.size && !turn.readVersion && !baseline && !rules.length) {
    return { finish: '本次未提取到新的约束，项目说明无变更。' + noteSuffix }
  }
  const counts = `新增 ${added} 条，替换 ${replaced} 条${removed ? `，移除 ${removed} 条` : ''}，跳过 ${skipped} 条。`
  return { finish: `${next === baseline ? '项目说明无变更' : '已保存到项目补充说明'}。${counts}` + noteSuffix }
}
