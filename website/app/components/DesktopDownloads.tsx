'use client'

import { useState, type MouseEvent } from 'react'
import { findMacRelease } from '../../../src/shared/macos-release'
import { PORTABLE_DOWNLOAD_URL, PORTABLE_FILE, RELEASES_URL, WINDOWS_DOWNLOAD_URL } from '../site-config'
import { Icon } from './Icon'

type Edition = 'portable' | 'mac'

async function resolveDownload(edition: Edition) {
  const signal = AbortSignal.timeout(6000)

  async function readRelease(api: string) {
    const response = await fetch(api, { signal, cache: 'no-store' })
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`)
    return response.json()
  }

  if (edition === 'mac') {
    // Windows owns /latest. Mac releases have independent tags and versions.
    const mac = await findMacRelease(readRelease, { allowLegacy: true })
    return mac?.url ?? RELEASES_URL
  }

  // The portable workflow attaches its ZIP after the Windows installer goes live.
  const release: {
    tag_name: string
    assets: { name: string; state: string; size: number }[]
  } = await readRelease('https://api.github.com/repos/naledao/Web2Term/releases/latest')

  if (!/^v\d+\.\d+\.\d+$/.test(release.tag_name)) throw new Error('Unexpected Windows tag')
  const ready = release.assets.some(asset =>
    asset.name === PORTABLE_FILE && asset.state === 'uploaded' && asset.size > 0
  )
  return ready ? `${RELEASES_URL}/download/${release.tag_name}/${PORTABLE_FILE}` : undefined
}

export default function DesktopDownloads() {
  const [resolving, setResolving] = useState<Edition>()
  const [notice, setNotice] = useState<'pending' | 'offline'>()

  async function download(event: MouseEvent<HTMLAnchorElement>, edition: Edition) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    if (resolving) return

    setNotice(undefined)
    setResolving(edition)
    try {
      const url = await resolveDownload(edition)
      if (url) window.location.assign(url)
      else setNotice('pending')
    } catch {
      if (edition === 'mac') window.location.assign(RELEASES_URL)
      else setNotice('offline')
    } finally {
      setResolving(undefined)
    }
  }

  return (
    <>
      <div className="download-links">
        <a className="button primary" href={WINDOWS_DOWNLOAD_URL} download aria-label="下载 Windows x64 安装版">
          <Icon name="windows" size={20} />Windows 安装版
        </a>
        <a className="button secondary" href={PORTABLE_DOWNLOAD_URL} download onClick={event => download(event, 'portable')}
          aria-busy={resolving === 'portable'} aria-label="下载 Windows x64 便携版 ZIP">
          <Icon name="archive" size={20} /><span><span className="os-prefix">Windows </span>便携版</span>
        </a>
        <a className="button secondary" href={RELEASES_URL} onClick={event => download(event, 'mac')}
          aria-busy={resolving === 'mac'} aria-label="下载 macOS 版 Apple Silicon">
          <Icon name="apple" size={21} />macOS 版
        </a>
      </div>
      <div className="release-notice" role="status">
        {resolving && '正在查询最新版本…'}
        {notice === 'pending' && '最新版便携包还未上传，请稍后重试或选择上一版。'}
        {notice === 'offline' && <>无法查询便携版，可以<a href={PORTABLE_DOWNLOAD_URL} download>直接下载 ZIP</a>。</>}
        {notice && <a href={RELEASES_URL} target="_blank" rel="noreferrer">查看发布列表 ↗</a>}
      </div>
    </>
  )
}
