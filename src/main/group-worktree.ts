import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { GroupWorktreeStatus } from '../shared/group-chat'

export interface GitRepoInfo {
  isRepo: boolean
  rootDir: string
  currentBranch: string
  headCommit: string
  hasCommits: boolean
}

export interface GitWorktreeEntry {
  path: string
  head: string
  branch: string
  bare: boolean
}

export interface CreateGitWorktreeOptions {
  sourceDir: string
  groupId: string
  agentId: string
  agentName: string
  branchName?: string
  targetPath?: string
  baseRef?: string
}

export interface CreateGitWorktreeResult {
  repoRoot: string
  worktreePath: string
  branch: string
}

export interface RemoveGitWorktreeOptions {
  repoRoot: string
  worktreePath: string
  branch?: string
  deleteBranch?: boolean
  force?: boolean
}

export interface RemoveGitWorktreeResult {
  removed: boolean
  branchDeleted: boolean
  branchNote?: string
}

function runGit(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        timeout: 60_000,
        env: { ...process.env, GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' }
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || stdout || error.message || '').trim()
          reject(new Error(detail || error.message))
        } else {
          resolvePromise(stdout)
        }
      }
    )
  })
}

export function isLocalDirectory(dir: string): boolean {
  const trimmed = String(dir ?? '').trim()
  if (!trimmed || !isAbsolute(trimmed)) return false
  try {
    return existsSync(trimmed) && statSync(trimmed).isDirectory()
  } catch {
    return false
  }
}

export function normalizeLocalPath(target: string): string {
  const resolved = resolve(String(target ?? '').trim())
  const stripped = resolved.replace(/[\\/]+$/, '')
  const normalized = stripped || resolved
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function pathsEqual(a: string, b: string): boolean {
  if (!a || !b) return false
  return normalizeLocalPath(a) === normalizeLocalPath(b)
}

function isInsideOrSame(child: string, parent: string): boolean {
  const rel = relative(normalizeLocalPath(parent), normalizeLocalPath(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function slugifyWorktreeSegment(input: string, fallback = 'agent'): string {
  const ascii = String(input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/g, '')
  return ascii || fallback
}

function shortId(id: string): string {
  const cleaned = String(id ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
  return cleaned.slice(0, 6) || '000000'
}

export function defaultWorktreePlan(
  repoRoot: string,
  groupId: string,
  agentId: string,
  agentName: string
): { path: string; branch: string } {
  const cleanRoot = resolve(repoRoot)
  const repoName = basename(cleanRoot) || 'repo'
  const slug = slugifyWorktreeSegment(agentName, 'agent')
  const groupTag = shortId(groupId)
  const agentTag = shortId(agentId)
  const parentDir = join(dirname(cleanRoot), `${repoName}-worktrees`)
  return {
    path: join(parentDir, `${slug}-${groupTag}-${agentTag}`),
    branch: `group/${groupTag}/${slug}-${agentTag}`
  }
}

export async function inspectGitRepo(dir: string): Promise<GitRepoInfo> {
  if (!isLocalDirectory(dir)) {
    return { isRepo: false, rootDir: '', currentBranch: '', headCommit: '', hasCommits: false }
  }
  let rootDir = ''
  try {
    rootDir = (await runGit(dir, ['rev-parse', '--show-toplevel'])).trim()
  } catch {
    return { isRepo: false, rootDir: '', currentBranch: '', headCommit: '', hasCommits: false }
  }
  let currentBranch = ''
  try {
    currentBranch = (await runGit(rootDir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
  } catch {
    currentBranch = ''
  }
  let headCommit = ''
  let hasCommits = false
  try {
    headCommit = (await runGit(rootDir, ['rev-parse', '--short', 'HEAD'])).trim()
    hasCommits = Boolean(headCommit)
  } catch {
    hasCommits = false
  }
  return {
    isRepo: true,
    rootDir: resolve(rootDir),
    currentBranch,
    headCommit,
    hasCommits
  }
}

export async function listGitWorktrees(repoRoot: string): Promise<GitWorktreeEntry[]> {
  const output = await runGit(repoRoot, ['worktree', 'list', '--porcelain'])
  const entries: GitWorktreeEntry[] = []
  let current: GitWorktreeEntry | null = null
  for (const rawLine of output.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trimEnd()
    if (!line) {
      if (current) entries.push(current)
      current = null
      continue
    }
    if (line.startsWith('worktree ')) {
      if (current) entries.push(current)
      current = { path: resolve(line.slice('worktree '.length).trim()), head: '', branch: '', bare: false }
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim()
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '')
    } else if (current && line === 'bare') {
      current.bare = true
    }
  }
  if (current) entries.push(current)
  return entries
}

export async function getWorktreeStatus(worktreePath: string): Promise<GroupWorktreeStatus> {
  if (!worktreePath || !isLocalDirectory(worktreePath)) {
    return { exists: false, dirty: false, changedCount: 0, branch: '' }
  }
  const statusOutput = await runGit(worktreePath, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'])
  let branch = ''
  try {
    branch = (await runGit(worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
  } catch {
    branch = ''
  }
  const changedLines = statusOutput.replace(/\r\n/g, '\n').split('\n').filter(line => line.trim().length > 0)
  return {
    exists: true,
    dirty: changedLines.length > 0,
    changedCount: changedLines.length,
    branch
  }
}

async function branchExists(repoRoot: string, branch: string): Promise<boolean> {
  try {
    await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])
    return true
  } catch {
    return false
  }
}

async function validateBranchName(repoRoot: string, branch: string): Promise<void> {
  if (!branch || branch.startsWith('-')) {
    throw new Error(`分支名称无效：${branch}`)
  }
  try {
    await runGit(repoRoot, ['check-ref-format', '--branch', branch])
  } catch {
    throw new Error(`分支名称不符合 Git 规范：${branch}`)
  }
}

export async function createGitWorktree(options: CreateGitWorktreeOptions): Promise<CreateGitWorktreeResult> {
  if (!isLocalDirectory(options.sourceDir)) {
    throw new Error(`源目录不存在或无法访问：${options.sourceDir || '（空）'}`)
  }
  const repo = await inspectGitRepo(options.sourceDir)
  if (!repo.isRepo) {
    throw new Error('当前工作目录不是 Git 仓库，无法创建独立 worktree。如需并行改代码，请改为指定自定义独立目录。')
  }
  if (!repo.hasCommits) {
    throw new Error('当前 Git 仓库尚无任何提交，请先完成一次提交后再创建独立 worktree。')
  }

  const plan = defaultWorktreePlan(repo.rootDir, options.groupId, options.agentId, options.agentName)
  const branch = (options.branchName ?? '').trim() || plan.branch
  await validateBranchName(repo.rootDir, branch)

  const targetPath = resolve((options.targetPath ?? '').trim() || plan.path)
  if (!options.targetPath?.trim() && isInsideOrSame(targetPath, repo.rootDir)) {
    throw new Error('默认 worktree 目录计算异常（不应位于主仓库内部），请手动指定目标目录。')
  }
  if (pathsEqual(targetPath, repo.rootDir)) {
    throw new Error('Worktree 目标目录不能与主仓库根目录相同。')
  }
  if (existsSync(targetPath)) {
    throw new Error(`目标目录已存在：${targetPath}。请换一个路径或先清理该目录。`)
  }

  if (await branchExists(repo.rootDir, branch)) {
    throw new Error(`分支「${branch}」已存在，请换一个分支名。`)
  }

  const baseRef = (options.baseRef ?? '').trim() || 'HEAD'
  if (baseRef.startsWith('-')) {
    throw new Error(`基线引用无效：${baseRef}`)
  }

  mkdirSync(dirname(targetPath), { recursive: true })
  await runGit(repo.rootDir, ['worktree', 'add', '-b', branch, '--', targetPath, baseRef])
  return {
    repoRoot: repo.rootDir,
    worktreePath: targetPath,
    branch
  }
}

export async function removeGitWorktree(options: RemoveGitWorktreeOptions): Promise<RemoveGitWorktreeResult> {
  const repoRoot = resolve(options.repoRoot)
  const worktreePath = resolve(options.worktreePath)
  if (!isLocalDirectory(repoRoot)) {
    throw new Error(`主仓库目录不存在：${repoRoot}`)
  }
  if (pathsEqual(worktreePath, repoRoot)) {
    throw new Error('不允许移除主仓库根目录。')
  }

  const worktrees = await listGitWorktrees(repoRoot)
  const matchedIndex = worktrees.findIndex(entry => pathsEqual(entry.path, worktreePath))
  if (matchedIndex === 0) {
    throw new Error('不允许移除主工作区。')
  }

  const dirExists = isLocalDirectory(worktreePath)
  if (dirExists && !options.force) {
    const status = await getWorktreeStatus(worktreePath)
    if (status.dirty) {
      throw new Error(`该 worktree 还有 ${status.changedCount} 处未提交改动，已取消移除。请先提交/备份，或勾选强制移除。`)
    }
  }

  let removed = false
  if (matchedIndex > 0) {
    if (dirExists) {
      // Git checks status again during removal. Keep untracked files visible to that check too.
      const args = ['-c', 'status.showUntrackedFiles=all', 'worktree', 'remove']
      if (options.force) args.push('--force')
      args.push('--', worktreePath)
      await runGit(repoRoot, args)
      removed = true
    } else {
      await runGit(repoRoot, ['worktree', 'prune'])
      removed = true
    }
  } else if (!dirExists) {
    await runGit(repoRoot, ['worktree', 'prune'])
    removed = true
  } else {
    throw new Error(`该目录已不在仓库 worktree 列表中：${worktreePath}`)
  }

  let branchDeleted = false
  let branchNote: string | undefined
  const branch = (options.branch ?? '').trim()
  if (options.deleteBranch && branch && (await branchExists(repoRoot, branch))) {
    try {
      await validateBranchName(repoRoot, branch)
      await runGit(repoRoot, ['branch', '-d', branch])
      branchDeleted = true
    } catch (error) {
      branchNote = `分支「${branch}」尚有未合并提交，已保留（${error instanceof Error ? error.message : String(error)}）。`
    }
  }

  return { removed, branchDeleted, branchNote }
}
