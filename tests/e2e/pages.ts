import AxeBuilder from '@axe-core/playwright'
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { PASSWORD, RECIPIENT, STUB_URL } from './stub-api'

export async function expectNoSeriousViolations(
  page: Page,
  include?: string,
): Promise<void> {
  await page.mouse.move(0, 0)
  await page.waitForTimeout(200)
  // Wait for loading and finite fade animations to settle before running axe.
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-busy="true"]') === null &&
      document.getAnimations().every((animation) => {
        const timing = animation.effect?.getTiming()
        return (
          timing?.iterations === Infinity || animation.playState !== 'running'
        )
      }),
  )
  const builder = new AxeBuilder({ page })
  if (include !== undefined) builder.include(include)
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
export async function undersizedTargets(
  page: Page,
  selector: string,
  minimum: number,
  round = false,
): Promise<Array<{ label: string; width: number; height: number }>> {
  return page.evaluate(
    ({ selector, minimum, round }) =>
      Array.from(document.querySelectorAll<HTMLElement>(selector))
        .filter((element) => element.getClientRects().length > 0)
        .map((element) => {
          const rect = element.getBoundingClientRect()
          return {
            label:
              element.getAttribute('aria-label') ??
              (element.textContent ?? '').trim().slice(0, 40),
            width: round ? Math.round(rect.width) : rect.width,
            height: round ? Math.round(rect.height) : rect.height,
          }
        })
        .filter((target) => target.width < minimum || target.height < minimum),
    { selector, minimum, round },
  )
}
export function focusIsInsideDialog(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const active = document.activeElement
    return (
      active instanceof Element && active.closest('[role="dialog"]') !== null
    )
  })
}
export const heading = (page: Page, name: string, level?: number): Locator =>
  page.getByRole('heading', { name, level })
export const navLink = (page: Page, name: string): Locator =>
  page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name, exact: true })
export const transactionDialog = (page: Page): Locator =>
  page.getByRole('dialog', { name: 'Transaction details' })
export async function expectFitsWidth(
  page: Page,
  message?: string,
): Promise<void> {
  const fits = await page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth + 1,
  )
  expect(fits, message).toBe(true)
}
export async function fillAndUnlock(page: Page): Promise<void> {
  await page.getByLabel('Vault password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
}
export async function gotoSend(page: Page): Promise<void> {
  await navLink(page, 'Send').click()
  await expect(heading(page, 'Send helm', 2)).toBeVisible()
}
export async function gotoSettings(page: Page): Promise<void> {
  await navLink(page, 'Settings').click()
  await expect(heading(page, 'Settings', 1)).toBeVisible()
}
export async function gotoActivity(page: Page, refresh = true): Promise<void> {
  await navLink(page, 'Activity').click()
  await expect(heading(page, 'Activity', 1)).toBeVisible()
  if (refresh)
    await page.getByRole('button', { name: 'Refresh activity' }).click()
}
export async function preparePayment(
  page: Page,
  amount = '0.25',
): Promise<void> {
  await gotoSend(page)
  await page.getByLabel('To').fill(RECIPIENT)
  await page.getByLabel('Amount').fill(amount)
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(heading(page, 'You send')).toBeVisible()
}
export async function confirmPayment(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}
export async function gotoReceive(page: Page): Promise<void> {
  await navLink(page, 'Receive').click()
  await expect(heading(page, 'Receive helm', 2)).toBeVisible()
}
export async function receiveAddress(page: Page): Promise<string> {
  await gotoReceive(page)
  const value = await page.getByTestId('receive-address').textContent()
  return (value ?? '').trim()
}
export async function openTransactionDetails(
  page: Page,
  rowName: string | RegExp,
): Promise<Locator> {
  await gotoActivity(page)
  await page.getByRole('link', { name: rowName }).click()
  const dialog = transactionDialog(page)
  await expect(dialog).toBeVisible()
  return dialog
}
export async function expectInvalidField(
  page: Page,
  field: Locator,
  errorId: string,
  message: RegExp,
): Promise<void> {
  await expect(field).toBeFocused()
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(page.locator(`#${errorId}`)).toContainText(message)
}
export async function openNodeSettings(page: Page): Promise<void> {
  await gotoSettings(page)
  const advanced = page.getByRole('switch', { name: 'Advanced mode' })
  if ((await advanced.getAttribute('aria-checked')) !== 'true') {
    await advanced.click()
    await expect(advanced).toHaveAttribute('aria-checked', 'true')
  }
  await navLink(page, 'Node').click()
  await expect(heading(page, 'Node connection', 2)).toBeVisible()
}
export async function openAddNodeProfile(
  page: Page,
  name: string,
  networkLabel: string,
): Promise<void> {
  await page.getByRole('button', { name: 'Add node profile' }).click()
  await page.getByLabel('Profile name').fill(name)
  await page.getByLabel('Node URL').fill(STUB_URL)
  await page.getByLabel('Network label', { exact: true }).fill(networkLabel)
}
export async function submitAddProfile(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Add profile' }).click()
  const review = page.getByRole('group', { name: 'Review network' })
  await expect(review).toBeVisible()
  return review
}
export async function saveWithoutNetwork(
  page: Page,
  name: string,
): Promise<Locator> {
  await page.getByRole('button', { name: 'Save without network' }).click()
  const item = page.locator('li').filter({ hasText: name })
  await expect(item.getByText('Network not confirmed')).toBeVisible()
  return item
}
export async function startNetworkConfirmation(
  page: Page,
  item: Locator,
): Promise<Locator> {
  await item.getByRole('button', { name: 'Confirm network' }).click()
  const review = page.getByRole('group', { name: 'Review network binding' })
  await expect(review).toBeVisible()
  return review
}
export async function confirmNetworkBinding(
  page: Page,
  item: Locator,
): Promise<void> {
  await page.getByRole('button', { name: 'Confirm and bind' }).click()
  await expect(item.getByText('Network confirmed')).toBeVisible()
}
export async function checkConnectionStatus(
  page: Page,
  statusText: string,
): Promise<Locator> {
  await page.getByRole('button', { name: 'Check connection' }).click()
  const status = page.getByRole('status').filter({ hasText: statusText })
  await expect(status).toBeVisible()
  return status
}
export async function deleteVault(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Delete vault' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete this vault' })
  await dialog.getByLabel('Vault password').fill(PASSWORD)
  await dialog.getByLabel('Type DELETE to confirm').fill('DELETE')
  await dialog.getByRole('button', { name: 'Delete vault' }).click()
  await expect(heading(page, 'Set up Helm Wallet')).toBeVisible()
}
export async function backupDeleteAndRestore(
  page: Page,
  address: string,
): Promise<void> {
  await gotoSettings(page)
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download backup' }).click()
  const path = await (await downloadPromise).path()
  expect(path).not.toBeNull()
  await deleteVault(page)
  await page.getByRole('button', { name: 'Restore backup' }).click()
  await expect(heading(page, 'Restore an encrypted backup')).toBeVisible()
  await page.getByLabel('Backup file').setInputFiles(path!)
  await page.getByLabel('Backup password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Restore wallet' }).click()
  await expect(heading(page, 'Wallet restored')).toBeVisible()
  await fillAndUnlock(page)
  await expect(heading(page, 'Settings', 1)).toBeVisible()
  await navLink(page, 'Home').click()
  expect(await receiveAddress(page)).toBe(address)
}
export async function resetLockedVault(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Lock' }).click()
  await expect(heading(page, 'Unlock your wallet')).toBeVisible()
  await page.getByRole('button', { name: 'Forgot password?' }).click()
  const dialog = page.getByRole('dialog', { name: 'Reset local wallet' })
  await dialog.getByLabel('Type RESET to confirm').fill('RESET')
  await dialog.getByRole('button', { name: 'Reset local wallet' }).click()
  await expect(heading(page, 'Set up Helm Wallet')).toBeVisible()
}
export interface GatewayRequest {
  method: string
  path: string
  nodeUrl: string | null
}
export function trackGatewayRequests(page: Page): GatewayRequest[] {
  const requests: GatewayRequest[] = []
  page.on('request', (request) => {
    const parsed = new URL(request.url())
    if (parsed.pathname.startsWith('/api/helm/')) {
      requests.push({
        method: request.method(),
        path: parsed.pathname,
        nodeUrl: request.headers()['x-helm-node-url'] ?? null,
      })
    }
  })
  return requests
}
