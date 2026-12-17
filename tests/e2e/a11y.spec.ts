import AxeBuilder from '@axe-core/playwright'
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
  unlockExisting,
} from './helpers'

test.beforeEach(async ({ request }) => {
  await resetStub(request)
})

async function expectNoSeriousViolations(
  page: Page,
  include?: string,
): Promise<void> {
  await page.mouse.move(0, 0)
  await page.waitForTimeout(200)
  // Loaded content fades in. Scanning mid-animation reports a contrast
  // violation for text that is only temporarily translucent, so wait for
  // loading and finite animations to settle before running axe.
  await page.waitForFunction(() => {
    if (document.querySelector('[aria-busy="true"]') !== null) {
      return false
    }
    return document.getAnimations().every((animation) => {
      const timing = animation.effect?.getTiming()
      return timing?.iterations === Infinity || animation.playState !== 'running'
    })
  })
  const builder = new AxeBuilder({ page })
  if (include !== undefined) {
    builder.include(include)
  }
  const results = await builder.analyze()
  const violations = results.violations.filter(
    (violation) =>
      violation.impact === 'serious' || violation.impact === 'critical',
  )
  expect(
    violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => node.target),
    })),
  ).toEqual([])
}

test('onboarding has no serious axe violations', async ({ page }) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Set up Helm Wallet' }),
  ).toBeVisible()
  const setup = await page
    .getByRole('heading', { name: 'Set up Helm Wallet' })
    .boundingBox()
  expect(setup?.width).toBeGreaterThan(300)
  await expectNoSeriousViolations(page)
})

test('core views have no serious axe violations', async ({ page }) => {
  await createAndUnlock(page)
  await expectNoSeriousViolations(page)

  await gotoSend(page)
  await expectNoSeriousViolations(page)

  await navLink(page, 'Receive').click()
  await expect(
    page.getByRole('heading', { name: 'Receive ɛ' }),
  ).toBeVisible()
  await expectNoSeriousViolations(page)

  await navLink(page, 'Activity').click()
  await expect(
    page.getByRole('heading', { name: 'Activity', level: 1 }),
  ).toBeVisible()
  await expectNoSeriousViolations(page)

  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(
    page.getByRole('heading', { name: 'Settings', level: 1 }),
  ).toBeVisible()
  await expectNoSeriousViolations(page)
})

test('accounts and settings expose deliberate management and recovery-first order', async ({
  page,
}) => {
  await createAndUnlock(page)

  await page.getByRole('button', { name: /Account 1/ }).click()
  await page.getByRole('link', { name: 'Add account' }).click()
  await expect(
    page.getByRole('heading', { name: 'Accounts', level: 1 }),
  ).toBeVisible()

  const management = page
    .getByRole('button', { name: /Account management for / })
    .first()
  await management.focus()
  await page.keyboard.press('Enter')
  await expect(management).toHaveAttribute('aria-expanded', 'true')
  await expect(management).toBeFocused()
  await expect(
    page.getByRole('button', { name: 'Show private key' }).first(),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Remove account' }).first(),
  ).toBeVisible()
  await expectNoSeriousViolations(page)

  await page
    .getByRole('button', { name: 'Show private key' })
    .first()
    .click()
  const keyDialog = page.getByRole('dialog', { name: 'Show private key' })
  await expect(keyDialog).toBeVisible()
  await expect(keyDialog.getByLabel('Vault password')).toBeFocused()
  await expect(page.getByTestId('revealed-secret')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(keyDialog).toHaveCount(0)
  await expect(management).toBeFocused()

  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(
    page.getByRole('heading', { name: 'Encrypted backup' }),
  ).toBeVisible()

  const headings = await page
    .locator('main h2')
    .evaluateAll((elements) => elements.map((element) => element.textContent?.trim()))
  const recovery = headings.indexOf('Encrypted backup')
  const appearance = headings.indexOf('Appearance')
  const advanced = headings.indexOf('Advanced mode')
  const danger = headings.indexOf('Danger zone')
  expect(recovery).toBeGreaterThanOrEqual(0)
  expect(appearance).toBeGreaterThan(recovery)
  expect(advanced).toBeGreaterThan(appearance)
  expect(danger).toBeGreaterThan(advanced)
  expect(headings).not.toContain('Connection details')
  await expectNoSeriousViolations(page)

  await page.setViewportSize({ width: 320, height: 900 })
  const backupHelp = page.getByRole('button', { name: 'About encrypted backups' })
  await backupHelp.focus()
  await page.keyboard.press('Enter')
  await expect(backupHelp).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByText(/there is no recovery key/i)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(backupHelp).toHaveAttribute('aria-expanded', 'false')
  await expect(backupHelp).toBeFocused()
  await backupHelp.click()
  await expect(backupHelp).toHaveAttribute('aria-expanded', 'true')
  const reflowsAt320 = await page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth + 1,
  )
  expect(reflowsAt320).toBe(true)
  await page.getByRole('main').getByRole('heading', { name: 'Settings', exact: true, level: 2 }).click()
  await expect(backupHelp).toHaveAttribute('aria-expanded', 'false')

  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  await page.setViewportSize({ width: 640, height: 900 })
  const reflowsAt200 = await page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth + 1,
  )
  expect(reflowsAt200).toBe(true)
})

test('node profiles, review states, and mismatch have no serious axe violations', async ({
  page,
  request,
}) => {
  await createAndUnlock(page)
  await openNodeSettings(page)
  await expectNoSeriousViolations(page)

  // Reload between the add-profile form and later scans so each state is
  // analyzed in a fresh document.
  await unlockExisting(page)
  await openNodeSettings(page)
  await page.getByRole('button', { name: 'Add node profile' }).click()
  await page.getByLabel('Profile name').fill('Accessible node')
  await page.getByLabel('Node URL').fill(STUB_URL)
  await page.getByLabel('Network label', { exact: true }).fill('local')
  // Full-document axe analysis crashes Firefox's content process on this
  // form state. Scan the form subtree explicitly instead of skipping it.
  await expectNoSeriousViolations(page, 'form')
  await page.getByRole('button', { name: 'Add profile' }).click()
  await expect(
    page.getByRole('group', { name: 'Review network' }),
  ).toBeVisible()
  await expectNoSeriousViolations(page, 'form')
  await page.getByRole('button', { name: 'Save without network' }).click()
  await expect(
    page
      .locator('li')
      .filter({ hasText: 'Accessible node' })
      .getByText('Network not confirmed'),
  ).toBeVisible()

  await unlockExisting(page)
  await openNodeSettings(page)
  const profileItem = page.locator('li').filter({ hasText: 'Accessible node' })
  await expect(profileItem.getByText('Network not confirmed')).toBeVisible()
  await expectNoSeriousViolations(page)

  await profileItem.getByRole('button', { name: 'Confirm network' }).click()
  await expect(
    page.getByRole('group', { name: 'Review network binding' }),
  ).toBeVisible()
  await expectNoSeriousViolations(page)

  await page.getByRole('button', { name: 'Confirm and bind' }).click()
  await expect(profileItem.getByText('Network confirmed')).toBeVisible()
  await expectNoSeriousViolations(page)

  await setStubMode(request, 'syncing')
  await page.getByRole('button', { name: 'Check connection' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: 'Syncing' }),
  ).toBeVisible()
  await expectNoSeriousViolations(page)

  await setStubNetwork(request, 'shared-genesis')
  await page.getByRole('button', { name: 'Check connection' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: 'Network mismatch' }),
  ).toBeVisible()
  await expectNoSeriousViolations(page)
})

test('transaction details traps focus inside the modal and restores it on close', async ({
  page,
}) => {
  await createAndUnlock(page)
  await navLink(page, 'Activity').click()
  await page.getByRole('button', { name: 'Refresh activity' }).click()
  const trigger = page.getByRole('link', { name: /Received into/i })
  await expect(trigger).toBeVisible()
  await trigger.focus()
  await page.keyboard.press('Enter')

  const dialog = page.getByRole('dialog', { name: 'Transaction details' })
  await expect(dialog).toBeVisible()
  await expect(
    dialog.getByRole('button', { name: 'Close transaction details' }),
  ).toBeFocused()

  await dialog.focus()
  await page.keyboard.press('Tab')
  await expect(
    dialog.getByRole('button', { name: 'Close transaction details' }),
  ).toBeFocused()
  await dialog.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Copy hash' })).toBeFocused()

  const focusIsInsideDialog = () =>
    page.evaluate(() => {
      const active = document.activeElement
      return (
        active instanceof Element && active.closest('[role="dialog"]') !== null
      )
    })
  for (let index = 0; index < 6; index += 1) {
    await page.keyboard.press('Tab')
    expect(await focusIsInsideDialog()).toBe(true)
  }
  await page.keyboard.press('Shift+Tab')
  expect(await focusIsInsideDialog()).toBe(true)

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('dark theme has no serious axe violations', async ({ page }) => {
  await createAndUnlock(page)
  await page.getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Dark', exact: true }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await navLink(page, 'Home').click()
  await expectNoSeriousViolations(page)
})

test('supports skip navigation, reduced motion, 200% text, and tap targets', async ({
  page,
}) => {
  await createAndUnlock(page)

  const smallTargets = await page.evaluate(() =>
    Array.from(document.querySelectorAll('button, a[href]'))
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => {
        const rect = element.getBoundingClientRect()
        return {
          text: (element.textContent ?? '').trim().slice(0, 40),
          width: rect.width,
          height: rect.height,
        }
      })
      .filter((target) => target.width < 24 || target.height < 24),
  )
  expect(smallTargets).toEqual([])

  await page.emulateMedia({ reducedMotion: 'reduce' })
  const duration = await page
    .getByRole('button', { name: 'Lock wallet' })
    .evaluate((element) => getComputedStyle(element).transitionDuration)
  const milliseconds = duration.endsWith('ms')
    ? Number.parseFloat(duration)
    : Number.parseFloat(duration) * 1000
  expect(milliseconds).toBeLessThanOrEqual(1)

  await page.evaluate(() => {
    document.body.tabIndex = -1
    document.body.focus()
  })
  await page.keyboard.press('Tab')
  const skipLink = page.getByRole('link', { name: 'Skip to content' })
  await expect(skipLink).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#main-content')).toBeFocused()

  await page.setViewportSize({ width: 640, height: 900 })
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  const overflows = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth + 1,
  )
  expect(overflows).toBe(false)
})
