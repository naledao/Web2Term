import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

const PORTABLE = 'portable:'

export function isPortableDirectoryReference(value: string): boolean {
  return value.startsWith(PORTABLE)
}

function portableChild(reference: string): string | null {
  if (!isPortableDirectoryReference(reference)) return null
  const child = reference.slice(PORTABLE.length)
  return child && child.split('/').some(part => !part || part === '.' || part === '..' || /[:\\]/.test(part)) ? null : child
}

function within(root: string, path: string): string | null {
  const child = relative(root, path)
  return child === '..' || child.startsWith('..' + sep) || isAbsolute(child) ? null : child
}

export function realDirectory(path: string): string | null {
  if (!path || !isAbsolute(path)) return null
  try {
    const real = realpathSync.native(path)
    return statSync(real).isDirectory() ? real : null
  } catch { return null }
}

export function portableDirectoryReference(root: string, path: string): string {
  if (!path) return ''
  const real = realDirectory(path)
  return real ? portablePathReference(root, real) : path
}

export function portablePathReference(root: string, path: string): string {
  const child = within(root, path)
  return child === null ? path : PORTABLE + child.split(sep).join('/')
}

export function resolvePortableFile(root: string, reference: string): string | null {
  const child = portableChild(reference)
  if (!child) return null
  try {
    const real = realpathSync.native(join(root, child))
    return within(root, real) !== null ? real : null
  } catch { return null }
}

/** External paths require a value supplied by this host, even if the old absolute path exists. */
export function resolvePortableDirectory(root: string, reference: string, mapping: string | null = null): string | null {
  if (mapping === '') return ''
  if (mapping !== null) return isPortableDirectoryReference(mapping) ? resolvePortableDirectory(root, mapping) : realDirectory(mapping)
  if (!reference) return ''
  const child = portableChild(reference)
  if (child === null) return null
  const real = realDirectory(join(root, child))
  return real && within(root, real) !== null ? real : null
}

export function rebaseProjectDirectory(projectReference: string, sessionReference: string, mappedProject: string): string | null {
  const mapped = realDirectory(mappedProject)
  if (!mapped) return null
  const projectChild = portableChild(projectReference)
  const sessionChild = portableChild(sessionReference)
  const child = projectChild !== null && sessionChild !== null
    ? within(join(mapped, projectChild), join(mapped, sessionChild))
    : isAbsolute(projectReference) && isAbsolute(sessionReference) ? within(projectReference, sessionReference) : null
  const real = child === null ? null : realDirectory(join(mapped, child))
  return real && within(mapped, real) !== null ? real : null
}
