import { useEffect, useState } from 'react'
import type { JSX } from 'react'
import type { AppInfo, UpdateStatus } from '@shared/types'
import { portableImportBlockerMessage } from '@shared/portable-workspace'
import type { PortableImportPreview, PortableImportState, PortableLocalConfiguration } from '@shared/portable-workspace'
import { requestUpdateInstall } from '../../update-drafts'
import PortableZipDownloadRow from './PortableZipDownloadRow'
import SettingsRow, { SettingsGroup, useSettingsActivity } from './SettingsRow'
import type { SectionProps } from './SettingsRow'

const CONFIG_LABELS = { notes: '目录说明', mysql: 'MySQL', redis: 'Redis', nacos: 'Nacos' } as const

export default function UpdatesSection({ version, report, canDownloadPortableZip, onOpenNotes, onOpenProxy }: {
  version: string; report: SectionProps['report']; canDownloadPortableZip: boolean; onOpenNotes(): void; onOpenProxy(): void
}): JSX.Element {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [action, setAction] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [logResult, setLogResult] = useState<{ error: boolean; message: string } | null>(null)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [dataError, setDataError] = useState('')
  const [importState, setImportState] = useState<PortableImportState | null>(null)
  const [importPreview, setImportPreview] = useState<PortableImportPreview | null>(null)
  const [importing, setImporting] = useState(false)
  const [localConfigs, setLocalConfigs] = useState<PortableLocalConfiguration[]>([])
  const [configResult, setConfigResult] = useState('')
  useSettingsActivity(report, false, action || exporting || importing)

  useEffect(() => {
    let current = true
    let pushed = false
    const off = window.api.onUpdateChanged(value => { pushed = true; setStatus(value); setUpdateError('') })
    void window.api.getAppInfo().then(async info => {
      if (!current) return
      setAppInfo(info)
      if (info.distribution === 'portable') {
        const result = await window.api.getPortableImportState()
        if (current) setImportState(result)
        const configs = await window.api.listPortableLocalConfigurations()
        if (current) setLocalConfigs(configs)
      }
    }).catch(() => { if (current) setDataError('读取工作区信息失败，请重试。') })
    void window.api.getUpdateStatus().then(value => { if (current && !pushed) setStatus(value) },
      () => { if (current && !pushed) setUpdateError('读取更新状态失败，请重试。') })
    return () => { current = false; off() }
  }, [])

  const portable = appInfo?.distribution === 'portable' || status?.portable
  const openData = async (): Promise<void> => {
    try { setDataError(await window.api.openDataDirectory()) }
    catch { setDataError('无法打开数据目录。') }
  }
  const importWorkspace = async (): Promise<void> => {
    setImporting(true)
    setDataError('')
    try {
      if (importPreview) await window.api.importInstalledWorkspace(importPreview.source)
      else setImportPreview(await window.api.previewPortableImport())
    } catch (error) {
      setDataError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '导入未完成，请重试。')
      const current = await window.api.getPortableImportState().catch(() => null)
      if (current) {
        setImportState(current)
        if (!current.available) setImportPreview(null)
      }
    } finally { setImporting(false) }
  }
  const linkLocal = async (configuration: PortableLocalConfiguration): Promise<void> => {
    setImporting(true)
    setDataError('')
    setConfigResult('')
    try {
      setLocalConfigs(await window.api.linkPortableLocalConfiguration(configuration))
      setConfigResult(`已关联 ${CONFIG_LABELS[configuration.kind]}。`)
    } catch (error) {
      setDataError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '关联失败，请重试。')
    } finally { setImporting(false) }
  }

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
  const busy = action || phase === 'checking' || phase === 'downloading' || phase === 'waiting' || phase === 'installing'
  const updateLabel = action ? '正在处理…' : phase === 'checking' ? '检查中…' : phase === 'downloading' ? '下载中…' :
    failed ? '重试' :
    phase === 'waiting' ? '等待更新…' : phase === 'installing' ? '正在更新…' :
    phase === 'available' ? status?.portableAutomatic ? '下载并更新' : portable ? '下载便携版' : '下载更新' :
    phase === 'downloaded' ? '重启并安装' : '检查更新'
  const message = updateError || (phase === 'checking' ? '正在检查更新…' : phase === 'available' ? `发现新版本 ${offeredVersion}` :
    phase === 'downloading' ? `正在下载 ${percent}%` : phase === 'downloaded' ? `新版本 ${offeredVersion} 已下载` :
    status?.message || (status ? '可以检查是否有新版本。' : '正在读取更新状态…'))

  const importDescription = importState?.report ? '此便携目录已完成安装版导入。'
    : importState?.blocker ? portableImportBlockerMessage(importState.blocker)
      : importState?.available ? '先从托盘完整退出安装版，再预览并复制历史。' : '正在读取工作区状态…'

  return <>
    <SettingsGroup title="应用更新">
      <SettingsRow title="当前版本" target="version" description={version ? `Web2Term v${version}` : '正在读取版本…'}
        status={<div role="status" className={failed ? 'preferences-error' : 'preferences-description'}>
        <svg className="preferences-update-icon" viewBox="0 0 16 16" aria-hidden="true">
          {failed ? <path d="M8 2 15 14H1L8 2Zm0 4v3m0 2v1" /> : finished ? <path d="m3 8 3 3 7-7" /> :
            busy ? <path d="M13 8a5 5 0 1 1-5-5" /> : <><circle cx="8" cy="8" r="6" /><path d="M8 7v4m0-6v1" /></>}
        </svg>
        {message}
        {phase === 'downloading' ? <progress value={percent} max={100} aria-label="更新下载进度" /> : null}
      </div>}>
        <button type="button" className="preferences-primary" disabled={busy} onClick={() => void checkUpdate()}>{updateLabel}</button>
      </SettingsRow>
      {canDownloadPortableZip ? <PortableZipDownloadRow /> : null}
      <SettingsRow title="版本更新说明" target="notes">
        <button type="button" disabled={action || exporting} onClick={onOpenNotes}>查看更新说明</button>
      </SettingsRow>
      <SettingsRow title="更新下载代理" target="update-proxy" description="用于检查和下载应用更新。">
        <button type="button" disabled={action || exporting} onClick={onOpenProxy}>前往网络代理</button>
      </SettingsRow>
    </SettingsGroup>
    <SettingsGroup title="工作区数据">
      <SettingsRow title={portable ? 'Windows 便携版' : appInfo?.distribution === 'development' ? '开发版' : '安装版'}
        description={appInfo?.userDataPath} status={dataError ? <p className="preferences-error" role="alert">{dataError}</p> : null}>
        <button type="button" disabled={!appInfo || importing} onClick={() => void openData()}>打开数据目录</button>
      </SettingsRow>
      {portable ? <>
        <SettingsRow title="从本机安装版导入" description={importPreview
          ? `${importPreview.source} · ${importPreview.projects} 个项目 · ${importPreview.sessions} 个对话 · ${(importPreview.attachmentBytes / 1048576).toFixed(1)} MB 附件`
          : importDescription}
          status={importPreview ? <p className="preferences-description">{importPreview.draftsMigrated ? '已保存的文字草稿和技能选择会随历史复制。' : '源安装版尚未迁移网页本地存储中的文字草稿。'}
            {' '}模型网站、Nacos、Web2Term 和需要凭据的工具将在首次使用时要求重新授权。导入完成后应用会重启。</p> : null}>
          {importPreview ? <button type="button" disabled={importing} onClick={() => setImportPreview(null)}>取消</button> : null}
          <button type="button" className="preferences-primary" disabled={importing || !importState?.available}
            onClick={() => void importWorkspace()}>{importing ? '正在处理…' : importPreview ? '确认复制并重启' : '预览导入'}</button>
        </SettingsRow>
        {importState?.report ? <SettingsRow title="导入完成" description={`已复制 ${importState.report.projects} 个项目、${importState.report.sessions} 个对话、${importState.report.attachments} 条附件引用、${importState.report.tasks} 个任务${importState.report.exportFiles === undefined ? '' : `及 ${importState.report.exportFiles} 份导出文档`}。请在侧栏定位项目，并在使用相应账号或连接时重新授权。`} /> : null}
        <SettingsRow title="退出并移走工作区" description={status?.portableAutomatic
          ? '完整退出后可以复制整个文件夹。应用内更新会保留 Data 和 Projects。'
          : '完整退出后可以复制整个文件夹。升级时将 Data 和 Projects 复制到解压后的新版目录，并保留旧目录。'}>
          <button type="button" disabled={importing} onClick={() => void window.api.exitPortableWorkspace().catch(() => setDataError('退出未完成，请重试。'))}>退出应用</button>
        </SettingsRow>
      </> : null}
    </SettingsGroup>
    {localConfigs.length || configResult ? <SettingsGroup title="原主机配置">
      {configResult ? <SettingsRow title={configResult} /> : null}
      {localConfigs.map(item => <SettingsRow key={JSON.stringify([item.kind, item.hostId, item.id])}
        title={`${CONFIG_LABELS[item.kind]} · ${item.label}`} description={`原主机 ${item.hostId.slice(0, 8)}`}>
        <button type="button" disabled={importing} onClick={() => void linkLocal(item)}>关联到当前目标</button>
      </SettingsRow>)}
    </SettingsGroup> : null}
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
