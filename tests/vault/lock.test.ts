import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCK_TIMEOUT_MS,
  LockController,
  type LockReason,
} from '../../src/lib/vault/lock'
import { createInMemoryVaultSync } from '../../src/lib/storage/sync'

const START = new Date('2026-12-01T12:00:00.000Z')
const controllers: LockController[] = []
let channelCounter = 0
const nextChannelName = () => `helm-lock-test-${++channelCounter}`
type LockOptions = {
  onLock?: (reason: LockReason, remote: boolean) => void
  onDelete?: () => void
  onAccountsChanged?: () => void
}

function createController(
  name: string,
  options: LockOptions = {},
): LockController {
  const controller = new LockController({
    sync: createInMemoryVaultSync(name),
    ...options,
  })
  controllers.push(controller)
  return controller
}
function started(
  options: LockOptions = {},
  name = nextChannelName(),
): LockController {
  const controller = createController(name, options)
  controller.beginSession()
  return controller
}
function sessionPair(
  name = nextChannelName(),
  options: { first?: LockOptions; second?: LockOptions } = {},
) {
  return {
    first: started(options.first, name),
    second: started(options.second, name),
  }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
})
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose()
  vi.useRealTimers()
})

describe('vault lock controller', () => {
  it('starts locked and ignores activity before a session begins', () => {
    const controller = createController(nextChannelName())
    expect(controller.isLocked).toBe(true)
    controller.recordActivity('user')
    vi.advanceTimersByTime(LOCK_TIMEOUT_MS)
    expect(controller.isLocked).toBe(true)
  })
  it('locks at exactly fifteen minutes of inactivity', () => {
    const controller = started()
    vi.advanceTimersByTime(LOCK_TIMEOUT_MS - 1)
    expect(controller.isLocked).toBe(false)
    vi.advanceTimersByTime(1)
    expect(controller.isLocked).toBe(true)
  })
  it('resets the inactivity clock only for user activity', () => {
    const controller = started()
    vi.advanceTimersByTime(14 * 60 * 1000)
    controller.recordActivity('user')
    vi.advanceTimersByTime(14 * 60 * 1000)
    expect(controller.isLocked).toBe(false)
    vi.advanceTimersByTime(60 * 1000)
    expect(controller.isLocked).toBe(true)
  })
  it('defaults unspecified activity to polling and keeps the timer running', () => {
    const controller = started()
    vi.advanceTimersByTime(14 * 60 * 1000)
    controller.recordActivity()
    vi.advanceTimersByTime(60 * 1000)
    expect(controller.isLocked).toBe(true)
  })
  it('treats document pointer and keyboard events as user activity', () => {
    const controller = started()
    vi.advanceTimersByTime(14 * 60 * 1000)
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    vi.advanceTimersByTime(14 * 60 * 1000)
    expect(controller.isLocked).toBe(false)
    document.dispatchEvent(new Event('keydown', { bubbles: true }))
    vi.advanceTimersByTime(14 * 60 * 1000)
    expect(controller.isLocked).toBe(false)
    vi.advanceTimersByTime(60 * 1000)
    expect(controller.isLocked).toBe(true)
  })
  it('does not reset or broadcast for polling activity', () => {
    const sync = createInMemoryVaultSync(nextChannelName())
    const post = vi.spyOn(sync, 'post')
    const controller = new LockController({ sync })
    controllers.push(controller)
    controller.beginSession()
    vi.advanceTimersByTime(14 * 60 * 1000)
    controller.recordActivity('polling')
    post.mockClear()
    vi.advanceTimersByTime(60 * 1000)
    expect(controller.isLocked).toBe(true)
    expect(
      post.mock.calls.some(([message]) => message.type === 'activity'),
    ).toBe(false)
  })
  it('propagates user activity to every tab and resets their clocks', () => {
    const { first, second } = sessionPair()
    vi.advanceTimersByTime(10 * 60 * 1000)
    first.recordActivity('user')
    vi.advanceTimersByTime(10 * 60 * 1000)
    expect(second.isLocked).toBe(false)
    vi.advanceTimersByTime(5 * 60 * 1000)
    expect(second.isLocked).toBe(true)
  })
  it('ignores ordinary synchronization and account messages for the timer', () => {
    const name = nextChannelName()
    const sync = createInMemoryVaultSync(name)
    const onAccountsChanged = vi.fn()
    const first = started({}, name)
    const second = started({ onAccountsChanged }, name)
    vi.advanceTimersByTime(10 * 60 * 1000)
    sync.post({ type: 'sync', at: Date.now() })
    sync.post({ type: 'accounts', at: Date.now() })
    expect(onAccountsChanged).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5 * 60 * 1000)
    expect(second.isLocked).toBe(true)
    expect(first.isLocked).toBe(true)
  })
  it('locks all tabs when any tab locks explicitly', () => {
    const reasons: Array<[LockReason, boolean]> = []
    const secondReasons: Array<[LockReason, boolean]> = []
    const { first, second } = sessionPair(nextChannelName(), {
      first: { onLock: (reason, remote) => reasons.push([reason, remote]) },
      second: {
        onLock: (reason, remote) => secondReasons.push([reason, remote]),
      },
    })
    first.lock()
    expect(first.isLocked).toBe(true)
    expect(second.isLocked).toBe(true)
    expect(reasons).toEqual([['manual', false]])
    expect(secondReasons).toEqual([['manual', true]])
  })
  it('locks other tabs and reports deletion when a vault is removed', () => {
    const onDelete = vi.fn()
    const { first: deletingTab, second: otherTab } = sessionPair(
      nextChannelName(),
      { second: { onDelete } },
    )
    deletingTab.broadcastDeletion()
    expect(otherTab.isLocked).toBe(true)
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(deletingTab.isLocked).toBe(false)
  })
  it('locks immediately when the system wakes after the timeout', () => {
    const onLock = vi.fn()
    const controller = started({ onLock })
    vi.setSystemTime(Date.now() + LOCK_TIMEOUT_MS + 1)
    controller.handleWake()
    expect(controller.isLocked).toBe(true)
    expect(onLock).toHaveBeenCalledWith('timeout', false)
  })
  it('zeroes previous key material when replacing it after a vault commit', () => {
    const controller = started()
    const previous = Uint8Array.from([1, 2, 3])
    const current = Uint8Array.from([4, 5, 6])
    controller.replaceKeyMaterial(previous)
    controller.replaceKeyMaterial(current)
    expect(Array.from(previous)).toEqual([0, 0, 0])
    expect(Array.from(current)).toEqual([4, 5, 6])
    controller.lock()
    expect(Array.from(current)).toEqual([0, 0, 0])
  })
  it('overwrites registered key material and cancels signing controllers on lock', () => {
    const keyA = Uint8Array.from([1, 2, 3, 4])
    const keyB = Uint8Array.from([5, 6, 7, 8])
    const cancelA = vi.fn()
    const cancelB = vi.fn()
    const { first, second } = sessionPair()
    first.registerKeyMaterial(keyA, keyB)
    first.registerSigningController({ cancel: cancelA })
    second.registerSigningController({ cancel: cancelB })
    first.lock()
    expect(Array.from(keyA)).toEqual([0, 0, 0, 0])
    expect(Array.from(keyB)).toEqual([0, 0, 0, 0])
    expect(cancelA).toHaveBeenCalledTimes(1)
    expect(cancelB).toHaveBeenCalledTimes(1)
    expect(second.isLocked).toBe(true)
  })
  it('zeroizes keys and cancels controllers on remote lock as well', () => {
    const key = Uint8Array.from([9, 9, 9])
    const cancel = vi.fn()
    const { first, second } = sessionPair()
    second.registerKeyMaterial(key)
    second.registerSigningController({ cancel })
    first.lock()
    expect(Array.from(key)).toEqual([0, 0, 0])
    expect(cancel).toHaveBeenCalledTimes(1)
  })
  it('does not accept late activity after timeout', () => {
    const { first, second } = sessionPair()
    vi.advanceTimersByTime(LOCK_TIMEOUT_MS)
    expect(second.isLocked).toBe(true)
    first.recordActivity('user')
    vi.advanceTimersByTime(LOCK_TIMEOUT_MS)
    expect(second.isLocked).toBe(true)
  })
})
