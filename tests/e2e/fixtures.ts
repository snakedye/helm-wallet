import { test as base, expect } from '@playwright/test'
import { STUB_URL } from './helpers'

/** Routes the dedicated node profile to this worker's isolated stub state. */
export const test = base.extend({
  context: async ({ context }, use) => {
    await context.route('**/api/config', async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as {
        dedicatedNode?: { baseUrl?: string } | null
      }
      if (body.dedicatedNode != null) body.dedicatedNode.baseUrl = STUB_URL
      await route.fulfill({ response, json: body })
    })
    await use(context)
  },
})
export { expect }
