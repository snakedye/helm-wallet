import { expect, test } from './fixtures'
import {
  createAndUnlock,
  deleteVault,
  fillAndUnlock,
  gotoSend,
  heading,
  navLink,
  resetStub,
} from './helpers'
test.beforeEach(async ({ request }) => {
  await resetStub(request)
})
test('shows offline states and disables payment preparation', async ({
  page,
}) => {
  await createAndUnlock(page)
  await page.context().setOffline(true)
  await gotoSend(page)
  await expect(
    page.getByText(/You're offline. Sending is paused/i),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Review', exact: true }),
  ).toBeDisabled()
  await navLink(page, 'Activity').click()
  await expect(
    page.getByText(/Confirmation checks and balance refresh are paused/),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Refresh activity' }),
  ).toBeDisabled()
  await page.context().setOffline(false)
})
test('propagates lock and deletion across tabs', async ({ context, page }) => {
  await createAndUnlock(page)
  const second = await context.newPage()
  await second.goto('/')
  await expect(heading(second, 'Unlock your wallet')).toBeVisible()
  await fillAndUnlock(second)
  await expect(heading(second, 'Home', 1)).toBeVisible()
  await page.getByRole('button', { name: 'Lock wallet' }).click()
  await expect(heading(second, 'Unlock your wallet')).toBeVisible()
  await fillAndUnlock(page)
  await expect(heading(page, 'Home', 1)).toBeVisible()
  await navLink(page, 'Settings').click()
  await deleteVault(page)
  await expect(heading(second, 'Set up Helm Wallet')).toBeVisible()
})
