import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request, type IncomingHttpHeaders } from 'node:http'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startServer } from '../../server/index.ts'
import type { RunningServer } from '../../server/index.ts'
const ASSET = 'index-B5BhPH-9.js'
const RAW = Buffer.from('console.log("hello helm wallet")'.repeat(50), 'utf8')
const GZ = gzipSync(RAW, { level: 9 })
let distDir: string, server: RunningServer, baseUrl: string
function fetchRaw(path: string, headers: Record<string, string> = {}) {
  return new Promise<{
    status: number
    headers: IncomingHttpHeaders
    body: Buffer
  }>((resolve, reject) => {
    request(new URL(path, baseUrl), { headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }),
      )
    })
      .on('error', reject)
      .end()
  })
}
beforeAll(async () => {
  distDir = await mkdtemp(join(tmpdir(), 'helm-static-'))
  await mkdir(join(distDir, 'assets'), { recursive: true })
  await Promise.all([
    writeFile(
      join(distDir, 'index.html'),
      '<!doctype html><div>app</div>',
      'utf8',
    ),
    writeFile(join(distDir, 'assets', ASSET), RAW),
    writeFile(join(distDir, 'assets', `${ASSET}.gz`), GZ),
    writeFile(join(distDir, 'favicon.svg'), '<svg></svg>', 'utf8'),
  ])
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
    const res = await fetchRaw(`/assets/${ASSET}`, {
      'accept-encoding': 'gzip, deflate',
    })
    expect(res).toMatchObject({
      status: 200,
      headers: {
        'content-encoding': 'gzip',
        vary: 'accept-encoding',
        'content-length': String(GZ.byteLength),
      },
    })
    expect(res.body.equals(GZ)).toBe(true)
  })
  it('falls back to raw bytes when the gzip artifact is missing', async () => {
    const plain = 'plain-abcdef12.js'
    await writeFile(join(distDir, 'assets', plain), RAW)
    const res = await fetchRaw(`/assets/${plain}`, {
      'accept-encoding': 'gzip',
    })
    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBeUndefined()
    expect(res.body.equals(RAW)).toBe(true)
  })
  it('serves raw bytes when the client sends no accept-encoding', async () => {
    const res = await fetchRaw(`/assets/${ASSET}`)
    expect(res.body.equals(RAW)).toBe(true)
    expect(res.headers['content-encoding']).toBeUndefined()
  })
  it('marks hashed assets immutable and the shell no-cache', async () => {
    expect((await fetchRaw(`/assets/${ASSET}`)).headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    )
    const shell = await fetchRaw('/')
    expect(shell).toMatchObject({
      status: 200,
      headers: { 'cache-control': 'no-cache' },
    })
    expect((await fetchRaw('/activity')).headers['cache-control']).toBe(
      'no-cache',
    )
  })
  it('keeps the security headers on compressed responses', async () => {
    const res = await fetchRaw(`/assets/${ASSET}`, {
      'accept-encoding': 'gzip',
    })
    expect(res.headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
    })
    expect(res.headers['content-security-policy']).toContain(
      "default-src 'self'",
    )
  })
})
