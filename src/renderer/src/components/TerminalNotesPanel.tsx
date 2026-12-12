import { useEffect, useRef, useState } from 'react'
import type { JSX, RefObject } from 'react'
import { Menu } from '@base-ui/react/menu'
import MDEditor from '@uiw/react-md-editor'
import * as mdCommands from '@uiw/react-md-editor/commands'
import { canEditTerminalNotes, terminalNotesOwnerKey } from '@shared/types'
import type { AppTheme, BackendAuthState, TerminalNotes } from '@shared/types'
import ConfirmDialog from './ConfirmDialog'
import '../assets/terminal-notes.css'

const PRIMARY_FORMATS = [
  { command: mdCommands.title, label: '插入标题' },
  { command: mdCommands.bold, label: '加粗' },
  { command: mdCommands.unorderedListCommand, label: '插入列表' },
  { command: mdCommands.code, label: '插入行内代码' }
]
const MORE_FORMATS = [
  { command: mdCommands.italic, label: '斜体' },
  { command: mdCommands.strikethrough, label: '删除线' },
  { command: mdCommands.quote, label: '引用' },
  { command: mdCommands.orderedListCommand, label: '有序列表' },
  { command: mdCommands.link, label: '插入链接' },
  { command: mdCommands.image, label: '插入图片' }
]

const ICON_PATHS = {
  document: 'M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM14 3v5h4M9 12h6m-6 4h6',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z',
  cloud: 'M7 18a4 4 0 1 1 0-8 5 5 0 0 1 9.4 1H18a3.5 3.5 0 1 1 0 7Z',
  chevron: 'm6 9 6 6 6-6'
}

function NoteIcon({ kind }: { kind: keyof typeof ICON_PATHS }): JSX.Element {
  return <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.65"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICON_PATHS[kind]} /></svg>
}

interface Props {
  theme: AppTheme
  notes: TerminalNotes | null
  projectName?: string
  accountStatus: BackendAuthState['status'] | null
  accountTrigger: RefObject<HTMLButtonElement | null>
  panelRef: RefObject<HTMLElement | null>
  value: string
  saving: boolean
  importStaged: boolean
  retrying: boolean
  error: string
  notice: string
  conflict?: boolean
  onMerge?(): void
  onChange(value: string): void
  onRestore(): void
  onSave(): void
  onUpload(): void
  onImport(): void
  onSignIn(): void
  onRetrySync(): void
  onUnlink(): void
  onRefresh(review: boolean): void
}

export default function TerminalNotesPanel({
  theme, notes, projectName, accountStatus, accountTrigger, panelRef, value, saving, importStaged, retrying,
  error, notice, conflict, onMerge, onChange, onRestore, onSave, onUpload, onImport, onSignIn, onRetrySync, onUnlink, onRefresh
}: Props): JSX.Element {
  const [preview, setPreview] = useState(false)
  const [unlinkTarget, setUnlinkTarget] = useState<TerminalNotes | null>(null)
  const formatSelected = useRef(false)
  const dirty = importStaged || value !== (notes?.text ?? '')
  const editable = canEditTerminalNotes(notes)
  const locked = saving || !editable
  const link = notes?.accountLink
  const signInRequired = accountStatus === 'signed-out' || accountStatus === 'expired'
  const canUpload = !locked && !dirty && Boolean(notes?.text.trim())
  const status = saving ? '处理中…' : !notes ? error ? '读取失败' : '读取中…'
    : !editable ? '目录确定后即可编辑' : dirty ? '有未保存的修改' : notes.text ? '已保存到本地' : '暂无说明'
  const syncStatus = accountStatus === 'expired' ? '登录已过期' : signInRequired ? '登录 Web2Term 后可同步'
    : link === 'conflict' ? '账号里有更新版本' : retrying ? '正在同步…'
    : link === 'pending' ? '上次保存尚未同步'
    : link === 'synced' ? dirty ? '已关联 · 保存后同步' : '已同步到账号'
    : '仅保存在本机'
  const scopeTitle = notes?.projectId ? projectName ?? '当前项目' : notes?.directory || '等待确定'
  const directoryName = notes?.directory.match(/[^\\/]+(?=[\\/]*$)/u)?.[0]
  const scopeName = !notes?.projectId && directoryName && !/^[A-Z]:$/iu.test(directoryName) ? directoryName : scopeTitle
  const scopeDetail = notes?.projectId ? '项目内对话共享' : editable ? notes?.label : ''

  useEffect(() => { if (importStaged) setPreview(false) }, [importStaged])

  const commands: mdCommands.ICommand[] = [
    {
      name: 'notes-view',
      keyCommand: 'notes-view',
      render: () => <div className="terminal-notes__modes" role="group" aria-label="补充说明显示方式">
        <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>编辑</button>
        <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>预览</button>
      </div>
    },
    ...PRIMARY_FORMATS.map(({ command, label }) => ({
      ...command,
      buttonProps: { ...command.buttonProps, 'aria-label': label, title: label, disabled: locked || preview }
    })),
    {
      name: 'notes-more',
      keyCommand: 'notes-more',
      render: (_command, _disabled, execute) => <Menu.Root modal={false} onOpenChange={open => { if (open) formatSelected.current = false }}>
        <Menu.Trigger type="button" disabled={locked} title="更多编辑操作" aria-label="更多编辑操作">···</Menu.Trigger>
        <Menu.Portal container={panelRef}>
          <Menu.Positioner className="terminal-notes-menu__positioner" positionMethod="fixed" align="end" sideOffset={6}
            collisionPadding={8} collisionBoundary={panelRef.current ?? undefined}>
            <Menu.Popup className="terminal-notes-menu" finalFocus={() => !formatSelected.current}>
              {MORE_FORMATS.map(({ command, label }) => <Menu.Item key={label} disabled={preview} className="terminal-notes-menu__item"
                onClick={() => { formatSelected.current = true; execute(command) }}>{label}</Menu.Item>)}
              <Menu.Separator className="terminal-notes-menu__rule" />
              {notes?.legacyText && !value ? <Menu.Item className="terminal-notes-menu__item" onClick={() => {
                setPreview(false)
                onChange(notes.legacyText)
              }}>导入原机器说明</Menu.Item> : null}
              <Menu.Item className="terminal-notes-menu__item" disabled={!value} onClick={() => {
                setPreview(false)
                onChange('')
              }}>清空草稿</Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    }
  ]

  return <section className="terminal-notes" aria-label="发送给 AI 的补充说明" data-color-mode={theme}
    onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        event.stopPropagation()
        if (!locked && dirty && !conflict) onSave()
      }
    }}>
    <header className="terminal-notes__head">
      <span className="terminal-notes__symbol"><NoteIcon kind="document" /></span>
      <div className="terminal-notes__heading">
        <h2>补充说明</h2>
        <p>{notes?.projectAttachment ? 'AI 处理本项目时可按需读取 Markdown 附件' : '保存后随系统提示词提供给 AI'}</p>
      </div>
      <Menu.Root modal={false}>
        <Menu.Trigger ref={accountTrigger} type="button" className="terminal-notes__button terminal-notes__account-trigger" disabled={locked}>
          <NoteIcon kind="cloud" />账号说明<NoteIcon kind="chevron" />
        </Menu.Trigger>
        <Menu.Portal container={panelRef}>
          <Menu.Positioner className="terminal-notes-menu__positioner" positionMethod="fixed" align="end" sideOffset={6}
            collisionPadding={8} collisionBoundary={panelRef.current ?? undefined}>
            <Menu.Popup className="terminal-notes-menu">
              <div className="terminal-notes-menu__guide">
                <strong>Web2Term 账号</strong>
                <span>{link ? '保存后同步到已关联的说明'
                  : signInRequired ? '登录后可上传、导入和同步'
                  : dirty ? '保存草稿后可上传'
                  : canUpload ? '上传后可在其他设备导入' : '填写并保存后可上传'}</span>
              </div>
              {signInRequired ? <>
                <Menu.Item className="terminal-notes-menu__item" onClick={onSignIn}>{accountStatus === 'expired' ? '重新登录 Web2Term' : '登录 Web2Term'}</Menu.Item>
                {link ? <Menu.Item className="terminal-notes-menu__item" onClick={() => setUnlinkTarget(notes)}>取消关联</Menu.Item> : null}
              </> : <>
                {!link ? <Menu.Item className="terminal-notes-menu__item" disabled={!canUpload} onClick={onUpload}>上传并关联</Menu.Item> : null}
                <Menu.Item className="terminal-notes-menu__item" onClick={onImport}>从账号导入</Menu.Item>
                {link && notes ? <>
                  <Menu.Item className="terminal-notes-menu__item" disabled={retrying}
                    onClick={() => onRefresh(dirty || link !== 'synced')}>从账号刷新此说明</Menu.Item>
                  <Menu.Item className="terminal-notes-menu__item" onClick={() => setUnlinkTarget(notes)}>取消关联</Menu.Item>
                </> : null}
              </>}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </header>

    <div className="terminal-notes__scope">
      <div className="terminal-notes__scope-name">
        <NoteIcon kind="folder" />
        <span>{notes?.projectId ? '项目' : '当前目录'}</span>
        <strong title={scopeTitle}>{notes ? scopeName : '—'}</strong>
      </div>
      {scopeDetail ? <span className="terminal-notes__scope-detail" title={scopeDetail}>{scopeDetail}</span> : null}
    </div>
    {error ? <p className="terminal-notes__error" role="alert">{error}</p> : null}
    {conflict && <details className="terminal-notes__conflict">
      <summary>说明已有新版，查看已保存内容</summary>
      <pre>{notes?.text || '（已清空）'}</pre>
      <button type="button" className="terminal-notes__button" onClick={onMerge}>已核对新版，保留当前草稿</button>
    </details>}
    <div className="terminal-notes__editor">
      <MDEditor
        key={notes ? terminalNotesOwnerKey(notes) : 'loading'}
        value={value}
        height="100%"
        minHeight={0}
        preview={preview ? 'preview' : 'edit'}
        visibleDragbar={false}
        commands={commands}
        extraCommands={[]}
        textareaProps={{
          placeholder: editable ? '写下项目约定、常用命令或 AI 需要遵守的规则。' : '工作目录确定后即可编辑补充说明…',
          disabled: locked,
          'aria-label': '补充说明 Markdown 编辑器'
        }}
        onChange={text => { if (!locked) onChange(text ?? '') }}
      />
    </div>
    {notice ? <p className="terminal-notes__notice" role="status">{notice}</p> : null}
    <div className="terminal-notes__foot">
      <span className="terminal-notes__local" role="status" data-tone={locked ? undefined : dirty ? 'warning' : notes?.text ? 'success' : undefined}>
        <i aria-hidden="true" />{status}
      </span>
      <div className="terminal-notes__actions">
        {dirty && editable ? <button type="button" className="terminal-notes__button terminal-notes__quiet" disabled={locked} onClick={onRestore}>撤销修改</button> : null}
        <button type="button" className="terminal-notes__button terminal-notes__primary" disabled={locked || !dirty || conflict}
          title="保存补充说明（Ctrl/Cmd+S）" onClick={onSave}>保存</button>
      </div>
    </div>
    <div className="terminal-notes__sync">
      <span className="terminal-notes__sync-label"><NoteIcon kind="cloud" />账号同步</span>
      <span role="status" data-tone={link === 'conflict' ? 'danger' : link === 'pending' ? 'warning' : link === 'synced' ? 'success' : undefined}>{syncStatus}</span>
      {link === 'pending' ? <button type="button" className="terminal-notes__button terminal-notes__quiet terminal-notes__sync-action"
        disabled={locked || retrying} onClick={onRetrySync}>重试同步</button> : null}
      {link === 'conflict' ? <button type="button" className="terminal-notes__button terminal-notes__quiet terminal-notes__sync-action"
        disabled={locked || retrying} onClick={() => onRefresh(true)}>查看远程版本</button> : null}
    </div>
    <ConfirmDialog open={unlinkTarget !== null && notes !== null && Boolean(link) &&
      terminalNotesOwnerKey(unlinkTarget) === terminalNotesOwnerKey(notes) && unlinkTarget.accountNoteId === notes.accountNoteId}
      title="取消账号关联？" description="本地说明和账号说明都会保留。以后保存这份本地说明时将停止同步。"
      confirmLabel="取消关联" anchor={accountTrigger.current} containerRef={panelRef}
      onCancel={() => setUnlinkTarget(null)} onConfirm={() => { setUnlinkTarget(null); onUnlink() }} />
  </section>
}
