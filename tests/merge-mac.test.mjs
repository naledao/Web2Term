// User-run only: node --test tests/merge-mac.test.mjs. No GitHub credentials or network needed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkHistory, checkPull, command, update } from '../.github/scripts/merge-mac.mjs'

const base = 'a'.repeat(40)
const head = 'b'.repeat(40)
const request = { number: 23, head }
const maintainer = { id: 75070770 }
const upstream = { id: 1380907302, full_name: 'naledao/Web2Term', default_branch: 'main' }
const event = {
  action: 'created', sender: maintainer, repository: upstream,
  issue: { number: 23, user: maintainer, state: 'open', pull_request: {} },
  comment: { user: maintainer, body: `/merge-mac ${head}` }
}
const pr = {
  number: 23, user: maintainer, state: 'open', merged: false, draft: false,
  base: { repo: upstream, ref: 'mac', sha: base },
  head: { repo: { fork: true, owner: maintainer }, sha: head }
}

test('only an exact new command by the PR author on the upstream is accepted', () => {
  assert.deepEqual(command(event), request)
  for (const change of [
    { action: 'edited' }, { sender: { id: 1 } }, { repository: { ...upstream, id: 1 } },
    { issue: { ...event.issue, user: { id: 1 } } }, { issue: { ...event.issue, pull_request: null } },
    { comment: { ...event.comment, user: { id: 1 } } }
  ]) assert.throws(() => command({ ...event, ...change }))
  for (const body of ['/merge-mac', '/merge-mac abc1234', `/MERGE-MAC ${head}`, `/merge-mac ${head}\nmore`]) {
    assert.throws(() => command({ ...event, comment: { ...event.comment, body } }))
  }
})

test('revalidate both sides before the only write, even if the PR was changed after inspection', async () => {
  assert.equal(checkPull(pr, request), base)
  const calls = []
  const result = await update(request, { base, head }, async (path, data) => {
    calls.push([path, data])
    return data ? { ref: 'refs/heads/mac', object: { sha: head } } : pr
  })
  assert.ok(result.includes(head))
  assert.deepEqual(calls, [
    ['pulls/23', undefined], ['git/refs/heads/mac', { sha: head, force: false }]
  ])

  for (const change of [
    { state: 'closed' }, { merged: true }, { draft: true }, { user: { id: 1 } },
    { base: { ...pr.base, repo: { id: 1 } } }, { base: { ...pr.base, ref: 'main' } },
    { base: { ...pr.base, ref: 'portable-workspace' } }, { base: { ...pr.base, sha: 'c'.repeat(40) } },
    { head: { ...pr.head, repo: null } }, { head: { ...pr.head, repo: { owner: maintainer, fork: false } } },
    { head: { ...pr.head, repo: { owner: { id: 1 }, fork: true } } }, { head: { ...pr.head, sha: base } }
  ]) {
    const paths = []
    await assert.rejects(update(request, { base, head }, async path => {
      paths.push(path)
      return { ...pr, ...change }
    }))
    assert.deepEqual(paths, ['pulls/23'])
  }
  await assert.rejects(update(request, { base, head: base }, async () => pr), /检查结果/)
})

test('inspect the complete linear history, including protected edits reverted before the tip', t => {
  const dir = mkdtempSync(join(tmpdir(), 'merge-mac-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function git(args, input = '') {
    return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
      { cwd: dir, input, encoding: 'utf8' }).trim()
  }
  git(['init', '--bare', '--quiet'])
  const blob = git(['hash-object', '-w', '--stdin'], 'fixture')
  const tree = name => git(['mktree'], `100644 blob ${blob}\t${name}\n`)
  const commit = (tree, ...parents) => git(['commit-tree', tree, '-m', 'fixture',
    ...parents.flatMap(parent => ['-p', parent])])
  const first = commit(tree('README.md'))
  const ordinary = commit(tree('package.json'), first)
  checkHistory(dir, first, ordinary)
  const other = commit(tree('build.js'), first)
  assert.throws(() => checkHistory(dir, ordinary, other), /线性/)
  assert.throws(() => checkHistory(dir, first, commit(tree('merge'), ordinary, other)), /线性/)
  const workflows = git(['mktree'], `040000 tree ${tree('release.yml')}\tworkflows\n`)
  for (const entry of [
    git(['mktree'], `040000 tree ${workflows}\t.github\n`),
    git(['mktree'], `040000 tree ${tree('CODEOWNERS')}\tdocs\n`),
    tree('.GitHub'), tree('CODEOWNERS'), tree('.gitmodules'), tree('.gitattributes')
  ]) {
    const edit = commit(entry, first)
    const revert = commit(tree('package.json'), edit)
    assert.throws(() => checkHistory(dir, first, edit), /受保护/)
    assert.throws(() => checkHistory(dir, first, revert), /受保护/)
  }
})
