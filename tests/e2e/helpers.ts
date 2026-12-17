import { expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'

export const STUB_URL = `http://127.0.0.1:${
  process.env.E2E_STUB_PORT ?? process.env.STUB_PORT ?? '3334'
}`
/** Same stub process under a base path, used to test bound profile URL edits. */
export const STUB_ALT_URL = `${STUB_URL}/alt`
export const PASSWORD = 'correct horse battery'
export const RECIPIENT = 'cc'.repeat(32)
export const PILOT_NETWORK_ID =
  '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253'
export const PILOT_GENESIS_HASH =
  '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f'
export const SHARED_GENESIS_NETWORK_ID = '44'.repeat(32)

export type StubNetwork = 'pilot' | 'custom' | 'shared-genesis'
export type StubSettlementMode =
  | 'auto'
  | 'canonical'
  | 'pending'
  | 'orphaned'
  | 'missing'
  | 'error'

export interface StubState {
  mode: string
  network: StubNetwork
  settlementMode: StubSettlementMode
  creditedWork: string
  amount: number
  outputVersion: number
  confirmations: number
  transactionPosts: number
  transactions: string[]
  knownHashes: string[]
  infoRequests: number
  outputRequests: number
  statusRequests: number
  statusHashes: string[]
  settlementRequests: number
  settlementHashes: string[]
  mempoolRequests: number
  mempool: unknown[]
}

export async function resetStub(request: APIRequestContext): Promise<void> {
  const response = await request.post(`${STUB_URL}/__test/reset`)
  expect(response.ok()).toBe(true)
}

export async function setStubMode(
  request: APIRequestContext,
  mode: string,
  extra: { amount?: number; confirmations?: number } = {},
): Promise<void> {
  const response = await request.post(`${STUB_URL}/__test/mode`, {
    data: { mode, ...extra },
  })
  expect(response.ok()).toBe(true)
}

export async function setStubNetwork(
  request: APIRequestContext,
  network: StubNetwork,
): Promise<void> {
  const response = await request.post(`${STUB_URL}/__test/network`, {
    data: { network },
  })
  expect(response.ok()).toBe(true)
}

export async function setSettlementMode(
  request: APIRequestContext,
  mode: StubSettlementMode,
  extra: { creditedWork?: string } = {},
): Promise<void> {
  const response = await request.post(`${STUB_URL}/__test/settlement`, {
    data: { mode, ...extra },
  })
  expect(response.ok()).toBe(true)
}

export async function setOutputVersion(
  request: APIRequestContext,
  version: number,
): Promise<void> {
  const response = await request.post(`${STUB_URL}/__test/output-version`, {
    data: { version },
  })
  expect(response.ok()).toBe(true)
}

export async function seedKnownTransactions(
  request: APIRequestContext,
  hashes: string[],
): Promise<void> {
  const response = await request.post(`${STUB_URL}/__test/known`, {
    data: { hashes },
  })
  expect(response.ok()).toBe(true)
}

export async function setConfirmations(
  request: APIRequestContext,
  count: number,
): Promise<void> {
  const response = await request.post(`${STUB_URL}/__test/confirm`, {
    data: { count },
  })
  expect(response.ok()).toBe(true)
}

export async function setMempool(
  request: APIRequestContext,
  entries: unknown[],
): Promise<void> {
  const response = await request.post(`${STUB_URL}/__test/mempool`, {
    data: { entries },
  })
  expect(response.ok()).toBe(true)
}

export async function getStubState(
  request: APIRequestContext,
): Promise<StubState> {
  const response = await request.get(`${STUB_URL}/__test/state`)
  expect(response.ok()).toBe(true)
  return (await response.json()) as StubState
}

export async function createAndUnlock(page: Page): Promise<void> {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Set up Helm Wallet' }),
  ).toBeVisible()
  await page.getByLabel('Vault password').fill(PASSWORD)
  await page.getByLabel('Confirm password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Create wallet' }).click()
  await expect(
    page.getByRole('heading', { name: 'Wallet created' }),
  ).toBeVisible()
  await unlockForm(page)
}

export async function unlockExisting(page: Page): Promise<void> {
  await page.goto('/')
  await unlockForm(page)
}

async function unlockForm(page: Page): Promise<void> {
  await expect(
    page.getByRole('heading', { name: 'Unlock your wallet' }),
  ).toBeVisible()
  await page.getByLabel('Vault password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Home', level: 1 }),
  ).toBeVisible()
}

export function navLink(page: Page, name: string) {
  return page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name, exact: true })
}

export async function gotoSend(page: Page): Promise<void> {
  await navLink(page, 'Send').click()
  await expect(
    page.getByRole('heading', { name: 'Send ɛ', level: 2 }),
  ).toBeVisible()
}

export async function preparePayment(
  page: Page,
  amount = '0.25',
): Promise<void> {
  await gotoSend(page)
  await page.getByLabel('To').fill(RECIPIENT)
  await page.getByLabel('Amount').fill(amount)
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'You send' }),
  ).toBeVisible()
}

export async function confirmPayment(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}

export async function receiveAddress(page: Page): Promise<string> {
  await navLink(page, 'Receive').click()
  await expect(
    page.getByRole('heading', { name: 'Receive ɛ', level: 2 }),
  ).toBeVisible()
  const value = await page.getByTestId('receive-address').textContent()
  return (value ?? '').trim()
}

export async function openNodeSettings(page: Page): Promise<void> {
  await navLink(page, 'Settings').click()
  await expect(
    page.getByRole('heading', { name: 'Settings', level: 1 }),
  ).toBeVisible()
  const advanced = page.getByRole('switch', { name: 'Advanced mode' })
  if ((await advanced.getAttribute('aria-checked')) !== 'true') {
    await advanced.click()
    await expect(advanced).toHaveAttribute('aria-checked', 'true')
  }
  await navLink(page, 'Node').click()
  await expect(
    page.getByRole('heading', { name: 'Node connection', level: 2 }),
  ).toBeVisible()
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
    if (!parsed.pathname.startsWith('/api/helm/')) {
      return
    }
    requests.push({
      method: request.method(),
      path: parsed.pathname,
      nodeUrl: request.headers()['x-helm-node-url'] ?? null,
    })
  })
  return requests
}
