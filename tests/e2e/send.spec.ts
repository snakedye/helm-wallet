import { expect, test } from './fixtures'
import {
  RECIPIENT,
  closeWithEscape,
  confirmPayment,
  createAndUnlock,
  expectCreditedWorkUnavailable,
  expectInvalidField,
  expectSettlementRequests,
  expectTextsVisible,
  fillAndUnlock,
  getStubState,
  gotoActivity,
  gotoSend,
  heading,
  navLink,
  openAddNodeProfile,
  openNodeSettings,
  openRowDialog,
  openTransactionDetails,
  resetStub,
  setConfirmations,
  setStubMode,
  submitAddProfile,
  submitPaymentWithMode,
  unlockAndPrepare,
} from './helpers'

test.beforeEach(async ({ request }) => {
  await resetStub(request)
})
test('prepares, submits, and confirms a payment', async ({ page, request }) => {
  await unlockAndPrepare(page, '0.25')
  await confirmPayment(page)
  await expect(heading(page, 'Payment sent')).toBeVisible()
  await expectTextsVisible(page, [
    /accepted by the wallet service/i,
    /not confirmed yet/i,
  ])
  await expect(page.getByText('Pending', { exact: true })).toBeVisible()
  expect((await getStubState(request)).transactionPosts).toBe(1)
  await setConfirmations(request, 1)
  await gotoActivity(page)
  await expect(page.getByText('Confirmed', { exact: true })).toBeVisible()
  await expect(page.getByText(/1 confirmation/)).toBeVisible()
})
test('shows incoming funds in Activity', async ({ page }) => {
  await createAndUnlock(page)
  await gotoActivity(page)
  await expect(page.getByText(/Received into/i)).toBeVisible()
  await expect(page.getByRole('img', { name: '+1.00 helm' })).toBeVisible()
  await expect(page.getByText('In balance')).toBeVisible()
})
test('raises the fee with the slider and records it in activity details', async ({
  page,
}) => {
  await createAndUnlock(page)
  await gotoSend(page)
  await page.getByLabel('To').fill(RECIPIENT)
  await page.getByLabel('Amount').fill('0.25')
  const slider = page.getByRole('slider', { name: 'Fee rate' })
  await expect(slider).toBeEnabled()
  const feeImage = page.getByTestId('send-fee-amount').getByRole('img')
  const suggested = await feeImage.getAttribute('aria-label')
  await slider.focus()
  await slider.press('ArrowRight')
  await expect(slider).toHaveAttribute('aria-valuetext', /^Max/)
  const raised = await feeImage.getAttribute('aria-label')
  expect(raised).not.toBe(suggested)
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(heading(page, 'You send')).toBeVisible()
  const detailLabel = (label: string) =>
    page
      .locator('dt', { hasText: label })
      .locator('..')
      .getByRole('img')
      .getAttribute('aria-label')
  const feeLabel = await detailLabel('Fee')
  const totalLabel = await detailLabel('Total')
  expect(feeLabel).not.toBeNull()
  expect(totalLabel).not.toBeNull()
  await confirmPayment(page)
  const dialog = await openTransactionDetails(page, /To cccccc/)
  await expect(dialog.getByRole('img', { name: feeLabel! })).toBeVisible()
  await expect(dialog.getByRole('img', { name: totalLabel! })).toBeVisible()
})
test('opens transaction details and switches the base unit', async ({
  page,
}) => {
  await createAndUnlock(page)
  const dialog = await openTransactionDetails(page, /Received into/i)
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
  await expectInvalidField(
    page,
    recipient,
    'send-to-error',
    /64-character address/i,
  )
  await recipient.fill(RECIPIENT)
  await amount.fill('1.2345678')
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expectInvalidField(
    page,
    amount,
    'send-amount-error',
    /Use up to 6 decimals/i,
  )
})
test('blocks a double click from broadcasting twice', async ({
  page,
  request,
}) => {
  await unlockAndPrepare(page)
  await setStubMode(request, 'hang')
  await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.trim() === 'Send',
    )
    if (!(button instanceof HTMLButtonElement))
      throw new Error('Send button not found')
    button.click()
    button.click()
  })
  await expect(page.getByRole('button', { name: 'Sending…' })).toBeVisible()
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
  await submitPaymentWithMode(page, request, 'unknown')
  await expect(heading(page, 'Outcome unknown')).toBeVisible()
  await expectTextsVisible(page, [
    /may have been accepted/i,
    /Don't retry this payment/i,
    /check Activity for confirmations/i,
  ])
  await page.getByRole('link', { name: 'View activity' }).click()
  await expect(page.getByText('Outcome unknown', { exact: true })).toBeVisible()
  await expect(page.getByText(/Do not send it again/)).toBeVisible()
  await expect(
    page.getByRole('button', { name: /retry|rebroadcast/i }),
  ).toHaveCount(0)
})
test('rejects a send after the node loses its last peer', async ({
  page,
  request,
}) => {
  await submitPaymentWithMode(page, request, 'no-peers')
  await expect(heading(page, 'Payment not sent')).toBeVisible()
  await expect(page.getByText(/has no connected peers/i)).toBeVisible()
  expect((await getStubState(request)).transactionPosts).toBe(0)

  const dialog = await openTransactionDetails(page, /To cccccc/)
  await expect(dialog.getByText('Rejected', { exact: true })).toBeVisible()
  await expect(dialog.getByText(/has no connected peers/i)).toBeVisible()
  await expect(dialog.getByText('Pending', { exact: true })).toHaveCount(0)
})
test('discards a pending send that the node no longer knows on refresh', async ({
  page,
  request,
}) => {
  await submitPaymentWithMode(page, request, 'success')
  await expect(heading(page, 'Payment sent')).toBeVisible()
  await gotoActivity(page)
  const row = page.getByRole('link', { name: /To cccccc/ })
  const refresh = page.getByRole('button', { name: 'Refresh activity' })
  await expect(row.getByText('Pending', { exact: true })).toBeVisible()
  await refresh.click()
  await expect(refresh).toBeEnabled()
  await expect(row).toBeVisible()

  await setStubMode(request, 'missing-transaction')
  await refresh.click()
  await expect(row).toHaveCount(0)
  expect((await getStubState(request)).transactionPosts).toBe(1)
})
test('shows a definitive rejection with safe next steps', async ({
  page,
  request,
}) => {
  await submitPaymentWithMode(page, request, 'rejected')
  await expect(heading(page, 'Payment not sent')).toBeVisible()
  await expectTextsVisible(page, [
    /rejected the request as invalid/i,
    /rejected by stub node/i,
  ])
  await expect(page.getByRole('button', { name: 'Send another' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit payment' }).click()
  await expect(heading(page, 'Send helm')).toBeVisible()
  await expect(page.getByLabel('To')).toHaveValue(RECIPIENT)
  await expect(page.getByLabel('Amount')).toHaveValue('0.25')
})
test('returns to review when the UTXO set changes before signing', async ({
  page,
  request,
}) => {
  await submitPaymentWithMode(page, request, 'success', { amount: 900_000 })
  await expect(page.getByText(/available UTXOs changed/i)).toBeVisible()
  expect((await getStubState(request)).transactionPosts).toBe(0)
  await navLink(page, 'Activity').click()
  await expect(page.getByText(/Received into/i)).toBeVisible()
})
test('invalidates a review when the connection profile is switched', async ({
  page,
}) => {
  await unlockAndPrepare(page)
  await openNodeSettings(page)
  await openAddNodeProfile(page, 'Second node', 'helm-e2e-2')
  await submitAddProfile(page)
  await page.getByRole('button', { name: 'Confirm and save' }).click()
  const secondNode = page.locator('li').filter({ hasText: 'Second node' })
  await expect(secondNode.getByText('Network confirmed')).toBeVisible()
  await navLink(page, 'Send').click()
  await expect(heading(page, 'Send helm')).toBeVisible()
  await expect(heading(page, 'You send')).toHaveCount(0)
})
test('shows settlement credited work through confirmation and a status reorg', async ({
  page,
  request,
}) => {
  await unlockAndPrepare(page, '0.25')
  await confirmPayment(page)
  await expect(heading(page, 'Payment sent')).toBeVisible()
  expect((await getStubState(request)).transactionPosts).toBe(1)
  await gotoActivity(page)
  const pendingRow = page.getByRole('link', { name: /To cccccc…cccccc/ })
  await expect(pendingRow).toContainText('Pending')
  const dialog = await openRowDialog(page, pendingRow, true)
  await expectCreditedWorkUnavailable(dialog)
  await expectSettlementRequests(request, 1)
  await closeWithEscape(page, dialog)
  await expect(pendingRow).toBeFocused()
  await setConfirmations(request, 2)
  await page.getByRole('button', { name: 'Refresh activity' }).click()
  await expect(page.getByText('Confirmed', { exact: true })).toBeVisible()
  await expect(page.getByText(/2 confirmations/)).toBeVisible()
  const canonicalDialog = await openRowDialog(page, pendingRow)
  const { creditedWork } = await getStubState(request)
  await expect(canonicalDialog.getByText(creditedWork)).toBeVisible()
  await expect(
    canonicalDialog
      .locator('dt', { hasText: 'Confirmations' })
      .locator('..')
      .locator('dd'),
  ).toHaveText('2')
  await expectSettlementRequests(request, 2)
  await closeWithEscape(page, canonicalDialog)
  await setStubMode(request, 'orphaned')
  await page.getByRole('button', { name: 'Refresh activity' }).click()
  await expect(page.getByText('Orphaned', { exact: true })).toBeVisible()
  await expect(
    page.getByText(/This payment is not on the canonical chain/),
  ).toBeVisible()
  const reorgDialog = await openRowDialog(page, pendingRow)
  await expectCreditedWorkUnavailable(reorgDialog)
  await expect(
    reorgDialog.getByText(/This payment is not on the canonical chain/),
  ).toBeVisible()
  await expectSettlementRequests(request, 3)
})
test('requires the vault password before signing after a lock', async ({
  page,
}) => {
  await unlockAndPrepare(page)
  await page.getByRole('button', { name: 'Lock wallet' }).click()
  await expect(heading(page, 'Unlock your wallet')).toBeVisible()
  await fillAndUnlock(page)
  await expect(heading(page, 'Send helm')).toBeVisible()
  await expect(page.getByLabel('To')).toHaveValue('')
  await expect(page.getByLabel('Amount')).toHaveValue('')
  await expect(heading(page, 'You send')).toHaveCount(0)
})
