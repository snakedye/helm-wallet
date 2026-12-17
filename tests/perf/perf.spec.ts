import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { resetStub } from '../e2e/helpers'
import {
  fixtureAges,
  setLatency,
  setupFixture,
  type FixtureName,
} from './fixtures'

interface StubPerfState {
  statusRequests: number
  infoRequests: number
  outputRequests: number
}
interface Result {
  fixture: FixtureName
  bytes: number
  firstContentfulPaintMs: number
  usableMs: number
  statusRequestsWhileVisible: number
  statusRequestsWhileHidden: number
  visibleWindowMs: number
  hiddenWindowMs: number
  longTaskCount: number
  longTaskMs: number
}
const BASELINE_PATH = new URL('./baseline.json', import.meta.url)
const results: Partial<Record<FixtureName, Result>> = {}
const blankResult = (fixture: FixtureName): Result => ({
  fixture,
  bytes: 0,
  firstContentfulPaintMs: 0,
  usableMs: 0,
  statusRequestsWhileVisible: 0,
  statusRequestsWhileHidden: 0,
  visibleWindowMs: 0,
  hiddenWindowMs: 0,
  longTaskCount: 0,
  longTaskMs: 0,
})
async function stubState(request: APIRequestContext): Promise<StubPerfState> {
  const response = await request.get('http://127.0.0.1:3434/__test/state')
  expect(response.ok()).toBe(true)
  return (await response.json()) as StubPerfState
}
async function throttle(
  page: Page,
  cpuRate: number,
  latencyMs: number,
): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate })
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: latencyMs,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  })
}
async function setVisibility(
  page: Page,
  state: 'visible' | 'hidden',
): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => value,
    })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
}
async function watchLongTasks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = globalThis as unknown as { __longTasks: number[] }
    target.__longTasks = []
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        target.__longTasks.push(entry.duration)
    }).observe({ type: 'longtask', buffered: true })
  })
}
const clearLongTasks = (page: Page) =>
  page.evaluate(() => {
    ;(globalThis as unknown as { __longTasks: number[] }).__longTasks = []
  })
async function longTasks(page: Page): Promise<{ count: number; ms: number }> {
  const durations = await page.evaluate(
    () =>
      (globalThis as unknown as { __longTasks: number[] }).__longTasks ?? [],
  )
  return {
    count: durations.length,
    ms: Math.round(durations.reduce((sum, value) => sum + value, 0)),
  }
}
test.beforeEach(async ({ request }) => {
  await resetStub(request)
})

test('cold start: typical fixture on throttled mobile 4G', async ({ page }) => {
  await throttle(page, 4, 100)
  await page.goto('/')
  await page.getByLabel('Vault password').fill('correct horse battery')
  await page.getByLabel('Confirm password').fill('correct horse battery')
  await page.getByRole('button', { name: 'Create wallet' }).click()
  await expect(
    page.getByRole('heading', { name: 'Wallet created' }),
  ).toBeVisible()
  await page.getByLabel('Vault password').fill('correct horse battery')
  await page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Home', level: 1 }),
  ).toBeVisible()
  const metrics = await page.evaluate(() => {
    const navigation = performance.getEntriesByType('navigation')[0]
    const fcp = performance
      .getEntriesByType('paint')
      .find((entry) => entry.name === 'first-contentful-paint')
    const resources = performance.getEntriesByType(
      'resource',
    ) as PerformanceResourceTiming[]
    return {
      bytes: resources.reduce(
        (sum, entry) => sum + (entry.transferSize ?? 0),
        0,
      ),
      fcp: Math.round(fcp?.startTime ?? 0),
      usable: Math.round(navigation?.duration ?? 0),
    }
  })
  results.typical = {
    ...blankResult('typical'),
    bytes: metrics.bytes,
    firstContentfulPaintMs: metrics.fcp,
    usableMs: metrics.usable,
  }
  expect(metrics.bytes).toBeGreaterThan(0)
})

test('idle burn: heavy fixture pauses when hidden', async ({
  page,
  request,
}) => {
  await setLatency(request, 150)
  await setupFixture(page, 'heavy')
  await throttle(page, 4, 150)
  await setVisibility(page, 'visible')
  const before = await stubState(request)
  await page.waitForTimeout(60_000)
  const visible = await stubState(request)
  await setVisibility(page, 'hidden')
  await page.waitForTimeout(3_000)
  const hiddenStart = await stubState(request)
  await page.waitForTimeout(20_000)
  const hidden = await stubState(request)
  const statusRequestsWhileVisible =
    visible.statusRequests - before.statusRequests
  const statusRequestsWhileHidden =
    hidden.statusRequests - hiddenStart.statusRequests
  results.heavy = {
    ...blankResult('heavy'),
    statusRequestsWhileVisible,
    statusRequestsWhileHidden,
    visibleWindowMs: 60_000,
    hiddenWindowMs: 20_000,
  }
  expect(fixtureAges()).toContain(240)
  expect(statusRequestsWhileVisible).toBeGreaterThan(0)
  expect(statusRequestsWhileHidden).toBe(0)
})

test('interaction smoothness: heavy fixture list and send typing', async ({
  page,
}) => {
  await setupFixture(page, 'heavy')
  await throttle(page, 4, 150)
  await watchLongTasks(page)
  const nav = page.getByRole('navigation', { name: 'Primary' })
  await nav.getByRole('link', { name: 'Activity', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Activity', level: 1 }),
  ).toBeVisible()
  // The heading renders before local activity loads, so wait for actual rows.
  await page.waitForFunction(
    () => document.querySelectorAll('li').length > 20,
    undefined,
    { timeout: 30_000 },
  )
  // Attribute cost precisely: clear the buffer after the list has mounted.
  await clearLongTasks(page)
  await page.evaluate(() => {
    const scroller = document.scrollingElement
    if (scroller !== null)
      for (let i = 0; i < 20; i += 1) scroller.scrollTop = i * 200
  })
  const scrollTasks = await longTasks(page)
  const renderedRows = await page.evaluate(
    () => document.querySelectorAll('li').length,
  )
  const listRendered = renderedRows > 20
  // Typing cost measured separately, then combined for the reported figure.
  await clearLongTasks(page)
  await nav.getByRole('link', { name: 'Send', exact: true }).click()
  await page.getByLabel('Amount').fill('0.123456')
  const typingTasks = await longTasks(page)
  const tasks = {
    count: scrollTasks.count + typingTasks.count,
    ms: scrollTasks.ms + typingTasks.ms,
  }
  console.log(
    `PERF activity list: rows=${renderedRows} scrollLongTasks=${scrollTasks.count}/${scrollTasks.ms}ms typingLongTasks=${typingTasks.count}/${typingTasks.ms}ms`,
  )
  expect(
    listRendered,
    'activity list did not render seeded records; interaction metrics are invalid',
  ).toBe(true)
  results.heavy = {
    ...(results.heavy ?? blankResult('heavy')),
    longTaskCount: tasks.count,
    longTaskMs: tasks.ms,
  }
  expect(tasks.count).toBeGreaterThanOrEqual(0)
})

test.afterAll(async () => {
  const exists = await readFile(BASELINE_PATH, 'utf8').then(
    () => true,
    () => false,
  )
  if (exists) return
  await mkdir(new URL('./', BASELINE_PATH), { recursive: true })
  await writeFile(
    BASELINE_PATH,
    `${JSON.stringify({ recordedAt: new Date().toISOString(), results }, null, 2)}\n`,
    'utf8',
  )
})
