import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactElement } from 'react'
import { CHAT_PLATFORMS, platformById } from '@shared/platforms'
import { DEFAULT_PLATFORM_ACCOUNT_ID, supportsPlatformAccounts } from '@shared/platform-accounts'
import type { PlatformAccount } from '@shared/platform-accounts'
import { accountSlotKey } from '@shared/group-chat'
import type { GroupAgent, GroupDispatchMode, GroupRosterChange } from '@shared/group-chat'
import {
  GROUP_AGENT_ASSISTANT_MAX_INPUT,
  pickDefaultAssistantPlatformId,
  validateDraftNameForGroup
} from '@shared/group-agent-assistant'
import type {
  GroupAgentAssistantMode,
  GroupAgentAssistantState,
  GroupAgentAssistantStatus,
  GroupRoleUpdateSuggestion,
  GroupTeamMemberSuggestion
} from '@shared/group-agent-assistant'
import './GroupAgentAssistantPanel.css'

function cleanError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    ''
  )
}

function statusBadge(status: GroupAgentAssistantStatus | 'starting'): { label: string; tone: '' | 'is-ready' | 'is-warn' | 'is-error' } {
  switch (status) {
    case 'ready':
      return { label: '已就绪', tone: 'is-ready' }
    case 'needs-login':
      return { label: '需登录/验证', tone: 'is-warn' }
    case 'sending':
      return { label: '发送中…', tone: '' }
    case 'generating':
      return { label: '生成中…', tone: '' }
    case 'error':
      return { label: '出错', tone: 'is-error' }
    default:
      return { label: '准备中…', tone: '' }
  }
}

const CREATE_CHIPS = [
  '偏重代码审查，指出缺陷与回归风险，不直接改代码',
  '负责写最小离线单元测试与问题复现步骤',
  '负责需求拆解、接口方案设计与风险评估'
]

const EDIT_CHIPS = [
  '职责更聚焦精简，明确该做与不该做的边界',
  '补充更清晰的输出风格与验收标准要求',
  '帮我起一个更简短、更好 @ 点名的名称'
]

const SYNC_ROLES_CHIPS = [
  '根据本次人员变动，同步调整受影响成员的分工边界与交接规则',
  '把已移出成员的职责合理分配给现有成员，避免遗漏',
  '收窄与新成员重叠的职责，明确协作与交接顺序'
]

const TEAM_DESIGN_CHIPS = [
  '把调研、实现、审查职责拆得更清楚，避免相互越界',
  '精简为最核心角色，合并重叠分工',
  '名字更简短口语化，方便在群里 @ 点名'
]

export default function GroupAgentAssistantPanel({
  groupId,
  groupTitle,
  groupDispatchMode,
  mode,
  targetPlatformId,
  existingAgents,
  editingAgentId,
  currentName,
  currentRolePrompt,
  rosterChanges,
  expectedTeamCount,
  hasTeamDrafts = false,
  externalSend = null,
  actionsDisabled = false,
  onStatusChange,
  onApplyDraft,
  onApplyRoleUpdates,
  onApplyTeamDraft,
  onClose
}: {
  groupId: string
  groupTitle: string
  groupDispatchMode: GroupDispatchMode
  mode: GroupAgentAssistantMode
  targetPlatformId: string
  existingAgents: GroupAgent[]
  editingAgentId: string | null
  currentName: string
  currentRolePrompt: string
  rosterChanges?: GroupRosterChange[]
  expectedTeamCount?: number
  hasTeamDrafts?: boolean
  externalSend?: { id: number; text: string } | null
  actionsDisabled?: boolean
  onStatusChange?(info: {
    status: GroupAgentAssistantStatus | 'starting'
    isBusy: boolean
    canSend: boolean
    messageCount: number
    platformLabel: string
    error: string
  }): void
  onApplyDraft?(patch: { name?: string; rolePrompt?: string }): void
  onApplyRoleUpdates?(updates: GroupRoleUpdateSuggestion[]): void
  onApplyTeamDraft?(members: GroupTeamMemberSuggestion[], mode: 'replace' | 'append'): number | void
  onClose(): void
}): ReactElement {
  const [platformId, setPlatformId] = useState<string>(() => pickDefaultAssistantPlatformId(targetPlatformId))
  const [accountSelection, setAccountSelection] = useState<{
    platformId: string
    accounts: PlatformAccount[]
    accountId: string
  } | null>(null)
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const [assistantState, setAssistantState] = useState<GroupAgentAssistantState | null>(null)
  const [startError, setStartError] = useState('')
  const [sendError, setSendError] = useState('')
  const [input, setInput] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [includeGroupContext, setIncludeGroupContext] = useState(true)
  const [showWebView, setShowWebView] = useState(false)
  const [appliedMarks, setAppliedMarks] = useState<Record<string, 'all' | 'name' | 'role'>>({})
  const [appliedRoleIds, setAppliedRoleIds] = useState<Record<string, string[]>>({})
  const [appliedTeamMarks, setAppliedTeamMarks] = useState<Record<string, 'replace' | 'append' | 'partial'>>({})
  const isRoleSync = mode === 'sync_roles'
  const isTeamDesign = mode === 'team_design'

  const activeSessionIdRef = useRef<string | null>(null)
  const submissionRef = useRef<symbol | null>(null)
  const lastExternalSendIdRef = useRef<number>(externalSend?.id ?? 0)
  const webViewportRef = useRef<HTMLDivElement>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)

  const occupiedMap = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const agent of existingAgents) {
      const key = accountSlotKey(agent.platformId, agent.accountId)
      const names = map.get(key)
      if (names) names.push(agent.name)
      else map.set(key, [agent.name])
    }
    return map
  }, [existingAgents])
  const occupiedRef = useRef(occupiedMap)
  occupiedRef.current = occupiedMap

  const selection = accountSelection?.platformId === platformId ? accountSelection : null
  const hasSelection = selection !== null
  const selectedAccountId = selection?.accountId ?? DEFAULT_PLATFORM_ACCOUNT_ID
  const platformLabel = platformById(platformId)?.label ?? platformId

  // Load accounts for the chosen helper platform.
  useEffect(() => {
    let active = true
    if (!supportsPlatformAccounts(platformId)) {
      setAccountSelection({
        platformId,
        accounts: [{ id: DEFAULT_PLATFORM_ACCOUNT_ID, label: '默认账号', hasQuota: true }],
        accountId: DEFAULT_PLATFORM_ACCOUNT_ID
      })
      return
    }
    void window.api.listPlatformAccounts(platformId).then(list => {
      if (!active) return
      const valid = list.filter(item => !item.cleanupPending)
      setAccountSelection(current => {
        const preferred = current?.platformId === platformId ? current.accountId : null
        const freeWithQuota = valid.find(item => item.hasQuota && !occupiedRef.current.has(accountSlotKey(platformId, item.id)))
        const withQuota = valid.find(item => item.hasQuota)
        const nextId = valid.find(item => item.id === preferred)?.id
          ?? freeWithQuota?.id
          ?? withQuota?.id
          ?? valid[0]?.id
          ?? DEFAULT_PLATFORM_ACCOUNT_ID
        return { platformId, accounts: valid, accountId: nextId }
      })
    }).catch(() => {
      if (!active) return
      setAccountSelection({
        platformId,
        accounts: [{ id: DEFAULT_PLATFORM_ACCOUNT_ID, label: '默认账号', hasQuota: true }],
        accountId: DEFAULT_PLATFORM_ACCOUNT_ID
      })
    })
    return () => { active = false }
  }, [platformId])

  // Subscribe to state updates from main process.
  useEffect(() => {
    return window.api.onGroupAgentAssistantState(next => {
      if (!activeSessionIdRef.current || next.id !== activeSessionIdRef.current) return
      setAssistantState(next)
    })
  }, [])

  // Start (or restart) the isolated assistant page whenever platform/account/reset changes.
  useLayoutEffect(() => {
    if (!hasSelection) return
    let active = true
    setStartError('')
    setSendError('')
    setAppliedMarks({})
    setAppliedRoleIds({})
    setAppliedTeamMarks({})
    setAssistantState(null)
    setSubmitting(false)
    activeSessionIdRef.current = null

    let createdId: string | null = null
    void window.api.startGroupAgentAssistant({
      groupId,
      platformId,
      accountId: selectedAccountId,
      mode
    }).then(initial => {
      if (!active) {
        window.api.closeGroupAgentAssistant(initial.id)
        return
      }
      createdId = initial.id
      activeSessionIdRef.current = initial.id
      setAssistantState(initial)
    }).catch(cause => {
      if (!active) return
      setStartError(cleanError(cause))
    })

    return () => {
      active = false
      submissionRef.current = null
      if (createdId) {
        window.api.setGroupAgentAssistantViewport(createdId, null, false)
        window.api.closeGroupAgentAssistant(createdId)
      }
      if (activeSessionIdRef.current === createdId) activeSessionIdRef.current = null
    }
  }, [groupId, mode, platformId, selectedAccountId, hasSelection, sessionEpoch])

  // Sync the native WebContentsView bounds only while the webpage view is toggled on.
  useEffect(() => {
    const sessionId = assistantState?.id
    if (!sessionId) return
    if (!showWebView) {
      window.api.setGroupAgentAssistantViewport(sessionId, null, false)
      return
    }
    const element = webViewportRef.current
    if (!element) return
    const report = (): void => {
      const rect = element.getBoundingClientRect()
      window.api.setGroupAgentAssistantViewport(
        sessionId,
        { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
        rect.width > 0 && rect.height > 0
      )
    }
    report()
    const raf = window.requestAnimationFrame(report)
    const observer = new ResizeObserver(report)
    observer.observe(element)
    window.addEventListener('resize', report)
    window.addEventListener('scroll', report, true)
    return () => {
      window.cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', report)
      window.removeEventListener('scroll', report, true)
      window.api.setGroupAgentAssistantViewport(sessionId, null, false)
    }
  }, [assistantState?.id, showWebView])

  const messageCount = assistantState?.messages.length ?? 0
  useEffect(() => {
    if (showWebView) return
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messageCount, assistantState?.status, showWebView])

  const effectiveStatus: GroupAgentAssistantStatus | 'starting' = startError
    ? 'error'
    : assistantState?.status ?? 'loading'
  const badge = statusBadge(effectiveStatus)
  const isBusy = submitting || effectiveStatus === 'sending' || effectiveStatus === 'generating'
  const canSubmitSession = Boolean(
    assistantState?.id &&
    !startError &&
    !isBusy &&
    !actionsDisabled &&
    (effectiveStatus === 'ready' || effectiveStatus === 'error')
  )
  const canSend = canSubmitSession && input.trim().length > 0

  const sendText = useCallback(async (rawText: string, clearComposerInput: boolean): Promise<void> => {
    const sessionId = assistantState?.id
    const text = rawText.trim()
    if (!sessionId || activeSessionIdRef.current !== sessionId || submissionRef.current || !text || isBusy || startError) return
    if (text.length > GROUP_AGENT_ASSISTANT_MAX_INPUT) {
      setSendError(`输入内容过长，请控制在 ${GROUP_AGENT_ASSISTANT_MAX_INPUT} 字以内。`)
      return
    }
    const submission = Symbol()
    submissionRef.current = submission
    const isCurrent = (): boolean => activeSessionIdRef.current === sessionId && submissionRef.current === submission
    setSubmitting(true)
    setSendError('')
    try {
      const result = await window.api.sendGroupAgentAssistantMessage({
        sessionId,
        text,
        context: {
          groupId,
          groupTitle,
          dispatchMode: groupDispatchMode,
          mode,
          existingAgents: existingAgents.map(agent => ({
            id: agent.id,
            name: agent.name,
            platformId: agent.platformId,
            rolePrompt: agent.rolePrompt
          })),
          currentAgent: isRoleSync || isTeamDesign ? undefined : {
            ...(editingAgentId ? { id: editingAgentId } : {}),
            name: currentName,
            rolePrompt: currentRolePrompt,
            platformId: targetPlatformId
          },
          ...(isRoleSync && rosterChanges?.length ? { rosterChanges } : {}),
          ...(isTeamDesign ? {
            teamDesign: {
              expectedCount: expectedTeamCount ?? 3,
              availablePlatforms: CHAT_PLATFORMS.map(platform => ({ id: platform.id, label: platform.label }))
            }
          } : {}),
          includeGroupContext: isRoleSync || isTeamDesign ? true : includeGroupContext
        }
      })
      if (!isCurrent()) return
      if (!result.ok) {
        if (!result.cancelled) setSendError(result.error || '发送失败，请重试。')
        return
      }
      if (clearComposerInput && !result.keepInput) setInput(current => current === rawText ? '' : current)
      setShowWebView(false)
    } catch (cause) {
      if (isCurrent()) setSendError(cleanError(cause))
    } finally {
      if (isCurrent()) {
        submissionRef.current = null
        setSubmitting(false)
      }
    }
  }, [
    assistantState?.id,
    currentName,
    currentRolePrompt,
    editingAgentId,
    existingAgents,
    expectedTeamCount,
    groupDispatchMode,
    groupId,
    groupTitle,
    includeGroupContext,
    isBusy,
    isRoleSync,
    isTeamDesign,
    mode,
    rosterChanges,
    startError,
    targetPlatformId
  ])

  const sendMessage = useCallback(async (): Promise<void> => {
    await sendText(input, true)
  }, [input, sendText])

  const combinedError = startError || sendError || assistantState?.error || ''
  useEffect(() => {
    onStatusChange?.({
      status: effectiveStatus,
      isBusy,
      canSend: canSubmitSession,
      messageCount,
      platformLabel,
      error: combinedError
    })
  }, [effectiveStatus, isBusy, canSubmitSession, messageCount, platformLabel, combinedError, onStatusChange])

  useEffect(() => {
    if (!externalSend || externalSend.id === lastExternalSendIdRef.current) return
    lastExternalSendIdRef.current = externalSend.id
    if (!canSubmitSession || actionsDisabled) return
    void sendText(externalSend.text, false)
  }, [externalSend, canSubmitSession, actionsDisabled, sendText])

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    if (canSend) void sendMessage()
  }

  const applySuggestion = (messageId: string, scope: 'all' | 'name' | 'role', name: string, rolePrompt: string): void => {
    const patch: { name?: string; rolePrompt?: string } = {}
    if ((scope === 'all' || scope === 'name') && name) patch.name = name
    if ((scope === 'all' || scope === 'role') && rolePrompt) patch.rolePrompt = rolePrompt
    if (Object.keys(patch).length === 0) return
    onApplyDraft?.(patch)
    setAppliedMarks(current => ({ ...current, [messageId]: scope }))
  }

  const applyRoleSuggestions = (messageId: string, updates: GroupRoleUpdateSuggestion[]): void => {
    if (!updates.length || !onApplyRoleUpdates) return
    onApplyRoleUpdates(updates)
    setAppliedRoleIds(current => {
      const next = new Set(current[messageId] ?? [])
      for (const item of updates) next.add(item.agentId)
      return { ...current, [messageId]: [...next] }
    })
  }

  const applyTeamSuggestions = (
    messageId: string,
    members: GroupTeamMemberSuggestion[],
    applyMode: 'replace' | 'append',
    mark: 'replace' | 'append' | 'partial'
  ): void => {
    if (actionsDisabled || !members.length || !onApplyTeamDraft) return
    const addedCount = onApplyTeamDraft(members, applyMode)
    if (typeof addedCount === 'number' && addedCount <= 0) return
    setAppliedTeamMarks(current => ({ ...current, [messageId]: mark }))
  }

  const resetConversation = (): void => {
    lastExternalSendIdRef.current = externalSend?.id ?? lastExternalSendIdRef.current
    submissionRef.current = null
    setSubmitting(false)
    setShowWebView(false)
    setSendError('')
    setSessionEpoch(epoch => epoch + 1)
  }

  const stopWaiting = (): void => {
    if (!assistantState?.id) return
    submissionRef.current = null
    setSubmitting(false)
    window.api.stopGroupAgentAssistant(assistantState.id)
  }

  const chips = isTeamDesign ? TEAM_DESIGN_CHIPS : isRoleSync ? SYNC_ROLES_CHIPS : mode === 'edit' ? EDIT_CHIPS : CREATE_CHIPS
  const panelTitle = isTeamDesign ? 'AI 组队助手' : isRoleSync ? 'AI 批量调整职责' : mode === 'edit' ? 'AI 协助优化' : 'AI 协助起草'
  const panelAria = isTeamDesign ? 'AI 协助设计群聊团队角色' : isRoleSync ? 'AI 协助批量调整群成员职责' : mode === 'edit' ? 'AI 协助优化 Agent' : 'AI 协助起草 Agent'

  return <aside className="group-agent-assistant" aria-label={panelAria}>
    <div className="group-agent-assistant__head">
      <div className="group-agent-assistant__title">
        <h3>{panelTitle}</h3>
        <span className={`group-agent-assistant__badge ${badge.tone}`}>{badge.label}</span>
      </div>
      <div className="group-agent-assistant__head-actions">
        <button
          type="button"
          className={'group-agent-assistant__mini-btn' + (showWebView ? ' is-active' : '')}
          disabled={!assistantState?.id}
          onClick={() => setShowWebView(open => !open)}
        >
          {showWebView ? '返回对话' : '打开网页'}
        </button>
        <button
          type="button"
          className="group-agent-assistant__mini-btn"
          disabled={!selection || actionsDisabled}
          onClick={resetConversation}
        >
          新开对话
        </button>
        <button
          type="button"
          className="group-dialog__close"
          aria-label="收起 AI 助手"
          disabled={actionsDisabled}
          onClick={onClose}
        >
          ×
        </button>
      </div>
    </div>

    <div className="group-agent-assistant__controls">
      <div className="group-agent-assistant__select-row">
        <select
          aria-label="辅助模型平台"
          value={platformId}
          disabled={isBusy || actionsDisabled}
          onChange={event => {
            lastExternalSendIdRef.current = externalSend?.id ?? lastExternalSendIdRef.current
            setShowWebView(false)
            setAccountSelection(null)
            setPlatformId(event.target.value)
          }}
        >
          {CHAT_PLATFORMS.map(platform => (
            <option key={platform.id} value={platform.id}>{platform.label}</option>
          ))}
        </select>
        <select
          aria-label="辅助平台账号"
          value={selectedAccountId}
          disabled={isBusy || actionsDisabled || !selection}
          onChange={event => {
            lastExternalSendIdRef.current = externalSend?.id ?? lastExternalSendIdRef.current
            const nextAccountId = event.target.value
            setShowWebView(false)
            setAccountSelection(current => current?.platformId === platformId ? { ...current, accountId: nextAccountId } : current)
          }}
        >
          {!selection?.accounts.length ? (
            <option value={selectedAccountId}>加载账号…</option>
          ) : selection.accounts.map(account => {
            const owners = occupiedMap.get(accountSlotKey(platformId, account.id))
            return <option key={account.id} value={account.id}>
              {account.label}{owners?.length ? `（同群·${owners.join('、')}）` : ''}{account.hasQuota ? '' : '（无额度）'}
            </option>
          })}
        </select>
      </div>
      <div className="group-agent-assistant__meta-row">
        {isTeamDesign ? (
          <span className="group-agent-assistant__context-check">
            首轮会自动带入群名、调度模式与预期人数（不发送账号信息，发往 {platformLabel}）
          </span>
        ) : isRoleSync ? (
          <span className="group-agent-assistant__context-check">
            首轮会自动带入本次变动与全体成员职责（发往 {platformLabel}）
          </span>
        ) : (
          <label className="group-agent-assistant__context-check" title="勾选后，首轮对话会携带群名、调度模式及现有成员名称与职责摘要，发往上方所选平台。">
            <input
              type="checkbox"
              checked={includeGroupContext}
              disabled={(assistantState?.messages.length ?? 0) > 0}
              onChange={event => setIncludeGroupContext(event.target.checked)}
            />
            <span>首轮带入群背景与现有成员（发往 {platformLabel}）</span>
          </label>
        )}
      </div>
      <p className={
        'group-agent-assistant__status'
        + (effectiveStatus === 'needs-login' ? ' is-warn' : '')
        + (effectiveStatus === 'error' ? ' is-error' : '')
      }>
        {assistantState?.statusText || (startError ? '启动失败' : `正在打开 ${platformLabel} 独立新会话…`)}
      </p>
    </div>

    <div className="group-agent-assistant__body">
      {showWebView ? <>
        <div className={'group-agent-assistant__webview-banner' + (effectiveStatus === 'ready' ? ' is-ready' : '')}>
          <span>
            {effectiveStatus === 'ready'
              ? `${platformLabel} 已就绪，可点上方「返回对话」继续。`
              : `正在显示 ${platformLabel} 独立会话页面（完成登录/验证后会自动检测就绪）。`}
          </span>
        </div>
        <div ref={webViewportRef} className="group-agent-assistant__webview-slot" />
      </> : <>
        <div className="group-agent-assistant__messages">
          {!assistantState?.messages.length ? <div className="group-agent-assistant__empty">
            <p>
              {isTeamDesign
                ? '在左侧填写「预期人数」和「群聊任务」后点「生成角色方案」，也可以直接在这里补充偏好；生成后可多轮微调，再写入左侧确认创建。'
                : isRoleSync
                  ? '说明你的分工偏好（例如把已移出成员的工作交给谁），模型会只输出确实需要更新的成员草案，写入左侧后你可以先看 Diff 再决定应用哪些。'
                  : mode === 'edit'
                    ? '描述你想怎么优化当前 Agent（首轮会自动携带当前名称与职责提示词），可多轮修改直到满意再点「确认写入」。'
                    : '描述这个 Agent 要做什么，模型会产出「Agent 名称」和「职责提示词」。不满意可继续聊，满意后再点「确认写入」。'}
            </p>
            <p>底层使用独立新会话，不挂载终端工具，不会影响本群成员现有对话。</p>
            <div className="group-agent-assistant__chips">
              {chips.map(chip => (
                <button
                  key={chip}
                  type="button"
                  className="group-agent-assistant__chip"
                  onClick={() => setInput(prev => prev.trim() ? `${prev.trim()}\n${chip}` : chip)}
                >
                  {chip}
                </button>
              ))}
            </div>
          </div> : null}

          {assistantState?.messages.map(message => {
            if (message.role === 'user') {
              return <div key={message.id} className="group-agent-assistant__msg is-user">
                <div className="group-agent-assistant__bubble">{message.displayText || message.text}</div>
              </div>
            }
            const draft = message.draft
            const roleUpdates = message.roleUpdates ?? null
            const teamDraft = message.teamDraft ?? null
            const appliedIds = appliedRoleIds[message.id] ?? []
            const teamMark = appliedTeamMarks[message.id]
            const nameWarning = draft?.name
              ? validateDraftNameForGroup(draft.name, existingAgents, editingAgentId)
              : null
            const applied = appliedMarks[message.id]
            const appliedLabel = applied === 'all'
              ? '已写入表单'
              : applied === 'name'
                ? '已写入名称'
                : applied === 'role'
                  ? '已写入提示词'
                  : ''
            return <div key={message.id} className="group-agent-assistant__msg is-assistant">
              {message.displayText ? <div className="group-agent-assistant__bubble">{message.displayText}</div> : null}
              {teamDraft && teamDraft.length > 0 ? <div className="group-agent-assistant__draft" role="region" aria-label="团队角色方案建议">
                <div className="group-agent-assistant__draft-head">
                  <span>建议方案（共 {teamDraft.length} 位角色）</span>
                  {teamMark ? (
                    <span className="group-agent-assistant__draft-applied">
                      {teamMark === 'replace' ? '已写入左侧方案' : teamMark === 'append' ? '已追加到左侧' : '已添加部分角色'}
                    </span>
                  ) : null}
                </div>
                {message.teamDraftTruncated ? (
                  <p className="group-agent-assistant__draft-warn" role="status">
                    模型返回角色超过单批上限，已截断保留前 {teamDraft.length} 位角色。
                  </p>
                ) : null}
                {teamDraft.map((item, idx) => (
                  <div key={`${item.name || 'role'}:${idx}`} className="group-agent-assistant__draft-field">
                    <div className="group-agent-assistant__field-line">
                      <strong>
                        {item.name || '未命名角色'}
                        {item.platformId ? ` · ${platformById(item.platformId)?.label ?? item.platformId}` : ''}
                      </strong>
                      <button
                        type="button"
                        className="group-agent-assistant__mini-btn"
                        disabled={actionsDisabled}
                        onClick={() => applyTeamSuggestions(message.id, [item], 'append', 'partial')}
                      >
                        仅添加
                      </button>
                    </div>
                    {item.reason ? <span>{item.reason}</span> : null}
                    <pre className="group-agent-assistant__draft-prompt">{item.rolePrompt}</pre>
                  </div>
                ))}
                <div className="group-agent-assistant__draft-actions">
                  {hasTeamDrafts ? (
                    <button
                      type="button"
                      className="group-agent-assistant__mini-btn"
                      disabled={actionsDisabled}
                      onClick={() => applyTeamSuggestions(message.id, teamDraft, 'append', 'append')}
                    >
                      追加未重名角色
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="group-dialog__btn is-primary"
                    disabled={actionsDisabled}
                    onClick={() => applyTeamSuggestions(message.id, teamDraft, 'replace', 'replace')}
                  >
                    {hasTeamDrafts ? '替换左侧方案' : '写入左侧方案'}
                  </button>
                </div>
              </div> : null}
              {roleUpdates && roleUpdates.length > 0 ? <div className="group-agent-assistant__draft" role="region" aria-label="批量职责更新建议">
                <div className="group-agent-assistant__draft-head">
                  <span>建议更新 {roleUpdates.length} 位成员</span>
                  {appliedIds.length >= roleUpdates.length ? <span className="group-agent-assistant__draft-applied">已全部写入左侧</span> : null}
                </div>
                {roleUpdates.map(item => {
                  const done = appliedIds.includes(item.agentId)
                  return <div key={item.agentId} className="group-agent-assistant__draft-field">
                    <div className="group-agent-assistant__field-line">
                      <strong>{item.name}{done ? ' · 已写入' : ''}</strong>
                      <button
                        type="button"
                        className="group-agent-assistant__mini-btn"
                        onClick={() => applyRoleSuggestions(message.id, [item])}
                      >
                        {done ? '重新写入' : '仅写入'}
                      </button>
                    </div>
                    {item.reason ? <span>{item.reason}</span> : null}
                    <pre className="group-agent-assistant__draft-prompt">{item.rolePrompt}</pre>
                  </div>
                })}
                <div className="group-agent-assistant__draft-actions">
                  <button
                    type="button"
                    className="group-dialog__btn is-primary"
                    onClick={() => applyRoleSuggestions(message.id, roleUpdates)}
                  >
                    全部写入左侧预览
                  </button>
                </div>
              </div> : null}
              {draft ? <div className="group-agent-assistant__draft" role="region" aria-label="Agent 草案建议">
                <div className="group-agent-assistant__draft-head">
                  <span>建议方案</span>
                  {appliedLabel ? <span className="group-agent-assistant__draft-applied">{appliedLabel}</span> : null}
                </div>
                {draft.name ? <div className="group-agent-assistant__draft-field">
                  <span>Agent 名称</span>
                  <div className="group-agent-assistant__draft-name">{draft.name}</div>
                </div> : null}
                {nameWarning ? <p className="group-agent-assistant__draft-warn" role="alert">{nameWarning}</p> : null}
                {draft.rolePrompt ? <div className="group-agent-assistant__draft-field">
                  <span>职责提示词</span>
                  <pre className="group-agent-assistant__draft-prompt">{draft.rolePrompt}</pre>
                </div> : null}
                <div className="group-agent-assistant__draft-actions">
                  {draft.name && draft.rolePrompt ? <>
                    <button
                      type="button"
                      className="group-agent-assistant__mini-btn"
                      onClick={() => applySuggestion(message.id, 'name', draft.name, draft.rolePrompt)}
                    >
                      仅写入名称
                    </button>
                    <button
                      type="button"
                      className="group-agent-assistant__mini-btn"
                      onClick={() => applySuggestion(message.id, 'role', draft.name, draft.rolePrompt)}
                    >
                      仅写入提示词
                    </button>
                  </> : null}
                  <button
                    type="button"
                    className="group-dialog__btn is-primary"
                    onClick={() => applySuggestion(
                      message.id,
                      draft.name && draft.rolePrompt ? 'all' : draft.name ? 'name' : 'role',
                      draft.name,
                      draft.rolePrompt
                    )}
                  >
                    {draft.name && draft.rolePrompt ? '确认写入' : draft.name ? '确认写入名称' : '确认写入提示词'}
                  </button>
                </div>
              </div> : null}
            </div>
          })}

          {effectiveStatus === 'generating' || effectiveStatus === 'sending' ? <div className="group-agent-assistant__waiting">
            <span>{assistantState?.statusText || `等待 ${platformLabel} 回复…`}</span>
            <button type="button" className="group-agent-assistant__mini-btn" onClick={stopWaiting}>停止等待</button>
          </div> : null}
          <div ref={messagesEndRef} />
        </div>

        {combinedError ? <div className="group-agent-assistant__error-box" role="alert">
          <span>{combinedError}</span>
          {assistantState?.id ? (
            <button type="button" className="group-agent-assistant__mini-btn" onClick={() => setShowWebView(true)}>
              打开网页
            </button>
          ) : null}
        </div> : null}

        <div className="group-agent-assistant__composer">
          <textarea
            value={input}
            maxLength={GROUP_AGENT_ASSISTANT_MAX_INPUT}
            placeholder={
              (assistantState?.messages.length ?? 0) > 0
                ? (isTeamDesign
                  ? '继续提修改意见，例如：减少一位合并测试与审查、名字更简短、改用其他平台…'
                  : isRoleSync
                    ? '继续提调整意见，例如：某位成员保留原有语气、把前端审查交给另一个人…'
                    : '继续提修改意见，直到得到想要的名称与职责提示词…')
                : isTeamDesign
                  ? '也可直接描述团队分工偏好或补充限制条件…'
                  : isRoleSync
                    ? '补充分工偏好（也可直接点上方芯片发送）…'
                    : mode === 'edit'
                      ? '描述想怎么调整当前 Agent，例如：职责更偏向代码审查、名字再简短一点…'
                      : '描述这个 Agent 要做什么，例如：专门审查 SQL 与接口性能，给出风险建议…'
            }
            onChange={event => setInput(event.target.value)}
            onKeyDown={handleComposerKeyDown}
          />
          <div className="group-agent-assistant__composer-foot">
            <span className="group-agent-assistant__composer-hint">
              {isTeamDesign
                ? 'Enter 发送 · Shift+Enter 换行 · 写入后需在左侧点「一键创建」'
                : isRoleSync
                  ? 'Enter 发送 · Shift+Enter 换行 · 写入后需在左侧点「应用修改」'
                  : 'Enter 发送 · Shift+Enter 换行 · 写入后需再点左侧保存'}
            </span>
            <button
              type="button"
              className="group-dialog__btn is-primary"
              disabled={!canSend}
              onClick={() => void sendMessage()}
            >
              {submitting || effectiveStatus === 'sending' ? '发送中…' : '发送'}
            </button>
          </div>
        </div>
      </>}
    </div>
  </aside>
}
