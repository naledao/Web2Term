// Attach before reading so a slow initial IPC response never overwrites a newer event.
// Cleanup also invalidates in-flight reads when a different session takes over the UI.
export function subscribeWithSnapshot<T>(
  load: () => Promise<T>,
  subscribe: (listener: (value: T) => void) => () => void,
  apply: (value: T) => void,
  onReadError?: (error: unknown) => void
): () => void {
  let current = true
  let pushed = false
  const unsubscribe = subscribe(value => {
    pushed = true
    if (current) apply(value)
  })
  void load().then(value => {
    if (current && !pushed) apply(value)
  }, error => {
    if (!current || pushed) return
    if (onReadError) onReadError(error)
    else console.error('读取初始状态失败', error)
  })
  return () => {
    current = false
    unsubscribe()
  }
}
