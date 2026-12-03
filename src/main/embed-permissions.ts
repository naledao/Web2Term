import { session } from 'electron'
import type { WebContents } from 'electron'
import type { ChatPlatform } from '../shared/platforms'

const blockedPartitions = new Set<string>()
const readOnlyPages = new WeakSet<WebContents>()

export function blockGeminiReadOnlyPagePermissions(contents: WebContents): void {
  readOnlyPages.add(contents)
}

/** Install notification rules before the platform's pages or service workers start. */
export function blockPlatformWebNotifications({ id, partition }: Pick<ChatPlatform, 'id' | 'partition'>): void {
  if (id !== 'gemini' && id !== 'aistudio') return
  if (blockedPartitions.has(partition)) return
  blockedPartitions.add(partition)
  const platformSession = session.fromPartition(partition)
  // Notification checks can have no webContents (for example, a service worker).
  // Keep chat permissions apart from notifications, and deny them on quota pages.
  platformSession.setPermissionCheckHandler((contents, permission) => permission !== 'notifications' && (!contents || !readOnlyPages.has(contents)))
  platformSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(permission !== 'notifications' && !readOnlyPages.has(contents))
  })
}
