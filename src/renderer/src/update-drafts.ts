import { useLayoutEffect } from 'react'
import { noteDrafts } from './note-drafts'
import { hasAnyGroupComposerDraft } from './group-drafts'

const unsaved = new Set<symbol>()

export function useUpdateDraft(dirty: boolean): void {
  useLayoutEffect(() => {
    if (!dirty) return
    const id = Symbol()
    unsaved.add(id)
    return () => { unsaved.delete(id) }
  }, [dirty])
}

export function requestUpdateInstall(): Promise<void> {
  return window.api.installUpdate(unsaved.size > 0 || noteDrafts.size > 0 || hasAnyGroupComposerDraft())
}
