import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { checkEnv } from '../../scripts/check-env.mjs'

const EXAMPLE = readFileSync(join(process.cwd(), '.env.example'), 'utf8')
const fixtures = []
function makeFixture({ env = '\n', tracked = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'helm-wallet-env-'))
  fixtures.push(root)
  const git = (args) => execFileSync('git', args, { cwd: root })
  git(['init', '--quiet'])
  writeFileSync(join(root, '.env.example'), 'EXAMPLE=1\n')
  writeFileSync(join(root, '.gitignore'), '.env\n.env.*\n!.env.example\n')
  git(['add', '.env.example', '.gitignore'])
  if (env !== null) writeFileSync(join(root, '.env'), env)
  if (tracked) git(['add', '--force', '.env'])
  return root
}
const checksum = (path) =>
  createHash('sha256').update(readFileSync(path)).digest('hex')
afterEach(() => {
  for (const root of fixtures.splice(0))
    rmSync(root, { recursive: true, force: true })
})

describe('local environment safety', () => {
  it('preserves the real repository environment', () => {
    expect(() => checkEnv()).not.toThrow()
  })
  it('requires a local file when none was created by setup', () => {
    const root = makeFixture({ env: null })
    expect(existsSync(join(root, '.env'))).toBe(false)
    expect(() => checkEnv(root)).toThrow('.env must exist locally')
  })
  it('rejects a tracked environment file', () => {
    expect(() => checkEnv(makeFixture({ tracked: true }))).toThrow(
      '.env must not be tracked by Git',
    )
  })
  it('preserves bytes across repeated setup checks', () => {
    const root = makeFixture({ env: 'LOCAL_ONLY=value\n' }),
      path = join(root, '.env'),
      before = checksum(path)
    checkEnv(root)
    checkEnv(root)
    expect(checksum(path)).toBe(before)
  })
  it('ignores local variants while allowing the example file', () => {
    const root = makeFixture()
    for (const path of ['.env.local', '.env.production'])
      expect(
        execFileSync('git', ['check-ignore', path], {
          cwd: root,
          encoding: 'utf8',
        }).trim(),
      ).toBe(path)
    expect(() =>
      execFileSync('git', ['check-ignore', '.env.example'], { cwd: root }),
    ).toThrow()
  })
})

describe('revised environment example', () => {
  it('ships Helm 0.3 defaults with no bootstrap peer and mining disabled', () => {
    for (const pattern of [
      /^HELM_GOSSIP_NAMESPACE=\s*$/mu,
      /^HELM_BOOTSTRAP_MULTIADDR=\s*$/mu,
      /^HELM_MINING_ENABLED=false$/mu,
    ])
      expect(EXAMPLE).toMatch(pattern)
    expect(EXAMPLE).not.toContain('helm-testnet')
    expect(EXAMPLE).not.toContain('142.137.247.78')
  })
  it('documents environment review, fresh storage, and identity limits', () => {
    for (const pattern of [
      /Existing \.env files[\s\S]*override the Compose defaults/iu,
      /down -v.*destroys node keys and ledgers/iu,
      /dishonest node can still lie/iu,
      /rejects incompatible storage/iu,
    ])
      expect(EXAMPLE).toMatch(pattern)
    expect(EXAMPLE).toContain('helm-v03-data')
  })
})
