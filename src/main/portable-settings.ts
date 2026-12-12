import { createHash } from 'node:crypto'
import type { SshHost } from '../shared/types'

const HOST_KEYS = new Set([
  'backendAuth', 'backendUrl', 'forceDefaultBackendUrl', 'localMachineId', 'web2termDesktopClientId',
  'web2termTargetAgent', 'windowsAgentEnabledFor', 'qqMail', 'qqMailRecipient',
  'softwareProxy', 'sshProxy', 'updateProxy', 'embedProxy', 'executionMode',
  'workspaceOpenSshDialog', 'loadAllSessionPagesOnStartup'
])

const HOST_PREFIXES = ['windowsAgentIdentity:', 'qqMailDelivery:', 'embedProxy:', 'credential:', 'portableHost:', 'ssh.hostKey.']

export function isPortableHostSetting(key: string): boolean {
  return HOST_KEYS.has(key) || HOST_PREFIXES.some(prefix => key.startsWith(prefix))
}

export function isPortableProxySetting(key: string): boolean {
  return key === 'softwareProxy' || key === 'sshProxy' || key === 'updateProxy' || key === 'embedProxy'
    || key.startsWith('embedProxy:') || key.startsWith('credential:ssh-proxy:')
}

export function portableSshEndpointKey(id: string, endpoint: Pick<SshHost, 'host' | 'port' | 'username'>): string {
  return portableCredentialTargetKey(id, endpoint.host, endpoint.port, endpoint.username)
}

export function portableCredentialTargetKey(...parts: Array<string | number | boolean>): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export const PORTABLE_CONNECTION_CREDENTIAL_PREFIXES = {
  ssh: ['credential:ssh:', 'credential:ssh-proxy:'],
  mysql: ['credential:mysql:'],
  redis: ['credential:redis:'],
  nacos: ['credential:nacos-url:']
} as const

export type PortableConnectionKind = keyof typeof PORTABLE_CONNECTION_CREDENTIAL_PREFIXES

export function portableNacosPublicUrl(value: string): string {
  if (!value) return ''
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) return ''
    url.username = ''
    url.password = ''
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:access[_-]?token|token|auth|username|password|secret)$/i.test(key)) url.searchParams.delete(key)
    }
    if (/(?:token|auth|password|secret)=/i.test(url.hash)) url.hash = ''
    return url.toString()
  } catch { return '' }
}
