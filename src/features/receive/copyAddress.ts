export async function copyAddress(value: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value)
    return
  }
  if (typeof document === 'undefined')
    throw new Error('Clipboard access is unavailable.')
  const textarea = document.createElement('textarea')
  textarea.value = value
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.append(textarea)
  textarea.select()
  const copied =
    typeof document.execCommand === 'function' && document.execCommand('copy')
  textarea.remove()
  if (!copied)
    throw new Error('Copy failed. Select the address and copy it manually.')
}
