import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { parseTransaction } from '../../src/lib/helm/json'
import { computeTransactionHash } from '../../src/lib/helm/transaction'
type Mode =
  | 'success'
  | 'unknown'
  | 'rejected'
  | 'no-peers'
  | 'missing-transaction'
  | 'mismatch'
  | 'hang'
  | 'incompatible'
  | 'legacy'
  | 'legacy-quarantine'
  | 'empty'
  | 'syncing'
  | 'orphaned'
type NetworkMode = 'pilot' | 'custom' | 'shared-genesis'
type SettlementMode =
  'auto' | 'canonical' | 'pending' | 'orphaned' | 'missing' | 'error'
const PORT = Number(process.env.STUB_PORT ?? '3334')
const [ZERO_32, BLOCK_HASH, TIP_HASH, PUBLIC_KEY, DEFAULT_UTXO_HASH] = [
  '00'.repeat(32),
  '22'.repeat(32),
  'aa'.repeat(32),
  'bb'.repeat(32),
  '11'.repeat(32),
]
const DEFAULT_CREDITED_WORK = '123456789012345678901234567890'
const PILOT_GENESIS_HASH =
  '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f'
const SETTLEMENT_MODES: readonly SettlementMode[] = [
  'auto',
  'canonical',
  'pending',
  'orphaned',
  'missing',
  'error',
]
const NETWORKS: Record<NetworkMode, Record<string, string>> = {
  pilot: {
    network_name: 'helm-wallet',
    network_id:
      '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253',
    genesis_hash: PILOT_GENESIS_HASH,
  },
  custom: {
    network_name: 'helm-revised-custom-v1',
    network_id: '44'.repeat(32),
    genesis_hash: '55'.repeat(32),
  },
  'shared-genesis': {
    network_name: 'helm-revised-shared-genesis-v1',
    network_id: '44'.repeat(32),
    genesis_hash: PILOT_GENESIS_HASH,
  },
}
function createState() {
  return {
    mode: 'success' as Mode,
    network: 'pilot' as NetworkMode,
    settlementMode: 'auto' as SettlementMode,
    confirmations: 0,
    creditedWork: DEFAULT_CREDITED_WORK,
    amount: 1_000_000,
    outputVersion: 1,
    latencyMs: 0,
    transactionPosts: 0,
    infoRequests: 0,
    outputRequests: 0,
    statusRequests: 0,
    settlementRequests: 0,
    mempoolRequests: 0,
    transactions: [] as string[],
    knownHashes: new Set([DEFAULT_UTXO_HASH]),
    statusHashes: [] as string[],
    settlementHashes: [] as string[],
    mempool: [] as unknown[],
  }
}
type StubState = ReturnType<typeof createState>
// Each Playwright worker gets its own state through the `/w/<worker>` URL
// prefix, so browser flows and parallel test files cannot interfere.
const states = new Map<string, StubState>()
function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': String(body.byteLength),
  })
  res.end(body)
}
function sendText(res: ServerResponse, status: number, value: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(value)
}
const ok = (res: ServerResponse, value: Record<string, unknown> = {}): void => {
  sendJson(res, 200, { ok: true, ...value })
}
const bad = (res: ServerResponse): void => {
  sendJson(res, 400, { ok: false })
}
const NOT_FOUND = {
  code: 'transaction_not_found',
  message: 'transaction_not_found',
  details: null,
  request_id: '',
}
async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > 1_048_576) throw new Error('request too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}
async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = await readBody(req)
  return body.length === 0 ? {} : JSON.parse(body)
}
function revisedNodeInfo(state: StubState): Record<string, unknown> {
  return {
    status: 'ok',
    syncing: state.mode === 'syncing',
    tip_hash: TIP_HASH,
    tip_height: 42,
    ...NETWORKS[state.network],
    initial_supply: '1000000000',
    tip_solved_difficulty: 2,
    cumulative_work: DEFAULT_CREDITED_WORK,
    tip_announced_difficulty: 3,
    locked_supply: '0',
    outside_pool: '0',
    historical_available_supply: '0',
    public_key: PUBLIC_KEY,
    peers: state.mode === 'no-peers' ? [] : ['127.0.0.1:9000'],
  }
}
function legacyNodeInfo(status: 'ok' | 'quarantined'): Record<string, unknown> {
  return {
    status,
    syncing: false,
    tip_hash: TIP_HASH,
    tip_height: 42,
    available_supply: 1_000_000_000,
    public_key: PUBLIC_KEY,
    peers: ['127.0.0.1:9000'],
    cummulative_difficulty: 'cc'.repeat(32),
  }
}
function settlementResponse(
  res: ServerResponse,
  state: StubState,
  hash: string,
  orphaned: boolean,
): void {
  if (state.settlementMode === 'missing') return sendJson(res, 404, NOT_FOUND)
  if (state.settlementMode === 'error')
    return sendText(res, 500, 'settlement test failure')
  const shape = (
    canonical: boolean,
    blockHash: string | null,
    confirmations: number,
    creditedWork: string,
    height: number | null,
  ) => ({
    tx_hash: hash,
    canonical,
    block_hash: blockHash,
    confirmations,
    credited_work: creditedWork,
    included_height: height,
  })
  const pending = shape(false, null, 0, '0', null)
  const orphan = shape(false, BLOCK_HASH, 0, '0', 1)
  const canonicalFor = (n: number) =>
    shape(true, BLOCK_HASH, n, state.creditedWork, 1)
  const { settlementMode: mode, confirmations: n } = state
  if (mode === 'pending') sendJson(res, 200, pending)
  else if (mode === 'orphaned') sendJson(res, 200, orphan)
  else if (mode === 'canonical') sendJson(res, 200, canonicalFor(n > 0 ? n : 1))
  else if (orphaned) sendJson(res, 200, orphan)
  else if (n > 0) sendJson(res, 200, canonicalFor(n))
  else sendJson(res, 200, pending)
}
const isHex64 = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value)
const TEST_POST: Record<
  string,
  (state: StubState, body: unknown) => Record<string, unknown> | null
> = {
  '/__test/reset': (state) => {
    Object.assign(state, createState())
    return {}
  },
  '/__test/mode': (state, raw) => {
    const { mode, amount, confirmations } = raw as {
      mode?: Mode
      amount?: number
      confirmations?: number
    }
    if (mode !== undefined) state.mode = mode
    if (typeof amount === 'number') state.amount = amount
    if (typeof confirmations === 'number') state.confirmations = confirmations
    return {}
  },
  '/__test/network': (state, raw) => {
    const { network } = raw as { network?: NetworkMode }
    if (
      network !== 'pilot' &&
      network !== 'custom' &&
      network !== 'shared-genesis'
    )
      return null
    state.network = network
    return { network: state.network }
  },
  '/__test/settlement': (state, raw) => {
    const { mode, creditedWork } = raw as {
      mode?: SettlementMode
      creditedWork?: string
    }
    if (mode !== undefined && !SETTLEMENT_MODES.includes(mode)) return null
    if (mode !== undefined) state.settlementMode = mode
    if (creditedWork !== undefined) {
      if (!/^(0|[1-9][0-9]*)$/u.test(creditedWork) || creditedWork.length > 128)
        return null
      state.creditedWork = creditedWork
    }
    return {
      settlementMode: state.settlementMode,
      creditedWork: state.creditedWork,
    }
  },
  '/__test/output-version': (state, raw) => {
    const { version } = raw as { version?: number }
    if (
      typeof version !== 'number' ||
      !Number.isInteger(version) ||
      version < 1 ||
      version > 255
    )
      return null
    state.outputVersion = version
    return { outputVersion: state.outputVersion }
  },
  '/__test/known': (state, raw) => {
    const { hashes } = raw as { hashes?: unknown }
    if (!Array.isArray(hashes) || hashes.some((h) => !isHex64(h))) return null
    for (const hash of hashes as string[]) state.knownHashes.add(hash)
    return { knownHashes: [...state.knownHashes] }
  },
  '/__test/confirm': (state, raw) => {
    const { count } = raw as { count?: number }
    state.confirmations = typeof count === 'number' ? count : 1
    return { confirmations: state.confirmations }
  },
  '/__test/latency': (state, raw) => {
    const { ms } = raw as { ms?: number }
    state.latencyMs =
      typeof ms === 'number' && Number.isFinite(ms)
        ? Math.max(0, Math.min(5_000, ms))
        : 0
    return { latencyMs: state.latencyMs }
  },
  '/__test/mempool': (state, raw) => {
    const { entries } = raw as { entries?: unknown[] }
    state.mempool = Array.isArray(entries) ? entries : []
    return { mempool: state.mempool }
  },
}
async function handleTestRoute(
  path: string,
  method: string | undefined,
  req: IncomingMessage,
  res: ServerResponse,
  state: StubState,
): Promise<boolean> {
  if (path === '/__test/health') {
    sendJson(res, 200, { status: 'ok' })
    return true
  }
  if (path === '/__test/state' && method === 'GET') {
    const { knownHashes, ...rest } = state
    sendJson(res, 200, { ...rest, knownHashes: [...knownHashes] })
    return true
  }
  const handler = method === 'POST' ? TEST_POST[path] : undefined
  if (handler === undefined) return false
  const result = handler(state, await readJson(req))
  if (result === null) bad(res)
  else ok(res, result)
  return true
}
const server = createServer(async (req, res) => {
  try {
    const url = new URL(
      req.url ?? '/',
      `http://${req.headers.host ?? '127.0.0.1'}`,
    )
    let path = url.pathname
    let stateId = '0'
    const workerMatch = /^\/w\/([A-Za-z0-9_-]+)(?=\/|$)/u.exec(path)
    if (workerMatch !== null) {
      stateId = workerMatch[1] ?? '0'
      path = path.slice(workerMatch[0].length) || '/'
    }
    if (path === '/alt') path = '/'
    else if (path.startsWith('/alt/')) path = path.slice(4)
    const state = states.get(stateId) ?? createState()
    states.set(stateId, state)
    const method = req.method
    if (state.latencyMs > 0 && !path.startsWith('/__test/'))
      await new Promise((resolve) => setTimeout(resolve, state.latencyMs))
    if (await handleTestRoute(path, method, req, res, state)) return
    if (path === '/info' && method === 'GET') {
      state.infoRequests += 1
      if (state.mode === 'incompatible')
        return sendJson(res, 200, { tip_height: 'not-a-number' })
      if (state.mode === 'legacy')
        return sendJson(res, 200, legacyNodeInfo('ok'))
      if (state.mode === 'legacy-quarantine')
        return sendJson(res, 503, legacyNodeInfo('quarantined'))
      return sendJson(res, 200, revisedNodeInfo(state))
    }
    const utxoMatch = path.match(/^\/addresses\/([0-9a-f]{64})\/utxos$/u)
    if (utxoMatch !== null && method === 'GET') {
      state.outputRequests += 1
      if (state.mode === 'incompatible')
        return sendJson(res, 200, { items: [{ bad: true }], next_cursor: null })
      if (state.mode === 'empty')
        return sendJson(res, 200, { items: [], next_cursor: null })
      return sendJson(res, 200, {
        items: [
          {
            id: { tx_hash: DEFAULT_UTXO_HASH, index: 0 },
            output: {
              version: state.outputVersion,
              amount: state.amount,
              data: ZERO_32,
              commitment: utxoMatch[1] ?? ZERO_32,
            },
            spent_in_mempool: false,
            pending: false,
          },
        ],
        next_cursor: null,
      })
    }
    if (path === '/fees' && method === 'GET')
      return sendJson(res, 200, {
        mempool_size: 1,
        mempool_vsize: 200,
        min_fee_rate: 0,
        median_fee_rate: 1,
        max_fee_rate: 2,
        suggested_fee_rate: 1,
        suggested_fee: 300,
      })
    if (path === '/mempool' && method === 'GET') {
      state.mempoolRequests += 1
      return sendJson(res, 200, state.mempool)
    }
    if (path === '/transactions' && method === 'POST') {
      state.transactionPosts += 1
      const body = await readBody(req)
      if (state.mode === 'hang') {
        await new Promise(() => undefined)
        return
      }
      if (state.mode === 'unknown')
        return sendText(res, 500, 'ambiguous test failure')
      if (state.mode === 'rejected')
        return sendJson(res, 400, {
          code: 'invalid_request',
          message: 'rejected by stub node',
          details: null,
          request_id: '',
        })
      const hash = computeTransactionHash(parseTransaction(body))
      const hashHex = Array.from(hash, (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('')
      state.transactions.push(hashHex)
      state.knownHashes.add(hashHex)
      if (state.mode === 'mismatch')
        return sendJson(
          res,
          201,
          Array.from({ length: 32 }, () => 0),
        )
      return sendJson(res, 201, Array.from(hash))
    }
    const statusMatch = path.match(/^\/transactions\/([0-9a-f]{64})\/status$/u)
    if (statusMatch !== null && method === 'GET') {
      state.statusRequests += 1
      const hash = statusMatch[1] ?? ZERO_32
      state.statusHashes.push(hash)
      const orphaned = state.mode === 'orphaned'
      if (state.mode === 'missing-transaction')
        return sendJson(res, 200, {
          tx_hash: hash,
          status: 'unknown',
          confirmations: 0,
          block_hash: null,
          height: null,
          fee: null,
          vsize: null,
        })
      const confirmed = !orphaned && state.confirmations > 0
      return sendJson(res, 200, {
        tx_hash: hash,
        status: orphaned ? 'orphaned' : confirmed ? 'confirmed' : 'pending',
        confirmations: orphaned ? 0 : state.confirmations,
        block_hash: orphaned || confirmed ? BLOCK_HASH : null,
        height: orphaned || confirmed ? 1 : null,
        fee: 0,
        vsize: 250,
      })
    }
    const settlementMatch = path.match(
      /^\/transactions\/([0-9a-f]{64})\/settlement$/u,
    )
    if (settlementMatch !== null && method === 'GET') {
      state.settlementRequests += 1
      const hash = settlementMatch[1] ?? ZERO_32
      state.settlementHashes.push(hash)
      if (state.settlementMode === 'auto' && !state.knownHashes.has(hash))
        return sendJson(res, 404, NOT_FOUND)
      return settlementResponse(res, state, hash, state.mode === 'orphaned')
    }
    sendText(res, 404, 'not found')
  } catch {
    sendJson(res, 400, { error: { message: 'bad request' } })
  }
})
server.listen(PORT, '127.0.0.1', () => {
  console.log(`stub Helm node listening at http://127.0.0.1:${PORT}`)
})
