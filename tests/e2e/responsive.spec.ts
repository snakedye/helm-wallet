import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import {
  STUB_URL,
  createAndUnlock,
  gotoSend,
  navLink,
  openNodeSettings,
  resetStub,
  setStubMode,
  setStubNetwork,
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

/** True when the page fits the viewport without a horizontal scrollbar. */
async function fitsWidth(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth + 1,
  )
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
      expect(
        await fitsWidth(page),
        `${view} at ${width}px overflows the viewport`,
      ).toBe(true)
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
    expect(
      await fitsWidth(page),
      `the balance overflows at ${width}px`,
    ).toBe(true)
  }
})

test('custom profile review, confirmation, and mismatch fit a 375px phone', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await openNodeSettings(page)

  await page.getByRole('button', { name: 'Add node profile' }).click()
  await page.getByLabel('Profile name').fill('Phone node')
  await page.getByLabel('Node URL').fill(STUB_URL)
  await page.getByLabel('Network label', { exact: true }).fill('local')
  await page.getByRole('button', { name: 'Add profile' }).click()
  const review = page.getByRole('group', { name: 'Review network' })
  await expect(review).toBeVisible()
  expect(await fitsWidth(page), 'review network at 375px').toBe(true)
  await expect(
    review.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      return Array.from(element.querySelectorAll('dd')).every(
        (entry) => entry.getBoundingClientRect().right <= bounds.right + 1,
      )
    }),
  ).resolves.toBe(true)

  await page.getByRole('button', { name: 'Save without network' }).click()
  const profileItem = page.locator('li').filter({ hasText: 'Phone node' })
  await expect(profileItem.getByText('Network not confirmed')).toBeVisible()
  expect(await fitsWidth(page), 'unbound profile at 375px').toBe(true)

  await profileItem.getByRole('button', { name: 'Confirm network' }).click()
  const bindingReview = page.getByRole('group', {
    name: 'Review network binding',
  })
  await expect(bindingReview).toBeVisible()
  expect(await fitsWidth(page), 'review binding at 375px').toBe(true)

  await page.getByRole('button', { name: 'Confirm and bind' }).click()
  await expect(profileItem.getByText('Network confirmed')).toBeVisible()
  expect(await fitsWidth(page), 'bound profile at 375px').toBe(true)

  await setStubNetwork(request, 'shared-genesis')
  await page.getByRole('button', { name: 'Check connection' }).click()
  const mismatch = page.getByRole('group', {
    name: 'Expected and reported network',
  })
  await expect(mismatch).toBeVisible()
  expect(await fitsWidth(page), 'mismatch profile at 375px').toBe(true)
  await expect(
    mismatch.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      return Array.from(element.querySelectorAll('dd')).every(
        (entry) => entry.getBoundingClientRect().right <= bounds.right + 1,
      )
    }),
  ).resolves.toBe(true)

  await navLink(page, 'Home').click()
  expect(await fitsWidth(page), 'home mismatch at 375px').toBe(true)
  await gotoSend(page)
  expect(await fitsWidth(page), 'send blocked at 375px').toBe(true)
})

test('every dialog stays inside a short landscape viewport', async ({ page }) => {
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

  const small = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll('header button, header a[href], main a[href], main button'),
    )
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => {
        const rect = element.getBoundingClientRect()
        return {
          label:
            element.getAttribute('aria-label') ??
            (element.textContent ?? '').trim().slice(0, 30),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }
      })
      .filter((target) => target.width < 44 || target.height < 44),
  )
  expect(small).toEqual([])
})
