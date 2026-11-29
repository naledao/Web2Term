import { memo, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { OUTPUT_WINDOW_CHARS, outputWindow } from '@shared/output-window'
import './OutputText.css'

/** Mount a recent window of the available output until the reader asks for more. */
const OutputText = memo(function OutputText({ text, className, truncated = false }: {
  text: string
  className: string
  truncated?: boolean
}): JSX.Element {
  const [start, setStart] = useState<number | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copyRequest = useRef(0)
  const preview = outputWindow(text, start)
  const copyLabel = truncated ? '复制保留内容' : '复制全部'
  const copyButtonText = copyState === 'failed' ? '复制失败，点击重试'
    : copyState === 'copied' ? `已${copyLabel}` : copyLabel
  useEffect(() => {
    copyRequest.current++
    setCopyState('idle')
    return () => { copyRequest.current++ }
  }, [text])
  return <>
    {preview.start > 0 || truncated ? <div className="output-text__controls">
      {truncated ? <span>更早的终端内容已裁剪。</span> : null}
      {preview.start > 0 ? <>
        <span>{truncated ? `还有 ${preview.start.toLocaleString()} 个已保留的字符可展开。`
          : `已显示最近的输出，更早的 ${preview.start.toLocaleString()} 个字符可展开。`}</span>
        <button type="button" onClick={() => setStart(Math.max(0, preview.start - OUTPUT_WINDOW_CHARS))}>显示更早的输出</button>
        <button type="button" onClick={() => setStart(0)}>{truncated ? '显示保留内容' : '显示全部'}</button>
      </> : null}
      <button type="button" onClick={async () => {
        const request = ++copyRequest.current
        try { await navigator.clipboard.writeText(text); if (request === copyRequest.current) setCopyState('copied') }
        catch { if (request === copyRequest.current) setCopyState('failed') }
      }}>{copyButtonText}</button>
    </div> : null}
    <pre className={className}>{preview.text}</pre>
  </>
})

export default OutputText
