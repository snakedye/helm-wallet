import { describe, expect, it, vi } from 'vitest'

import { CoalescingReader, createSharedHelmClient } from '../../src/lib/helm/shared-client'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('CoalescingReader', () => {
  it('joins identical concurrent reads into one request', async () => {
    const reader = new CoalescingReader({ ttlMs: 1_000 })
    const gate = deferred<string>()
    let calls = 0
    const load = () => {
      calls += 1
      return gate.promise
    }

    const first = reader.read('info', load)
    const second = reader.read('info', load)
    gate.resolve('node')
    await expect(Promise.all([first, second])).resolves.toEqual(['node', 'node'])
    expect(calls).toBe(1)
  })

  it('serves a second read from cache within the TTL, then reloads after it', async () => {
    let clock = 1_000
    const reader = new CoalescingReader({ ttlMs: 5_000, now: () => clock })
    let calls = 0
    const load = async () => {
      calls += 1
      return calls
    }

    expect(await reader.read('fees', load)).toBe(1)
    clock += 4_999
    expect(await reader.read('fees', load)).toBe(1)
    expect(calls).toBe(1)

    clock += 2
    expect(await reader.read('fees', load)).toBe(2)
    expect(calls).toBe(2)
  })

  it('keeps separate keys separate', async () => {
    const reader = new CoalescingReader({ ttlMs: 5_000 })
    let calls = 0
    const load = async () => {
      calls += 1
      return calls
    }
    await reader.read('fees:1', load)
    await reader.read('fees:2', load)
    expect(calls).toBe(2)
  })

  it('does not cache an answer that resolved across a clear()', async () => {
    const reader = new CoalescingReader({ ttlMs: 60_000 })
    const gate = deferred<string>()
    const pending = reader.read('info', () => gate.promise)
    reader.clear()
    gate.resolve('stale-node')
    await expect(pending).resolves.toBe('stale-node')

    // The next call must go back to the loader, not the pre-clear answer.
    await expect(reader.read('info', async () => 'fresh-node')).resolves.toBe('fresh-node')
    expect(reader.size).toBe(1)
  })

  it('retries after a rejected load instead of caching the failure', async () => {
    const reader = new CoalescingReader({ ttlMs: 60_000 })
    await expect(
      reader.read('info', async () => {
        throw new Error('node down')
      }),
    ).rejects.toThrow('node down')
    await expect(reader.read('info', async () => 'ok')).resolves.toBe('ok')
  })
})

describe('createSharedHelmClient', () => {
  it('coalesces concurrent getInfo calls into one fetch', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          status: 'ok',
          syncing: false,
          tip_hash: 'aa'.repeat(32),
          tip_height: 42,
          profile: 'helm-revised-pilot-v1',
          network_id: '11'.repeat(32),
          genesis_hash: '22'.repeat(32),
          initial_supply: '1000000000',
          cumulative_work: '0',
          tip_solved_difficulty: 0,
          tip_announced_difficulty: 4,
          locked_supply: '0',
          outside_pool: '0',
          historical_available_supply: '0',
          public_key: 'bb'.repeat(32),
          peers: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    const client = createSharedHelmClient({
      nodeUrl: 'http://127.0.0.1:3334',
      fetch: fetchImpl as unknown as typeof fetch,
    })

    const [a, b] = await Promise.all([client.getInfo(), client.getInfo()])
    expect(a.tip_height).toBe(42n)
    expect(b.tip_height).toBe(42n)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('never coalesces or caches a broadcast', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(Array.from({ length: 32 }, () => 0x5a)), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    )
    const client = createSharedHelmClient({
      nodeUrl: 'http://127.0.0.1:3334',
      fetch: fetchImpl as unknown as typeof fetch,
    })
    const transaction = {
      inputs: [
        {
          output_id: { tx_hash: 'ab'.repeat(32), index: 7 },
          public_key: '56'.repeat(32),
          witness: '',
          signature: '11'.repeat(64),
        },
      ],
      outputs: [
        { version: 1 as const, amount: 123n, data: '00'.repeat(32), commitment: '9a'.repeat(32) },
      ],
    }
    const expectedHash = '5a'.repeat(32)
    await Promise.all([
      client.broadcast(transaction, expectedHash),
      client.broadcast(transaction, expectedHash),
    ])
    // Two identical broadcasts must still be two separate node requests.
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})
