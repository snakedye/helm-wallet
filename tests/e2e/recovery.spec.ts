import { expect, test } from './fixtures'
import {
  confirmPayment,
  getStubState,
  navLink,
  resetStub,
  setStubMode,
  unlockAndPrepare,
  unlockExisting,
} from './helpers'
test.beforeEach(async ({ request }) => {
  await resetStub(request)
})
test('recovers an interrupted broadcast as outcome unknown', async ({
  page,
  request,
}) => {
  await unlockAndPrepare(page)
  await setStubMode(request, 'hang')
  await confirmPayment(page)
  await expect(page.getByRole('button', { name: 'Sending…' })).toBeVisible()
  await expect
    .poll(async () => (await getStubState(request)).transactionPosts)
    .toBe(1)
  await page.reload()
  await unlockExisting(page)
  await navLink(page, 'Activity').click()
  await expect(page.getByText('Outcome unknown', { exact: true })).toBeVisible()
  await expect(page.getByText(/Do not send it again/)).toBeVisible()
  await expect(
    page.getByRole('button', { name: /retry|rebroadcast/i }),
  ).toHaveCount(0)
})
