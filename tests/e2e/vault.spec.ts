import { expect, test } from './fixtures'
import {
  backupDeleteAndRestore,
  createAndUnlock,
  heading,
  receiveAddress,
  resetStub,
  resetLockedVault,
  unlockExisting,
} from './helpers'
test.beforeEach(async ({ request }) => {
  await resetStub(request)
})
test('creates, locks, reloads, and unlocks a vault', async ({ page }) => {
  await createAndUnlock(page)
  const address = await receiveAddress(page)
  expect(address).toMatch(/^[0-9a-f]{64}$/)
  await page.getByRole('button', { name: 'Lock' }).click()
  await expect(heading(page, 'Unlock your wallet')).toBeVisible()
  await unlockExisting(page)
  expect(await receiveAddress(page)).toBe(address)
})
test('downloads an encrypted backup and restores it after deletion', async ({
  page,
}) => {
  await createAndUnlock(page)
  const address = await receiveAddress(page)
  await backupDeleteAndRestore(page, address)
})
test('resets a locked vault without the password', async ({ page }) => {
  await createAndUnlock(page)
  await resetLockedVault(page)
})
