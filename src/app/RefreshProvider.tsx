import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { RefreshContext } from './refresh'
import type { RefreshRegistry, RegisteredRefresh, ViewRefresh } from './refresh'
import type { ViewId } from './router'
export function RefreshProvider({ children }: { children: ReactNode }) {
  const [entry, setEntry] = useState<RegisteredRefresh | null>(null)
  const register = useCallback((id: ViewId, refresh: ViewRefresh) => {
    setEntry((current) =>
      current?.id === id &&
      current.label === refresh.label &&
      current.busy === refresh.busy &&
      current.run === refresh.run
        ? current
        : { id, ...refresh },
    )
  }, [])
  const unregister = useCallback((id: ViewId) => {
    setEntry((current) => (current?.id === id ? null : current))
  }, [])
  const value = useMemo<RefreshRegistry>(
    () => ({ entry, register, unregister }),
    [entry, register, unregister],
  )
  return (
    <RefreshContext.Provider value={value}>{children}</RefreshContext.Provider>
  )
}
