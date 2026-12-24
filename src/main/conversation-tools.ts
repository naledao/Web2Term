import { normalizeConversationTools } from '../shared/conversation-tools'
import type { ConversationToolPreferences, ConversationToolsUpdate } from '../shared/conversation-tools'
import { DEFAULT_PLATFORM_ACCOUNT_ID, supportsPlatformAccounts } from '../shared/platform-accounts'
import type { AccountPlatformId } from '../shared/platform-accounts'
import { parseComputerUsePreferencesPatch } from './computer-use-settings'
import { parseInjectionLedger } from '../shared/prompt-injection'
import type { InjectionLedger } from '../shared/prompt-injection'

interface SettingsStore {
  getSetting(key: string): string | null
  setSetting(key: string, value: string): void
  setSettings(values: Record<string, string>): void
}

/** Conversation choices outlive a window or workspace; a new chat has its own temporary draft. */
export class ConversationTools {
  /** An unsaved chat's ledger stays in memory: a stale draft must never claim a fresh chat has the prompt. */
  private readonly draftLedgers = new Map<string, InjectionLedger>()
  private readonly accountScopes = new Map<AccountPlatformId, string>()

  constructor(private readonly sessionId: string, private readonly store: SettingsStore) {}

  get claudeAccountId(): string | undefined { return this.accountScopes.get('claude') }
  set claudeAccountId(accountId: string | undefined) { this.setAccountScope('claude', accountId) }

  setAccountScope(platformId: AccountPlatformId, accountId?: string): void {
    if (accountId) this.accountScopes.set(platformId, accountId)
    else this.accountScopes.delete(platformId)
  }

  private key(platformId: string, conversationId: string | null): string {
    const scope = conversationId === null ? ['draft', this.sessionId, platformId] : ['conversation', platformId, conversationId]
    const accountId = conversationId === null && supportsPlatformAccounts(platformId)
      ? this.accountScopes.get(platformId) : undefined
    if (accountId) scope.push(accountId)
    return 'conversationTools:' + JSON.stringify(scope)
  }

  read(platformId: string, conversationId: string | null): ConversationToolPreferences {
    const raw = this.store.getSetting(this.key(platformId, conversationId))
    try { return normalizeConversationTools(raw ? JSON.parse(raw) : undefined) }
    catch { return normalizeConversationTools(undefined) }
  }

  hasInjectedPrompt(platformId: string, conversationId: string | null): boolean {
    return this.store.getSetting(this.key(platformId, conversationId) + ':promptInjected') === '1'
  }

  /** Confirmed sends preserve evidence of the complete system/tool prefix in this conversation. */
  markPromptInjected(platformId: string, conversationId: string | null): void {
    if (!this.hasInjectedPrompt(platformId, conversationId)) this.store.setSetting(this.key(platformId, conversationId) + ':promptInjected', '1')
  }

  injectionLedger(platformId: string, conversationId: string | null): InjectionLedger | null {
    if (conversationId === null) return this.draftLedgers.get(this.key(platformId, null)) ?? null
    return parseInjectionLedger(this.store.getSetting(this.key(platformId, conversationId) + ':promptLedger'))
  }

  /** null forgets what the conversation was given, so its next task start sends the full prompt. */
  setInjectionLedger(platformId: string, conversationId: string | null, ledger: InjectionLedger | null): void {
    if (conversationId === null) {
      const draft = this.key(platformId, null)
      if (ledger) this.draftLedgers.set(draft, ledger)
      else this.draftLedgers.delete(draft)
      return
    }
    this.store.setSetting(this.key(platformId, conversationId) + ':promptLedger', ledger ? JSON.stringify(ledger) : '')
  }

  update(platformId: string, conversationId: string | null, value: unknown): ConversationToolPreferences {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('工具设置格式无效。')
    const input = value as ConversationToolsUpdate['patch']
    const patch = parseComputerUsePreferencesPatch(input)
    for (const key of ['fileReadingEnabled', 'backgroundTasksEnabled', 'scheduledTasksEnabled', 'mailNotificationsEnabled'] as const) {
      if (!Object.hasOwn(input, key)) continue
      if (typeof input[key] !== 'boolean') throw new Error(`${key} 必须为布尔值。`)
    }
    const preferences = normalizeConversationTools({ ...this.read(platformId, conversationId), ...patch,
      ...(input.fileReadingEnabled !== undefined ? { fileReadingEnabled: input.fileReadingEnabled } : {}),
      ...(input.backgroundTasksEnabled !== undefined ? { backgroundTasksEnabled: input.backgroundTasksEnabled } : {}),
      ...(input.scheduledTasksEnabled !== undefined ? { scheduledTasksEnabled: input.scheduledTasksEnabled } : {}),
      ...(input.mailNotificationsEnabled !== undefined ? { mailNotificationsEnabled: input.mailNotificationsEnabled } : {}) })
    this.store.setSetting(this.key(platformId, conversationId), JSON.stringify(preferences))
    return preferences
  }

  clearPlatformAccountDraft(platformId: AccountPlatformId, accountId: string): void {
    const scope = accountId === DEFAULT_PLATFORM_ACCOUNT_ID
      ? ['draft', this.sessionId, platformId]
      : ['draft', this.sessionId, platformId, accountId]
    const draftKey = 'conversationTools:' + JSON.stringify(scope)
    this.draftLedgers.delete(draftKey)
    this.store.setSettings({ [draftKey]: '', [draftKey + ':submitted']: '', [draftKey + ':promptInjected']: '' })
  }

  clearClaudeAccountDraft(accountId: string): void {
    this.clearPlatformAccountDraft('claude', accountId)
  }

  /** Only a confirmed first human send may carry an unsaved chat's choices into its new id. */
  submitted(platformId: string): void {
    const key = this.key(platformId, null)
    if (this.store.getSetting(key)) this.store.setSetting(key + ':submitted', '1')
  }

  bind(platformId: string, previousId: string | null, conversationId: string | null): void {
    // Leaving for a new chat, or the draft becoming a conversation: either way the draft ledger is spent.
    const draft = this.key(platformId, null)
    const draftLedger = this.draftLedgers.get(draft)
    this.draftLedgers.delete(draft)
    if (previousId === null && conversationId !== null && draftLedger) this.setInjectionLedger(platformId, conversationId, draftLedger)
    if (previousId !== null || conversationId === null) return
    const draftKey = this.key(platformId, null), raw = this.store.getSetting(draftKey)
    const promptInjected = this.hasInjectedPrompt(platformId, null)
    if (!raw && !promptInjected) return
    const target = this.key(platformId, conversationId)
    const carry = this.store.getSetting(draftKey + ':submitted') === '1' && this.store.getSetting(target) === null
    this.store.setSettings({ ...(carry ? { [target]: JSON.stringify(this.read(platformId, null)) } : {}),
      ...(promptInjected ? { [target + ':promptInjected']: '1' } : {}),
      [draftKey]: '', [draftKey + ':submitted']: '', [draftKey + ':promptInjected']: '' })
  }
}
