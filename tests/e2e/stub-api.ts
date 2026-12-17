import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'

const WORKER_INDEX = process.env.TEST_WORKER_INDEX ?? '0'
export const STUB_URL = `http://127.0.0.1:${process.env.E2E_STUB_PORT ?? process.env.STUB_PORT ?? '3334'}/w/${WORKER_INDEX}`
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
  'auto' | 'canonical' | 'pending' | 'orphaned' | 'missing' | 'error'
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
async function postStub(
  request: APIRequestContext,
  path: string,
  data?: object,
): Promise<void> {
  const response = await request.post(
    `${STUB_URL}${path}`,
    data === undefined ? {} : { data },
  )
  expect(response.ok()).toBe(true)
}
export const resetStub = (request: APIRequestContext) =>
  postStub(request, '/__test/reset')
export const setStubMode = (
  request: APIRequestContext,
  mode: string,
  extra: { amount?: number; confirmations?: number } = {},
) => postStub(request, '/__test/mode', { mode, ...extra })
export const setStubNetwork = (
  request: APIRequestContext,
  network: StubNetwork,
) => postStub(request, '/__test/network', { network })
export const setSettlementMode = (
  request: APIRequestContext,
  mode: StubSettlementMode,
  extra: { creditedWork?: string } = {},
) => postStub(request, '/__test/settlement', { mode, ...extra })
export const setOutputVersion = (request: APIRequestContext, version: number) =>
  postStub(request, '/__test/output-version', { version })
export const seedKnownTransactions = (
  request: APIRequestContext,
  hashes: string[],
) => postStub(request, '/__test/known', { hashes })
export const setConfirmations = (request: APIRequestContext, count: number) =>
  postStub(request, '/__test/confirm', { count })
export const setMempool = (request: APIRequestContext, entries: unknown[]) =>
  postStub(request, '/__test/mempool', { entries })
export async function getStubState(
  request: APIRequestContext,
): Promise<StubState> {
  const response = await request.get(`${STUB_URL}/__test/state`)
  expect(response.ok()).toBe(true)
  return (await response.json()) as StubState
}
