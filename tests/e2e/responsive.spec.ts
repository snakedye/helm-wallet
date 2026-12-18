import { expect, test } from './fixtures'
import type { Locator } from '@playwright/test'
import {
  confirmNetworkBinding,
  createAndUnlock,
  expectFitsWidth,
  gotoSend,
  navLink,
  openAddNodeProfile,
  openNodeSettings,
  resetStub,
  saveWithoutNetwork,
  setStubMode,
  setStubNetwork,
  startNetworkConfirmation,
  submitAddProfile,
  undersizedTargets,
} from './helpers'

const WIDTHS = [320, 360, 390, 768, 1024, 1440]
const VIEWS = [
  'home',
  'send',
  'receive',
  'activity',
  'accounts',
  'settings',
  'node',
]

async function expectDetailsWithinBounds(container: Locator) {
  const fits = await container.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    return Array.from(element.querySelectorAll('dd')).every(
      (entry) => entry.getBoundingClientRect().right <= bounds.right + 1,
    )
  })
  expect(fits).toBe(true)
}
test.beforeEach(async ({ request }) => {
  await resetStub(request)
})
test('no view scrolls horizontally between 320px and 1440px', async ({
  page,
}) => {
  await createAndUnlock(page)
  await openNodeSettings(page)
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 })
    for (const view of VIEWS) {
      await page.evaluate((id) => {
        window.location.hash = `#/${id}`
      }, view)
      await page.waitForTimeout(150)
      await expectFitsWidth(
        page,
        `${view} at ${width}px overflows the viewport`,
      )
    }
  }
})
test('a long balance shrinks instead of overflowing the page', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await setStubMode(request, 'success', { amount: 123_456_789_012_345 })
  await page.getByRole('button', { name: 'Refresh balance' }).click()
  await expect(page.getByTestId('home-balance-amount')).toContainText(
    '123,456,789.012345',
  )
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 })
    await page.waitForTimeout(150)
    await expectFitsWidth(page, `the balance overflows at ${width}px`)
  }
})
test('custom profile review, confirmation, and mismatch fit a 375px phone', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await openNodeSettings(page)
  await openAddNodeProfile(page, 'Phone node', 'local')
  const review = await submitAddProfile(page)
  await expectFitsWidth(page, 'review network at 375px')
  await expectDetailsWithinBounds(review)
  const profileItem = await saveWithoutNetwork(page, 'Phone node')
  await expectFitsWidth(page, 'unbound profile at 375px')
  await startNetworkConfirmation(page, profileItem)
  await expectFitsWidth(page, 'review binding at 375px')
  await confirmNetworkBinding(page, profileItem)
  await expectFitsWidth(page, 'bound profile at 375px')
  await setStubNetwork(request, 'shared-genesis')
  await page.getByRole('button', { name: 'Check connection' }).click()
  const mismatch = page.getByRole('group', {
    name: 'Expected and reported network',
  })
  await expect(mismatch).toBeVisible()
  await expectFitsWidth(page, 'mismatch profile at 375px')
  await expectDetailsWithinBounds(mismatch)
  await navLink(page, 'Home').click()
  await expectFitsWidth(page, 'home mismatch at 375px')
  await gotoSend(page)
  await expectFitsWidth(page, 'send blocked at 375px')
})
test('every dialog stays inside a short landscape viewport', async ({
  page,
}) => {
  await createAndUnlock(page)
  await page.setViewportSize({ width: 667, height: 375 })
  await gotoSend(page)
  await page.getByRole('button', { name: 'Scan' }).click()
  const panel = page.getByRole('dialog', { name: 'Scan an address' })
  await expect(panel).toBeVisible()
  const geometry = await panel.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return {
      top: rect.top,
      bottom: rect.bottom,
      viewport: window.innerHeight,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      overflowY: getComputedStyle(element).overflowY,
    }
  })
  expect(geometry.top).toBeGreaterThanOrEqual(0)
  expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewport + 1)
  // Content taller than the panel has to stay reachable by scrolling.
  const fits = geometry.scrollHeight <= geometry.clientHeight + 1
  expect(
    fits || geometry.overflowY === 'auto' || geometry.overflowY === 'scroll',
  ).toBe(true)
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
})
test('touch targets in the shell are at least 44px on a phone', async ({
  page,
}) => {
  await createAndUnlock(page)
  await page.setViewportSize({ width: 360, height: 740 })
  const selector = 'header button, header a[href], main a[href], main button'
  const small = await undersizedTargets(page, selector, 44, true)
  expect(small).toEqual([])
})
