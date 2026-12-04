import { useCallback, useEffect, useRef, useState } from 'react'
import type { BackendAuthState } from '@shared/types'

export function useBackendAccount() {
  const [auth, setAuth] = useState<BackendAuthState | null>(null)
  const [error, setError] = useState('')
  const revision = useRef(0)
  const lastProfileRefresh = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++revision.current
    setError('')
    try {
      const local = await window.api.getBackendAuthState()
      if (request !== revision.current) return
      setAuth(local)
      if (local.status !== 'signed-in' || Date.now() - lastProfileRefresh.current < 60_000) return
      lastProfileRefresh.current = Date.now()
      const profile = await window.api.refreshBackendProfile().catch(() => null)
      if (profile && request === revision.current) setAuth(profile)
    } catch {
      if (request === revision.current) {
        setAuth(null)
        setError('无法读取登录状态。')
      }
    }
  }, [])

  useEffect(() => {
    const unsubscribe = window.api.onBackendAuthChanged(state => {
      revision.current++
      setAuth(state)
      setError('')
    })
    const onFocus = (): void => { void refresh() }
    window.addEventListener('focus', onFocus)
    void refresh()
    return () => {
      revision.current++
      unsubscribe()
      window.removeEventListener('focus', onFocus)
    }
  }, [refresh])

  return { auth, error, refresh }
}
