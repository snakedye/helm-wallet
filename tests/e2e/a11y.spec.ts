import { expect, test } from './fixtures'
import {
  checkConnectionStatus,
  confirmNetworkBinding,
  createAndUnlock,
  expectFitsWidth,
  expectNoSeriousViolations,
  focusIsInsideDialog,
  gotoActivity,
  gotoReceive,
  gotoSend,
  gotoSettings,
  heading,
  navLink,
  openAddNodeProfile,
  openNodeSettings,
  openRowDialog,
  resetStub,
  saveWithoutNetwork,
  setStubMode,
  setStubNetwork,
  startNetworkConfirmation,
  submitAddProfile,
  undersizedTargets,
  unlockExisting,
} from './helpers'

test.beforeEach(async ({ request }) => {
  await resetStub(request)
})
test('onboarding has no serious axe violations', async ({ page }) => {
  await page.goto('/')
  const setupHeading = heading(page, 'Set up Helm Wallet')
  await expect(setupHeading).toBeVisible()
  const setup = await setupHeading.boundingBox()
  expect(setup?.width).toBeGreaterThan(300)
  await expectNoSeriousViolations(page)
})
test('core views have no serious axe violations', async ({ page }) => {
  await createAndUnlock(page)
  await expectNoSeriousViolations(page)
  await gotoSend(page)
  await expectNoSeriousViolations(page)
  await gotoReceive(page)
  await expectNoSeriousViolations(page)
  await gotoActivity(page, false)
  await expectNoSeriousViolations(page)
  await gotoSettings(page)
  await expectNoSeriousViolations(page)
})
test('accounts and settings expose deliberate management and recovery-first order', async ({
  page,
}) => {
  await createAndUnlock(page)
  await page.getByRole('button', { name: /Account 1/ }).click()
  await page.getByRole('link', { name: 'Add account' }).click()
  await expect(heading(page, 'Accounts', 1)).toBeVisible()
  const management = page
    .getByRole('button', { name: /Account management for / })
    .first()
  await management.focus()
  await page.keyboard.press('Enter')
  await expect(management).toHaveAttribute('aria-expanded', 'true')
  await expect(management).toBeFocused()
  const showKey = page.getByRole('button', { name: 'Show private key' }).first()
  await expect(showKey).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Remove account' }).first(),
  ).toBeVisible()
  await expectNoSeriousViolations(page)
  await showKey.click()
  const keyDialog = page.getByRole('dialog', { name: 'Show private key' })
  await expect(keyDialog).toBeVisible()
  await expect(keyDialog.getByLabel('Vault password')).toBeFocused()
  await expect(page.getByTestId('revealed-secret')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(keyDialog).toHaveCount(0)
  await expect(management).toBeFocused()
  await gotoSettings(page)
  await expect(heading(page, 'Encrypted backup')).toBeVisible()
  const headings = await page
    .locator('main h2')
    .evaluateAll((elements) =>
      elements.map((element) => element.textContent?.trim()),
    )
  const order = [
    'Encrypted backup',
    'Appearance',
    'Advanced mode',
    'Danger zone',
  ].map((label) => headings.indexOf(label))
  expect(order[0]).toBeGreaterThanOrEqual(0)
  expect(order[1]).toBeGreaterThan(order[0])
  expect(order[2]).toBeGreaterThan(order[1])
  expect(order[3]).toBeGreaterThan(order[2])
  expect(headings).not.toContain('Connection details')
  await expectNoSeriousViolations(page)
  await page.setViewportSize({ width: 320, height: 900 })
  const backupHelp = page.getByRole('button', {
    name: 'About encrypted backups',
  })
  await backupHelp.focus()
  await page.keyboard.press('Enter')
  await expect(backupHelp).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByText(/there is no recovery key/i)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(backupHelp).toHaveAttribute('aria-expanded', 'false')
  await expect(backupHelp).toBeFocused()
  await backupHelp.click()
  await expect(backupHelp).toHaveAttribute('aria-expanded', 'true')
  await expectFitsWidth(page)
  await page
    .getByRole('main')
    .getByRole('heading', { name: 'Settings', exact: true, level: 2 })
    .click()
  await expect(backupHelp).toHaveAttribute('aria-expanded', 'false')
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  await page.setViewportSize({ width: 640, height: 900 })
  await expectFitsWidth(page)
})
test('node profiles, review states, and mismatch have no serious axe violations', async ({
  page,
  request,
}) => {
  test.setTimeout(60_000)
  await createAndUnlock(page)
  await openNodeSettings(page)
  await expectNoSeriousViolations(page)
  // Reload between the add-profile form and later scans so each state is
  // analyzed in a fresh document.
  await unlockExisting(page)
  await openNodeSettings(page)
  await openAddNodeProfile(page, 'Accessible node', 'local')
  // Full-document axe analysis crashes Firefox's content process on this
  // form state. Scan the form subtree explicitly instead of skipping it.
  await expectNoSeriousViolations(page, 'form')
  await submitAddProfile(page)
  await expectNoSeriousViolations(page, 'form')
  await saveWithoutNetwork(page, 'Accessible node')
  await unlockExisting(page)
  await openNodeSettings(page)
  const profileItem = page.locator('li').filter({ hasText: 'Accessible node' })
  await expect(profileItem.getByText('Network not confirmed')).toBeVisible()
  await expectNoSeriousViolations(page)
  await startNetworkConfirmation(page, profileItem)
  await expectNoSeriousViolations(page)
  await confirmNetworkBinding(page, profileItem)
  await expectNoSeriousViolations(page)
  await setStubMode(request, 'syncing')
  await checkConnectionStatus(page, 'Syncing')
  await expectNoSeriousViolations(page)
  await setStubNetwork(request, 'shared-genesis')
  await checkConnectionStatus(page, 'Network mismatch')
  await expectNoSeriousViolations(page)
})
test('transaction details traps focus inside the modal and restores it on close', async ({
  page,
}) => {
  await createAndUnlock(page)
  await gotoActivity(page)
  const trigger = page.getByRole('link', { name: /Received into/i })
  await expect(trigger).toBeVisible()
  const dialog = await openRowDialog(page, trigger, true)
  const close = dialog.getByRole('button', {
    name: 'Close transaction details',
  })
  await expect(close).toBeFocused()
  await dialog.focus()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await dialog.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Copy hash' })).toBeFocused()
  for (let index = 0; index < 6; index += 1) {
    await page.keyboard.press('Tab')
    expect(await focusIsInsideDialog(page)).toBe(true)
  }
  await page.keyboard.press('Shift+Tab')
  expect(await focusIsInsideDialog(page)).toBe(true)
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
  expect(await undersizedTargets(page, 'button, a[href]', 24)).toEqual([])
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
  await expectFitsWidth(page)
})
