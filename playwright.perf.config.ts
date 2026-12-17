import { defineConfig, devices } from '@playwright/test'

const APP_PORT = Number(process.env.PERF_APP_PORT ?? '8180')
const STUB_PORT = Number(process.env.PERF_STUB_PORT ?? '3434')

// Shared e2e helpers read STUB_PORT at import time; point them at the perf stub.
process.env.STUB_PORT = String(STUB_PORT)
process.env.E2E_STUB_PORT = String(STUB_PORT)

/**
 * On-demand performance harness. Kept separate from playwright.config.ts so
 * changing the functional browser matrix never changes the measured profile.
 * CPU/network throttling is applied by the harness fixtures via CDP.
 */
export default defineConfig({
  testDir: './tests/perf',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    ...devices['Pixel 7'],
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  webServer: [
    {
      command: 'npx tsx tests/e2e/stub-node.ts',
      url: `http://127.0.0.1:${STUB_PORT}/__test/health`,
      reuseExistingServer: false,
      timeout: 20_000,
      env: {
        STUB_PORT: String(STUB_PORT),
      },
    },
    {
      command: 'node server/index.ts',
      url: `http://127.0.0.1:${APP_PORT}/healthz`,
      reuseExistingServer: false,
      timeout: 20_000,
      env: {
        PORT: String(APP_PORT),
        HELM_ALLOWED_HOSTS: '127.0.0.1,localhost',
        HELM_DEDICATED_NODE_URL: `http://127.0.0.1:${STUB_PORT}`,
        HELM_GOSSIP_NAMESPACE: 'helm-perf',
      },
    },
  ],
  projects: [
    {
      name: 'mobile-4g',
      use: { ...devices['Pixel 7'] },
    },
  ],
})
