import { defineConfig, devices } from '@playwright/test'

const APP_PORT = Number(process.env.E2E_APP_PORT ?? '8080')
const STUB_PORT = Number(process.env.E2E_STUB_PORT ?? '3334')

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  timeout: 30_000,
  expect: {
    timeout: 7_500,
  },
  reporter:
    process.env.CI === undefined
      ? [['list']]
      : [['github'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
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
        HELM_GOSSIP_NAMESPACE: 'helm-wallet',
      },
    },
  ],
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'mobile-chrome',
      use: { ...devices['Pixel 7'] },
    },
    {
      name: 'mobile-safari',
      use: { ...devices['iPhone 14'] },
    },
  ],
})
