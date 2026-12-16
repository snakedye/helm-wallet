import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { stringify as stringifyLosslessJson } from 'lossless-json'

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

export interface RecordingStubOptions {
  /** JSON payload returned by POST /transactions. Defaults to 32 zero bytes. */
  readonly broadcastHash?: readonly number[]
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
 * syntactically valid 32-byte transaction hash array.
 */
export async function startRecordingStub(
  outputs: readonly OutputEntry[],
  options: RecordingStubOptions = {},
): Promise<RecordingStub> {
  const outputsRequests: RecordedRequest[] = []
  const transactionRequests: RecordedRequest[] = []
  const broadcastHash = options.broadcastHash ?? Array.from({ length: 32 }, () => 0)

  if (broadcastHash.length !== 32) {
    throw new Error('broadcastHash must contain exactly 32 bytes')
  }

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
        transactionRequests.push(recorded)
        response.statusCode = 201
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify(broadcastHash))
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
