import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { openPortableWorkspace } from './portable-workspace'
import type { PortableWorkspace } from './portable-workspace'

// Keep the installed application identity stable so upgrades, shortcuts and
// Windows notifications still belong to the same application.
export { APP_NAME, APP_ID, APP_DEVELOPMENT_NAME, APP_DEVELOPMENT_ID } from '../shared/app-identity'
import { APP_NAME, APP_DEVELOPMENT_NAME } from '../shared/app-identity'

const LEGACY_PRODUCT_NAME = 'GPT Web to Codex Terminal'
const LEGACY_PACKAGE_NAME = 'gpt-web-to-codex-terminal'

let portable: PortableWorkspace | undefined

export function portableWorkspace(): PortableWorkspace | undefined { return portable }

export function workspacePath(): string { return portable?.workspace ?? app.getPath('userData') }

export function installedWorkspacePath(): string {
  const appData = app.getPath('appData')
  const legacyNames = app.isPackaged
    ? [LEGACY_PRODUCT_NAME, LEGACY_PACKAGE_NAME]
    : [LEGACY_PACKAGE_NAME, LEGACY_PRODUCT_NAME]
  const candidates = [APP_NAME, ...legacyNames].map(name => join(appData, name))

  // Electron can create an empty directory under the new name before we run.
  // Prefer an existing database over an empty directory to retain conversations,
  // settings and the cookies/encryption state stored alongside them. Reuse the
  // directory in place instead of copying or moving a potentially open profile.
  return candidates.find(path => existsSync(join(path, 'conversations.db')))
    ?? candidates.find(path => existsSync(path))
    ?? candidates[0]
}

/** Run before logging, single-instance locking or creating any Electron session. */
export function configureAppIdentity(): void {
  if (app.isPackaged && process.platform === 'win32') {
    const metadata = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'))
    if (metadata.web2termDistribution === 'portable') {
      if (metadata.web2termPortableLayout !== undefined && metadata.web2termPortableLayout !== 1) {
        throw new Error('此程序使用较新的便携版目录格式，请从对应版本的启动器打开。')
      }
      portable = openPortableWorkspace(process.execPath, undefined, metadata.web2termPortableLayout === 1 ? app.getVersion() : undefined)
    }
  }
  const userData = portable?.profile ?? installedWorkspacePath()
  mkdirSync(userData, { recursive: true })
  // Keep the runtime name distinct in development. Windows notification branding
  // is registered separately: native Electron reads its executable's ProductName.
  app.setName(portable ? `${APP_NAME} Portable` : app.isPackaged ? APP_NAME : APP_DEVELOPMENT_NAME)
  app.setPath('userData', userData)
  app.setPath('sessionData', userData)
}
