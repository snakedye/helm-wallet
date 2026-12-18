import {
  createServer,
  type IncomingHttpHeaders,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { stringify as stringifyLosslessJson } from 'lossless-json'
import { parseTransaction } from '../../src/lib/helm/json'
import { computeTransactionHash } from '../../src/lib/helm/transaction'
import type { OutputEntry } from '../../src/lib/helm/types'

export interface RecordedRequest {
  readonly method: string
  readonly path: string
  readonly headers: IncomingHttpHeaders
  readonly body: string
  readonly json: unknown
}
export interface RecordingStub {
  readonly url: string
  readonly outputsRequests: RecordedRequest[]
  readonly transactionRequests: RecordedRequest[]
  close(): Promise<void>
}
function serializeOutputEntry(entry: OutputEntry): string {
  const { id, output } = entry
  const serialized = stringifyLosslessJson({
    id: { tx_hash: id.tx_hash, index: id.index },
    output: {
      version: output.version,
      amount: output.amount,
      data: output.data,
      commitment: output.commitment,
    },
  })
  if (serialized === undefined)
    throw new Error('stub output could not be serialized as JSON')
  return serialized
}
async function readBody(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
}
const sendJson = (
  response: ServerResponse,
  statusCode: number,
  body: string,
): void => {
  response.statusCode = statusCode
  response.setHeader('Content-Type', 'application/json')
  response.end(body)
}
/** Minimal node stub: `/outputs/search` returns crafted UTXOs and `/transactions` records and hashes the signed body. */
export async function startRecordingStub(
  outputs: readonly OutputEntry[],
): Promise<RecordingStub> {
  const outputsRequests: RecordedRequest[] = []
  const transactionRequests: RecordedRequest[] = []
  const outputsJson = `[${outputs.map(serializeOutputEntry).join(',')}]`
  const server = createServer((request, response) => {
    void (async () => {
      const method = request.method ?? ''
      const path = request.url ?? ''
      const body = await readBody(request)
      let json: unknown
      try {
        json = body.length === 0 ? null : JSON.parse(body)
      } catch {
        sendJson(response, 400, JSON.stringify({ error: 'invalid JSON' }))
        return
      }
      const recorded: RecordedRequest = {
        method,
        path,
        headers: request.headers,
        body,
        json,
      }
      if (method === 'POST' && path === '/outputs/search') {
        outputsRequests.push(recorded)
        sendJson(response, 200, outputsJson)
        return
      }
      if (method === 'POST' && path === '/transactions') {
        const hash = computeTransactionHash(parseTransaction(body))
        transactionRequests.push(recorded)
        sendJson(response, 201, JSON.stringify(Array.from(hash)))
        return
      }
      sendJson(response, 404, JSON.stringify({ error: 'not found' }))
    })().catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : 'internal stub error'
      sendJson(response, 500, JSON.stringify({ error: message }))
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${address.port}`,
    outputsRequests,
    transactionRequests,
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}
