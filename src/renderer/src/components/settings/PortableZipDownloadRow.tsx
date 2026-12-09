import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import type { PortableZipDownloadState } from '@shared/types'
import SettingsRow from './SettingsRow'

export default function PortableZipDownloadRow(): JSX.Element {
  const [state, setState] = useState<PortableZipDownloadState>({ phase: 'idle' })
  const [actionError, setActionError] = useState('')

  useEffect(() => {
    let current = true
    let received = false
    const off = window.api.onPortableZipDownloadChanged(next => {
      received = true
      setState(next)
      setActionError('')
    })
    void window.api.getPortableZipDownload().then(next => {
      if (current && !received && next) setState(next)
    }).catch(() => {
      if (current && !received) setActionError('读取便携版下载状态失败，可以重试下载。')
    })
    return () => { current = false; off() }
  }, [])

  const download = (): void => {
    setActionError('')
    void window.api.downloadPortableZip().catch(() => setActionError('无法开始下载，请重试。'))
  }
  const reveal = (): void => {
    setActionError('')
    void window.api.revealPortableZip().catch(() => setActionError('无法打开下载目录，请从文件管理器查找已保存的 ZIP。'))
  }

  const { phase } = state
  const busy = phase === 'checking' || phase === 'selecting' || phase === 'downloading'
  const label = phase === 'checking' ? '查找 ZIP…' : phase === 'selecting' ? '选择保存位置…' :
    phase === 'downloading' ? '下载中…' : phase === 'done' ? '重新下载' : phase === 'error' ? '重试下载' : '下载 ZIP'
  const error = actionError || (phase === 'error' ? state.message : '')

  return <SettingsRow title="Windows x64 便携版" target="portable-zip" description="解压 ZIP 后运行 Web2Term.exe。"
    status={<>
      {phase === 'downloading' ? <div className="preferences-description">
        <span role="status">正在下载 v{state.version}</span> <span aria-hidden="true">{state.percent}%</span>
        <progress value={state.percent} max={100} aria-label="便携版下载进度" />
      </div> : null}
      {phase === 'done' ? <p className="preferences-flash" role="status">v{state.version} ZIP 已保存到 {state.path}</p> : null}
      {error ? <p className="preferences-error" role="alert">{error}</p> : null}
    </>}>
    {phase === 'done' ? <button type="button" onClick={reveal}>在文件夹中显示</button> : null}
    <button type="button" disabled={busy} onClick={download}>{label}</button>
  </SettingsRow>
}
