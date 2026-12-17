import { useEffect, useState } from 'react'
export function readOnlineStatus(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine
}
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(readOnlineStatus)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const update = () => setOnline(readOnlineStatus())
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  return online
}
