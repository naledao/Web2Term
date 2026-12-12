export const layouts = ['split', 'focus', 'review', 'dual'] as const
export type WorkspaceLayout = typeof layouts[number]

// Split keeps the keys used by the previous Windows workspace.
export function sessionLayoutKey(key: string, sessionId: string, layout: WorkspaceLayout = 'split'): string {
  return (layout === 'split' ? key : key + '.' + layout) + '.' + sessionId
}

export function readLayout(id: string, storage?: Pick<Storage, 'getItem'>): WorkspaceLayout {
  try {
    const stored = (storage ?? localStorage).getItem(sessionLayoutKey('layout.workspace', id))
    return layouts.find(value => value === stored) ?? 'split'
  } catch { return 'split' }
}
