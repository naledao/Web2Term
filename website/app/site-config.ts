const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? ''

export const assetPath = (path: string): string => `${basePath}${path}`

export const PRODUCT_NAME = 'Web2Term'
export const REPOSITORY_URL = 'https://github.com/naledao/Web2Term'
export const RELEASES_URL = `${REPOSITORY_URL}/releases`
export const LATEST_RELEASE_URL = `${RELEASES_URL}/latest`
export const WINDOWS_DOWNLOAD_URL = `${LATEST_RELEASE_URL}/download/Web2Term-Setup.exe`
export const PORTABLE_FILE = 'Web2Term-Portable-win-x64.zip'
export const PORTABLE_DOWNLOAD_URL = `${LATEST_RELEASE_URL}/download/${PORTABLE_FILE}`
export const MACOS_INSTALLATION_GUIDE_URL = `${REPOSITORY_URL}/blob/main/build/macos-installation.md`
export const LINUX_AGENT_DOWNLOAD_URL = `${LATEST_RELEASE_URL}/download/web2term-linux-amd64`
export const LINUX_AGENT_CHECKSUM_URL = `${LINUX_AGENT_DOWNLOAD_URL}.sha256`
export const WEB2TERM_GUIDE_URL = `${REPOSITORY_URL}/blob/main/docs/web2term-desktop-connection.md`
export const LINUX_AGENT_GUIDE_URL = `${REPOSITORY_URL}/blob/main/agents/linux/README.md`
export const WINDOWS_AGENT_GUIDE_URL = `${REPOSITORY_URL}/blob/main/docs/windows-agent.md`
export const USER_GUIDE_URL = `${REPOSITORY_URL}/blob/main/docs/guide.md`
export const COMPUTER_USE_GUIDE_URL = `${USER_GUIDE_URL}#computer-use`
export const SCHEDULED_TASKS_GUIDE_URL = `${REPOSITORY_URL}/blob/main/docs/scheduled-tasks.md`
export const CONVERSATION_COMPACTION_GUIDE_URL = `${REPOSITORY_URL}/blob/main/docs/conversation-compaction.md`
export const MAIL_NOTIFICATIONS_GUIDE_URL = `${REPOSITORY_URL}/blob/main/docs/qq-mail-settings.md`
export const HTML_PREVIEW_GUIDE_URL = `${REPOSITORY_URL}/blob/main/docs/focus-html-preview.md`
