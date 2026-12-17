import { expect, test } from './fixtures'
import {
  createAndUnlock,
  navLink,
  receiveAddress,
  resetStub,
  setMempool,
} from './helpers'
const ZERO_32 = '00'.repeat(32)
test.beforeEach(async ({ request }) => {
  await resetStub(request)
})
test('shows an unconfirmed mempool transaction as pending in Activity', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  const address = await receiveAddress(page)
  const output = {
    version: 1,
    amount: 2_000_000,
    data: ZERO_32,
    commitment: address,
  }
  await setMempool(request, [
    { transaction: { inputs: [], outputs: [output] }, fee: 0 },
  ])
  await navLink(page, 'Activity').click()
  const pendingRow = page.locator('li').filter({ hasText: 'In mempool' })
  await expect(pendingRow.getByText(/Received into/i)).toBeVisible()
  await expect(pendingRow.getByText('In mempool')).toBeVisible()
  await expect(pendingRow.getByText('Pending', { exact: true })).toBeVisible()
  await expect(
    pendingRow.getByRole('img', { name: '+2.00 helm' }),
  ).toBeVisible()
})
