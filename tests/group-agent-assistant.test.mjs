// Isolated offline tests only: no Electron, user database, shell, or network.
// Run with Node.js 22.12+ using: node --test tests/group-agent-assistant.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

function loadModule(relativePath, deps = {}) {
  const exports = {}
  const module = { exports }
  const code = compile(readFileSync(new URL(relativePath, import.meta.url), 'utf8'))
  new Script(code, { filename: relativePath }).runInNewContext({
    exports,
    module,
    Date,
    Math,
    Map,
    Set,
    JSON,
    Number,
    String,
    Array,
    Object,
    Error,
    RegExp,
    require(name) {
      if (Object.hasOwn(deps, name)) return deps[name]
      throw new Error('Unexpected test dependency: ' + name)
    }
  })
  return module.exports
}

const groupChat = loadModule('../src/shared/group-chat.ts')
const assistant = loadModule('../src/shared/group-agent-assistant.ts', {
  './group-chat': groupChat
})

test('pickDefaultAssistantPlatformId picks a different platform', () => {
  assert.notEqual(assistant.pickDefaultAssistantPlatformId('chatgpt'), 'chatgpt')
  assert.equal(assistant.pickDefaultAssistantPlatformId('claude'), 'chatgpt')
  assert.equal(assistant.pickDefaultAssistantPlatformId('gemini'), 'chatgpt')
  assert.equal(assistant.pickDefaultAssistantPlatformId('deepseek'), 'chatgpt')
  assert.equal(assistant.pickDefaultAssistantPlatformId('unknown'), 'chatgpt')
})

test('buildAgentAssistantInitialPrompt includes group context and excludes self in edit mode', () => {
  const prompt = assistant.buildAgentAssistantInitialPrompt('让职责更聚焦并发安全', {
    groupId: 'g1',
    groupTitle: '知识库优化',
    dispatchMode: 'auto_relay',
    mode: 'edit',
    existingAgents: [
      { id: 'a1', name: '后端开发', platformId: 'chatgpt', rolePrompt: '负责接口与数据库设计' },
      { id: 'a2', name: '代码审查', platformId: 'gemini', rolePrompt: '负责找缺陷与边界风险' }
    ],
    currentAgent: {
      id: 'a1',
      name: '后端开发',
      rolePrompt: '原职责说明',
      platformId: 'chatgpt'
    },
    includeGroupContext: true
  })

  assert.match(prompt, /<agent_draft>/)
  assert.match(prompt, /群名：知识库优化/)
  assert.match(prompt, /自动接力/)
  assert.match(prompt, /代码审查（gemini）/)
  assert.doesNotMatch(prompt, /- 后端开发（chatgpt）：/)
  assert.match(prompt, /原名称：后端开发/)
  assert.match(prompt, /原职责说明/)
  assert.match(prompt, /【用户需求】\n让职责更聚焦并发安全/)
})

test('buildAgentAssistantInitialPrompt omits group context when disabled', () => {
  const prompt = assistant.buildAgentAssistantInitialPrompt('做 SQL 审计', {
    groupId: 'g1',
    groupTitle: '私密项目群',
    dispatchMode: 'mention',
    mode: 'create',
    existingAgents: [
      { id: 'a1', name: '秘密成员', platformId: 'claude', rolePrompt: '内部信息' }
    ],
    includeGroupContext: false
  })

  assert.doesNotMatch(prompt, /私密项目群/)
  assert.doesNotMatch(prompt, /秘密成员/)
  assert.match(prompt, /【用户需求】\n做 SQL 审计/)
})

test('buildAgentAssistantFollowUpPrompt preserves user text and tag reminder', () => {
  const prompt = assistant.buildAgentAssistantFollowUpPrompt('名字改成再短一点')
  assert.match(prompt, /^名字改成再短一点/)
  assert.match(prompt, /<agent_draft>/)
})

test('parseAgentDraftFromReply extracts structured draft and cleans prose', () => {
  const reply = [
    '我建议聚焦于边界缺陷与回归风险：',
    '',
    '<agent_draft>',
    '<name>@审查官\n</name>',
    '<role_prompt>',
    '你是代码审查官。\r\n重点检查边界条件与并发问题。',
    '</role_prompt>',
    '</agent_draft>',
    '',
    '如果还需要更严格的评审清单，可以继续告诉我。'
  ].join('\n')

  const parsed = assistant.parseAgentDraftFromReply(reply)
  assert.deepEqual({ ...parsed.draft }, {
    name: '审查官',
    rolePrompt: '你是代码审查官。\n重点检查边界条件与并发问题。'
  })
  assert.equal(parsed.displayText, '我建议聚焦于边界缺陷与回归风险：\n\n如果还需要更严格的评审清单，可以继续告诉我。')
})

test('parseAgentDraftFromReply supports fenced block and picks the last valid draft', () => {
  const reply = [
    '初版：',
    '<agent_draft><name>旧名</name><role_prompt>旧提示词</role_prompt></agent_draft>',
    '调整后：',
    '```xml',
    '<agent_draft>',
    '<name>新名字</name>',
    '<role_prompt>新提示词</role_prompt>',
    '</agent_draft>',
    '```'
  ].join('\n')

  const parsed = assistant.parseAgentDraftFromReply(reply)
  assert.deepEqual({ ...parsed.draft }, { name: '新名字', rolePrompt: '新提示词' })
  assert.doesNotMatch(parsed.displayText, /新提示词/)
})

test('parseAgentDraftFromReply supports partial draft and fallback without wrapper', () => {
  const partial = assistant.parseAgentDraftFromReply('仅改提示词：\n<agent_draft><role_prompt>只关注性能指标。</role_prompt></agent_draft>')
  assert.deepEqual({ ...partial.draft }, { name: '', rolePrompt: '只关注性能指标。' })
  assert.equal(partial.displayText, '仅改提示词：')

  const unwrapped = assistant.parseAgentDraftFromReply('建议如下：\n<name>性能顾问</name>\n<role_prompt>专注慢查询与内存占用。</role_prompt>')
  assert.deepEqual({ ...unwrapped.draft }, { name: '性能顾问', rolePrompt: '专注慢查询与内存占用。' })
})

test('parseAgentDraftFromReply returns null draft for clarifying questions', () => {
  const reply = '你希望这个 Agent 偏重只读审查，还是可以直接修改代码？'
  const parsed = assistant.parseAgentDraftFromReply(reply)
  assert.equal(parsed.draft, null)
  assert.equal(parsed.displayText, reply)
})

test('parseAgentDraftFromReply enforces max length limits', () => {
  const longName = '甲'.repeat(50)
  const longRole = '乙'.repeat(4500)
  const parsed = assistant.parseAgentDraftFromReply(`<agent_draft><name>${longName}</name><role_prompt>${longRole}</role_prompt></agent_draft>`)
  assert.equal(parsed.draft.name.length, groupChat.GROUP_AGENT_NAME_MAX)
  assert.equal(parsed.draft.rolePrompt.length, groupChat.GROUP_ROLE_PROMPT_MAX)
})

test('validateDraftNameForGroup detects reserved and duplicate names while excluding self', () => {
  const existing = [
    { id: 'a1', name: '代码审查' },
    { id: 'a2', name: 'Architect' }
  ]
  assert.match(assistant.validateDraftNameForGroup('全体', existing) ?? '', /保留/)
  assert.match(assistant.validateDraftNameForGroup('ALL', existing) ?? '', /保留/)
  assert.match(assistant.validateDraftNameForGroup('architect', existing) ?? '', /重名/)
  assert.equal(assistant.validateDraftNameForGroup('Architect', existing, 'a2'), null)
  assert.equal(assistant.validateDraftNameForGroup('数据库顾问', existing), null)
})
