import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const upstream = 'naledao/Web2Term'
const repositoryId = 1380907302
const maintainerId = 75070770 // greatLiverheat605
const sha = /^[0-9a-f]{40}$/

function requireCondition(ok, message) {
  if (!ok) throw new Error(message)
}

export function command(event) {
  const { repository, issue, comment, sender } = event
  requireCondition(event.action === 'created' && repository?.id === repositoryId &&
    repository.full_name === upstream && repository.default_branch === 'main' &&
    issue?.pull_request && issue.state === 'open' && Number.isSafeInteger(issue.number) && issue.number > 0 &&
    sender?.id === maintainerId && comment?.user?.id === maintainerId && issue.user?.id === maintainerId,
  '只接受 Mac 维护者在本人开放的 PR 下新发的评论。')
  const match = /^\/merge-mac ([0-9a-f]{40})$/.exec(comment.body)
  requireCondition(match, '请单独评论 /merge-mac 加一个空格和完整的 40 位小写提交 SHA。')
  return { number: issue.number, head: match[1] }
}

export function checkPull(pr, request) {
  requireCondition(pr.number === request.number && pr.state === 'open' && pr.draft === false &&
    pr.merged === false && pr.user?.id === maintainerId && pr.base?.repo?.id === repositoryId &&
    pr.base.ref === 'mac' && pr.head?.repo?.fork === true && pr.head.repo.owner?.id === maintainerId,
  '仅接受维护者从本人 Fork 发往 naledao/Web2Term:mac 的非草稿 PR。')
  requireCondition(pr.head.sha === request.head && sha.test(pr.base.sha) && pr.base.sha !== request.head,
    'PR 提交已变化或已合入。请核对最新 SHA。')
  return pr.base.sha
}

function git(dir, ...args) {
  return execFileSync('git', args, {
    cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_TERMINAL_PROMPT: '0' }
  }).trim()
}

export function checkHistory(dir, base, head) {
  // Walk every new commit, including changes later reverted. A final diff or
  // GitHub's paginated list of changed files alone would miss some changes.
  const range = `${base}..${head}`
  requireCondition(git(dir, 'merge-base', base, head) === base &&
    !git(dir, 'rev-list', '-1', '--merges', range),
  '请从最新的上游 mac 开始整理为线性提交，再用新的 SHA 申请合入。')
  const protectedPaths = ['.github', '.gitmodules', '.gitattributes', 'CODEOWNERS', 'docs/CODEOWNERS']
  const changed = git(dir, 'rev-list', '-1', '--full-history', range, '--',
    ...protectedPaths.map(path => `:(top,icase,literal)${path}`))
  requireCondition(!changed, `提交 ${changed} 涉及受保护的路径，请由仓库所有者单独处理。`)
}

function inspect({ number, head }, base) {
  // Bare objects only, fetched from the fixed public upstream without credentials.
  const dir = mkdtempSync(join(tmpdir(), 'mac-pr-'))
  git(dir, 'init', '--bare', '--quiet')
  git(dir, 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--filter=blob:none',
    `https://github.com/${upstream}.git`, 'refs/heads/mac:refs/heads/mac',
    `refs/pull/${number}/head:refs/heads/candidate`)
  requireCondition(git(dir, 'rev-parse', 'refs/heads/mac') === base &&
    git(dir, 'rev-parse', 'refs/heads/candidate') === head, '检查期间分支发生变化，请重新核对并评论。')
  checkHistory(dir, base, head)
  appendFileSync(process.env.GITHUB_OUTPUT, `base=${base}\nhead=${head}\n`)
}

async function api(path, body) {
  const response = await fetch(`https://api.github.com/repos/${upstream}/${path}`, {
    method: body ? 'PATCH' : 'GET',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  })
  requireCondition(response.ok, `GitHub ${path} 返回 HTTP ${response.status}，请核对分支状态和权限。`)
  return response.json()
}

export async function update(request, inspected, github = api) {
  const { number, head } = request
  const base = checkPull(await github(`pulls/${number}`), request)
  requireCondition(base === inspected.base && head === inspected.head, 'PR 与检查结果不一致，请重新核对并评论。')

  // Never merge by PR number. A retargeted PR must not redirect this write.
  const result = await github('git/refs/heads/mac', { sha: head, force: false })
  requireCondition(result.ref === 'refs/heads/mac' && result.object?.sha === head, '请核对远端 mac 的实际提交。')
  return `PR #${number} 已合入 mac · [${head}](https://github.com/${upstream}/compare/${base}...${head})`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env
  requireCondition(env.GITHUB_EVENT_NAME === 'issue_comment' && env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_ACTOR_ID === String(maintainerId) && env.GITHUB_RUN_ATTEMPT === '1',
  '只接受 main 上首次运行的维护者评论事件。')
  const request = command(JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')))
  if (process.argv[2] === 'inspect') {
    const base = checkPull(await api(`pulls/${request.number}`), request)
    inspect(request, base)
  } else if (process.argv[2] === 'update') {
    const summary = await update(request, { base: env.INSPECTED_BASE, head: env.INSPECTED_HEAD })
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n')
  } else {
    throw new Error('Expected inspect or update')
  }
}
