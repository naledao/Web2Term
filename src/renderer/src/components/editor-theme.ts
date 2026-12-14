import { EditorView } from '@uiw/react-codemirror'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'

// Let CodeMirror select its light/dark extensions, but resolve colors in the
// workspace so switching between two light or two dark palettes also works.
function editorTheme(dark: boolean) {
  return EditorView.theme({
    '&': { backgroundColor: 'transparent', color: 'var(--text)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-content': { caretColor: 'var(--text)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
    '.cm-gutters': {
      backgroundColor: 'var(--bg-chrome)', color: 'var(--text-muted)',
      border: 'none', borderRight: '1px solid var(--border)'
    },
    '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--accent) 7%, transparent)' },
    '.cm-activeLineGutter': { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'var(--editor-selection)'
    },
    '.cm-selectionMatch, .cm-searchMatch': { backgroundColor: 'var(--busy-soft)' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'var(--editor-selection)' },
    '.cm-placeholder': { color: 'var(--text-muted)' },
    '.cm-panels, .cm-tooltip': { backgroundColor: 'var(--bg-elevated)', color: 'var(--text)', borderColor: 'var(--border)' },
    '.cm-panel .cm-textfield, .cm-panel .cm-button': {
      background: 'var(--bg-input)', color: 'var(--text)', borderColor: 'var(--border)'
    },
    '.cm-panel .cm-button:hover': { background: 'var(--bg-hover)' }
  }, { dark })
}

export const EDITOR_THEME = { light: editorTheme(false), dark: editorTheme(true) }

export const CODE_HIGHLIGHTING = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.keyword, tags.atom, tags.bool, tags.null], color: 'var(--workbench-secondary)', fontWeight: '600' },
  { tag: [tags.name, tags.special(tags.string)], color: 'var(--accent)' },
  { tag: [tags.number, tags.typeName, tags.namespace], color: 'var(--busy)' },
  { tag: [tags.string, tags.quote], color: 'var(--ok)' },
  { tag: [tags.comment, tags.meta], color: 'var(--text-muted)', fontStyle: 'italic' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--text)' }
]))
