import { useCallback, useEffect, useState } from 'react'
import { parseViewHash, viewPath } from './router'
import type { ViewId } from './router'
export interface HashRoute {
  view: ViewId
  navigate: (view: ViewId) => void
}
const currentHash = () =>
  typeof window === 'undefined' ? '' : window.location.hash
export function useHashRoute(): HashRoute {
  const [view, setView] = useState<ViewId>(() => parseViewHash(currentHash()))
  useEffect(() => {
    if (typeof window === 'undefined') return
    const update = () => setView(parseViewHash(currentHash()))
    window.addEventListener('hashchange', update)
    update()
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const navigate = useCallback((next: ViewId) => {
    if (
      typeof window === 'undefined' ||
      window.location.hash === viewPath(next)
    ) {
      setView(next)
      return
    }
    window.location.hash = viewPath(next)
  }, [])
  return { view, navigate }
}
