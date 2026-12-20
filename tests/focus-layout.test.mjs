// User-run only: node --test tests/focus-layout.test.mjs
// Actual extraction/parser/renderer with synthetic DOM; no Electron, session or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script, createContext } from 'node:vm'
import { test } from 'node:test'
import * as React from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

function load(path, dependencies = {}) {
  const exports = {}
  new Script(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText).runInNewContext({ exports, require: name => dependencies[name] ?? {}, URL, Buffer })
  return exports
}
const fileLinks = load('../src/shared/focus-file-links.ts')
const imageDownloads = load('../src/shared/focus-image-download.ts')
const citations = load('../src/shared/focus-citations.ts')
const { CHATGPT_PAGE } = load('../src/shared/platforms.ts')
const { parseFocusLayout, validFocusLayoutUrl } = load('../src/shared/focus-layout.ts', { './focus-file-links': fileLinks, './focus-citations': citations })
const { cleanFocusAnswer } = load('../src/shared/focus-chat.ts')
const messageLinks = load('../src/renderer/src/components/FocusMessageLink.tsx', { react: React, 'react/jsx-runtime': jsxRuntime,
  '@shared/focus-file-links': fileLinks, './FocusCitationLink': { FocusCitationContext: React.createContext(null),
    default: props => citations.parseFocusCitationHref(props.href)
      ? React.createElement('button', { className: 'fixture-citation-trigger' }, citations.parseFocusCitationHref(props.href).label)
      : React.createElement('a', { href: props.href }, props.children) },
  './FocusFilePreview': { FocusFilePreviewContext: React.createContext(null) } })
const { default: FocusLayout } = load('../src/renderer/src/components/FocusLayout.tsx', { react: React, 'react/jsx-runtime': jsxRuntime,
  '@shared/focus-file-links': fileLinks, '@shared/focus-image-download': imageDownloads, '@shared/focus-citations': citations, './FocusMessageLink': messageLinks })
const source = readFileSync(new URL('../src/main/injected/send-interceptor.js', import.meta.url), 'utf8')
const ast = ts.createSourceFile('page.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
function find(predicate, node = ast) { return predicate(node) ? node : ts.forEachChild(node, child => find(predicate, child)) }
function helper(name, context) {
  const node = find(node => ts.isVariableDeclaration(node) && node.name.getText(ast) === name)
  return new Script('(' + node.initializer.getText(ast) + ')').runInContext(context)
}
const rules = { rootSelector: '[data-dil-message-id]', sourceIdAttr: 'data-dil-message-id', cardSelector: '[data-d-has-border]',
  groupSelector: '[role="radiogroup"][data-d-component]' }

class Element {
  constructor(tag, attrs = {}, children = [], css = {}, inline = {}) {
    this.nodeType = 1; this.tagName = tag.toUpperCase(); this.attrs = attrs; this.childNodes = children.map(value => typeof value === 'string' ? { nodeType: 3, nodeValue: value } : value)
    for (const child of this.childNodes) child.parentElement = this
    this.style = { getPropertyValue: key => inline[key] ?? '' }
    this.css = { display: ['span', 'strong', 'svg', 'path'].includes(tag) ? 'inline' : 'block', visibility: 'visible',
      color: 'rgb(13, 13, 13)', backgroundColor: 'rgba(0, 0, 0, 0)', fontSize: '16px', lineHeight: '26px', fontWeight: '400',
      fontStyle: 'normal', textAlign: 'start', whiteSpace: 'normal', opacity: '1', flexDirection: 'row', flexWrap: 'nowrap',
      alignItems: 'normal', justifyContent: 'normal', alignSelf: 'auto', flexGrow: '0', flexShrink: '1', flexBasis: 'auto',
      minWidth: 'auto', maxWidth: 'none', minHeight: 'auto', maxHeight: 'none', rowGap: 'normal', columnGap: 'normal',
      width: '768px', height: 'auto', borderRadius: '0px', borderTopStyle: 'solid', gridTemplateColumns: 'none',
      gridRow: 'auto', gridColumn: 'auto', ...Object.fromEntries(['Top', 'Right', 'Bottom', 'Left'].flatMap(side =>
        [['padding' + side, '0px'], ['margin' + side, '0px'], ['border' + side + 'Width', '0px']])), ...css }
    this.isConnected = true
  }
  get children() { return this.childNodes.filter(node => node.nodeType === 1) }
  get textContent() { return this.childNodes.map(node => node.nodeType === 3 ? node.nodeValue : node.textContent).join('') }
  get innerText() { return this.childNodes.map(node => node.nodeType === 3 ? node.nodeValue : node.innerText).join('\n') }
  getAttribute(key) { return this.attrs[key] ?? null }
  hasAttribute(key) { return key in this.attrs }
  getBoundingClientRect() { return { width: Number.parseFloat(this.css.width) || 768 } }
  contains(node) { return node === this || this.children.some(child => child.contains(node)) }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()))
    if (selector === CHATGPT_PAGE.answerImages.replySelector) return this.hasAttribute('data-response-body') &&
      this.hasAttribute('data-chatgpt-search-message-ids') && !!this.querySelector('[data-testid="generated-image-gallery"]')
    if (selector === CHATGPT_PAGE.answerImages.imageSelector) return this.tagName === 'IMG' &&
      !!this.closest('[data-testid="generated-image-preview"]')?.closest('[data-testid="generated-image-gallery"]')
    if (selector === rules.rootSelector) return this.hasAttribute('data-dil-message-id')
    if (selector === rules.cardSelector) return this.hasAttribute('data-d-has-border')
    if (selector === rules.groupSelector) return this.attrs.role === 'radiogroup'
    if (selector === '[data-d-component]') return this.hasAttribute('data-d-component')
    const attributes = /^(\w+)?((?:\[[^\]]+\])+)$/.exec(selector)
    if (attributes) return (!attributes[1] || this.tagName.toLowerCase() === attributes[1]) &&
      [...attributes[2].matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)].every(([, key, value]) => value === undefined ? this.hasAttribute(key) : this.getAttribute(key) === value)
    return this.tagName.toLowerCase() === selector
  }
  querySelectorAll(selector) {
    if (selector === ':scope > th, :scope > td') return this.children.filter(child => ['TH', 'TD'].includes(child.tagName))
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)])
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
}
const box = (children, css = {}, inline = {}) => new Element('div', { 'data-d-component': 'Box' }, children, css, inline)
function fixture() {
  const icon = new Element('svg', { viewBox: '0 0 24 24', width: '20', height: '20', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' },
    [new Element('path', { d: 'M4 4h6v6H4z M14 4h6v6h-6z', onclick: 'alert(1)' })], { width: '20px', height: '20px' })
  const title = new Element('strong', {}, ['高校行政工作台'], { fontWeight: '600' })
  const header = box([icon, box([title, new Element('small', {}, ['办公效率中心 · 首页'], { fontSize: '12px', color: 'rgb(110, 110, 110)' })]),
    new Element('span', {}, ['桌面版'])], { display: 'flex', columnGap: '12px', alignItems: 'center', borderBottomWidth: '1px', paddingBottom: '16px' })
  const nav = box(['首页', 'Excel 工具', 'Word 工具', 'PDF 工具', '文件工具', '我的模板', '处理记录'].map(label => new Element('p', {}, [label])),
    { display: 'flex', flexDirection: 'column', rowGap: '12px', flexShrink: '0', width: '120px' }, { width: '120px' })
  const cards = ['Excel 处理', 'Word 处理', 'PDF 处理', '文件整理'].map(label => new Element('div',
    { 'data-d-component': 'Box', 'data-d-has-border': '' }, [new Element('strong', {}, [label]), new Element('p', {}, ['批量处理 · 本地运行'])],
    { borderTopWidth: '1px', borderRightWidth: '1px', borderBottomWidth: '1px', borderLeftWidth: '1px', borderRadius: '8px', paddingTop: '12px', paddingRight: '12px', paddingBottom: '12px', paddingLeft: '12px' }))
  const grid = box(cards, { display: 'grid', gridTemplateColumns: '300px 300px', rowGap: '12px', columnGap: '12px' })
  const input = new Element('input', { type: 'search', placeholder: '搜索工具，例如：合并 Excel', value: 'private draft', oninput: 'steal()' })
  const main = box([new Element('h3', {}, ['今天要处理什么？'], { fontSize: '18px', fontWeight: '600' }), input, grid,
    new Element('p', {}, ['最近使用']), new Element('p', {}, ['批量生成通知书'])], { display: 'flex', flexDirection: 'column', rowGap: '12px', flexGrow: '1', flexBasis: '0%' })
  const outer = new Element('div', { 'data-d-component': 'Box', 'data-d-has-border': '' },
    [header, box([nav, main], { display: 'flex', columnGap: '16px', paddingTop: '16px' }), new Element('p', {}, ['界面布局示意，非已开发软件'])],
    { borderTopWidth: '1px', borderRightWidth: '1px', borderBottomWidth: '1px', borderLeftWidth: '1px', borderRadius: '20px',
      paddingTop: '16px', paddingRight: '16px', paddingBottom: '16px', paddingLeft: '16px' })
  const dil = new Element('div', { 'data-dil-message-id': 'answer-layout' }, [outer])
  const answer = new Element('div', {}, [new Element('h2', {}, ['一、整体产品形态']), dil, new Element('h2', {}, ['二、核心功能模块'])])
  const context = createContext({ PAGE: { focus: { smartUi: rules }, answerCharts: null }, Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    collapse: value => String(value || '').replace(/\s+/g, ' ').trim(), getComputedStyle: node => node.css,
    replyRootOf: () => answer, messageIdOf: () => 'answer-layout', isVisibleElement: node => node.css.display !== 'none',
    URL, location: { href: 'https://chatgpt.com/c/layout' } })
  context.focusLayoutImageCopies = helper('focusLayoutImageCopies', context)
  context.copyRenderedImage = helper('copyRenderedImage', context)
  context.smartUiCardsOf = () => []
  context.smartUiMarkdown = () => assert.fail('no radio card in this fixture')
  context.smartUiLayoutsOf = helper('smartUiLayoutsOf', context)
  context.layoutMarkdown = helper('layoutMarkdown', context)
  return { context, answer, outer, dil, nav, grid, icon, input, layouts: context.smartUiLayoutsOf, markdown: helper('readReplyMarkdown', context) }
}

test('ChatGPT image-only galleries use their enclosing turn ID and render a bounded blob preview', () => {
  const { context, markdown } = fixture()
  const image = (src, alt = '山间日出') => Object.assign(new Element('img', { src, alt }), {
    complete: true, naturalWidth: 1672, naturalHeight: 941
  })
  const source = 'blob:https://chatgpt.com/active-image'
  const preview = item => new Element('div', { 'data-image-preview-tile': '' }, [
    new Element('button', { 'data-testid': 'generated-image-preview', 'aria-hidden': 'false' }, [image(item), '编辑'])
  ])
  const reply = new Element('div', { 'data-response-body': '', 'data-chatgpt-search-message-ids': 'generated generated' }, [
    new Element('div', { 'data-testid': 'generated-image-gallery' }, [preview(source), preview(source), preview('https://host.example/foreign.png')]),
    image('blob:https://chatgpt.com/unrelated')
  ])
  const turnId = '7ccb76a6-3320-41a9-8ce4-ff99225645b0'
  const user = new Element('div', { 'data-message-author-role': 'user' }, [image('blob:https://chatgpt.com/user-attachment')])
  const group = new Element('div', { 'data-turn-key': turnId }, [user, reply])
  Object.assign(context, {
    PAGE: { ...CHATGPT_PAGE, focus: null }, replyRootOf: node => node, replyIsGenerating: () => false,
    location: { href: 'https://chatgpt.com/c/image', origin: 'https://chatgpt.com' },
    queryAll: selectors => group.querySelectorAll(selectors.join(', ')),
    document: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/png;base64,YQ==' }) }
  })
  for (const name of ['messageIdAttrs', 'messageIdOf', 'answerImageTurnId', 'queryAllAssistant', 'isAssistantTurn',
    'answerImageSource', 'answerImageScopesOf', 'answerImageItemsOf', 'answerImagesOf', 'readyAnswerImage', 'readAnswerImageMarkdown']) {
    context[name] = helper(name, context)
  }
  assert.deepEqual([...context.queryAllAssistant()], [reply])
  assert.equal(context.isAssistantTurn(reply), true)
  assert.equal(context.isAssistantTurn(user), false)
  assert.equal(context.answerImagesOf(reply).length, 2)
  const rendered = markdown(reply)
  assert.doesNotMatch(rendered, /编辑|attachment|foreign\.png|blob:/)
  const data = parseFocusLayout(/<!--focus-layout (.+) -->/.exec(rendered)?.[1] ?? '')
  assert.equal(data?.sourceMessageId, 'image-turn:' + turnId)
  assert.equal(data.root.children.length, 1)
  assert.equal(data.root.children[0].attrs.alt, '山间日出')
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.match(html, /focus-layout--generated-images/)
  assert.ok(html.includes(`data-focus-image-turn="image-turn:${turnId}"`))
  assert.match(html, /<img .*src="data:image\/png;base64,YQ=="/)
  assert.ok(imageDownloads.validFocusImageTarget({ sourceMessageId: data.sourceMessageId, previewSource: data.root.children[0].attrs.src }))
  assert.equal(imageDownloads.validFocusImageTarget({ sourceMessageId: data.sourceMessageId, previewSource: 'https://foreign.example/image.png' }), false)
})

test('ChatGPT mixed image and completion-marker replies keep the gallery preview and turn image ID', () => {
  const { context, markdown } = fixture()
  const Node = { TEXT_NODE: 3, ELEMENT_NODE: 1, DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_CONTAINS: 8, DOCUMENT_POSITION_CONTAINED_BY: 16 }
  const image = (src, alt = '雪山湖泊') => Object.assign(new Element('img', { src, alt }), {
    complete: true, naturalWidth: 1672, naturalHeight: 941
  })
  const source = 'blob:https://chatgpt.com/landscape'
  const gallery = new Element('div', { 'data-response-body': '', 'data-chatgpt-search-message-ids': 'generated' }, [
    new Element('div', { 'data-testid': 'generated-image-gallery' }, [
      new Element('div', { 'data-image-preview-tile': '' }, [
        new Element('button', { 'data-testid': 'generated-image-preview', 'aria-hidden': 'false' }, [image(source), '编辑'])
      ])
    ])
  ])
  const turnId = '6b279c95-7358-83e8-aa04-7d1370e9d8b2'
  const user = new Element('div', { 'data-message-author-role': 'user' }, [image('blob:https://chatgpt.com/user-photo')])
  const preamble = new Element('div', { 'data-chatgpt-selection-message-id': 'preamble-id', 'data-markdown-text-style': 'assistant-message' }, ['准备生成'])
  const between = new Element('div', { 'data-chatgpt-selection-message-id': 'between-id', 'data-markdown-text-style': 'assistant-message' }, ['图片已完成'])
  const finalInner = new Element('div', { 'data-dil-response': '', 'data-dil-message-id': '3abb920d-6bfe-4c0d-9db3-edbccd93fe22' }, ['【任务完成】'])
  const finalOuter = new Element('div', { 'data-chatgpt-selection-message-id': '3abb920d-6bfe-4c0d-9db3-edbccd93fe22' }, [finalInner])
  const trailingNonAssistant = new Element('div', {}, ['底部按钮'])
  const group = new Element('div', { 'data-turn-key': turnId }, [user, preamble, gallery, between, finalOuter, trailingNonAssistant])
  const nextTurnText = new Element('div', { 'data-chatgpt-selection-message-id': 'next-turn-id', 'data-markdown-text-style': 'assistant-message' }, ['下一轮回答'])
  const nextGroup = new Element('div', { 'data-turn-key': '11111111-2222-3333-4444-555555555555' }, [nextTurnText])
  const thread = new Element('div', {}, [group, nextGroup])
  const order = new Map()
  const walk = node => { order.set(node, order.size); for (const child of node.children) walk(child) }
  walk(thread)
  Element.prototype.compareDocumentPosition = function (other) {
    if (this === other) return 0
    if (this.contains(other)) return Node.DOCUMENT_POSITION_CONTAINED_BY | Node.DOCUMENT_POSITION_FOLLOWING
    if (other.contains(this)) return Node.DOCUMENT_POSITION_CONTAINS | Node.DOCUMENT_POSITION_PRECEDING
    return (order.get(this) ?? -1) < (order.get(other) ?? -1) ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING
  }
  try {
    Object.assign(context, {
      PAGE: { ...CHATGPT_PAGE, focus: null }, Node, replyRootOf: node => node, replyIsGenerating: () => false,
      location: { href: 'https://chatgpt.com/c/' + turnId, origin: 'https://chatgpt.com' },
      queryAll: selectors => thread.querySelectorAll(selectors.join(', ')),
      document: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/webp;base64,YQ==' }) }
    })
    for (const name of ['messageIdAttrs', 'messageIdOf', 'answerImageTurnId', 'queryAllAssistant', 'isAssistantTurn',
      'answerImageSource', 'answerImageScopesOf', 'answerImageItemsOf', 'answerImagesOf', 'readyAnswerImage', 'readAnswerImageMarkdown']) {
      context[name] = helper(name, context)
    }
    assert.equal(context.answerImagesOf(preamble).length, 0, 'text before gallery does not claim it')
    assert.equal(context.answerImagesOf(between).length, 0, 'earlier text does not duplicate gallery claimed by later text')
    assert.equal(context.answerImagesOf(user).length, 0)
    assert.equal(context.answerImagesOf(trailingNonAssistant).length, 0)
    assert.equal(context.isAssistantTurn(trailingNonAssistant), false)
    assert.equal(context.answerImagesOf(nextTurnText).length, 0, 'next turn does not cross turn boundary')
    assert.equal(context.answerImagesOf(finalOuter).length, 1)
    assert.equal(context.answerImagesOf(finalInner).length, 1)

    const rendered = markdown(finalOuter)
    const cleaned = cleanFocusAnswer(rendered, 'chatgpt')
    assert.doesNotMatch(cleaned, /【任务完成】/)
    const data = parseFocusLayout(/<!--focus-layout (.+) -->/.exec(cleaned)?.[1] ?? '')
    assert.equal(data?.sourceMessageId, 'image-turn:' + turnId)
    assert.equal(data.kind, 'gallery')
    assert.equal(data.root.children[0].attrs.alt, '雪山湖泊')
    const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
    assert.match(html, /focus-layout--generated-images/)
    assert.ok(html.includes(`data-focus-image-turn="image-turn:${turnId}"`))

    // Nested text inside the same gallery response body also keeps the image-turn ID.
    const nestedText = new Element('div', { 'data-chatgpt-selection-message-id': 'nested-id' }, ['【任务完成】'])
    const nestedGallery = new Element('div', { 'data-response-body': '', 'data-chatgpt-search-message-ids': 'generated' }, [
      new Element('div', { 'data-testid': 'generated-image-gallery' }, [
        new Element('div', { 'data-image-preview-tile': '' }, [
          new Element('button', { 'data-testid': 'generated-image-preview', 'aria-hidden': 'false' }, [image(source), '编辑'])
        ])
      ]),
      nestedText
    ])
    new Element('div', { 'data-turn-key': turnId }, [nestedGallery])
    const nestedRendered = markdown(nestedText)
    const nestedData = parseFocusLayout(/<!--focus-layout (.+) -->/.exec(cleanFocusAnswer(nestedRendered, 'chatgpt'))?.[1] ?? '')
    assert.equal(nestedData?.sourceMessageId, 'image-turn:' + turnId)
  } finally {
    delete Element.prototype.compareDocumentPosition
  }
})

function stageList(tag = 'div') {
  const rows = ['V0.1 — 最小可用版本', 'V0.2 — 日常办公版本', 'V1.0 — 可扩展平台'].map((title, index) => {
    const icon = new Element('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' },
      [new Element('path', { d: 'M5 3v18 M5 4h12v8H5' })], { width: '20px', height: '20px' })
    const text = box([new Element('p', {}, [title], { fontWeight: '600' }), new Element('p', {}, ['阶段说明 ' + (index + 1) + '：文件预览、批量处理和错误提示。'])],
      { display: 'flex', flexDirection: 'column', rowGap: '4px', flexGrow: '1', flexBasis: '0%' })
    return new Element(tag === 'ol' ? 'li' : 'div', { 'data-d-component': 'Item' }, [icon, text],
      { display: 'flex', flexDirection: 'row', columnGap: '16px', alignItems: 'flex-start', paddingTop: '20px', paddingBottom: '20px' })
  })
  const divider = () => new Element('div', { 'data-d-component': 'Divider' }, [],
    // User log: 17px occupied height = 1px line + 8px top/bottom spacing.
    { height: '1px', paddingTop: '8px', paddingBottom: '8px', backgroundColor: 'rgba(0, 0, 0, 0.1)' })
  return new Element(tag, { 'data-d-component': 'List' }, tag === 'ol' ? rows : [rows[0], divider(), rows[1], divider(), rows[2]],
    { display: 'flex', flexDirection: 'column' })
}

function append(parent, ...children) {
  for (const child of children) { child.parentElement = parent; parent.childNodes.push(child) }
}

function websiteGallery() {
  const images = [], cards = ['Linear', 'Raycast'].map(name => {
    const image = new Element('img', { src: 'https://images.example.com/' + name.toLowerCase() + '-small.webp',
      alt: name + ' 官网预览', onerror: 'steal()', srcset: 'do not copy' }, [],
    { width: '450px', height: '337.5px', objectFit: 'cover' })
    image.currentSrc = 'https://images.example.com/' + name.toLowerCase() + '.webp'
    images.push(image)
    const frame = box([image], { borderRadius: '20px', backgroundColor: 'rgb(244, 244, 244)', overflow: 'hidden' })
    return box([frame, new Element('a', { href: 'https://' + name.toLowerCase() + '.app/' },
      [new Element('strong', {}, [name + ' ↗'], { fontWeight: '600' })]), new Element('small', {}, [name + ' 的设计参考说明。'])],
    { display: 'flex', flexDirection: 'column', rowGap: '8px' })
  })
  return { gallery: box(cards, { display: 'grid', gridTemplateColumns: '450px 450px', columnGap: '12px', rowGap: '16px' }), images }
}

test('website reference cards retain both previews, crop ratios, links and captions without absorbing prose or citations', () => {
  const f = fixture(), { gallery } = websiteGallery()
  f.dil.childNodes = []; f.answer.childNodes = [f.dil]
  const citation = new Element('a', { href: 'https://linear.app/method' }, [
    box([new Element('span', {}, ['The system for product development']), new Element('span', {}, ['+2'])], { display: 'flex' })])
  append(f.dil, new Element('h2', {}, ['二、视觉 UI 设计方向']), new Element('p', {}, ['参考下面两个产品官网：']), gallery,
    new Element('p', {}, ['两个案例优先展示产品价值。']), citation, new Element('h2', {}, ['三、下一步设计']))
  const layouts = f.layouts({})
  assert.equal(layouts.length, 1, 'a source link is not a standalone flex layout')
  assert.equal(layouts[0].element, gallery)
  const data = parseFocusLayout(JSON.stringify(layouts[0].data))
  assert.ok(data)
  assert.equal(data.kind, 'gallery')
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.equal((html.match(/<img\b/g) ?? []).length, 2)
  assert.match(html, /src="https:\/\/images.example.com\/linear.webp"/)
  assert.match(html, /src="https:\/\/images.example.com\/raycast.webp"/)
  assert.match(html, /aspect-ratio:1.3333 \/ 1/)
  assert.match(html, /object-fit:cover/)
  assert.match(html, /border-radius:20px/)
  assert.match(html, /href="https:\/\/linear.app\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/)
  assert.equal((html.match(/referrerPolicy="no-referrer"/gi) ?? []).length, 2)
  assert.match(html, /focus-layout--gallery/)
  assert.match(html, /min-width:0/)
  assert.match(html, /grid-template-columns:0.5fr 0.5fr/)
  assert.match(html, /Linear 的设计参考说明。[\s\S]*Raycast 的设计参考说明。/)
  assert.doesNotMatch(html, /onerror|srcset|steal\(\)|-small.webp/)
  const markdown = f.markdown({})
  assert.equal((markdown.match(/<!--focus-layout /g) ?? []).length, 1)
  assert.match(markdown, /参考下面两个产品官网：\s+<!--focus-layout /)
  assert.match(markdown, /两个案例优先展示产品价值。\s+\[The system for product development\+2\]\(https:\/\/linear.app\/method\)/)
  assert.match(markdown, /## 三、下一步设计$/)
})

test('sandbox downloads inside rich layouts remain file controls through extraction, validation and rendering', () => {
  const f = fixture()
  const href = 'sandbox:/mnt/data/article-views-ii-replica.html'
  const download = new Element('a', { href }, ['下载完整 HTML 页面'])
  const preview = new Element('a', { href }, ['查看页面预览'])
  // Use a measured layout shape rather than treating ordinary prose as a layout.
  f.grid.childNodes = []; append(f.grid, box([download, preview]))
  const layouts = f.layouts({})
  assert.ok(layouts.length > 0)
  const data = parseFocusLayout(JSON.stringify(layouts[0].data))
  assert.ok(data)
  assert.match(JSON.stringify(data), /#web2term-file=/)
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.equal((html.match(/focus-file-link__trigger/g) ?? []).length, 2)
  assert.match(html, /下载完整 HTML 页面/)
  assert.match(html, /查看页面预览/)
  assert.doesNotMatch(html, /<a[^>]*href="sandbox:/)
})

test('the measured pressable span retains a native file marker in prose and rich layouts', () => {
  for (const rich of [false, true]) {
    const f = fixture()
    f.context.PAGE.focus.files = { nativeLinkSelector: 'span[data-d-component="pressable"][role="link"][tabindex="0"]' }
    f.context.focusNativeFileLinksOf = helper('focusNativeFileLinksOf', f.context)
    f.context.focusNativeFileHref = helper('focusNativeFileHref', f.context)
    const link = new Element('span', { 'data-d-component': 'pressable', role: 'link', tabindex: '0', 'aria-label': '下载 HTML 页面' },
      [new Element('span', { 'data-d-component': 'text' }, ['下载 HTML 页面'])])
    link.onclick = () => {}
    if (rich) append(f.grid, box([link]))
    else { f.dil.childNodes = []; append(f.dil, new Element('p', {}, [link])) }
    const entries = f.context.focusNativeFileLinksOf({})
    assert.equal(entries.length, 1)
    assert.equal(link.hasAttribute('href'), false, 'the live probe found a link role without href')
    const href = f.context.focusNativeFileHref(entries[0].data)
    assert.deepEqual(JSON.parse(JSON.stringify(fileLinks.parseFocusNativeFileHref(href))), JSON.parse(JSON.stringify(entries[0].data)))
    if (rich) {
      const data = parseFocusLayout(JSON.stringify(f.layouts({})[0].data))
      assert.ok(data)
      assert.match(renderToStaticMarkup(React.createElement(FocusLayout, { data })), /focus-file-link__trigger/)
    } else {
      const markdown = f.markdown({})
      assert.match(markdown, /\[下载 HTML 页面\]\(#web2term-native-file=/)
      assert.doesNotMatch(fileLinks.cleanFocusFileLinkCopy(markdown), /nativeIndex|web2term-native-file|signature/)
      link.attrs['aria-disabled'] = 'true'
      assert.equal(f.context.focusNativeFileLinksOf({}).length, 0)
    }
  }
})

test('image discovery accepts image-only galleries and lazy images without mistaking image frames for progress', () => {
  const f = fixture(), { gallery, images } = websiteGallery()
  f.dil.childNodes = []; append(f.dil, gallery)
  for (const card of gallery.children) card.childNodes = [card.childNodes[0]]
  images[0].currentSrc = ''; images[0].attrs.src = ''
  images[0].attrs['data-src'] = '/assets/linear-preview.webp'
  const layouts = f.layouts({})
  assert.equal(layouts.length, 1)
  const data = parseFocusLayout(JSON.stringify(layouts[0].data))
  assert.ok(data, 'image-only presentation trees must survive the no-text guard')
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.equal((html.match(/<img\b/g) ?? []).length, 2)
  assert.match(html, /src="https:\/\/chatgpt.com\/assets\/linear-preview.webp"/)
  assert.doesNotMatch(html, /progressbar/)
  const css = readFileSync(new URL('../src/renderer/src/components/FocusLayout.css', import.meta.url), 'utf8')
  assert.match(css, /@container focus-gallery \(max-width:560px\)/)
  assert.match(css, /grid-template-columns:minmax\(0,1fr\)!important/)
  const renderer = readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8')
  assert.match(renderer, /img-src 'self' data: blob: https: theme-background:;/)
  assert.match(renderer, /connect-src 'self' ws: wss: pdf-asset:;/)
})

function diagramFixture(src) {
  const f = fixture(), image = new Element('img', { src, alt: 'Quartz 的整体架构' }, [], { width: '900px', height: '1000px' })
  image.currentSrc = src
  f.dil.childNodes = []; f.answer.childNodes = [f.dil]
  const frame = new Element('div', { 'data-d-component': 'Box', 'data-d-has-border': '' }, [image])
  append(f.dil, new Element('h2', {}, ['一、Quartz 的整体架构']), frame, new Element('h2', {}, ['二、Quartz 的执行流程']))
  return { ...f, image }
}

const diagramSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1000"><rect fill="#eee" width="900" height="1000"/><text x="10" y="30">Scheduler 调度器</text></svg>'
const pngData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBe8AAAAASUVORK5CYII='

test('native inline SVG and raster diagrams survive extraction, marker parsing and img rendering', () => {
  for (const src of ['data:image/svg+xml,' + encodeURIComponent(diagramSvg), 'data:image/svg+xml;utf8,' + diagramSvg,
    'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(diagramSvg),
    'data:image/svg+xml;base64,' + Buffer.from(diagramSvg).toString('base64'), pngData,
    // This passes the dedicated image boundary instead of the 16 KB attribute limit.
    'data:image/png;base64,' + 'AAAA'.repeat(5000)]) {
    const f = diagramFixture(src), layouts = f.layouts({})
    assert.equal(layouts.length, 1)
    const json = f.markdown({}).match(/<!--focus-layout (\{[^\n]*\}) -->/)[1]
    const data = parseFocusLayout(json)
    assert.ok(data)
    const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
    assert.match(html, /<img\b[^>]*src="data:image\//)
    assert.match(html, /alt="Quartz 的整体架构"/)
    assert.doesNotMatch(html, /图片暂时无法显示|<svg\b|<text\b/)
    if (src.includes('svg+xml') && !src.includes(';base64')) {
      const saved = data.root.children.find(node => node.tag === 'img').attrs.src
      assert.equal(decodeURIComponent(saved.slice(saved.indexOf(',') + 1)), diagramSvg)
      assert.ok(saved.includes('%23eee'), 'encode SVG colors instead of treating # as a URL fragment')
    }
    assert.match(f.markdown({}), /^## 一、Quartz 的整体架构\s+<!--focus-layout [\s\S]+## 二、Quartz 的执行流程$/)
  }
})

function nativeCanvas(f, encode = () => pngData) {
  const calls = [], sizes = []
  f.context.document = { createElement: tag => {
    assert.equal(tag, 'canvas')
    return { width: 0, height: 0, getContext: type => {
      assert.equal(type, '2d')
      return { drawImage: (...args) => calls.push(args) }
    }, toDataURL(type, quality) { sizes.push([this.width, this.height, type]); return encode(type, quality) } }
  } }
  return { calls, sizes }
}

test('native blob diagrams are copied once after loading and refreshed when their source changes', () => {
  const f = diagramFixture('blob:https://chatgpt.com/diagram-one'), canvas = nativeCanvas(f)
  Object.assign(f.image, { complete: false, naturalWidth: 1800, naturalHeight: 2000 })
  assert.match(JSON.stringify(f.layouts({})[0].data), /Quartz 的整体架构/)
  assert.equal(canvas.calls.length, 0, 'wait for decoded pixels without caching an incomplete image')
  f.image.complete = true
  let data = parseFocusLayout(JSON.stringify(f.layouts({})[0].data))
  assert.ok(data)
  let html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.ok(html.includes('src="' + pngData + '"'))
  assert.equal(canvas.calls.length, 1)
  assert.equal(canvas.calls[0][0], f.image)
  assert.deepEqual(canvas.sizes[0], [1440, 1600, 'image/png'])
  f.markdown({}); f.layouts({})
  assert.equal(canvas.calls.length, 1, 'polling reuses the copy')
  f.image.currentSrc = f.image.attrs.src = 'blob:https://chatgpt.com/diagram-two'
  data = parseFocusLayout(JSON.stringify(f.layouts({})[0].data))
  html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.ok(html.includes('src="' + pngData + '"'))
  assert.equal(canvas.calls.length, 2)
  assert.doesNotMatch(html, /blob:|图片暂时无法显示/)
})

test('decoded HTTPS images use native pixels when available and retain HTTPS if canvas access is denied', () => {
  const f = diagramFixture('https://chatgpt.com/backend-api/files/diagram')
  Object.assign(f.image, { complete: true, naturalWidth: 900, naturalHeight: 1000 })
  const canvas = nativeCanvas(f)
  assert.match(JSON.stringify(f.layouts({})[0].data), /data:image\/png;base64/)
  assert.equal(canvas.calls.length, 1)
  const g = diagramFixture('https://images.example.com/private.png')
  Object.assign(g.image, { complete: true, naturalWidth: 900, naturalHeight: 1000 })
  const denied = nativeCanvas(g, () => { throw new Error('SecurityError') })
  assert.match(JSON.stringify(g.layouts({})[0].data), /https:\/\/images.example.com\/private.png/)
  g.layouts({})
  assert.equal(denied.calls.length, 1, 'do not retry a tainted image on every poll')
})

test('temporary image copies downsize oversized data without dropping surrounding layout content', () => {
  const f = diagramFixture('blob:https://chatgpt.com/large-diagram')
  Object.assign(f.image, { complete: true, naturalWidth: 3600, naturalHeight: 4000 })
  let attempts = 0
  const canvas = nativeCanvas(f, () => ++attempts < 3 ? 'data:image/png;base64,' + 'AAAA'.repeat(40000) : pngData)
  const data = parseFocusLayout(JSON.stringify(f.layouts({})[0].data))
  assert.ok(data)
  assert.deepEqual(canvas.sizes.map(size => size.slice(0, 2)), [[1440, 1600], [1440, 1600], [922, 1024]])
  assert.match(JSON.stringify(data), /data:image\/png;base64/)
  const unavailable = diagramFixture('blob:https://other.example/diagram')
  Object.assign(unavailable.image, { complete: true, naturalWidth: 900, naturalHeight: 1000 })
  const untouched = nativeCanvas(unavailable)
  assert.doesNotMatch(JSON.stringify(unavailable.layouts({})[0].data), /blob:/)
  assert.equal(untouched.calls.length, 0)
})

test('image and card URL boundaries reject executable/local resources and excessive image trees', () => {
  for (const url of ['javascript:alert(1)', 'file:///C:/private.png', 'data:text/html,<svg/>', 'blob:https://chatgpt.com/uuid',
    'data:image/svg+xml,' + encodeURIComponent('<!DOCTYPE svg><svg/>'), 'data:image/svg+xml,%ZZ',
    'data:image/png,not-base64', 'data:image/png;base64,!!!!', 'data:image/png;base64,' + 'AAAA'.repeat(32768),
    'https://user:secret@example.com/a.png', 'https://example.com/\nimage.png', 'https://example.com/' + 'a'.repeat(4096)]) {
    assert.equal(validFocusLayoutUrl(url, true), false, url)
    const data = fixture().layouts({})[0].data
    data.root = { tag: 'img', attrs: { src: url, alt: 'bad' } }
    assert.equal(parseFocusLayout(JSON.stringify(data)), null)
  }
  assert.equal(validFocusLayoutUrl('http://example.com/a.png', true), false)
  assert.equal(validFocusLayoutUrl('https://images.example.com/a.webp', true), true)
  assert.equal(validFocusLayoutUrl(pngData, false), false, 'inline images do not become clickable data links')
  assert.equal(validFocusLayoutUrl('http://example.com/', false), true)
  const f = fixture(), { gallery, images } = websiteGallery()
  f.dil.childNodes = []; append(f.dil, gallery)
  images[0].currentSrc = 'javascript:alert(1)'; images[0].attrs.src = 'file:///C:/private.png'
  const layout = f.layouts({})[0].data
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data: parseFocusLayout(JSON.stringify(layout)) }))
  assert.equal((html.match(/<img\b/g) ?? []).length, 1)
  assert.match(html, /Linear 官网预览/)
  assert.doesNotMatch(html, /javascript:|file:|private.png/)
  for (const root of [{ tag: 'img', attrs: { src: 'https://example.com/a.png', onerror: 'steal()' } },
    { tag: 'a', attrs: { href: 'javascript:alert(1)' } }, { tag: 'img' },
    { tag: 'img', attrs: { src: 'https://example.com/a.png' }, children: ['invalid'] },
    { tag: 'div', style: { aspectRatio: 'url(https://example.com)' } },
    { tag: 'div', children: Array.from({ length: 13 }, () => ({ tag: 'img', attrs: { src: 'https://example.com/a.png' } })) }]) {
    assert.equal(parseFocusLayout(JSON.stringify({ ...layout, root })), null)
  }
})

function memorySummary() {
  const fill = box([], { height: '10px', width: '150.3px', backgroundColor: 'rgb(67, 134, 59)' })
  // These dimensions come from a stylesheet, not element.style.
  const track = box([fill], { height: '10px', width: '900px', borderRadius: '999px', backgroundColor: 'rgb(244, 244, 244)' })
  const header = box([new Element('strong', {}, ['物理内存使用率'], { fontWeight: '600' }),
    new Element('span', {}, ['16.7%'], { color: 'rgb(81, 157, 73)' })], { display: 'flex', justifyContent: 'space-between' })
  const stats = box(['总内存', '已使用', '可用内存'].map((label, index) => box([
    new Element('small', {}, [label], { color: 'rgb(120, 120, 120)' }),
    new Element('strong', {}, [['957 MiB', '160 MiB', '634 MiB'][index]],
      { fontWeight: '600', ...(index === 2 ? { color: 'rgb(81, 157, 73)' } : {}) })
  ])), { display: 'grid', gridTemplateColumns: '300px 300px 300px', columnGap: '12px' })
  const summary = box([header, track, stats], { display: 'flex', flexDirection: 'column', rowGap: '8px' })
  return { summary, header, track, fill, stats }
}

test('an unbordered memory summary retains its stylesheet progress, green values and three-column statistics as one fluid block', () => {
  const f = fixture(), { summary } = memorySummary()
  f.dil.childNodes = []; f.answer.childNodes = [f.dil]
  append(f.dil, new Element('p', {}, ['当前服务器内存状态良好，资源充足。']), summary,
    new Element('table', {}, [new Element('tr', {}, [new Element('td', {}, ['空闲内存']), new Element('td', {}, ['366 MiB'])])]),
    new Element('p', {}, ['结论：无需清理内存。']))
  const layouts = f.layouts({})
  assert.equal(layouts.length, 1)
  assert.equal(layouts[0].element, summary, 'keep header/bar/statistics together and leave prose/table outside')
  const data = parseFocusLayout(JSON.stringify(layouts[0].data))
  assert.ok(data)
  assert.equal(data.kind, 'metrics')
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.match(html, /focus-layout--metrics/)
  assert.match(html, /min-width:0/)
  assert.doesNotMatch(html, /min-width:560/)
  assert.match(html, /role="progressbar"[^>]*aria-valuenow="16.7"/)
  assert.match(html, /width:16.7%;height:100%/)
  assert.match(html, /height:10px/)
  assert.match(html, /background-color:var\(--fl-success\)/)
  assert.equal((html.match(/color:var\(--fl-success\)/g) ?? []).length, 3, 'the fill and both green values keep the same semantic color')
  assert.match(html, /grid-template-columns:0.333fr 0.333fr 0.333fr/)
  assert.match(html, /957 MiB[\s\S]*160 MiB[\s\S]*634 MiB/)
  const markdown = f.markdown({})
  assert.equal((markdown.match(/<!--focus-layout /g) ?? []).length, 1)
  assert.match(markdown, /^当前服务器内存状态良好，资源充足。\s+<!--focus-layout /)
  assert.match(markdown, /\| 空闲内存 \| 366 MiB \|[\s\S]*结论：无需清理内存。$/)
})

test('standalone progress is not dropped between separately rendered rows, including empty and full values', () => {
  for (const ratio of [0, .167, 1]) {
    const f = fixture(), { header, track, fill, stats } = memorySummary()
    fill.css.width = 900 * ratio + 'px'
    f.dil.childNodes = []
    append(f.dil, new Element('p', {}, ['前面的说明。']), header, track, stats)
    const layouts = f.layouts({})
    const bar = layouts.find(layout => layout.element === track)
    assert.ok(bar)
    const data = parseFocusLayout(JSON.stringify(bar.data))
    assert.ok(data, 'a textless progress tree is valid presentation data')
    const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
    assert.match(html, new RegExp('aria-valuenow="' + ratio * 100 + '"'))
    assert.ok(html.includes('width:' + ratio * 100 + '%'))
    assert.equal(bar.fallback, '进度：' + ratio * 100 + '%')
    assert.equal(layouts.length, 3)
  }
})

test('ARIA/native progress uses source values and safely normalizes a translated indicator', () => {
  for (const kind of ['aria', 'progress', 'meter', 'painted']) {
    const f = fixture(), { track, fill } = memorySummary()
    fill.css.width = '900px'; fill.css.transform = 'matrix(1, 0, 0, 1, -749.7, 0)'
    if (kind === 'aria') Object.assign(track.attrs, { role: 'progressbar', 'aria-label': '内存占用', 'aria-valuenow': '33.4', 'aria-valuemin': '0', 'aria-valuemax': '200' })
    if (kind === 'progress' || kind === 'meter') {
      track.tagName = kind.toUpperCase()
      Object.assign(track.attrs, { value: '.167', max: '1', 'aria-label': '内存占用' })
    }
    if (kind !== 'painted') fill.css.transform = 'matrix(1, 0, 0, 1, -10, 0)'
    f.dil.childNodes = []; append(f.dil, track)
    const data = parseFocusLayout(JSON.stringify(f.layouts({})[0].data))
    const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
    assert.match(html, /aria-valuenow="16.7"/)
    assert.match(html, /width:16.7%/)
    assert.doesNotMatch(html, /transform|matrix\(/)
    if (kind !== 'painted') assert.match(html, /aria-label="内存占用"/)
  }
})

test('colored metric values keep success, warning and danger tones across the renderer boundary', () => {
  const f = fixture(), { summary, header, track, fill } = memorySummary()
  f.dil.childNodes = []; append(f.dil, summary)
  for (const [color, token] of [['rgb(67, 134, 59)', 'success'], ['rgb(199, 145, 30)', 'warning'], ['rgb(199, 50, 50)', 'danger']]) {
    header.children[1].css.color = color; fill.css.backgroundColor = color
    track.css.backgroundColor = color.replace('rgb(', 'rgba(').replace(')', ', 0.12)')
    const data = parseFocusLayout(JSON.stringify(f.layouts({})[0].data))
    assert.ok(data)
    const saved = JSON.stringify(data)
    assert.ok(saved.includes('"color":"$' + token + '"'))
    assert.ok(saved.includes('"backgroundColor":"$' + token + '"'))
    assert.ok(saved.includes('"backgroundColor":"$' + token + 'Soft"'))
    const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
    assert.ok(html.includes('var(--fl-' + token + '-soft)'))
    assert.doesNotMatch(html, /\$success|\$warning|\$danger/)
  }
  header.children[1].css.color = 'color(srgb 0.26 0.53 0.23)'
  fill.css.backgroundColor = 'color(srgb 0.26 0.53 0.23)'
  const data = parseFocusLayout(JSON.stringify(f.layouts({})[0].data))
  assert.match(JSON.stringify(data), /"color":"\$success"/)
  assert.match(JSON.stringify(data), /"backgroundColor":"\$success"/)
})

test('native presentation extraction retains one complete dashboard with grid, sidebar, typography and SVG', () => {
  const f = fixture(), layouts = f.layouts({})
  assert.equal(layouts.length, 1, 'nested feature cards belong to the outer dashboard')
  const data = parseFocusLayout(JSON.stringify(layouts[0].data))
  assert.ok(data)
  const nodes = []
  const visit = node => { if (typeof node === 'string') return; nodes.push(node); (node.children ?? []).forEach(visit) }
  visit(data.root)
  assert.ok(nodes.some(node => node.style?.gridTemplateColumns === '0.5fr 0.5fr'))
  assert.ok(nodes.some(node => node.style?.width === '120px' && node.style?.flexDirection === 'column'))
  assert.ok(nodes.some(node => node.tag === 'path' && node.attrs.d.startsWith('M4')))
  const serialized = JSON.stringify(data)
  assert.match(serialized, /今天要处理什么/)
  assert.match(serialized, /搜索工具/)
  assert.equal(serialized.includes('private draft'), false)
  assert.equal(serialized.includes('onclick'), false)
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.match(html, /grid-template-columns:0.5fr 0.5fr/)
  assert.match(html, /<svg[^>]*viewBox="0 0 24 24"/)
  assert.match(html, /var\(--fl-muted\)/)
  assert.match(html, /界面布局示意，非已开发软件/)
})

test('Markdown stores the layout at its original position with a readable fallback and escaped marker', () => {
  const f = fixture(), markdown = f.markdown({})
  assert.match(markdown, /## 一、整体产品形态[\s\S]*<!--focus-layout /)
  assert.match(markdown, /> .*高校行政工作台[\s\S]*## 二、核心功能模块/)
  const json = markdown.match(/<!--focus-layout (\{[^\n]*\}) -->/)[1]
  assert.ok(parseFocusLayout(json))
  const layout = f.layouts({})[0]
  layout.data.label = '标题 --> <script>'
  const marker = f.context.layoutMarkdown(layout).split(' -->')[0]
  assert.equal(marker.includes('<script>'), false)
})

test('a completion reply stays Markdown with inline paths, filenames and punctuation in the same paragraph', () => {
  const f = fixture()
  const code = text => new Element('code', {}, [text])
  f.dil.childNodes = []
  f.answer.childNodes = [f.dil]
  append(f.dil,
    new Element('p', { 'data-d-component': 'Text' }, ['【任务完成】']),
    new Element('p', { 'data-d-component': 'Text' }, ['已成功解压至 ', code('/root/website-source-2/'), '。']),
    new Element('p', { 'data-d-component': 'Text' }, ['验证通过：', code('package.json'), '、',
      new Element('span', { 'data-markdown-copy': 'inline-code', 'data-d-component': 'Text' }, ['app/']), '、', code('public/'), ' 等项目文件均已存在。']),
    new Element('p', { 'data-d-component': 'Text' }, ['解压过程未覆盖已有文件。']))
  assert.equal(f.layouts({}).length, 0, 'ordinary Text components must not create a presentation tree')
  const markdown = f.markdown({})
  assert.equal(cleanFocusAnswer(markdown), [
    '已成功解压至 `/root/website-source-2/`。',
    '验证通过：`package.json`、`app/`、`public/` 等项目文件均已存在。',
    '解压过程未覆盖已有文件。'
  ].join('\n\n'))
  assert.equal(markdown.includes('<!--focus-layout'), false)
})

test('an unbordered grid remains a layout while its surrounding completion prose stays Markdown', () => {
  const f = fixture()
  const grid = box([box([new Element('p', {}, ['文件列表'])]), box([new Element('p', {}, ['执行结果'])])],
    { display: 'grid', gridTemplateColumns: '300px 300px', columnGap: '16px' })
  f.dil.childNodes = []
  f.answer.childNodes = [f.dil]
  append(f.dil, new Element('p', { 'data-d-component': 'Text' }, ['【任务完成】']), grid,
    new Element('p', { 'data-d-component': 'Text' }, ['文件已准备好。']))
  const layouts = f.layouts({})
  assert.equal(layouts.length, 1)
  assert.equal(layouts[0].element, grid, 'capture the grid rather than swallowing the whole reply')
  assert.ok(parseFocusLayout(JSON.stringify(layouts[0].data)))
  const markdown = cleanFocusAnswer(f.markdown({}))
  assert.equal(markdown.includes('【任务完成】'), false)
  assert.equal((markdown.match(/<!--focus-layout /g) ?? []).length, 1)
  assert.match(markdown, /文件已准备好。$/)
})

test('native DIL strong spans retain full-sentence and inline emphasis outside layout cards', () => {
  const f = fixture()
  const strong = text => new Element('span', { 'data-d-component': 'Text', 'data-d-default-strong': '' }, [text], { fontWeight: '600' })
  append(f.dil, new Element('h2', {}, ['六、产品设计最重要的原则']),
    new Element('p', { 'data-d-component': 'Text' }, [strong('工具箱不是工具越多越好，而是高频工具足够可靠。')]),
    new Element('p', { 'data-d-component': 'Text' }, ['我建议下一步直接进入 ', strong('V0.1 的详细设计'), '：把主界面和四个工具确定下来。']))
  const markdown = f.markdown({})
  assert.match(markdown, /## 六、产品设计最重要的原则\n\n\*\*工具箱不是工具越多越好，而是高频工具足够可靠。\*\*\n\n/)
  assert.match(markdown, /我建议下一步直接进入 \*\*V0\.1 的详细设计\*\*：把主界面和四个工具确定下来。/)
  assert.equal((markdown.match(/<!--focus-layout /g) ?? []).length, 1, 'prose stays outside the existing dashboard')
})

test('native Text weight preserves paragraph boundaries, whitespace and code without nested bold delimiters', () => {
  const f = fixture()
  append(f.dil,
    new Element('p', { 'data-d-component': 'Text' }, [new Element('span', { 'data-d-component': 'Text' }, ['整句加粗'], { fontWeight: '600' })], { fontWeight: '600' }),
    new Element('p', { 'data-d-component': 'Text' }, ['普通文字 ', new Element('span', { 'data-d-component': 'Text' }, [' 局部加粗 '], { fontWeight: '600' }), '继续普通文字']),
    new Element('p', {}, [new Element('strong', {}, [new Element('span', { 'data-d-default-strong': '' }, ['已有 strong'])])]),
    new Element('p', {}, [new Element('span', { 'data-markdown-copy': 'inline-code', 'data-d-component': 'Text' }, ['const x = 1'], { fontWeight: '600' })]),
    new Element('p', {}, [new Element('span', { 'data-d-default-strong': '' }, ['   '])]),
    new Element('p', {}, ['仍是正常段落']))
  const markdown = f.markdown({})
  assert.match(markdown, /\n\n\*\*整句加粗\*\*\n\n普通文字/)
  assert.match(markdown, /普通文字  \*\*局部加粗\*\* 继续普通文字/)
  assert.match(markdown, /\*\*已有 strong\*\*/)
  assert.equal(markdown.includes('****'), false)
  assert.match(markdown, /\n\n`const x = 1`\n\n仍是正常段落$/)
})

test('Markdown table cells retain native emphasis and escape literal pipes', () => {
  const f = fixture()
  append(f.dil, new Element('table', {}, [new Element('tr', {}, [new Element('th', {}, ['层级']), new Element('th', {}, ['推荐方案'])]),
    new Element('tr', {}, [new Element('td', {}, ['界面']), new Element('td', {}, [
      new Element('span', { 'data-d-component': 'Text', 'data-d-default-strong': '' }, ['Vue 3']), ' | TypeScript'])])]))
  assert.match(f.markdown({}), /\| 界面 \| \*\*Vue 3\*\* \\\| TypeScript \|/)
})

function serviceTable() {
  const icons = []
  const statuses = ['运行中，端口 10088', '正常', '正常', '正在监听', '正在监听', '失败']
  const services = ['web2term-backend', 'Nginx', 'SSH', 'frps', 'sing-box', 'bvcheckiprule.service']
  const cell = (tag, children) => new Element(tag, {}, children,
    { display: 'table-cell', textAlign: 'left', paddingTop: '8px', paddingBottom: '8px', paddingRight: '12px', borderBottomWidth: '1px' })
  const rows = statuses.map((status, index) => {
    const danger = index === 5, color = danger ? 'rgb(239, 68, 68)' : 'rgb(0, 166, 62)'
    const icon = new Element('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', onload: 'do not run' },
    danger ? [new Element('path', { d: 'M12 3 2 21h20L12 3z M12 9v4 M12 17h.01' })] :
      [new Element('circle', { cx: '12', cy: '12', r: '9' }), new Element('path', { d: 'm8 12 3 3 5-6' })],
    { display: 'inline-block', width: '16px', height: '16px', color, fill: 'none', stroke: color, flexShrink: '0' })
    for (const shape of icon.children) Object.assign(shape.css, { color, fill: 'none', stroke: color })
    icons.push(icon)
    const label = new Element('span', {}, [icon, status], { display: 'inline-flex', alignItems: 'center', columnGap: '6px' })
    const name = index === 0 ? ['Go 后端 ', new Element('span', { 'data-markdown-copy': 'inline-code' }, [services[index]])] :
      danger ? [new Element('code', {}, [services[index]])] : [services[index]]
    return new Element('tr', {}, [cell('td', name), cell('td', [label])], { display: 'table-row' })
  })
  const table = new Element('table', {}, [new Element('thead', {}, [
    new Element('tr', {}, [cell('th', ['服务']), cell('th', ['状态'])], { display: 'table-row' })]),
  new Element('tbody', {}, rows)], { display: 'table', width: '760px' })
  return { table, icons }
}

test('native status tables retain every SVG, color, label, inline code and column alignment', () => {
  const f = fixture(), { table } = serviceTable()
  f.dil.childNodes = []
  append(f.dil, new Element('h2', {}, ['主要服务']), table, new Element('h2', {}, ['需要关注']), new Element('p', {}, ['检查失败服务的日志。']))
  const layouts = f.layouts({})
  assert.equal(layouts.length, 1, 'one table, without swallowing adjacent headings or prose')
  assert.equal(layouts[0].element, table)
  const data = parseFocusLayout(JSON.stringify(layouts[0].data))
  assert.ok(data)
  assert.equal(data.kind, 'table')
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.match(html, /focus-layout--table/)
  assert.match(html, /<table/)
  assert.equal((html.match(/<svg/g) ?? []).length, 6)
  assert.equal((html.match(/<circle/g) ?? []).length, 5)
  assert.match(html, /var\(--fl-success\)/)
  assert.match(html, /var\(--fc-danger\)/)
  assert.match(html, /width:16px;height:16px/)
  assert.match(html, /column-gap:6px/)
  assert.match(html, /<code[^>]*>web2term-backend<\/code>/)
  assert.match(html, /<code[^>]*>bvcheckiprule\.service<\/code>/)
  assert.match(html, /text-align:left/)
  assert.doesNotMatch(html, /text-align:right|min-width:560px|onload|do not run/)
  const markdown = f.markdown({})
  assert.equal((markdown.match(/<!--focus-layout /g) ?? []).length, 1)
  assert.match(markdown, /^## 一、整体产品形态\s+## 主要服务\s+<!--focus-layout /)
  assert.match(markdown, /## 需要关注\s+检查失败服务的日志。\s+## 二、核心功能模块$/)
  const fallback = cleanFocusAnswer(markdown).replace(/<!--focus-layout [^\n]* -->\n?/g, '')
  assert.doesNotMatch(fallback, /<!--focus-layout|<svg|"tag"/)
  assert.equal((fallback.match(/运行中，端口 10088/g) ?? []).length, 1)
  assert.equal((fallback.match(/bvcheckiprule\.service/g) ?? []).length, 1)
})

test('status SVGs preserve fixed paint colors even when their CSS text color is neutral', () => {
  const f = fixture(), { table, icons } = serviceTable()
  f.dil.childNodes = []; append(f.dil, table)
  for (const icon of icons) {
    icon.css.color = 'rgb(13, 13, 13)'
    for (const shape of icon.children) shape.css.color = 'rgb(13, 13, 13)'
  }
  const data = parseFocusLayout(JSON.stringify(f.layouts({})[0].data))
  assert.ok(data)
  const svg = []
  const visit = node => {
    if (typeof node === 'string') return
    if (node.tag === 'svg') svg.push(node)
    ;(node.children ?? []).forEach(visit)
  }
  visit(data.root)
  assert.deepEqual(svg.map(node => node.style.color), ['$success', '$success', '$success', '$success', '$success', '$danger'])
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.match(html, /color:var\(--fl-success\)/)
  assert.match(html, /color:var\(--fc-danger\)/)
})

test('an icon table at the native message root keeps the same table presentation', () => {
  const f = fixture(), { table } = serviceTable()
  table.attrs['data-dil-message-id'] = 'answer-layout'
  f.answer.childNodes = []; append(f.answer, table)
  const layouts = f.layouts({})
  assert.equal(layouts.length, 1)
  assert.equal(layouts[0].element, table)
  assert.equal(layouts[0].data.kind, 'table')
  assert.ok(parseFocusLayout(JSON.stringify(layouts[0].data)))
})

test('plain tables stay Markdown while status tables inside an existing layout are not duplicated', () => {
  const f = fixture(), { table } = serviceTable()
  append(f.outer, table)
  assert.equal(f.layouts({}).length, 1)
  assert.equal((f.markdown({}).match(/<!--focus-layout /g) ?? []).length, 1)
  const g = fixture()
  g.dil.childNodes = []
  append(g.dil, new Element('table', {}, [new Element('tr', {}, [new Element('th', {}, ['服务']), new Element('th', {}, ['状态'])]),
    new Element('tr', {}, [new Element('td', {}, ['SSH']), new Element('td', {}, ['正常'])])]))
  assert.equal(g.layouts({}).length, 0)
  assert.match(g.markdown({}), /\| SSH \| 正常 \|/)
})

function riskTable({ direct = false, modernColor = false } = {}) {
  const rows = [
    ['应用缓存', '低', '优先清理，可能需要重新加载'], ['下载目录、旧 APK、ZIP', '低', '确认无用后删除'],
    ['应用离线资源、媒体缓存', '中', '优先使用应用自带清理功能'], ['大型日志、临时文件', '中', '确认来源及是否仍被使用'],
    ['不再使用的应用', '中', '正常卸载，必要时先备份'], ['Magisk 模块', '中', '使用 Magisk 管理器卸载'],
    ['Linux 环境镜像、容器数据', '高', '先确认挂载位置和用途'], ['Android 系统数据目录', '极高', '不直接删除']
  ]
  const colored = []
  const cell = (tag, children, css = {}) => new Element(tag, {}, children,
    { display: 'table-cell', textAlign: 'left', paddingTop: '8px', paddingBottom: '8px', borderBottomWidth: '1px', ...css })
  const body = rows.map(([name, risk, advice]) => {
    const color = risk === '低' ? modernColor ? 'color(srgb 0 0.65 0.24)' : 'rgb(0, 166, 62)' :
      risk === '极高' ? modernColor ? 'color(srgb 0.94 0.27 0.27)' : 'rgb(239, 68, 68)' : 'rgb(13, 13, 13)'
    const value = direct ? cell('td', [risk], { color }) : new Element('span', {}, [risk], { color })
    if (risk === '低' || risk === '极高') colored.push(value)
    return new Element('tr', {}, [cell('td', [name]), direct ? value : cell('td', [value]), cell('td', [advice])], { display: 'table-row' })
  })
  return { colored, table: new Element('table', {}, [new Element('thead', {}, [new Element('tr', {},
    ['清理对象', '风险', '建议'].map(label => cell('th', [label], { fontWeight: '600' })), { display: 'table-row' })]),
  new Element('tbody', {}, body)], { display: 'table', width: '760px' }) }
}

test('risk tables without SVG preserve green/red text and native left alignment in every column', () => {
  for (const direct of [false, true]) {
    for (const modernColor of [false, true]) {
      const f = fixture(), { table } = riskTable({ direct, modernColor })
      f.dil.childNodes = []
      append(f.dil, new Element('h2', {}, ['安全清理方案']), table, new Element('p', {}, ['清除存储数据可能永久删除应用数据。']))
      assert.equal(table.querySelector('svg'), null)
      const layouts = f.layouts({})
      assert.equal(layouts.length, 1)
      assert.equal(layouts[0].element, table)
      const data = parseFocusLayout(JSON.stringify(layouts[0].data))
      assert.ok(data)
      assert.equal(data.kind, 'table')
      const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
      assert.equal((html.match(/color:var\(--fl-success\)/g) ?? []).length, 2)
      assert.equal((html.match(/color:var\(--fc-danger\)/g) ?? []).length, 1)
      assert.match(html, /text-align:left/)
      assert.doesNotMatch(html, /text-align:right|<svg|min-width:560px/)
      assert.match(html, /确认来源及是否仍被使用/)
      assert.match(html, /不直接删除/)
      const markdown = f.markdown({})
      assert.equal((markdown.match(/<!--focus-layout /g) ?? []).length, 1)
      assert.match(markdown, /## 安全清理方案\s+<!--focus-layout /)
      assert.match(markdown, /清除存储数据可能永久删除应用数据。/)
    }
  }
})

test('hidden colored text, neutral text and ordinary links do not turn plain tables into presentation layouts', () => {
  const f = fixture()
  const table = new Element('table', {}, [new Element('tr', {}, [new Element('th', {}, ['项目']), new Element('th', {}, ['说明'])]),
    new Element('tr', {}, [new Element('td', {}, ['普通文字']), new Element('td', {}, [
      new Element('span', {}, ['中性次要文字'], { color: 'rgb(110, 110, 110)' }),
      new Element('span', {}, ['隐藏警告'], { color: 'rgb(239, 68, 68)', display: 'none' }),
      new Element('a', { href: 'https://example.com/docs' }, ['文档'], { color: 'rgb(0, 80, 200)' })])])])
  f.dil.childNodes = []; append(f.dil, table)
  assert.equal(f.layouts({}).length, 0)
  assert.match(f.markdown({}), /\[文档\]\(https:\/\/example.com\/docs\)/)
})

test('a colored risk table stays inside its existing outer layout and becomes Markdown if oversized', () => {
  const f = fixture(), { table } = riskTable()
  append(f.outer, table)
  assert.equal(f.layouts({}).length, 1)
  assert.equal((f.markdown({}).match(/<!--focus-layout /g) ?? []).length, 1)
  const g = fixture(), large = riskTable().table
  append(large, new Element('tbody', {}, Array.from({ length: 601 }, () => new Element('tr', {}, [new Element('td', {}, ['额外行'])]))))
  g.dil.childNodes = []; append(g.dil, large)
  assert.equal(g.layouts({}).length, 0)
  const markdown = g.markdown({})
  assert.doesNotMatch(markdown, /<!--focus-layout/)
  assert.match(markdown, /\| 应用缓存 \| 低 \| 优先清理，可能需要重新加载 \|/)
  assert.match(markdown, /\| Android 系统数据目录 \| 极高 \| 不直接删除 \|/)
})

test('status tables keep a readable Markdown fallback when the presentation tree exceeds its limit', () => {
  const f = fixture(), { table } = serviceTable()
  f.dil.childNodes = []; append(f.dil, table)
  append(table, new Element('tbody', {}, Array.from({ length: 601 }, () => new Element('tr', {}, [new Element('td', {}, ['额外服务'])]))))
  assert.equal(f.layouts({}).length, 0)
  const markdown = f.markdown({})
  assert.doesNotMatch(markdown, /<!--focus-layout/)
  assert.match(markdown, /\| Go 后端 `web2term-backend` \| 运行中，端口 10088 \|/)
  assert.match(markdown, /\| `bvcheckiprule\.service` \| 失败 \|/)
})

test('an unbordered icon list beside a bordered dashboard keeps rows, SVG, bold titles and background dividers', () => {
  const f = fixture(), list = stageList()
  append(f.dil, new Element('h2', {}, ['四、第一版开发范围']), new Element('p', {}, ['不建议一开始把几十个功能全部做完。']),
    list, new Element('h2', {}, ['五、建议的技术架构']))
  const layouts = f.layouts({})
  assert.equal(layouts.length, 2, 'a bordered sibling must not suppress the unbordered list')
  assert.equal(layouts[0].element, f.outer)
  assert.equal(layouts[1].element, list)
  const data = parseFocusLayout(JSON.stringify(layouts[1].data))
  assert.equal(data.kind, 'list')
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.match(html, /focus-layout--list/)
  assert.match(html, /min-width:0/)
  assert.doesNotMatch(html, /min-width:560/)
  assert.equal((html.match(/<svg/g) ?? []).length, 3)
  assert.equal((html.match(/(?:^|[;"])height:1px(?=;|")/g) ?? []).length, 2)
  assert.equal((html.match(/box-sizing:content-box/g) ?? []).length, 2, 'padding surrounds the one-pixel line instead of increasing its painted height')
  assert.equal((html.match(/background-clip:content-box/g) ?? []).length, 2, 'saved divider trees must not paint their padding')
  assert.equal((html.match(/padding:8px 0px 8px 0px/g) ?? []).length, 2, 'retain the native spacing above and below each divider')
  assert.equal((html.match(/background-color:var\(--fc-border\)/g) ?? []).length, 2, 'translucent native dividers remain visible in either theme')
  assert.equal((html.match(/font-weight:600/g) ?? []).length, 3)
  assert.match(html, /column-gap:16px/)
  assert.match(html, /阶段说明 3/)
  assert.equal(data.root.style.borderWidth, undefined, 'no new outer card border')
  const markdown = f.markdown({})
  const markers = [...markdown.matchAll(/<!--focus-layout (\{[^\n]*\}) -->/g)]
  assert.equal(markers.length, 2)
  assert.match(markdown, /## 四、第一版开发范围\s+不建议一开始把几十个功能全部做完。\s+<!--focus-layout /)
  assert.match(markdown, /阶段说明 3[^\n]*\n[\s\S]*## 五、建议的技术架构/)
  assert.equal((markdown.match(/^> V0\.1/gm) ?? []).length, 1, 'one readable fallback, with no duplicated plain list')
})

test('semantic icon lists and an icon list at the DIL root use the same fluid presentation', () => {
  const f = fixture(), list = stageList('ol')
  f.dil.childNodes = []
  append(f.dil, list)
  assert.equal(f.layouts({}).length, 1)
  assert.equal(f.layouts({})[0].data.kind, 'list')
  assert.equal(f.layouts({})[0].data.root.tag, 'ol')
  // A native response can use the DIL root itself as the column of rows.
  f.dil.childNodes = []
  append(f.dil, ...stageList().children)
  f.dil.css.display = 'flex'; f.dil.css.flexDirection = 'column'
  assert.equal(f.layouts({})[0].element, f.dil)
  assert.equal(f.layouts({})[0].data.kind, 'list')
})

test('an icon list within a dashboard stays in that dashboard, while ordinary text and grids are not lists', () => {
  const f = fixture()
  append(f.outer, stageList())
  assert.equal(f.layouts({}).length, 1)
  assert.equal(f.layouts({})[0].data.kind, undefined)
  const g = fixture(), prose = box([new Element('p', {}, ['普通说明一']), new Element('p', {}, ['普通说明二'])])
  append(g.dil, prose)
  assert.equal(g.layouts({}).length, 1)
  const h = fixture(), cards = stageList()
  cards.css.display = 'grid'
  append(h.dil, cards)
  const layouts = h.layouts({})
  assert.equal(layouts.length, 2)
  assert.equal(layouts.find(layout => layout.element === cards).data.kind, undefined, 'a grid keeps its layout without becoming an icon list')
})

test('an href-less citation inside a rich layout stays interactive instead of becoming a static badge', () => {
  const f = fixture()
  f.context.PAGE.focus.citations = CHATGPT_PAGE.focus.citations
  for (const name of ['focusCitationSourcesOf', 'focusCitationGroupsOf', 'focusCitationHref']) f.context[name] = helper(name, f.context)
  const badge = new Element('span', { 'data-d-inline-text': '', role: 'button', tabindex: '0',
    'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-state': 'closed' }, [
    new Element('div', { 'data-d-component': 'badge', 'data-pill': '' }, ['DeepSeek API Docs'])
  ])
  badge.onclick = () => assert.fail('extracting the presentation never opens the native badge')
  append(f.outer, badge)
  const layouts = f.layouts({})
  assert.equal(layouts.length, 1)
  const data = parseFocusLayout(JSON.stringify(layouts[0].data))
  assert.ok(data)
  const serialized = JSON.stringify(data)
  assert.match(serialized, /#web2term-citation=/)
  const html = renderToStaticMarkup(React.createElement(FocusLayout, { data }))
  assert.match(html, /class="fixture-citation-trigger">DeepSeek API Docs<\/button>/)
  assert.doesNotMatch(html, /href="#web2term-citation=/)
  const invalid = JSON.parse(serialized)
  invalid.root = { tag: 'a', attrs: { href: '#web2term-citation=%ZZ' }, children: ['坏标记'] }
  assert.equal(parseFocusLayout(JSON.stringify(invalid)), null)
})

test('layout parser rejects executable tags, event attributes, remote references, unsafe CSS and excessive depth', () => {
  const base = fixture().layouts({})[0].data
  for (const change of [value => { value.root.tag = 'script' }, value => { value.root.tag = 'iframe' },
    value => { value.root.attrs = { onclick: 'alert(1)' } }, value => { value.root.style.position = 'fixed' },
    value => { value.root.style.backgroundColor = 'url(https://example.com/pixel)' }, value => { value.kind = 'unknown' },
    value => { value.root.attrs = { role: 'button' } }, value => { value.root.attrs = { 'aria-valuenow': 'NaN' } },
    value => { value.root.attrs = { 'aria-valuenow': '1000000001' } }, value => { value.root.style.overflow = 'scroll' },
    value => { value.root.children = [{ tag: 'svg', children: [{ tag: 'use', attrs: { href: 'https://example.com/a.svg' } }] }] },
    value => { let node = value.root; for (let i = 0; i < 26; i++) { node.children = [{ tag: 'div' }]; node = node.children[0] } }]) {
    const value = JSON.parse(JSON.stringify(base)); change(value)
    assert.equal(parseFocusLayout(JSON.stringify(value)), null)
  }
})

test('native scripts are omitted, radio controls stay with the interactive adapter, and oversized trees fall back to Markdown', () => {
  const f = fixture()
  f.outer.childNodes.push(new Element('script', {}, ['do not execute']))
  assert.equal(JSON.stringify(f.layouts({})[0].data).includes('do not execute'), false)
  const group = new Element('div', { role: 'radiogroup', 'data-d-component': 'RadioGroup' })
  f.outer.childNodes = [group]
  group.parentElement = f.outer
  append(group, stageList())
  assert.equal(f.layouts({}).length, 0)
  const g = fixture()
  g.outer.childNodes = Array.from({ length: 601 }, () => new Element('span', {}, ['x']))
  assert.equal(g.layouts({}).length, 0)
  assert.equal(g.markdown({}).includes('<!--focus-layout'), false)
})
