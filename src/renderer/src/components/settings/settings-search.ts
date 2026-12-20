import { CHAT_PLATFORMS } from '@shared/platforms'
import { MAC_PALETTES, MAC_PALETTE_INFO } from '@shared/mac-appearance'
import type { SettingsSection } from './SettingsRow'

export interface SettingsSearchResult {
  section: SettingsSection
  target: string
  title: string
}

type Entry = [target: string, title: string, keywords: string]

const entries: Record<SettingsSection, Entry[]> = {
  general: [
    ['theme', '界面主题', '外观 色彩 深色 浅色 dark light'],
    ['theme-background', '主题背景', '背景 图片 原图 打开文件夹 文件夹 目录 历史 透明度'] ,
    ['avatar', '对话头像', '外观 图片 avatar'],
    ['default-platform', '默认平台', '新对话 模型'],
    ['default-view', '默认对话视图', '专注对话 原始页面 会话摘要'],
    ['startup', '对话网页加载方式', '启动 性能 按需加载 全部加载']
  ],
  account: [
    ['account', 'Web2Term 账号', '登录 邮箱 同步 退出'],
    ['server', '服务器', '后端 服务地址 自定义']
  ],
  archived: [
    ['archived-list', '已归档对话', '归档 恢复 取消归档 彻底删除 删除 历史 会话 对话']
  ],
  devices: [
    ['device-list', '我的设备', '在线 离线 已禁用 刷新 重命名 复制设备 ID 断开 占用'],
    ['local-terminal', '本机远程终端', 'Windows 设备'],
    ['linux', '添加 Linux 设备', 'agent 工具']
  ],
  proxy: [
    ...CHAT_PLATFORMS.map(({ id, label }): Entry => [`proxy-${id}`, `${label} 代理`, '模型网页 网络 直连']),
    ['proxy-softwareProxy', 'Web2Term 服务代理', '后端 软件 登录 同步'],
    ['proxy-sshProxy', 'SSH 连接代理', '远程 主机'],
    ['proxy-updateProxy', '更新下载代理', '版本 下载']
  ],
  loginImport: [
    ['import-platform', '模型平台', 'ChatGPT Gemini Google AI Studio 登录 导入'],
    ['cookie', '导入 Cookie', '网页登录 浏览器 登录凭据 会话 cookie']
  ],
  mail: [
    ['recipient', '收件邮箱', '邮件 任务通知 收件人'],
    ['smtp', '发件邮箱与 SMTP 授权码', '邮件 通知 QQ 测试连接']
  ],
  updates: [
    ['version', '检查更新', '当前版本 应用 下载'],
    ['portable-zip', 'Windows x64 便携版', '下载 绿色版 免安装 portable zip'],
    ['notes', '版本更新说明', 'release notes'],
    ['update-proxy', '更新下载代理入口', '下载 网络代理'],
    ['logs', '导出诊断日志', '日志 排查 zip']
  ]
}

export function searchSettings(query: string, sections: readonly { id: SettingsSection; label: string }[],
  canDownloadPortableZip = false, macAppearance = false): SettingsSearchResult[] {
  const terms = query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  return sections.flatMap(({ id, label }) => entries[id].flatMap(([target, title, keywords]) => {
    if (target === 'portable-zip' && !canDownloadPortableZip) return []
    const extra = macAppearance && target === 'theme' ? `跟随系统外观 主题背景 透明度 降低透明度 放大 字体 文字 ${MAC_PALETTES.map(id => MAC_PALETTE_INFO[id].name).join(' ')}` : ''
    const text = `${label} ${title} ${keywords} ${extra}`.toLowerCase()
    return terms.every(term => text.includes(term)) ? [{ section: id, target, title }] : []
  }))
}
