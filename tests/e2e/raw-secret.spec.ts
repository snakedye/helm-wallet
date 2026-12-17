import { expect, test } from './fixtures'
import { PASSWORD, fillAndUnlock, heading, navLink, resetStub } from './helpers'
const SECRET = '11'.repeat(32)
const EXPECTED_ADDRESS =
  '6f51df77b0b1f6ad4175862113589244a0b9fd783f1ee67a3be17a40b4d7bac9'
test.beforeEach(async ({ request }) => {
  await resetStub(request)
})
test('restores a raw secret to its exact derived address', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Restore secret' }).click()
  await expect(heading(page, 'Restore from a raw secret')).toBeVisible()
  await page.getByLabel('Account name').fill('Imported')
  await page.getByLabel('Raw secret key').fill(SECRET)
  await page.getByLabel('New vault password').fill(PASSWORD)
  await page.getByLabel('Confirm password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Restore raw secret' }).click()
  await expect(heading(page, 'Wallet restored')).toBeVisible()
  await fillAndUnlock(page)
  await expect(heading(page, 'Home', 1)).toBeVisible()
  await navLink(page, 'Receive').click()
  await expect(page.getByTestId('receive-address')).toHaveText(EXPECTED_ADDRESS)
})
