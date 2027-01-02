import type { CommunityChatMember, CommunityChatMention, CommunityChatMessage } from '@shared/community-chat'

export const MENTION_ALL_LABEL = '所有人'
export const MENTION_ALL_TOKEN = `@${MENTION_ALL_LABEL}`
const DEFAULT_MAX_MENTIONS = 10
const MAX_TRIGGER_QUERY_LEN = 32
const URL_PATTERN = /(https?:\/\/[^\s<>"'`]+)/gi

const USER_ID_PREFIX = 'usr_'
const USER_ID_SHORT_MAX_LEN = USER_ID_PREFIX.length + 6

// Kept in sync with formatShortUserId in ./userId.ts (inlined so Node's strip-types
// test runner can execute this module directly without bundler extension resolution).
function shortMentionUserId(publicId: string): string {
  const trimmed = publicId.trim()
  if (!trimmed) return ''
  if (trimmed.length <= USER_ID_SHORT_MAX_LEN) return trimmed
  return trimmed.slice(0, USER_ID_SHORT_MAX_LEN)
}

export interface ActiveMentionTrigger {
  /** Inclusive index of `@` in the draft string. */
  start: number
  /** Caret index (exclusive end of the active query). */
  end: number
  query: string
}

export interface DraftMentionEntry {
  publicId: string
  token: string
}

export type MessageTextSegment =
  | { type: 'text'; text: string }
  | { type: 'link'; text: string }
  | { type: 'mention'; text: string; publicId: string | null; isAll: boolean; isSelf: boolean }

function isWordCharBeforeAt(ch: string): boolean {
  return /^[A-Za-z0-9_.-]$/.test(ch)
}

function isMentionContinuationChar(ch: string | undefined): boolean {
  return ch !== undefined && /^[A-Za-z0-9_\u4e00-\u9fff(]$/.test(ch)
}

/**
 * Finds an active `@query` right before `caret` for opening the mention picker.
 * Avoids triggering in the middle of email addresses like `foo@qq.com`.
 */
export function findActiveMentionTrigger(text: string, caret: number): ActiveMentionTrigger | null {
  if (!text || caret <= 0 || caret > text.length) return null
  const scanStart = Math.max(0, caret - MAX_TRIGGER_QUERY_LEN - 1)
  for (let i = caret - 1; i >= scanStart; i--) {
    const ch = text[i]
    if (/\s/.test(ch)) return null
    if (ch === '@') {
      if (i > 0 && isWordCharBeforeAt(text[i - 1])) return null
      const query = text.slice(i + 1, caret)
      return { start: i, end: caret, query }
    }
  }
  return null
}

/**
 * Builds the `@...` token to insert into the draft, disambiguating with the short
 * user ID when two different users in the same draft share a display nickname.
 */
export function buildDraftMentionToken(
  publicId: string,
  nickname: string,
  existing: readonly DraftMentionEntry[]
): string {
  const base = `@${nickname}`
  const existingForSame = existing.find(item => item.publicId === publicId)
  if (existingForSame) return existingForSame.token
  const collides = existing.some(item => item.token === base && item.publicId !== publicId)
  if (!collides) return base
  const shortId = shortMentionUserId(publicId)
  return shortId ? `${base}(${shortId})` : base
}

export function insertMentionIntoDraft(
  draft: string,
  replaceStart: number,
  replaceEnd: number,
  token: string
): { nextDraft: string; nextCaret: number } {
  const before = draft.slice(0, replaceStart)
  const after = draft.slice(replaceEnd)
  const needsLeadingSpace = before.length > 0 && isWordCharBeforeAt(before[before.length - 1])
  const needsTrailingSpace = after.length === 0 || !/^\s/.test(after)
  const inserted = `${needsLeadingSpace ? ' ' : ''}${token}${needsTrailingSpace ? ' ' : ''}`
  return {
    nextDraft: `${before}${inserted}${after}`,
    nextCaret: before.length + inserted.length
  }
}

export function hasMentionAllToken(text: string): boolean {
  if (!text) return false
  for (const part of text.split(URL_PATTERN)) {
    if (!part || /^https?:\/\//i.test(part)) continue
    let idx = part.indexOf(MENTION_ALL_TOKEN)
    while (idx !== -1) {
      const validBefore = idx === 0 || !isWordCharBeforeAt(part[idx - 1])
      const validAfter = !isMentionContinuationChar(part[idx + MENTION_ALL_TOKEN.length])
      if (validBefore && validAfter) return true
      idx = part.indexOf(MENTION_ALL_TOKEN, idx + 1)
    }
  }
  return false
}

export function extractDraftMentions(
  draft: string,
  tracked: readonly DraftMentionEntry[],
  allowMentionAll: boolean,
  maxMentions = DEFAULT_MAX_MENTIONS
): { mentionPublicIds: string[]; mentionAll: boolean } {
  const mentionPublicIds: string[] = []
  const seen = new Set<string>()
  const candidates = tracked
    .filter(entry => Boolean(entry.publicId && entry.token))
    .slice()
    .sort((a, b) => b.token.length - a.token.length)

  if (draft && candidates.length > 0) {
    for (const part of draft.split(URL_PATTERN)) {
      if (!part || /^https?:\/\//i.test(part)) continue
      let i = 0
      while (i < part.length && mentionPublicIds.length < maxMentions) {
        if (part[i] === '@' && (i === 0 || !isWordCharBeforeAt(part[i - 1]))) {
          let matched: DraftMentionEntry | null = null
          for (const entry of candidates) {
            if (
              part.startsWith(entry.token, i) &&
              !isMentionContinuationChar(part[i + entry.token.length])
            ) {
              matched = entry
              break
            }
          }
          if (matched) {
            if (!seen.has(matched.publicId)) {
              seen.add(matched.publicId)
              mentionPublicIds.push(matched.publicId)
            }
            i += matched.token.length
            continue
          }
        }
        i += 1
      }
      if (mentionPublicIds.length >= maxMentions) break
    }
  }
  return {
    mentionPublicIds,
    mentionAll: allowMentionAll && hasMentionAllToken(draft)
  }
}

export function matchesMentionAllQuery(query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return (
    MENTION_ALL_LABEL.includes(q) ||
    '全体'.includes(q) ||
    'all'.startsWith(q)
  )
}

export function mergeMentionCandidates(
  remoteMembers: readonly CommunityChatMember[],
  messages: readonly CommunityChatMessage[],
  query: string,
  currentUserPublicId: string | null | undefined,
  limit = 20
): CommunityChatMember[] {
  const byId = new Map<string, CommunityChatMember>()
  for (const member of remoteMembers) {
    if (!member.publicId || member.publicId === currentUserPublicId) continue
    byId.set(member.publicId, member)
  }
  // Fill in recent local speakers (newest first) so the picker works instantaneously
  // and degrades cleanly if connected to an older backend without /members.
  for (let i = messages.length - 1; i >= 0; i--) {
    const sender = messages[i].sender
    if (!sender.publicId || sender.publicId === currentUserPublicId) continue
    if (!byId.has(sender.publicId)) {
      byId.set(sender.publicId, {
        publicId: sender.publicId,
        nickname: sender.nickname,
        avatarUrl: sender.avatarUrl,
        role: sender.role,
        online: false
      })
    }
  }
  const needle = query.trim().toLowerCase()
  const filtered: CommunityChatMember[] = []
  for (const member of byId.values()) {
    if (
      needle &&
      !member.nickname.toLowerCase().includes(needle) &&
      !member.publicId.toLowerCase().includes(needle)
    ) {
      continue
    }
    filtered.push(member)
  }
  filtered.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1
    return 0
  })
  return filtered.slice(0, limit)
}

interface MentionTokenSpec {
  token: string
  publicId: string | null
  isAll: boolean
  isSelf: boolean
}

function buildMentionTokenSpecs(
  mentions: readonly CommunityChatMention[] | undefined,
  mentionAll: boolean | undefined,
  currentUserPublicId: string | null | undefined,
  senderPublicId?: string | null
): MentionTokenSpec[] {
  const specs: MentionTokenSpec[] = []
  const seen = new Set<string>()
  const push = (spec: MentionTokenSpec): void => {
    if (!spec.token || seen.has(spec.token)) return
    seen.add(spec.token)
    specs.push(spec)
  }
  if (mentionAll) {
    const allTargetsSelf = !currentUserPublicId || !senderPublicId || senderPublicId !== currentUserPublicId
    push({ token: MENTION_ALL_TOKEN, publicId: null, isAll: true, isSelf: allTargetsSelf })
  }
  for (const item of mentions ?? []) {
    if (!item.nickname) continue
    const isSelf = Boolean(currentUserPublicId && item.publicId === currentUserPublicId)
    const shortId = shortMentionUserId(item.publicId)
    if (shortId) {
      push({ token: `@${item.nickname}(${shortId})`, publicId: item.publicId, isAll: false, isSelf })
    }
    push({ token: `@${item.nickname}`, publicId: item.publicId, isAll: false, isSelf })
  }
  // Match longest tokens first (e.g. `@name(usr_123456)` before `@name`).
  specs.sort((a, b) => b.token.length - a.token.length)
  return specs
}

function segmentPlainChunk(chunk: string, specs: readonly MentionTokenSpec[]): MessageTextSegment[] {
  if (!chunk) return []
  if (specs.length === 0) return [{ type: 'text', text: chunk }]
  const out: MessageTextSegment[] = []
  let textStart = 0
  let i = 0
  while (i < chunk.length) {
    if (chunk[i] === '@' && (i === 0 || !isWordCharBeforeAt(chunk[i - 1]))) {
      let matched: MentionTokenSpec | null = null
      for (const spec of specs) {
        if (
          chunk.startsWith(spec.token, i) &&
          !isMentionContinuationChar(chunk[i + spec.token.length])
        ) {
          matched = spec
          break
        }
      }
      if (matched) {
        if (i > textStart) {
          out.push({ type: 'text', text: chunk.slice(textStart, i) })
        }
        out.push({
          type: 'mention',
          text: matched.token,
          publicId: matched.publicId,
          isAll: matched.isAll,
          isSelf: matched.isSelf
        })
        i += matched.token.length
        textStart = i
        continue
      }
    }
    i += 1
  }
  if (textStart < chunk.length) {
    out.push({ type: 'text', text: chunk.slice(textStart) })
  }
  return out
}

/**
 * Splits chat message text into plain text, clickable URLs, and structured `@` mention chips.
 * URLs are matched first so `@` segments inside links are never treated as mentions.
 */
export function segmentMessageContent(
  content: string,
  mentions: readonly CommunityChatMention[] | undefined,
  mentionAll: boolean | undefined,
  currentUserPublicId: string | null | undefined,
  senderPublicId?: string | null
): MessageTextSegment[] {
  if (!content) return []
  const specs = buildMentionTokenSpecs(mentions, mentionAll, currentUserPublicId, senderPublicId)
  const parts = content.split(URL_PATTERN)
  const out: MessageTextSegment[] = []
  for (const part of parts) {
    if (!part) continue
    if (/^https?:\/\//i.test(part)) {
      out.push({ type: 'link', text: part })
    } else {
      out.push(...segmentPlainChunk(part, specs))
    }
  }
  return out
}
