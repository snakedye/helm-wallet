import { expect, test } from '@playwright/test'

import {
  PILOT_GENESIS_HASH,
  PILOT_NETWORK_ID,
  SHARED_GENESIS_NETWORK_ID,
  STUB_ALT_URL,
  STUB_URL,
  createAndUnlock,
  getStubState,
  gotoSend,
  navLink,
  openNodeSettings,
  resetStub,
  seedKnownTransactions,
  setConfirmations,
  setMempool,
  setSettlementMode,
  setStubMode,
  setStubNetwork,
  trackGatewayRequests,
  unlockExisting,
} from './helpers'

test.beforeEach(async ({ request }) => {
  await resetStub(request)
})

test('returns transaction_not_found for unknown settlement hashes and honors explicit modes', async ({
  request,
}) => {
  const unknownHash = 'ab'.repeat(32)
  const seededHash = 'cd'.repeat(32)

  const unknown = await request.get(
    `${STUB_URL}/transactions/${unknownHash}/settlement`,
  )
  expect(unknown.status()).toBe(404)
  expect(await unknown.json()).toEqual({
    code: 'transaction_not_found',
    message: 'transaction_not_found',
    details: null,
    request_id: '',
  })

  const defaultUtxo = await request.get(
    `${STUB_URL}/transactions/${'11'.repeat(32)}/settlement`,
  )
  expect(defaultUtxo.ok()).toBe(true)
  expect(await defaultUtxo.json()).toMatchObject({
    canonical: false,
    block_hash: null,
    confirmations: 0,
    credited_work: '0',
    included_height: null,
  })

  await seedKnownTransactions(request, [seededHash])
  await setConfirmations(request, 2)
  const canonical = await request.get(
    `${STUB_URL}/transactions/${seededHash}/settlement`,
  )
  expect(canonical.ok()).toBe(true)
  const { creditedWork } = await getStubState(request)
  expect(await canonical.json()).toMatchObject({
    tx_hash: seededHash,
    canonical: true,
    block_hash: '22'.repeat(32),
    confirmations: 2,
    credited_work: creditedWork,
    included_height: 1,
  })

  await setSettlementMode(request, 'pending')
  const pending = await request.get(
    `${STUB_URL}/transactions/${seededHash}/settlement`,
  )
  expect(await pending.json()).toMatchObject({
    canonical: false,
    block_hash: null,
    confirmations: 0,
    credited_work: '0',
    included_height: null,
  })

  await setSettlementMode(request, 'orphaned')
  const orphaned = await request.get(
    `${STUB_URL}/transactions/${seededHash}/settlement`,
  )
  expect(await orphaned.json()).toMatchObject({
    canonical: false,
    block_hash: '22'.repeat(32),
    confirmations: 0,
    credited_work: '0',
    included_height: 1,
  })

  await setSettlementMode(request, 'canonical')
  const forced = await request.get(
    `${STUB_URL}/transactions/${unknownHash}/settlement`,
  )
  expect(forced.ok()).toBe(true)
  expect(await forced.json()).toMatchObject({
    tx_hash: unknownHash,
    canonical: true,
    confirmations: 2,
    credited_work: creditedWork,
  })

  await setSettlementMode(request, 'missing')
  expect(
    (
      await request.get(
        `${STUB_URL}/transactions/${seededHash}/settlement`,
      )
    ).status(),
  ).toBe(404)

  await setSettlementMode(request, 'error')
  expect(
    (
      await request.get(
        `${STUB_URL}/transactions/${seededHash}/settlement`,
      )
    ).status(),
  ).toBe(500)
})

test('treats legacy /info response shapes as incompatible and blocks sending', async ({
  page,
  request,
}) => {
  await setStubMode(request, 'legacy')
  await createAndUnlock(page)

  await expect(
    page.getByText('The wallet service sent an unexpected response.', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Refresh balance' }),
  ).toHaveAttribute(
    'title',
    'The wallet service is unavailable or incompatible',
  )
  await expect(page.getByText(/quarantine|reindex/i)).toHaveCount(0)

  await gotoSend(page)
  await expect(
    page.getByText(
      'The wallet service sent an unexpected response. Refresh before sending.',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Review', exact: true }),
  ).toBeDisabled()

  await openNodeSettings(page)
  await expect(
    page.getByRole('status').filter({ hasText: 'Incompatible' }),
  ).toBeVisible()
  await expect(
    page.getByText(
      'The Helm node response is incompatible or returned an error.',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(page.getByText(/quarantine|reindex/i)).toHaveCount(0)

  await setStubMode(request, 'legacy-quarantine')
  const before = (await getStubState(request)).infoRequests
  await page.getByRole('button', { name: 'Check connection' }).click()
  await expect
    .poll(async () => (await getStubState(request)).infoRequests)
    .toBeGreaterThan(before)
  await expect(
    page.getByRole('status').filter({ hasText: 'Incompatible' }),
  ).toBeVisible()
  await expect(page.getByText(/quarantine|reindex/i)).toHaveCount(0)
})

test('saves an unbound custom profile and confirms its reported network', async ({
  page,
}) => {
  await createAndUnlock(page)
  await openNodeSettings(page)

  async function fillCustomProfile(): Promise<void> {
    await page.getByLabel('Profile name').fill('Custom node')
    await page.getByLabel('Node URL').fill(STUB_URL)
    await page.getByLabel('Network label', { exact: true }).fill('local custom')
    await page.getByRole('button', { name: 'Add profile' }).click()
  }

  await page.getByRole('button', { name: 'Add node profile' }).click()
  await expect(page.getByLabel('Profile name')).toBeFocused()
  await fillCustomProfile()
  const review = page.getByRole('group', { name: 'Review network' })
  await expect(review).toBeVisible()
  await expect(review.getByText('helm-revised-pilot-v1')).toBeVisible()
  await expect(review.getByText(PILOT_NETWORK_ID)).toBeVisible()
  await expect(review.getByText(PILOT_GENESIS_HASH)).toBeVisible()
  await expect(
    review.getByRole('heading', { name: 'Review network' }),
  ).toBeFocused()

  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(review).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Add node profile' }),
  ).toBeFocused()

  await page.getByRole('button', { name: 'Add node profile' }).click()
  await fillCustomProfile()
  await expect(review).toBeVisible()
  await page.getByRole('button', { name: 'Save without network' }).click()

  const customItem = page.locator('li').filter({ hasText: 'Custom node' })
  await expect(customItem).toBeVisible()
  await expect(customItem.getByText('Network not confirmed')).toBeVisible()
  await expect(customItem.getByRole('radio')).toBeChecked()

  await navLink(page, 'Home').click()
  await expect(
    page.getByText('Network not confirmed', { exact: true }),
  ).toBeVisible()
  await gotoSend(page)
  await expect(
    page.getByText(
      "Confirm this profile's network in Settings before sending.",
      { exact: true },
    ),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Review', exact: true }),
  ).toBeDisabled()

  await openNodeSettings(page)
  const unboundItem = page.locator('li').filter({ hasText: 'Custom node' })
  await unboundItem.getByRole('button', { name: 'Confirm network' }).click()
  const bindingReview = page.getByRole('group', {
    name: 'Review network binding',
  })
  await expect(bindingReview).toBeVisible()
  await expect(bindingReview.getByText('helm-revised-pilot-v1')).toBeVisible()
  await expect(bindingReview.getByText(PILOT_NETWORK_ID)).toBeVisible()
  await expect(bindingReview.getByText(PILOT_GENESIS_HASH)).toBeVisible()
  await expect(
    bindingReview.getByRole('heading', { name: 'Review network binding' }),
  ).toBeFocused()

  await bindingReview
    .getByRole('button', { name: 'Cancel', exact: true })
    .click()
  await expect(bindingReview).toHaveCount(0)
  await expect(
    unboundItem.getByRole('button', { name: 'Confirm network' }),
  ).toBeFocused()

  await unboundItem.getByRole('button', { name: 'Confirm network' }).click()
  await expect(bindingReview).toBeVisible()
  await page.getByRole('button', { name: 'Confirm and bind' }).click()
  await expect(unboundItem.getByText('Network confirmed')).toBeVisible()
  await expect(
    unboundItem.getByRole('button', { name: 'Confirm network' }),
  ).toHaveCount(0)

  await navLink(page, 'Home').click()
  await expect(
    page.getByText('Network not confirmed', { exact: true }),
  ).toHaveCount(0)
  await expect(page.getByTestId('home-balance-amount')).toContainText('1.00')
})

test('reports a network mismatch with expected and reported identities', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await expect(page.getByTestId('home-balance-amount')).toContainText('1.00')

  await setStubNetwork(request, 'shared-genesis')
  await page.getByRole('button', { name: 'Refresh balance' }).click()
  await expect(page.getByText('Network mismatch', { exact: true })).toBeVisible()
  await expect(
    page.getByText(/This node reports a different network than this profile expects\./),
  ).toBeVisible()
  await expect(page.getByTestId('home-balance-amount')).toContainText('1.00')
  await expect(
    page.getByRole('button', { name: 'Refresh balance' }),
  ).toHaveAttribute(
    'title',
    'Network mismatch: the node reports a different network',
  )

  await gotoSend(page)
  await expect(
    page.getByText(/The node reports a different network than this profile expects\./),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Review', exact: true }),
  ).toBeDisabled()

  await openNodeSettings(page)
  await expect(
    page.getByRole('status').filter({ hasText: 'Network mismatch' }),
  ).toBeVisible()
  const details = page.getByRole('group', {
    name: 'Expected and reported network',
  })
  await expect(details).toBeVisible()
  await expect(details.getByText('Expected network ID')).toBeVisible()
  await expect(details.getByText(PILOT_NETWORK_ID)).toBeVisible()
  await expect(details.getByText('Expected genesis hash')).toBeVisible()
  await expect(details.getByText('Reported network ID')).toBeVisible()
  await expect(details.getByText(SHARED_GENESIS_NETWORK_ID)).toBeVisible()
  await expect(details.getByText('Reported genesis hash')).toBeVisible()
  const genesisValues = details.getByText(PILOT_GENESIS_HASH, { exact: true })
  await expect(genesisValues).toHaveCount(2)
  await expect(genesisValues.first()).toHaveClass(/break-all/)
  await expect(details.getByText(SHARED_GENESIS_NETWORK_ID)).toHaveClass(
    /break-all/,
  )

  await setStubNetwork(request, 'pilot')
  await page.getByRole('button', { name: 'Check connection' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: 'Ready' }),
  ).toBeVisible()
  await expect(details).toHaveCount(0)

  await navLink(page, 'Home').click()
  await page.getByRole('button', { name: 'Refresh balance' }).click()
  await expect(
    page.getByText('Network mismatch', { exact: true }),
  ).toHaveCount(0)
  await expect(page.getByTestId('home-balance-amount')).toContainText('1.00')
})

test('keeps the matching scoped balance visible while a refresh is incompatible', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await expect(page.getByTestId('home-balance-amount')).toContainText('1.00')
  const before = (await getStubState(request)).outputRequests

  await setStubMode(request, 'legacy')
  await page.getByRole('button', { name: 'Refresh balance' }).click()
  await expect(
    page.getByText('The wallet service sent an unexpected response.', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(page.getByTestId('home-balance-amount')).toContainText('1.00')
  await expect(
    page.getByRole('button', { name: 'Refresh balance' }),
  ).toHaveAttribute(
    'title',
    'The wallet service is unavailable or incompatible',
  )
  expect((await getStubState(request)).outputRequests).toBe(before)

  await setStubMode(request, 'success')
  await page.getByRole('button', { name: 'Refresh balance' }).click()
  await expect(
    page.getByText('The wallet service sent an unexpected response.', {
      exact: true,
    }),
  ).toHaveCount(0)
  await expect(page.getByTestId('home-balance-amount')).toContainText('1.00')
  expect((await getStubState(request)).outputRequests).toBe(before + 1)
})

test('blocks sending while the node is syncing and keeps values stale', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await expect(page.getByTestId('home-balance-amount')).toContainText('1.00')

  await setStubMode(request, 'syncing')
  await page.getByRole('button', { name: 'Refresh balance' }).click()
  await expect(
    page.getByText(/The node is syncing\. Balances may lag until it reaches the chain tip/),
  ).toBeVisible()
  await expect(page.getByTestId('home-balance-amount')).toContainText('1.00')
  await expect(
    page.getByRole('button', { name: 'Refresh balance' }),
  ).toHaveAttribute('title', 'The node is syncing')

  await gotoSend(page)
  await expect(
    page.getByText(
      'The node is syncing. Sending is paused until it finishes.',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Review', exact: true }),
  ).toBeDisabled()

  await openNodeSettings(page)
  await expect(page.getByRole('status').filter({ hasText: 'Syncing' })).toBeVisible()
  await expect(
    page.getByText(
      'The node is syncing. Balances may be stale and payments are blocked until sync finishes.',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(page.getByText('Unreachable', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Incompatible', { exact: true })).toHaveCount(0)
})

test('keeps legacy history local and never polls it through an updated profile URL', async ({
  page,
  request,
}) => {
  const requests = trackGatewayRequests(page)
  const revisedHash = '71'.repeat(32)
  const legacyHash = '72'.repeat(32)
  const legacyIncomingHash = '73'.repeat(32)
  const legacyRecipient = 'd1'.repeat(32)
  const revisedRecipient = 'e1'.repeat(32)

  await createAndUnlock(page)
  await openNodeSettings(page)
  await page.getByRole('button', { name: 'Add node profile' }).click()
  await page.getByLabel('Profile name').fill('Legacy origin')
  await page.getByLabel('Node URL').fill(STUB_URL)
  await page.getByLabel('Network label', { exact: true }).fill('local')
  await page.getByRole('button', { name: 'Add profile' }).click()
  await expect(
    page.getByRole('group', { name: 'Review network' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Confirm and save' }).click()
  const customItem = page.locator('li').filter({ hasText: 'Legacy origin' })
  await expect(customItem.getByText('Network confirmed')).toBeVisible()
  await expect(customItem.getByRole('radio')).toBeChecked()

  const seeded = await page.evaluate(
    async ({
      revisedHash,
      legacyHash,
      legacyIncomingHash,
      legacyRecipient,
      revisedRecipient,
      pilotNetworkId,
    }) => {
      const openDatabase = () =>
        new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('helm-wallet')
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
      const getAll = <T,>(db: IDBDatabase, storeName: string) =>
        new Promise<T[]>((resolve, reject) => {
          const request = db
            .transaction(storeName, 'readonly')
            .objectStore(storeName)
            .getAll()
          request.onsuccess = () => resolve(request.result as T[])
          request.onerror = () => reject(request.error)
        })
      const getSetting = (db: IDBDatabase, key: string) =>
        new Promise<unknown>((resolve, reject) => {
          const request = db
            .transaction('settings', 'readonly')
            .objectStore('settings')
            .get(key)
          request.onsuccess = () =>
            resolve((request.result as { value?: unknown } | undefined)?.value)
          request.onerror = () => reject(request.error)
        })

      const db = await openDatabase()
      const accounts = await getAll<{ id: string; address: string }>(
        db,
        'accounts',
      )
      const profiles = await getSetting(db, 'helm.nodeProfiles.v1')
      const account = accounts[0]
      const customProfile = Array.isArray(profiles)
        ? (profiles as { id: string; name: string }[]).find(
            (profile) => profile.name === 'Legacy origin',
          )
        : undefined
      if (account === undefined || customProfile === undefined) {
        db.close()
        throw new Error('Missing seeded account or custom profile')
      }
      const now = new Date().toISOString()
      const baseRecord = {
        accountId: account.id,
        nodeProfileId: customProfile.id,
        amount: '250000',
        fee: '0',
        status: 'submitted',
        confirmations: '0',
        createdAt: now,
        updatedAt: now,
      }
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(
          ['activity', 'settings'],
          'readwrite',
        )
        const activity = transaction.objectStore('activity')
        activity.put({
          ...baseRecord,
          id: 'legacy-sent',
          planFingerprint: '81'.repeat(32),
          transactionHash: legacyHash,
          recipient: legacyRecipient,
        })
        activity.put({
          ...baseRecord,
          id: 'revised-sent',
          planFingerprint: '82'.repeat(32),
          transactionHash: revisedHash,
          networkId: pilotNetworkId,
          recipient: revisedRecipient,
        })
        transaction.objectStore('settings').put({
          key: 'helm.incomingActivity.v1',
          value: {
            [`${account.id}|${legacyIncomingHash}:0`]: {
              accountId: account.id,
              accountAddress: account.address,
              txHash: legacyIncomingHash,
              outputIndex: 0,
              amount: '500000',
              firstSeenAt: now,
            },
          },
        })
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
      })
      db.close()
      return {
        profileId: customProfile.id,
      }
    },
    {
      revisedHash,
      legacyHash,
      legacyIncomingHash,
      legacyRecipient,
      revisedRecipient,
      pilotNetworkId: PILOT_NETWORK_ID,
    },
  )
  expect(seeded.profileId).toMatch(/^custom-/u)

  await unlockExisting(page)
  await openNodeSettings(page)
  const profileRow = page.locator('li').filter({ hasText: 'Legacy origin' })
  await profileRow.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Node URL').fill(STUB_ALT_URL)
  await page.getByRole('button', { name: 'Save profile' }).click()
  const review = page.getByRole('group', { name: 'Review network' })
  await expect(review).toBeVisible()
  await expect(
    review.getByText(/same network as the saved profile/i),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Confirm and save' }).click()
  await expect(profileRow.getByText(STUB_ALT_URL)).toBeVisible()
  await expect(profileRow.getByText('Network confirmed')).toBeVisible()

  const requestStart = requests.length
  const statusStart = (await getStubState(request)).statusHashes.length
  await navLink(page, 'Activity').click()
  await expect(
    page.getByRole('heading', { name: 'Activity', level: 1 }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Refresh activity' }).click()

  await expect
    .poll(async () =>
      (await getStubState(request)).statusHashes
        .slice(statusStart)
        .includes(revisedHash),
    )
    .toBe(true)
  const state = await getStubState(request)
  expect(state.statusHashes.slice(statusStart)).not.toContain(legacyHash)
  expect(state.statusHashes.slice(statusStart)).not.toContain(
    legacyIncomingHash,
  )

  const statusRequests = requests
    .slice(requestStart)
    .filter((entry) => entry.path.endsWith('/status'))
  const revisedStatusPath = `/api/helm/transactions/${revisedHash}/status`
  expect(statusRequests.map((entry) => entry.path)).toContain(revisedStatusPath)
  expect(statusRequests.some((entry) => entry.path.includes(legacyHash))).toBe(
    false,
  )
  expect(statusRequests.some((entry) => entry.path.includes(legacyIncomingHash))).toBe(
    false,
  )
  const revisedRequest = statusRequests.find(
    (entry) => entry.path === revisedStatusPath,
  )
  expect(revisedRequest?.nodeUrl).toBe(STUB_ALT_URL)

  const legacyRow = page.getByRole('link', { name: /To d1d1d1…d1d1d1/ })
  await expect(legacyRow).toBeVisible()
  await expect(legacyRow).toContainText('Legacy network')
  const legacyReceivedRow = page
    .getByRole('link', { name: /Received into/i })
    .filter({ hasText: 'Legacy network' })
  await expect(legacyReceivedRow).toBeVisible()
  await expect(
    page.getByText('In balance', { exact: true }).first(),
  ).toBeVisible()

  await legacyRow.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Transaction details' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Legacy network')).toBeVisible()
  await expect(dialog.getByText(legacyHash)).toBeVisible()
  await expect(dialog.getByText('Credited work')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(legacyRow).toBeFocused()

  const afterDetail = await getStubState(request)
  expect(afterDetail.settlementHashes).not.toContain(legacyHash)
  expect(afterDetail.settlementHashes).not.toContain(legacyIncomingHash)
  expect(
    requests.some(
      (entry) =>
        entry.path === `/api/helm/transactions/${legacyHash}/settlement`,
    ),
  ).toBe(false)
})

test('flipping the network behind an unchanged URL blocks polling, mempool, and settlement reads', async ({
  page,
  request,
}) => {
  const revisedHash = '74'.repeat(32)
  const revisedRecipient = 'e2'.repeat(32)
  const accountAddress = await (async () => {
    await createAndUnlock(page)
    const seeded = await page.evaluate(
      async ({ revisedHash, revisedRecipient, pilotNetworkId }) => {
        const openDatabase = () =>
          new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('helm-wallet')
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
          })
        const db = await openDatabase()
        const accounts = await new Promise<{ id: string; address: string }[]>(
          (resolve, reject) => {
            const request = db
              .transaction('accounts', 'readonly')
              .objectStore('accounts')
              .getAll()
            request.onsuccess = () =>
              resolve(request.result as { id: string; address: string }[])
            request.onerror = () => reject(request.error)
          },
        )
        const account = accounts[0]
        if (account === undefined) {
          db.close()
          throw new Error('Missing seeded account')
        }
        const now = new Date().toISOString()
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction('activity', 'readwrite')
          transaction.objectStore('activity').put({
            id: 'revised-flip',
            planFingerprint: '83'.repeat(32),
            transactionHash: revisedHash,
            accountId: account.id,
            nodeProfileId: 'dedicated',
            networkId: pilotNetworkId,
            recipient: revisedRecipient,
            amount: '250000',
            fee: '0',
            status: 'submitted',
            confirmations: '0',
            createdAt: now,
            updatedAt: now,
          })
          transaction.oncomplete = () => resolve()
          transaction.onerror = () => reject(transaction.error)
          transaction.onabort = () => reject(transaction.error)
        })
        db.close()
        return account.address
      },
      {
        revisedHash,
        revisedRecipient,
        pilotNetworkId: PILOT_NETWORK_ID,
      },
    )
    return seeded
  })()

  await setMempool(request, [
    {
      transaction: {
        inputs: [],
        outputs: [
          {
            version: 1,
            amount: 500_000,
            data: '00'.repeat(32),
            commitment: accountAddress,
          },
        ],
      },
      fee: 0,
    },
  ])
  await setStubNetwork(request, 'shared-genesis')
  await unlockExisting(page)
  const requests = trackGatewayRequests(page)
  const before = await getStubState(request)

  await navLink(page, 'Activity').click()
  await expect(
    page.getByRole('heading', { name: 'Activity', level: 1 }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: /To e2e2e2…e2e2e2/ }),
  ).toBeVisible()
  await expect(
    page.getByText(/Some pending transactions could not be checked/i),
  ).toBeVisible()
  await expect(page.getByText('In mempool')).toHaveCount(0)

  await page.getByRole('button', { name: 'Refresh activity' }).click()
  await expect
    .poll(async () => (await getStubState(request)).infoRequests)
    .toBeGreaterThan(before.infoRequests)

  await page.getByRole('link', { name: /To e2e2e2…e2e2e2/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Transaction details' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Credited work')).toBeVisible()
  await expect(dialog.getByText('Unavailable')).toBeVisible()

  const blocked = await getStubState(request)
  expect(blocked.statusHashes).toEqual(before.statusHashes)
  expect(blocked.settlementHashes).toEqual(before.settlementHashes)
  expect(blocked.mempoolRequests).toBe(before.mempoolRequests)
  expect(
    requests.filter(
      (entry) =>
        entry.path.endsWith('/status') ||
        entry.path === '/api/helm/mempool' ||
        entry.path.endsWith('/settlement'),
    ),
  ).toEqual([])

  await dialog.getByRole('button', { name: 'Close transaction details' }).click()
  await seedKnownTransactions(request, [revisedHash])
  await setConfirmations(request, 1)
  await setStubNetwork(request, 'pilot')
  await page.getByRole('button', { name: 'Refresh activity' }).click()
  await expect
    .poll(async () =>
      (await getStubState(request)).statusHashes.includes(revisedHash),
    )
    .toBe(true)
  await expect(page.getByText('In mempool')).toBeVisible()

  const recoveredCreditedWork = (await getStubState(request)).creditedWork
  await page.getByRole('link', { name: /To e2e2e2…e2e2e2/ }).click()
  const recoveredDialog = page.getByRole('dialog', {
    name: 'Transaction details',
  })
  await expect(recoveredDialog).toBeVisible()
  await expect(recoveredDialog.getByText('Credited work')).toBeVisible()
  await expect(
    recoveredDialog.getByText(recoveredCreditedWork),
  ).toBeVisible()
  await expect
    .poll(async () => (await getStubState(request)).settlementHashes)
    .toContain(revisedHash)
})
