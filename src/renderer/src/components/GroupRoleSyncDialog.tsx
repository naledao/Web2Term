import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { platformById } from '@shared/platforms'
import { GROUP_ROLE_PROMPT_MAX, normalizeRolePrompt } from '@shared/group-chat'
import type { GroupAgent, GroupDispatchMode, GroupRosterChange } from '@shared/group-chat'
import type { GroupRoleUpdateSuggestion } from '@shared/group-agent-assistant'
import {
  analyzeMemberRoleImpacts,
  collectKnownMemberNames,
  computeLineDiff,
  removeMemberReferences,
  replaceMemberNameReferences
} from '@shared/group-role-sync'
import GroupAgentAssistantPanel from './GroupAgentAssistantPanel'
import './GroupDialogs.css'
import './GroupRoleSyncDialog.css'

function cleanError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    ''
  )
}

function severityRank(severity: 'broken' | 'possible' | 'none'): number {
  if (severity === 'broken') return 0
  if (severity === 'possible') return 1
  return 2
}

export default function GroupRoleSyncDialog({
  groupId,
  groupTitle,
  groupDispatchMode,
  agents,
  pendingChanges,
  defaultAssistantOpen = false,
  onClose,
  onApplied
}: {
  groupId: string
  groupTitle: string
  groupDispatchMode: GroupDispatchMode
  agents: GroupAgent[]
  pendingChanges: GroupRosterChange[]
  defaultAssistantOpen?: boolean
  onClose(): void
  onApplied(): void
}): ReactElement {
  const hasPendingChanges = pendingChanges.length > 0
  const knownNames = useMemo(
    () => collectKnownMemberNames(agents, pendingChanges),
    [agents, pendingChanges]
  )
  const removedChanges = useMemo(
    () => pendingChanges.filter(item => item.kind === 'removed'),
    [pendingChanges]
  )
  const renamedChanges = useMemo(
    () => pendingChanges.filter(item => item.kind === 'renamed' && item.previousName && item.previousName !== item.name),
    [pendingChanges]
  )
  const impacts = useMemo(
    () => analyzeMemberRoleImpacts(agents, pendingChanges),
    [agents, pendingChanges]
  )
  const impactById = useMemo(
    () => new Map(impacts.map(item => [item.agentId, item])),
    [impacts]
  )

  const initialDrafts = useMemo(() => {
    const map: Record<string, string> = {}
    const reasons: Record<string, string> = {}
    const selected: Record<string, boolean> = {}
    const expanded: Record<string, boolean> = {}
    for (const agent of agents) {
      let next = agent.rolePrompt
      let autoRenameHits = 0
      for (const change of renamedChanges) {
        if (!change.previousName) continue
        const res = replaceMemberNameReferences(next, change.previousName, change.name, knownNames)
        if (res.changed) {
          next = res.text
          autoRenameHits += res.count
        }
      }
      map[agent.id] = next
      if (autoRenameHits > 0) {
        reasons[agent.id] = '已自动替换旧名称引用'
        selected[agent.id] = true
        expanded[agent.id] = true
      } else {
        const impact = impactById.get(agent.id)
        selected[agent.id] = impact?.severity === 'broken'
        expanded[agent.id] = !hasPendingChanges || impact?.severity === 'broken' || impact?.severity === 'possible'
      }
    }
    return { map, reasons, selected, expanded }
  }, [agents, renamedChanges, knownNames, impactById, hasPendingChanges])

  const [drafts, setDrafts] = useState<Record<string, string>>(() => initialDrafts.map)
  const [aiReasons, setAiReasons] = useState<Record<string, string>>(() => initialDrafts.reasons)
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>(() => initialDrafts.selected)
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>(() => initialDrafts.expanded)
  const [editingIds, setEditingIds] = useState<Record<string, boolean>>({})
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [clearPending, setClearPending] = useState(hasPendingChanges)
  const [reassignTargetId, setReassignTargetId] = useState(() => agents[0]?.id ?? '')
  const [assistantOpen, setAssistantOpen] = useState(defaultAssistantOpen)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const portalMarker = useRef<HTMLSpanElement>(null)
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setPortalContainer((portalMarker.current?.closest('.workspace') as HTMLElement | null) ?? portalMarker.current?.parentElement ?? null)
  }, [])

  const orderedAgents = useMemo(() => {
    return [...agents].sort((a, b) => {
      const ia = impactById.get(a.id)?.severity ?? 'none'
      const ib = impactById.get(b.id)?.severity ?? 'none'
      const diff = severityRank(ia) - severityRank(ib)
      if (diff !== 0) return diff
      return a.sortOrder - b.sortOrder || a.createdAt - b.createdAt
    })
  }, [agents, impactById])

  const changedIds = useMemo(() => {
    const set = new Set<string>()
    for (const agent of agents) {
      const next = normalizeRolePrompt(drafts[agent.id] ?? agent.rolePrompt)
      if (next !== agent.rolePrompt) set.add(agent.id)
    }
    return set
  }, [agents, drafts])

  const selectedChangedAgents = useMemo(
    () => agents.filter(agent => selectedIds[agent.id] && changedIds.has(agent.id)),
    [agents, selectedIds, changedIds]
  )

  const assistantAgents = useMemo(
    () => agents.map(agent => ({ ...agent, rolePrompt: drafts[agent.id] ?? agent.rolePrompt })),
    [agents, drafts]
  )

  const brokenCount = impacts.filter(item => item.severity === 'broken').length
  const visibleAgents = onlyChanged
    ? orderedAgents.filter(agent => changedIds.has(agent.id))
    : orderedAgents

  const applyRenamedQuickAction = (): void => {
    let hitAgents = 0
    const nextDrafts = { ...drafts }
    const nextReasons = { ...aiReasons }
    const nextSelected = { ...selectedIds }
    const nextExpanded = { ...expandedIds }
    for (const agent of agents) {
      let text = nextDrafts[agent.id] ?? agent.rolePrompt
      let changed = false
      for (const change of renamedChanges) {
        if (!change.previousName) continue
        const res = replaceMemberNameReferences(text, change.previousName, change.name, knownNames)
        if (res.changed) {
          text = res.text
          changed = true
        }
      }
      if (changed) {
        nextDrafts[agent.id] = text
        nextReasons[agent.id] = '已一键替换旧名称引用'
        nextSelected[agent.id] = true
        nextExpanded[agent.id] = true
        hitAgents++
      }
    }
    setDrafts(nextDrafts)
    setAiReasons(nextReasons)
    setSelectedIds(nextSelected)
    setExpandedIds(nextExpanded)
    setNotice(hitAgents > 0 ? `已在 ${hitAgents} 位成员草稿中替换旧名引用。` : '当前草稿中未检测到剩余旧名引用。')
    setError('')
  }

  const applyRemoveRefsQuickAction = (): void => {
    let hitAgents = 0
    const nextDrafts = { ...drafts }
    const nextReasons = { ...aiReasons }
    const nextSelected = { ...selectedIds }
    const nextExpanded = { ...expandedIds }
    const nextEditing = { ...editingIds }
    for (const agent of agents) {
      let text = nextDrafts[agent.id] ?? agent.rolePrompt
      let changed = false
      for (const change of removedChanges) {
        const res1 = removeMemberReferences(text, change.name, knownNames)
        if (res1.changed) {
          text = res1.text
          changed = true
        }
        if (change.previousName && change.previousName !== change.name) {
          const res2 = removeMemberReferences(text, change.previousName, knownNames)
          if (res2.changed) {
            text = res2.text
            changed = true
          }
        }
      }
      if (changed) {
        nextDrafts[agent.id] = text
        nextReasons[agent.id] = '已移除对已移出成员的引用（请核对语意）'
        nextSelected[agent.id] = true
        nextExpanded[agent.id] = true
        nextEditing[agent.id] = false
        hitAgents++
      }
    }
    setDrafts(nextDrafts)
    setAiReasons(nextReasons)
    setSelectedIds(nextSelected)
    setExpandedIds(nextExpanded)
    setEditingIds(nextEditing)
    setNotice(hitAgents > 0 ? `已在 ${hitAgents} 位成员草稿中移除失效引用，请检查 Diff。` : '当前草稿中未检测到对已移出成员的引用。')
    setError('')
  }

  const applyReassignQuickAction = (): void => {
    const target = agents.find(agent => agent.id === reassignTargetId)
    if (!target) return
    let hitAgents = 0
    const nextDrafts = { ...drafts }
    const nextReasons = { ...aiReasons }
    const nextSelected = { ...selectedIds }
    const nextExpanded = { ...expandedIds }
    const nextEditing = { ...editingIds }
    for (const agent of agents) {
      if (agent.id === target.id) continue
      let text = nextDrafts[agent.id] ?? agent.rolePrompt
      let changed = false
      for (const change of removedChanges) {
        const res1 = replaceMemberNameReferences(text, change.name, target.name, knownNames)
        if (res1.changed) {
          text = res1.text
          changed = true
        }
        if (change.previousName && change.previousName !== change.name) {
          const res2 = replaceMemberNameReferences(text, change.previousName, target.name, knownNames)
          if (res2.changed) {
            text = res2.text
            changed = true
          }
        }
      }
      if (changed) {
        nextDrafts[agent.id] = text
        nextReasons[agent.id] = `已将已移出成员引用改派给「${target.name}」`
        nextSelected[agent.id] = true
        nextExpanded[agent.id] = true
        nextEditing[agent.id] = false
        hitAgents++
      }
    }
    setDrafts(nextDrafts)
    setAiReasons(nextReasons)
    setSelectedIds(nextSelected)
    setExpandedIds(nextExpanded)
    setEditingIds(nextEditing)
    setNotice(hitAgents > 0 ? `已将 ${hitAgents} 位成员中的失效引用改派给「${target.name}」。` : '其他成员草稿中未检测到可改派的失效引用。')
    setError('')
  }

  const resetAllDrafts = (): void => {
    const nextDrafts: Record<string, string> = {}
    const nextSelected: Record<string, boolean> = {}
    for (const agent of agents) {
      nextDrafts[agent.id] = agent.rolePrompt
      nextSelected[agent.id] = false
    }
    setDrafts(nextDrafts)
    setAiReasons({})
    setSelectedIds(nextSelected)
    setEditingIds({})
    setOnlyChanged(false)
    setNotice('已重置为当前已保存的职责提示词。')
    setError('')
  }

  const handleApplyRoleUpdates = (updates: GroupRoleUpdateSuggestion[]): void => {
    const nextDrafts = { ...drafts }
    const nextReasons = { ...aiReasons }
    const nextSelected = { ...selectedIds }
    const nextExpanded = { ...expandedIds }
    const nextEditing = { ...editingIds }
    for (const item of updates) {
      if (!agents.some(agent => agent.id === item.agentId)) continue
      nextDrafts[item.agentId] = item.rolePrompt
      if (item.reason) nextReasons[item.agentId] = item.reason
      nextSelected[item.agentId] = true
      nextExpanded[item.agentId] = true
      nextEditing[item.agentId] = false
    }
    setDrafts(nextDrafts)
    setAiReasons(nextReasons)
    setSelectedIds(nextSelected)
    setExpandedIds(nextExpanded)
    setEditingIds(nextEditing)
    setNotice(`已写入 ${updates.length} 位成员的 AI 建议，请在左侧核对 Diff 后点「应用修改」。`)
    setError('')
  }

  const submit = async (): Promise<void> => {
    if (busy || selectedChangedAgents.length === 0) return
    setBusy(true)
    setError('')
    try {
      await window.api.applyGroupRoleSync(groupId, {
        updates: selectedChangedAgents.map(agent => ({
          agentId: agent.id,
          rolePrompt: drafts[agent.id] ?? agent.rolePrompt,
          expectedUpdatedAt: agent.updatedAt
        })),
        clearPendingChanges: hasPendingChanges ? clearPending : false
      })
      onApplied()
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <span hidden ref={portalMarker} />
    <Dialog.Root open modal onOpenChange={(next, details) => {
      if (next) return
      if (busy) details.cancel()
      else onClose()
    }}>
      {portalContainer ? <Dialog.Portal container={portalContainer}>
        <Dialog.Backdrop className="group-dialog__backdrop" />
        <Dialog.Popup className="group-dialog__popup" aria-label={hasPendingChanges ? '同步成员职责' : '批量调整职责'}>
          <div className={'group-dialog__box group-role-sync__box' + (assistantOpen ? ' is-with-assistant' : '')}>
            <div className="group-dialog__main-pane group-role-sync__main">
              <div className="group-dialog__head">
                <div className="group-dialog__title">
                  <Dialog.Title>{hasPendingChanges ? '同步成员职责' : '批量调整职责'}</Dialog.Title>
                  {brokenCount > 0 ? (
                    <span className="group-role-sync__count-badge is-broken">{brokenCount} 位引用失效</span>
                  ) : null}
                </div>
                <div className="group-role-sync__head-actions">
                  <button
                    type="button"
                    className={'group-dialog__ai-btn' + (assistantOpen ? ' is-active' : '')}
                    disabled={busy}
                    title="打开独立 AI 助手，一次性根据人员变动生成全体成员职责修改建议"
                    onClick={() => setAssistantOpen(open => !open)}
                  >
                    {assistantOpen ? '收起 AI 帮改' : 'AI 帮改'}
                  </button>
                  <button type="button" className="group-dialog__close" aria-label="关闭" disabled={busy} onClick={onClose}>×</button>
                </div>
              </div>

              {hasPendingChanges ? <div className="group-role-sync__changes" role="region" aria-label="近期人员变动">
                <span className="group-role-sync__changes-label">变动：</span>
                {pendingChanges.map(change => (
                  <span key={change.id} className={`group-role-sync__pill is-${change.kind}`}>
                    {change.kind === 'added'
                      ? `+ ${change.name}`
                      : change.kind === 'removed'
                        ? `- ${change.name}`
                        : change.kind === 'role_updated'
                          ? `职责 ${change.name}`
                          : `${change.previousName ?? ''} → ${change.name}`}
                  </span>
                ))}
              </div> : <p className="group-dialog__hint">
                在这里并排预览和编辑本群全部成员的职责提示词，也可点右上角「AI 帮改」统一梳理分工边界与交接链路。
              </p>}

              <div className="group-role-sync__toolbar">
                {renamedChanges.length > 0 ? (
                  <button type="button" className="group-role-sync__tool-btn" disabled={busy} onClick={applyRenamedQuickAction}>
                    替换旧名引用
                  </button>
                ) : null}
                {removedChanges.length > 0 ? <>
                  <button type="button" className="group-role-sync__tool-btn" disabled={busy} onClick={applyRemoveRefsQuickAction}>
                    删掉失效引用
                  </button>
                  {agents.length > 0 ? <div className="group-role-sync__reassign">
                    <span>改派给</span>
                    <select
                      aria-label="选择接替成员"
                      value={reassignTargetId}
                      disabled={busy}
                      onChange={event => setReassignTargetId(event.target.value)}
                    >
                      {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                    </select>
                    <button type="button" className="group-role-sync__tool-btn" disabled={busy} onClick={applyReassignQuickAction}>
                      执行
                    </button>
                  </div> : null}
                </> : null}
                <span className="group-dialog__spacer" />
                {changedIds.size > 0 ? <>
                  <button
                    type="button"
                    className={'group-role-sync__tool-btn' + (onlyChanged ? ' is-active' : '')}
                    onClick={() => setOnlyChanged(value => !value)}
                  >
                    仅看有改动（{changedIds.size}）
                  </button>
                  <button type="button" className="group-role-sync__tool-btn" disabled={busy} onClick={resetAllDrafts}>
                    重置
                  </button>
                </> : null}
              </div>

              {notice ? <p className="group-role-sync__notice" role="status">{notice}</p> : null}
              {error ? <p className="group-dialog__error" role="alert">{error}</p> : null}

              <div className="group-role-sync__list">
                {visibleAgents.length === 0 ? (
                  <p className="group-dialog__hint">当前没有改动中的成员。可点击上方按钮、「AI 帮改」或取消「仅看有改动」手动编辑。</p>
                ) : visibleAgents.map(agent => {
                  const impact = impactById.get(agent.id)
                  const draft = drafts[agent.id] ?? agent.rolePrompt
                  const isChanged = changedIds.has(agent.id)
                  const isChecked = Boolean(selectedIds[agent.id])
                  const isExpanded = Boolean(expandedIds[agent.id])
                  const isEditing = Boolean(editingIds[agent.id]) || !isChanged
                  const reasonText = aiReasons[agent.id] || impact?.reasons[0] || ''
                  const platformLabel = platformById(agent.platformId)?.label ?? agent.platformId
                  const diffLines = isChanged ? computeLineDiff(agent.rolePrompt, draft) : []

                  return <section
                    key={agent.id}
                    className={
                      'group-role-sync__card'
                      + (impact?.severity === 'broken' && !isChanged ? ' is-broken' : '')
                      + (isChanged ? ' is-changed' : '')
                    }
                  >
                    <header className="group-role-sync__card-head">
                      <label className="group-role-sync__card-check">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={busy || !isChanged}
                          aria-label={`应用对 ${agent.name} 的修改`}
                          onChange={event => setSelectedIds(current => ({ ...current, [agent.id]: event.target.checked }))}
                        />
                        <span className="group-agent-dot" style={{ backgroundColor: agent.color }} aria-hidden="true" />
                        <strong>{agent.name}</strong>
                        <small>{platformLabel}</small>
                      </label>
                      {impact?.severity === 'broken' && !isChanged ? (
                        <span className="group-role-sync__tag is-broken">引用已失效</span>
                      ) : isChanged ? (
                        <span className="group-role-sync__tag is-changed">已修改</span>
                      ) : impact?.severity === 'possible' ? (
                        <span className="group-role-sync__tag is-possible">可能受影响</span>
                      ) : (
                        <span className="group-role-sync__tag">无明显引用</span>
                      )}
                      <span className="group-dialog__spacer" />
                      {isChanged && isExpanded ? (
                        <button
                          type="button"
                          className="group-role-sync__link-btn"
                          onClick={() => setEditingIds(current => ({ ...current, [agent.id]: !isEditing }))}
                        >
                          {isEditing ? 'Diff 预览' : '手动编辑'}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="group-role-sync__link-btn"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedIds(current => ({ ...current, [agent.id]: !isExpanded }))}
                      >
                        {isExpanded ? '收起' : '展开'}
                      </button>
                    </header>

                    {isExpanded ? <div className="group-role-sync__card-body">
                      {reasonText ? <p className="group-role-sync__reason">{reasonText}</p> : null}
                      {isEditing ? (
                        <div className="group-role-sync__editor-wrap">
                          <textarea
                            aria-label={`${agent.name} 的职责提示词`}
                            value={draft}
                            maxLength={GROUP_ROLE_PROMPT_MAX}
                            disabled={busy}
                            placeholder="描述该成员在群聊中的职责、边界与交接规则…"
                            onChange={event => {
                              const value = event.target.value
                              const nextChanged = normalizeRolePrompt(value) !== agent.rolePrompt
                              setDrafts(current => ({ ...current, [agent.id]: value }))
                              setSelectedIds(current => ({ ...current, [agent.id]: nextChanged }))
                              if (aiReasons[agent.id]) {
                                setAiReasons(current => {
                                  const copy = { ...current }
                                  delete copy[agent.id]
                                  return copy
                                })
                              }
                            }}
                          />
                          <div className="group-role-sync__editor-meta">
                            <span>{draft.length}/{GROUP_ROLE_PROMPT_MAX}</span>
                            {isChanged ? (
                              <button
                                type="button"
                                className="group-role-sync__link-btn"
                                onClick={() => {
                                  setDrafts(current => ({ ...current, [agent.id]: agent.rolePrompt }))
                                  setSelectedIds(current => ({ ...current, [agent.id]: false }))
                                  setEditingIds(current => ({ ...current, [agent.id]: false }))
                                }}
                              >
                                还原该成员
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ) : (
                        <div className="group-role-sync__diff" role="region" aria-label={`${agent.name} 的改动对比`}>
                          {diffLines.map((line, index) => (
                            <div key={index} className={`group-role-sync__diff-line is-${line.kind}`}>
                              <span className="group-role-sync__diff-sign" aria-hidden="true">
                                {line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}
                              </span>
                              <span className="group-role-sync__diff-text">{line.text || '\u00a0'}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div> : null}
                  </section>
                })}
              </div>

              <div className="group-dialog__footer group-role-sync__footer">
                <div className="group-role-sync__footer-meta">
                  {hasPendingChanges ? (
                    <label className="group-dialog__check">
                      <input
                        type="checkbox"
                        checked={clearPending}
                        disabled={busy}
                        onChange={event => setClearPending(event.target.checked)}
                      />
                      <span>应用后清空成员变动提醒</span>
                    </label>
                  ) : null}
                  <span className="group-dialog__hint">不重置各成员对话，下次发言生效</span>
                </div>
                <span className="group-dialog__spacer" />
                <button type="button" className="group-dialog__btn" disabled={busy} onClick={onClose}>暂不更新</button>
                <button
                  type="button"
                  className="group-dialog__btn is-primary"
                  disabled={busy || selectedChangedAgents.length === 0}
                  onClick={() => void submit()}
                >
                  {busy ? '应用中…' : `应用修改（${selectedChangedAgents.length}）`}
                </button>
              </div>
            </div>

            {assistantOpen ? <GroupAgentAssistantPanel
              groupId={groupId}
              groupTitle={groupTitle}
              groupDispatchMode={groupDispatchMode}
              mode="sync_roles"
              targetPlatformId={agents[0]?.platformId ?? 'chatgpt'}
              existingAgents={assistantAgents}
              editingAgentId={null}
              currentName=""
              currentRolePrompt=""
              rosterChanges={pendingChanges}
              onApplyRoleUpdates={handleApplyRoleUpdates}
              onClose={() => setAssistantOpen(false)}
            /> : null}
          </div>
        </Dialog.Popup>
      </Dialog.Portal> : null}
    </Dialog.Root>
  </>
}
