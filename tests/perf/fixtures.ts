import { expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'

import { createAndUnlock } from '../e2e/helpers'

export type FixtureName = 'typical' | 'heavy'

export interface FixtureSpec {
  accounts: number
  activity: number
  utxos: number
  latencyMs: number
}

export const FIXTURES: Record<FixtureName, FixtureSpec> = {
  typical: { accounts: 3, activity: 40, utxos: 60, latencyMs: 0 },
  heavy: { accounts: 8, activity: 500, utxos: 2_000, latencyMs: 150 },
}

const STUB_URL = `http://127.0.0.1:${process.env.PERF_STUB_PORT ?? '3434'}`

async function postStub(request: APIRequestContext, path: string, data: unknown) {
  const response = await request.post(`${STUB_URL}${path}`, { data })
  if (!response.ok()) {
    throw new Error(`stub ${path} failed with ${response.status()}`)
  }
}

export async function setLatency(
  request: APIRequestContext,
  latencyMs: number,
): Promise<void> {
  await postStub(request, '/__test/latency', { ms: latencyMs })
}

export async function setupFixture(
  page: Page,
  name: FixtureName,
): Promise<void> {
  const spec = FIXTURES[name]
  await createAndUnlock(page)
  for (let index = 1; index < spec.accounts; index += 1) {
    // Accounts is intentionally absent from the mobile tab bar; route directly.
    await page.evaluate(() => {
      window.location.hash = '#/accounts'
    })
    await expect(
      page.getByRole('heading', { name: 'Accounts', level: 1 }),
    ).toBeVisible()
    const createButton = page.getByRole('button', { name: 'Create account' })
    if ((await createButton.getAttribute('aria-pressed')) !== 'true') {
      await createButton.click()
    }
    await expect(page.getByLabel('Account name')).toBeVisible()
    const name = `Perf ${index + 1}`
    await page.getByLabel('Account name').fill(name)
    await page.getByRole('button', { name: 'Create new account' }).click()
    await expect(page.getByRole('radio', { name: new RegExp(name) })).toBeVisible()
  }
  await page.evaluate(
    ({ activityCount, utxoCount }) => {
      const now = Date.now()
      const hex = (n: number) => n.toString(16).padStart(2, '0')
      const hash = (seed: number) => hex(seed % 256).repeat(32)
      const iso = (minutesAgo: number) =>
        new Date(now - minutesAgo * 60_000).toISOString()

      return new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('helm-wallet')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction(['accounts', 'activity', 'cache'], 'readwrite')
          const accounts = tx.objectStore('accounts').getAll()
          accounts.onsuccess = () => {
            const ids = (accounts.result as { id: string }[]).map((a) => a.id)
            if (ids.length === 0) {
              reject(new Error('no seeded accounts'))
              return
            }
            const activity = tx.objectStore('activity')
            // Age distribution from the design spec §4.1 so the tiering is
            // actually exercised: a small fast set, then the slow buckets.
            const fastAges = [0.5, 0.5, 0.5, 0.5, 1, 1, 2, 2, 3, 3, 3, 3, 4, 4]
            const slowAges = [10, 20, 40, 60, 90, 150, 200, 240, 600, 1_440, 10_080]
            for (let i = 0; i < activityCount; i += 1) {
              // ~3% of records are in flight or freshly confirmed; the rest are
              // settled history that must not ride the fast cadence.
              const isFast = i < Math.max(14, Math.floor(activityCount * 0.03))
              const age = isFast
                ? (fastAges[i % fastAges.length] ?? 0.5)
                : (slowAges[(i * 7) % slowAges.length] ?? 10_080)
              const status =
                i % 97 === 0
                  ? 'submitted'
                  : i % 131 === 0
                    ? 'orphaned'
                    : 'confirmed'
              const updatedAt = iso(age)
              activity.put({
                id: `perf-${i.toString().padStart(6, '0')}`,
                planFingerprint: hash(i + 1),
                transactionHash: hash(i + 101),
                accountId: ids[i % ids.length] ?? ids[0],
                nodeProfileId: 'dedicated',
                recipient: hash(i + 201),
                amount: '1000',
                fee: '0',
                status,
                confirmations: status === 'confirmed' ? '1' : '0',
                createdAt: iso(age + 1),
                updatedAt,
              })
            }
            const cache = tx.objectStore('cache')
            const perAccount = Math.max(1, Math.floor(utxoCount / ids.length))
            for (const accountId of ids) {
              const utxos = Array.from({ length: perAccount }, (_, i) => ({
                id: { tx_hash: hash(i + 301), index: i },
                output: {
                  version: 1,
                  amount: BigInt(1_000 + i),
                  data: hash(0),
                  commitment: hash(i + 401),
                },
              }))
              cache.put({
                accountId,
                nodeProfileId: 'dedicated',
                amount: String(utxos.length * 1_000),
                spendableAmount: String(utxos.length * 1_000),
                mempoolSpentAmount: '0',
                unsupportedAmount: '0',
                componentsKnown: true,
                utxos,
                fetchedAt: iso(1),
                stale: false,
                epoch: 0,
              })
            }
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error)
        }
      })
    },
    { activityCount: spec.activity, utxoCount: spec.utxos },
  )
}

export function fixtureAges(): number[] {
  return [0.5, 2, 10, 40, 150, 240, 600, 1_440, 10_080]
}

/** The slow-tier step values the seeded history must cover. */
export const FIXTURE_SLOW_STEPS_MINUTES = [10, 40, 150, 240, 600, 1_440] as const
