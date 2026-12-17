import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import { gzipSync } from 'node:zlib'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { startServer } from '../../server/index.ts'
import type { RunningServer } from '../../server/index.ts'

const ASSET = 'index-B5BhPH-9.js'
const RAW = Buffer.from('console.log("hello helm wallet")'.repeat(50), 'utf8')
const GZ = gzipSync(RAW, { level: 9 })

let distDir: string
let server: RunningServer
let baseUrl: string

interface RawResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

function fetchRaw(path: string, headers: Record<string, string> = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl)
    const req = request(
      { hostname: url.hostname, port: url.port, path: url.pathname, headers },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

beforeAll(async () => {
  distDir = await mkdtemp(join(tmpdir(), 'helm-static-'))
  await mkdir(join(distDir, 'assets'), { recursive: true })
  await writeFile(join(distDir, 'index.html'), '<!doctype html><div>app</div>', 'utf8')
  await writeFile(join(distDir, 'assets', ASSET), RAW)
  await writeFile(join(distDir, 'assets', `${ASSET}.gz`), GZ)
  await writeFile(join(distDir, 'favicon.svg'), '<svg></svg>', 'utf8')

  server = await startServer({
    env: {
      PORT: '0',
      HELM_ALLOWED_HOSTS: '127.0.0.1,localhost',
      HELM_DEDICATED_NODE_URL: 'http://127.0.0.1:65535',
      HELM_GOSSIP_NAMESPACE: 'helm-test',
    },
    port: 0,
    host: '127.0.0.1',
    distDir,
  })
  baseUrl = server.url
})

afterAll(async () => {
  await server.close()
})

describe('static asset serving', () => {
  it('serves the gzip sibling when the client accepts it', async () => {
    const response = await fetchRaw(`/assets/${ASSET}`, {
      'accept-encoding': 'gzip, deflate',
    })
    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
    expect(response.headers['vary']).toBe('accept-encoding')
    expect(response.body.equals(GZ)).toBe(true)
    expect(response.headers['content-length']).toBe(String(GZ.byteLength))
  })

  it('falls back to raw bytes when the gzip artifact is missing', async () => {
    const plain = 'plain-abcdef12.js'
    await writeFile(join(distDir, 'assets', plain), RAW)
    const response = await fetchRaw(`/assets/${plain}`, {
      'accept-encoding': 'gzip',
    })
    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
    expect(response.body.equals(RAW)).toBe(true)
  })

  it('serves raw bytes when the client sends no accept-encoding', async () => {
    const response = await fetchRaw(`/assets/${ASSET}`)
    expect(response.body.equals(RAW)).toBe(true)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('marks hashed assets immutable and the shell no-cache', async () => {
    const asset = await fetchRaw(`/assets/${ASSET}`)
    expect(asset.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    )

    const shell = await fetchRaw('/')
    expect(shell.status).toBe(200)
    expect(shell.headers['cache-control']).toBe('no-cache')

    const deepLink = await fetchRaw('/activity')
    expect(deepLink.headers['cache-control']).toBe('no-cache')
  })

  it('keeps the security headers on compressed responses', async () => {
    const response = await fetchRaw(`/assets/${ASSET}`, {
      'accept-encoding': 'gzip',
    })
    expect(response.headers['x-content-type-options']).toBe('nosniff')
    expect(response.headers['x-frame-options']).toBe('DENY')
    expect(response.headers['referrer-policy']).toBe('no-referrer')
    expect(response.headers['content-security-policy']).toContain("default-src 'self'")
  })
})
