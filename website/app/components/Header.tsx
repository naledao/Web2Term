'use client'

import { useRef, useState } from 'react'
import { PRODUCT_NAME, REPOSITORY_URL } from '../site-config'
import GitHubIcon from './GitHubIcon'
import { Icon } from './Icon'
import Web2termWordmark from './Web2termWordmark'

export default function Header() {
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)

  return (
    <header className="site-header"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={event => {
        if (open && event.key === 'Escape') {
          setOpen(false)
          toggle.current?.focus()
        }
      }}>
      <div className="container nav-row">
        <a href="#top" className="brand" aria-label={`${PRODUCT_NAME} 首页`} onClick={() => setOpen(false)}>
          <Web2termWordmark />
        </a>
        <button className="menu-toggle" ref={toggle} type="button" aria-expanded={open}
          aria-label={open ? '收起菜单' : '展开菜单'} aria-controls="main-nav" onClick={() => setOpen(!open)}>
          <Icon name={open ? 'close' : 'menu'} size={22} />
        </button>
        <nav id="main-nav" aria-label="主导航" className={open ? 'open' : ''} onClick={() => setOpen(false)}>
          <a href="#video">视频演示</a>
          <a href="#workflow">互动体验</a>
          <a href="#capabilities">核心功能</a>
          <a href="#toolbox">工具箱</a>
          <a href="#faq">常见问题</a>
        </nav>
        <div className="nav-actions">
          <a className="github" href={REPOSITORY_URL} target="_blank" rel="noreferrer" aria-label="GitHub 仓库">
            <GitHubIcon size={20} /><span>GitHub</span>
          </a>
          <a className="button nav-download" href="#download" onClick={() => setOpen(false)}>
            <Icon name="download" size={16} />下载客户端
          </a>
        </div>
      </div>
    </header>
  )
}
