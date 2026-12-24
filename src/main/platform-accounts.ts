import { randomUUID } from 'node:crypto'
import { session } from 'electron'
import {
  ACCOUNT_PLATFORMS,
  canRemovePlatformAccount,
  DEFAULT_PLATFORM_ACCOUNT,
  DEFAULT_PLATFORM_ACCOUNT_ID,
  fallbackPlatformAccountId,
  isPlatformAccountId
} from '../shared/platform-accounts'
import type { AccountPlatformId, PlatformAccount } from '../shared/platform-accounts'
import { selectionQuestionConversation } from '../shared/deepseek-question'
import { AISTUDIO_PLATFORM, CHATGPT_PLATFORM, CLAUDE_PLATFORM, DEEPSEEK_PLATFORM, GEMINI_PLATFORM } from '../shared/platforms'
import type { ChatPlatform } from '../shared/platforms'
import { isChatgptDotUrl } from '../shared/types'
import type { EmbedState } from '../shared/types'

interface SettingsStore {
  getSetting(key: string): string | null
  setSetting(key: string, value: string): void
}

interface SqliteAccountStore {
  listPlatformAccountRecords(platformId: AccountPlatformId): PlatformAccount[]
  savePlatformAccountRecord(platformId: AccountPlatformId, account: PlatformAccount): void
  removePlatformAccountRecord(platformId: AccountPlatformId, accountId: string): PlatformAccount[]
  setPlatformAccountQuotaRecord(platformId: AccountPlatformId, accountId: string, hasQuota: boolean): PlatformAccount[]
}

export type PlatformAccountStore = SettingsStore & Partial<SqliteAccountStore>
export type PlatformAccountReadStore = Pick<SettingsStore, 'getSetting'> & Partial<Pick<SqliteAccountStore, 'listPlatformAccountRecords'>>

const PLATFORM_CONFIG: Readonly<Record<AccountPlatformId, {
  platform: ChatPlatform
  settingsKey: string
  partitionPrefix: string
  label: string
}>> = {
  claude: { platform: CLAUDE_PLATFORM, settingsKey: 'claudeAccounts', partitionPrefix: 'persist:claude-', label: ACCOUNT_PLATFORMS.claude.label },
  gemini: { platform: GEMINI_PLATFORM, settingsKey: 'geminiAccounts', partitionPrefix: 'persist:gemini-', label: ACCOUNT_PLATFORMS.gemini.label },
  deepseek: { platform: DEEPSEEK_PLATFORM, settingsKey: 'deepseekAccounts', partitionPrefix: 'persist:deepseek-', label: ACCOUNT_PLATFORMS.deepseek.label },
  chatgpt: { platform: CHATGPT_PLATFORM, settingsKey: 'chatgptAccounts', partitionPrefix: 'persist:chatgpt-', label: ACCOUNT_PLATFORMS.chatgpt.label },
  aistudio: { platform: AISTUDIO_PLATFORM, settingsKey: 'aistudioAccounts', partitionPrefix: 'persist:aistudio-', label: ACCOUNT_PLATFORMS.aistudio.label }
}

const defaultQuotaSettingKey = (settingsKey: string): string => `${settingsKey}DefaultQuota`
const defaultRemovedSettingKey = (settingsKey: string): string => `${settingsKey}DefaultRemoved`
const cleanupSettingKey = (platformId: AccountPlatformId, accountId: string): string =>
  `cleanup.platformAccount.${platformId}.${accountId}`
const defaultAccountEntry = (store: PlatformAccountReadStore, platformId: AccountPlatformId, settingsKey: string): PlatformAccount => {
  const defaultHasQuota = store.getSetting(defaultQuotaSettingKey(settingsKey)) !== '0'
  const cleanupPending = store.getSetting(cleanupSettingKey(platformId, DEFAULT_PLATFORM_ACCOUNT_ID)) === '1'
  return {
    ...DEFAULT_PLATFORM_ACCOUNT,
    hasQuota: defaultHasQuota,
    ...(cleanupPending && { cleanupPending: true })
  }
}
const customAccountsOnly = (accounts: readonly PlatformAccount[]): PlatformAccount[] =>
  accounts
    .filter(account => account.id !== DEFAULT_PLATFORM_ACCOUNT_ID)
    .map(({ cleanupPending: _cleanupPending, ...account }) => account)

export function listPlatformAccounts(store: PlatformAccountReadStore, platformId: AccountPlatformId): PlatformAccount[] {
  if (typeof store.listPlatformAccountRecords === 'function') {
    return store.listPlatformAccountRecords(platformId)
  }
  const { settingsKey } = PLATFORM_CONFIG[platformId]
  const accounts = new Map<string, PlatformAccount>()
  if (store.getSetting(defaultRemovedSettingKey(settingsKey)) !== '1') {
    accounts.set(DEFAULT_PLATFORM_ACCOUNT_ID, defaultAccountEntry(store, platformId, settingsKey))
  }
  try {
    const saved: unknown = JSON.parse(store.getSetting(settingsKey) ?? '[]')
    if (Array.isArray(saved)) for (const item of saved) {
      if (isPlatformAccountId(item?.id) && item.id !== DEFAULT_PLATFORM_ACCOUNT_ID && !accounts.has(item.id) &&
          typeof item.label === 'string' && item.label.trim() && item.label.length <= 40) {
        const cleanupPending = store.getSetting(cleanupSettingKey(platformId, item.id)) === '1'
        accounts.set(item.id, {
          id: item.id,
          label: item.label,
          hasQuota: item.hasQuota !== false,
          ...(cleanupPending && { cleanupPending: true })
        })
      }
    }
  } catch { /* Fall back to the default login below if no custom account remains. */ }
  if (accounts.size === 0) {
    accounts.set(DEFAULT_PLATFORM_ACCOUNT_ID, defaultAccountEntry(store, platformId, settingsKey))
  }
  return [...accounts.values()]
}

export function newPlatformAccount(label: unknown): PlatformAccount {
  if (typeof label !== 'string' || !label.trim() || label.trim().length > 40) {
    throw new Error('请输入 1 到 40 个字符的账号备注。')
  }
  return { id: randomUUID(), label: label.trim(), hasQuota: true }
}

export function savePlatformAccount(store: PlatformAccountStore, platformId: AccountPlatformId, account: PlatformAccount): void {
  if (typeof store.savePlatformAccountRecord === 'function') {
    store.savePlatformAccountRecord(platformId, account)
    return
  }
  const { settingsKey } = PLATFORM_CONFIG[platformId]
  if (account.id === DEFAULT_PLATFORM_ACCOUNT_ID) {
    store.setSetting(defaultRemovedSettingKey(settingsKey), '')
    store.setSetting(defaultQuotaSettingKey(settingsKey), account.hasQuota === false ? '0' : '1')
    return
  }
  const customs = customAccountsOnly(listPlatformAccounts(store, platformId)).filter(item => item.id !== account.id)
  store.setSetting(settingsKey, JSON.stringify([...customs, { id: account.id, label: account.label, hasQuota: account.hasQuota !== false }]))
}

export function removePlatformAccount(
  store: PlatformAccountStore,
  platformId: AccountPlatformId,
  accountId: unknown
): PlatformAccount[] {
  const { settingsKey, label } = PLATFORM_CONFIG[platformId]
  if (!isPlatformAccountId(accountId)) throw new Error(`${label} 账号不可用。`)
  if (typeof store.removePlatformAccountRecord === 'function') {
    return store.removePlatformAccountRecord(platformId, accountId)
  }
  const accounts = listPlatformAccounts(store, platformId)
  if (!accounts.some(account => account.id === accountId)) throw new Error(`${label} 账号不可用。`)
  if (!canRemovePlatformAccount(accounts, accountId)) {
    throw new Error('至少保留一个可用账号，请先添加其他账号后再删除。')
  }
  const remaining = accounts.filter(account => account.id !== accountId)
  if (accountId === DEFAULT_PLATFORM_ACCOUNT_ID) {
    store.setSetting(defaultRemovedSettingKey(settingsKey), '1')
    store.setSetting(defaultQuotaSettingKey(settingsKey), '')
  } else {
    store.setSetting(settingsKey, JSON.stringify(customAccountsOnly(remaining)))
  }
  store.setSetting(cleanupSettingKey(platformId, accountId), '')
  return remaining
}

export function setPlatformAccountQuota(
  store: PlatformAccountStore,
  platformId: AccountPlatformId,
  accountId: unknown,
  hasQuota: boolean
): PlatformAccount[] {
  const { settingsKey, label } = PLATFORM_CONFIG[platformId]
  if (!isPlatformAccountId(accountId)) throw new Error(`${label} 账号不可用。`)
  if (typeof store.setPlatformAccountQuotaRecord === 'function') {
    return store.setPlatformAccountQuotaRecord(platformId, accountId, hasQuota)
  }
  const accounts = listPlatformAccounts(store, platformId)
  if (!accounts.some(account => account.id === accountId)) throw new Error(`${label} 账号不可用。`)
  if (accountId === DEFAULT_PLATFORM_ACCOUNT_ID) {
    store.setSetting(defaultQuotaSettingKey(settingsKey), hasQuota ? '1' : '0')
    return listPlatformAccounts(store, platformId)
  }
  const updated = customAccountsOnly(accounts).map(account =>
    account.id === accountId ? { ...account, hasQuota } : account
  )
  store.setSetting(settingsKey, JSON.stringify(updated))
  return listPlatformAccounts(store, platformId)
}

export function platformForAccount(platformId: AccountPlatformId, accountId: string): ChatPlatform {
  const config = PLATFORM_CONFIG[platformId]
  return accountId === DEFAULT_PLATFORM_ACCOUNT_ID ? config.platform :
    { ...config.platform, partition: `${config.partitionPrefix}${accountId}` }
}

export async function clearPlatformAccountPartition(platformId: AccountPlatformId, accountId: string): Promise<void> {
  if (!isPlatformAccountId(accountId)) return
  const browserSession = session.fromPartition(platformForAccount(platformId, accountId).partition)
  await browserSession.closeAllConnections()
  const results = await Promise.allSettled([
    browserSession.clearStorageData(),
    browserSession.clearCache(),
    browserSession.clearAuthCache()
  ])
  browserSession.flushStorageData()
  const failed = results.find(result => result.status === 'rejected')
  if (failed) throw failed.reason
}

export async function applyChatPartitionProxy(partition: string, proxy: string): Promise<void> {
  const browserSession = session.fromPartition(partition)
  await browserSession.setProxy(proxy ? { proxyRules: proxy } : { mode: 'direct' })
  await browserSession.closeAllConnections()
}

export function platformConversationLocation(
  platformId: AccountPlatformId,
  url: string
): { url: string; conversationId: string | null } | null {
  const base = PLATFORM_CONFIG[platformId].platform
  const conversation = selectionQuestionConversation(platformId, url)
  try {
    const page = new URL(url)
    if (platformId === 'chatgpt' && isChatgptDotUrl(page.href)) {
      if (conversation || /^\/dots(?:\/home)?\/?$/.test(page.pathname)) return { url: page.href, conversationId: conversation?.id ?? null }
    }
    if (conversation) return { url: base.conversationUrl(conversation.id), conversationId: conversation.id }
    const home = new URL(base.homeUrl)
    if (page.origin === home.origin && (page.pathname === home.pathname ||
        (home.pathname !== '/' && page.pathname === home.pathname + '/'))) {
      return { url: home.href, conversationId: null }
    }
  } catch { /* Login redirects and malformed URLs are not saved chat locations. */ }
  return null
}

export function recoverPortableConversation(
  previous: { conversationId: string | null; restoringConversationId?: string; localOnlyConversationId?: string },
  page: Pick<EmbedState, 'conversationId' | 'isLoading' | 'botCheckSince'>,
  restorableUrl: boolean,
  userNavigation = false
): { restoringConversationId?: string; localOnlyConversationId?: string; rememberLocation: boolean } {
  if (page.conversationId) {
    if (previous.restoringConversationId && (page.isLoading || page.botCheckSince !== null)) {
      return { restoringConversationId: previous.restoringConversationId,
        localOnlyConversationId: previous.localOnlyConversationId, rememberLocation: false }
    }
    // A site may redirect from a settled document after its client-side login check.
    return { restoringConversationId: page.conversationId, rememberLocation: true }
  }
  if (userNavigation && restorableUrl && page.botCheckSince === null) return { rememberLocation: true }
  const pending = previous.restoringConversationId ?? (restorableUrl ? null : previous.conversationId)
  return pending ? { restoringConversationId: pending, localOnlyConversationId: pending, rememberLocation: false }
    : { localOnlyConversationId: previous.localOnlyConversationId, rememberLocation: true }
}

export function restorePlatformWorkspace(
  platformId: AccountPlatformId,
  raw: string | undefined,
  accounts: PlatformAccount[]
): { accountId: string; locations: Map<string, string> } {
  const locations = new Map<string, string>()
  let accountId = fallbackPlatformAccountId(accounts)
  try {
    const saved = JSON.parse(raw ?? '{}')
    for (const account of accounts) {
      if (!account.cleanupPending && saved.accountId === account.id) accountId = account.id
      const url = saved.locations?.[account.id]
      const location = typeof url === 'string' ? platformConversationLocation(platformId, url) : null
      if (location) locations.set(account.id, location.url)
    }
  } catch { /* An invalid location cannot provide a URL to any partition. */ }
  return { accountId, locations }
}
