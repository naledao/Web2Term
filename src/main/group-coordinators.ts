export interface LeasePermit {
  release(): void
}

interface Waiter {
  ownerId: string
  ownerLabel: string
  signal?: AbortSignal
  abortListener?: () => void
  onWaiting?: (reason: string) => void
  resolve(permit: LeasePermit): void
  reject(error: Error): void
}

interface ActiveLease {
  ownerId: string
  ownerLabel: string
  permit: LeasePermit
}

class KeyedFifoCoordinator {
  private readonly active = new Map<string, ActiveLease>()
  private readonly queues = new Map<string, Waiter[]>()
  private readonly listeners = new Set<() => void>()
  private readonly waitingMessage: (holderLabel: string) => string

  constructor(waitingMessage: (holderLabel: string) => string) {
    this.waitingMessage = waitingMessage
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  holder(key: string): { ownerId: string; ownerLabel: string } | null {
    const current = this.active.get(key)
    return current ? { ownerId: current.ownerId, ownerLabel: current.ownerLabel } : null
  }

  waitingCount(key: string): number {
    return this.queues.get(key)?.length ?? 0
  }

  acquire(options: {
    key: string
    ownerId: string
    ownerLabel: string
    signal?: AbortSignal
    onWaiting?: (reason: string) => void
  }): Promise<LeasePermit> {
    const { key, ownerId, ownerLabel, signal, onWaiting } = options
    if (!key) {
      let released = false
      return Promise.resolve({ release: () => { released = true; void released } })
    }
    if (signal?.aborted) {
      return Promise.reject(new Error('lease-cancelled'))
    }
    const current = this.active.get(key)
    if (!current) {
      return Promise.resolve(this.grant(key, ownerId, ownerLabel))
    }
    return new Promise<LeasePermit>((resolve, reject) => {
      const waiter: Waiter = { ownerId, ownerLabel, signal, onWaiting, resolve, reject }
      if (signal) {
        const onAbort = (): void => {
          this.removeWaiter(key, waiter)
          reject(new Error('lease-cancelled'))
          this.emit()
        }
        waiter.abortListener = onAbort
        signal.addEventListener('abort', onAbort, { once: true })
      }
      const list = this.queues.get(key) ?? []
      list.push(waiter)
      this.queues.set(key, list)
      try { onWaiting?.(this.waitingMessage(current.ownerLabel)) } catch { /* UI notification only. */ }
      this.emit()
    })
  }

  releaseOwner(ownerId: string): void {
    for (const [key, list] of [...this.queues.entries()]) {
      const kept: Waiter[] = []
      for (const waiter of list) {
        if (waiter.ownerId === ownerId) {
          this.detach(waiter)
          waiter.reject(new Error('lease-cancelled'))
        } else {
          kept.push(waiter)
        }
      }
      if (kept.length) this.queues.set(key, kept)
      else this.queues.delete(key)
    }
    this.emit()
  }

  private grant(key: string, ownerId: string, ownerLabel: string): LeasePermit {
    let released = false
    const permit: LeasePermit = {
      release: () => {
        if (released) return
        released = true
        if (this.active.get(key)?.permit !== permit) return
        this.active.delete(key)
        this.pump(key)
        this.emit()
      }
    }
    this.active.set(key, { ownerId, ownerLabel, permit })
    this.emit()
    return permit
  }

  private pump(key: string): void {
    const list = this.queues.get(key)
    while (list && list.length > 0) {
      const next = list.shift()!
      this.detach(next)
      if (next.signal?.aborted) {
        next.reject(new Error('lease-cancelled'))
        continue
      }
      if (!list.length) this.queues.delete(key)
      next.resolve(this.grant(key, next.ownerId, next.ownerLabel))
      return
    }
    this.queues.delete(key)
  }

  private removeWaiter(key: string, target: Waiter): void {
    const list = this.queues.get(key)
    if (!list) return
    const index = list.indexOf(target)
    if (index >= 0) {
      list.splice(index, 1)
      this.detach(target)
    }
    if (!list.length) this.queues.delete(key)
  }

  private detach(waiter: Waiter): void {
    if (waiter.signal && waiter.abortListener) {
      waiter.signal.removeEventListener('abort', waiter.abortListener)
      waiter.abortListener = undefined
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try { listener() } catch { /* Observer error must not break coordination. */ }
    }
  }
}

/** Serializes concurrent AI sends across sessions that share the same `(platformId, accountId)`. */
export class AccountSendCoordinator {
  private readonly inner = new KeyedFifoCoordinator(holder => `等待同账号「${holder}」发送完成…`)

  onChanged(listener: () => void): () => void { return this.inner.onChanged(listener) }
  holder(accountKey: string) { return this.inner.holder(accountKey) }
  waitingCount(accountKey: string) { return this.inner.waitingCount(accountKey) }
  acquire(accountKey: string, ownerId: string, ownerLabel: string, signal?: AbortSignal, onWaiting?: (reason: string) => void): Promise<LeasePermit> {
    return this.inner.acquire({ key: accountKey, ownerId, ownerLabel, signal, onWaiting })
  }
  releaseOwner(ownerId: string): void { this.inner.releaseOwner(ownerId) }
}

/** Serializes terminal commands when group agents share the same directory / host / Web2Term device. */
export class ResourceLeaseCoordinator {
  private readonly inner = new KeyedFifoCoordinator(holder => `等待「${holder}」执行完当前命令…`)

  onChanged(listener: () => void): () => void { return this.inner.onChanged(listener) }
  holder(resourceKey: string) { return this.inner.holder(resourceKey) }
  waitingCount(resourceKey: string) { return this.inner.waitingCount(resourceKey) }
  acquire(resourceKey: string, ownerId: string, ownerLabel: string, signal?: AbortSignal, onWaiting?: (reason: string) => void): Promise<LeasePermit> {
    return this.inner.acquire({ key: resourceKey, ownerId, ownerLabel, signal, onWaiting })
  }
  releaseOwner(ownerId: string): void { this.inner.releaseOwner(ownerId) }
}

export function normalizeResourceKey(scope: 'local' | 'ssh' | 'web2term', hostId: string, cwd: string): string {
  const cleanHost = String(hostId || '').trim().toLowerCase()
  const rawCwd = String(cwd || '').trim()
  if (scope === 'web2term') {
    return cleanHost ? `web2term:${cleanHost}` : ''
  }
  const normalizedCwd = scope === 'local' && /^[A-Za-z]:/.test(rawCwd)
    ? rawCwd.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
    : rawCwd.replace(/\/+$/, '') || '/'
  return `${scope}:${cleanHost}:${normalizedCwd}`
}
