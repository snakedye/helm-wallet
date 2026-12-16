import { expect, test } from '@playwright/test'

import {
  PASSWORD,
  RECIPIENT,
  STUB_URL,
  confirmPayment,
  createAndUnlock,
  getStubState,
  gotoSend,
  navLink,
  preparePayment,
  resetStub,
  setConfirmations,
  setStubMode,
} from './helpers'

test.beforeEach(async ({ request }) => {
  await resetStub(request)
})

test('prepares, submits, and confirms a payment', async ({ page, request }) => {
  await createAndUnlock(page)
  await preparePayment(page, '0.25')

  await confirmPayment(page)
  await expect(
    page.getByRole('heading', { name: 'Payment sent' }),
  ).toBeVisible()
  await expect(page.getByText(/accepted by the wallet service/i)).toBeVisible()
  await expect(page.getByText(/not confirmed yet/i)).toBeVisible()
  await expect(page.getByText('Pending', { exact: true })).toBeVisible()

  expect((await getStubState(request)).transactionPosts).toBe(1)

  await setConfirmations(request, 1)
  await navLink(page, 'Activity').click()
  await expect(
    page.getByRole('heading', { name: 'Activity', level: 1 }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Refresh activity' }).click()
  await expect(page.getByText('Confirmed', { exact: true })).toBeVisible()
  await expect(page.getByText(/1 confirmation/)).toBeVisible()
})

test('shows incoming funds in Activity', async ({ page }) => {
  await createAndUnlock(page)
  await navLink(page, 'Activity').click()
  await page.getByRole('button', { name: 'Refresh activity' }).click()

  await expect(page.getByText(/Received into/i)).toBeVisible()
  await expect(
    page.getByRole('img', { name: '+1.00 helm' }),
  ).toBeVisible()
  await expect(page.getByText('In balance')).toBeVisible()
})

test('raises the fee with the slider and records it in activity details', async ({
  page,
}) => {
  await createAndUnlock(page)
  await gotoSend(page)
  await page.getByLabel('To').fill('cc'.repeat(32))
  await page.getByLabel('Amount').fill('0.25')

  const slider = page.getByRole('slider', { name: 'Fee rate' })
  await expect(slider).toBeEnabled()
  const suggested = await page
    .getByTestId('send-fee-amount')
    .getByRole('img')
    .getAttribute('aria-label')
  await slider.focus()
  await slider.press('ArrowRight')
  await expect(slider).toHaveAttribute('aria-valuetext', /^Max/)
  const raised = await page
    .getByTestId('send-fee-amount')
    .getByRole('img')
    .getAttribute('aria-label')
  expect(raised).not.toBe(suggested)

  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'You send' }),
  ).toBeVisible()
  const feeLabel = await page
    .locator('dt', { hasText: 'Fee' })
    .locator('..')
    .getByRole('img')
    .getAttribute('aria-label')
  const totalLabel = await page
    .locator('dt', { hasText: 'Total' })
    .locator('..')
    .getByRole('img')
    .getAttribute('aria-label')
  expect(feeLabel).not.toBeNull()
  expect(totalLabel).not.toBeNull()

  await confirmPayment(page)
  await navLink(page, 'Activity').click()
  await page.getByRole('button', { name: 'Refresh activity' }).click()
  await page.getByRole('link', { name: /To cccccc/ }).click()

  const dialog = page.getByRole('dialog', { name: 'Transaction details' })
  await expect(dialog).toBeVisible()
  await expect(
    dialog.getByRole('img', { name: feeLabel! }),
  ).toBeVisible()
  await expect(
    dialog.getByRole('img', { name: totalLabel! }),
  ).toBeVisible()
})

test('opens transaction details and switches the base unit', async ({
  page,
}) => {
  await createAndUnlock(page)
  await navLink(page, 'Activity').click()
  await page.getByRole('button', { name: 'Refresh activity' }).click()
  await page.getByRole('link', { name: /Received into/i }).click()

  const dialog = page.getByRole('dialog', { name: 'Transaction details' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Transaction hash')).toBeVisible()
  await expect(dialog.getByText('In balance')).toBeVisible()
  await page.getByRole('button', { name: 'Close transaction details' }).click()
  await expect(dialog).toHaveCount(0)

  await navLink(page, 'Settings').click()
  await page.getByRole('button', { name: /Micro-helm/ }).click()
  await navLink(page, 'Home').click()
  await expect(
    page
      .getByTestId('home-balance-amount')
      .getByRole('img', { name: '1,000,000 micro-helm' }),
  ).toBeVisible()
})

test('associates field errors and focuses the first invalid field', async ({
  page,
}) => {
  await createAndUnlock(page)
  await gotoSend(page)

  const recipient = page.getByLabel('To')
  const amount = page.getByLabel('Amount')
  await recipient.fill('not-hex')
  await amount.fill('0.25')
  await page.getByRole('button', { name: 'Review', exact: true }).click()

  await expect(recipient).toBeFocused()
  await expect(recipient).toHaveAttribute('aria-invalid', 'true')
  await expect(page.locator('#send-to-error')).toContainText(
    /64-character address/i,
  )

  await recipient.fill('cc'.repeat(32))
  await amount.fill('1.2345678')
  await page.getByRole('button', { name: 'Review', exact: true }).click()

  await expect(amount).toBeFocused()
  await expect(amount).toHaveAttribute('aria-invalid', 'true')
  await expect(page.locator('#send-amount-error')).toContainText(
    /Use up to 6 decimals/i,
  )
})

test('blocks a double click from broadcasting twice', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await preparePayment(page)
  await setStubMode(request, 'hang')

  await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.trim() === 'Send',
    )
    if (!(button instanceof HTMLButtonElement)) {
      throw new Error('Send button not found')
    }
    button.click()
    button.click()
  })
  await expect(
    page.getByRole('button', { name: 'Sending…' }),
  ).toBeVisible()

  await expect
    .poll(async () => (await getStubState(request)).transactionPosts)
    .toBe(1)
  await page.waitForTimeout(300)
  expect((await getStubState(request)).transactionPosts).toBe(1)
})

test('shows an unknown outcome with Activity as the safe next step', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await preparePayment(page)
  await setStubMode(request, 'unknown')

  await confirmPayment(page)
  await expect(
    page.getByRole('heading', { name: 'Outcome unknown' }),
  ).toBeVisible()
  await expect(page.getByText(/may have been accepted/i)).toBeVisible()
  await expect(page.getByText(/Don't retry this payment/i)).toBeVisible()
  await expect(
    page.getByText(/check Activity for confirmations/i),
  ).toBeVisible()

  await page.getByRole('link', { name: 'View activity' }).click()
  await expect(
    page.getByText('Outcome unknown', { exact: true }),
  ).toBeVisible()
  await expect(page.getByText(/Do not send it again/)).toBeVisible()
  await expect(
    page.getByRole('button', { name: /retry|rebroadcast/i }),
  ).toHaveCount(0)
})

test('shows a definitive rejection with safe next steps', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await preparePayment(page)
  await setStubMode(request, 'rejected')

  await confirmPayment(page)
  await expect(
    page.getByRole('heading', { name: 'Payment not sent' }),
  ).toBeVisible()
  await expect(
    page.getByText(/rejected the request as invalid/i),
  ).toBeVisible()
  await expect(page.getByText(/rejected by stub node/i)).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Send another' }),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Edit payment' }).click()
  await expect(
    page.getByRole('heading', { name: 'Send ɛ' }),
  ).toBeVisible()
  await expect(page.getByLabel('To')).toHaveValue(RECIPIENT)
  await expect(page.getByLabel('Amount')).toHaveValue('0.25')
})

test('returns to review when the UTXO set changes before signing', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await preparePayment(page)
  await setStubMode(request, 'success', { amount: 900_000 })

  await confirmPayment(page)
  await expect(page.getByText(/available UTXOs changed/i)).toBeVisible()
  expect((await getStubState(request)).transactionPosts).toBe(0)

  await navLink(page, 'Activity').click()
  await expect(page.getByText(/Received into/i)).toBeVisible()
})

test('invalidates a review when the connection profile is switched', async ({
  page,
}) => {
  await createAndUnlock(page)
  await preparePayment(page)

  await page.getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('switch', { name: 'Advanced mode' }).click()
  await navLink(page, 'Node').click()
  await page.getByRole('button', { name: 'Add node profile' }).click()
  await page.getByLabel('Profile name').fill('Second node')
  await page.getByLabel('Node URL').fill(STUB_URL)
  await page.getByLabel('Network label', { exact: true }).fill('helm-e2e-2')
  await page.getByRole('button', { name: 'Add profile' }).click()
  await expect(
    page.getByRole('group', { name: 'Review network' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Confirm and save' }).click()
  await expect(
    page.locator('li').filter({ hasText: 'Second node' }).getByText(
      'Network confirmed',
    ),
  ).toBeVisible()

  await navLink(page, 'Send').click()
  await expect(
    page.getByRole('heading', { name: 'Send ɛ' }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'You send' }),
  ).toHaveCount(0)
})

test('shows settlement credited work through confirmation and a status reorg', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await preparePayment(page, '0.25')
  await confirmPayment(page)
  await expect(
    page.getByRole('heading', { name: 'Payment sent' }),
  ).toBeVisible()
  expect((await getStubState(request)).transactionPosts).toBe(1)

  await navLink(page, 'Activity').click()
  await expect(
    page.getByRole('heading', { name: 'Activity', level: 1 }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Refresh activity' }).click()
  const pendingRow = page.getByRole('link', { name: /To cccccc…cccccc/ })
  await expect(pendingRow).toContainText('Pending')
  await pendingRow.focus()
  await page.keyboard.press('Enter')

  const dialog = page.getByRole('dialog', { name: 'Transaction details' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Credited work')).toBeVisible()
  await expect(dialog.getByText('Unavailable')).toBeVisible()
  await expect
    .poll(async () => (await getStubState(request)).settlementRequests)
    .toBe(1)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(pendingRow).toBeFocused()

  await setConfirmations(request, 2)
  await page.getByRole('button', { name: 'Refresh activity' }).click()
  await expect(page.getByText('Confirmed', { exact: true })).toBeVisible()
  await expect(page.getByText(/2 confirmations/)).toBeVisible()
  await pendingRow.click()
  const canonicalDialog = page.getByRole('dialog', {
    name: 'Transaction details',
  })
  await expect(canonicalDialog).toBeVisible()
  const { creditedWork } = await getStubState(request)
  await expect(canonicalDialog.getByText(creditedWork)).toBeVisible()
  await expect(
    canonicalDialog
      .locator('dt', { hasText: 'Confirmations' })
      .locator('..')
      .locator('dd'),
  ).toHaveText('2')
  await expect
    .poll(async () => (await getStubState(request)).settlementRequests)
    .toBe(2)
  await page.keyboard.press('Escape')
  await expect(canonicalDialog).toHaveCount(0)

  await setStubMode(request, 'orphaned')
  await page.getByRole('button', { name: 'Refresh activity' }).click()
  await expect(page.getByText('Orphaned', { exact: true })).toBeVisible()
  await expect(
    page.getByText(/This payment is not on the canonical chain/),
  ).toBeVisible()
  await pendingRow.click()
  const reorgDialog = page.getByRole('dialog', {
    name: 'Transaction details',
  })
  await expect(reorgDialog).toBeVisible()
  await expect(reorgDialog.getByText('Credited work')).toBeVisible()
  await expect(reorgDialog.getByText('Unavailable')).toBeVisible()
  await expect(
    reorgDialog.getByText(/This payment is not on the canonical chain/),
  ).toBeVisible()
  await expect
    .poll(async () => (await getStubState(request)).settlementRequests)
    .toBe(3)
})


test('requires the vault password before signing after a lock', async ({
  page,
}) => {
  await createAndUnlock(page)
  await preparePayment(page)

  await page.getByRole('button', { name: 'Lock wallet' }).click()
  await expect(
    page.getByRole('heading', { name: 'Unlock your wallet' }),
  ).toBeVisible()
  await page.getByLabel('Vault password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Send ɛ' }),
  ).toBeVisible()

  await expect(page.getByLabel('To')).toHaveValue('')
  await expect(page.getByLabel('Amount')).toHaveValue('')
  await expect(
    page.getByRole('heading', { name: 'You send' }),
  ).toHaveCount(0)
})
