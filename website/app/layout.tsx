import type { Metadata } from 'next'
import './globals.css'
import { assetPath, PRODUCT_NAME } from './site-config'

export const metadata: Metadata = {
  title: `${PRODUCT_NAME} — 把网页 AI 对话变成能干活的本地 Agent 助手`,
  description: '用现有的 ChatGPT、Claude、Gemini、DeepSeek 或 Google AI Studio 网页账号，让 AI 在你的项目里读代码、开发功能、修复问题、跑构建。支持本机和 SSH 远程执行，结果自动回到原对话，无需 API Key。适用于 Windows 和 macOS。',
  icons: {
    icon: assetPath('/brand-icon.png'),
    shortcut: assetPath('/brand-icon.png'),
    apple: assetPath('/brand-icon.png'),
  },
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  )
}
