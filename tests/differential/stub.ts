import { createServer, type IncomingHttpHeaders } from 'node:http'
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
  const serialized = stringifyLosslessJson({
    id: { tx_hash: entry.id.tx_hash, index: entry.id.index },
    output: {
      version: entry.output.version,
      amount: entry.output.amount,
      data: entry.output.data,
      commitment: entry.output.commitment,
    },
  })
  if (serialized === undefined) {
    throw new Error('stub output could not be serialized as JSON')
  }
  return serialized
}

function serializeOutputs(outputs: readonly OutputEntry[]): string {
  return `[${outputs.map(serializeOutputEntry).join(',')}]`
}

async function readBody(request: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Minimal Helm node stub for the pinned CLI.
 *
 * `POST /outputs/search` returns the crafted UTXOs and `POST /transactions`
 * records the complete signed request before returning HTTP 201 with a
 * 32-byte hash of the transaction it received.
 */
export async function startRecordingStub(
  outputs: readonly OutputEntry[],
): Promise<RecordingStub> {
  const outputsRequests: RecordedRequest[] = []
  const transactionRequests: RecordedRequest[] = []
  const server = createServer((request, response) => {
    void (async () => {
      const method = request.method ?? ''
      const path = request.url ?? ''
      const body = await readBody(request)
      let json: unknown

      try {
        json = body.length === 0 ? null : JSON.parse(body)
      } catch {
        response.statusCode = 400
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ error: 'invalid JSON' }))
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
        response.statusCode = 200
        response.setHeader('Content-Type', 'application/json')
        response.end(serializeOutputs(outputs))
        return
      }

      if (method === 'POST' && path === '/transactions') {
        const hash = computeTransactionHash(parseTransaction(body))
        transactionRequests.push(recorded)
        response.statusCode = 201
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify(Array.from(hash)))
        return
      }

      response.statusCode = 404
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ error: 'not found' }))
    })().catch((error: unknown) => {
      response.statusCode = 500
      response.setHeader('Content-Type', 'application/json')
      response.end(
        JSON.stringify({
          error: error instanceof Error ? error.message : 'internal stub error',
        }),
      )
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
