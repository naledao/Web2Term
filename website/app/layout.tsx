import type { Metadata } from 'next'
import './globals.css'
import { assetPath, PRODUCT_NAME } from './site-config'

export const metadata: Metadata = {
  title: `${PRODUCT_NAME} — 让 AI 对话直达终端`,
  description: '使用 ChatGPT、Claude、Gemini、DeepSeek 或 Google AI Studio 的网页账号，在本机或远程终端运行命令。Web2Term 自动将结果送回对话，无需配置 API Key。支持 Windows 和 macOS。',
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
