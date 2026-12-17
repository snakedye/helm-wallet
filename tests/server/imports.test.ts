import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
const serverDir = resolve(process.cwd(), 'server')
const sources = readdirSync(serverDir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
  .map((entry) => resolve(entry.parentPath, entry.name))
describe('production server imports', () => {
  it('never imports browser source omitted from the runtime image', () => {
    expect(sources.length).toBeGreaterThan(0)
    for (const file of sources) {
      for (const match of readFileSync(file, 'utf8').matchAll(
        /from\s+['"]([^'"]+)['"]/gu,
      )) {
        const specifier = match[1]!
        expect(
          specifier.startsWith('../src/'),
          `${file.slice(serverDir.length + 1)} imports browser source ${specifier}`,
        ).toBe(false)
      }
    }
  })
  it('only reaches shared runtime modules the image copies', () => {
    const dockerfile = readFileSync(
      resolve(process.cwd(), 'docker/frontend/Dockerfile'),
      'utf8',
    )
    expect(dockerfile).toMatch(/COPY --from=build \/app\/shared/u)
  })
})
