import { createContext, useContext, useEffect } from 'react'
import type { ViewId } from './router'
export interface ViewRefresh {
  label: string
  run: () => Promise<void>
  busy: boolean
}
export interface RegisteredRefresh extends ViewRefresh {
  id: ViewId
}
export interface RefreshRegistry {
  entry: RegisteredRefresh | null
  register: (id: ViewId, refresh: ViewRefresh) => void
  unregister: (id: ViewId) => void
}
export const RefreshContext = createContext<RefreshRegistry | null>(null)
export function useViewRefreshEntry(): RegisteredRefresh | null {
  return useContext(RefreshContext)?.entry ?? null
}
export function useViewRefresh(id: ViewId, refresh: ViewRefresh | null): void {
  const registry = useContext(RefreshContext)
  const register = registry?.register ?? null
  const unregister = registry?.unregister ?? null
  const busy = refresh?.busy ?? false
  const label = refresh?.label ?? null
  const run = refresh?.run ?? null
  useEffect(() => {
    if (register === null || unregister === null) return
    if (run === null || label === null) unregister(id)
    else register(id, { busy, label, run })
  }, [busy, id, label, register, run, unregister])
  useEffect(() => {
    if (unregister === null) return
    return () => unregister(id)
  }, [id, unregister])
}
