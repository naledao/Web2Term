import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { ReviewComparison, ReviewLocation, ReviewSide, ReviewSourceLine } from '../shared/focus-review'

const gitEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const textLimit = 512 * 1024
const pageBytes = 8 * 1024

class ReviewGitError extends Error {
  constructor(readonly exitCode: number | string | undefined) { super('Git 无法读取所需对象，或结果超出读取限制。') }
}

function git(cwd: string, args: string[], signal?: AbortSignal, input?: string): Promise<Buffer> {
  return new Promise((resolveResult, reject) => {
    const child = execFile('git', ['--no-replace-objects', '--literal-pathspecs', '-C', cwd, ...args], {
      shell: false, windowsHide: true, encoding: 'buffer', timeout: 12_000, maxBuffer: 4 * 1024 * 1024, signal,
      env: { ...gitEnvironment, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' }
    }, (error, stdout) => error ? reject(new ReviewGitError(error.code)) : resolveResult(stdout))
    child.stdin?.on('error', () => { /* A rejected Git command can close its input early. */ })
    child.stdin?.end(input)
  })
}

const gitText = async (cwd: string, args: string[], signal?: AbortSignal): Promise<string> =>
  (await git(cwd, args, signal)).toString('utf8')

export async function reviewRepository(cwd: string, signal?: AbortSignal): Promise<string> {
  if (!cwd || !isAbsolute(cwd)) throw new Error('本机终端工作目录尚未确定。')
  try {
    const root = (await gitText(cwd, ['rev-parse', '--show-toplevel'], signal)).trimEnd()
    return await realpath(root)
  } catch { throw new Error('当前本机终端目录不在可读取的 Git 仓库中。') }
}

export async function reviewComparisons(root: string, revisions: string[], signal?: AbortSignal): Promise<ReviewComparison[]> {
  const comparisons: ReviewComparison[] = []
  for (const revision of revisions) {
    if (!/^[a-f0-9]{4,64}$/.test(revision)) throw new Error('无效的 Git 提交修订号。')
    const candidates = (await gitText(root, ['rev-parse', '--disambiguate=' + revision], signal)).trim().split('\n').filter(Boolean)
    if (candidates.length !== 1 || !oid.test(candidates[0])) throw new Error('提交修订号不存在或不唯一：' + revision)
    const head = candidates[0]
    if (comparisons.some(item => item.head === head)) continue
    let commit: string
    try { commit = await gitText(root, ['cat-file', 'commit', head], signal) }
    catch { throw new Error('修订号不是可读取的提交：' + revision) }
    const parents = commit.split('\n\n', 1)[0].split('\n').filter(line => line.startsWith('parent ')).map(line => line.slice(7))
    comparisons.push({ id: 'C' + (comparisons.length + 1), head, base: parents[0] ?? null, merge: parents.length > 1 })
  }
  return comparisons
}

export function reviewPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 &&
    !/[\\:\x00-\x1f\x7f]/.test(value) && !value.split('/').some(part => !part || part === '.' || part === '..' ||
      /^\.git$/i.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
}

const credentialPath = /(?:^|\/)(?:\.env(?:\.|\/|$)|\.git-credentials$|\.netrc$|\.npmrc$|\.pypirc$|\.aws\/credentials$|id_(?:rsa|dsa|ecdsa|ed25519)(?:$|\.)|[^/]+\.(?:pem|key|pfx|p12)$)/i
const ordinaryMode = (mode: string): boolean => mode === '100644' || mode === '100755'

interface ChangedFile {
  id: string; status: string; oldPath: string; path: string; oldMode: string; newMode: string
  additions: number | null; deletions: number | null; available: boolean
}

export interface ReviewHunk {
  index: number
  text: string
  changed: { old: number[]; new: number[] }
}

export function reviewHunks(diff: string): ReviewHunk[] {
  const hunks: ReviewHunk[] = []
  let hunk: ReviewHunk | undefined
  let oldLine = 0, newLine = 0
  for (const line of diff.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header) {
      oldLine = Number(header[1])
      newLine = Number(header[2])
      hunk = { index: hunks.length, text: line, changed: { old: [], new: [] } }
      hunks.push(hunk)
      continue
    }
    if (!hunk) continue
    if (line.startsWith('diff --git ')) { hunk = undefined; continue }
    hunk.text += '\n' + line
    if (line.startsWith('-')) hunk.changed.old.push(oldLine++)
    if (line.startsWith('+')) hunk.changed.new.push(newLine++)
    if (line.startsWith(' ')) { oldLine++; newLine++ }
  }
  return hunks
}

function page<T>(items: T[], cursor: number, max = pageBytes): { items: T[]; next: number | null; omitted?: true } {
  const result: T[] = []
  let bytes = 0
  for (let index = cursor; index < items.length; index++) {
    const size = Buffer.byteLength(JSON.stringify(items[index])) + 2
    if (size > max && !result.length) return { items: [], next: index + 1 < items.length ? index + 1 : null, omitted: true }
    if (bytes + size > max) return { items: result, next: index }
    bytes += size
    result.push(items[index])
  }
  return { items: result, next: null }
}

export type ReviewTool =
  | { op: 'changes'; comparison: string; cursor: number }
  | { op: 'diff'; comparison: string; file: string; cursor: number }
  | { op: 'list'; comparison: string; side: ReviewSide; path: string; cursor: number }
  | { op: 'search'; comparison: string; side: ReviewSide; path: string; query: string; cursor: number }
  | { op: 'read'; comparison: string; side: ReviewSide; path: string; from: number; to: number }

export interface ReviewToolResult {
  value: unknown
  evidence?: ReviewLocation[]
  hunks?: { comparison: string; file: string; total: number; indices: number[] }
  listed?: { comparison: string; files: string[] }
  gap?: true
}

function spans(location: Omit<ReviewLocation, 'from' | 'to'>, lines: number[]): ReviewLocation[] {
  const entries: ReviewLocation[] = []
  for (const line of lines) {
    const last = entries.at(-1)
    if (last && last.to + 1 === line) last.to = line
    else entries.push({ ...location, from: line, to: line })
  }
  return entries
}

export class FocusReviewGit {
  private readonly fileCache = new Map<string, Promise<ChangedFile[]>>()

  constructor(readonly root: string, readonly comparisons: ReviewComparison[], private readonly excludedPaths: string[] = []) {}

  private allowed(path: string): boolean {
    return reviewPath(path) && !credentialPath.test(path) &&
      !this.excludedPaths.some(excluded => path.toLowerCase() === excluded || path.toLowerCase().startsWith(excluded + '/'))
  }

  private diffArgs(comparison: ReviewComparison): string[] {
    return comparison.base ? [comparison.base, comparison.head] : ['--root', comparison.head]
  }

  files(comparison: ReviewComparison, signal?: AbortSignal): Promise<ChangedFile[]> {
    const cached = this.fileCache.get(comparison.id)
    if (cached) return cached
    const args = ['diff-tree', '-r', '--no-commit-id', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '-M', '-z']
    const sides = this.diffArgs(comparison)
    const result = Promise.all([
      gitText(this.root, [...args, '--raw', ...sides, '--'], signal),
      gitText(this.root, [...args, '--numstat', ...sides, '--'], signal)
    ]).then(([raw, stats]) => {
      const statFields = stats.split('\0')
      const counts = new Map<string, [number | null, number | null]>()
      for (let i = 0; i < statFields.length && statFields[i]; i++) {
        const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(statFields[i])
        if (!match) continue
        const path = match[3] || (i += 2, statFields[i])
        counts.set(path, [match[1] === '-' ? null : Number(match[1]), match[2] === '-' ? null : Number(match[2])])
      }
      const fields = raw.split('\0')
      const files: ChangedFile[] = []
      for (let i = 0; i < fields.length && fields[i]; i++) {
        const match = /^:(\d+) (\d+) [a-f0-9]+ [a-f0-9]+ ([A-Z][0-9]*)$/.exec(fields[i])
        if (!match) throw new Error('无法解析 Git 变更清单。')
        const oldPath = fields[++i]
        const path = /^[RC]/.test(match[3]) ? fields[++i] : oldPath
        const [additions, deletions] = counts.get(path) ?? [null, null]
        const available = this.allowed(oldPath) && this.allowed(path) &&
          [match[1], match[2]].every(mode => mode === '000000' || ordinaryMode(mode)) && additions !== null && deletions !== null
        files.push({ id: 'D' + (files.length + 1), status: match[3], oldPath, path, oldMode: match[1], newMode: match[2], additions, deletions, available })
      }
      return files
    }).catch(error => { this.fileCache.delete(comparison.id); throw error })
    this.fileCache.set(comparison.id, result)
    return result
  }

  private async fileDiff(comparison: ReviewComparison, file: ChangedFile, signal?: AbortSignal): Promise<string> {
    if (!file.available) throw new Error('该文件的差异不可读取。')
    const text = await gitText(this.root, ['diff-tree', '-r', '--no-commit-id', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty',
      '-M', '--src-prefix=a/', '--dst-prefix=b/', '--no-color', '-p', ...this.diffArgs(comparison), '--',
      ...(file.oldPath === file.path ? [file.path] : [file.oldPath, file.path])], signal)
    if ((text.match(/^diff --git /gm)?.length ?? 0) > 1) throw new Error('无法唯一定位该文件的差异。')
    return text
  }

  async diffAt(location: ReviewLocation): Promise<string> {
    const comparison = this.comparisons.find(item => item.id === location.comparison)
    if (!comparison) throw new Error('提交比较已不可用。')
    const file = (await this.files(comparison)).find(item => (location.side === 'old' ? item.oldPath : item.path) === location.path)
    if (!file) throw new Error('文件差异已不可用。')
    const selected = reviewHunks(await this.fileDiff(comparison, file)).filter(hunk =>
      hunk.changed[location.side].some(line => line >= location.from && line <= location.to))
    return selected.map(hunk => hunk.text).join('\n').slice(0, 32_000)
  }

  async query(tool: ReviewTool, signal: AbortSignal): Promise<ReviewToolResult> {
    const comparison = this.comparisons.find(item => item.id === tool.comparison)
    if (!comparison) throw new Error('未知的提交比较编号。')
    if (tool.op === 'changes' || tool.op === 'diff') {
      const files = await this.files(comparison, signal)
      if (tool.op === 'changes') {
        const allowed = files.filter(file => this.allowed(file.oldPath) && this.allowed(file.path))
        const batch = page(allowed, tool.cursor)
        return { value: { comparison, ...batch, total: files.length, excluded: files.length - allowed.length },
          listed: { comparison: comparison.id, files: batch.items.map(file => file.id) } }
      }
      const file = files.find(item => item.id === tool.file) ?? files.find(item => item.path === tool.file || item.oldPath === tool.file)
      if (!file?.available) return { value: { error: '该文件的差异不可读取。' }, gap: true }
      const hunks = reviewHunks(await this.fileDiff(comparison, file, signal))
      if (!hunks.length && (file.additions || file.deletions)) {
        return { value: { error: '没有取得这份差异的文本行，请从相应提交读取文件。' }, gap: true }
      }
      const selected = page(hunks.map(({ index, text }) => ({ index, text })), tool.cursor)
      const indices = selected.items.map(hunk => hunk.index)
      const evidence = indices.flatMap(index => [
        ...spans({ comparison: comparison.id, side: 'old', path: file.oldPath }, hunks[index].changed.old),
        ...spans({ comparison: comparison.id, side: 'new', path: file.path }, hunks[index].changed.new)
      ])
      return { value: { comparison, file, ...selected }, evidence, gap: selected.omitted,
        hunks: { comparison: comparison.id, file: file.id, total: hunks.length, indices } }
    }

    const revision = tool.side === 'old' ? comparison.base : comparison.head
    if (!revision) return { value: { items: [], note: '该比较的旧侧是空树。' } }
    if (tool.path && !this.allowed(tool.path)) throw new Error('该路径不在审查读取范围内。')
    const source = { comparison: comparison.id, side: tool.side, revision }
    if (tool.op === 'list') {
      const tree = (await gitText(this.root, ['ls-tree', '-z', revision, ...(tool.path ? ['--', tool.path + '/'] : [])], signal)).split('\0')
      const items = tree.flatMap(line => {
        const match = /^(\d+) (\w+) [a-f0-9]+\t([\s\S]+)$/.exec(line)
        return match && this.allowed(match[3]) && (match[2] === 'tree' || ordinaryMode(match[1]))
          ? [{ path: match[3], kind: match[2] }] : []
      })
      return { value: { ...source, ...page(items, tool.cursor) } }
    }
    if (tool.op === 'search') {
      let raw: string
      try {
        raw = await gitText(this.root, ['grep', '-F', '-I', '-n', '-z', '--no-textconv', '-e', tool.query,
          revision, '--', ...(tool.path ? [tool.path] : [])], signal)
      } catch (error) {
        if (error instanceof ReviewGitError && error.exitCode === 1) raw = ''
        else throw error
      }
      const prefix = revision + ':'
      const matches: { path: string; line: number; text: string }[] = []
      for (let offset = 0; offset < raw.length;) {
        const nameEnd = raw.indexOf('\0', offset)
        const numberEnd = raw.indexOf('\0', nameEnd + 1)
        const rowEnd = raw.indexOf('\n', numberEnd + 1)
        if (nameEnd < 0 || numberEnd < 0 || rowEnd < 0) break
        const name = raw.slice(offset, nameEnd)
        const number = raw.slice(nameEnd + 1, numberEnd)
        const path = name.startsWith(prefix) ? name.slice(prefix.length) : ''
        if (this.allowed(path) && /^\d+$/.test(number)) {
          matches.push({ path, line: Number(number), text: raw.slice(numberEnd + 1, Math.min(rowEnd, numberEnd + 501)) })
        }
        offset = rowEnd + 1
      }
      const selected = page(matches, tool.cursor)
      return { value: { ...source, ...selected }, evidence: selected.items.map(match =>
        ({ comparison: comparison.id, side: tool.side, path: match.path, from: match.line, to: match.line })) }
    }
    const lines = await this.textLines(revision, tool.path, signal)
    const requested = lines.slice(tool.from - 1, tool.to).map((line, index) => ({ line: tool.from + index, text: line }))
    const selected = page(requested, 0)
    const next = selected.next !== null ? tool.from + selected.next : tool.to < lines.length ? tool.to + 1 : null
    const evidence = spans({ comparison: comparison.id, side: tool.side, path: tool.path }, selected.items.map(line => line.line))
    return { value: { ...source, path: tool.path, ...selected, next, total: lines.length }, evidence, gap: selected.omitted }
  }

  async readSource(location: ReviewLocation): Promise<ReviewSourceLine[] | null> {
    const comparison = this.comparisons.find(item => item.id === location.comparison)
    const revision = location.side === 'old' ? comparison?.base : comparison?.head
    if (!revision) return null
    const lines = await this.textLines(revision, location.path)
    if (location.from > lines.length) return null
    const first = Math.max(1, location.from - 3)
    return lines.slice(first - 1, location.to + 3).map((text, index) =>
      ({ line: first + index, text: text.length > 1000 ? text.slice(0, 1000) + '…' : text }))
  }

  private async textLines(revision: string, path: string, signal?: AbortSignal): Promise<string[]> {
    const blob = await this.blob(revision, path, signal)
    if (blob.length > textLimit || blob.includes(0)) throw new Error('文件过大或不是可读取的文本。')
    const lines = new TextDecoder('utf-8', { fatal: true }).decode(blob).split(/\r?\n/)
    if (lines.at(-1) === '') lines.pop()
    return lines
  }

  async blob(revision: string, path: string, signal?: AbortSignal): Promise<Buffer> {
    if (!oid.test(revision) || !this.allowed(path)) throw new Error('该文件不在读取范围内。')
    const entry = await gitText(this.root, ['ls-tree', '-z', revision, '--', path], signal)
    const match = /^(\d+) blob ([a-f0-9]+)\t([\s\S]+)\0$/.exec(entry)
    if (!match || !ordinaryMode(match[1]) || !oid.test(match[2]) || match[3] !== path) throw new Error('该版本中没有此普通文件。')
    return git(this.root, ['cat-file', 'blob', match[2]], signal)
  }
}

export interface RepairBaseline { root: string; head: string; branch: string; fingerprints: Map<string, string> }
const digest = (value: Buffer): string => createHash('sha256').update(value).digest('hex')

async function currentHead(root: string, signal?: AbortSignal): Promise<{ head: string; branch: string }> {
  const [head, branch] = await Promise.all([
    gitText(root, ['rev-parse', '--verify', 'HEAD'], signal),
    gitText(root, ['symbolic-ref', 'HEAD'], signal)
  ]).catch(() => { throw new Error('修复需要当前工作区检出一个已有提交的分支。') })
  return { head: head.trim(), branch: branch.trim() }
}

async function workingFile(root: string, path: string): Promise<Buffer> {
  const target = resolve(root, path)
  const location = relative(root, target)
  if (!reviewPath(path) || location.startsWith('..' + sep) || isAbsolute(location)) throw new Error('补丁文件路径无效。')
  let parent = root
  for (const part of path.split('/')) {
    parent = resolve(parent, part)
    if ((await lstat(parent)).isSymbolicLink()) throw new Error('修复文件经过符号链接：' + path)
  }
  const stat = await lstat(target)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > textLimit || await realpath(target) !== target) throw new Error('修复目标不是可写的普通文本文件：' + path)
  return readFile(target)
}

const normalLf = (bytes: Buffer): string => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).replace(/\r\n/g, '\n')

export async function prepareReviewRepair(source: FocusReviewGit, paths: string[], commits: string[], signal: AbortSignal): Promise<RepairBaseline> {
  const { head, branch } = await currentHead(source.root, signal)
  for (const commit of new Set(commits)) {
    await git(source.root, ['merge-base', '--is-ancestor', commit, head], signal)
      .catch(() => { throw new Error('当前分支未包含审查提交：' + commit.slice(0, 12)) })
  }
  const fingerprints = new Map<string, string>()
  for (const path of new Set(paths)) {
    const [blob, working, index, tree] = await Promise.all([source.blob(head, path, signal), workingFile(source.root, path),
      gitText(source.root, ['ls-files', '--stage', '-z', '--', path], signal),
      gitText(source.root, ['ls-tree', '-z', head, '--', path], signal)])
    const indexed = /^(\d+) ([a-f0-9]+) 0\t([\s\S]+)\0$/.exec(index)
    const tracked = /^(\d+) blob ([a-f0-9]+)\t([\s\S]+)\0$/.exec(tree)
    if (!indexed || !tracked || indexed[1] !== tracked[1] || indexed[2] !== tracked[2] || indexed[3] !== path ||
      blob.includes(0) || working.includes(0) || (!working.equals(blob) && normalLf(working) !== normalLf(blob))) {
      throw new Error('目标文件存在本地改动或暂存内容：' + path)
    }
    fingerprints.set(path, digest(working))
  }
  return { root: source.root, head, branch, fingerprints }
}

export async function applyReviewRepair(source: FocusReviewGit, baseline: RepairBaseline, patch: string,
  signal: AbortSignal, beforeWrite: () => void): Promise<{ paths: string[]; diff: string }> {
  if (!patch.startsWith('diff --git ') ||
      /^(?:(?:old mode|new mode|new file mode|deleted file mode|rename (?:from|to)|copy (?:from|to)|Binary files) |GIT binary patch|(?:---|\+\+\+) \/dev\/null)/m.test(patch)) {
    throw new Error('补丁只支持修改已有文本文件。')
  }
  const stats = (await git(source.root, ['apply', '--numstat', '-z', '-'], signal, patch)).toString('utf8').split('\0').filter(Boolean)
  const paths = stats.map(entry => /^(\d+)\t(\d+)\t([\s\S]+)$/.exec(entry)?.[3] ?? '')
  if (!paths.length || paths.some(path => !baseline.fingerprints.has(path)) ||
      new Set(paths.map(path => path.toLowerCase())).size !== paths.length) throw new Error('补丁涉及未授权或重复的文件。')
  const check = async (): Promise<void> => {
    const fresh = await prepareReviewRepair(source, paths, [], signal)
    if (fresh.head !== baseline.head || fresh.branch !== baseline.branch ||
      paths.some(path => fresh.fingerprints.get(path) !== baseline.fingerprints.get(path))) throw new Error('修复基线已变化，请重新确认。')
    const attributes = (await gitText(source.root, ['check-attr', '-z', 'filter', 'working-tree-encoding', '--', ...paths], signal)).split('\0')
    if (attributes.length !== paths.length * 6 + 1 || attributes.some((value, index) =>
      index % 3 === 2 && value !== 'unspecified' && value !== 'unset')) throw new Error('修复文件配置了 Git 内容过滤或工作区编码，请手动应用修改。')
  }
  await check()
  await git(source.root, ['apply', '--check', '--whitespace=nowarn', '-'], signal, patch)
    .catch(() => { throw new Error('补丁与当前工作区不匹配。') })
  await check()
  beforeWrite()
  // Once Git starts, wait for its result even if the originating UI closes.
  try { await git(source.root, ['apply', '--whitespace=nowarn', '-'], undefined, patch) }
  catch {
    const changed: string[] = []
    for (const path of paths) {
      try { if (digest(await workingFile(source.root, path)) !== baseline.fingerprints.get(path)) changed.push(path) }
      catch { changed.push(path) }
    }
    throw new Error('Git 未确认全部补丁已应用，请核对工作区。' + (changed.length ? ' 需要核对：' + changed.join('、') : ''))
  }
  const diff = await gitText(source.root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', baseline.head, '--', ...paths])
    .catch(() => '')
  return { paths, diff: diff.slice(0, 48_000) }
}
