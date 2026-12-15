import type { ComputerUseCapability, ComputerUsePreferences } from './computer-use'
import { normalizeComputerResultDelay } from './computer-progress'

export type ConversationToolId = 'files' | 'background' | 'scheduled' | 'mail' | 'computer'
/** Only these capabilities belong in the persistent tool prompt/settings view. */
export const AUTOMATIC_CONVERSATION_TOOLS: readonly ConversationToolId[] = ['files', 'background', 'scheduled', 'mail']

export interface ConversationToolPreferences extends ComputerUsePreferences {
  fileReadingEnabled: boolean
  backgroundTasksEnabled: boolean
  scheduledTasksEnabled: boolean
  mailNotificationsEnabled: boolean
}

export const DEFAULT_CONVERSATION_TOOLS: Readonly<ConversationToolPreferences> = Object.freeze({
  fileReadingEnabled: true,
  backgroundTasksEnabled: true,
  scheduledTasksEnabled: true,
  mailNotificationsEnabled: true,
  computerUseEnabled: true,
  desktopControlEnabled: true,
  desktopPointClickEnabled: true,
  computerResultDelaySeconds: 0
})

export interface ConversationToolsOwner {
  sessionId: string
  platformId: string
  conversationId: string | null
  accountId?: string
  claudeAccountId?: string
}

export interface ConversationToolEntry {
  id: ConversationToolId
  name: string
  enabled: boolean
  available: boolean
  message: string
  /** Capability summary. files/background/scheduled/mail are in the automatic catalog;
   * computer is selected from the focus composer. */
  summary: string
  prompt: string
}

export interface ConversationToolsState {
  owner: ConversationToolsOwner
  preferences: ConversationToolPreferences
  tools: ConversationToolEntry[]
  computerUseCapability: ComputerUseCapability
}

export interface ConversationToolsUpdate extends ConversationToolsOwner {
  patch: Partial<Pick<ConversationToolPreferences, 'fileReadingEnabled' | 'backgroundTasksEnabled' | 'scheduledTasksEnabled' | 'mailNotificationsEnabled' | 'computerUseEnabled' | 'computerResultDelaySeconds'>>
}

export function normalizeConversationTools(value: unknown): ConversationToolPreferences {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<ConversationToolPreferences> : {}
  const on = input.computerUseEnabled !== false
  return {
    fileReadingEnabled: input.fileReadingEnabled !== false,
    backgroundTasksEnabled: input.backgroundTasksEnabled !== false,
    scheduledTasksEnabled: input.scheduledTasksEnabled !== false,
    mailNotificationsEnabled: input.mailNotificationsEnabled !== false,
    computerUseEnabled: on,
    desktopControlEnabled: on,
    desktopPointClickEnabled: on,
    computerResultDelaySeconds: normalizeComputerResultDelay(input.computerResultDelaySeconds ?? 0)
  }
}

export function sameConversationToolsOwner(a: ConversationToolsOwner, b: ConversationToolsOwner): boolean {
  return a.sessionId === b.sessionId && a.platformId === b.platformId && a.conversationId === b.conversationId &&
    (a.accountId ?? a.claudeAccountId) === (b.accountId ?? b.claudeAccountId)
}
