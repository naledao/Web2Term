// Offline unit test: node --test tests/focus-user-markdown.test.mjs
// Real user-bubble Markdown renderer with underlying ReactMarkdown (no CSS/Electron/network).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Script } from 'node:vm'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import remarkMath from 'remark-math'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import rehypeKatex from 'rehype-katex'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const previewRequire = createRequire(require.resolve('@uiw/react-markdown-preview'))
const { default: ReactMarkdown } = await import(pathToFileURL(previewRequire.resolve('react-markdown')).href)
const viewSource = readFileSync(new URL('../src/renderer/src/components/FocusChatView.tsx', import.meta.url), 'utf8')
const viewCss = readFileSync(new URL('../src/renderer/src/components/FocusChatView.css', import.meta.url), 'utf8')
const view = ts.createSourceFile('FocusChatView.tsx', viewSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

function initializer(file, name) {
  const find = node => ts.isVariableDeclaration(node) && node.name.getText(file) === name ? node.initializer : ts.forEachChild(node, find)
  const node = find(file)
  assert.ok(node, `Missing initializer ${name}`)
  return node.getText(file)
}
function fnDecl(file, name) {
  const node = file.statements.find(item => ts.isFunctionDeclaration(item) && item.name?.text === name)
  assert.ok(node, `Missing function ${name}`)
  return node.getText(file)
}

const htmlPreviewExports = {}
new Script(ts.transpileModule(readFileSync(new URL('../src/shared/focus-html-preview.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText).runInNewContext({ exports: htmlPreviewExports })
const codeExports = {}
new Script(ts.transpileModule(readFileSync(new URL('../src/renderer/src/components/FocusCodeBlock.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
}).outputText).runInNewContext({
  exports: codeExports,
  require(name) {
    return name === '@shared/focus-html-preview' ? htmlPreviewExports : require(name)
  }
})

const snippet = [
  `const BLOCK_MARKDOWN_PARENTS = ${initializer(view, 'BLOCK_MARKDOWN_PARENTS')};`,
  fnDecl(view, 'escapeMarkdownHtml'),
  fnDecl(view, 'safeMarkdownUrlTransform'),
  fnDecl(view, 'FocusUserMarkdownLink'),
  `const markdownPreviewRehypePlugins = ${initializer(view, 'markdownPreviewRehypePlugins')};`,
  `const userMarkdownRemarkPlugins = ${initializer(view, 'userMarkdownRemarkPlugins')};`,
  fnDecl(view, 'renderUserMarkdown'),
  `const FocusUserMarkdown = ${initializer(view, 'FocusUserMarkdown')};`,
  fnDecl(view, 'EditableUser'),
  'exports.FocusUserMarkdown = FocusUserMarkdown;',
  'exports.EditableUser = EditableUser;'
].join('\n')

const exports = {}
new Script(ts.transpileModule(snippet, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
}).outputText).runInNewContext({
  exports,
  require,
  memo: React.memo,
  useState: React.useState,
  useEffect: React.useEffect,
  useRef: React.useRef,
  remarkMath,
  rehypeKatex,
  FocusCodeBlock: codeExports.default,
  FocusCodeThemeContext: codeExports.FocusCodeThemeContext,
  FocusMarkdownPreviewContext: codeExports.FocusMarkdownPreviewContext,
  MDEditor: {
    Markdown: ({ source, wrapperElement, remarkPlugins = [], rehypePlugins = [], skipHtml, ...props }) =>
      React.createElement(
        'div',
        { ...wrapperElement, className: 'wmde-markdown' },
        React.createElement(
          ReactMarkdown,
          {
            ...props,
            // Match @uiw/react-markdown-preview quirks: skipHtml is inverted and rehypeRaw runs first.
            skipHtml: !skipHtml,
            remarkPlugins: [...remarkPlugins, remarkGfm],
            rehypePlugins: [rehypeRaw, ...rehypePlugins]
          },
          source
        )
      )
  }
})

const renderUser = (text, theme = 'light') =>
  renderToStaticMarkup(React.createElement(exports.FocusUserMarkdown, { text, theme }))

test('renders headings, bold text, ordered and unordered lists from relayed task messages', () => {
  const sample = [
    '【任务完成】',
    '',
    '收到，接入 SkyWalking 前需要先摸清 **hy 现有环境**。',
    '',
    '### 任务目标 (@技术支持)',
    '',
    '完成 SkyWalking 接入前的环境现状核查。',
    '',
    '1. 现有环境核查 (hy 本机实测):',
    '',
    '- 检查 hy 是否已安装或运行任何 SkyWalking 组件',
    '- 核查 hy 当前最新资源余量'
  ].join('\n')
  const html = renderUser(sample)
  assert.match(html, /data-color-mode="light"/)
  assert.match(html, /<p>【任务完成】<\/p>/)
  assert.match(html, /<strong>hy 现有环境<\/strong>/)
  assert.match(html, /<h3>任务目标 \(@技术支持\)<\/h3>/)
  assert.match(html, /<ol>[\s\S]*<li>现有环境核查 \(hy 本机实测\):<\/li>[\s\S]*<\/ol>/)
  assert.match(html, /<ul>[\s\S]*<li>检查 hy 是否已安装或运行任何 SkyWalking 组件<\/li>/)
})

test('preserves shell variables, prices, and regex parens while supporting display math', () => {
  const html = renderUser([
    'echo $HOME and $PATH',
    'pw=$(sed -n \'s/>\\([^ ]*\\)/\\1/p\') $pw',
    '价格 $10 和 $20',
    '',
    '$$x^2 + y^2 = z^2$$'
  ].join('\n'))
  assert.doesNotMatch(html, /\$HOME.*<\/span>.*\$PATH/)
  assert.match(html, /\$HOME and \$PATH/)
  assert.doesNotMatch(html, /\$\[\^ \]\*\$\//)
  assert.match(html, /pw=\$\(sed -n/)
  assert.match(html, /\$10 和 \$20/)
  assert.equal((html.match(/class="katex"/g) || []).length, 1)
  assert.doesNotMatch(html, /katex-error/)
})

test('escapes raw HTML and HTML comments safely instead of executing or swallowing them', () => {
  const html = renderUser([
    'a<b and c>d',
    '',
    '<script>alert(1)</script>',
    '',
    '<img src=x onerror=alert(1)>',
    '',
    '<!--rehype:style=color:red-->'
  ].join('\n'))
  assert.match(html, /<p>a&lt;b and c&gt;d<\/p>/)
  assert.match(html, /<p>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/p>/)
  assert.match(html, /<p>&lt;img src=x onerror=alert\(1\)&gt;<\/p>/)
  assert.match(html, /<p>&lt;!--rehype:style=color:red--&gt;<\/p>/)
  assert.doesNotMatch(html, /<script/i)
  assert.doesNotMatch(html, /<img/i)
  assert.doesNotMatch(html, /<[^>]*\bonerror=/i)
})

test('blocks dangerous URL schemes and keeps safe links opening externally', () => {
  const html = renderUser('[bad](javascript:alert(1)) [obf](javascript&#58;alert(1)) [data](data:text/html,hi) [ok](https://example.com) [mail](mailto:a@b.com) [anchor](#section)')
  assert.doesNotMatch(html, /javascript:/i)
  assert.doesNotMatch(html, /data:text\/html/i)
  assert.doesNotMatch(html, /href=""/)
  assert.match(html, /<span>bad<\/span>/)
  assert.match(html, /<span>obf<\/span>/)
  assert.match(html, /<span>data<\/span>/)
  assert.match(html, /<a href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer">ok<\/a>/)
  assert.match(html, /<a href="mailto:a@b\.com" target="_blank" rel="noopener noreferrer">mail<\/a>/)
  assert.match(html, /<a href="#section" rel="noopener noreferrer">anchor<\/a>/)
})

test('renders fenced code blocks through FocusCodeBlock and keeps single newlines intact', () => {
  const html = renderUser('第一行\n第二行\n\n```bash\necho $HOME\n```')
  assert.match(html, /<p>第一行\n第二行<\/p>/)
  assert.match(html, /class="focus-code-block"/)
  assert.match(html, /class="focus-code-block__language">Bash</)
  assert.match(html, /echo \$HOME/)
})

test('EditableUser renders Markdown when viewing and raw text in textarea when editing', () => {
  const text = '### 标题\n\n**加粗**'
  const viewing = renderToStaticMarkup(React.createElement(exports.EditableUser, {
    text,
    theme: 'dark',
    editable: false,
    open: false,
    disabled: false,
    block: null,
    onBlocked() {},
    onOpen() {},
    onClose() {},
    async onSend() { return null }
  }))
  assert.match(viewing, /class="focus-user__bubble"/)
  assert.match(viewing, /data-color-mode="dark"/)
  assert.match(viewing, /<h3>标题<\/h3>/)
  assert.match(viewing, /<strong>加粗<\/strong>/)

  const editing = renderToStaticMarkup(React.createElement(exports.EditableUser, {
    text,
    theme: 'dark',
    editable: true,
    open: true,
    disabled: false,
    block: null,
    onBlocked() {},
    onOpen() {},
    onClose() {},
    async onSend() { return null }
  }))
  assert.match(editing, /<textarea[^>]*>### 标题\n\n\*\*加粗\*\*<\/textarea>/)
  assert.doesNotMatch(editing, /<h3>/)
})

test('CSS scopes user-bubble markdown styles cleanly without breaking plain paragraphs', () => {
  assert.match(viewCss, /\.focus-user p,\.focus-history--user p\{white-space:pre-wrap;margin:0\}/)
  assert.match(viewCss, /\.focus-chat \.focus-user__bubble \.wmde-markdown\{[^}]*background:transparent;color:inherit/)
  assert.match(viewCss, /\.focus-chat \.focus-user__bubble \.wmde-markdown p\{white-space:pre-wrap;margin:0 0 10px\}/)
  assert.match(viewCss, /\.focus-chat \.focus-user__bubble \.wmde-markdown \.anchor\{display:none\}/)
})
