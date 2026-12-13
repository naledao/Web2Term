import type { ReactNode } from 'react'
import DesktopDownloads from './components/DesktopDownloads'
import Header from './components/Header'
import { Icon } from './components/Icon'
import PixelIcon from './components/PixelIcon'
import ProductVideo from './components/ProductVideo'
import Toolbox from './components/Toolbox'
import WorkspaceDemo from './components/WorkspaceDemo'
import {
  assetPath,
  PRODUCT_NAME,
  REPOSITORY_URL,
  RELEASES_URL,
  MACOS_INSTALLATION_GUIDE_URL,
  LINUX_AGENT_DOWNLOAD_URL,
  LINUX_AGENT_CHECKSUM_URL,
  WEB2TERM_GUIDE_URL,
  LINUX_AGENT_GUIDE_URL,
  USER_GUIDE_URL,
  COMPUTER_USE_GUIDE_URL,
  SCHEDULED_TASKS_GUIDE_URL,
  CONVERSATION_COMPACTION_GUIDE_URL,
  MAIL_NOTIFICATIONS_GUIDE_URL,
  WINDOWS_AGENT_GUIDE_URL,
  HTML_PREVIEW_GUIDE_URL,
} from './site-config'

const platforms = [
  ['ChatGPT', 'chatgpt.svg'],
  ['Claude', 'claude.svg'],
  ['Gemini', 'gemini.svg'],
  ['DeepSeek', 'deepseek.svg'],
  ['Google AI Studio', 'aistudio.png'],
]

function Guide({ href, children }: { href: string; children: ReactNode }) {
  return <a className="guide" href={href} target="_blank" rel="noreferrer">{children}<Icon name="external" size={14} /></a>
}

function Hero() {
  return (
    <>
      <section className="hero" aria-labelledby="headline">
        <img className="landscape" alt="" src={assetPath('/sunset-terminal.webp')} width="2021" height="778" fetchPriority="high" />
        <div className="container hero-copy">
          <h1 id="headline">把网页 AI 对话<br /><strong>变成本地 Agent 助手</strong><i aria-hidden="true" /></h1>
          <p>让 AI 在你的项目里读代码、加功能、跑构建。<br />用已有的网页账号登录，无需 API Key。</p>
          <DesktopDownloads />
          <div className="hero-meta">
            <small>Windows x64 <span>·</span> macOS Apple Silicon</small>
            <a className="watch-link" href="#video"><Icon name="play" size={16} />观看视频 · 1:33</a>
            <a href="#workflow">体验项目开发 <Icon name="down" size={14} /></a>
          </div>
        </div>
      </section>
      <section className="container platforms" id="models" aria-label="支持的 AI 平台">
        {platforms.map(([name, file]) => (
          <div key={name}><img src={assetPath(`/models/${file}`)} className={file.split('.')[0]} alt="" />{name}</div>
        ))}
      </section>
    </>
  )
}

function Features() {
  return (
    <section className="container section features" id="capabilities" aria-labelledby="features-title">
      <h2 id="features-title">从本机开发到远程运维</h2>
      <div className="feature-list">
        <article>
          <PixelIcon name="chat" />
          <h3>一起开发项目</h3>
          <p>选好项目目录，让 AI 按你的要求修改代码、运行构建，根据报错继续修复。在 Git 面板核对改动，换个账号也能接着做。</p>
          <a className="guide" href="#workflow">开发示例 <Icon name="replay" size={14} /></a>
          <Guide href={CONVERSATION_COMPACTION_GUIDE_URL}>会话交接</Guide>
        </article>
        <article>
          <PixelIcon name="server" />
          <h3>连上远程服务器</h3>
          <p>通过 SSH 查日志、看资源占用，用 SFTP 编辑远端文本。Linux 设备也能通过小工具接入，无需开启 SSH。</p>
          <Guide href={WEB2TERM_GUIDE_URL}>设备连接</Guide>
        </article>
        <article id="automation">
          <PixelIcon name="clock" />
          <h3>让例行检查按时开始</h3>
          <p>设定每个工作日早上检查服务。客户端运行且原对话可用时，AI 会收到任务，发现异常可通知你的 QQ 邮箱。</p>
          <Guide href={SCHEDULED_TASKS_GUIDE_URL}>定时任务</Guide>
          <Guide href={MAIL_NOTIFICATIONS_GUIDE_URL}>邮件配置</Guide>
        </article>
        <article id="computer-use">
          <PixelIcon name="desktop" />
          <h3>把操作延伸到桌面</h3>
          <p>在 Windows x64 本机会话中，用 Computer Use 让 AI 看窗口、点击和输入。快速来回晃动鼠标即可急停桌面操作。</p>
          <Guide href={COMPUTER_USE_GUIDE_URL}>电脑操作</Guide>
        </article>
      </div>
    </section>
  )
}

function Question({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details>
      <summary>{title}<Icon name="plus" size={19} /></summary>
      <div className="reply">{children}</div>
    </details>
  )
}

function Questions() {
  return (
    <section className="container section faq" id="faq" aria-labelledby="faq-title">
      <div>
        <h2 id="faq-title">常见问题</h2>
        <Guide href={USER_GUIDE_URL}>完整使用指南</Guide>
      </div>
      <div>
        <Question title="需要 API Key 或额外注册账号吗？">
          用已有的 AI 网页账号登录即可，无需模型 API Key。模型、功能和额度由对应平台决定。
          使用本机或 SSH 终端无需登录 Web2Term，连接账号下的设备或同步项目说明时再登录。
        </Question>
        <Question title="怎样让网页 AI 在我的项目里干活？">
          <p>点击「本电脑」或项目旁的「＋」，选择本地终端或 SSH。再选一个 AI 平台，切到「原始」视图登录，回到「专注对话」。</p>
          <p>在「控制」中打开终端模式和提示词注入，确认终端所在的机器与项目目录。选择手动执行，先问「任务列表在哪个组件里？先给我方案」。看过方案后，再让它加筛选开关、运行构建。</p>
          <p>命令在本机或远程主机执行，结果会发回当前网页对话。AI 可以根据输出继续工作。运行前请确认输出和文件中没有不适合分享的内容。</p>
          <Guide href={USER_GUIDE_URL + '#项目对话与视图'}>项目说明与会话管理</Guide>
        </Question>
        <Question title="AI 提出的命令会直接运行吗？">
          <p>由你选择。手动执行时，点「运行」或「读取」才会继续。自动执行可以暂停和恢复，点「结束任务」可停止当前模型生成、前台命令和后续自动执行。</p>
          <p>命令输出、工作目录和退出码会回传给模型。需要独立操作时，从「＋」新开一个终端，输出不会自动发送给模型。</p>
        </Question>
        <Question title="五个 AI 平台的功能有什么区别？">
          <p>五个平台都支持专注对话、终端执行和结果回传。ChatGPT 还可以打开 Dot。Gemini 和 Google AI Studio 使用 Google 账号登录，离开 AI Studio 临时对话后无法通过历史链接恢复。</p>
          <p>ChatGPT、DeepSeek、Gemini 和 Claude 支持多账号隔离、额度标记、压缩与交接、HTML 预览、定时任务和邮件通知。</p>
          <p>Windows 电脑操作目前支持 ChatGPT 和 DeepSeek。Gemini 对话模式、Claude 和 Google AI Studio 已接入，仍待实测。</p>
          <Guide href={HTML_PREVIEW_GUIDE_URL}>HTML 预览说明</Guide>
        </Question>
        <Question title="长任务运行时，能继续用终端吗？">
          可以。非交互命令可以作为后台任务运行，Web2Term 记录进程、日志和退出码，完成后把结果送回原对话。
          关闭任务页签不会停止监控，结束前台任务也不会自动停止后台进程。
        </Question>
        <Question title="Windows 安装版和便携版怎么选？">
          <p id="portable">在固定电脑上用，选安装版。需要把工作区随身带走，选 x64 便携版。将 ZIP 解压到可写目录，运行 <code>Web2Term.exe</code>。完整退出后再移动整个文件夹，妥善保管含有对话和文件的 <code>Data/</code> 目录。</p>
          <p>安装版也可从「设置 → 更新与诊断」下载便携包。带启动器的便携版可在同一位置点「下载并更新」。如新版 ZIP 暂未上传，可到发布列表选择上一版。</p>
          <a className="guide" href="#download">选择下载版本 <Icon name="download" size={15} /></a>
          <Guide href={RELEASES_URL}>发布列表</Guide>
        </Question>
        <Question title="如何在 Mac 上安装和升级？">
          <div id="macos">
            <p>当前支持 Apple Silicon（M 系列芯片），本机使用 zsh。若下载按钮跳到发布列表，请选择最新的 <code>mac-v</code> 正式版，下载 <code>Web2Term.dmg</code> 并将应用拖入「应用程序」。</p>
            <p>安装包使用 ad-hoc 签名，尚无 Developer ID 签名和 Apple 公证。首次打开遇到验证或「已损坏」提示，请查看安装说明。</p>
            <p>0.2.1 及更早版本需退出后手动覆盖安装一次。从 0.2.2 起，可在「设置 → 更新与诊断」下载更新，待任务和传输结束后重启并安装。</p>
            <Guide href={MACOS_INSTALLATION_GUIDE_URL}>macOS 安装说明</Guide>
          </div>
        </Question>
        <Question title="如何连接 Linux 或另一台 Windows 电脑？">
          <div id="web2term">
            <p>有 SSH 服务时可以直接连接。也可以在 Linux x86_64 设备上安装 web2term 小工具，或在 Windows 客户端「设置 → 远程设备」开启本机远程终端。两端连接同一后端并登录同一账号，再从「＋ → web2term」选择在线设备。</p>
            <p>设备连接支持命令和后台任务，每台设备最多同时运行 3 个终端。切换设备会断开原连接。需要浏览远程文件、读取附件、编辑远端文本或查看 Git 面板时，请使用 SSH。</p>
            <Guide href={LINUX_AGENT_GUIDE_URL}>Linux 工具说明</Guide>
            <Guide href={WINDOWS_AGENT_GUIDE_URL}>Windows 远程终端</Guide>
          </div>
        </Question>
      </div>
    </section>
  )
}

export default function Home() {
  return (
    <div id="top">
      <Header />
      <main>
        <Hero />
        <ProductVideo />
        <WorkspaceDemo />
        <Features />
        <Toolbox />
        <Questions />
        <section className="download" id="download" aria-labelledby="download-title">
          <img className="landscape" src={assetPath('/night-lake.webp')} width="2172" height="724" alt="" loading="lazy" />
          <div className="container">
            <h2 id="download-title">下载 {PRODUCT_NAME}<i aria-hidden="true" /></h2>
            <p>适用于 Windows x64 和 macOS Apple Silicon</p>
            <DesktopDownloads />
            <div className="download-info">
              <a href="#portable">便携版说明</a>
              <a href="#macos">Mac 安装与升级</a>
              <Guide href={RELEASES_URL}>全部版本</Guide>
            </div>
          </div>
        </section>
      </main>
      <footer className="container">
        <span>© 2026 {PRODUCT_NAME}</span>
        <div>
          <a href={LINUX_AGENT_DOWNLOAD_URL} download>Linux 设备工具 · x86_64 <Icon name="download" size={14} /></a>
          <a href={LINUX_AGENT_CHECKSUM_URL} download>SHA-256</a>
          <a href="#web2term">连接指南</a>
        </div>
        <Guide href={REPOSITORY_URL}>GitHub</Guide>
      </footer>
    </div>
  )
}
