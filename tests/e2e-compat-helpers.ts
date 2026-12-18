import type { Page } from '@playwright/test'
import { STUB_URL } from './e2e/helpers'
export interface StoredActivitySeed {
  id: string
  planFingerprint: string
  transactionHash: string
  recipient: string
  nodeProfileId?: string
  useCustomProfile?: boolean
  networkId?: string
}
export interface IncomingActivitySeed {
  txHash: string
  outputIndex?: number
  amount: string
}
export interface CompatSeedOptions {
  customProfileName?: string
  activities?: StoredActivitySeed[]
  incoming?: IncomingActivitySeed[]
}
export interface CompatSeedResult {
  profileId: string
  address: string
}
export async function fillCustomProfile(
  page: Page,
  name: string,
  label: string,
  url = STUB_URL,
): Promise<void> {
  await page.getByLabel('Profile name').fill(name)
  await page.getByLabel('Node URL').fill(url)
  await page.getByLabel('Network label', { exact: true }).fill(label)
  await page.getByRole('button', { name: 'Add profile' }).click()
}
export async function seedCompatStorage(
  page: Page,
  options: CompatSeedOptions,
): Promise<CompatSeedResult> {
  return page.evaluate(async (seed) => {
    const read = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    const db = await read(indexedDB.open('helm-wallet'))
    const accounts = (await read(
      db.transaction('accounts', 'readonly').objectStore('accounts').getAll(),
    )) as {
      id: string
      address: string
    }[]
    const setting = (await read(
      db
        .transaction('settings', 'readonly')
        .objectStore('settings')
        .get('helm.nodeProfiles.v1'),
    )) as
      | {
          value?: unknown
        }
      | undefined
    const account = accounts[0]
    const profiles = setting?.value
    const customProfile = Array.isArray(profiles)
      ? (profiles as { id: string; name: string }[]).find(
          (p) => p.name === seed.customProfileName,
        )
      : undefined
    const needsProfile =
      seed.customProfileName !== undefined ||
      (seed.activities ?? []).some((item) => item.useCustomProfile === true)
    if (
      account === undefined ||
      (needsProfile && customProfile === undefined)
    ) {
      db.close()
      throw new Error('Missing seeded account or custom profile')
    }
    const now = new Date().toISOString()
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(['activity', 'settings'], 'readwrite')
      const activity = transaction.objectStore('activity')
      for (const item of seed.activities ?? []) {
        const nodeProfileId = item.useCustomProfile
          ? customProfile?.id
          : item.nodeProfileId
        activity.put({
          id: item.id,
          planFingerprint: item.planFingerprint,
          transactionHash: item.transactionHash,
          accountId: account.id,
          nodeProfileId,
          ...(item.networkId !== undefined
            ? { networkId: item.networkId }
            : {}),
          recipient: item.recipient,
          amount: '250000',
          fee: '0',
          status: 'submitted',
          confirmations: '0',
          createdAt: now,
          updatedAt: now,
        })
      }
      if (seed.incoming !== undefined) {
        const value: Record<string, unknown> = {}
        for (const item of seed.incoming) {
          const outputIndex = item.outputIndex ?? 0
          value[`${account.id}|${item.txHash}:${outputIndex}`] = {
            accountId: account.id,
            accountAddress: account.address,
            txHash: item.txHash,
            outputIndex,
            amount: item.amount,
            firstSeenAt: now,
          }
        }
        transaction
          .objectStore('settings')
          .put({ key: 'helm.incomingActivity.v1', value })
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
    db.close()
    return { profileId: customProfile?.id ?? '', address: account.address }
  }, options)
}
