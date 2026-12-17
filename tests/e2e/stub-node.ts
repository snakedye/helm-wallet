import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'

import { parseTransaction } from '../../src/lib/helm/json'
import { computeTransactionHash } from '../../src/lib/helm/transaction'

type Mode =
  | 'success'
  | 'unknown'
  | 'rejected'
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
  | 'auto'
  | 'canonical'
  | 'pending'
  | 'orphaned'
  | 'missing'
  | 'error'

interface NetworkIdentity {
  network_name: string
  networkId: string
  genesisHash: string
}

const PORT = Number(process.env.STUB_PORT ?? '3334')
const ZERO_32 = '00'.repeat(32)
const BLOCK_HASH = '22'.repeat(32)
const DEFAULT_UTXO_HASH = '11'.repeat(32)
const DEFAULT_CREDITED_WORK = '123456789012345678901234567890'

const PILOT_NETWORK: NetworkIdentity = {
  network_name: 'helm-wallet',
  networkId: '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253',
  genesisHash:
    '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f',
}

const NETWORKS: Record<NetworkMode, NetworkIdentity> = {
  pilot: PILOT_NETWORK,
  custom: {
    network_name: 'helm-revised-custom-v1',
    networkId: '44'.repeat(32),
    genesisHash: '55'.repeat(32),
  },
  'shared-genesis': {
    network_name: 'helm-revised-shared-genesis-v1',
    networkId: '44'.repeat(32),
    genesisHash: PILOT_NETWORK.genesisHash,
  },
}

let mode: Mode = 'success'
let network: NetworkMode = 'pilot'
let settlementMode: SettlementMode = 'auto'
let creditedWork = DEFAULT_CREDITED_WORK
let amount = 1_000_000
let outputVersion = 1
let confirmations = 0
let transactionPosts = 0
let infoRequests = 0
let outputRequests = 0
let statusRequests = 0
let settlementRequests = 0
let mempoolRequests = 0
let latencyMs = 0
let transactions: string[] = []
let knownHashes = new Set<string>()
let statusHashes: string[] = []
let settlementHashes: string[] = []
let mempool: unknown[] = []

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('content-length', String(body.byteLength))
  res.end(body)
}

function sendText(res: ServerResponse, status: number, value: string): void {
  res.statusCode = status
  res.setHeader('content-type', 'text/plain; charset=utf-8')
  res.end(value)
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > 1_048_576) {
      throw new Error('request too large')
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = await readBody(req)
  return body.length === 0 ? {} : JSON.parse(body)
}

function revisedNodeInfo(): Record<string, unknown> {
  const identity = NETWORKS[network]
  return {
    status: 'ok',
    syncing: mode === 'syncing',
    tip_hash: 'aa'.repeat(32),
    tip_height: 42,
    network_name: identity.network_name,
    network_id: identity.networkId,
    genesis_hash: identity.genesisHash,
    initial_supply: '1000000000',
    cumulative_work: '123456789012345678901234567890',
    tip_solved_difficulty: 2,
    tip_announced_difficulty: 3,
    locked_supply: '0',
    outside_pool: '0',
    historical_available_supply: '0',
    public_key: 'bb'.repeat(32),
    peers: ['127.0.0.1:9000'],
  }
}

function legacyNodeInfo(status: 'ok' | 'quarantined'): Record<string, unknown> {
  return {
    status,
    syncing: false,
    tip_hash: 'aa'.repeat(32),
    tip_height: 42,
    available_supply: 1_000_000_000,
    public_key: 'bb'.repeat(32),
    peers: ['127.0.0.1:9000'],
    cummulative_difficulty: 'cc'.repeat(32),
  }
}

function reset(): void {
  mode = 'success'
  network = 'pilot'
  settlementMode = 'auto'
  creditedWork = DEFAULT_CREDITED_WORK
  amount = 1_000_000
  outputVersion = 1
  confirmations = 0
  transactionPosts = 0
  infoRequests = 0
  outputRequests = 0
  statusRequests = 0
  settlementRequests = 0
  mempoolRequests = 0
  transactions = []
  knownHashes = new Set([DEFAULT_UTXO_HASH])
  statusHashes = []
  settlementHashes = []
  mempool = []
  // Latency is set explicitly by the perf harness; reset clears it.
  latencyMs = 0
}

function settlementResponse(
  res: ServerResponse,
  hash: string,
  orphaned: boolean,
): void {
  if (settlementMode === 'missing') {
    sendJson(res, 404, {
      code: 'transaction_not_found',
      message: 'transaction_not_found',
      details: null,
      request_id: '',
    })
    return
  }
  if (settlementMode === 'error') {
    sendText(res, 500, 'settlement test failure')
    return
  }

  const pendingShape = {
    tx_hash: hash,
    canonical: false,
    block_hash: null,
    confirmations: 0,
    credited_work: '0',
    included_height: null,
  }
  const orphanShape = {
    tx_hash: hash,
    canonical: false,
    block_hash: BLOCK_HASH,
    confirmations: 0,
    credited_work: '0',
    included_height: 1,
  }
  const canonicalFor = (count: number) => ({
    tx_hash: hash,
    canonical: true,
    block_hash: BLOCK_HASH,
    confirmations: count,
    credited_work: creditedWork,
    included_height: 1,
  })

  if (settlementMode === 'pending') {
    sendJson(res, 200, pendingShape)
    return
  }
  if (settlementMode === 'orphaned') {
    sendJson(res, 200, orphanShape)
    return
  }
  if (settlementMode === 'canonical') {
    sendJson(res, 200, canonicalFor(confirmations > 0 ? confirmations : 1))
    return
  }
  if (orphaned) {
    sendJson(res, 200, orphanShape)
    return
  }
  if (confirmations > 0) {
    sendJson(res, 200, canonicalFor(confirmations))
    return
  }
  sendJson(res, 200, pendingShape)
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
    const rawPath = url.pathname
    const path =
      rawPath === '/alt'
        ? '/'
        : rawPath.startsWith('/alt/')
          ? rawPath.slice(4)
          : rawPath

    if (latencyMs > 0 && !path.startsWith('/__test/')) {
      await new Promise((resolve) => setTimeout(resolve, latencyMs))
    }

    if (path === '/__test/health') {
      sendJson(res, 200, { status: 'ok' })
      return
    }
    if (path === '/__test/reset' && req.method === 'POST') {
      reset()
      sendJson(res, 200, { ok: true })
      return
    }
    if (path === '/__test/state' && req.method === 'GET') {
      sendJson(res, 200, {
        mode,
        network,
        settlementMode,
        creditedWork,
        amount,
        outputVersion,
        confirmations,
        transactionPosts,
        transactions,
        knownHashes: [...knownHashes],
        infoRequests,
        outputRequests,
        statusRequests,
        statusHashes,
        settlementRequests,
        settlementHashes,
        mempoolRequests,
        latencyMs,
        mempool,
      })
      return
    }
    if (path === '/__test/mode' && req.method === 'POST') {
      const body = (await readJson(req)) as {
        mode?: Mode
        amount?: number
        confirmations?: number
      }
      if (body.mode !== undefined) {
        mode = body.mode
      }
      if (typeof body.amount === 'number') {
        amount = body.amount
      }
      if (typeof body.confirmations === 'number') {
        confirmations = body.confirmations
      }
      sendJson(res, 200, { ok: true })
      return
    }
    if (path === '/__test/network' && req.method === 'POST') {
      const body = (await readJson(req)) as { network?: NetworkMode }
      if (
        body.network !== 'pilot' &&
        body.network !== 'custom' &&
        body.network !== 'shared-genesis'
      ) {
        sendJson(res, 400, { ok: false })
        return
      }
      network = body.network
      sendJson(res, 200, { ok: true, network })
      return
    }
    if (path === '/__test/settlement' && req.method === 'POST') {
      const body = (await readJson(req)) as {
        mode?: SettlementMode
        creditedWork?: string
      }
      const allowed: readonly SettlementMode[] = [
        'auto',
        'canonical',
        'pending',
        'orphaned',
        'missing',
        'error',
      ]
      if (body.mode !== undefined && !allowed.includes(body.mode)) {
        sendJson(res, 400, { ok: false })
        return
      }
      if (body.mode !== undefined) {
        settlementMode = body.mode
      }
      if (body.creditedWork !== undefined) {
        if (
          !/^(0|[1-9][0-9]*)$/u.test(body.creditedWork) ||
          body.creditedWork.length > 128
        ) {
          sendJson(res, 400, { ok: false })
          return
        }
        creditedWork = body.creditedWork
      }
      sendJson(res, 200, { ok: true, settlementMode, creditedWork })
      return
    }
    if (path === '/__test/output-version' && req.method === 'POST') {
      const body = (await readJson(req)) as { version?: number }
      if (
        typeof body.version !== 'number' ||
        !Number.isInteger(body.version) ||
        body.version < 1 ||
        body.version > 255
      ) {
        sendJson(res, 400, { ok: false })
        return
      }
      outputVersion = body.version
      sendJson(res, 200, { ok: true, outputVersion })
      return
    }
    if (path === '/__test/known' && req.method === 'POST') {
      const body = (await readJson(req)) as { hashes?: unknown }
      if (
        !Array.isArray(body.hashes) ||
        body.hashes.some(
          (hash) => typeof hash !== 'string' || !/^[0-9a-f]{64}$/u.test(hash),
        )
      ) {
        sendJson(res, 400, { ok: false })
        return
      }
      for (const hash of body.hashes as string[]) {
        knownHashes.add(hash)
      }
      sendJson(res, 200, { ok: true, knownHashes: [...knownHashes] })
      return
    }
    if (path === '/__test/confirm' && req.method === 'POST') {
      const body = (await readJson(req)) as { count?: number }
      confirmations = typeof body.count === 'number' ? body.count : 1
      sendJson(res, 200, { ok: true, confirmations })
      return
    }
    if (path === '/__test/latency' && req.method === 'POST') {
      const body = (await readJson(req)) as { ms?: number }
      latencyMs =
        typeof body.ms === 'number' && Number.isFinite(body.ms)
          ? Math.max(0, Math.min(5_000, body.ms))
          : 0
      sendJson(res, 200, { ok: true, latencyMs })
      return
    }
    if (path === '/__test/mempool' && req.method === 'POST') {
      const body = (await readJson(req)) as { entries?: unknown[] }
      mempool = Array.isArray(body.entries) ? body.entries : []
      sendJson(res, 200, { ok: true, mempool })
      return
    }

    if (path === '/info' && req.method === 'GET') {
      infoRequests += 1
      if (mode === 'incompatible') {
        sendJson(res, 200, { tip_height: 'not-a-number' })
        return
      }
      if (mode === 'legacy') {
        sendJson(res, 200, legacyNodeInfo('ok'))
        return
      }
      if (mode === 'legacy-quarantine') {
        sendJson(res, 503, legacyNodeInfo('quarantined'))
        return
      }
      sendJson(res, 200, revisedNodeInfo())
      return
    }

    const utxoMatch = path.match(
      /^\/addresses\/([0-9a-f]{64})\/utxos$/u,
    )
    if (utxoMatch !== null && req.method === 'GET') {
      outputRequests += 1
      if (mode === 'incompatible') {
        sendJson(res, 200, { items: [{ bad: true }], next_cursor: null })
        return
      }
      if (mode === 'empty') {
        sendJson(res, 200, { items: [], next_cursor: null })
        return
      }
      const address = utxoMatch[1] ?? ZERO_32
      sendJson(res, 200, {
        items: [
          {
            id: { tx_hash: DEFAULT_UTXO_HASH, index: 0 },
            output: {
              version: outputVersion,
              amount,
              data: ZERO_32,
              commitment: address,
            },
            spent_in_mempool: false,
            pending: false,
          },
        ],
        next_cursor: null,
      })
      return
    }

    if (path === '/fees' && req.method === 'GET') {
      sendJson(res, 200, {
        mempool_size: 1,
        mempool_vsize: 200,
        min_fee_rate: 0,
        median_fee_rate: 1,
        max_fee_rate: 2,
        suggested_fee_rate: 1,
        suggested_fee: 300,
      })
      return
    }

    if (path === '/mempool' && req.method === 'GET') {
      mempoolRequests += 1
      sendJson(res, 200, mempool)
      return
    }

    if (path === '/transactions' && req.method === 'POST') {
      transactionPosts += 1
      const body = await readBody(req)
      if (mode === 'hang') {
        await new Promise(() => undefined)
        return
      }
      if (mode === 'unknown') {
        sendText(res, 500, 'ambiguous test failure')
        return
      }
      if (mode === 'rejected') {
        sendJson(res, 400, {
          code: 'invalid_request',
          message: 'rejected by stub node',
          details: null,
          request_id: '',
        })
        return
      }
      const transaction = parseTransaction(body)
      const hash = computeTransactionHash(transaction)
      const hashHex = Array.from(hash, (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('')
      transactions.push(hashHex)
      knownHashes.add(hashHex)
      if (mode === 'mismatch') {
        sendJson(res, 201, Array.from({ length: 32 }, () => 0))
        return
      }
      sendJson(res, 201, Array.from(hash))
      return
    }

    const statusMatch = path.match(
      /^\/transactions\/([0-9a-f]{64})\/status$/u,
    )
    if (statusMatch !== null && req.method === 'GET') {
      statusRequests += 1
      const hash = statusMatch[1] ?? ZERO_32
      statusHashes.push(hash)
      const orphaned = mode === 'orphaned'
      const confirmed = !orphaned && confirmations > 0
      sendJson(res, 200, {
        tx_hash: hash,
        status: orphaned ? 'orphaned' : confirmed ? 'confirmed' : 'pending',
        confirmations: orphaned ? 0 : confirmations,
        block_hash: orphaned || confirmed ? BLOCK_HASH : null,
        height: orphaned || confirmed ? 1 : null,
        fee: 0,
        vsize: 250,
      })
      return
    }

    const settlementMatch = path.match(
      /^\/transactions\/([0-9a-f]{64})\/settlement$/u,
    )
    if (settlementMatch !== null && req.method === 'GET') {
      settlementRequests += 1
      const hash = settlementMatch[1] ?? ZERO_32
      settlementHashes.push(hash)
      if (settlementMode === 'auto' && !knownHashes.has(hash)) {
        sendJson(res, 404, {
          code: 'transaction_not_found',
          message: 'transaction_not_found',
          details: null,
          request_id: '',
        })
        return
      }
      settlementResponse(res, hash, mode === 'orphaned')
      return
    }

    sendText(res, 404, 'not found')
  } catch {
    sendJson(res, 400, { error: { message: 'bad request' } })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`stub Helm node listening at http://127.0.0.1:${PORT}`)
})
