import { validFocusToolSkills } from './focus-skills'
import { platformById } from './platforms'

export const FOCUS_DRAFT_PREFIX = 'focus-chat.draft.'
export const FOCUS_SKILLS_PREFIX = 'focus-chat.skills.'

export interface FocusDraftSnapshot {
  entries: Array<[string, string]>
  sessionIds: string[]
}

export function focusDraftSessionId(key: unknown): string | null {
  if (typeof key !== 'string' || key.length > 1400) return null
  const prefix = key.startsWith(FOCUS_DRAFT_PREFIX) ? FOCUS_DRAFT_PREFIX
    : key.startsWith(FOCUS_SKILLS_PREFIX) ? FOCUS_SKILLS_PREFIX : null
  if (!prefix) return null
  try {
    const owner: unknown = JSON.parse(key.slice(prefix.length))
    if (!Array.isArray(owner) || (owner.length !== 3 && owner.length !== 4) ||
        typeof owner[0] !== 'string' || !owner[0] ||
        typeof owner[1] !== 'string' || !platformById(owner[1]) ||
        (owner[2] !== null && typeof owner[2] !== 'string') ||
        (owner.length === 4 && typeof owner[3] !== 'string')) return null
    return owner[0]
  } catch { return null }
}

export function validFocusDraftEntry(key: unknown, value: unknown): key is string {
  if (typeof key !== 'string' || !focusDraftSessionId(key) || typeof value !== 'string' || value.length > 20000) return false
  try {
    return key.startsWith(FOCUS_DRAFT_PREFIX) || validFocusToolSkills(JSON.parse(value))
  } catch { return false }
}
