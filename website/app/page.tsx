'use client'

import { useState, type MouseEvent } from 'react'
import Web2termWordmark from './components/Web2termWordmark'
import {
  assetPath,
  PRODUCT_NAME,
  LATEST_RELEASE_URL,
  WINDOWS_DOWNLOAD_URL,
  RELEASES_URL,
  MACOS_INSTALLATION_GUIDE_URL,
  LINUX_AGENT_DOWNLOAD_URL,
  LINUX_AGENT_CHECKSUM_URL,
  WEB2TERM_GUIDE_URL,
  LINUX_AGENT_GUIDE_URL,
  COMPUTER_USE_GUIDE_URL,
  SCHEDULED_TASKS_GUIDE_URL,
  CONVERSATION_COMPACTION_GUIDE_URL,
  MAIL_NOTIFICATIONS_GUIDE_URL,
  WINDOWS_AGENT_GUIDE_URL,
  HTML_PREVIEW_GUIDE_URL,
} from './site-config'

type Step = {
  eyebrow: string
  title: string
  body: string
  command: string
  result: string
  tone: string
}

const steps: Step[] = [
  {
    eyebrow: '01 / INTENT',
    title: '把目标交给熟悉的模型。',
    body: '继续使用 ChatGPT、Claude、Gemini、DeepSeek 或 Google AI Studio。对话留在你已经习惯的界面里，工作区负责把上下文带到下一步。',
    command: '“检查这个项目为什么构建变慢。”',
    result: '模型读懂目标，开始提出可执行的检查。',
    tone: 'gold',
  },
  {
    eyebrow: '02 / COMMAND',
    title: '每条命令都在你眼前。',
    body: '终端自动捕获模型提出的下一条命令。你可以手动执行，也可以让它按步骤推进，随时暂停或结束任务。',
    command: '› npm run build -- --profile',
    result: '命令进入选定的本机、SSH 或 web2term 设备。',
    tone: 'blue',
  },
  {
    eyebrow: '03 / RESULT',
    title: '结果回到同一段对话。',
    body: '退出码、输出和状态会回传给模型。它看见刚刚发生的事，下一步建议不再依赖猜测。',
    command: '✓ exit 0  ·  18.4s  ·  0 errors',
    result: '从“试试看”变成可检查、可继续的工作流。',
    tone: 'mint',
  },
]

const features: { title: string; body: string; tag: string; guideUrl?: string; guideLabel?: string }[] = [
  {
    title: '按项目组织对话，共享补充说明',
    body: '为项目设置本机目录，将相关对话放在一起。项目内共享 Markdown 补充说明，新建本机会话从项目目录开始。登录 Web2Term 后可在其他设备预览并导入同一份账号说明，建立关联后每次保存都会同步。',
    tag: 'PROJECT CONTEXT',
  },
  {
    title: '五个平台默认使用专注对话',
    body: 'ChatGPT、DeepSeek、Gemini、Claude 和 Google AI Studio 均提供专注对话。ChatGPT 下拉菜单也可打开 Dot，在专注对话中执行终端命令、发送附件和点选确认卡。专注对话还支持 HTML 沙箱预览、Mermaid 图表与 KaTeX 公式。',
    tag: 'FOCUS + SEND QUEUE',
    guideUrl: HTML_PREVIEW_GUIDE_URL,
    guideLabel: '查看 HTML 预览说明',
  },
  {
    title: '多账号独立隔离，随时标记额度',
    body: 'ChatGPT、DeepSeek、Gemini 和 Claude 均可在专注对话顶部添加备注账号。每个账号使用独立浏览器分区与会话位置，登录态互不串号；可随时标记「有额度／无额度」或移除非默认账号。',
    tag: 'MULTI-ACCOUNT ISOLATION',
  },
  {
    title: '会话压缩、交接导出与跨账号续聊',
    body: '在 ChatGPT、DeepSeek、Gemini 或 Claude 的专注对话输入 //，选择「压缩会话」整理历史并接入新上下文，「生成任务交接文档」可选择目标平台和账号后导出 Markdown，或选「交给下一个号工作」切换到同平台下一个有额度的账号继续。',
    tag: 'COMPACTION + HANDOFF',
    guideUrl: CONVERSATION_COMPACTION_GUIDE_URL,
    guideLabel: '阅读会话压缩说明',
  },
  {
    title: '按需 // 技能，不长期占用上下文',
    body: '输入 // 可选用定时任务、邮件通知和电脑操作，点击技能标签滑杆可按对话配置。在本机仓库选择「审查 Git 提交」并发送提交号，模型通过终端只读检查代码，在同一对话逐条展示 P0–P3 发现，可展开文件行号查看代码。收到明确指令后才开始修复。',
    tag: 'ON-DEMAND SKILLS',
  },
  {
    title: '让模型读取完整文件，也支持 SFTP 编辑远程文本',
    body: '通过 read_files 将本机或 SSH 主机上的源码、图片和文档作为完整附件上传（每次最多 3 个，单个 20 MiB、合计 25 MiB；Web2Term 暂未接入）。SSH 远程文件窗口另内置 CodeMirror 编辑器，可直接编辑最大 1 MB 的 UTF-8 远端文本并保留原换行与 BOM。',
    tag: 'FILES + SFTP EDITOR',
  },
  {
    title: '长任务放到后台，结果自动回来',
    body: '软件负责启动和监控非交互后台任务，保留 PID、日志和退出码，向原对话发送创建通知与最终结果。主终端可以继续工作，关闭任务页签仍保留监控。',
    tag: 'BACKGROUND TASKS',
  },
  {
    title: '重复检查交给定时任务',
    body: '设置固定间隔或带时区的日历周期，到期向原 AI 对话提交任务。可手动创建或通过 // 技能让 AI 创建、查询、修改与删除计划，集中管理下次时间与运行记录。',
    tag: 'SCHEDULED TASKS',
  },
  {
    title: '需要关注的结果，发到 QQ 邮箱',
    body: '配置收发邮箱后，AI 可通过邮件通知技能发送结果或提醒。标题和正文由模型提供，发送结果回到原对话；可在技能标签滑杆中按对话开关。',
    tag: 'EMAIL NOTIFICATIONS',
  },
  {
    title: '给自己多开一个独立终端',
    body: '从右侧「＋」新增本机、SSH 或设备终端，手动检查当前环境。它有自己的 Shell，输出不会自动发送给模型；模型终端仍按手动或自动模式推进。',
    tag: 'PERSONAL TERMINALS',
  },
  {
    title: '浏览 GitHub 仓库，克隆到本机',
    body: '使用本机 GitHub CLI 账号搜索、筛选和排序仓库，选择目录克隆并查看进度。可让当前 AI 协助登录；此入口需要本机安装 GitHub CLI。',
    tag: 'GITHUB REPOSITORIES',
  },
  {
    title: '在桌面端提交反馈、查看更新',
    body: '点击标题栏的「反馈」，登录 Web2Term 账号后可报告问题、提交建议，并在「我的反馈」查看处理进度。打开「版本更新说明」可查看各版本变化，也可一键标记全部已读。',
    tag: 'FEEDBACK AND RELEASE NOTES',
  },
]

const toolboxTools = [
  {
    id: 'git',
    name: 'Git 管理',
    summary: '文件差异与提交记录',
    title: '看清改了哪里，也看清怎么改过来。',
    body: '浏览本机或 SSH 远端项目的文件改动，切换统一或并排 diff，沿提交图查看分支、标签与历史记录。',
    scope: '面板只读，提交和切换分支通过终端执行。Web2Term 设备连接暂未接入 Git 面板。',
  },
  {
    id: 'mysql',
    name: 'MySQL 连接',
    summary: '数据编辑、SQL 与结构导出',
    title: '从数据库，看到表里的具体数据。',
    body: '保存多个连接，搜索表名与注释，查看数据和 DDL；按主键编辑字段、单条或批量删除记录，创建与删除表、导出表结构，也可执行单条 SQL。',
    scope: '查询最多展示 200 行。修改直接作用于数据库，展示行数上限不限制写入 SQL 的影响范围。',
  },
  {
    id: 'redis',
    name: 'Redis 连接',
    summary: '只读浏览键、值与 TTL',
    title: '找到一个键，读懂它现在的状态。',
    body: '测试并保存连接，切换数据库、搜索键名，查看数据类型和 TTL。支持 String、Hash、List、Set、ZSet 与 Stream，以及字符串的 JSON 格式化。',
    scope: '只读浏览，按批次加载键与数据。当前不支持 Redis Cluster。',
  },
  {
    id: 'nacos',
    name: 'Nacos 连接',
    summary: '保存连接与内置控制台',
    title: '把常用的控制台，留在工作区里。',
    body: '为不同环境保存名称、控制台地址与命名空间，在独立页签中打开 Nacos 控制台，继续使用它的配置管理与服务发现界面。',
    scope: '控制台使用 Nacos 自身的登录与权限。',
  },
] as const

type ToolboxId = (typeof toolboxTools)[number]['id']

const modelPlatforms = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    icon: '/models/chatgpt.svg',
    detail: '专注对话 · 多账号隔离 · 模型与推理强度 · Windows Computer Use',
    tone: 'blue',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    icon: '/models/deepseek.svg',
    detail: '专注对话 · 多账号隔离 · 深度思考与搜索 · Windows Computer Use',
    tone: 'mint',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    icon: '/models/gemini.svg',
    detail: '对话与任务模式 · 思考进度 · 当前及每周用量 · 多账号隔离',
    tone: 'violet',
  },
  {
    id: 'claude',
    name: 'Claude',
    icon: '/models/claude.svg',
    detail: '专注对话 · 思考过程展示 · 多账号隔离 · 模型与思考强度',
    tone: 'amber',
  },
  {
    id: 'aistudio',
    name: 'Google AI Studio',
    icon: '/models/aistudio.png',
    detail: '专注对话 · 终端命令与结果回传 · 403 权限错误自动重试',
    tone: 'violet',
  },
]

function ArrowIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.5 8h10M8.5 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.5v7M5.25 7.75 8 10.5l2.75-2.75M3 12.5h10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function TerminalIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="2.3" y="3.1" width="15.4" height="13.8" rx="2.4" fill="none" stroke="currentColor" strokeWidth="1.35" />
      <path d="m5.3 7.2 2.4 2.3-2.4 2.3M9.4 12h4.1" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function Mark() {
  return <img className="brand-mark" src={assetPath('/brand-icon.png')} alt="" aria-hidden="true" />
}

function ToolboxPreview({ tool }: { tool: ToolboxId }) {
  if (tool === 'git') {
    return (
      <div className="tool-preview tool-preview--git">
        <div className="tool-preview__bar"><code>main</code><span>文件改动 · 统一 diff</span></div>
        <p className="tool-preview__path">src/config.ts</p>
        <pre className="tool-preview__diff"><code><span className="diff-line diff-line--removed">- const executionTarget = &apos;local&apos;</span><span className="diff-line diff-line--added">+ const executionTarget = &apos;web2term&apos;</span></code></pre>
        <div className="tool-preview__foot">文件改动与提交记录，在同一处查看。</div>
      </div>
    )
  }
  if (tool === 'mysql') {
    return (
      <div className="tool-preview tool-preview--mysql">
        <div className="tool-preview__bar"><code>app.projects</code><span>表数据 / DDL</span></div>
        <p className="tool-preview__query"><code>SELECT * FROM `app`.`projects` LIMIT 201</code></p>
        <div className="tool-preview__table-scroll">
          <table><caption>项目表 · 示例数据</caption><thead><tr><th scope="col">id<small>项目编号</small></th><th scope="col">name<small>项目名称</small></th><th scope="col">environment<small>运行环境</small></th></tr></thead><tbody><tr><td>1</td><td>web-api</td><td>staging</td></tr><tr><td>2</td><td>worker</td><td>production</td></tr></tbody></table>
        </div>
      </div>
    )
  }
  if (tool === 'redis') {
    return (
      <div className="tool-preview tool-preview--redis">
        <div className="tool-preview__bar"><code>DB 0</code><span>只读浏览</span></div>
        <dl className="redis-example"><div><dt>键名</dt><dd><code>app:config</code></dd></div><div><dt>类型</dt><dd><code>string</code></dd></div><div><dt>TTL</dt><dd>不过期</dd></div></dl>
        <pre className="tool-preview__json"><code>{'{\n  "environment": "staging",\n  "feature_enabled": true\n}'}</code></pre>
        <div className="tool-preview__foot">JSON 格式化预览 · TTL 为最近一次读取时的值</div>
      </div>
    )
  }
  return (
    <div className="tool-preview tool-preview--nacos">
      <div className="tool-preview__bar"><span>Nacos 控制台连接</span><span>独立页签</span></div>
      <dl className="nacos-example"><div><dt>连接名称</dt><dd>本地开发</dd></div><div><dt>控制台地址</dt><dd><code>http://localhost:8848/nacos</code></dd></div><div><dt>命名空间</dt><dd><code>public</code></dd></div></dl>
      <div className="tool-preview__foot">保存连接信息后，在工作区内打开控制台。</div>
    </div>
  )
}

// Resolve only on demand. With JavaScript disabled or GitHub unavailable,
// the link still opens Releases, where the most recent DMG is retained.
async function downloadMac(event: MouseEvent<HTMLAnchorElement>) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
  event.preventDefault()
  let url = RELEASES_URL
  try {
    const response = await fetch('https://api.github.com/repos/naledao/Web2Term/releases', {
      signal: AbortSignal.timeout(6000),
    })
    if (response.ok) {
      const releases = await response.json() as {
        tag_name: string
        draft: boolean
        prerelease: boolean
        assets: { name: string; state: string; size: number }[]
      }[]
      const mac = releases.find(release => !release.draft && !release.prerelease &&
        /^v\d+\.\d+\.\d+$/.test(release.tag_name) &&
        release.assets.some(asset => asset.name === 'Web2Term.dmg' && asset.state === 'uploaded' && asset.size > 0))
      if (mac) url = `${RELEASES_URL}/download/${mac.tag_name}/Web2Term.dmg`
    }
  } catch {
    // A network failure or rate limit should not strand the user on this page.
  }
  window.location.assign(url)
}

export default function Home() {
  const [activeStep, setActiveStep] = useState(1)
  const [menuOpen, setMenuOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [activeTool, setActiveTool] = useState<ToolboxId>('redis')
  const step = steps[activeStep]
  const tool = toolboxTools.find((item) => item.id === activeTool)!

  const scrollTo = (id: string) => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    document.getElementById(id)?.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'start' })
    setMenuOpen(false)
  }

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText('npm run build -- --profile')
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
    }
  }

  return (
    <main className="site-shell">
      <div className="ambient ambient--left" aria-hidden="true" />
      <div className="ambient ambient--right" aria-hidden="true" />

      <header className="site-header">
        <button className="brand" onClick={() => scrollTo('top')} aria-label={`${PRODUCT_NAME}，回到首页`}>
          <Mark />
          <span className="brand-wordmark"><Web2termWordmark /></span>
        </button>
        <button className="menu-toggle" onClick={() => setMenuOpen((open) => !open)} aria-expanded={menuOpen} aria-controls="site-navigation" aria-label={menuOpen ? '关闭导航' : '打开导航'}>
          <span />
          <span />
        </button>
        <nav id="site-navigation" className={menuOpen ? 'site-nav site-nav--open' : 'site-nav'} aria-label="主导航">
          <button onClick={() => scrollTo('models')}>AI 平台</button>
          <button onClick={() => scrollTo('workflow')}>工作流</button>
          <button onClick={() => scrollTo('automation')}>定时与通知</button>
          <button onClick={() => scrollTo('computer-use')}>Computer Use</button>
          <button onClick={() => scrollTo('macos')}>macOS</button>
          <button onClick={() => scrollTo('web2term')}>Linux 设备</button>
          <button onClick={() => scrollTo('toolbox')}>工具箱</button>
          <button onClick={() => scrollTo('download')}>下载</button>
          <button className="nav-cta" onClick={() => scrollTo('download')}>
            开始使用 <ArrowIcon />
          </button>
        </nav>
      </header>

      <section className="hero" id="top">
        <div className="hero-copy">
          <p className="hero-overline"><span className="live-dot" /> AI × 本机与远程终端</p>
          <h1>让对话<br /><em>抵达终端。</em></h1>
          <p className="hero-lede">{PRODUCT_NAME} 把五个平台的模型网页和专注对话、多账号管理与本机、SSH、Linux 设备上的命令执行放进同一个工作区。支持 <code>//</code> 按需技能、会话压缩与跨账号交接、SFTP 远程文本编辑、定时任务与 AI 邮件通知。在 Windows x64 本机会话中，可以通过 Computer Use 查看界面和操作桌面应用。</p>
          <div className="hero-actions">
            <a className="button button--primary" href={WINDOWS_DOWNLOAD_URL} download>下载 Windows 版 <DownloadIcon /></a>
            <a className="button button--secondary" href={RELEASES_URL} onClick={downloadMac}>下载 macOS 版 <DownloadIcon /></a>
            <button className="text-link" onClick={() => scrollTo('workflow')}>先看它怎么工作 <ArrowIcon /></button>
          </div>
          <div className="platform-note"><span>Windows x64</span><i aria-hidden="true" /><span>macOS Apple Silicon</span><small>· GitHub Releases</small></div>
        </div>

        <div className="hero-demo" aria-label="对话到终端的工作流演示">
          <div className="sun-halo sun-halo--one" />
          <div className="sun-halo sun-halo--two" />
          <div className="hero-demo__topline"><span>WORKSPACE / 功能示意</span><span><i className="status-dot" /> LOCAL · C:\\project</span></div>
          <div className="hero-demo__body">
            <div className="demo-sidebar">
              <span className="demo-sidebar__label">SESSIONS</span>
              <div className="session session--active"><span className="session-pulse" /><span>Build profile</span><small>now</small></div>
              <div className="session"><span className="session-line" /><span>SSH · staging</span><small>2m</small></div>
              <div className="session"><span className="session-line" /><span>web2term · dev-linux</span><small>1h</small></div>
              <div className="demo-sidebar__foot"><span className="avatar">K</span><span>workspace</span></div>
            </div>
            <div className="demo-main">
              <div className="demo-main__title"><span>对话</span><span className="demo-mode">TERMINAL MODE <b>ON</b></span></div>
              <div className="chat-line chat-line--human"><span className="chat-avatar">K</span><p>查一下这个项目的构建时间，顺便找出最慢的步骤。</p></div>
              <div className="chat-line chat-line--model"><span className="model-avatar"><TerminalIcon /></span><div><p>我先运行一次带 profile 的构建，拿到真实数据。</p><div className="command-line"><span>›</span><code>npm run build -- --profile</code><button onClick={copyCommand} aria-label="复制命令">{copied ? '已复制' : '复制'}</button></div></div></div>
              <div className="demo-terminal"><div className="demo-terminal__head"><span><i className="term-dot term-dot--red" /><i className="term-dot term-dot--yellow" /><i className="term-dot term-dot--green" /></span><span>OUTPUT / 18.4s</span></div><div className="terminal-lines"><p><span className="dim">01</span> vite v7.3.6 building for production...</p><p><span className="dim">02</span> transforming <b>128 modules</b></p><p><span className="dim">03</span> rendering chunks...</p><p className="terminal-success"><span className="dim">04</span> ✓ built in 18.4s</p></div></div>
            </div>
          </div>
          <div className="hero-demo__caption"><span><b>01</b> 目标</span><span className="caption-line" /><span><b>02</b> 命令</span><span className="caption-line" /><span><b>03</b> 结果回传</span></div>
        </div>
      </section>

      <section className="model-deck" id="models" aria-labelledby="models-title">
        <div className="model-deck__intro">
          <p className="section-mark">MODEL ROUTES</p>
          <h2 id="models-title">你可以选择<br /><span>哪一个 AI。</span></h2>
          <p>不绑定单一模型。把你已经在用的 AI 带进同一个终端工作区，让对话、命令和结果沿着同一条线继续。</p>
          <div className="model-deck__count"><strong>{String(modelPlatforms.length).padStart(2, '0')}</strong><span>可用 AI 平台</span></div>
        </div>
        <div className="model-deck__list">
          {modelPlatforms.map((model, index) => (
            <article className={`model-entry model-entry--${model.tone}`} key={model.id}>
              <span className="model-entry__index">0{index + 1}</span>
              <span className="model-entry__icon"><img src={assetPath(model.icon)} alt="" /></span>
              <span className="model-entry__copy"><strong>{model.name}</strong><small>{model.detail}</small></span>
              <ArrowIcon />
            </article>
          ))}
          <p className="model-deck__note"><span className="status-dot" /> Gemini 和 AI Studio 使用 Google 账号登录。离开 AI Studio 临时对话后，历史链接无法重新打开原网页会话。对话网页默认按需加载，可从侧栏会话菜单释放空闲网页的内存并保留终端连接。</p>
        </div>
      </section>

      <section className="workflow section" id="workflow">
        <div className="section-intro">
          <p className="section-mark">THE LOOP</p>
          <h2>从一句话，<br /><span>走到一个结果。</span></h2>
          <p>没有黑箱，也不需要记住下一步该去哪里。工作区把一次任务拆成看得见的三个瞬间。</p>
        </div>
        <div className="workflow-panel">
          <div className="workflow-tabs" role="tablist" aria-label="工作流步骤">
            {steps.map((item, index) => <button key={item.eyebrow} role="tab" aria-selected={activeStep === index} className={activeStep === index ? 'workflow-tab workflow-tab--active' : 'workflow-tab'} onClick={() => setActiveStep(index)}><span>{item.eyebrow}</span><strong>{item.title.replace('。', '')}</strong></button>)}
          </div>
          <div className={`workflow-detail workflow-detail--${step.tone}`}>
            <div className="workflow-detail__copy"><p className="detail-overline">{step.eyebrow}</p><h3>{step.title}</h3><p>{step.body}</p><div className="detail-result"><span className="result-mark">↳</span><span>{step.result}</span></div></div>
            <div className="workflow-detail__terminal"><span className="terminal-label">LIVE TRANSCRIPT</span><p className="terminal-prompt">{step.command}</p><div className="terminal-cursor" /></div>
          </div>
        </div>
      </section>

      <section className="computer-use section" id="computer-use" aria-labelledby="computer-use-title">
        <div className="computer-use__intro">
          <h2 id="computer-use-title">Computer Use，<br /><span>从对话到桌面。</span></h2>
          <p className="computer-use__scope">Windows x64 · 本机会话</p>
          <p>把需要操作界面的步骤也交给模型。它可以发现和启动应用，查看真实窗口，再执行点击、输入、滚动或拖拽。截图与操作回执回到同一段对话，无需额外的视觉模型 API Key。</p>
          <ol className="computer-use__setup" aria-label="开启 Computer Use">
            <li><strong>打开本机会话</strong><span>选择模型平台并登录，在右侧「控制」开启终端模式与提示词注入。Gemini 需在首条消息前选择「对话」。Google AI Studio 需关闭「Structured outputs」并选择接受图片的模型。</span></li>
            <li><strong>在专注对话选择「电脑操作」技能</strong><span>新本机会话默认启用电脑操作；输入 <code>//</code> 选择「电脑操作」加入本次任务，点标签上的滑杆可按对话开关或设置回传间隔。</span></li>
            <li><strong>描述目标，查看执行进度</strong><span>例如“打开 PowerPoint，新建一页标题为项目进度的幻灯片”。顶部居中浮层显示目标和当前动作。</span></li>
          </ol>
          <a className="text-link" href={COMPUTER_USE_GUIDE_URL} target="_blank" rel="noreferrer">阅读 Computer Use 使用说明 <ArrowIcon /></a>
          <p className="computer-use__availability">当前支持 ChatGPT 和 DeepSeek。Gemini「对话」模式、Claude 和 Google AI Studio 已接入，真实网页与桌面操作待实测。</p>
        </div>
        <div className="computer-use__guide">
          <figure className="computer-use__overlay-example">
            <div className="computer-use__overlay-notice"><strong>Web2Term 正在操控您的电脑</strong><span>执行中</span></div>
            <dl className="computer-use__overlay-content">
              <div><dt>任务目标</dt><dd>创建一页项目进度幻灯片</dd></div>
              <div><dt>当前动作</dt><dd>输入幻灯片标题</dd></div>
            </dl>
            <p className="computer-use__gesture">连续来回晃动鼠标，立即急停</p>
            <figcaption>顶部居中任务浮层 · 功能示意</figcaption>
          </figure>
          <dl className="computer-use__actions">
            <div><dt>观察界面</dt><dd>单屏、窗口或区域截图，按需读取可访问性控件、焦点和文字选区。</dd></div>
            <div><dt>操作目标</dt><dd>单击、双击、输入、组合键和滚动；在同一窗口内拖动选中文字、框选对象或操作画布。</dd></div>
            <div><dt>等待条件</dt><dd>等待窗口、文字、控件或后台任务状态，结合新观察判断下一步。</dd></div>
          </dl>
          <div className="computer-use__stop">
            <h3>随时通过晃动鼠标急停</h3>
            <p>控制期间快速左右或上下来回晃动鼠标数次，即可中断所有会话中的 Computer Use 桌面操作并释放辅助程序按下的键鼠，顶部浮层显示急停状态 6 秒；终端命令、会话压缩与定时任务投递不受影响。也可点击「结束任务」停止当前会话任务。</p>
          </div>
        </div>
      </section>

      <section className="connections macos-support section" id="macos" aria-labelledby="macos-title">
        <div className="connections-intro">
          <p className="section-mark">MACOS / APPLE SILICON</p>
          <h2 id="macos-title">在 Mac 上，<br /><span>继续同一个工作流。</span></h2>
          <p>用 Mac 自带的 zsh 执行命令，把模型对话、终端结果和常用工具留在一个工作区。当前 DMG 适用于 Apple Silicon（M 系列芯片）。</p>
          <dl className="macos-features">
            <div><dt>持久的本机终端</dt><dd>当前目录、变量与函数在同一终端会话中保留，下一条命令接着上一步继续。</dd></div>
            <div><dt>适配 macOS 的命令</dt><dd>识别系统与 Shell 环境，按 macOS 命令语法生成提示词；使用 Homebrew 前先检查是否已安装。</dd></div>
            <div><dt>远程与工具箱，继续可用</dt><dd>连接 SSH 或 web2term 设备，使用 Git、MySQL、Redis 与 Nacos。数据库和控制台地址需可从这台 Mac 访问。</dd></div>
          </dl>
          <div className="connection-actions">
            <a className="button button--primary" href={RELEASES_URL} onClick={downloadMac}>下载 macOS · Apple Silicon <DownloadIcon /></a>
            <a className="text-link" href={MACOS_INSTALLATION_GUIDE_URL} target="_blank" rel="noreferrer">完整安装说明 <ArrowIcon /></a>
          </div>
          <details className="connection-notes">
            <summary>系统终端能运行，工作区却找不到命令？</summary>
            <ul>
              <li>应用本机终端使用非交互的 zsh 登录会话，标准输入为空。外部命令需已安装并在这个会话的 PATH 中。</li>
              <li>仅在 <code>~/.zshrc</code> 中设置的交互配置不保证加载。可将 PATH 配置放在 <code>~/.zprofile</code> 中，修改后重置终端。</li>
              <li>需要输入密码的 sudo 或交互式程序，请在系统“终端”中手动运行。</li>
            </ul>
          </details>
        </div>
        <div className="connection-guide">
          <ol className="connection-steps">
            <li>
              <h3>下载 Apple Silicon 安装包</h3>
              <p>适用于 M 系列芯片的 Mac。macOS 版独立发布。如果打开了 GitHub 发布列表，请在最近一个含 DMG 的版本中选择 Web2Term.dmg。</p>
            </li>
            <li>
              <h3>拖入“应用程序”</h3>
              <p>打开 DMG，将 <strong>{PRODUCT_NAME} 桌面应用</strong> 拖入“应用程序”，然后从这里打开。使用安装包无需另装 Node.js、npm 或 PowerShell。</p>
            </li>
            <li>
              <h3>首次打开，按系统提示处理</h3>
              <p>当前应用使用 ad-hoc 签名，没有 Developer ID 签名或 Apple 公证。若提示无法验证开发者，可按安装说明在“系统设置 → 隐私与安全性”中选择“仍要打开”。</p>
              <div className="connection-actions"><a className="text-link" href={MACOS_INSTALLATION_GUIDE_URL} target="_blank" rel="noreferrer">查看首次打开与“已损坏”提示的处理步骤 <ArrowIcon /></a></div>
            </li>
          </ol>
          <p className="connection-scope"><strong>后续更新：</strong>应用内可检查新版本，点击下载会在浏览器中打开最新 DMG。下载后退出应用，再将新版本拖入“应用程序”覆盖旧版本。</p>
        </div>
      </section>

      <section className="connections section" id="web2term" aria-labelledby="web2term-title">
        <div className="connections-intro">
          <h2 id="web2term-title">你的 Linux 设备，<br /><span>接进同一段对话。</span></h2>
          <p>{PRODUCT_NAME} 桌面客户端与 Linux 小工具主动连接同一后端，登录同一账号后即可选择设备。继续手动输入命令、让模型执行并接收结果，无需设备运行 SSH 服务。</p>
          <p className="connections-platform">Windows / macOS 桌面端 + Linux x86_64 设备工具 + Windows 本机远程终端</p>
          <p>Windows 客户端也能把本机作为 PowerShell 远程设备开放给同一后端、同一账号的其他客户端，无需安装 sshd：在「设置 → 远程设备」开启后，换一台客户端刷新设备列表即可连接。详见 <a className="text-link" href={WINDOWS_AGENT_GUIDE_URL} target="_blank" rel="noreferrer">Windows 本机远程终端说明 <ArrowIcon /></a>。</p>
          <a className="text-link" href={WEB2TERM_GUIDE_URL} target="_blank" rel="noreferrer">查看桌面连接指南 <ArrowIcon /></a>
          <details className="connection-notes">
            <summary>连接前要知道</summary>
            <ul>
              <li>同一设备最多同时运行 3 个 PTY，模型终端、附加终端和后台任务观察通道共享名额。每个工作区的手动输入与模型命令共用 Shell。</li>
              <li>当前桌面端共享一条设备连接。切换设备会断开原设备通道，原会话保留历史，可手动重新连接。</li>
              <li>小工具对可恢复的网络故障自动重连，但原终端 Shell 不恢复；客户端需重新连接并创建终端，命令不会自动改到本机执行。</li>
            </ul>
          </details>
        </div>
        <div className="connection-guide">
          <ol className="connection-route" aria-label="web2term 连接路径">
            <li><strong>桌面工作区</strong><span>选择账号下的设备</span><ArrowIcon /></li>
            <li><strong>后端服务</strong><span>两端使用同一账号</span><ArrowIcon /></li>
            <li><strong>Linux 设备</strong><span>web2term 提供终端</span></li>
          </ol>
          <ol className="connection-steps">
            <li>
              <h3>在设备上安装并启动工具</h3>
              <p>下载 Linux x86_64 工具与校验文件，确认 SHA-256 校验通过后安装到 PATH。配置后端地址并完成邮箱验证码登录，再用同一 Linux 用户启动后台进程。</p>
              <pre className="connection-commands" aria-label="Linux 设备校验、安装与启动命令"><code>{'sha256sum -c web2term-linux-amd64.sha256 &&\n  sudo install -m 0755 web2term-linux-amd64 /usr/local/bin/web2term\nweb2term set server\nweb2term login\nweb2term run\nweb2term status'}</code></pre>
              <p>当 <code>web2term status</code> 显示设备已在线、服务端已确认心跳时，再到桌面端连接。</p>
              <p><code>run</code> 启动后返回，关闭终端或断开 SSH 后仍继续运行；使用 <code>web2term stop</code> 停止。客户端“设置 → 远程设备”也提供带校验的工具下载。</p>
              <div className="connection-actions"><a className="text-link" href={LINUX_AGENT_DOWNLOAD_URL} download>下载 Linux 工具 <DownloadIcon /></a><a className="text-link" href={LINUX_AGENT_CHECKSUM_URL} download>SHA-256 校验文件 <DownloadIcon /></a><a className="text-link" href={LINUX_AGENT_GUIDE_URL} target="_blank" rel="noreferrer">工具使用说明 <ArrowIcon /></a></div>
            </li>
            <li><h3>在桌面端登录同一账号</h3><p>点击左下角的<strong>登录 Web2Term</strong>。使用自定义服务器时，先在「设置 → 账号与同步」保存与设备工具一致的服务器地址。</p></li>
            <li><h3>选择设备，等待终端就绪</h3><p>点击会话栏 <strong>＋ → web2term</strong>，在“我的设备”中选择在线且已启用的设备。终端就绪后，即可输入命令或让模型执行。打开「设置 → 远程设备 → 我的设备」，可查看设备状态、修改名称或复制设备 ID。</p></li>
            <li>
              <h3>需要开机上线？启用 systemd 自启</h3>
              <p>在已登录的同一 Linux 用户下执行，工具按需请求 sudo 权限，系统服务仍以原用户运行并沿用设备身份。</p>
              <pre className="connection-commands" aria-label="Linux systemd 开机自启命令"><code>{'web2term autostart enable\nweb2term autostart status\nweb2term status\nweb2term autostart disable'}</code></pre>
              <p>不要在 <code>autostart enable</code> 前另加 sudo。首次切换到服务托管会关闭现有终端，需重新连接；<code>stop</code> 保留自启设置，<code>autostart disable</code> 才会关闭后续开机启动。仅支持启用 systemd 的 Linux 主机。</p>
            </li>
          </ol>
          <p className="connection-scope">设备连接支持命令执行、后台任务与结果回传；文件浏览、上传下载、AI 文件附件读取和 Git 面板暂未接入。读取文件或操作 Git 可使用终端命令。升级小工具时先停止旧进程，替换二进制后再启动。</p>
        </div>
      </section>

      <section className="capabilities section" id="capabilities">
        <div className="capabilities-heading"><p className="section-mark">THE WORKSPACE</p><h2>把上下文<br /><span>留在手边。</span></h2></div>
        <div className="feature-rail">{features.map((feature, index) => <article className="feature-row" key={feature.tag}><span className="feature-index">{String(index + 1).padStart(2, '0')}</span><div className="feature-content"><p>{feature.tag}</p><h3>{feature.title}</h3><span>{feature.body}</span>{feature.guideUrl && <a className="text-link" href={feature.guideUrl} target="_blank" rel="noreferrer">{feature.guideLabel ?? '阅读说明'} <ArrowIcon /></a>}</div><ArrowIcon /></article>)}</div>
      </section>

      <section className="automation section" id="automation" aria-labelledby="automation-title">
        <div className="toolbox-heading">
          <h2 id="automation-title">按计划执行，<br /><span>需要时邮件通知。</span></h2>
          <p>定好周期，让 AI 在原对话中开始下一次检查。需要把结果或提醒送到邮箱时，再调用邮件通知工具。两个工具新对话默认开启，可在专注对话输入 <code>//</code> 按需加入任务，并从技能标签的滑杆按钮按对话开关与查看说明。</p>
        </div>
        <div className="automation-grid">
          <article className="automation-card" aria-labelledby="scheduled-tasks-title">
            <p className="section-mark">SCHEDULED TASKS</p>
            <h3 id="scheduled-tasks-title">让重复检查按时开始</h3>
            <p>从右侧「＋ → 定时任务」保存周期与任务描述，也可以直接让 AI 创建计划。固定间隔至少 1 分钟，保存后从下一个周期开始。</p>
            <ul>
              <li>支持分钟／小时／天间隔、每天、工作日、每周，以及带时区的五段 Cron。</li>
              <li>可暂停、恢复、编辑、删除或立即运行，查看下次时间与最近运行记录。</li>
              <li>计划在本机保存，关闭页签保留计划，重新启动客户端后恢复。</li>
              <li>符合条件的终端任务可在后台加载原对话并投递。涉及桌面操作时需选中原工作区。</li>
            </ul>
            <a className="text-link" href={SCHEDULED_TASKS_GUIDE_URL} target="_blank" rel="noreferrer">查看定时任务说明 <ArrowIcon /></a>
          </article>
          <article className="automation-card automation-card--mail" aria-labelledby="mail-notifications-title">
            <p className="section-mark">EMAIL NOTIFICATIONS</p>
            <h3 id="mail-notifications-title">把结果发送到你的邮箱</h3>
            <p>在「设置 → 邮件通知」保存接收通知的 QQ 邮箱、发件邮箱和 SMTP 授权码，再让 AI 发送指定内容或任务结果。</p>
            <ul>
              <li>支持个人 @qq.com 邮箱，收发可使用同一个地址，也可分别设置。</li>
              <li>AI 只提供标题和纯文本正文，读取已保存配置发信，授权码不会传给模型。</li>
              <li>结果回传原 AI 对话，终端保留提示；不需要开启 Computer Use。</li>
            </ul>
            <a className="text-link" href={MAIL_NOTIFICATIONS_GUIDE_URL} target="_blank" rel="noreferrer">查看邮件通知说明 <ArrowIcon /></a>
          </article>
        </div>
        <div className="automation-example">
          <span className="section-mark">一起使用</span>
          <blockquote>“每个工作日早上 9 点检查服务，发现异常时用邮件通知我。”</blockquote>
          <p>先配置邮箱并启用两个工具。计划满足原对话的投递条件时提交检查任务，AI 再根据检查结果决定是否发送邮件。</p>
        </div>
      </section>

      <section className="toolbox section" id="toolbox" aria-labelledby="toolbox-title">
        <div className="toolbox-heading"><h2 id="toolbox-title">代码、数据、配置，<br /><span>工具箱就在手边。</span></h2><p>从右侧页签打开“工具箱”，在可最小化、恢复的工具窗口中查看改动、编辑表数据、查询缓存或打开配置控制台。GitHub 仓库管理从旁边的“＋”进入。</p></div>
        <div className="toolbox-workbench">
          <div className="toolbox-selector" role="group" aria-label="选择工具箱功能">
            {toolboxTools.map((item) => (
              <button type="button" key={item.id} className={activeTool === item.id ? 'toolbox-choice toolbox-choice--active' : 'toolbox-choice'} aria-pressed={activeTool === item.id} aria-controls="toolbox-detail" onClick={() => setActiveTool(item.id)}><span><strong>{item.name}</strong><small>{item.summary}</small></span><ArrowIcon /></button>
            ))}
          </div>
          <div className="toolbox-detail" id="toolbox-detail" role="region" aria-labelledby="toolbox-detail-title" aria-live="polite">
            <div className="toolbox-detail__header"><span>{tool.name}</span><small>功能示意 · 示例数据</small></div>
            <h3 id="toolbox-detail-title">{tool.title}</h3>
            <p className="toolbox-detail__body">{tool.body}</p>
            <ToolboxPreview tool={activeTool} />
            <p className="toolbox-detail__scope">{tool.scope}</p>
          </div>
        </div>
        <p className="toolbox-note">MySQL、Redis 与 Nacos 从运行客户端的电脑发起连接，不自动经过 SSH 隧道或 Web2Term 设备。127.0.0.1 指向这台电脑；SSH Git 面板通过远端命令通道读取仓库。</p>
      </section>

      <section className="preview section">
        <div className="preview-heading"><p className="section-mark">A REAL WINDOW</p><h2>围绕一个目标，<br /><span>展开整个工作区。</span></h2><p>左侧按项目组织对话，中间是 ChatGPT 专注对话，右侧集中执行控制与补充说明。终端、工具箱和后台任务都从同一处进入。</p></div>
        <div className="preview-frame"><div className="preview-frame__top"><span className="preview-dots"><i /><i /><i /></span><span>{PRODUCT_NAME}</span><span className="preview-shortcut">Windows / 专注对话</span></div><img src={assetPath('/workspace.png')} alt="Web2Term 工作区：左侧项目与对话列表，中间 ChatGPT 专注对话，右侧执行控制和 Markdown 补充说明" width="2560" height="1493" loading="lazy" /></div>
      </section>

      <section className="download section" id="download">
        <div className="download-orbit" aria-hidden="true"><span /><span /><span /></div>
        <div className="download-copy">
          <p className="section-mark">YOUR NEXT SESSION</p>
          <h2>把下一次<br /><span>工作跑起来。</span></h2>
          <p>下载 Windows 或 macOS 桌面版，登录你已经在用的模型，选择本机、SSH 或 web2term 设备。需要连接 Linux 设备时，再安装配套的 web2term 工具。</p>
          <div className="download-actions">
            <a className="button button--primary" href={WINDOWS_DOWNLOAD_URL} download>下载 Windows 版 <DownloadIcon /></a>
            <a className="button button--secondary" href={RELEASES_URL} onClick={downloadMac}>下载 macOS · Apple Silicon <DownloadIcon /></a>
            <a className="text-link" href={LATEST_RELEASE_URL} target="_blank" rel="noreferrer">查看 Release 说明 <ArrowIcon /></a>
            <a className="text-link" href={LINUX_AGENT_DOWNLOAD_URL} download>下载 web2term · Linux x86_64 <DownloadIcon /></a>
          </div>
          <small>桌面端：Windows x64 / macOS arm64 · 设备工具：Linux x86_64 · 下载源：GitHub Releases</small>
        </div>
        <div className="download-terminal"><div className="download-terminal__head"><span>SESSION SETUP</span><span>工作区入口</span></div><dl className="download-environments"><div><dt>本机终端</dt><dd>Windows · PowerShell / macOS · zsh</dd></div><div><dt>Computer Use</dt><dd>Windows x64 · 本机会话</dd></div><div><dt>本机远程终端</dt><dd>Windows · PowerShell · ConPTY</dd></div><div><dt>远程连接与编辑</dt><dd>SSH（含 SFTP 文本编辑）/ web2term</dd></div><div><dt>工具箱</dt><dd>Git / MySQL / Redis / Nacos</dd></div><div><dt>模型平台</dt><dd>{modelPlatforms.map((model) => model.name).join(' / ')}</dd></div></dl></div>
      </section>

      <footer className="site-footer">
        <div className="footer-brand"><Mark /><div><strong>{PRODUCT_NAME}</strong><span>CONVERSATION, MEET EXECUTION.</span></div></div>
        <div className="footer-links">
          <button onClick={() => scrollTo('models')}>AI 平台</button>
          <button onClick={() => scrollTo('workflow')}>工作流</button>
          <button onClick={() => scrollTo('automation')}>定时与通知</button>
          <button onClick={() => scrollTo('computer-use')}>Computer Use</button>
          <button onClick={() => scrollTo('macos')}>macOS 安装</button>
          <button onClick={() => scrollTo('web2term')}>Linux 设备</button>
          <button onClick={() => scrollTo('toolbox')}>工具箱</button>
          <button onClick={() => scrollTo('download')}>下载</button>
          <a href={WINDOWS_DOWNLOAD_URL} download>Windows 下载 <ArrowIcon /></a>
          <a href={RELEASES_URL} onClick={downloadMac}>macOS 下载 <ArrowIcon /></a>
        </div>
        <span className="footer-note">© 2026 · Built for the next command.</span>
      </footer>
    </main>
  )
}




