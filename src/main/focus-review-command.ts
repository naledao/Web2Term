import type { ReviewComparison, ReviewSide } from '../shared/focus-review'
import { FocusReviewGit, reviewPath } from './focus-review-git'
import type { ReviewTool, ReviewToolResult } from './focus-review-git'

const maxOutput = 11_000
const usage = '仅支持当前审查提交的只读命令：git show、git diff、git ls-tree、git grep 或 rg。'

type Receipt = { operation: ReviewTool['op']; result: ReviewToolResult }
type DiffRequest = { comparison: string; path: string; format: 'diff' | 'stat' | 'name-only' | 'name-status' }
type Request = ReviewTool | DiffRequest

interface CommandPage {
  items: unknown[]
  next: number | null
  omitted?: boolean
  note?: string
  error?: string
}

function words(command: string): string[] {
  if (!command || command.length > 4096 || /[\x00-\x1f\x7f]/.test(command)) throw new Error(usage)
  const token = / *(?:"([^"]*)"|'([^']*)'|(\|)|([^\s"';|&<>`$]+))(?= |$)/gy
  const args: string[] = []
  command = command.trim()
  while (token.lastIndex < command.length) {
    const match = token.exec(command)
    if (!match) throw new Error(usage)
    args.push(match[1] ?? match[2] ?? match[3] ?? match[4])
  }
  return args
}

function matchesRevision(revision: string | null, input: string | undefined): boolean {
  return !!input && /^[a-f0-9]{4,64}$/i.test(input) && !!revision?.startsWith(input.toLowerCase())
}

function target(comparisons: ReviewComparison[], ref: string | undefined): { comparison: string; side: ReviewSide } {
  const matches = comparisons.flatMap(compare => [
    ...(matchesRevision(compare.head, ref) ? [{ comparison: compare.id, side: 'new' as const, revision: compare.head }] : []),
    ...(matchesRevision(compare.base, ref) ? [{ comparison: compare.id, side: 'old' as const, revision: compare.base }] : [])
  ])
  if (!matches.length || new Set(matches.map(match => match.revision)).size !== 1) throw new Error('请使用审查范围内的明确提交 SHA。')
  const match = matches[0]
  return { comparison: match.comparison, side: match.side }
}

function filePath(path: string | undefined = ''): string {
  if (path === '.' || path === '') return ''
  const cleaned = path.replace(/^\.\//, '').replace(/\/$/, '')
  if (!reviewPath(cleaned)) throw new Error('请使用仓库相对路径。')
  return cleaned
}

function readRange(args: string[]): { from: number; to: number } {
  if (!args.length) return { from: 1, to: 160 }
  const sed = args[0] === 'sed' && args[1] === '-n' && args.length === 3 && /^(\d+)(?:,(\d+))?p$/.exec(args[2])
  const powershell = args[0]?.toLowerCase() === 'select-object' && args[1]?.toLowerCase() === '-skip' &&
    args[3]?.toLowerCase() === '-first' && args.length === 5 && /^\d+$/.test(args[2]) && /^\d+$/.test(args[4])
  if (!sed && !powershell) throw new Error('分段读取用 git show SHA:文件 | sed -n "起行,止行p"，或 | Select-Object -Skip N -First N。')
  const from = sed ? Number(sed[1]) : Number(args[2]) + 1
  const to = sed ? Number(sed[2] ?? sed[1]) : from + Number(args[4]) - 1
  if (from < 1 || to < from || to > 1_000_000 || to - from >= 160) throw new Error('每次最多读取 160 行。')
  return { from, to }
}

export function parseReviewCommand(command: string, git: FocusReviewGit): Request {
  const args = words(command), executable = args.shift()?.toLowerCase()
  const action = executable === 'git' || executable === 'git.exe' ? args.shift() : executable === 'rg' || executable === 'rg.exe' ? 'rg' : ''
  const pipe = args.indexOf('|'), paging = pipe < 0 ? [] : args.splice(pipe)
  if (action === 'show' && args.length === 1 && args[0].includes(':')) {
    const colon = args[0].indexOf(':'), path = filePath(args[0].slice(colon + 1))
    if (!path || pipe >= 0 && paging.length === 1) throw new Error(usage)
    return { op: 'read', ...target(git.comparisons, args[0].slice(0, colon)), path, ...readRange(paging.slice(1)) }
  }
  if (pipe >= 0) throw new Error(usage)
  const separator = args.indexOf('--')
  const paths = separator < 0 ? [] : args.splice(separator).slice(1)
  if (paths.length > 1 || separator >= 0 && !paths.length) throw new Error('每条命令可指定一个仓库相对路径。')
  const path = filePath(paths[0])
  if (action === 'show' || action === 'diff') {
    const formatIndex = args.findIndex(arg => ['--stat', '--name-only', '--name-status'].includes(arg))
    const option = formatIndex === -1 ? '' : args.splice(formatIndex, 1)[0]
    const format = option === '--stat' ? 'stat' : option === '--name-only' ? 'name-only' : option === '--name-status' ? 'name-status' : 'diff'
    const revisions = action === 'diff' && args.length === 1 ? args[0].split('..') : args
    const [first, second] = revisions
    const parent = first?.endsWith('^') ? first.slice(0, -1) : null
    const comparisons = git.comparisons.filter(compare => action === 'show'
      ? args.length === 1 && matchesRevision(compare.head, first)
      : revisions.length === 2 && matchesRevision(compare.head, second) &&
        (!!compare.base && (matchesRevision(compare.base, first) || matchesRevision(compare.head, parent ?? undefined))))
    if (comparisons.length !== 1) throw new Error('请对比已选提交和它的第一父提交。初始提交用 git show。')
    return { comparison: comparisons[0].id, format, path }
  }
  if (action === 'ls-tree' && args[0] === '--name-only') args.shift()
  if (action === 'ls-tree' && args.length === 1) return { op: 'list', ...target(git.comparisons, args[0]), path, cursor: 0 }
  if (action === 'grep' || action === 'rg') {
    while (['-n', '-F', '--fixed-strings', '--line-number'].includes(args[0])) args.shift()
    if (args[0] === '-e') args.shift()
    const [query, ref] = args
    if (!query || query.length > 160 || query.startsWith('-') || args.length > 2 ||
      (action === 'grep' && !ref) || (action === 'rg' && !!ref && !!path)) throw new Error(usage)
    const snapshot = action === 'grep' ? target(git.comparisons, ref) : { comparison: git.comparisons[0].id, side: 'new' as const }
    return { op: 'search', ...snapshot, query, path: action === 'rg' && ref ? filePath(ref) : path, cursor: 0 }
  }
  throw new Error(usage)
}

export async function executeReviewCommand(git: FocusReviewGit, request: Request, signal: AbortSignal): Promise<{
  output: string
  exitCode: number
  receipts: Receipt[]
}> {
  const receipts: Receipt[] = []
  let output = ''
  const append = (text: string): boolean => {
    if (Buffer.byteLength(output + text) > maxOutput) return false
    output += text
    return true
  }
  if ('op' in request) {
    const result = await git.query(request, signal)
    const page = result.value as CommandPage
    if (page.error) throw new Error(page.error)
    for (const item of page.items) {
      if (request.op === 'read') {
        const row = item as { line: number; text: string }
        append(row.line + '\t' + row.text + '\n')
      } else if (request.op === 'search') {
        const row = item as { path: string; line: number; text: string }
        append(row.path + ':' + row.line + ':' + row.text + '\n')
      } else append((item as { path: string }).path + '\n')
    }
    if (!page.items.length && page.note) append(page.note + '\n')
    if (typeof page.next === 'number' || page.omitted) {
      append(request.op === 'read' && typeof page.next === 'number' ? '还有内容，从第 ' + page.next + ' 行继续读取。\n' : '输出有省略，可指定更窄的路径或搜索词。\n')
    }
    receipts.push({ operation: request.op, result })
    return { output, exitCode: request.op === 'search' && !page.items.length ? 1 : 0, receipts }
  }

  let cursor: number | null = 0
  while (cursor !== null) {
    const result = await git.query({ op: 'changes', comparison: request.comparison, cursor }, signal)
    const page = result.value as CommandPage
    cursor = page.next
    const files = (page.items as { id: string; path: string; oldPath: string; status: string; additions: number | null; deletions: number | null }[])
      .filter(file => !request.path || [file.path, file.oldPath].some(path => path === request.path || path.startsWith(request.path + '/')))
    const listed: string[] = []
    const listing: ReviewToolResult = { value: null, listed: { comparison: request.comparison, files: listed }, gap: result.gap }
    receipts.push({ operation: 'changes', result: listing })
    let limited = false
    for (const file of files) {
      const label = file.oldPath === file.path ? file.path : file.oldPath + ' → ' + file.path
      const row = request.format === 'name-only' ? label : request.format === 'stat'
        ? label + ' | +' + (file.additions ?? '?') + ' -' + (file.deletions ?? '?') : file.status + '\t' + label
      if (!append(row + '\n')) { limited = true; break }
      listed.push(file.id)
      if (request.format !== 'diff') continue
      let diffCursor: number | null = 0
      while (diffCursor !== null) {
        const diff = await git.query({ op: 'diff', comparison: request.comparison, file: file.id, cursor: diffCursor }, signal)
        const hunks = diff.value as CommandPage
        diffCursor = hunks.next ?? null
        if (hunks.error) { append(hunks.error + '\n'); listing.gap = true; break }
        const text = (hunks.items as { text: string }[]).map(hunk => hunk.text).join('\n')
        if (!append(text + '\n')) { limited = true; break }
        receipts.push({ operation: 'diff', result: diff })
      }
      if (limited) break
    }
    if (limited) {
      listing.gap = true
      output += '\n输出未完整回传，请缩小到单个变更文件。'
      break
    }
  }
  return { output, exitCode: 0, receipts }
}
