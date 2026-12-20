import { Children, createContext, isValidElement, memo, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentPropsWithoutRef, JSX, ReactNode } from 'react'
import type { AppTheme } from '@shared/types'
import { isFocusHtmlCode } from '@shared/focus-html-preview'

export const FocusCodeThemeContext = createContext<AppTheme>('light')
export type FocusMarkdownPreviewRenderer = (source: string, theme: AppTheme) => ReactNode
export const FocusMarkdownPreviewContext = createContext<FocusMarkdownPreviewRenderer | null>(null)

export function isFocusMarkdownCode(language: string, text: string): boolean {
  return ['markdown', 'md'].includes(language.toLowerCase()) && Boolean(text.trim())
}

/** Read Prism's React token tree as plain code, keeping whitespace and line breaks. */
export function codeBlockText(children: ReactNode): string {
  return Children.toArray(children).map(child => typeof child === 'string' || typeof child === 'number' ? String(child)
    : isValidElement<{ children?: ReactNode }>(child) ? codeBlockText(child.props.children) : '').join('')
}

const LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  java: 'Java', javascript: 'JavaScript', js: 'JavaScript', typescript: 'TypeScript', ts: 'TypeScript',
  jsx: 'JSX', tsx: 'TSX', python: 'Python', py: 'Python', csharp: 'C#', cs: 'C#', cpp: 'C++',
  c: 'C', go: 'Go', rust: 'Rust', ruby: 'Ruby', php: 'PHP', kotlin: 'Kotlin', swift: 'Swift',
  sql: 'SQL', json: 'JSON', xml: 'XML', html: 'HTML', htm: 'HTML', xhtml: 'HTML', css: 'CSS', scss: 'SCSS',
  bash: 'Bash', shell: 'Shell', sh: 'Shell', powershell: 'PowerShell', ps1: 'PowerShell',
  yaml: 'YAML', yml: 'YAML', markdown: 'Markdown', md: 'Markdown', dockerfile: 'Dockerfile',
  text: '纯文本', plaintext: '纯文本', txt: '纯文本', mermaid: 'Mermaid'
}

type Props = ComponentPropsWithoutRef<'pre'> & { node?: unknown }

const FocusCodeBlock = memo(function FocusCodeBlock({ children, node: _node, ...props }: Props): JSX.Element {
  const [wrap, setWrap] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [htmlOpening, setHtmlOpening] = useState(false)
  const [htmlError, setHtmlError] = useState<{ source: string; message: string } | null>(null)
  const htmlLaunch = useRef(false)
  const theme = useContext(FocusCodeThemeContext)
  const renderMarkdown = useContext(FocusMarkdownPreviewContext)
  const [showMarkdownPreview, setShowMarkdownPreview] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [retry, setRetry] = useState(0)
  const [preview, setPreview] = useState<{ source: string; theme: AppTheme; svg?: string; error?: string } | null>(null)
  const alive = useRef(true)
  const code = Children.toArray(children).find(child => isValidElement(child) && child.type === 'code')
  const info = useMemo(() => {
    const element = isValidElement<{ className?: string; children?: ReactNode }>(code) ? code : null
    const language = /(?:language-|lang-)([\w+-]+)/i.exec(element?.props.className ?? props.className ?? '')?.[1].toLowerCase() ?? ''
    return { language, label: LANGUAGE_LABELS[language] ?? (language || '代码'),
      text: codeBlockText(element?.props.children ?? children).replace(/\n$/, '') }
  }, [code, children, props.className])
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { setCopyState('idle') }, [info.text])
  useEffect(() => {
    if (copyState === 'idle') return
    const timer = window.setTimeout(() => setCopyState('idle'), 2000)
    return () => window.clearTimeout(timer)
  }, [copyState])
  useEffect(() => {
    if (info.language !== 'mermaid') return
    let cancelled = false
    // Streaming answers change on every token; wait briefly before doing diagram layout.
    const timer = window.setTimeout(() => {
      void import('../focus-mermaid').then(module => module.renderFocusMermaid(info.text, theme, () => cancelled))
        .then(svg => {
          if (!cancelled && svg) setPreview({ source: info.text, theme, svg })
        }).catch((error: unknown) => {
          if (!cancelled) setPreview({ source: info.text, theme, error: error instanceof Error && error.name === 'FocusMermaidError'
            ? error.message : '图表暂时无法显示，内容可能尚未生成完整或存在语法错误。已保留源码。' })
        })
    }, 300)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [info.language, info.text, theme, retry])

  const diagram = info.language === 'mermaid'
  const html = isFocusHtmlCode(info.language, info.text)
  const markdown = Boolean(renderMarkdown) && isFocusMarkdownCode(info.language, info.text)
  const showingMarkdown = markdown && showMarkdownPreview
  const currentPreview = preview?.source === info.text && preview.theme === theme ? preview : null
  const showCode = showingMarkdown ? false : !diagram || showSource || !currentPreview?.svg

  return <div className="focus-code-block" data-wrap={wrap}>
    <div className="focus-code-block__toolbar">
      <span className="focus-code-block__language">{info.label}</span>
      <div className="focus-code-block__actions">
        {html ? <button type="button" className="focus-code-block__run" disabled={htmlOpening} aria-label="运行 HTML 预览"
          title="在独立窗口中运行 HTML" onClick={async () => {
            if (htmlLaunch.current) return
            htmlLaunch.current = true; setHtmlOpening(true); setHtmlError(null)
            const source = info.text
            try {
              const result = await window.api.previewFocusHtml({ html: source, theme })
              if (alive.current && result !== 'ok') setHtmlError({ source, message: result === 'too-large'
                ? 'HTML 过长，预览最多支持 200 万字符。' : '无法打开 HTML 预览，请重试。' })
            } catch { if (alive.current) setHtmlError({ source, message: '无法打开 HTML 预览，请重试。' }) }
            finally { htmlLaunch.current = false; if (alive.current) setHtmlOpening(false) }
          }}>
          <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="m6 3 11 7-11 7Z" /></svg>
          {htmlOpening ? '正在打开…' : '运行预览'}
        </button> : null}
        {markdown ? <button type="button" className="focus-code-block__run" aria-pressed={showingMarkdown}
          aria-label={showingMarkdown ? '查看 Markdown 源码' : '预览 Markdown'}
          title={showingMarkdown ? '切换回 Markdown 源码' : '切换为渲染后的 Markdown 预览'}
          onClick={() => setShowMarkdownPreview(value => !value)}>
          {showingMarkdown
            ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m8 6-6 6 6 6M16 6l6 6-6 6" /></svg>
            : <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="m6 3 11 7-11 7Z" /></svg>}
          {showingMarkdown ? '查看源码' : '渲染预览'}
        </button> : null}
        {diagram ? <>
          <button type="button" aria-pressed={!showSource} onClick={() => setShowSource(false)}>图表</button>
          <button type="button" aria-pressed={showSource} onClick={() => setShowSource(true)}>源码</button>
        </> : null}
        {showCode ? <button type="button" aria-label="代码自动换行" aria-pressed={wrap} title={wrap ? '关闭自动换行' : '开启自动换行'} onClick={() => setWrap(value => !value)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h16M4 11h12a4 4 0 0 1 0 8h-5m3-3-3 3 3 3M4 16h3" /></svg>
        </button> : null}
        <button type="button" aria-label={copyState === 'copied' ? '代码已复制' : copyState === 'failed' ? '复制失败，点击重试' : '复制代码'}
          title={copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败，点击重试' : '复制代码'} onClick={async () => {
            try { await navigator.clipboard.writeText(info.text); if (alive.current) setCopyState('copied') }
            catch { if (alive.current) setCopyState('failed') }
          }}>
          {copyState === 'copied' ? <span>已复制</span> : copyState === 'failed' ? <span role="alert">复制失败</span> :
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="8" y="3" width="12" height="13" rx="2" /><path d="M16 16v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h3" /></svg>}
        </button>
      </div>
    </div>
    {html && htmlError?.source === info.text ? <p className="focus-code-block__error" role="alert">{htmlError.message}</p> : null}
    {diagram && !showSource ? <div className="focus-mermaid" aria-busy={!currentPreview}>
      {currentPreview?.svg ? <div className="focus-mermaid__viewport" role="region" aria-label="Mermaid 图表" tabIndex={0}>
        {/* SVG images cannot execute diagram scripts or bind callbacks in the app. */}
        <img className="focus-mermaid__image" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(currentPreview.svg)}`} alt="Mermaid 图表" />
      </div> : <p className="focus-mermaid__status" role="status">{currentPreview?.error || '正在生成图表…'}
        {currentPreview?.error ? <button type="button" onClick={() => { setPreview(null); setRetry(value => value + 1) }}>重试</button> : null}
      </p>}
    </div> : null}
    {showingMarkdown ? <div className="focus-markdown-preview" role="region" aria-label="Markdown 预览">
      {renderMarkdown?.(info.text, theme)}
    </div> : null}
    {showCode ? <pre {...props}>{children}</pre> : null}
  </div>
})

export default FocusCodeBlock
