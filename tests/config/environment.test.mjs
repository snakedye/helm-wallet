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
  execFileSync('git', ['init', '--quiet'], { cwd: root })
  writeFileSync(join(root, '.env.example'), 'EXAMPLE=1\n')
  writeFileSync(join(root, '.gitignore'), '.env\n.env.*\n!.env.example\n')
  execFileSync('git', ['add', '.env.example', '.gitignore'], { cwd: root })
  if (env !== null) {
    writeFileSync(join(root, '.env'), env)
  }
  if (tracked) {
    execFileSync('git', ['add', '--force', '.env'], { cwd: root })
  }
  return root
}

function checksum(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

afterEach(() => {
  for (const root of fixtures.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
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
    const root = makeFixture({ tracked: true })
    expect(() => checkEnv(root)).toThrow('.env must not be tracked by Git')
  })

  it('preserves bytes across repeated setup checks', () => {
    const root = makeFixture({ env: 'LOCAL_ONLY=value\n' })
    const path = join(root, '.env')
    const before = checksum(path)
    checkEnv(root)
    checkEnv(root)
    expect(checksum(path)).toBe(before)
  })

  it('ignores local variants while allowing the example file', () => {
    const root = makeFixture()
    for (const path of ['.env.local', '.env.production']) {
      expect(execFileSync('git', ['check-ignore', path], { cwd: root, encoding: 'utf8' }).trim()).toBe(path)
    }
    expect(() => execFileSync('git', ['check-ignore', '.env.example'], { cwd: root })).toThrow()
  })
})

describe('revised environment example', () => {
  it('ships revised pilot defaults without a legacy peer or mining default', () => {
    expect(EXAMPLE).toContain('HELM_NETWORK_PROFILE=helm-revised-pilot-v1')
    expect(EXAMPLE).toContain('HELM_NETWORK_NAME=helm-exp-pilot')
    expect(EXAMPLE).toContain('HELM_DEDICATED_NETWORK_LABEL=Helm revised pilot')
    expect(EXAMPLE).toMatch(/^HELM_BOOTSTRAP_MULTIADDR=\s*$/mu)
    expect(EXAMPLE).toMatch(/^HELM_MINING_DIFFICULTY=\s*$/mu)
    expect(EXAMPLE).not.toContain('helm-testnet')
    expect(EXAMPLE).not.toContain('142.137.247.78')
  })

  it('documents environment review, fresh storage, and identity limits', () => {
    expect(EXAMPLE).toMatch(/Existing \.env files[\s\S]*override the Compose defaults/iu)
    expect(EXAMPLE).toContain('helm-revised-data')
    expect(EXAMPLE).toContain('helm-data')
    expect(EXAMPLE).toMatch(/rollback/iu)
    expect(EXAMPLE).toMatch(/dishonest node can still lie/iu)
    expect(EXAMPLE).toMatch(/no legacy quarantine\/reindex state/iu)
    expect(EXAMPLE).toMatch(/actual difficulty[\s\S]{0,80}profile[\s\S]{0,40}parent mask/iu)
  })
})
