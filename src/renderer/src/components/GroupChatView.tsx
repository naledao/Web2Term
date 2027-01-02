import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, KeyboardEvent, ReactElement, ReactNode, RefObject } from 'react'
import { platformById } from '@shared/platforms'
import {
  GROUP_MAX_BATCH_BYTES,
  GROUP_MAX_FILES,
  GROUP_MAX_FILE_BYTES,
  GROUP_MAX_RELAY_TURNS_UNLIMITED,
  GROUP_USER_TEXT_MAX,
  findGroupMentionRanges,
  formatGroupAttachmentSize,
  groupMentionQuery,
  isGroupImageMimeType,
  parseGroupMentions
} from '@shared/group-chat'
import { COMPOSER_EXEC_INSERT_MAX, insertTextareaText, planLargeTextPaste, trimPastedLines } from '../composer-paste'
import { analyzeMemberRoleImpacts } from '@shared/group-role-sync'
import { cleanFocusAnswer } from '@shared/focus-chat'
import type {
  AgentGroup,
  GroupAgent,
  GroupAgentRuntimeState,
  GroupAllOrder,
  GroupAttachmentInput,
  GroupDeliveryItem,
  GroupDispatchMode,
  GroupExecutionSummary,
  GroupMessageAttachment,
  GroupRosterChange,
  GroupSnapshot,
  GroupSyncMessageOptions,
  GroupSyncMessageResult
} from '@shared/group-chat'
import { formatHumanVerificationSummary, formatLoginRequiredSummary, formatUsageLimitSummary, humanVerificationLabels } from '@shared/types'
import type { AppTheme, ManagedSessionSummary, PendingQuestion, WorkspaceProject } from '@shared/types'
import { useUpdateDraft } from '../update-drafts'
import {
  clearGroupDraftAndCache,
  consumeGroupSendError,
  getCachedGroupImage,
  getGroupDraftRevision,
  groupComposerDrafts,
  isGroupComposerSending,
  loadGroupImage,
  nextGroupDraftRevision,
  setGroupComposerSending,
  setGroupSendError,
  subscribeGroupComposerSending,
  type GroupDraftFile
} from '../group-drafts'
import ConversationTranscript, { type ConversationTranscriptHandle } from './ConversationTranscript'
import { FOCUS_ICONS, FocusMarkdownPreview } from './FocusChatView'
import WorkspaceIcon from './WorkspaceIcon'
import { GroupAgentDialog, GroupSettingsDialog } from './GroupDialogs'
import GroupRoleSyncDialog from './GroupRoleSyncDialog'
import GroupTeamAssistantDialog from './GroupTeamAssistantDialog'
import ImagePreviewDialog from './ImagePreviewDialog'
import {
  QuestionModal,
  buildQuestionSubmission,
  resolveQuestionAnswer,
  type QuestionShortcut
} from './QuestionModal'
import './GroupChatView.css'
import './AiTerminalPane.css'

const MODE_LABELS: Record<GroupDispatchMode, string> = {
  mention: '仅 @点名',
  round_robin: '顺序轮询',
  auto_relay: '自动接力'
}

const EXEC_STATUS_LABELS: Record<string, string> = {
  pending: '等待确认',
  blocked: '等待确认',
  running: '执行中',
  done: '已完成',
  failed: '失败',
  timeout: '超时',
  interrupted: '已中断',
  skipped: '已跳过'
}

const DELIVERY_STATUS_LABELS: Record<string, string> = {
  queued: '排队中',
  waiting: '等待资源',
  sending: '发送中',
  working: '生成中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

function renderMentionText(
  text: string,
  agents: ReadonlyArray<Pick<GroupAgent, 'id' | 'name' | 'color'>>,
  className: string
): ReactNode {
  const ranges = findGroupMentionRanges(text, agents)
  if (!ranges.length) return text
  const colorById = new Map(agents.map(agent => [agent.id, agent.color]))
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor) nodes.push(text.slice(cursor, range.start))
    const color = range.agentId ? colorById.get(range.agentId) : undefined
    nodes.push(
      <mark key={range.start} className={className}
        style={color ? ({ '--mention-color': color } as CSSProperties) : undefined}>
        {text.slice(range.start, range.end)}
      </mark>
    )
    cursor = range.end
  }
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

function cleanError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    ''
  )
}

function ExecutionCard({ groupId, sessionId, exec, canApprove, onError }: {
  groupId: string
  sessionId: string
  exec: GroupExecutionSummary
  canApprove: boolean
  onError(message: string): void
}): ReactElement {
  const isPending = exec.status === 'pending' || exec.status === 'blocked'
  const [busy, setBusy] = useState(false)
  const act = async (action: 'run' | 'skip'): Promise<void> => {
    setBusy(true)
    try {
      if (action === 'run') await window.api.runGroupExecution(groupId, sessionId, exec.messageId)
      else await window.api.skipGroupExecution(groupId, sessionId, exec.messageId)
    } catch (cause) {
      onError(cleanError(cause))
    } finally {
      setBusy(false)
    }
  }
  return <div className={'focus-execution' + (isPending ? ' focus-execution--attention' : '')}>
    <div className="focus-execution__head">
      <strong>{exec.description || (exec.kind === 'read_files' ? '读取文件' : '执行命令')}</strong>
      {exec.targetLabel ? <span className="mounted-terminal-badge" title={`执行目标：${exec.targetLabel}`}>{exec.targetLabel}</span> : null}
      <span>{EXEC_STATUS_LABELS[exec.status] ?? exec.status}</span>
    </div>
    {isPending && exec.command ? <pre>{exec.command}</pre> : null}
    {((!isPending && exec.command) || exec.outputPreview) ? <details>
      <summary>查看命令与输出{exec.exitCode !== null ? ' · 退出码 ' + exec.exitCode : ''}</summary>
      {!isPending && exec.command ? <pre>{exec.command}</pre> : null}
      {exec.outputPreview ? <pre className="focus-execution__output">{exec.outputPreview}</pre> : null}
    </details> : null}
    {isPending && canApprove ? <div className="focus-chat__actions">
      <button type="button" disabled={busy} onClick={() => void act('run')}>运行</button>
      <button type="button" disabled={busy} onClick={() => void act('skip')}>跳过</button>
    </div> : null}
  </div>
}

function formatRosterChangePillLabel(change: GroupRosterChange): string {
  if (change.kind === 'added') return `+ ${change.name}`
  if (change.kind === 'removed') return `- ${change.name}`
  if (change.kind === 'role_updated') return `职责 ${change.name}`
  return `${change.previousName ?? ''} → ${change.name}`.trim()
}

export function GroupTabStrip({ snapshot, activeAgentSessionId, onSelectView, onAddAgent, actions }: {
  snapshot: GroupSnapshot
  activeAgentSessionId: string | null
  onSelectView(agentSessionId: string | null): void
  onAddAgent?(): void
  actions?: ReactNode
}): ReactElement {
  const stateByAgent = useMemo(() => new Map(snapshot.agentStates.map(state => [state.agentId, state])), [snapshot.agentStates])
  const pendingChanges = snapshot.group.pendingRosterChanges ?? []
  const brokenRoleCount = useMemo(
    () => pendingChanges.length > 0 && snapshot.agents.length > 0
      ? analyzeMemberRoleImpacts(snapshot.agents, pendingChanges).filter(item => item.severity === 'broken').length
      : 0,
    [snapshot.agents, pendingChanges]
  )
  return <header className="group-toolbar">
    <div className="chat-view-switch group-tabs" role="tablist" aria-label="群聊与成员视图切换">
      <button type="button" role="tab" aria-selected={activeAgentSessionId === null} onClick={() => onSelectView(null)}>
        <span>群聊</span>
        {snapshot.agents.length > 0 && pendingChanges.length > 0 ? (
          <span
            className={'group-tab-sync ' + (brokenRoleCount > 0 ? 'is-broken' : 'is-pending')}
            title={brokenRoleCount > 0
              ? `${brokenRoleCount} 位成员职责引用已失效，请切回群聊同步职责`
              : `${pendingChanges.length} 项成员或职责变动待同步`}
            aria-label={brokenRoleCount > 0
              ? `${brokenRoleCount} 位成员职责引用已失效`
              : `${pendingChanges.length} 项职责待同步`}
          >
            {brokenRoleCount > 0 ? `!${brokenRoleCount}` : pendingChanges.length}
          </span>
        ) : null}
      </button>
      {snapshot.agents.map(agent => {
        const state = stateByAgent.get(agent.id)
        const pending = state?.pendingExecutions.length ?? 0
        const hasQuestion = Boolean(state?.pendingQuestion)
        const usageLimit = state?.usageLimit ?? null
        const limitSummary = usageLimit ? formatUsageLimitSummary(usageLimit, platformById(agent.platformId)?.label ?? agent.platformId) : ''
        const humanVerification = state?.humanVerification ?? null
        const verifyLabels = humanVerification ? humanVerificationLabels(humanVerification) : null
        const verifySummary = humanVerification ? formatHumanVerificationSummary(platformById(agent.platformId)?.label ?? agent.platformId, humanVerification) : ''
        const loginRequired = state?.loginRequired ?? null
        const loginSummary = loginRequired ? formatLoginRequiredSummary(platformById(agent.platformId)?.label ?? agent.platformId) : ''
        return <button key={agent.id} type="button" role="tab" aria-selected={activeAgentSessionId === agent.sessionId}
          title={agent.name + ' · ' + (platformById(agent.platformId)?.label ?? agent.platformId) + (loginSummary ? `（${loginSummary}）` : state?.taskRunning ? '（工作中）' : '') + (verifySummary ? `（${verifySummary}）` : '') + (hasQuestion ? '（待回答）' : '') + (limitSummary ? `（${limitSummary}）` : '')}
          onClick={() => onSelectView(agent.sessionId)}>
          <span className="group-agent-dot" style={{ backgroundColor: agent.color }} aria-hidden="true" />
          <span className="group-tab-name">{agent.name}</span>
          {state?.taskRunning && !loginRequired ? <span className="group-tab-live" aria-label="工作中">
            <span className="group-tab-live__spinner" aria-hidden="true" />
            <span>工作中</span>
          </span> : null}
          {loginRequired ? <span className="group-tab-verify" role="alert" aria-label={loginSummary} title={`${loginSummary}\n当前页面：${loginRequired.host}${loginRequired.path}`}>需登录</span> : null}
          {humanVerification ? <span className="group-tab-verify" role="alert" aria-label={verifySummary} title={`${verifySummary}\n${humanVerification.message}`}>{verifyLabels!.tab}</span> : null}
          {usageLimit ? <span className="group-tab-limit" aria-label={limitSummary} title={`${limitSummary}\n${usageLimit.message}`}>额度已满</span> : null}
          {hasQuestion ? <span className="group-tab-question" aria-label="等待回答" title="等待回答">?</span> : null}
          {pending > 0 ? <span className="group-tab-count" aria-label={pending + ' 条待确认请求'}>{pending}</span> : null}
        </button>
      })}
    </div>
    <span className="group-preview-badge" title="多 Agent 群聊为预览功能，部分调度与交互仍在完善中">预览功能</span>
    <div className="group-toolbar__actions">
      {onAddAgent ? <button type="button" className="group-toolbar__button" aria-label="添加 Agent" title="添加 Agent" onClick={onAddAgent}>
        <WorkspaceIcon name="Plus" />
      </button> : null}
      {actions}
    </div>
  </header>
}

function GroupQueue({ active, onCancel, onSelect }: {
  active: GroupDeliveryItem[]
  onCancel(id: string): void
  onSelect(messageId: string): void
}): ReactElement | null {
  const [open, setOpen] = useState(false)
  if (!active.length) return null
  const runningCount = active.filter(item => item.status === 'sending' || item.status === 'working').length
  const waitingCount = active.filter(item => item.status === 'waiting').length
  const queuedCount = active.filter(item => item.status === 'queued').length
  const summaryParts: string[] = []
  if (runningCount > 0) summaryParts.push(`${runningCount} 进行中`)
  if (waitingCount > 0) summaryParts.push(`${waitingCount} 等待`)
  if (queuedCount > 0) summaryParts.push(`${queuedCount} 排队`)
  const peekText = active.length > 1
    ? summaryParts.join(' · ')
    : `${active[0].agentName} · ${active[0].waitingReason || DELIVERY_STATUS_LABELS[active[0].status]}`
  return <section className={'focus-queue' + (open ? '' : ' is-collapsed')} aria-label="群聊派发队列">
    <button type="button" className="focus-queue__head" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="focus-queue__dot" aria-hidden="true" />
      <span className="focus-queue__title">派发任务</span>
      <span className="focus-queue__count">{active.length}</span>
      <span className="focus-queue__peek">{peekText}</span>
      <span className="focus-queue__chevron"><WorkspaceIcon name="ChevronDown" size={13} /></span>
    </button>
    {open ? <ul className="focus-queue__list">{active.map(item => <li key={item.id} className="focus-queue__item">
      <button type="button" className="focus-queue__body group-queue__jump"
        title={`定位到「${item.agentName}」的对应消息`}
        onClick={() => onSelect(item.messageId)}>
        <span className="focus-queue__text">{item.agentName} · {DELIVERY_STATUS_LABELS[item.status]}</span>
        {item.waitingReason ? <span className="focus-queue__meta">{item.waitingReason}</span> : null}
      </button>
      <div className="focus-queue__actions">
        <button type="button" onClick={() => onCancel(item.id)}>取消</button>
      </div>
    </li>)}</ul> : null}
  </section>
}

interface RecipientOption {
  id: string
  name: string
  color?: string
  detail: string
}

const GROUP_FALLBACK_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.doc': 'application/msword',
  '.xls': 'application/vnd.ms-excel',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.rtf': 'application/rtf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.ipynb': 'application/json',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.toml': 'text/plain',
  '.ini': 'text/plain',
  '.conf': 'text/plain',
  '.env': 'text/plain',
  '.log': 'text/plain',
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.js': 'text/javascript',
  '.jsx': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.vue': 'text/plain',
  '.svelte': 'text/plain',
  '.py': 'text/x-python',
  '.go': 'text/plain',
  '.rs': 'text/plain',
  '.java': 'text/plain',
  '.kt': 'text/plain',
  '.c': 'text/plain',
  '.h': 'text/plain',
  '.cpp': 'text/plain',
  '.hpp': 'text/plain',
  '.cs': 'text/plain',
  '.rb': 'text/plain',
  '.php': 'text/plain',
  '.sh': 'text/plain',
  '.ps1': 'text/plain',
  '.sql': 'text/plain'
}

function inferGroupMimeType(file: File): string {
  if (file.type && /^[\w.+-]+\/[\w.+-]+$/.test(file.type)) return file.type
  const match = /(\.[a-z0-9]{1,10})$/i.exec(file.name)
  if (match) {
    const mapped = GROUP_FALLBACK_MIME[match[1].toLowerCase()]
    if (mapped) return mapped
  }
  return 'application/octet-stream'
}

function encodeGroupFile(file: File): Promise<GroupAttachmentInput> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`读取附件「${file.name || '未命名'}」失败，请重新添加。`))
    reader.onabort = () => reject(new Error(`读取附件「${file.name || '未命名'}」已取消。`))
    reader.onload = () => {
      const data = String(reader.result ?? '')
      const index = data.indexOf(',')
      if (index < 0) {
        reject(new Error(`读取附件「${file.name || '未命名'}」失败，请重新添加。`))
        return
      }
      const mimeType = inferGroupMimeType(file)
      const extFromMime = mimeType.startsWith('image/') ? '.' + mimeType.split('/')[1].replace('+xml', '').replace('jpeg', 'jpg') : ''
      const rawName = (file.name || (extFromMime ? `image${extFromMime}` : 'attachment')).replace(/[\\/\u0000-\u001f]/g, '_').trim()
      const fileName = (rawName || 'attachment').slice(0, 240)
      resolve({
        fileName,
        mimeType,
        sizeBytes: file.size,
        dataBase64: data.slice(index + 1)
      })
    }
    reader.readAsDataURL(file)
  })
}

function GroupDraftFilePreview({ file, onPreview }: {
  file: File
  onPreview(source: string, name: string): void
}): ReactElement {
  const [source, setSource] = useState('')
  const image = isGroupImageMimeType(inferGroupMimeType(file))
  useEffect(() => {
    if (!image) return
    const url = URL.createObjectURL(file)
    setSource(url)
    return () => URL.revokeObjectURL(url)
  }, [file, image])
  if (!image || !source) {
    return <span className="focus-draft-file__icon" aria-hidden="true"><WorkspaceIcon name="FileText" size={20} /></span>
  }
  return <button type="button" className="focus-draft-file__thumb" onClick={() => onPreview(source, file.name)}
    aria-label={'预览图片 ' + file.name} title="点击查看大图">
    <img src={source} alt={file.name} />
  </button>
}

function GroupImageAttachmentCard({ groupId, attachment, onPreview }: {
  groupId: string
  attachment: GroupMessageAttachment
  onPreview(source: string, name: string): void
}): ReactElement {
  const [src, setSrc] = useState<string | null>(() => getCachedGroupImage(attachment.id))
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    const cached = getCachedGroupImage(attachment.id)
    if (cached) {
      setSrc(cached)
      setMissing(false)
      return
    }
    let cancelled = false
    setSrc(null)
    setMissing(false)
    void loadGroupImage(groupId, attachment.id).then(value => {
      if (cancelled) return
      if (value) setSrc(value)
      else setMissing(true)
    }).catch(() => {
      if (!cancelled) setMissing(true)
    })
    return () => { cancelled = true }
  }, [groupId, attachment.id])

  if (src) {
    return <button type="button" className="group-msg-image-btn" onClick={() => onPreview(src, attachment.fileName)}
      aria-label={'预览图片 ' + attachment.fileName} title={`${attachment.fileName} · 点击查看大图`}>
      <img src={src} alt={attachment.fileName || '图片附件'} loading="lazy" />
    </button>
  }
  return <div className="group-msg-image-missing" title={attachment.fileName}>
    <WorkspaceIcon name="FileText" size={16} />
    <span>{missing ? '图片已丢失' : '加载中…'}</span>
  </div>
}

function GroupMessageAttachmentList({ groupId, attachments, onPreview }: {
  groupId: string
  attachments: readonly GroupMessageAttachment[]
  onPreview(source: string, name: string): void
}): ReactElement | null {
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [saveError, setSaveError] = useState('')
  if (!attachments.length) return null
  const images = attachments.filter(item => item.kind === 'image')
  const files = attachments.filter(item => item.kind !== 'image')
  const saveFile = async (attachment: GroupMessageAttachment): Promise<void> => {
    setSavingIds(prev => {
      const next = new Set(prev)
      next.add(attachment.id)
      return next
    })
    setSaveError('')
    try {
      const result = await window.api.saveGroupAttachment(attachment.id)
      if (!result.ok && !result.cancelled) setSaveError(result.error || '保存附件失败。')
    } catch (cause) {
      setSaveError(cleanError(cause) || '保存附件失败。')
    } finally {
      setSavingIds(prev => {
        if (!prev.has(attachment.id)) return prev
        const next = new Set(prev)
        next.delete(attachment.id)
        return next
      })
    }
  }
  return <div className="group-msg-attachments">
    {images.length > 0 ? <div className="group-msg-images" aria-label="图片附件">
      {images.map(att => <GroupImageAttachmentCard key={att.id} groupId={groupId} attachment={att} onPreview={onPreview} />)}
    </div> : null}
    {files.length > 0 ? <div className="group-msg-files" aria-label="文件附件">
      {files.map(att => <div key={att.id} className="group-msg-file">
        <span className="group-msg-file__icon" aria-hidden="true"><WorkspaceIcon name="FileText" size={16} /></span>
        <span className="group-msg-file__meta" title={att.fileName}>
          <strong>{att.fileName}</strong>
          <small>{formatGroupAttachmentSize(att.sizeBytes)}</small>
        </span>
        <button type="button" className="group-msg-file__save" disabled={savingIds.has(att.id)}
          onClick={() => void saveFile(att)}>
          {savingIds.has(att.id) ? '保存中…' : '另存为'}
        </button>
      </div>)}
    </div> : null}
    {saveError ? <div className="group-msg-attachments__error" role="alert">
      <span>{saveError}</span>
      <button type="button" onClick={() => setSaveError('')}>关闭</button>
    </div> : null}
  </div>
}

function GroupComposer({ group, agents, active, error, onError, onSelectDelivery, onPreviewImage, onDraftStateChange }: {
  group: AgentGroup
  agents: GroupAgent[]
  active: GroupDeliveryItem[]
  error: string
  onError(message: string): void
  onSelectDelivery(messageId: string): void
  onPreviewImage(source: string, name: string): void
  onDraftStateChange?(hasDraft: boolean): void
}): ReactElement {
  const initialDraft = groupComposerDrafts.get(group.id)
  const [draft, setDraft] = useState(() => initialDraft?.text ?? '')
  const [draftFiles, setDraftFiles] = useState<GroupDraftFile[]>(() => initialDraft?.files ?? [])
  const [caret, setCaret] = useState(-1)
  const [selectedIds, setSelectedIds] = useState<string[]>(() => initialDraft?.selectedIds ?? [])
  const [everyone, setEveryone] = useState(() => initialDraft?.everyone ?? false)
  const [dispatchOrderOverride, setDispatchOrderOverride] = useState<GroupAllOrder | null>(() => initialDraft?.dispatchOrderOverride ?? null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [sending, setSending] = useState(() => isGroupComposerSending(group.id))
  const [stopping, setStopping] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [pasteNotice, setPasteNotice] = useState('')
  const composer = useRef<HTMLFormElement>(null)
  useEffect(() => { setPasteNotice('') }, [group.id])
  const input = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const filesRef = useRef<GroupDraftFile[]>(draftFiles)
  filesRef.current = draftFiles
  const mountedRef = useRef(true)
  const lastPersistedRef = useRef({
    text: initialDraft?.text ?? '',
    fileIds: (initialDraft?.files ?? []).map(item => item.id).join(','),
    selectedIds: (initialDraft?.selectedIds ?? []).join(','),
    everyone: initialDraft?.everyone ?? false,
    dispatchOrderOverride: initialDraft?.dispatchOrderOverride ?? null
  })
  const dragDepthRef = useRef(0)
  const mirror = useRef<HTMLDivElement>(null)
  const mirrorInner = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLDivElement>(null)
  const listId = useId()
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  useEffect(() => {
    const sync = (): void => {
      const nextSending = isGroupComposerSending(group.id)
      setSending(nextSending)
      const persistedError = consumeGroupSendError(group.id)
      if (persistedError) onError(persistedError)
      if (!nextSending && !groupComposerDrafts.has(group.id)) {
        lastPersistedRef.current = { text: '', fileIds: '', selectedIds: '', everyone: false, dispatchOrderOverride: null }
        filesRef.current = []
        setDraft('')
        setDraftFiles([])
        setCaret(-1)
        setSelectedIds([])
        setEveryone(false)
        setDispatchOrderOverride(null)
        setPickerOpen(false)
      }
    }
    const unsubscribe = subscribeGroupComposerSending(group.id, sync)
    sync()
    return unsubscribe
  }, [group.id, onError])
  useEffect(() => {
    const nextSignature = {
      text: draft,
      fileIds: draftFiles.map(item => item.id).join(','),
      selectedIds: selectedIds.join(','),
      everyone,
      dispatchOrderOverride
    }
    const prev = lastPersistedRef.current
    const changed = prev.text !== nextSignature.text ||
      prev.fileIds !== nextSignature.fileIds ||
      prev.selectedIds !== nextSignature.selectedIds ||
      prev.everyone !== nextSignature.everyone ||
      prev.dispatchOrderOverride !== nextSignature.dispatchOrderOverride
    if (!changed) {
      onDraftStateChange?.(Boolean(draft.trim() || draftFiles.length > 0))
      return
    }
    lastPersistedRef.current = nextSignature
    const empty = !draft && !draftFiles.length && !selectedIds.length && !everyone && dispatchOrderOverride === null
    nextGroupDraftRevision(group.id)
    if (empty) groupComposerDrafts.delete(group.id)
    else groupComposerDrafts.set(group.id, { text: draft, files: draftFiles, selectedIds, everyone, dispatchOrderOverride })
    onDraftStateChange?.(Boolean(draft.trim() || draftFiles.length > 0))
  }, [group.id, draft, draftFiles, selectedIds, everyone, dispatchOrderOverride, onDraftStateChange])
  useEffect(() => {
    if (!dragOver) return
    const resetDrag = (): void => {
      dragDepthRef.current = 0
      setDragOver(false)
    }
    window.addEventListener('dragend', resetDrag)
    window.addEventListener('drop', resetDrag)
    window.addEventListener('blur', resetDrag)
    return () => {
      window.removeEventListener('dragend', resetDrag)
      window.removeEventListener('drop', resetDrag)
      window.removeEventListener('blur', resetDrag)
    }
  }, [dragOver])
  const syncMirror = (): void => {
    const field = input.current
    const frame = mirror.current
    const inner = mirrorInner.current
    if (!field || !frame || !inner) return
    frame.style.width = field.clientWidth + 'px'
    inner.style.transform = `translate3d(${-field.scrollLeft}px, ${-field.scrollTop}px, 0)`
  }
  useLayoutEffect(() => {
    syncMirror()
  }, [draft, draftFiles.length, agents.length])
  useLayoutEffect(() => {
    const field = input.current
    if (!field || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncMirror)
    observer.observe(field)
    return () => observer.disconnect()
  }, [group.id, agents.length > 0])
  const addFiles = (incoming: File[]): void => {
    if (!incoming.length || sending || !agents.length) return
    const current = filesRef.current
    if (current.length + incoming.length > GROUP_MAX_FILES) {
      onError(`每条消息最多添加 ${GROUP_MAX_FILES} 个附件。`)
      return
    }
    if (incoming.some(file => !file.size || file.size > GROUP_MAX_FILE_BYTES)) {
      onError('附件不能为空，单个附件不能超过 20 MB。')
      return
    }
    if ([...current.map(item => item.file), ...incoming].reduce((sum, file) => sum + file.size, 0) > GROUP_MAX_BATCH_BYTES) {
      onError('本条消息的附件合计不能超过 25 MB。')
      return
    }
    const added = incoming.map(file => ({ id: crypto.randomUUID(), file }))
    const next = [...current, ...added]
    filesRef.current = next
    setDraftFiles(next)
    onError('')
  }
  const removeFile = (id: string): void => {
    if (sending) return
    const next = filesRef.current.filter(item => item.id !== id)
    filesRef.current = next
    setDraftFiles(next)
  }
  const insertTextAtCursor = (field: HTMLTextAreaElement, text: string): void => {
    insertTextareaText(field, text, (nextValue, nextCaret) => {
      setDraft(nextValue)
      setCaret(nextCaret)
      setMentionIndex(0)
      setPickerOpen(false)
      if (text && group.dispatchMode === 'auto_relay') window.api.notifyGroupComposerTyping(group.id)
    }, GROUP_USER_TEXT_MAX)
  }
  const hasPayload = Boolean(draft.trim() || draftFiles.length > 0)
  const highlightedDraft = useMemo(() => renderMentionText(draft, agents, 'group-mention-mark'), [draft, agents])
  const parsedMentions = useMemo(() => parseGroupMentions(draft, agents), [draft, agents])
  const multiTargetCount = everyone || parsedMentions.mentionAll
    ? agents.filter(agent => !agent.muted).length
    : new Set([...selectedIds, ...parsedMentions.agentIds]).size
  const effectiveDispatchOrder: GroupAllOrder = dispatchOrderOverride ?? group.allOrder
  const mention = !pickerOpen && agents.length ? groupMentionQuery(draft, caret) : null
  const recipientOptions = useMemo<RecipientOption[]>(() => [
    { id: '', name: '全体', detail: effectiveDispatchOrder === 'parallel' ? '并行' : '串行' },
    ...agents.map(agent => ({
      id: agent.id,
      name: agent.name,
      color: agent.color,
      detail: (platformById(agent.platformId)?.label ?? agent.platformId) + (agent.muted ? ' · 静音' : '')
    }))
  ], [agents, effectiveDispatchOrder])
  const options = mention?.query ? recipientOptions.filter(option =>
    (option.name + ' ' + option.detail).toLowerCase().includes(mention.query)
  ) : recipientOptions
  const activeIndex = Math.min(mentionIndex, options.length - 1)
  const menuOpen = agents.length > 0 && (pickerOpen || (!!mention && options.length > 0))
  const recipients = everyone ? recipientOptions.slice(0, 1) : recipientOptions.filter(option => selectedIds.includes(option.id))

  useEffect(() => {
    const menu = picker.current
    if (!menuOpen || !menu) return
    menu.showPopover()
    const closeOnOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !composer.current?.contains(event.target)) {
        setPickerOpen(false)
        setCaret(-1)
      }
    }
    document.addEventListener('pointerdown', closeOnOutside)
    return () => {
      menu.hidePopover()
      document.removeEventListener('pointerdown', closeOnOutside)
    }
  }, [menuOpen])

  useEffect(() => {
    if (pickerOpen) picker.current?.querySelector('button')?.focus()
  }, [pickerOpen])

  const insertMention = (option: RecipientOption): void => {
    if (!mention) return
    const replacement = '@' + option.name + ' '
    const nextCaret = mention.start + replacement.length
    setDraft(draft.slice(0, mention.start) + replacement + draft.slice(mention.end))
    setCaret(nextCaret)
    requestAnimationFrame(() => input.current?.setSelectionRange(nextCaret, nextCaret))
  }
  const toggleRecipient = (id: string): void => {
    if (id === '') {
      setEveryone(value => !value)
      setSelectedIds([])
    } else {
      setEveryone(false)
      setSelectedIds(current => current.includes(id) ? current.filter(candidate => candidate !== id) : [...current, id])
    }
  }
  const send = async (): Promise<void> => {
    if (sending || isGroupComposerSending(group.id) || !agents.length || !hasPayload) return
    if (!everyone && recipients.length !== selectedIds.length) {
      setSelectedIds(recipients.map(option => option.id))
      onError('部分点名成员已移出群聊，请重新确认收件成员。')
      return
    }
    const submittedGroupId = group.id
    const submittedRevision = getGroupDraftRevision(submittedGroupId)
    const submittedText = draft
    const submittedFiles = draftFiles
    const submittedEveryone = everyone
    const submittedTargetIds = everyone ? [] : recipients.map(option => option.id)
    const submittedOrder = multiTargetCount > 1 ? effectiveDispatchOrder : undefined
    setGroupSendError(submittedGroupId, '')
    setGroupComposerSending(submittedGroupId, true)
    onError('')
    setPasteNotice('')
    try {
      const files = submittedFiles.length > 0
        ? await Promise.all(submittedFiles.map(item => encodeGroupFile(item.file)))
        : undefined
      await window.api.sendGroupMessage(submittedGroupId, {
        text: submittedText,
        targetAll: submittedEveryone,
        targetAgentIds: submittedTargetIds,
        ...(submittedOrder ? { dispatchOrder: submittedOrder } : {}),
        ...(files?.length ? { files } : {})
      })
      if (getGroupDraftRevision(submittedGroupId) === submittedRevision) {
        groupComposerDrafts.delete(submittedGroupId)
        nextGroupDraftRevision(submittedGroupId)
        if (mountedRef.current) {
          lastPersistedRef.current = { text: '', fileIds: '', selectedIds: '', everyone: false, dispatchOrderOverride: null }
          filesRef.current = []
          setDraft('')
          setDraftFiles([])
          setCaret(-1)
          setSelectedIds([])
          setEveryone(false)
          setDispatchOrderOverride(null)
          setPickerOpen(false)
        }
      }
    } catch (cause) {
      const message = cleanError(cause)
      setGroupSendError(submittedGroupId, message)
      if (mountedRef.current) onError(message)
    } finally {
      setGroupComposerSending(submittedGroupId, false)
    }
  }
  const cancel = async (id?: string): Promise<void> => {
    onError('')
    if (id === undefined) setStopping(true)
    try {
      if (id === undefined) await window.api.stopAllInGroup(group.id)
      else await window.api.cancelGroupDelivery(group.id, id)
    } catch (cause) { onError(cleanError(cause)) }
    finally { if (id === undefined) setStopping(false) }
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (mention && options.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setMentionIndex((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
        return
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        event.preventDefault()
        insertMention(options[activeIndex])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setCaret(-1)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void send()
    }
  }
  const hasDraggedFiles = (event: DragEvent<HTMLFormElement>): boolean =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files')
  const handleDragEnter = (event: DragEvent<HTMLFormElement>): void => {
    if (!agents.length || !hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepthRef.current += 1
    if (!dragOver) setDragOver(true)
  }
  const handleDragOver = (event: DragEvent<HTMLFormElement>): void => {
    if (!agents.length || !hasDraggedFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }
  const handleDragLeave = (event: DragEvent<HTMLFormElement>): void => {
    if (!hasDraggedFiles(event)) return
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }
  const handleDrop = (event: DragEvent<HTMLFormElement>): void => {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDragOver(false)
    if (!agents.length || sending) return
    addFiles([...event.dataTransfer.files])
  }

  return <div className="focus-chat__bottom">
    {error ? <div className="focus-chat__error" role="alert">{error}</div> : null}
    {pasteNotice ? <div className="focus-chat__notice" role="status">{pasteNotice}<button type="button" onClick={() => setPasteNotice('')}>知道了</button></div> : null}
    <GroupQueue active={active} onCancel={id => void cancel(id)} onSelect={onSelectDelivery} />
    <form ref={composer}
      className={'focus-composer' + (active.length ? ' has-queue' : '') + (dragOver ? ' is-dragover' : '')}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onSubmit={event => { event.preventDefault(); void send() }}>
      {menuOpen ? <div ref={picker} popover="manual" className="focus-skills group-recipient-menu" id={listId}
        role={pickerOpen ? 'group' : 'listbox'} aria-label="点名成员"
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          setPickerOpen(false)
          input.current?.focus()
        }}>
        {options.map((option, index) => <button key={option.id} type="button" className="focus-skills__item"
          id={listId + '-' + index}
          role={pickerOpen ? undefined : 'option'} tabIndex={pickerOpen ? undefined : -1}
          aria-pressed={pickerOpen ? (option.id ? selectedIds.includes(option.id) : everyone) : undefined}
          aria-selected={pickerOpen ? undefined : index === activeIndex}
          onMouseDown={event => { if (!pickerOpen) event.preventDefault() }}
          onPointerMove={event => { if (!pickerOpen && (event.movementX || event.movementY)) setMentionIndex(index) }}
          onClick={() => { if (pickerOpen) toggleRecipient(option.id); else insertMention(option) }}>
          {option.color ? <span className="group-agent-dot" style={{ backgroundColor: option.color }} /> : <span aria-hidden="true">@</span>}
          <span className="focus-skills__body"><strong>{option.name}</strong><small>{option.detail}</small></span>
          {pickerOpen && (option.id ? selectedIds.includes(option.id) : everyone) ? <WorkspaceIcon name="Check" size={14} /> : null}
        </button>)}
        {pickerOpen ? <div className="focus-chat__actions group-recipient-menu__footer">
          <button type="button" onClick={() => { setPickerOpen(false); input.current?.focus() }}>完成</button>
        </div> : null}
      </div> : null}
      {draftFiles.length > 0 ? <div className="focus-composer__files" aria-label="待发送附件">{draftFiles.map(item =>
        <div className="focus-draft-file" key={item.id}>
          <GroupDraftFilePreview file={item.file} onPreview={onPreviewImage} />
          <span className="focus-draft-file__name" title={item.file.name}>
            {item.file.name}
            <small>{formatGroupAttachmentSize(item.file.size)} · {sending ? '保存并发送中…' : '待发送'}</small>
          </span>
          <button type="button" disabled={sending} aria-label={'移除附件 ' + item.file.name} onClick={() => removeFile(item.id)}>×</button>
        </div>
      )}</div> : null}
      <div className="group-composer__input-wrap">
        <div ref={mirror} className="group-composer__mirror" aria-hidden="true">
          <div ref={mirrorInner} className="group-composer__mirror-inner">
            {highlightedDraft}{draft.endsWith('\n') ? '\u200b' : null}
          </div>
        </div>
        <textarea ref={input} aria-label="群聊消息"
          aria-controls={menuOpen && !pickerOpen ? listId : undefined}
          aria-activedescendant={menuOpen && !pickerOpen ? listId + '-' + activeIndex : undefined}
          value={draft} maxLength={GROUP_USER_TEXT_MAX} rows={2} disabled={!agents.length} readOnly={sending}
          placeholder={agents.length ? '描述你想完成的任务… 输入 @ 点名，可粘贴或拖拽图片/文件' : '添加 Agent 后即可发送消息'}
          onChange={event => {
            const rawValue = event.target.value
            const value = rawValue.length > GROUP_USER_TEXT_MAX ? rawValue.slice(0, GROUP_USER_TEXT_MAX) : rawValue
            setDraft(value)
            setCaret(Math.min(event.target.selectionStart, value.length))
            setMentionIndex(0)
            setPickerOpen(false)
            if (value.length > draft.length && group.dispatchMode === 'auto_relay') window.api.notifyGroupComposerTyping(group.id)
          }}
          onPaste={event => {
            const files = [...event.clipboardData.files]
            const pastedFiles = files.length
              ? files
              : [...event.clipboardData.items]
                  .filter(item => item.kind === 'file')
                  .flatMap(item => { const file = item.getAsFile(); return file ? [file] : [] })
            const raw = event.clipboardData.getData('text/plain')
            const text = trimPastedLines(raw)
            const field = event.currentTarget
            const currentFiles = filesRef.current
            const pastedBytes = pastedFiles.reduce((sum, file) => sum + file.size, 0)
            const currentBytes = currentFiles.reduce((sum, item) => sum + item.file.size, 0)
            const plan = text
              ? planLargeTextPaste({
                  currentValue: field.value,
                  selectionStart: field.selectionStart ?? field.value.length,
                  selectionEnd: field.selectionEnd ?? field.value.length,
                  pastedText: text,
                  maxLength: GROUP_USER_TEXT_MAX,
                  canAttachFile: agents.length > 0 && !sending,
                  attachUnavailableReason: sending ? '当前正在发送，暂不可添加附件' : undefined,
                  remainingFileSlots: GROUP_MAX_FILES - currentFiles.length - pastedFiles.length,
                  remainingFileBytes: GROUP_MAX_BATCH_BYTES - currentBytes - pastedBytes,
                  maxFileBytes: GROUP_MAX_FILE_BYTES,
                  existingFileNames: [...currentFiles.map(item => item.file.name), ...pastedFiles.map(file => file.name)]
                })
              : null

            if (!pastedFiles.length && plan?.kind === 'insert' && plan.text === raw && raw.length <= COMPOSER_EXEC_INSERT_MAX) {
              return
            }
            event.preventDefault()
            if (pastedFiles.length && sending) {
              onError('当前正在发送，请等待完成后再粘贴附件。')
              return
            }
            if (plan?.kind === 'attach') {
              const textFile = new File([plan.text], plan.fileName, { type: 'text/plain' })
              addFiles([...pastedFiles, textFile])
              setPasteNotice(plan.notice)
              return
            }
            if (pastedFiles.length) addFiles(pastedFiles)
            if (plan && plan.text) insertTextAtCursor(field, plan.text)
            if (plan?.notice) setPasteNotice(plan.notice)
          }}
          onScroll={syncMirror}
          onSelect={event => { if (!pickerOpen) setCaret(event.currentTarget.selectionStart) }}
          onKeyDown={handleKeyDown} />
      </div>
      <input ref={fileInput} type="file" multiple hidden
        onChange={event => { addFiles([...event.currentTarget.files ?? []]); event.currentTarget.value = '' }} />
      <div className="focus-composer__tools">
        <div className="focus-composer__left">
          <button type="button" className="focus-composer__attachment" disabled={!agents.length || sending}
            onClick={() => fileInput.current?.click()} title={`添加图片或附件（最多 ${GROUP_MAX_FILES} 个，也可粘贴截图或拖拽上传）`}>
            <WorkspaceIcon name="Paperclip" size={15} />附件
          </button>
          <button type="button" className="focus-composer__attachment" aria-expanded={pickerOpen}
            aria-controls={pickerOpen ? listId : undefined} disabled={!agents.length || sending}
            onClick={() => { setCaret(-1); setPickerOpen(open => !open) }}>@ 点名</button>
          {recipients.map(option => <button key={option.id} type="button" className="focus-composer__mode group-recipient-chip"
            aria-label={'取消点名' + option.name} aria-pressed="true" disabled={sending} onClick={() => toggleRecipient(option.id)}>
            @{option.name}<WorkspaceIcon name="X" size={12} />
          </button>)}
          {multiTargetCount > 1 ? <button type="button" className="focus-composer__mode group-order-toggle"
            disabled={sending}
            aria-pressed={effectiveDispatchOrder === 'parallel'}
            title={effectiveDispatchOrder === 'parallel'
              ? '当前并行派发：同时发给多名成员（点击切换为本条串行）'
              : '当前串行派发：按顺序等待前序回复后再发下一位（点击切换为本条并行）'}
            onClick={() => setDispatchOrderOverride(effectiveDispatchOrder === 'parallel' ? 'serial' : 'parallel')}>
            {effectiveDispatchOrder === 'parallel' ? '并行' : '串行'}
          </button> : null}
        </div>
        {active.length > 0 ? <button type="button" className="focus-composer__send" disabled={stopping}
          onClick={() => void cancel()} aria-label="停止全部派发" title="停止全部派发">
          {stopping ? '…' : <svg className="focus-composer__stop-icon" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="3" y="3" width="10" height="10" rx="0.5" fill="currentColor" />
          </svg>}
        </button> : null}
        {!active.length || hasPayload ? <button type="submit" className="focus-composer__send"
          disabled={!agents.length || !hasPayload || sending} aria-label={sending ? '正在发送' : '发送消息'}
          title="Enter 发送 · Shift+Enter 换行">{sending ? '…' : '↑'}</button> : null}
      </div>
    </form>
  </div>
}

interface GroupQuestionDraftState {
  drafts: string[]
  choices: number[]
  page: number
  error: string
  minimized: boolean
}

interface PendingGroupQuestionEntry {
  key: string
  agent: GroupAgent
  state: GroupAgentRuntimeState
  question: PendingQuestion
}

function groupQuestionKey(sessionId: string, question: PendingQuestion): string {
  return `${sessionId}:${question.messageId}:${question.taskContext?.questionId ?? ''}`
}

function emptyQuestionState(question: PendingQuestion): GroupQuestionDraftState {
  return {
    drafts: question.questions.map(() => ''),
    choices: question.questions.map(() => -1),
    page: 0,
    error: '',
    minimized: false
  }
}

export default function GroupChatView({
  snapshot,
  projects,
  standaloneSessions,
  theme,
  dialogContainer,
  coveredByModal = false,
  onQuestionShortcut,
  onSelectView,
  onGroupArchived,
  addAgentOpen,
  onCloseAddAgent
}: {
  snapshot: GroupSnapshot
  projects: WorkspaceProject[]
  standaloneSessions: ManagedSessionSummary[]
  theme: AppTheme
  dialogContainer?: RefObject<HTMLElement | null>
  coveredByModal?: boolean
  onQuestionShortcut?(shortcut: QuestionShortcut | null): void
  onSelectView(sessionId: string | null): void
  onGroupArchived(): void
  addAgentOpen: boolean
  onCloseAddAgent(): void
}): ReactElement {
  const { group, agents, agentStates, messages, deliveries } = snapshot
  const [rosterOpen, setRosterOpen] = useState(false)
  const [error, setError] = useState('')
  const [agentDialog, setAgentDialog] = useState<{ open: boolean; editing: GroupAgent | null; cloneFrom: GroupAgent | null }>({ open: false, editing: null, cloneFrom: null })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [roleSyncState, setRoleSyncState] = useState<{ assistantOpen: boolean } | null>(null)
  const [teamAssistantOpen, setTeamAssistantOpen] = useState(false)
  const [relayHelpOpen, setRelayHelpOpen] = useState(false)
  const [copiedId, setCopiedId] = useState('')
  const [imagePreview, setImagePreview] = useState<{ source: string; name: string } | null>(null)
  const [hasComposerDraft, setHasComposerDraft] = useState(() => {
    const saved = groupComposerDrafts.get(group.id)
    return Boolean(saved && (saved.text.trim() || saved.files.length > 0))
  })
  const [questionStates, setQuestionStates] = useState<Record<string, GroupQuestionDraftState>>({})
  const [selectedQuestionKey, setSelectedQuestionKey] = useState('')
  const [answeringQuestionKey, setAnsweringQuestionKey] = useState('')
  const [cancelingQuestionKey, setCancelingQuestionKey] = useState('')
  const rosterId = useId()
  const transcriptRef = useRef<ConversationTranscriptHandle>(null)
  const transcriptWrapRef = useRef<HTMLDivElement>(null)
  const highlightTimerRef = useRef<number | null>(null)
  const highlightedElRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current)
        highlightTimerRef.current = null
      }
      highlightedElRef.current?.removeAttribute('data-jump-highlight')
      highlightedElRef.current = null
    }
  }, [group.id])

  const jumpToMessage = (messageId: string): void => {
    if (!transcriptRef.current?.scrollToMessage(messageId)) return
    const target = Array.from(transcriptWrapRef.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [])
      .find(element => element.dataset.messageId === messageId)
    if (!target) return
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current)
    if (highlightedElRef.current && highlightedElRef.current !== target) {
      highlightedElRef.current.removeAttribute('data-jump-highlight')
    }
    target.removeAttribute('data-jump-highlight')
    void target.offsetWidth
    target.setAttribute('data-jump-highlight', '')
    highlightedElRef.current = target
    highlightTimerRef.current = window.setTimeout(() => {
      target.removeAttribute('data-jump-highlight')
      if (highlightedElRef.current === target) highlightedElRef.current = null
      highlightTimerRef.current = null
    }, 1600)
  }

  const stateByAgent = useMemo(() => new Map(agentStates.map(item => [item.agentId, item])), [agentStates])
  const agentById = useMemo(() => new Map(agents.map(item => [item.id, item])), [agents])
  const verifyingAgents = useMemo(() => agentStates.flatMap(state => {
    if (!state.humanVerification) return []
    const agent = agentById.get(state.agentId)
    return agent ? [{ agent, state, verification: state.humanVerification }] : []
  }), [agentStates, agentById])
  const loginRequiredAgents = useMemo(() => agentStates.flatMap(state => {
    if (!state.loginRequired) return []
    const agent = agentById.get(state.agentId)
    return agent ? [{ agent, state, login: state.loginRequired }] : []
  }), [agentStates, agentById])
  const [dismissedUsageLimitKeys, setDismissedUsageLimitKeys] = useState<string[]>([])
  const usageLimitEntries = useMemo(() => agentStates.flatMap(state => {
    const limit = state.usageLimit
    if (!limit) return []
    const agent = agentById.get(state.agentId)
    if (!agent) return []
    const key = `${agent.id}:${state.accountId}:${limit.message}:${limit.resetLabel ?? ''}`
    return [{ agent, state, limit, key }]
  }), [agentStates, agentById])
  useEffect(() => {
    setDismissedUsageLimitKeys(prev => {
      if (!prev.length) return prev
      const active = new Set(usageLimitEntries.map(entry => entry.key))
      const next = prev.filter(key => active.has(key))
      return next.length === prev.length ? prev : next
    })
  }, [usageLimitEntries])
  const visibleUsageLimitAgents = useMemo(
    () => usageLimitEntries.filter(entry => !dismissedUsageLimitKeys.includes(entry.key)),
    [usageLimitEntries, dismissedUsageLimitKeys]
  )
  const pendingRosterChanges = group.pendingRosterChanges ?? []
  const roleImpacts = useMemo(
    () => analyzeMemberRoleImpacts(agents, pendingRosterChanges),
    [agents, pendingRosterChanges]
  )
  const roleImpactById = useMemo(
    () => new Map(roleImpacts.map(item => [item.agentId, item])),
    [roleImpacts]
  )
  const brokenRoleCount = useMemo(
    () => roleImpacts.filter(item => item.severity === 'broken').length,
    [roleImpacts]
  )
  const activeRoleUndo = snapshot.roleSyncUndo ?? null
  const syncNotices = snapshot.syncNotices ?? {}
  const [syncBusyId, setSyncBusyId] = useState('')
  const [syncResults, setSyncResults] = useState<Record<string, GroupSyncMessageResult>>({})
  const [handoffBusyId, setHandoffBusyId] = useState('')
  const editingAgent = agentDialog.editing ? agentById.get(agentDialog.editing.id) ?? agentDialog.editing : null
  const cloneFromAgent = !editingAgent && agentDialog.cloneFrom ? agentById.get(agentDialog.cloneFrom.id) ?? agentDialog.cloneFrom : null

  const pendingQuestions = useMemo<PendingGroupQuestionEntry[]>(() => {
    const items: PendingGroupQuestionEntry[] = []
    for (const state of agentStates) {
      if (!state.pendingQuestion) continue
      const agent = agentById.get(state.agentId)
      if (!agent) continue
      items.push({
        key: groupQuestionKey(state.sessionId, state.pendingQuestion),
        agent,
        state,
        question: state.pendingQuestion
      })
    }
    return items
  }, [agentStates, agentById])

  const activeQuestionEntry = pendingQuestions.find(item => item.key === selectedQuestionKey) ?? pendingQuestions[0] ?? null
  const activeQuestionState = activeQuestionEntry
    ? (questionStates[activeQuestionEntry.key] ?? emptyQuestionState(activeQuestionEntry.question))
    : null
  const hasQuestionDraft = pendingQuestions.some(item => (questionStates[item.key]?.drafts ?? []).some(Boolean))
  useUpdateDraft(hasQuestionDraft || hasComposerDraft)

  useEffect(() => {
    const liveKeys = new Set(pendingQuestions.map(item => item.key))
    setQuestionStates(previous => {
      let changed = false
      const next: Record<string, GroupQuestionDraftState> = {}
      for (const [key, value] of Object.entries(previous)) {
        if (liveKeys.has(key)) next[key] = value
        else changed = true
      }
      return changed ? next : previous
    })
    setSelectedQuestionKey(current => (liveKeys.has(current) ? current : (pendingQuestions[0]?.key ?? '')))
    setAnsweringQuestionKey(current => (liveKeys.has(current) ? current : ''))
    setCancelingQuestionKey(current => (liveKeys.has(current) ? current : ''))
  }, [pendingQuestions])

  const patchQuestionState = (
    entry: PendingGroupQuestionEntry,
    updater: (current: GroupQuestionDraftState) => GroupQuestionDraftState
  ): void => {
    setQuestionStates(previous => {
      const current = previous[entry.key] ?? emptyQuestionState(entry.question)
      return { ...previous, [entry.key]: updater(current) }
    })
  }

  const openQuestionFor = (sessionId: string): void => {
    const target = pendingQuestions.find(item => item.state.sessionId === sessionId)
    if (!target) return
    setSelectedQuestionKey(target.key)
    patchQuestionState(target, current => ({ ...current, minimized: false }))
  }

  const openQuestionShortcutRef = useRef<() => void>(() => {})
  openQuestionShortcutRef.current = () => {
    const target = (activeQuestionEntry && activeQuestionState?.minimized ? activeQuestionEntry : null)
      ?? pendingQuestions.find(item => questionStates[item.key]?.minimized)
      ?? pendingQuestions[0]
    if (!target) return
    setSelectedQuestionKey(target.key)
    patchQuestionState(target, current => ({ ...current, minimized: false }))
  }

  const activeQuestionBusy = Boolean(
    activeQuestionEntry && (answeringQuestionKey === activeQuestionEntry.key || cancelingQuestionKey === activeQuestionEntry.key)
  )
  const questionCovered = coveredByModal || agentDialog.open || addAgentOpen || settingsOpen || Boolean(roleSyncState) || teamAssistantOpen || Boolean(imagePreview)
  const questionModalVisible = Boolean(
    activeQuestionEntry && activeQuestionState && !activeQuestionState.minimized && !questionCovered && dialogContainer?.current
  )
  const shortcutEntry = activeQuestionEntry && activeQuestionState?.minimized ? activeQuestionEntry : null
  const shortcutPage = shortcutEntry ? (questionStates[shortcutEntry.key]?.page ?? 0) : 0
  const shortcutCount = shortcutEntry?.question.questions.length ?? 0
  const shortcutTotal = pendingQuestions.length
  const shortcutAgentName = shortcutEntry?.agent.name ?? ''
  const questionShortcut = useMemo<QuestionShortcut | null>(() => {
    if (!shortcutEntry || !shortcutCount) return null
    return {
      label: shortcutTotal > 1
        ? `待回答 · ${shortcutTotal} 个成员`
        : `${shortcutAgentName} · 待回答 ${shortcutPage + 1}/${shortcutCount}`,
      ariaLabel: `展开 ${shortcutAgentName} 的待回答问题，第 ${shortcutPage + 1} 题，共 ${shortcutCount} 题`,
      title: `展开「${shortcutAgentName}」的待回答问题`,
      onOpen: () => openQuestionShortcutRef.current()
    }
  }, [shortcutEntry?.key, shortcutTotal, shortcutAgentName, shortcutPage, shortcutCount])

  useEffect(() => {
    if (!onQuestionShortcut) return
    onQuestionShortcut(questionShortcut)
  }, [onQuestionShortcut, questionShortcut])
  useEffect(() => {
    if (!onQuestionShortcut) return
    return () => onQuestionShortcut(null)
  }, [onQuestionShortcut])

  const submitActiveQuestion = async (): Promise<void> => {
    if (!activeQuestionEntry || !activeQuestionState || activeQuestionBusy) return
    const entry = activeQuestionEntry
    const submission = buildQuestionSubmission(entry.question, activeQuestionState.drafts, activeQuestionState.choices)
    if (!submission.ok) {
      patchQuestionState(entry, current => ({
        ...current,
        ...(submission.missingIndex !== undefined ? { page: submission.missingIndex } : {}),
        error: submission.error
      }))
      return
    }
    setAnsweringQuestionKey(entry.key)
    patchQuestionState(entry, current => ({ ...current, error: '' }))
    try {
      await window.api.answerGroupQuestion(group.id, entry.state.sessionId, entry.question.messageId, submission.answer, entry.question.taskContext)
    } catch (cause) {
      const message = cleanError(cause) || '回答发送失败，请重试。'
      patchQuestionState(entry, current => ({ ...current, error: message }))
    } finally {
      setAnsweringQuestionKey(current => (current === entry.key ? '' : current))
    }
  }

  const cancelActiveQuestion = async (): Promise<void> => {
    if (!activeQuestionEntry || activeQuestionBusy) return
    const entry = activeQuestionEntry
    setCancelingQuestionKey(entry.key)
    patchQuestionState(entry, current => ({ ...current, error: '' }))
    try {
      await window.api.cancelGroupQuestion(group.id, entry.state.sessionId, entry.question.messageId, entry.question.taskContext)
    } catch (cause) {
      const message = cleanError(cause) || '取消问题失败，请重试。'
      patchQuestionState(entry, current => ({ ...current, error: message }))
    } finally {
      setCancelingQuestionKey(current => (current === entry.key ? '' : current))
    }
  }

  const activeDeliveries = useMemo(
    () => deliveries.filter(item => item.status === 'queued' || item.status === 'waiting' || item.status === 'sending' || item.status === 'working'),
    [deliveries]
  )
  const activeDeliveryByMessage = useMemo(
    () => new Map(activeDeliveries.map(item => [item.messageId, item])),
    [activeDeliveries]
  )

  const runAction = async (action: () => Promise<unknown>): Promise<void> => {
    setError('')
    try { await action() } catch (cause) { setError(cleanError(cause)) }
  }

  const syncMessage = async (messageId: string, options?: GroupSyncMessageOptions): Promise<void> => {
    setError('')
    setSyncBusyId(messageId)
    try {
      const result = await window.api.syncGroupMessage(group.id, messageId, options)
      setSyncResults(prev => ({ ...prev, [messageId]: result }))
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setSyncBusyId(current => (current === messageId ? '' : current))
    }
  }

  const triggerSyncedHandoff = async (messageId: string): Promise<void> => {
    setError('')
    setHandoffBusyId(messageId)
    try {
      const result = await window.api.triggerGroupMessageHandoff(group.id, messageId)
      setSyncResults(prev => {
        const current = prev[messageId]
        if (!current || current.outcome !== 'synced') return prev
        return {
          ...prev,
          [messageId]: { ...current, canHandoff: false, message: result.message }
        }
      })
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      setHandoffBusyId(current => (current === messageId ? '' : current))
    }
  }

  const visibleMessages = messages.some(message => message.senderKind !== 'system') ? messages : []
  const linkedExecutionIds = new Set(visibleMessages.flatMap(message => {
    const agent = message.senderAgentId && agentById.get(message.senderAgentId)
    return agent ? message.executions.map(exec => agent.sessionId + ':' + exec.messageId) : []
  }))
  const pendingExecs = agentStates.flatMap(state => state.pendingExecutions
    .filter(exec => !linkedExecutionIds.has(state.sessionId + ':' + exec.messageId))
    .map(exec => ({ state, exec })))
  const linkedQuestionSessionIds = new Set(visibleMessages.flatMap(message => {
    const working = ['pending', 'queued', 'sending', 'working'].includes(message.status)
    const agent = message.senderAgentId ? agentById.get(message.senderAgentId) : undefined
    const state = agent ? stateByAgent.get(agent.id) : undefined
    const answer = working ? cleanFocusAnswer(message.text, message.senderPlatformId ?? undefined) : ''
    return working && !answer && state?.pendingQuestion ? [state.sessionId] : []
  }))
  const standalonePendingQuestions = pendingQuestions.filter(item => !linkedQuestionSessionIds.has(item.state.sessionId))

  const addAgent = (): void => setAgentDialog({ open: true, editing: null, cloneFrom: null })
  const closeAgentDialog = (): void => {
    setAgentDialog({ open: false, editing: null, cloneFrom: null })
    onCloseAddAgent()
  }
  const copyReply = async (id: string, text: string): Promise<void> => {
    await runAction(async () => {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      window.setTimeout(() => setCopiedId(current => current === id ? '' : current), 1800)
    })
  }

  return <>
    <GroupTabStrip snapshot={snapshot} activeAgentSessionId={null} onSelectView={onSelectView}
      onAddAgent={agents.length ? addAgent : undefined}
      actions={<>
        {agents.length > 0 ? <span className="group-toolbar__mode" title={'多人 / @全体 · ' + (group.allOrder === 'parallel' ? '并行' : '串行')}>
          {MODE_LABELS[group.dispatchMode]} · {group.allOrder === 'parallel' ? '并行' : '串行'}
        </span> : null}
        {agents.length > 0 && group.dispatchMode === 'auto_relay' ? <>
          <button type="button" className="group-toolbar__button" aria-expanded={relayHelpOpen}
            title="查看自动接力说明" onClick={() => setRelayHelpOpen(open => !open)}>
            接力 {snapshot.relayCount}/{group.maxRelayTurns === GROUP_MAX_RELAY_TURNS_UNLIMITED ? '∞' : group.maxRelayTurns}
          </button>
          <button type="button" className="group-toolbar__button"
            onClick={() => void runAction(() => window.api.updateGroup(group.id, { paused: !group.paused }))}>
            {group.paused ? '恢复接力' : '暂停接力'}
          </button>
        </> : null}
        {agents.length > 0 ? <button type="button" className="group-toolbar__button"
          aria-label={rosterOpen ? '隐藏成员' : '显示成员'} aria-expanded={rosterOpen} aria-controls={rosterOpen ? rosterId : undefined}
          title={rosterOpen ? '隐藏成员' : '显示成员'} onClick={() => setRosterOpen(open => !open)}>
          <WorkspaceIcon name="PanelRight" />
        </button> : null}
        <button type="button" className="group-toolbar__button" aria-label="群设置" title="群设置" onClick={() => setSettingsOpen(true)}>
          <WorkspaceIcon name="Settings2" />
        </button>
      </>} />
    <div className="group-chat">
      <div className="group-chat__main">
        <section className="focus-chat" aria-label="群聊对话" data-theme={theme}>
          {loginRequiredAgents.map(({ agent, state, login }) => (
            <div key={`login:${agent.id}`} className="group-role-sync-bar is-broken" role="alert">
              <span className="group-role-sync-bar__icon" aria-hidden="true">
                <WorkspaceIcon name="AlertTriangle" size={17} />
              </span>
              <div className="group-role-sync-bar__content">
                <strong className="group-role-sync-bar__title">
                  {agent.name} · {formatLoginRequiredSummary(platformById(agent.platformId)?.label ?? agent.platformId)}
                </strong>
                <span>当前页面位于登录页（{login.host}{login.path}），请前往原始网页完成登录。</span>
              </div>
              <div className="group-role-sync-bar__actions">
                <button type="button" className="is-primary" onClick={() => onSelectView(state.sessionId)}>
                  去登录
                </button>
              </div>
            </div>
          ))}
          {verifyingAgents.map(({ agent, state, verification }) => (
            <div key={agent.id} className="group-role-sync-bar is-broken" role="alert">
              <span className="group-role-sync-bar__icon" aria-hidden="true">
                <WorkspaceIcon name="AlertTriangle" size={17} />
              </span>
              <div className="group-role-sync-bar__content">
                <strong className="group-role-sync-bar__title">
                  {agent.name} · {formatHumanVerificationSummary(platformById(agent.platformId)?.label ?? agent.platformId, verification)}
                </strong>
                <span>{verification.message}</span>
              </div>
              <div className="group-role-sync-bar__actions">
                <button type="button" className="is-primary" onClick={() => onSelectView(state.sessionId)}>
                  {humanVerificationLabels(verification).groupAction}
                </button>
              </div>
            </div>
          ))}
          {visibleUsageLimitAgents.map(({ agent, state, limit, key }) => (
            <div key={key} className="group-role-sync-bar is-pending" role="alert">
              <span className="group-role-sync-bar__icon" aria-hidden="true">
                <WorkspaceIcon name="AlertTriangle" size={17} />
              </span>
              <div className="group-role-sync-bar__content">
                <strong className="group-role-sync-bar__title">
                  {agent.name} · {formatUsageLimitSummary(limit, platformById(agent.platformId)?.label ?? agent.platformId)}
                </strong>
                <span>{limit.message}</span>
              </div>
              <div className="group-role-sync-bar__actions">
                <button type="button" className="is-primary" onClick={() => onSelectView(state.sessionId)}>
                  打开视图
                </button>
                <button type="button" className="is-ghost"
                  onClick={() => setDismissedUsageLimitKeys(prev => prev.includes(key) ? prev : [...prev, key])}>
                  收起
                </button>
              </div>
            </div>
          ))}
          {relayHelpOpen && group.dispatchMode === 'auto_relay' ? <div className="focus-chat__notice group-chat__relay-help" role="note">
            正文中普通的 @ 仅作引用；回复末行写「【交接】@成员名」会立即/并行交接，写「【汇总】@成员名」会等待同批并行成员全部完成后再汇总。开始打字或暂停接力，会停止尚未发出的交接。
            {group.maxRelayTurns === GROUP_MAX_RELAY_TURNS_UNLIMITED ? '当前未设接力次数上限。' : ''}
          </div> : null}
          {pendingRosterChanges.length > 0 && agents.length > 0 ? <div
            key={pendingRosterChanges.map(item => `${item.id}:${item.createdAt}`).join('|')}
            className={'group-role-sync-bar ' + (brokenRoleCount > 0 ? 'is-broken' : 'is-pending')}
            role={brokenRoleCount > 0 ? 'alert' : 'status'}
          >
            <span className="group-role-sync-bar__icon" aria-hidden="true">
              <WorkspaceIcon name={brokenRoleCount > 0 ? 'AlertTriangle' : 'RefreshCw'} size={17} />
            </span>
            <div className="group-role-sync-bar__content">
              <strong className="group-role-sync-bar__title">
                {brokenRoleCount > 0
                  ? `职责引用已失效（${brokenRoleCount} 位成员受影响）`
                  : `${pendingRosterChanges.some(item => item.kind === 'role_updated') ? '成员或职责变动待同步' : '成员变动待同步'}（${pendingRosterChanges.length} 项）`}
              </strong>
              <div className="group-role-sync-bar__pills">
                {pendingRosterChanges.slice(0, 5).map(change => (
                  <span key={change.id} className={`group-role-sync-bar__pill is-${change.kind}`}>
                    {formatRosterChangePillLabel(change)}
                  </span>
                ))}
                {pendingRosterChanges.length > 5 ? (
                  <span className="group-role-sync-bar__pill">+{pendingRosterChanges.length - 5} 项</span>
                ) : null}
              </div>
            </div>
            <div className="group-role-sync-bar__actions">
              <button type="button" className="is-ai" onClick={() => setRoleSyncState({ assistantOpen: true })}>AI 帮改</button>
              <button type="button" className="is-primary" onClick={() => setRoleSyncState({ assistantOpen: false })}>
                {brokenRoleCount > 0 ? '立即修复职责' : '同步职责'}
              </button>
              <button type="button" className="is-ghost" onClick={() => void runAction(() => window.api.dismissGroupRosterChanges(group.id))}>忽略</button>
            </div>
          </div> : activeRoleUndo ? <div className="group-role-sync-bar is-undo" role="status">
            <span className="group-role-sync-bar__icon" aria-hidden="true">
              <WorkspaceIcon name="Check" size={16} />
            </span>
            <span className="group-role-sync-bar__text">
              已更新 {activeRoleUndo.updatedCount} 位成员的职责提示词（{activeRoleUndo.updatedNames.join('、')}）
            </span>
            <div className="group-role-sync-bar__actions">
              <button type="button" onClick={() => void runAction(() => window.api.undoGroupRoleSync(group.id))}>撤销</button>
              <button type="button" className="is-ghost" onClick={() => void runAction(() => window.api.dismissGroupRoleSyncUndo(group.id, activeRoleUndo.at))}>知道了</button>
            </div>
          </div> : null}
          <div className="focus-chat__transcript" ref={transcriptWrapRef}>
            <ConversationTranscript ref={transcriptRef} scrollKey={'group:' + group.id} ready>
              {!visibleMessages.length && !pendingExecs.length && !standalonePendingQuestions.length ? <div className="focus-chat__empty group-chat__empty">
                <WorkspaceIcon name="MessageSquare" size={42} />
                <h2>{agents.length ? '从一个目标开始' : '添加第一个 Agent'}</h2>
                {agents.length ? <p>输入 @ 点名成员，或直接发消息开始讨论。</p> :
                  <div className="focus-chat__actions">
                    <button type="button" onClick={() => setTeamAssistantOpen(true)}>
                      <WorkspaceIcon name="Blocks" size={15} />AI 自动组队
                    </button>
                    <button type="button" onClick={addAgent}>
                      <WorkspaceIcon name="Plus" size={15} />添加 Agent
                    </button>
                  </div>}
              </div> : null}
              {visibleMessages.map(message => {
                if (message.senderKind === 'system') return <p key={message.id} data-message-id={message.id}
                  className="focus-chat__compacted" role="note">{message.text}</p>
                if (message.senderKind === 'user') {
                  const targets = message.targetAll ? ['全体'] : message.targetAgentIds.map(id => agentById.get(id)?.name ?? '已移出成员')
                  const attachments = message.attachments ?? []
                  return <article key={message.id} data-message-id={message.id} className="focus-history focus-history--user">
                    {message.senderName !== '我' ? <div className="group-chat__user-source">{message.senderName}</div> : null}
                    {targets.length ? <ul className="focus-user__skills" aria-label="收件成员">
                      {targets.map((target, index) => <li key={index}>@{target}</li>)}
                    </ul> : null}
                    {attachments.length > 0 ? <GroupMessageAttachmentList groupId={group.id} attachments={attachments}
                      onPreview={(source, name) => setImagePreview({ source, name })} /> : null}
                    {message.text.trim() ? <div className="focus-user__bubble"><p>{renderMentionText(message.text, agents, 'group-mention-pill')}</p></div> : null}
                  </article>
                }
                const agent = message.senderAgentId ? agentById.get(message.senderAgentId) : undefined
                const agentState = agent && stateByAgent.get(agent.id)
                const platform = message.senderPlatformId
                const icon = platform ? FOCUS_ICONS[platform] : undefined
                const answer = cleanFocusAnswer(message.text, platform ?? undefined)
                const working = ['pending', 'queued', 'sending', 'working'].includes(message.status)
                const syncNotice = syncNotices[message.id]
                const syncResult = syncResults[message.id]
                const syncBusy = syncBusyId === message.id
                const handoffBusy = handoffBusyId === message.id
                const showSyncControls = Boolean(agent && (syncNotice || message.status === 'working' || (message.error && ['failed', 'stopped'].includes(message.status))))
                return <article key={message.id} data-message-id={message.id} className="focus-history focus-history--assistant">
                  <div className="focus-assistant__head">
                    {icon ? <img src={icon} alt="" /> : <WorkspaceIcon name="SquareTerminal" size={20} />}
                    <span>{message.senderName}</span>
                    {platform ? <span className="group-chat__platform">{platformById(platform)?.label ?? platform}</span> : null}
                  </div>
                  {message.executions.length > 0 ? <details className="focus-process" open={working || undefined}>
                    <summary>{working ? '执行过程' : '查看执行过程'} · {message.executions.length} 条记录 <WorkspaceIcon name="ChevronRight" size={13} /></summary>
                    <div className="focus-process__body">
                      {message.executions.map(exec => {
                        const pending = agentState?.pendingExecutions.find(item => item.messageId === exec.messageId)
                        return agent ? <ExecutionCard key={exec.messageId} groupId={group.id} sessionId={agent.sessionId}
                          exec={pending ?? exec} canApprove={!!pending?.canApprove} onError={setError} /> :
                          <div key={exec.messageId} className="focus-execution"><strong>{exec.description || exec.command}</strong></div>
                      })}
                    </div>
                  </details> : null}
                  {answer ? <div className="focus-answer"><FocusMarkdownPreview text={answer} theme={theme} /></div> : null}
                  {working ? (() => {
                    const activeDelivery = activeDeliveryByMessage.get(message.id)
                    const statusText = activeDelivery?.waitingReason || (message.status === 'working' ? '正在处理…' : message.status === 'sending' ? '正在发送…' : '排队等待发送…')
                    const actionLabel = agent && message.status !== 'working'
                      ? (agentState?.loginRequired ? '去登录'
                        : agentState?.humanVerification ? humanVerificationLabels(agentState.humanVerification).groupShort
                        : agentState?.usageLimit ? '查看额度'
                        : statusText.includes('切入成员视图') ? '打开视图' : '')
                      : ''
                    return <div className="group-chat__reply-status" role="status">
                      <span className="focus-chat__pulse" aria-hidden="true" />
                      {agentState?.pendingQuestion ? <>
                        <span>等待你的回答…</span>
                        <button type="button" className="group-chat__question-link" onClick={() => openQuestionFor(agentState.sessionId)}>回答问题</button>
                      </> : <>
                        <span>{statusText}</span>
                        {agent && actionLabel ? <button type="button" className="group-chat__question-link" onClick={() => onSelectView(agent.sessionId)}>{actionLabel}</button> : null}
                      </>}
                      {agent && message.status === 'working' ? <button type="button" className="group-chat__question-link" disabled={syncBusy}
                        onClick={() => void syncMessage(message.id)}>{syncBusy ? '核对中…' : '核对/同步'}</button> : null}
                    </div>
                  })() : null}
                  {syncNotice ? <div className="group-sync-notice" role="status">
                    <span>{syncNotice.message}</span>
                    {agent ? <button type="button" disabled={syncBusy} onClick={() => void syncMessage(message.id)}>
                      {syncBusy ? '同步中…' : '立即同步'}
                    </button> : null}
                  </div> : null}
                  {message.error ? <div className="focus-chat__error" role="status">
                    {message.error}
                    {agent ? <>
                      {showSyncControls ? <button type="button" disabled={syncBusy} onClick={() => void syncMessage(message.id)}>
                        {syncBusy ? '核对中…' : '核对/同步'}
                      </button> : null}
                      {showSyncControls ? <button type="button" disabled={syncBusy} onClick={() => void syncMessage(message.id, { reload: true })}>
                        刷新并核对
                      </button> : null}
                      <button type="button" onClick={() => void runAction(() => window.api.retryGroupMessage(group.id, message.id))}>重试</button>
                      <button type="button" onClick={() => onSelectView(agent.sessionId)}>打开视图</button>
                    </> : null}
                  </div> : null}
                  {syncResult ? <div className={'group-sync-result is-' + syncResult.outcome} role="status">
                    <div className="group-sync-result__head">
                      <span>{syncResult.message}</span>
                      <div className="group-sync-result__actions">
                        {syncResult.outcome === 'synced' && syncResult.canHandoff ? <button type="button" className="is-primary" disabled={handoffBusy}
                          onClick={() => void triggerSyncedHandoff(message.id)}>
                          {handoffBusy ? '交接中…' : '按此结果继续交接'}
                        </button> : null}
                        {syncResult.outcome === 'no-new-reply' && agent ? <button type="button" disabled={syncBusy}
                          onClick={() => void syncMessage(message.id, { reload: true })}>
                          刷新并核对
                        </button> : null}
                        {syncResult.outcome === 'needs-selection' && syncResult.reason === 'multiple' ? <>
                          <button type="button" disabled={syncBusy} onClick={() => void syncMessage(message.id, { syncMode: 'latest' })}>同步最新</button>
                          <button type="button" disabled={syncBusy} onClick={() => void syncMessage(message.id, { syncMode: 'all' })}>同步全部</button>
                        </> : null}
                        <button type="button" className="is-ghost" onClick={() => setSyncResults(prev => {
                          const next = { ...prev }
                          delete next[message.id]
                          return next
                        })}>关闭</button>
                      </div>
                    </div>
                    {syncResult.outcome === 'needs-selection' ? <ul className="group-sync-candidates">
                      {syncResult.candidates.map(candidate => <li key={candidate.assistantId} className="group-sync-candidate">
                        <div className="group-sync-candidate__body">
                          {candidate.userTextPreview ? <div className="group-sync-candidate__user">
                            {candidate.matchesPromptHint ? <span className="group-sync-candidate__badge">匹配本条提问</span> : null}
                            <span>问：{candidate.userTextPreview}</span>
                          </div> : null}
                          <div className="group-sync-candidate__reply">答：{candidate.assistantText.replace(/\s+/g, ' ').slice(0, 180)}</div>
                        </div>
                        <button type="button" disabled={syncBusy}
                          onClick={() => void syncMessage(message.id, { externalReplyId: candidate.assistantId })}>
                          同步此条
                        </button>
                      </li>)}
                    </ul> : null}
                  </div> : null}
                  {answer && !working ? <div className="focus-chat__actions">
                    <button type="button" onClick={() => void copyReply(message.id, answer)}>
                      <WorkspaceIcon name={copiedId === message.id ? 'Check' : 'Copy'} size={14} />
                      {copiedId === message.id ? '已复制' : '复制回答'}
                    </button>
                  </div> : null}
                </article>
              })}
              {pendingExecs.map(({ state, exec }) => <section className="focus-history focus-history--assistant" key={state.sessionId + ':' + exec.messageId}>
                <div className="focus-assistant__head">{agentById.get(state.agentId)?.name ?? 'Agent'} · 待确认</div>
                <ExecutionCard groupId={group.id} sessionId={state.sessionId} exec={exec} canApprove={!!exec.canApprove} onError={setError} />
              </section>)}
              {standalonePendingQuestions.map(item => <section className="focus-history focus-history--assistant" key={'question:' + item.key}>
                <div className="focus-assistant__head">{item.agent.name} · 待回答</div>
                <div className="focus-execution focus-execution--attention group-chat__question-card">
                  <div className="focus-execution__head">
                    <strong>模型需要你的回答</strong>
                    <span>共 {item.question.questions.length} 题</span>
                  </div>
                  <p>{item.question.questions[0]?.question}</p>
                  <div className="focus-chat__actions">
                    <button type="button" onClick={() => openQuestionFor(item.state.sessionId)}>回答问题</button>
                    <button type="button" onClick={() => onSelectView(item.state.sessionId)}>查看原会话</button>
                  </div>
                </div>
              </section>)}
            </ConversationTranscript>
          </div>
          <GroupComposer group={group} agents={agents} active={activeDeliveries} error={error} onError={setError}
            onSelectDelivery={jumpToMessage}
            onPreviewImage={(source, name) => setImagePreview({ source, name })}
            onDraftStateChange={setHasComposerDraft} />
        </section>
      </div>

      {rosterOpen && agents.length ? <aside className="group-roster" id={rosterId} aria-label="群成员列表">
        <div className="group-roster__head">
          <strong>成员（{agents.length}）</strong>
          <div className="group-roster__head-actions">
            <button
              type="button"
              className={'group-roster__sync-btn' + (brokenRoleCount > 0 ? ' is-broken' : pendingRosterChanges.length > 0 ? ' is-pending' : '')}
              title="并排预览或批量调整全体成员的职责提示词"
              onClick={() => setRoleSyncState({ assistantOpen: false })}
            >
              <span>调整职责</span>
              {pendingRosterChanges.length > 0 ? (
                <span className="group-roster__sync-count">
                  {brokenRoleCount > 0 ? brokenRoleCount : pendingRosterChanges.length}
                </span>
              ) : null}
            </button>
            <button type="button" className="group-toolbar__button" aria-label="关闭成员列表" title="关闭成员列表" onClick={() => setRosterOpen(false)}>
              <WorkspaceIcon name="X" />
            </button>
          </div>
        </div>
        <div className="group-roster__list">
          {agents.map(agent => {
            const state = stateByAgent.get(agent.id)
            const roleImpact = roleImpactById.get(agent.id)
            const platformLabel = platformById(agent.platformId)?.label ?? agent.platformId
            return <section key={agent.id} className={'group-agent-card' + (agent.muted ? ' is-muted' : '')}>
              <div className="group-agent-card__top">
                <span className="group-agent-dot" style={{ backgroundColor: agent.color }} aria-hidden="true" />
                <button type="button" title="打开完整视图" onClick={() => onSelectView(agent.sessionId)}>{agent.name}</button>
              </div>
              {roleImpact?.severity === 'broken' ? (
                <button
                  type="button"
                  className="group-agent-card__badge is-role-warn"
                  title={roleImpact.reasons.join('；')}
                  onClick={() => setRoleSyncState({ assistantOpen: false })}
                >
                  引用已失效 · 点此同步
                </button>
              ) : null}
              <div className="group-agent-card__meta" title={platformLabel + ' · ' + (state?.accountLabel ?? agent.accountId)}>
                {platformLabel} · {state?.accountLabel ?? agent.accountId}
              </div>
              <div className="group-agent-card__meta" title={(state?.terminalTargets?.length ? state.terminalTargets.join('\n') : state?.cwd || state?.target || '本机')}>
                {state?.terminalCount && state.terminalCount > 1
                  ? `${state.terminalCount} 个 AI 终端：${state.terminalTargets?.join('、') ?? state.target}`
                  : <>{state?.target ?? '本机'}{state?.cwd ? ' · ' + state.cwd : ''}</>}
              </div>
              {state?.sharesCwdWith.length ? <div className="group-agent-card__badge is-shared" title={`与 ${state.sharesCwdWith.join('、')} 共享同一工作目录，终端命令将串行排队`}>
                共享目录 · 命令排队
              </div> : state?.usingWorktree ? <div className="group-agent-card__badge is-isolated" title={`独立 Git worktree：${agent.worktreePath}`}>
                独立分支 · {agent.worktreeBranch}
              </div> : null}
              <div className="group-agent-card__status">
                {state?.loginRequired ? '需登录' : state?.taskRunning ? '运行中' : state?.loaded ? '已加载' : '未加载'}
                {agent.muted ? ' · 已静音' : ''}
                {state?.humanVerification ? ` · ${humanVerificationLabels(state.humanVerification).tab}` : ''}
                {state?.usageLimit ? ' · 额度已满' : ''}
                {state?.pendingQuestion ? ' · 待回答' : ''}
                {state?.pendingExecutions.length ? ' · 待审批 ' + state.pendingExecutions.length : ''}
                {state?.waitingReason ? ' · ' + state.waitingReason : ''}
              </div>
              <div className="group-agent-card__actions">
                {state?.pendingQuestion ? <button type="button" onClick={() => openQuestionFor(state.sessionId)}>回答</button> : null}
                <button type="button" onClick={() => void runAction(() => window.api.forceGroupAgentSpeak(group.id, agent.id))}>强制发言</button>
                <button type="button" onClick={() => void runAction(() => window.api.updateGroupAgent(agent.id, { muted: !agent.muted }))}>
                  {agent.muted ? '取消静音' : '静音'}
                </button>
                <button type="button" onClick={() => setAgentDialog({ open: true, editing: agent, cloneFrom: null })}>编辑</button>
                <button type="button" onClick={() => setAgentDialog({ open: true, editing: null, cloneFrom: agent })}>复制</button>
                {state?.loaded ? <button type="button" onClick={() => void runAction(() => window.api.unloadGroupAgentPages(agent.id))}>释放内存</button> : null}
                <button type="button" className="is-danger" title="移出群聊并恢复为独立单聊" onClick={() => void runAction(() => window.api.removeGroupAgent(agent.id))}>移出</button>
              </div>
            </section>
          })}
        </div>
      </aside> : null}
    </div>

    {agentDialog.open || addAgentOpen ? <GroupAgentDialog
      key={editingAgent ? `edit:${editingAgent.id}` : cloneFromAgent ? `clone:${cloneFromAgent.id}` : 'add'}
      groupId={group.id}
      groupTitle={group.title}
      groupDispatchMode={group.dispatchMode}
      groupIsSsh={Boolean(group.sshHostId)}
      existingAgents={agents}
      standaloneSessions={standaloneSessions}
      editingAgent={editingAgent}
      editingState={editingAgent ? stateByAgent.get(editingAgent.id) ?? null : null}
      cloneFromAgent={cloneFromAgent}
      onCloneRole={agent => setAgentDialog({ open: true, editing: null, cloneFrom: agent })}
      onRemoved={closeAgentDialog}
      onOpenTeamAssistant={agents.length === 0 ? () => {
        closeAgentDialog()
        setTeamAssistantOpen(true)
      } : undefined}
      onClose={closeAgentDialog}
      onSaved={closeAgentDialog}
      onSavedAndSync={() => {
        closeAgentDialog()
        setRoleSyncState({ assistantOpen: false })
      }}
    /> : null}
    {settingsOpen ? <GroupSettingsDialog
      group={group}
      agents={agents}
      projects={projects}
      onClose={() => setSettingsOpen(false)}
      onSaved={() => setSettingsOpen(false)}
      onArchived={() => {
        clearGroupDraftAndCache(group.id)
        setSettingsOpen(false)
        onGroupArchived()
      }}
      onDissolved={() => {
        clearGroupDraftAndCache(group.id)
        setSettingsOpen(false)
        onGroupArchived()
      }}
    /> : null}
    {imagePreview && dialogContainer?.current ? <ImagePreviewDialog
      container={dialogContainer.current}
      source={imagePreview.source}
      name={imagePreview.name}
      onClose={() => setImagePreview(null)}
    /> : null}
    {roleSyncState ? <GroupRoleSyncDialog
      groupId={group.id}
      groupTitle={group.title}
      groupDispatchMode={group.dispatchMode}
      agents={agents}
      pendingChanges={pendingRosterChanges}
      defaultAssistantOpen={roleSyncState.assistantOpen}
      onClose={() => setRoleSyncState(null)}
      onApplied={() => setRoleSyncState(null)}
    /> : null}
    {teamAssistantOpen ? <GroupTeamAssistantDialog
      groupId={group.id}
      groupTitle={group.title}
      groupDispatchMode={group.dispatchMode}
      existingAgents={agents}
      onClose={() => setTeamAssistantOpen(false)}
      onCreated={() => setTeamAssistantOpen(false)}
    /> : null}
    {questionModalVisible && activeQuestionEntry && activeQuestionState && dialogContainer?.current ? (
      <QuestionModal
        container={dialogContainer.current}
        theme={theme}
        pendingQuestion={activeQuestionEntry.question}
        questionPage={activeQuestionState.page}
        drafts={activeQuestionState.drafts}
        choices={activeQuestionState.choices}
        error={activeQuestionState.error}
        answering={answeringQuestionKey === activeQuestionEntry.key}
        canceling={cancelingQuestionKey === activeQuestionEntry.key}
        agent={{ name: activeQuestionEntry.agent.name, color: activeQuestionEntry.agent.color }}
        queue={pendingQuestions.length > 1 ? pendingQuestions.map(item => ({
          key: item.key,
          agentName: item.agent.name,
          agentColor: item.agent.color,
          count: item.question.questions.length,
          active: item.key === activeQuestionEntry.key,
          onSelect: () => {
            setSelectedQuestionKey(item.key)
            patchQuestionState(item, current => ({ ...current, minimized: false }))
          }
        })) : undefined}
        onOpenAgentView={() => onSelectView(activeQuestionEntry.state.sessionId)}
        onMinimize={() => patchQuestionState(activeQuestionEntry, current => ({ ...current, minimized: true }))}
        onDraftChange={value => patchQuestionState(activeQuestionEntry, current => {
          const drafts = [...current.drafts]
          drafts[current.page] = value
          return { ...current, drafts, error: '' }
        })}
        onChoiceToggle={optionIndex => patchQuestionState(activeQuestionEntry, current => {
          const choices = [...current.choices]
          choices[current.page] = current.choices[current.page] === optionIndex ? -1 : optionIndex
          return { ...current, choices, error: '' }
        })}
        onPrevious={() => patchQuestionState(activeQuestionEntry, current => ({
          ...current,
          page: Math.max(0, current.page - 1),
          error: ''
        }))}
        onNext={() => {
          const answered = resolveQuestionAnswer(
            activeQuestionEntry.question,
            activeQuestionState.drafts,
            activeQuestionState.choices,
            activeQuestionState.page
          ) !== ''
          if (!answered) {
            patchQuestionState(activeQuestionEntry, current => ({ ...current, error: '请先回答当前问题。' }))
            return
          }
          patchQuestionState(activeQuestionEntry, current => ({
            ...current,
            page: Math.min(activeQuestionEntry.question.questions.length - 1, current.page + 1),
            error: ''
          }))
        }}
        onSubmit={() => { void submitActiveQuestion() }}
        onCancel={() => { void cancelActiveQuestion() }}
      />
    ) : null}
  </>
}
