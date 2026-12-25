import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { CHAT_PLATFORMS, platformById } from '@shared/platforms'
import { DEFAULT_PLATFORM_ACCOUNT_ID, supportsPlatformAccounts } from '@shared/platform-accounts'
import type { PlatformAccount } from '@shared/platform-accounts'
import {
  GROUP_AGENT_COLORS,
  GROUP_AGENT_NAME_MAX,
  GROUP_ROLE_PROMPT_MAX,
  accountSlotKey,
  normalizeGroupAgentName,
  pickNextAgentColor
} from '@shared/group-chat'
import type { GroupAgent, GroupDispatchMode } from '@shared/group-chat'
import {
  GROUP_AGENT_ASSISTANT_MAX_INPUT,
  GROUP_TEAM_DESIGN_DEFAULT_COUNT,
  GROUP_TEAM_DESIGN_MAX_AGENTS_HARD,
  GROUP_TEAM_DESIGN_MAX_AGENTS_UI,
  GROUP_TEAM_DESIGN_MIN_AGENTS,
  assignDefaultSlotsForTeam,
  clampTeamDesignCount,
  validateTeamDraft
} from '@shared/group-agent-assistant'
import type {
  GroupAgentAssistantStatus,
  GroupTeamMemberSuggestion,
  GroupTeamPlatformAccountsMap
} from '@shared/group-agent-assistant'
import { findMemberNameReferences, replaceMemberNameReferences } from '@shared/group-role-sync'
import GroupAgentAssistantPanel from './GroupAgentAssistantPanel'
import './GroupDialogs.css'
import './GroupRoleSyncDialog.css'
import './GroupTeamAssistantDialog.css'

const DISPATCH_LABELS: Record<GroupDispatchMode, string> = {
  mention: '仅 @点名',
  round_robin: '顺序轮询',
  auto_relay: '自动接力'
}

interface TeamDraftItem {
  key: string
  selected: boolean
  name: string
  originalName: string
  color: string
  reason: string
  rolePrompt: string
  platformId: string
  accountId: string
  suggestedPlatformId?: string
  fallbackNote: string | null
  slotTouched: boolean
  expanded: boolean
}

interface AssistantPanelStatus {
  status: GroupAgentAssistantStatus | 'starting'
  isBusy: boolean
  canSend: boolean
  messageCount: number
  platformLabel: string
  error: string
}

function cleanError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    ''
  )
}

function buildDraftKnownNames(
  items: ReadonlyArray<Pick<TeamDraftItem, 'name' | 'originalName'>>,
  extraNames: ReadonlyArray<string> = []
): string[] {
  const names = new Set<string>()
  for (const raw of extraNames) {
    const cleaned = normalizeGroupAgentName(raw)
    if (cleaned) names.add(cleaned)
  }
  for (const item of items) {
    const current = normalizeGroupAgentName(item.name)
    const original = normalizeGroupAgentName(item.originalName)
    if (current) names.add(current)
    if (original) names.add(original)
  }
  return [...names]
}

function buildInitialAccountsMap(): GroupTeamPlatformAccountsMap {
  const map: GroupTeamPlatformAccountsMap = {}
  for (const platform of CHAT_PLATFORMS) {
    map[platform.id] = supportsPlatformAccounts(platform.id)
      ? []
      : [{ id: DEFAULT_PLATFORM_ACCOUNT_ID, label: '默认账号', hasQuota: true }]
  }
  return map
}

export default function GroupTeamAssistantDialog({
  groupId,
  groupTitle,
  groupDispatchMode,
  existingAgents,
  onClose,
  onCreated
}: {
  groupId: string
  groupTitle: string
  groupDispatchMode: GroupDispatchMode
  existingAgents: GroupAgent[]
  onClose(): void
  onCreated(): void
}): ReactElement {
  const [expectedCountText, setExpectedCountText] = useState(String(GROUP_TEAM_DESIGN_DEFAULT_COUNT))
  const expectedCount = useMemo(() => clampTeamDesignCount(expectedCountText), [expectedCountText])
  const [taskDescription, setTaskDescription] = useState('')
  const [items, setItems] = useState<TeamDraftItem[]>([])
  const [accountsByPlatform, setAccountsByPlatform] = useState<GroupTeamPlatformAccountsMap>(buildInitialAccountsMap)
  const [accountsLoaded, setAccountsLoaded] = useState(false)
  const [accountLoadIssues, setAccountLoadIssues] = useState<string[]>([])
  const [assistantStatus, setAssistantStatus] = useState<AssistantPanelStatus>({
    status: 'loading',
    isBusy: false,
    canSend: false,
    messageCount: 0,
    platformLabel: '',
    error: ''
  })
  const [externalSend, setExternalSend] = useState<{ id: number; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const countInputId = useId()
  const taskInputId = useId()
  const keySeqRef = useRef(0)
  const sendSeqRef = useRef(0)
  const portalMarker = useRef<HTMLSpanElement>(null)
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null)

  useLayoutEffect(() => {
    setPortalContainer((portalMarker.current?.closest('.workspace') as HTMLElement | null) ?? portalMarker.current?.parentElement ?? null)
  }, [])

  const platformLabels = useMemo(
    () => Object.fromEntries(CHAT_PLATFORMS.map(platform => [platform.id, platform.label])),
    []
  )
  const platformOrder = useMemo(
    () => CHAT_PLATFORMS.map(platform => platform.id),
    []
  )

  const existingAgentsRef = useRef(existingAgents)
  existingAgentsRef.current = existingAgents
  const existingAgentSlotsKey = useMemo(
    () => existingAgents.map(agent => `${agent.id}:${agent.platformId}:${agent.accountId}`).join('|'),
    [existingAgents]
  )

  useEffect(() => {
    let active = true
    void Promise.all(
      CHAT_PLATFORMS.map(async platform => {
        if (!supportsPlatformAccounts(platform.id)) {
          return {
            id: platform.id,
            label: platform.label,
            accounts: [{ id: DEFAULT_PLATFORM_ACCOUNT_ID, label: '默认账号', hasQuota: true }] as PlatformAccount[],
            issue: null as string | null
          }
        }
        try {
          const list = await window.api.listPlatformAccounts(platform.id)
          const valid = list.filter(item => !item.cleanupPending)
          return {
            id: platform.id,
            label: platform.label,
            accounts: valid,
            issue: valid.length > 0 ? null : `${platform.label} 暂无可用账号`
          }
        } catch {
          return {
            id: platform.id,
            label: platform.label,
            accounts: [] as PlatformAccount[],
            issue: `${platform.label} 账号列表读取失败`
          }
        }
      })
    ).then(entries => {
      if (!active) return
      const next: GroupTeamPlatformAccountsMap = {}
      const issues: string[] = []
      for (const entry of entries) {
        next[entry.id] = entry.accounts
        if (entry.issue) issues.push(entry.issue)
      }
      setAccountsByPlatform(next)
      setAccountLoadIssues(issues)
      setAccountsLoaded(true)
      const latestExisting = existingAgentsRef.current
      setItems(current => {
        if (current.length === 0) return current
        const untouched = current.filter(item => !item.slotTouched)
        if (untouched.length === 0) return current
        const occupied = [
          ...latestExisting.map(agent => ({ platformId: agent.platformId, accountId: agent.accountId })),
          ...current.filter(item => item.slotTouched).map(item => ({ platformId: item.platformId, accountId: item.accountId }))
        ]
        const assignments = assignDefaultSlotsForTeam(
          untouched.map(item => ({ platformId: item.suggestedPlatformId })),
          next,
          occupied,
          platformOrder,
          platformLabels
        )
        let cursor = 0
        return current.map(item => {
          if (item.slotTouched) return item
          const slot = assignments[cursor++]
          const accountExists = (next[slot.platformId] ?? []).some(acc => acc.id === slot.accountId)
          return {
            ...item,
            platformId: slot.platformId,
            accountId: accountExists ? slot.accountId : '',
            fallbackNote: slot.fallbackNote
          }
        })
      })
    })
    return () => { active = false }
  }, [existingAgentSlotsKey, platformOrder, platformLabels])

  const existingSlotOwners = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const agent of existingAgents) {
      const key = accountSlotKey(agent.platformId, agent.accountId)
      const list = map.get(key)
      if (list) list.push(agent.name)
      else map.set(key, [agent.name])
    }
    return map
  }, [existingAgents])

  const validation = useMemo(() => {
    const input = items.map(item => {
      const account = (accountsByPlatform[item.platformId] ?? []).find(entry => entry.id === item.accountId)
      return {
        key: item.key,
        selected: item.selected,
        name: item.name,
        rolePrompt: item.rolePrompt,
        platformId: item.platformId,
        accountId: item.accountId,
        hasQuota: account?.hasQuota
      }
    })
    return validateTeamDraft(input, expectedCount, groupDispatchMode, existingAgents)
  }, [items, accountsByPlatform, expectedCount, groupDispatchMode, existingAgents])

  const makeItem = (
    suggestion: GroupTeamMemberSuggestion,
    color: string,
    slot: { platformId: string; accountId: string; fallbackNote: string | null }
  ): TeamDraftItem => ({
    key: `team-draft-${++keySeqRef.current}`,
    selected: true,
    name: suggestion.name,
    originalName: suggestion.name,
    color,
    reason: suggestion.reason,
    rolePrompt: suggestion.rolePrompt,
    platformId: slot.platformId,
    accountId: slot.accountId,
    suggestedPlatformId: suggestion.platformId,
    fallbackNote: slot.fallbackNote,
    slotTouched: false,
    expanded: true
  })

  const resolveSlotAccountId = (platformId: string, candidateAccountId: string): string => {
    const list = accountsByPlatform[platformId] ?? []
    return list.some(acc => acc.id === candidateAccountId) ? candidateAccountId : ''
  }

  const handleApplyTeamDraft = (members: GroupTeamMemberSuggestion[], applyMode: 'replace' | 'append'): number => {
    if (!members.length || busy) return 0
    setError('')
    if (applyMode === 'replace') {
      const capped = members.slice(0, GROUP_TEAM_DESIGN_MAX_AGENTS_HARD)
      const usedColors = existingAgents.map(agent => agent.color)
      const slots = assignDefaultSlotsForTeam(
        capped.map(item => ({ platformId: item.platformId })),
        accountsByPlatform,
        existingAgents.map(agent => ({ platformId: agent.platformId, accountId: agent.accountId })),
        platformOrder,
        platformLabels
      )
      const nextItems = capped.map((member, index) => {
        const color = pickNextAgentColor(usedColors)
        usedColors.push(color)
        const slot = slots[index]
        return makeItem(member, color, {
          ...slot,
          accountId: resolveSlotAccountId(slot.platformId, slot.accountId)
        })
      })
      setItems(nextItems)
      setNotice(
        `已写入 ${nextItems.length} 位角色到左侧，请核对名称、平台/账号与职责后点「一键创建」。`
        + (members.length > capped.length ? `（已按上限截断为 ${capped.length} 位）` : '')
      )
      return nextItems.length
    }

    const existingNamesLower = new Set(items.map(item => normalizeGroupAgentName(item.name).toLowerCase()).filter(Boolean))
    const toAppend: GroupTeamMemberSuggestion[] = []
    let skippedDup = 0
    for (const member of members) {
      const normalized = normalizeGroupAgentName(member.name).toLowerCase()
      if (normalized && existingNamesLower.has(normalized)) {
        skippedDup++
        continue
      }
      if (items.length + toAppend.length >= GROUP_TEAM_DESIGN_MAX_AGENTS_HARD) break
      toAppend.push(member)
      if (normalized) existingNamesLower.add(normalized)
    }
    if (toAppend.length === 0) {
      setNotice(skippedDup > 0 ? `未追加：${skippedDup} 位角色与左侧方案重名。` : `已达到单批上限 ${GROUP_TEAM_DESIGN_MAX_AGENTS_HARD} 位角色。`)
      return 0
    }
    const usedColors = [...existingAgents.map(agent => agent.color), ...items.map(item => item.color)]
    const occupied = [
      ...existingAgents.map(agent => ({ platformId: agent.platformId, accountId: agent.accountId })),
      ...items.map(item => ({ platformId: item.platformId, accountId: item.accountId }))
    ]
    const slots = assignDefaultSlotsForTeam(
      toAppend.map(item => ({ platformId: item.platformId })),
      accountsByPlatform,
      occupied,
      platformOrder,
      platformLabels
    )
    const appended = toAppend.map((member, index) => {
      const color = pickNextAgentColor(usedColors)
      usedColors.push(color)
      const slot = slots[index]
      return makeItem(member, color, {
        ...slot,
        accountId: resolveSlotAccountId(slot.platformId, slot.accountId)
      })
    })
    setItems(current => [...current, ...appended])
    setNotice(
      `已追加 ${appended.length} 位角色`
      + (skippedDup > 0 ? `（跳过 ${skippedDup} 位重名）` : '')
      + '。'
    )
    return appended.length
  }

  const addManualDraft = (): void => {
    if (items.length >= GROUP_TEAM_DESIGN_MAX_AGENTS_HARD) return
    const usedColors = [...existingAgents.map(agent => agent.color), ...items.map(item => item.color)]
    const color = pickNextAgentColor(usedColors)
    const occupied = [
      ...existingAgents.map(agent => ({ platformId: agent.platformId, accountId: agent.accountId })),
      ...items.map(item => ({ platformId: item.platformId, accountId: item.accountId }))
    ]
    const [slot] = assignDefaultSlotsForTeam([{}], accountsByPlatform, occupied, platformOrder, platformLabels)
    setItems(current => [
      ...current,
      makeItem({ name: '', rolePrompt: '', reason: '' }, color, {
        ...slot,
        accountId: resolveSlotAccountId(slot.platformId, slot.accountId)
      })
    ])
  }

  const cycleColor = (key: string): void => {
    setItems(current => current.map(item => {
      if (item.key !== key) return item
      const idx = GROUP_AGENT_COLORS.findIndex(c => c.toLowerCase() === item.color.toLowerCase())
      return { ...item, color: GROUP_AGENT_COLORS[(idx + 1) % GROUP_AGENT_COLORS.length] }
    }))
  }

  const moveItem = (index: number, delta: -1 | 1): void => {
    setItems(current => {
      const target = index + delta
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      const [picked] = next.splice(index, 1)
      next.splice(target, 0, picked)
      return next
    })
  }

  const syncRenamedRefs = (sourceKey: string, fromName: string, toName: string): void => {
    const cleanedTo = normalizeGroupAgentName(toName)
    if (!fromName || !cleanedTo || fromName === cleanedTo) return
    const knownNames = buildDraftKnownNames(items, [fromName, cleanedTo])
    let updatedPeers = 0
    const nextItems = items.map(item => {
      if (item.key === sourceKey) {
        return { ...item, originalName: cleanedTo }
      }
      const res = replaceMemberNameReferences(item.rolePrompt, fromName, cleanedTo, knownNames)
      if (!res.changed) return item
      updatedPeers++
      return { ...item, rolePrompt: res.text }
    })
    setItems(nextItems)
    setNotice(updatedPeers > 0 ? `已将 ${updatedPeers} 位成员职责中的「${fromName}」替换为「${cleanedTo}」。` : `未检测到其他角色引用「${fromName}」。`)
  }

  const triggerGenerate = (): void => {
    const count = clampTeamDesignCount(expectedCountText)
    setExpectedCountText(String(count))
    const task = taskDescription.trim()
    if (!task) {
      setError('请先填写当前群聊需要完成的任务。')
      return
    }
    if (!assistantStatus.canSend || busy) return
    const sendText = assistantStatus.messageCount > 0
      ? `请按预期 ${count} 位成员重新设计团队角色方案，任务目标：\n${task}`
      : task
    if (sendText.length > GROUP_AGENT_ASSISTANT_MAX_INPUT) {
      setError(`任务描述过长（含重生成提示共 ${sendText.length} 字），请精简至 ${GROUP_AGENT_ASSISTANT_MAX_INPUT} 字以内。`)
      return
    }
    setError('')
    setNotice('')
    setExternalSend({ id: ++sendSeqRef.current, text: sendText })
  }

  const submitCreate = async (): Promise<void> => {
    if (busy || !accountsLoaded || validation.selectedCount === 0 || validation.hasBlockingErrors) return
    const selected = items.filter(item => item.selected)
    setBusy(true)
    setError('')
    try {
      await window.api.addGroupAgentsBatch(
        groupId,
        selected.map(item => ({
          name: normalizeGroupAgentName(item.name),
          color: item.color,
          rolePrompt: item.rolePrompt,
          platformId: item.platformId,
          accountId: item.accountId
        }))
      )
      onCreated()
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }

  const generateButtonLabel = assistantStatus.isBusy
    ? '生成中…'
    : assistantStatus.status === 'needs-login'
      ? '请先在右侧登录'
      : assistantStatus.status === 'error' && !assistantStatus.canSend
        ? '右侧启动失败'
        : !assistantStatus.canSend
          ? '等待右侧就绪…'
          : assistantStatus.messageCount > 0
            ? '重新生成方案'
            : '生成角色方案'

  return <>
    <span hidden ref={portalMarker} />
    <Dialog.Root open modal onOpenChange={(next, details) => {
      if (next) return
      if (busy) details.cancel()
      else onClose()
    }}>
      {portalContainer ? <Dialog.Portal container={portalContainer}>
        <Dialog.Backdrop className="group-dialog__backdrop" />
        <Dialog.Popup className="group-dialog__popup" aria-label="AI 自动组队">
          <div className="group-dialog__box is-with-assistant group-team__box">
            <div className="group-dialog__main-pane group-team__main">
              <div className="group-dialog__head">
                <div className="group-dialog__title">
                  <Dialog.Title>AI 自动组队</Dialog.Title>
                  <span className="group-preview-badge">预览</span>
                </div>
                <button type="button" className="group-dialog__close" aria-label="关闭" disabled={busy} onClick={onClose}>×</button>
              </div>

              <div className="group-team__setup">
                <div className="group-team__setup-row">
                  <label className="group-team__count-field" htmlFor={countInputId}>
                    <span>预期 Agent 数量（{GROUP_TEAM_DESIGN_MIN_AGENTS}–{GROUP_TEAM_DESIGN_MAX_AGENTS_UI}）</span>
                    <input
                      id={countInputId}
                      type="number"
                      min={GROUP_TEAM_DESIGN_MIN_AGENTS}
                      max={GROUP_TEAM_DESIGN_MAX_AGENTS_UI}
                      disabled={busy}
                      value={expectedCountText}
                      onChange={event => setExpectedCountText(event.target.value)}
                      onBlur={() => setExpectedCountText(String(clampTeamDesignCount(expectedCountText)))}
                    />
                  </label>
                  <div className="group-team__context-pills" aria-label="当前群聊背景">
                    {groupTitle.trim() ? <span className="group-team__context-pill">群：{groupTitle}</span> : null}
                    <span className="group-team__context-pill">模式：{DISPATCH_LABELS[groupDispatchMode]}</span>
                  </div>
                </div>
                <label className="group-team__task-field" htmlFor={taskInputId}>
                  <span>这个群聊需要完成的任务</span>
                  <textarea
                    id={taskInputId}
                    autoFocus
                    disabled={busy}
                    maxLength={GROUP_AGENT_ASSISTANT_MAX_INPUT}
                    value={taskDescription}
                    placeholder="例如：从需求拆解到上线维护一个 Electron 桌面工具，覆盖方案设计、实现、代码评审与测试验证…"
                    onChange={event => setTaskDescription(event.target.value)}
                  />
                </label>
                <div className="group-team__setup-foot">
                  <span className={'group-team__setup-hint' + (expectedCount > 5 ? ' is-warn' : '')}>
                    {expectedCount > 5
                      ? '超过 5 位成员同时开启网页会占用较多内存与额度。'
                      : groupDispatchMode === 'auto_relay'
                        ? '自动接力模式下会生成彼此匹配的【交接】/【汇总】@规则。'
                        : '生成后可在右侧继续追问微调，确认无误再一键创建。'}
                  </span>
                  <button
                    type="button"
                    className="group-dialog__btn is-primary"
                    disabled={busy || !assistantStatus.canSend || !taskDescription.trim()}
                    onClick={triggerGenerate}
                  >
                    {generateButtonLabel}
                  </button>
                </div>
              </div>

              {accountLoadIssues.length > 0 ? (
                <p className="group-team__card-warn" role="status">
                  账号状态提醒：{accountLoadIssues.join('；')}。
                </p>
              ) : null}
              {notice ? <p className="group-role-sync__notice" role="status">{notice}</p> : null}
              {error ? <p className="group-dialog__error" role="alert">{error}</p> : null}

              <div className="group-role-sync__list">
                {items.length === 0 ? (
                  <div className="group-team__empty-list">
                    <p>在上方填写「预期数量」与「群聊任务」后点击「生成角色方案」。</p>
                    <p>右侧 AI 返回草案后，点「写入左侧方案」即可在这里调整名称、身份色标、平台/账号和职责提示词。</p>
                    <button type="button" className="group-role-sync__tool-btn" disabled={busy || !accountsLoaded} onClick={addManualDraft}>
                      + 手动添加角色卡片
                    </button>
                  </div>
                ) : <>
                  {items.map((item, index) => {
                    const blockingError = validation.blockingErrorsByKey[item.key]
                    const warnings = validation.warningsByKey[item.key] ?? []
                    const platformAccounts = accountsByPlatform[item.platformId] ?? []
                    const normalizedName = normalizeGroupAgentName(item.name)
                    const roleLabel = normalizedName || `角色 ${index + 1}`
                    const renamedFrom = item.originalName && normalizedName && item.originalName !== normalizedName
                      ? item.originalName
                      : null
                    const knownNames = buildDraftKnownNames(
                      items,
                      renamedFrom ? [renamedFrom, normalizedName] : [normalizedName]
                    )
                    const renameHitCount = renamedFrom
                      ? items.filter(entry => entry.key !== item.key && findMemberNameReferences(entry.rolePrompt, renamedFrom, knownNames).count > 0).length
                      : 0

                    return <section
                      key={item.key}
                      className={
                        'group-role-sync__card'
                        + (item.selected && blockingError ? ' is-broken' : '')
                        + (item.selected && !blockingError && warnings.length === 0 ? ' is-changed' : '')
                      }
                    >
                      <header className="group-role-sync__card-head group-team__card-head">
                        <div className="group-team__card-check">
                          <input
                            type="checkbox"
                            checked={item.selected}
                            disabled={busy}
                            aria-label={`创建角色 ${item.name || index + 1}`}
                            onChange={event => setItems(current => current.map(entry => entry.key === item.key ? { ...entry, selected: event.target.checked } : entry))}
                          />
                          <button
                            type="button"
                            className="group-team__color-btn"
                            style={{ backgroundColor: item.color }}
                            disabled={busy}
                            title="点击切换身份色标"
                            aria-label={`切换 ${item.name || `角色 ${index + 1}`} 的颜色`}
                            onClick={() => cycleColor(item.key)}
                          />
                          <input
                            className="group-team__name-input"
                            value={item.name}
                            maxLength={GROUP_AGENT_NAME_MAX}
                            disabled={busy}
                            aria-label={`角色 ${index + 1} 名称`}
                            placeholder="输入 Agent 名称"
                            onChange={event => setItems(current => current.map(entry => entry.key === item.key ? { ...entry, name: event.target.value } : entry))}
                          />
                        </div>
                        {item.selected && blockingError ? (
                          <span className="group-role-sync__tag is-broken">需修改</span>
                        ) : item.selected && warnings.length > 0 ? (
                          <span className="group-role-sync__tag is-possible">提醒</span>
                        ) : null}
                        <div className="group-team__card-actions">
                          <button type="button" className="group-role-sync__link-btn" disabled={busy || index === 0} title="上移" aria-label={`上移 ${roleLabel}`} onClick={() => moveItem(index, -1)}>↑</button>
                          <button type="button" className="group-role-sync__link-btn" disabled={busy || index === items.length - 1} title="下移" aria-label={`下移 ${roleLabel}`} onClick={() => moveItem(index, 1)}>↓</button>
                          <button
                            type="button"
                            className="group-role-sync__link-btn"
                            aria-expanded={item.expanded}
                            onClick={() => setItems(current => current.map(entry => entry.key === item.key ? { ...entry, expanded: !entry.expanded } : entry))}
                          >
                            {item.expanded ? '收起' : '展开'}
                          </button>
                          <button
                            type="button"
                            className="group-role-sync__link-btn"
                            disabled={busy}
                            title="移除该卡片"
                            aria-label={`移除 ${roleLabel}`}
                            onClick={() => setItems(current => current.filter(entry => entry.key !== item.key))}
                          >
                            ×
                          </button>
                        </div>
                      </header>

                      {item.expanded ? <div className="group-role-sync__card-body">
                        {item.reason ? <p className="group-role-sync__reason">{item.reason}</p> : null}
                        {renameHitCount > 0 && renamedFrom ? (
                          <div className="group-team__rename-bar">
                            <span>其他 {renameHitCount} 位角色职责中仍引用「{renamedFrom}」</span>
                            <button
                              type="button"
                              className="group-role-sync__tool-btn"
                              disabled={busy}
                              onClick={() => syncRenamedRefs(item.key, renamedFrom, normalizedName)}
                            >
                              同步替换为「{normalizedName}」
                            </button>
                          </div>
                        ) : null}
                        <div className="group-team__slot-row">
                          <label>
                            <span>模型平台{item.suggestedPlatformId ? `（建议 ${platformById(item.suggestedPlatformId)?.label ?? item.suggestedPlatformId}）` : ''}</span>
                            <select
                              value={item.platformId}
                              disabled={busy}
                              onChange={event => {
                                const nextPlatformId = event.target.value
                                const list = accountsByPlatform[nextPlatformId] ?? []
                                const usedSlots = new Set([
                                  ...existingAgents.map(agent => accountSlotKey(agent.platformId, agent.accountId)),
                                  ...items.filter(entry => entry.key !== item.key).map(entry => accountSlotKey(entry.platformId, entry.accountId))
                                ])
                                const picked = list.find(acc => acc.hasQuota && !usedSlots.has(accountSlotKey(nextPlatformId, acc.id)))
                                  ?? list.find(acc => acc.hasQuota)
                                  ?? list[0]
                                setItems(current => current.map(entry => entry.key === item.key ? {
                                  ...entry,
                                  platformId: nextPlatformId,
                                  accountId: picked?.id ?? '',
                                  fallbackNote: null,
                                  slotTouched: true
                                } : entry))
                              }}
                            >
                              {CHAT_PLATFORMS.map(platform => <option key={platform.id} value={platform.id}>{platform.label}</option>)}
                            </select>
                          </label>
                          <label>
                            <span>绑定账号</span>
                            <select
                              value={item.accountId}
                              disabled={busy || platformAccounts.length === 0}
                              onChange={event => {
                                const nextAccountId = event.target.value
                                setItems(current => current.map(entry => entry.key === item.key ? {
                                  ...entry,
                                  accountId: nextAccountId,
                                  fallbackNote: null,
                                  slotTouched: true
                                } : entry))
                              }}
                            >
                              {platformAccounts.length === 0 ? (
                                <option value="">无可用账号</option>
                              ) : platformAccounts.map(account => {
                                const key = accountSlotKey(item.platformId, account.id)
                                const groupOwners = existingSlotOwners.get(key) ?? []
                                const batchOwners = items
                                  .filter(entry => entry.key !== item.key && entry.selected && entry.platformId === item.platformId && entry.accountId === account.id)
                                  .map(entry => normalizeGroupAgentName(entry.name) || '未命名')
                                const owners = [...groupOwners, ...batchOwners]
                                return <option key={account.id} value={account.id}>
                                  {account.label}{owners.length ? `（共用：${owners.join('、')}）` : ''}{account.hasQuota ? '' : '（无额度）'}
                                </option>
                              })}
                            </select>
                          </label>
                        </div>
                        {item.fallbackNote ? <p className="group-team__fallback-note">{item.fallbackNote}</p> : null}
                        <div className="group-role-sync__editor-wrap">
                          <textarea
                            aria-label={`${item.name || `角色 ${index + 1}`} 的职责提示词`}
                            value={item.rolePrompt}
                            maxLength={GROUP_ROLE_PROMPT_MAX}
                            disabled={busy}
                            placeholder="描述该成员在群聊中的职责、边界与交接规则…"
                            onChange={event => setItems(current => current.map(entry => entry.key === item.key ? { ...entry, rolePrompt: event.target.value } : entry))}
                          />
                          <div className="group-role-sync__editor-meta">
                            <span>{item.rolePrompt.length}/{GROUP_ROLE_PROMPT_MAX}</span>
                          </div>
                        </div>
                        {item.selected && blockingError ? <p className="group-team__card-error" role="alert">{blockingError}</p> : null}
                        {item.selected && warnings.map((warn, warnIdx) => (
                          <p key={warnIdx} className="group-team__card-warn" role="status">{warn}</p>
                        ))}
                      </div> : (item.selected && (blockingError || warnings.length > 0)) ? (
                        <div className="group-role-sync__card-body">
                          {blockingError ? <p className="group-team__card-error" role="alert">{blockingError}</p> : null}
                          {warnings.map((warn, warnIdx) => (
                            <p key={warnIdx} className="group-team__card-warn" role="status">{warn}</p>
                          ))}
                        </div>
                      ) : null}
                    </section>
                  })}
                  {items.length < GROUP_TEAM_DESIGN_MAX_AGENTS_HARD ? (
                    <div className="group-team__add-row">
                      <button type="button" className="group-role-sync__tool-btn" disabled={busy || !accountsLoaded} onClick={addManualDraft}>
                        + 手动补充角色
                      </button>
                    </div>
                  ) : null}
                </>}
              </div>

              <div className="group-dialog__footer group-role-sync__footer">
                <div className="group-role-sync__footer-meta">
                  <span className="group-dialog__hint">
                    已选 {validation.selectedCount} 位 · 目标 {expectedCount} 位 · 默认继承群目录（不建 worktree）
                  </span>
                  {validation.teamWarnings.length > 0 ? (
                    <div className="group-team__team-warns" role="status">
                      {validation.teamWarnings.map((warn, idx) => <span key={idx}>{warn}</span>)}
                    </div>
                  ) : null}
                </div>
                <span className="group-dialog__spacer" />
                <button type="button" className="group-dialog__btn" disabled={busy} onClick={onClose}>取消</button>
                <button
                  type="button"
                  className="group-dialog__btn is-primary"
                  disabled={busy || !accountsLoaded || validation.selectedCount === 0 || validation.hasBlockingErrors}
                  onClick={() => void submitCreate()}
                >
                  {busy ? '创建中…' : `一键创建（${validation.selectedCount}）`}
                </button>
              </div>
            </div>

            <GroupAgentAssistantPanel
              groupId={groupId}
              groupTitle={groupTitle}
              groupDispatchMode={groupDispatchMode}
              mode="team_design"
              targetPlatformId=""
              existingAgents={existingAgents}
              editingAgentId={null}
              currentName=""
              currentRolePrompt=""
              expectedTeamCount={expectedCount}
              hasTeamDrafts={items.length > 0}
              externalSend={externalSend}
              actionsDisabled={busy}
              onStatusChange={setAssistantStatus}
              onApplyTeamDraft={handleApplyTeamDraft}
              onClose={() => { if (!busy) onClose() }}
            />
          </div>
        </Dialog.Popup>
      </Dialog.Portal> : null}
    </Dialog.Root>
  </>
}
