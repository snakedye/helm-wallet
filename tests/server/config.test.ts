// @vitest-environment node
import { request as httpRequest } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  loadHost,
  loadPort,
  loadRuntimeConfig,
  loadServerSecurityConfig,
  normalizeNodeBaseUrl,
} from '../../server/config.ts'
import { startServer } from '../../server/index.ts'
import type { RunningServer, StartServerOptions } from '../../server/index.ts'
const servers: RunningServer[] = []
const tempDirs: string[] = []
const DEDICATED = {
  dedicatedNode: {
    name: 'Dedicated Node',
    baseUrl: 'http://helm-node:3333',
    networkLabel: 'helm-testnet',
  },
}
async function start(
  options: Partial<StartServerOptions> = {},
): Promise<RunningServer> {
  const server = await startServer({
    port: 0,
    host: '127.0.0.1',
    distDir: `${process.cwd()}/dist`,
    env: {},
    fetch: vi.fn<typeof fetch>(),
    ...options,
  })
  servers.push(server)
  return server
}
async function startWithDist() {
  const directory = await mkdtemp(join(tmpdir(), 'helm-dist-'))
  tempDirs.push(directory)
  await mkdir(join(directory, 'assets'), { recursive: true })
  await Promise.all([
    writeFile(
      join(directory, 'index.html'),
      '<!doctype html><html><body><div id="root">helm-wallet</div></body></html>',
    ),
    writeFile(join(directory, 'assets', 'app.js'), 'export const value = 1\n'),
    writeFile(join(directory, 'style.css'), 'body { color: black }\n'),
    writeFile(
      join(directory, 'icon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    ),
  ])
  return start({ distDir: directory })
}
async function rawGet(
  baseUrl: string,
  path: string,
  method = 'GET',
  extraHeaders: Record<string, string> = {},
) {
  const parsed = new URL(baseUrl)
  return new Promise<{
    status: number
    headers: IncomingHttpHeaders
    body: string
  }>((resolve, reject) => {
    const request = httpRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path,
        method,
        headers: { host: parsed.host, ...extraHeaders },
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    request.on('error', reject)
    request.end()
  })
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})
describe('runtime configuration', () => {
  it('returns standalone configuration by default', () => {
    expect(loadRuntimeConfig({})).toEqual({ dedicatedNode: null })
    expect(
      loadRuntimeConfig({
        HELM_DEDICATED_NODE_URL: '   ',
        HELM_GOSSIP_NAMESPACE: 'helm-testnet',
      }),
    ).toEqual({ dedicatedNode: null })
  })
  it('returns the dedicated profile from environment values', () => {
    expect(
      loadRuntimeConfig({
        HELM_DEDICATED_NODE_URL: 'http://helm-node:3333/',
        HELM_GOSSIP_NAMESPACE: ' helm-testnet ',
      }),
    ).toEqual(DEDICATED)
  })
  it.each([undefined, '', '   '])(
    'uses the default label for namespace %j',
    (namespace) => {
      expect(
        loadRuntimeConfig({
          HELM_DEDICATED_NODE_URL: 'http://helm-node:3333',
          HELM_GOSSIP_NAMESPACE: namespace,
        }),
      ).toEqual({
        dedicatedNode: {
          name: 'Dedicated Node',
          baseUrl: 'http://helm-node:3333',
          networkLabel: 'Helm 0.3',
        },
      })
    },
  )
  it('rejects an invalid dedicated node URL', () => {
    expect(() =>
      loadRuntimeConfig({
        HELM_DEDICATED_NODE_URL: 'http://user:secret@helm-node:3333',
        HELM_GOSSIP_NAMESPACE: 'helm-testnet',
      }),
    ).toThrow(/node URL/i)
  })
  it('defaults PORT to 8080 and parses explicit ports', () => {
    expect(DEFAULT_PORT).toBe(8080)
    for (const [env, expected] of [
      [{}, 8080],
      [{ PORT: '' }, 8080],
      [{ PORT: '0' }, 0],
      [{ PORT: '9090' }, 9090],
    ] as const) {
      expect(loadPort(env)).toBe(expected)
    }
  })
  it('rejects malformed ports', () => {
    for (const PORT of ['abc', '-1', '1.5', '65536', '8080x']) {
      expect(() => loadPort({ PORT })).toThrow(/PORT/i)
    }
  })
  it('normalizes valid node base URLs and rejects unsafe ones', () => {
    expect(normalizeNodeBaseUrl('https://example.test/helm/')).toBe(
      'https://example.test/helm',
    )
    expect(normalizeNodeBaseUrl('http://127.0.0.1:8787')).toBe(
      'http://127.0.0.1:8787',
    )
    expect(() => normalizeNodeBaseUrl('http://example.test/?query=1')).toThrow(
      /node URL/i,
    )
  })
})
describe('server runtime endpoints', () => {
  it('serves standalone /api/config without caching', async () => {
    const server = await start()
    const response = await fetch(`${server.url}/api/config`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ dedicatedNode: null })
  })
  it('serves the dedicated profile from environment values', async () => {
    const server = await start({
      env: {
        HELM_DEDICATED_NODE_URL: 'http://helm-node:3333',
        HELM_GOSSIP_NAMESPACE: 'helm-testnet',
        WALLET_SECRET: 'must-not-be-returned',
      },
    })
    const body = (await (await fetch(`${server.url}/api/config`)).json()) as {
      dedicatedNode: unknown
    }
    expect(body).toEqual(DEDICATED)
    expect(JSON.stringify(body)).not.toContain('must-not-be-returned')
  })
  it('rejects unsupported methods on runtime endpoints', async () => {
    const server = await start()
    for (const path of ['/api/config', '/healthz']) {
      expect(
        (await fetch(`${server.url}${path}`, { method: 'POST' })).status,
      ).toBe(405)
    }
  })
  it('reports liveness without contacting a node', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const server = await start({ fetch: fetchMock })
    const response = await fetch(`${server.url}/healthz`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('returns JSON 404 for unknown API routes', async () => {
    const server = await start()
    const response = await fetch(`${server.url}/api/unknown`)
    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(await response.json()).toMatchObject({
      error: { code: 'NOT_FOUND' },
    })
  })
})
describe('request host and origin security', () => {
  it('rejects a foreign Host header before any upstream request', async () => {
    const upstream = vi.fn<typeof fetch>()
    const server = await start({ fetch: upstream })
    const response = await rawGet(server.url, '/api/helm/info', 'GET', {
      host: 'evil.test',
    })
    expect(response.status).toBe(403)
    expect(JSON.parse(response.body)).toMatchObject({
      error: { code: 'CROSS_ORIGIN_REQUEST' },
    })
    expect(upstream).not.toHaveBeenCalled()
  })
  it('rejects a foreign Host even when Origin matches that host', async () => {
    const upstream = vi.fn<typeof fetch>()
    const server = await start({ fetch: upstream })
    const response = await rawGet(server.url, '/api/helm/info', 'GET', {
      host: 'evil.test',
      origin: 'http://evil.test',
    })
    expect(response.status).toBe(403)
    expect(upstream).not.toHaveBeenCalled()
  })
  it('accepts the configured Host and matching HTTP Origin', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    const server = await start({ fetch: upstream })
    const host = new URL(server.url).host
    const response = await rawGet(server.url, '/api/helm/info', 'GET', {
      origin: `http://${host}`,
      'x-helm-node-url': 'http://node.test:3333',
    })
    expect(response.status).toBe(200)
    expect(upstream).toHaveBeenCalledTimes(1)
  })
  it('rejects an Origin whose scheme differs from the server origin', async () => {
    const upstream = vi.fn<typeof fetch>()
    const server = await start({ fetch: upstream })
    const host = new URL(server.url).host
    const response = await rawGet(server.url, '/api/helm/info', 'GET', {
      origin: `https://${host}`,
    })
    expect(response.status).toBe(403)
    expect(upstream).not.toHaveBeenCalled()
  })
  it('defaults to loopback and permits explicit container binding', () => {
    expect(DEFAULT_HOST).toBe('127.0.0.1')
    expect(loadHost({})).toBe('127.0.0.1')
    expect(loadHost({ HOST: '0.0.0.0' })).toBe('0.0.0.0')
  })
  it('loads explicit host allowlists and public origins', () => {
    expect(
      loadServerSecurityConfig({
        HELM_ALLOWED_HOSTS: 'Wallet.Example, [::1]',
        HELM_PUBLIC_ORIGIN: 'https://wallet.example',
      }),
    ).toEqual({
      allowedHosts: ['wallet.example', '::1'],
      publicOrigin: 'https://wallet.example',
    })
    expect(() =>
      loadServerSecurityConfig({ HELM_ALLOWED_HOSTS: ' , ' }),
    ).toThrow('at least one host')
    expect(() =>
      loadServerSecurityConfig({
        HELM_PUBLIC_ORIGIN: 'https://wallet.example/path',
      }),
    ).toThrow('only scheme, host, and port')
    expect(
      loadServerSecurityConfig({
        HELM_PUBLIC_ORIGIN: 'https://wallet.example:8443',
      }),
    ).toMatchObject({
      allowedHosts: expect.arrayContaining(['wallet.example']),
      publicOrigin: 'https://wallet.example:8443',
    })
    expect(() =>
      loadServerSecurityConfig({ HELM_ALLOWED_HOSTS: 'wallet.example:8443' }),
    ).toThrow('must not include ports')
  })
})
describe('production static serving', () => {
  it('serves the SPA shell, assets, and MIME types', async () => {
    const server = await startWithDist()
    const index = await fetch(`${server.url}/`)
    const csp = index.headers.get('content-security-policy')
    expect(index.status).toBe(200)
    expect(index.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(csp).toContain("default-src 'self'")
    expect(csp).not.toContain('unsafe-inline')
    expect(csp).not.toContain('data:')
    expect(index.headers.get('x-content-type-options')).toBe('nosniff')
    expect(index.headers.get('x-frame-options')).toBe('DENY')
    expect(index.headers.get('referrer-policy')).toBe('no-referrer')
    expect(await index.text()).toContain('helm-wallet')
    for (const [path, type] of [
      ['/assets/app.js', 'text/javascript; charset=utf-8'],
      ['/style.css', 'text/css; charset=utf-8'],
      ['/icon.svg', 'image/svg+xml'],
    ] as const) {
      const response = await fetch(`${server.url}${path}`)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe(type)
    }
  })
  it('falls back to index.html for non-API navigation routes', async () => {
    const server = await startWithDist()
    for (const path of ['/wallet', '/wallet/settings/', '/deep/link']) {
      const response = await fetch(`${server.url}${path}`)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe(
        'text/html; charset=utf-8',
      )
      expect(await response.text()).toContain('helm-wallet')
    }
  })
  it('does not fall back for missing asset files', async () => {
    const server = await startWithDist()
    expect((await fetch(`${server.url}/assets/missing.js`)).status).toBe(404)
  })
  it('blocks encoded path traversal attempts', async () => {
    const server = await startWithDist()
    for (const path of [
      '/%2e%2e/%2e%2e/etc/passwd',
      '/..%2f..%2fetc/passwd',
      '/assets/%2e%2e/%2e%2e/%2e%2e/etc/passwd',
      '/%2e%2e%5c%2e%2e%5cetc%5cpasswd',
    ]) {
      const response = await rawGet(server.url, path)
      expect(response.status).toBe(404)
      expect(response.body).not.toContain('root:')
    }
  })
  it('supports HEAD requests without a body', async () => {
    const server = await startWithDist()
    const response = await rawGet(server.url, '/assets/app.js', 'HEAD')
    expect(response.status).toBe(200)
    expect(response.body).toBe('')
    expect(response.headers['content-type']).toBe(
      'text/javascript; charset=utf-8',
    )
    expect(response.headers['content-length']).toBe(
      String(Buffer.byteLength('export const value = 1\n')),
    )
  })
  it('rejects unsupported static methods', async () => {
    const server = await startWithDist()
    expect(
      (await fetch(`${server.url}/assets/app.js`, { method: 'DELETE' })).status,
    ).toBe(405)
  })
})
