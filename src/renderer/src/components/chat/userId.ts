const USER_ID_PREFIX = 'usr_'
const USER_ID_SHORT_SUFFIX_LEN = 6
const USER_ID_SHORT_MAX_LEN = USER_ID_PREFIX.length + USER_ID_SHORT_SUFFIX_LEN

/**
 * Formats a backend publicId (e.g. `usr_9f8a7b6c...`) into a compact label
 * (`usr_9f8a7b`) suitable for inline display next to a chat nickname.
 */
export function formatShortUserId(publicId: string): string {
  const trimmed = publicId.trim()
  if (!trimmed) return ''
  if (trimmed.length <= USER_ID_SHORT_MAX_LEN) return trimmed
  if (trimmed.startsWith(USER_ID_PREFIX)) {
    return trimmed.slice(0, USER_ID_PREFIX.length + USER_ID_SHORT_SUFFIX_LEN)
  }
  return trimmed.slice(0, USER_ID_SHORT_MAX_LEN)
}
