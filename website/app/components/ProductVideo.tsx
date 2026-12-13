'use client'

import { useRef, useState } from 'react'
import { assetPath } from '../site-config'
import { Icon } from './Icon'
import Web2termWordmark from './Web2termWordmark'

const source = assetPath('/web2term-demo.mp4')
const chapters = [
  { start: 0, title: '把网页 AI 接到本地项目' },
  { start: 13, title: '给任务列表加一个筛选开关' },
  { start: 32, title: '找出文件上传超时的原因' },
  { start: 51, title: '通过 SSH 排查日志占用' },
  { start: 62, title: '定时检查磁盘，发送邮件提醒' },
  { start: 77, title: '执行权限与隐私' },
]

function timestamp(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':')
}

export default function ProductVideo() {
  const player = useRef<HTMLVideoElement>(null)
  const [started, setStarted] = useState(false)
  const [active, setActive] = useState(0)
  const [failed, setFailed] = useState(false)

  async function playFrom(start: number) {
    const video = player.current
    if (!video) return
    setFailed(false)
    try {
      video.currentTime = start
      await video.play()
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      setFailed(true)
    }
  }

  return (
    <section className="container product-video" id="video" aria-labelledby="video-title">
      <h2 id="video-title">视频演示</h2>
      <div className="video-frame">
        <video ref={player} controls playsInline preload="none" src={source}
          aria-label="Web2Term 产品演示，含中文配音和字幕"
          onPlay={() => setStarted(true)}
          onEnded={() => { setStarted(false); setActive(0) }}
          onError={() => setFailed(true)}
          onTimeUpdate={({ currentTarget }) => {
            const time = currentTarget.currentTime
            setActive(chapters.findLastIndex(chapter => chapter.start <= time))
          }}>
          <a href={source}>下载 MP4 视频</a>
        </video>
        {!started && !failed && (
          <a className="video-cover" href={source} aria-label="播放 Web2Term 产品演示，时长 1 分 33 秒"
            onClick={event => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              void playFrom(0)
            }}>
            <img src={assetPath('/night-lake.webp')} loading="lazy" alt="" />
            <Web2termWordmark />
            <span><Icon name="play" size={20} />播放演示 · 1:33</span>
          </a>
        )}
      </div>
      <div className="video-chapters" role="group" aria-label="跳转到视频章节">
        {chapters.map(({ start, title }, index) => (
          <button key={start} type="button" aria-current={started && active === index ? 'time' : undefined}
            onClick={() => {
              player.current?.scrollIntoView({ block: 'nearest' })
              void playFrom(start)
            }}>
            <span>{timestamp(start)}</span>{title}<Icon name="play" size={16} />
          </button>
        ))}
        {failed && <p role="status">视频暂时无法播放。<a href={source} download>下载 MP4</a> 或 <a href="#workflow">体验互动演示</a></p>}
      </div>
    </section>
  )
}
