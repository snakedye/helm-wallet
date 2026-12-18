import { afterEach, describe, expect, it, vi } from 'vitest'

import { copyAddress } from '../../src/features/receive/copyAddress'

const setClipboard = (value: unknown) =>
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true })
const setExecCommand = (value: () => boolean) =>
  Object.defineProperty(document, 'execCommand', { value, configurable: true })
afterEach(() => {
  vi.restoreAllMocks()
  setClipboard(undefined)
})

describe('copy address', () => {
  it('uses the Clipboard API when available', async () => {
    const writeText = vi.fn(async () => undefined)
    setClipboard({ writeText })
    await copyAddress('ab'.repeat(32))
    expect(writeText).toHaveBeenCalledWith('ab'.repeat(32))
  })

  it('falls back to a temporary textarea when the API is missing', async () => {
    setClipboard(undefined)
    const execCommand = vi.fn(() => true)
    setExecCommand(execCommand)
    await copyAddress('cd'.repeat(32))
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('rejects when the fallback copy fails', async () => {
    setClipboard(undefined)
    setExecCommand(vi.fn(() => false))
    await expect(copyAddress('ef'.repeat(32))).rejects.toThrow(/copy failed/i)
    expect(document.querySelector('textarea')).toBeNull()
  })
})
