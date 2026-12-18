import { expect } from '@playwright/test'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import {
  confirmPayment,
  fillAndUnlock,
  heading,
  preparePayment,
  transactionDialog,
} from './pages'
import { PASSWORD, getStubState, setStubMode } from './stub-api'

export * from './stub-api'
export * from './pages'

async function unlockForm(page: Page): Promise<void> {
  await expect(heading(page, 'Unlock your wallet')).toBeVisible()
  await fillAndUnlock(page)
  await expect(heading(page, 'Home', 1)).toBeVisible()
}
export async function createAndUnlock(page: Page): Promise<void> {
  await page.goto('/')
  await expect(heading(page, 'Set up Helm Wallet')).toBeVisible()
  await page.getByLabel('Vault password').fill(PASSWORD)
  await page.getByLabel('Confirm password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Create wallet' }).click()
  await expect(heading(page, 'Wallet created')).toBeVisible()
  await unlockForm(page)
}
export async function unlockExisting(page: Page): Promise<void> {
  await page.goto('/')
  await unlockForm(page)
}
export async function unlockAndPrepare(
  page: Page,
  amount = '0.25',
): Promise<void> {
  await createAndUnlock(page)
  await preparePayment(page, amount)
}
export async function submitPaymentWithMode(
  page: Page,
  request: APIRequestContext,
  mode: string,
  extra: { amount?: number; confirmations?: number } = {},
): Promise<void> {
  await unlockAndPrepare(page)
  await setStubMode(request, mode, extra)
  await confirmPayment(page)
}
export async function expectSettlementRequests(
  request: APIRequestContext,
  count: number,
): Promise<void> {
  await expect
    .poll(async () => (await getStubState(request)).settlementRequests)
    .toBe(count)
}
export async function expectCreditedWorkUnavailable(
  dialog: Locator,
): Promise<void> {
  await expect(dialog.getByText('Credited work')).toBeVisible()
  await expect(dialog.getByText('Unavailable')).toBeVisible()
}
export async function openRowDialog(
  page: Page,
  row: Locator,
  viaKeyboard = false,
): Promise<Locator> {
  if (viaKeyboard) {
    await row.focus()
    await page.keyboard.press('Enter')
  } else {
    await row.click()
  }
  const dialog = transactionDialog(page)
  await expect(dialog).toBeVisible()
  return dialog
}
export async function closeWithEscape(
  page: Page,
  dialog: Locator,
): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
}
export async function expectTextsVisible(
  page: Page,
  texts: Array<string | RegExp>,
): Promise<void> {
  for (const text of texts) {
    await expect(page.getByText(text)).toBeVisible()
  }
}
