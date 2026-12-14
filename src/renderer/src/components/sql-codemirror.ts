import { EditorState } from '@uiw/react-codemirror'
import { MySQL, sql } from '@codemirror/lang-sql'

/** Shared by the read-only SQL viewer and the editable SQL editor so both color SQL alike. */
export const MYSQL_LANGUAGE = sql({ dialect: MySQL })

export const CHINESE_PHRASES = EditorState.phrases.of({
  Find: '查找',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  regexp: '正则表达式',
  'by word': '全词匹配',
  close: '关闭',
  'Go to line': '跳转到行',
  go: '跳转',
  'current match': '当前匹配',
  'on line': '所在行',
  'Fold line': '折叠行',
  'Unfold line': '展开行',
  'folded code': '已折叠的代码',
  unfold: '展开',
  'Folded lines': '已折叠行',
  'Unfolded lines': '已展开行',
  to: '至'
})
