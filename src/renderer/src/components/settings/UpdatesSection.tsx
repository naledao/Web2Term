import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import type { UpdateStatus } from '@shared/types'
import { requestUpdateInstall } from '../../update-drafts'
import PortableZipDownloadRow from './PortableZipDownloadRow'
import SettingsRow, { SettingsGroup, useSettingsActivity } from './SettingsRow'
import type { SectionProps } from './SettingsRow'

export default function UpdatesSection({ mac, version, report, canDownloadPortableZip, onOpenNotes, onOpenProxy }: {
  mac: boolean
  version: string; report: SectionProps['report']; canDownloadPortableZip: boolean; onOpenNotes(): void; onOpenProxy(): void
}): JSX.Element {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [action, setAction] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [logResult, setLogResult] = useState<{ error: boolean; message: string } | null>(null)
  useSettingsActivity(report, false, action || exporting)

  useEffect(() => {
    let current = true
    let pushed = false
    const off = window.api.onUpdateChanged(value => { pushed = true; setStatus(value); setUpdateError('') })
    void window.api.getUpdateStatus().then(value => { if (current && !pushed) setStatus(value) },
      () => { if (current && !pushed) setUpdateError('读取更新状态失败，请重试。') })
    return () => { current = false; off() }
  }, [])

  const checkUpdate = async (): Promise<void> => {
    if (action) return
    setAction(true)
    setUpdateError('')
    try {
      if (status?.phase === 'available') await window.api.downloadUpdate()
      else if (status?.phase === 'downloaded') await requestUpdateInstall()
      else await window.api.checkForUpdates()
    } catch { setUpdateError('更新操作未完成，请重试。') }
    finally { setAction(false) }
  }
  const exportLogs = async (): Promise<void> => {
    setExporting(true)
    setLogResult(null)
    try {
      const result = await window.api.exportDiagnosticLogs()
      if (result.status === 'saved' && result.failedCount) setLogResult({ error: true,
        message: `部分导出：已收集 ${result.fileCount} 个日志，${result.failedCount} 项未收集。详情见压缩包内 manifest.json。${result.path}` })
      else if (result.status === 'saved') setLogResult({ error: false,
        message: `已导出 ${result.fileCount} 个日志文件（${(result.bytes / 1024 / 1024).toFixed(1)} MB）。${result.path}` })
      else if (result.status === 'error') setLogResult({ error: true, message: result.message })
    } catch { setLogResult({ error: true, message: '导出失败，请重试。' }) }
    finally { setExporting(false) }
  }

  const { phase, version: offeredVersion, percent = 0 } = status ?? {}
  const failed = !!updateError || phase === 'error'
  const finished = !failed && (phase === 'downloaded' || (phase === 'idle' && !!status?.message))
  const busy = action || phase === 'checking' || phase === 'downloading' || phase === 'installing'
  const updateLabel = phase === 'installing' ? '安装中…' : phase === 'checking' ? '检查中…' : phase === 'downloading' ? '下载中…' :
    action ? '正在处理…' : failed ? '重试' :
    phase === 'available' ? '下载更新' : phase === 'downloaded' ? '重启并安装' : '检查更新'
  const message = updateError || (phase === 'checking' ? '正在检查更新…' : phase === 'available' ? `发现新版本 ${offeredVersion} ${status?.message ?? ''}` :
    phase === 'downloading' ? `正在下载 ${percent}%` : phase === 'downloaded' ? `新版本 ${offeredVersion} 已下载` :
    status?.message || (status ? '可以检查是否有新版本。' : '正在读取更新状态…'))

  return <>
    <SettingsGroup title="应用更新">
      <SettingsRow title="当前版本" target="version" description={version ? `Web2Term v${version}${status?.currentBuild ? `（构建 ${status.currentBuild}）` : ''}` : '正在读取版本…'}
        status={<div role="status" className={failed ? 'preferences-error' : 'preferences-description'}>
        <svg className="preferences-update-icon" viewBox="0 0 16 16" aria-hidden="true">
          {failed ? <path d="M8 2 15 14H1L8 2Zm0 4v3m0 2v1" /> : finished ? <path d="m3 8 3 3 7-7" /> :
            busy ? <path d="M13 8a5 5 0 1 1-5-5" /> : <><circle cx="8" cy="8" r="6" /><path d="M8 7v4m0-6v1" /></>}
        </svg>
        {status?.installResult} {message}
        {phase === 'downloading' ? <progress value={percent} max={100} aria-label="更新下载进度" /> : null}
      </div>}>
        {status?.mac && failed ? <button type="button" onClick={() => void window.api.openMacDownload()
          .catch(() => setUpdateError('无法打开浏览器，请在 GitHub Releases 中查找 Web2Term.dmg。'))}>手动下载</button> : null}
        <button type="button" className="preferences-primary" disabled={busy} onClick={() => void checkUpdate()}>{updateLabel}</button>
      </SettingsRow>
      {canDownloadPortableZip ? <PortableZipDownloadRow /> : null}
      <SettingsRow title="版本更新说明" target="notes">
        <button type="button" disabled={action || exporting} onClick={onOpenNotes}>查看更新说明</button>
      </SettingsRow>
      <SettingsRow title="更新下载代理" target="update-proxy" description={mac ? '用于检查更新和应用内下载。手动下载 DMG 使用浏览器的网络设置。' : '用于检查和下载应用更新。'}>
        <button type="button" disabled={action || exporting} onClick={onOpenProxy}>前往网络代理</button>
      </SettingsRow>
    </SettingsGroup>
    <SettingsGroup title="诊断日志">
      <SettingsRow title="导出诊断日志" target="logs" description="将最近 7 天的日志打包为 ZIP。日志可能包含本机路径和对话片段，只发给信任的人。"
        status={logResult ? <p className={logResult.error ? 'preferences-error' : 'preferences-flash'} role="status">{logResult.message}</p> : null}>
        <button type="button" className="preferences-primary" disabled={exporting} onClick={() => void exportLogs()}>
          {exporting ? '正在导出…' : '导出诊断日志'}
        </button>
      </SettingsRow>
    </SettingsGroup>
  </>
}
