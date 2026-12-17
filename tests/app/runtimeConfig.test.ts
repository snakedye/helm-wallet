import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  RuntimeConfigError,
  loadRuntimeConfig,
  parseRuntimeConfig,
  runtimeConfigErrorMessage,
} from '../../src/app/runtimeConfig'

const jsonResponse = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
const node = {
  name: 'Dedicated Node',
  baseUrl: 'http://helm-node:3333',
  networkLabel: 'helm-testnet',
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('runtime configuration', () => {
  it('parses a dedicated node profile and trims a trailing slash', () => {
    expect(
      parseRuntimeConfig({
        dedicatedNode: { ...node, baseUrl: `${node.baseUrl}/` },
      }),
    ).toEqual({ dedicatedNode: node })
  })
  it('parses standalone configuration', () => {
    expect(parseRuntimeConfig({ dedicatedNode: null })).toEqual({
      dedicatedNode: null,
    })
  })
  it.each([
    ['null', null],
    ['string node', { dedicatedNode: 'node' }],
    ['empty name', { dedicatedNode: { ...node, name: '' } }],
    ['blank baseUrl', { dedicatedNode: { ...node, baseUrl: '   ' } }],
    [
      'overlong baseUrl',
      { dedicatedNode: { ...node, baseUrl: `http://${'a'.repeat(2_100)}` } },
    ],
  ])('rejects malformed configuration: %s', (_label, input) => {
    expect(() => parseRuntimeConfig(input)).toThrow(RuntimeConfigError)
  })
  it('loads only the same-origin config route with safe request options', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ dedicatedNode: node }))
    const config = await loadRuntimeConfig({ fetch: fetchMock as typeof fetch })
    expect(config.dedicatedNode?.baseUrl).toBe('http://helm-node:3333')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/config',
      expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
      }),
    )
  })
  it.each([
    [
      'request failure',
      async () => {
        throw new TypeError('offline')
      },
      'CONFIG_REQUEST_FAILED',
    ],
    [
      'non-OK response',
      async () => jsonResponse({}, 503),
      'CONFIG_REQUEST_FAILED',
    ],
    [
      'invalid JSON',
      async () =>
        new Response('not json', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      'CONFIG_INVALID',
    ],
  ] as const)('maps %s to typed errors', async (_label, impl, code) => {
    const fetchMock = vi.fn(impl) as unknown as typeof fetch
    await expect(loadRuntimeConfig({ fetch: fetchMock })).rejects.toMatchObject(
      { code },
    )
  })
  it('returns a safe message for unknown failures', () => {
    expect(runtimeConfigErrorMessage(new Error('boom'))).toBe(
      'The runtime configuration could not be loaded.',
    )
    expect(
      runtimeConfigErrorMessage(
        new RuntimeConfigError('specific', 'CONFIG_INVALID'),
      ),
    ).toBe('specific')
  })
})
