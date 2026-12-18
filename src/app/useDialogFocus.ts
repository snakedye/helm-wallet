import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'
const controls = [
  'a[href]',
  'button:enabled',
  'input:enabled',
  'select:enabled',
  'textarea:enabled',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')
export function useDialogFocus(
  open: boolean,
  onClose: () => void,
  initialFocus?: RefObject<HTMLElement | null>,
) {
  const panelRef = useRef<HTMLDivElement>(null)
  const close = useEffectEvent(onClose)
  useEffect(() => {
    const panel = panelRef.current
    if (!open || !panel) return
    const previous = document.activeElement
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const items = () =>
      Array.from(panel.querySelectorAll<HTMLElement>(controls))
    const timer =
      initialFocus && window.setTimeout(() => initialFocus.current?.focus(), 0)
    if (!initialFocus) (items()[0] ?? panel).focus()
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        return
      }
      if (event.key !== 'Tab') return
      const targets = items()
      const active = document.activeElement
      const index = active instanceof HTMLElement ? targets.indexOf(active) : -1
      const boundary = event.shiftKey ? 0 : targets.length - 1
      if (index !== -1 && index !== boundary) return
      event.preventDefault()
      ;((event.shiftKey ? targets.at(-1) : targets[0]) ?? panel)?.focus()
    }
    document.addEventListener('keydown', handleKey)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('keydown', handleKey)
      document.body.style.overflow = overflow
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [open, initialFocus])
  return panelRef
}
