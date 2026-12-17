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
const makeKey = () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'helm-wallet-entrypoint-'))
  fixtures.push(dir)
  return { dir, keyFile: resolve(dir, 'secret.key') }
}
const baseEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith('HELM_') && key !== 'SECRET_KEY' && key !== 'OUT_FILE',
    ),
  )
const runEntrypoint = ({
  dir,
  keyFile,
  secret,
  outFile,
  env = {},
  command,
}) => {
  const fullEnv = {
    ...baseEnv(),
    HELM_SECRET_KEY_FILE: keyFile,
    ...env,
    ...(outFile === undefined
      ? {}
      : {
          OUT_FILE: outFile,
          ...(secret === undefined ? {} : { HELM_SECRET_KEY: secret }),
        }),
  }
  return spawnSync(
    'sh',
    [
      script,
      'sh',
      '-c',
      outFile === undefined
        ? command
        : 'printf %s "$HELM_SECRET_KEY" > "$OUT_FILE"',
    ],
    { cwd: dir, encoding: 'utf8', env: fullEnv, timeout: 15_000 },
  )
}
const runOut = (dir, keyFile, outName, extra = {}) => {
  const outFile = resolve(dir, outName)
  return { outFile, result: runEntrypoint({ dir, keyFile, outFile, ...extra }) }
}
const readKey = (file) => readFileSync(file, 'utf8').trim()
const modeOf = (file) => statSync(file).mode & 0o777
const define = (cases) => cases.forEach(([name, fn]) => it(name, fn))
const expectStorage = (spec, stdout) => {
  const { dir, keyFile } = makeKey()
  const result = runEntrypoint({ dir, keyFile, ...spec })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, stdout)
}
after(() =>
  fixtures
    .splice(0)
    .forEach((dir) => rmSync(dir, { recursive: true, force: true })),
)
describe('helm node entrypoint key lifecycle', () => {
  define([
    [
      'creates a fresh 32-byte hex key with mode 0600 and no log leakage',
      () => {
        const { dir, keyFile } = makeKey()
        const { outFile, result } = runOut(dir, keyFile, 'out')
        assert.equal(result.status, 0, result.stderr)
        const key = readKey(keyFile)
        assert.match(key, /^[0-9a-f]{64}$/u)
        assert.deepEqual(
          [
            existsSync(keyFile),
            readFileSync(outFile, 'utf8'),
            modeOf(keyFile),
            result.stdout.includes(key),
            result.stderr.includes(key),
          ],
          [true, key, 0o600, false, false],
        )
      },
    ],
    [
      'reuses the persisted key on restart',
      () => {
        const { dir, keyFile } = makeKey()
        const first = runOut(dir, keyFile, 'first')
        const firstKey = readKey(keyFile)
        const firstStat = statSync(keyFile)
        const second = runOut(dir, keyFile, 'second')
        const secondStat = statSync(keyFile)
        assert.deepEqual(
          [
            first.result.status,
            second.result.status,
            readKey(keyFile),
            readFileSync(second.outFile, 'utf8'),
            secondStat.ino,
            secondStat.mtimeMs,
          ],
          [0, 0, firstKey, firstKey, firstStat.ino, firstStat.mtimeMs],
        )
      },
    ],
    [
      'generates a different key for a separate data directory',
      () => {
        const first = makeKey()
        const second = makeKey()
        assert.deepEqual(
          [
            runOut(first.dir, first.keyFile, 'out').result.status,
            runOut(second.dir, second.keyFile, 'out').result.status,
          ],
          [0, 0],
        )
        assert.notEqual(readKey(first.keyFile), readKey(second.keyFile))
      },
    ],
    [
      'honors an explicit HELM_SECRET_KEY without persisting or printing it',
      () => {
        const { dir, keyFile } = makeKey()
        const explicit = 'ab'.repeat(32)
        const { outFile, result } = runOut(dir, keyFile, 'out', {
          secret: explicit,
        })
        assert.equal(result.status, 0, result.stderr)
        assert.deepEqual(
          [
            readFileSync(outFile, 'utf8'),
            existsSync(keyFile),
            result.stdout.includes(explicit),
            result.stderr.includes(explicit),
          ],
          [explicit, false, false, false],
        )
      },
    ],
    [
      'repairs an overly permissive persisted key to mode 0600',
      () => {
        const { dir, keyFile } = makeKey()
        writeFileSync(keyFile, `${'cd'.repeat(32)}\n`, { mode: 0o644 })
        const { outFile, result } = runOut(dir, keyFile, 'out')
        assert.deepEqual(
          [result.status, modeOf(keyFile), readFileSync(outFile, 'utf8')],
          [0, 0o600, 'cd'.repeat(32)],
        )
      },
    ],
  ])
})
describe('helm node entrypoint storage and mining settings', () => {
  define([
    [
      'defaults to full storage without enabling mining',
      () =>
        expectStorage(
          {
            command:
              'printf "%s|%s|%s|%s|%s" "$HELM_API_PORT" "$HELM_P2P_PORT" "$HELM_INDEX_DB_PATH" "$HELM_BLOCK_FILE" "${HELM_MINING_ENABLED-}"',
          },
          '3333|9000|/var/lib/helm/index.db|/var/lib/helm/blocks.dat|',
        ),
    ],
    [
      'preserves an empty block file setting for pruned storage',
      () =>
        expectStorage(
          {
            env: { HELM_BLOCK_FILE: '', HELM_GOSSIP_NAMESPACE: 'review-net' },
            command:
              'printf "%s|%s" "$HELM_BLOCK_FILE" "$HELM_GOSSIP_NAMESPACE"',
          },
          '|review-net',
        ),
    ],
  ])
})
