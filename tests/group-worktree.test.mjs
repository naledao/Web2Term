// Isolated offline tests using temporary local Git repositories only: no Electron, user database, or network.
// Run with Node.js 22.12+ using: node --test tests/group-worktree.test.mjs
import assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

function loadWorktreeModule() {
  const exports = {}
  const module = { exports }
  const code = compile(fs.readFileSync(new URL('../src/main/group-worktree.ts', import.meta.url), 'utf8'))
  new Script(code, { filename: '../src/main/group-worktree.ts' }).runInNewContext({
    exports,
    module,
    process,
    Error,
    Promise,
    String,
    Array,
    RegExp,
    Boolean,
    require(name) {
      if (name === 'node:child_process') return childProcess
      if (name === 'node:fs') return fs
      if (name === 'node:path') return path
      throw new Error('Unexpected dependency: ' + name)
    }
  })
  return module.exports
}

const worktree = loadWorktreeModule()

function makeTempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'web2term-wt-test-'))
  const repoDir = path.join(root, 'repo')
  fs.mkdirSync(repoDir, { recursive: true })
  const git = args => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', windowsHide: true })
  git(['init'])
  git(['config', 'user.email', 'test@example.invalid'])
  git(['config', 'user.name', 'Test User'])
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# test\n', 'utf8')
  git(['add', 'README.md'])
  git(['commit', '-m', 'init'])
  return { root, repoDir, git }
}

test('create, inspect, protect dirty changes, and safely remove git worktrees', async () => {
  const { root, repoDir, git } = makeTempRepo()
  try {
    const info = await worktree.inspectGitRepo(repoDir)
    assert.equal(info.isRepo, true)
    assert.equal(info.hasCommits, true)

    const plan = worktree.defaultWorktreePlan(info.rootDir, 'group-123456', 'agent-abcdef', '前端开发')
    assert.equal(plan.path.startsWith(info.rootDir + path.sep), false, 'default worktree must live outside main repo root')
    assert.match(plan.branch, /^group\/group1\/agent-agenta$/)

    const created = await worktree.createGitWorktree({
      sourceDir: repoDir,
      groupId: 'group-123456',
      agentId: 'agent-abcdef',
      agentName: '前端开发',
      branchName: 'feat/wt-frontend'
    })
    assert.equal(created.branch, 'feat/wt-frontend')
    assert.equal(fs.existsSync(path.join(created.worktreePath, 'README.md')), true)

    // Duplicate branch fails cleanly.
    await assert.rejects(
      () => worktree.createGitWorktree({
        sourceDir: repoDir,
        groupId: 'group-123456',
        agentId: 'agent-999999',
        agentName: '后端开发',
        branchName: 'feat/wt-frontend'
      }),
      /已存在/
    )

    // Dirty worktree refuses safe removal unless force: true.
    fs.writeFileSync(path.join(created.worktreePath, 'README.md'), '# edited\n', 'utf8')
    const dirtyStatus = await worktree.getWorktreeStatus(created.worktreePath)
    assert.equal(dirtyStatus.exists, true)
    assert.equal(dirtyStatus.dirty, true)
    assert.equal(dirtyStatus.changedCount, 1)

    await assert.rejects(
      () => worktree.removeGitWorktree({ repoRoot: created.repoRoot, worktreePath: created.worktreePath, branch: created.branch, deleteBranch: true }),
      /未提交改动/
    )

    // A user's status preference must not hide a new source file from the removal guard.
    git(['config', 'status.showUntrackedFiles', 'no'])
    const untracked = path.join(created.worktreePath, 'new-source.ts')
    execFileSync('git', ['-C', created.worktreePath, 'restore', '--', 'README.md'], { windowsHide: true })
    fs.writeFileSync(untracked, 'export const pending = true\n', 'utf8')
    const untrackedStatus = await worktree.getWorktreeStatus(created.worktreePath)
    assert.equal(untrackedStatus.dirty, true)
    assert.equal(untrackedStatus.changedCount, 1)
    await assert.rejects(() => worktree.removeGitWorktree(created), /未提交改动/)
    assert.match(fs.readFileSync(untracked, 'utf8'), /pending/)
    fs.unlinkSync(untracked)
    fs.writeFileSync(path.join(created.worktreePath, 'README.md'), '# edited\n', 'utf8')

    // Commit in worktree (unmerged): force removes worktree only, keeps unmerged branch with note.
    execFileSync('git', ['-C', created.worktreePath, 'config', 'user.email', 'test@example.invalid'], { windowsHide: true })
    execFileSync('git', ['-C', created.worktreePath, 'config', 'user.name', 'Test User'], { windowsHide: true })
    execFileSync('git', ['-C', created.worktreePath, 'add', 'README.md'], { windowsHide: true })
    execFileSync('git', ['-C', created.worktreePath, 'commit', '-m', 'wt edit'], { windowsHide: true })

    const removedUnmerged = await worktree.removeGitWorktree({
      repoRoot: created.repoRoot,
      worktreePath: created.worktreePath,
      branch: created.branch,
      deleteBranch: true
    })
    assert.equal(removedUnmerged.removed, true)
    assert.equal(removedUnmerged.branchDeleted, false)
    assert.match(removedUnmerged.branchNote ?? '', /未合并/)

    // Never allow removing main repo root.
    await assert.rejects(
      () => worktree.removeGitWorktree({ repoRoot: info.rootDir, worktreePath: info.rootDir }),
      /不允许移除主仓库/
    )

    // Create and remove a clean merged worktree -> branch is deleted too.
    const clean = await worktree.createGitWorktree({
      sourceDir: repoDir,
      groupId: 'group-123456',
      agentId: 'agent-clean1',
      agentName: 'tester',
      branchName: 'feat/wt-clean'
    })
    const removedClean = await worktree.removeGitWorktree({
      repoRoot: clean.repoRoot,
      worktreePath: clean.worktreePath,
      branch: clean.branch,
      deleteBranch: true
    })
    assert.equal(removedClean.removed, true)
    assert.equal(removedClean.branchDeleted, true)
    assert.equal(git(['branch', '--list', 'feat/wt-clean']).trim(), '')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('createGitWorktree rejects non-git directories and unborn repositories cleanly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'web2term-wt-empty-'))
  try {
    await assert.rejects(
      () => worktree.createGitWorktree({ sourceDir: root, groupId: 'g1', agentId: 'a1', agentName: 'dev' }),
      /不是 Git 仓库/
    )
    execFileSync('git', ['-C', root, 'init'], { windowsHide: true })
    await assert.rejects(
      () => worktree.createGitWorktree({ sourceDir: root, groupId: 'g1', agentId: 'a1', agentName: 'dev' }),
      /尚无任何提交/
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
