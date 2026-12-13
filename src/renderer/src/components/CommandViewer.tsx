import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import CodeMirror, { EditorState, EditorView } from '@uiw/react-codemirror'
import type { BasicSetupOptions } from '@uiw/react-codemirror'
import { StreamLanguage } from '@codemirror/language'
import { powerShell } from '@codemirror/legacy-modes/mode/powershell'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import type { AppTheme } from '../../../shared/types'
import { CODE_HIGHLIGHTING, EDITOR_THEME } from './editor-theme'

export type CommandLanguage = 'powershell' | 'shell'

interface CommandViewerProps {
  command: string
  description: string
  language: CommandLanguage
  theme: AppTheme
}

const COMMAND_LANGUAGES = {
  powershell: StreamLanguage.define(powerShell),
  shell: StreamLanguage.define(shell)
}

const VIEWER_SETUP: BasicSetupOptions = {
  lineNumbers: true,
  foldGutter: false,
  searchKeymap: true,
  highlightSelectionMatches: true,
  highlightActiveLine: false,
  highlightActiveLineGutter: false,
  history: false,
  historyKeymap: false,
  autocompletion: false,
  completionKeymap: false,
  closeBrackets: false,
  closeBracketsKeymap: false,
  indentOnInput: false,
  dropCursor: false
}

export default function CommandViewer({ command, description, language, theme }: CommandViewerProps): ReactElement {
  const [wrapLines, setWrapLines] = useState(true)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (copyState === 'idle') return
    const timer = window.setTimeout(() => setCopyState('idle'), 2000)
    return () => window.clearTimeout(timer)
  }, [copyState])
  const extensions = useMemo(() => [
    COMMAND_LANGUAGES[language],
    CODE_HIGHLIGHTING,
    EditorState.tabSize.of(2),
    EditorView.contentAttributes.of({ tabindex: '0', 'aria-label': '完整指令内容', 'aria-readonly': 'true' }),
    EditorState.phrases.of({ Find: '查找', next: '下一个', previous: '上一个', all: '全部',
      'match case': '区分大小写', regexp: '正则表达式', 'by word': '全词匹配', close: '关闭' }),
    ...(wrapLines ? [EditorView.lineWrapping] : [])
  ], [language, wrapLines])

  return (
    <>
      <header className="command-viewer__head">
        <div className="command-viewer__heading">
          <Dialog.Title className="command-viewer__title">完整指令</Dialog.Title>
          <span className="command-viewer__language">{language === 'powershell' ? 'PowerShell' : 'Shell / zsh / bash'}</span>
        </div>
        <div className="command-viewer__tools">
          {copyState === 'failed' ? <span className="command-viewer__error" role="alert">复制失败，请重试。</span> : null}
          <button type="button" className="command-viewer__button" onClick={async () => {
            try {
              // Preserve the original instruction, including whitespace and line endings.
              await navigator.clipboard.writeText(command)
              setCopyState('copied')
            } catch { setCopyState('failed') }
          }}>{copyState === 'copied' ? '已复制' : '复制指令'}</button>
          <button type="button" className="command-viewer__button" aria-pressed={wrapLines}
            onClick={() => setWrapLines((current) => !current)}>自动换行</button>
          <Dialog.Close className="command-viewer__button" title="关闭（Esc）">关闭</Dialog.Close>
        </div>
      </header>
      {description !== '' ? <Dialog.Description className="command-viewer__description">{description}</Dialog.Description> : null}
      <div className="command-viewer__body">
        <CodeMirror
          value={command}
          theme={EDITOR_THEME[theme]}
          height="100%"
          extensions={extensions}
          basicSetup={VIEWER_SETUP}
          readOnly
          editable={false}
          indentWithTab={false}
        />
      </div>
    </>
  )
}
