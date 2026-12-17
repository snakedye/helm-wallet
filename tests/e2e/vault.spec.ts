import { expect, test } from '@playwright/test'

import {
  PASSWORD,
  createAndUnlock,
  navLink,
  receiveAddress,
  resetStub,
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
  await expect(
    page.getByRole('heading', { name: 'Unlock your wallet' }),
  ).toBeVisible()

  await unlockExisting(page)
  expect(await receiveAddress(page)).toBe(address)
})

test('downloads an encrypted backup and restores it after deletion', async ({
  page,
}) => {
  await createAndUnlock(page)
  const address = await receiveAddress(page)

  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()

  const downloadPromise = page.waitForEvent('download')
  await page
    .getByRole('button', { name: 'Download backup' })
    .click()
  const download = await downloadPromise
  const path = await download.path()
  expect(path).not.toBeNull()

  await page.getByRole('button', { name: 'Delete vault' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete this vault' })
  await dialog.getByLabel('Vault password').fill(PASSWORD)
  await dialog.getByLabel('Type DELETE to confirm').fill('DELETE')
  await dialog.getByRole('button', { name: 'Delete vault' }).click()
  await expect(
    page.getByRole('heading', { name: 'Set up Helm Wallet' }),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Restore backup' }).click()
  await expect(
    page.getByRole('heading', { name: 'Restore an encrypted backup' }),
  ).toBeVisible()
  await page.getByLabel('Backup file').setInputFiles(path!)
  await page.getByLabel('Backup password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Restore wallet' }).click()
  await expect(
    page.getByRole('heading', { name: 'Wallet restored' }),
  ).toBeVisible()

  await page.getByLabel('Vault password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
  await navLink(page, 'Home').click()
  expect(await receiveAddress(page)).toBe(address)
})

test('resets a locked vault without the password', async ({ page }) => {
  await createAndUnlock(page)
  await page.getByRole('button', { name: 'Lock' }).click()
  await expect(
    page.getByRole('heading', { name: 'Unlock your wallet' }),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Reset local wallet' }).click()
  const dialog = page.getByRole('dialog', { name: 'Reset local wallet' })
  await dialog.getByLabel('Type RESET to confirm').fill('RESET')
  await dialog.getByRole('button', { name: 'Reset local wallet' }).click()

  await expect(
    page.getByRole('heading', { name: 'Set up Helm Wallet' }),
  ).toBeVisible()
})
