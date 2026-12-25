import { useEffect, useState } from 'react'
/** Keeps fast reads from flashing a skeleton; slow reads show one after 200ms. */
export function useDelayedFlag(value: boolean, delayMs = 200): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!value) return
    const timer = window.setTimeout(() => setShown(true), delayMs)
    return () => window.clearTimeout(timer)
  }, [delayMs, value])
  return value && shown
}
