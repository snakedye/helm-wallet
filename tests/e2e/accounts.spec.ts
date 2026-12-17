import { expect, test } from './fixtures'
import { createAndUnlock, heading, receiveAddress, resetStub } from './helpers'
test.beforeEach(async ({ request }) => {
  await resetStub(request)
})
test('adds, selects, renames, and deletes a second account', async ({
  page,
}) => {
  await createAndUnlock(page)
  const firstAddress = await receiveAddress(page)
  await page.evaluate(() => {
    window.location.hash = '#/accounts'
  })
  await expect(heading(page, 'Accounts', 1)).toBeVisible()
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.getByLabel('Account name').fill('Second')
  await page.getByRole('button', { name: 'Create new account' }).click()
  const secondRadio = page.getByRole('radio', { name: /Second/ })
  await expect(secondRadio).toBeVisible()
  await secondRadio.check()
  await page.evaluate(() => {
    window.location.hash = '#/receive'
  })
  const secondAddress = (
    await page.getByTestId('receive-address').textContent()
  )?.trim()
  expect(secondAddress).toMatch(/^[0-9a-f]{64}$/)
  expect(secondAddress).not.toBe(firstAddress)
  await page.evaluate(() => {
    window.location.hash = '#/accounts'
  })
  await expect(heading(page, 'Accounts', 1)).toBeVisible()
  await page
    .locator('li')
    .filter({ hasText: 'Second' })
    .getByRole('button', { name: 'Rename' })
    .click()
  await page.getByLabel('New account name').fill('Renamed')
  await page.getByRole('button', { name: 'Save name' }).click()
  await expect(page.getByRole('radio', { name: /Renamed/ })).toBeVisible()
  await page
    .locator('li')
    .filter({ hasText: 'Renamed' })
    .getByRole('button', { name: /Account management for / })
    .click()
  await page.getByRole('button', { name: 'Remove account' }).click()
  await page.getByRole('button', { name: 'Remove account permanently' }).click()
  await expect(page.getByText('Renamed')).toHaveCount(0)
})
