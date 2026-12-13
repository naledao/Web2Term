import { useMemo } from 'react'
import type { ReactElement } from 'react'
import CodeMirror, { EditorState, EditorView } from '@uiw/react-codemirror'
import type { BasicSetupOptions } from '@uiw/react-codemirror'
import type { AppTheme } from '../../../shared/types'
import { CODE_HIGHLIGHTING, EDITOR_THEME } from './editor-theme'
import { CHINESE_PHRASES, MYSQL_LANGUAGE } from './sql-codemirror'

interface SqlEditorProps {
  value: string
  onChange: (value: string) => void
  theme: AppTheme
  label: string
  placeholder?: string
  disabled?: boolean
  autoFocus?: boolean
  minHeight?: string
  maxHeight?: string
}

const EDITOR_SETUP: BasicSetupOptions = {
  lineNumbers: true,
  foldGutter: false,
  bracketMatching: true,
  closeBrackets: true,
  highlightActiveLine: true,
  highlightActiveLineGutter: true,
  highlightSelectionMatches: true,
  history: true,
  historyKeymap: true,
  indentOnInput: true,
  autocompletion: false,
  completionKeymap: false,
  searchKeymap: false
}

const SQL_LAYOUT = EditorView.baseTheme({
  '&': { fontSize: '13px' },
  '.cm-scroller': { fontFamily: "Consolas, 'Courier New', monospace", lineHeight: '1.7' },
  '.cm-content': { padding: '12px 0' },
  '.cm-line': { padding: '0 14px 0 10px' }
})

/** An editable MySQL field with syntax highlighting, in place of a plain textarea. */
export default function SqlEditor({
  value,
  onChange,
  theme,
  label,
  placeholder,
  disabled = false,
  autoFocus = false,
  minHeight = '230px',
  maxHeight = '50vh'
}: SqlEditorProps): ReactElement {
  const extensions = useMemo(() => [
    MYSQL_LANGUAGE,
    SQL_LAYOUT,
    CODE_HIGHLIGHTING,
    CHINESE_PHRASES,
    EditorState.tabSize.of(2),
    // Long column comments wrap instead of pushing a horizontal scrollbar into the dialog.
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': label })
  ], [label])

  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      theme={EDITOR_THEME[theme]}
      extensions={extensions}
      basicSetup={EDITOR_SETUP}
      placeholder={placeholder}
      editable={!disabled}
      readOnly={disabled}
      autoFocus={autoFocus}
      minHeight={minHeight}
      maxHeight={maxHeight}
    />
  )
}
