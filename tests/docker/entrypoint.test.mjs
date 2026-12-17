import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const script = resolve(root, 'docker/helm-node/entrypoint.sh')
const fixtures = []

function makeDir() {
  const dir = mkdtempSync(resolve(tmpdir(), 'helm-wallet-entrypoint-'))
  fixtures.push(dir)
  return dir
}

function baseEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('HELM_') || key === 'SECRET_KEY' || key === 'OUT_FILE') {
      delete env[key]
    }
  }
  return env
}

function runEntrypoint({ dir, keyFile, secret, outFile }) {
  return spawnSync(
    'sh',
    [script, 'sh', '-c', 'printf %s "$HELM_SECRET_KEY" > "$OUT_FILE"'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...baseEnv(),
        HELM_SECRET_KEY_FILE: keyFile,
        OUT_FILE: outFile,
        ...(secret === undefined ? {} : { HELM_SECRET_KEY: secret }),
      },
      timeout: 15_000,
    },
  )
}

function runEntrypointCommand({ dir, keyFile, env = {}, command }) {
  return spawnSync('sh', [script, 'sh', '-c', command], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...baseEnv(),
      HELM_SECRET_KEY_FILE: keyFile,
      ...env,
    },
    timeout: 15_000,
  })
}

function readKey(file) {
  return readFileSync(file, 'utf8').trim()
}

function modeOf(file) {
  return statSync(file).mode & 0o777
}

after(() => {
  for (const dir of fixtures.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('helm node entrypoint key lifecycle', () => {
  it('creates a fresh 32-byte hex key with mode 0600 and no log leakage', () => {
    const dir = makeDir()
    const keyFile = resolve(dir, 'secret.key')
    const outFile = resolve(dir, 'out')
    const result = runEntrypoint({ dir, keyFile, outFile })
    assert.equal(result.status, 0, result.stderr)
    assert.ok(existsSync(keyFile))
    const key = readKey(keyFile)
    assert.match(key, /^[0-9a-f]{64}$/u)
    assert.equal(readFileSync(outFile, 'utf8'), key)
    assert.equal(modeOf(keyFile), 0o600)
    assert.ok(!result.stdout.includes(key))
    assert.ok(!result.stderr.includes(key))
  })

  it('reuses the persisted key on restart', () => {
    const dir = makeDir()
    const keyFile = resolve(dir, 'secret.key')
    const firstOut = resolve(dir, 'first')
    const secondOut = resolve(dir, 'second')
    assert.equal(runEntrypoint({ dir, keyFile, outFile: firstOut }).status, 0)
    const first = readKey(keyFile)
    const firstStat = statSync(keyFile)
    assert.equal(runEntrypoint({ dir, keyFile, outFile: secondOut }).status, 0)
    const secondStat = statSync(keyFile)
    assert.equal(readKey(keyFile), first)
    assert.equal(readFileSync(secondOut, 'utf8'), first)
    assert.equal(secondStat.ino, firstStat.ino)
    assert.equal(secondStat.mtimeMs, firstStat.mtimeMs)
  })

  it('generates a different key for a separate data directory', () => {
    const firstDir = makeDir()
    const secondDir = makeDir()
    const firstFile = resolve(firstDir, 'secret.key')
    const secondFile = resolve(secondDir, 'secret.key')
    assert.equal(
      runEntrypoint({ dir: firstDir, keyFile: firstFile, outFile: resolve(firstDir, 'out') }).status,
      0,
    )
    assert.equal(
      runEntrypoint({
        dir: secondDir,
        keyFile: secondFile,
        outFile: resolve(secondDir, 'out'),
      }).status,
      0,
    )
    assert.notEqual(readKey(firstFile), readKey(secondFile))
  })

  it('honors an explicit HELM_SECRET_KEY without persisting or printing it', () => {
    const dir = makeDir()
    const keyFile = resolve(dir, 'secret.key')
    const outFile = resolve(dir, 'out')
    const explicit = 'ab'.repeat(32)
    const result = runEntrypoint({ dir, keyFile, secret: explicit, outFile })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(outFile, 'utf8'), explicit)
    assert.ok(!existsSync(keyFile), 'explicit keys must not be written to the volume')
    assert.ok(!result.stdout.includes(explicit))
    assert.ok(!result.stderr.includes(explicit))
  })

  it('repairs an overly permissive persisted key to mode 0600', () => {
    const dir = makeDir()
    const keyFile = resolve(dir, 'secret.key')
    writeFileSync(keyFile, `${'cd'.repeat(32)}\n`, { mode: 0o644 })
    const outFile = resolve(dir, 'out')
    assert.equal(runEntrypoint({ dir, keyFile, outFile }).status, 0)
    assert.equal(modeOf(keyFile), 0o600)
    assert.equal(readFileSync(outFile, 'utf8'), 'cd'.repeat(32))
  })
})

describe('helm node entrypoint storage and mining settings', () => {
  it('defaults to full storage without enabling mining', () => {
    const dir = makeDir()
    const result = runEntrypointCommand({
      dir,
      keyFile: resolve(dir, 'secret.key'),
      command:
        'printf "%s|%s|%s|%s|%s" "$HELM_API_PORT" "$HELM_P2P_PORT" "$HELM_INDEX_DB_PATH" "$HELM_BLOCK_FILE" "${HELM_MINING_ENABLED-}"',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(
      result.stdout,
      '3333|9000|/var/lib/helm/index.db|/var/lib/helm/blocks.dat|',
    )
  })

  it('preserves an empty block file setting for pruned storage', () => {
    const dir = makeDir()
    const result = runEntrypointCommand({
      dir,
      keyFile: resolve(dir, 'secret.key'),
      env: { HELM_BLOCK_FILE: '', HELM_GOSSIP_NAMESPACE: 'review-net' },
      command: 'printf "%s|%s" "$HELM_BLOCK_FILE" "$HELM_GOSSIP_NAMESPACE"',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, '|review-net')
  })
})
