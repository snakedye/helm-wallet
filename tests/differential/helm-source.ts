import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  isLosslessNumber,
  parse as parseLosslessJson,
  stringify as stringifyLosslessJson,
} from 'lossless-json'

import type { OrdinaryOutput, OutputId } from '../../src/lib/helm/types'

export const HELM_COMMIT = '05f13abbc6955182d0cea0127dee2a86e77869b2'
export const HASH_COUNT_WIDTH_BYTES = 8
export const HELM_REPO_URL =
  process.env.HELM_REPO_URL?.trim() || 'https://github.com/snakedye/helm.git'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE_DIR = path.resolve(MODULE_DIR, '../fixtures/rust-helm')
const FIXTURE_BINARY = 'helm-fixture'
const CLI_BINARY = 'helm-cli'
const CACHE_ROOT =
  process.env.HELM_DIFFERENTIAL_CACHE?.trim() ||
  path.join(tmpdir(), 'helm-wallet-differential')
const BUILD_TIMEOUT_MS = 900_000
const RUN_TIMEOUT_MS = 60_000
const MAX_BUFFER = 32 * 1024 * 1024

/**
 * CI exports `RUSTFLAGS=-D warnings`. The pinned Helm source is not ours to
 * lint, and newer toolchains turn its pre-existing deprecations into build
 * failures, so drop only the deny-warnings flags while keeping any others.
 */
function rustflagsWithoutDenyWarnings(): string {
  return (process.env.RUSTFLAGS ?? '')
    .replace(/(^|\s)-D\s*warnings(?=\s|$)/gu, '$1')
    .replace(/(^|\s)-Dwarnings(?=\s|$)/gu, '$1')
    .trim()
}

export interface DifferentialBuild {
  readonly revision: string
  readonly sourceMode: 'github-clone' | 'env:HELM_SOURCE_DIR'
  readonly checkout: string
  readonly cliPath: string
  readonly fixturePath: string
  readonly cargoVersion: string
  readonly rustcVersion: string
  readonly cacheRoot: string
}

export interface CliRunOptions {
  readonly peer: string
  readonly secretKeyHex: string
  readonly recipient?: string
  readonly amount: bigint
  readonly fee?: bigint
}

export interface CliRunResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export interface RustV1OutputRequest {
  readonly publicKey: string
  readonly amount: bigint
  readonly data: string
}

export interface RustFixtureRequest {
  readonly outpoints: readonly OutputId[]
  readonly outputs: readonly OrdinaryOutput[]
  readonly secrets: readonly string[]
  readonly v1Outputs?: readonly RustV1OutputRequest[]
}

export interface RustFixtureInputWire {
  readonly output_id: { readonly tx_hash: string; readonly index: number }
  readonly public_key: string
  readonly witness: string
  readonly signature: string
}

export interface RustFixtureOutputWire {
  readonly version: number
  readonly amount: bigint
  readonly data: string
  readonly commitment: string
}

export interface RustFixtureResult {
  readonly sighash: string
  readonly hash: string
  readonly signatures: readonly string[]
  readonly public_keys: readonly string[]
  readonly transaction: {
    readonly inputs: readonly RustFixtureInputWire[]
    readonly outputs: readonly RustFixtureOutputWire[]
  }
  readonly v1_outputs: readonly RustFixtureOutputWire[]
  readonly hash_count_width_bytes: number
}

interface CommandOptions {
  readonly cwd?: string
  readonly timeout?: number
  readonly env?: NodeJS.ProcessEnv
}

interface ProcessResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

interface ProcessOptions extends CommandOptions {
  readonly input?: string
}

let prepared: DifferentialBuild | undefined
let preparation: Promise<DifferentialBuild> | undefined

function runCommand(
  command: string,
  args: readonly string[],
  options: CommandOptions = {},
): string {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd,
    encoding: 'utf8',
    timeout: options.timeout ?? RUN_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER,
    env: {
      ...process.env,
      CARGO_TERM_COLOR: 'never',
      ...options.env,
    },
  })

  if (result.error) {
    throw new Error(
      `failed to run ${command} ${args.join(' ')}: ${result.error.message}`,
      { cause: result.error },
    )
  }
  if (result.status !== 0) {
    throw new Error(
      [
        `${command} ${args.join(' ')} exited with status ${result.status}`,
        result.stdout?.trim(),
        result.stderr?.trim(),
      ]
        .filter((part) => Boolean(part))
        .join('\n'),
    )
  }

  return result.stdout.trim()
}

/**
 * Runs a child process without blocking the Node event loop. The recording
 * stub lives in this process, so the pinned CLI must run asynchronously.
 */
function runProcess(
  command: string,
  args: readonly string[],
  options: ProcessOptions = {},
): Promise<ProcessResult> {
  return new Promise<ProcessResult>((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: {
        ...process.env,
        CARGO_TERM_COLOR: 'never',
        ...options.env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, options.timeout ?? RUN_TIMEOUT_MS)

    child.on('error', (error) => {
      clearTimeout(timer)
      reject(
        new Error(`failed to run ${command}: ${error.message}`, { cause: error }),
      )
    })
    child.on('close', (status) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(
          new Error(
            `${command} timed out after ${options.timeout ?? RUN_TIMEOUT_MS}ms\n${stderr}`,
          ),
        )
        return
      }
      resolve({ status, stdout, stderr })
    })

    child.stdin.end(options.input ?? '')
  })
}

function verifyCheckout(directory: string): string {
  if (!existsSync(path.join(directory, '.git'))) {
    throw new Error(`${directory} is not a Git checkout of the pinned Helm source`)
  }
  const revision = runCommand('git', ['-C', directory, 'rev-parse', 'HEAD'])
  if (revision !== HELM_COMMIT) {
    throw new Error(
      `${directory} is at ${revision}; expected pinned Helm commit ${HELM_COMMIT}`,
    )
  }
  const dirty = runCommand('git', ['-C', directory, 'status', '--porcelain'])
  if (dirty.length > 0) {
    throw new Error(
      `${directory} has uncommitted changes; the differential oracle requires unmodified pinned source:\n${dirty}`,
    )
  }
  return revision
}

function ensureCheckout(): {
  readonly checkout: string
  readonly revision: string
  readonly sourceMode: DifferentialBuild['sourceMode']
} {
  const override = process.env.HELM_SOURCE_DIR?.trim()
  if (override) {
    const checkout = path.resolve(override)
    return {
      checkout,
      revision: verifyCheckout(checkout),
      sourceMode: 'env:HELM_SOURCE_DIR',
    }
  }

  const checkout = path.join(CACHE_ROOT, HELM_COMMIT)
  if (existsSync(path.join(checkout, '.git'))) {
    try {
      return {
        checkout,
        revision: verifyCheckout(checkout),
        sourceMode: 'github-clone',
      }
    } catch {
      rmSync(checkout, { recursive: true, force: true })
    }
  }

  mkdirSync(CACHE_ROOT, { recursive: true })
  runCommand('git', ['clone', '--quiet', HELM_REPO_URL, checkout], {
    timeout: BUILD_TIMEOUT_MS,
  })
  runCommand('git', ['-C', checkout, 'checkout', '--quiet', '--detach', HELM_COMMIT], {
    timeout: BUILD_TIMEOUT_MS,
  })

  return {
    checkout,
    revision: verifyCheckout(checkout),
    sourceMode: 'github-clone',
  }
}

function buildFixture(checkout: string, targetDir: string): string {
  // Cargo must load helm-core at its real path for workspace inheritance.
  const fixtureDir = path.join(targetDir, 'source')
  mkdirSync(path.join(fixtureDir, 'src'), { recursive: true })
  copyFileSync(path.join(FIXTURE_DIR, 'src/main.rs'), path.join(fixtureDir, 'src/main.rs'))
  copyFileSync(path.join(FIXTURE_DIR, 'Cargo.lock'), path.join(fixtureDir, 'Cargo.lock'))
  const manifest = readFileSync(path.join(FIXTURE_DIR, 'Cargo.toml'), 'utf8')
  const corePath = JSON.stringify(path.join(checkout, 'helm-core'))
  const manifestPath = path.join(fixtureDir, 'Cargo.toml')
  writeFileSync(manifestPath, manifest.replace('path = "helm-core"', `path = ${corePath}`))

  runCommand(
    'cargo',
    [
      'build',
      '--release',
      '--locked',
      '--manifest-path',
      manifestPath,
    ],
    {
      cwd: fixtureDir,
      timeout: BUILD_TIMEOUT_MS,
      env: {
        CARGO_TARGET_DIR: targetDir,
        RUSTFLAGS: rustflagsWithoutDenyWarnings(),
      },
    },
  )

  return path.join(targetDir, 'release', FIXTURE_BINARY)
}

async function prepare(): Promise<DifferentialBuild> {
  const { checkout, revision, sourceMode } = ensureCheckout()

  const cliTargetDir = path.join(checkout, 'target')
  runCommand('cargo', ['build', '--release', '--locked', '-p', CLI_BINARY], {
    cwd: checkout,
    timeout: BUILD_TIMEOUT_MS,
    env: {
      CARGO_TARGET_DIR: cliTargetDir,
      RUSTFLAGS: rustflagsWithoutDenyWarnings(),
    },
  })

  const cliPath = path.join(cliTargetDir, 'release', CLI_BINARY)
  if (!existsSync(cliPath)) {
    throw new Error(`pinned helm-cli binary was not produced at ${cliPath}`)
  }

  const fixturePath = buildFixture(
    checkout,
    path.join(CACHE_ROOT, 'fixture-target', revision),
  )
  if (!existsSync(fixturePath)) {
    throw new Error(`Rust fixture helper was not produced at ${fixturePath}`)
  }

  const cargoVersion = runCommand('cargo', ['--version'])
  const rustcVersion = runCommand('rustc', ['--version'])
  const build: DifferentialBuild = {
    revision,
    sourceMode,
    checkout,
    cliPath,
    fixturePath,
    cargoVersion,
    rustcVersion,
    cacheRoot: CACHE_ROOT,
  }

  mkdirSync(CACHE_ROOT, { recursive: true })
  const buildInfo = `${JSON.stringify(
    {
      ...build,
      repoUrl: HELM_REPO_URL,
      nodeVersion: process.version,
      targetArch: process.arch,
      hashCountWidthBytes: HASH_COUNT_WIDTH_BYTES,
      generatedAt: new Date().toISOString(),
    },
    null,
    2,
  )}\n`
  writeFileSync(path.join(CACHE_ROOT, 'build-info.json'), buildInfo)
  writeFileSync(path.join(CACHE_ROOT, `build-info-${revision}.json`), buildInfo)

  prepared = build
  return build
}

/** Builds the pinned CLI and Rust fixture helper once per test process. */
export function prepareDifferential(): Promise<DifferentialBuild> {
  preparation ??= prepare()
  return preparation
}

function requirePrepared(): DifferentialBuild {
  if (!prepared) {
    throw new Error('prepareDifferential() must complete before running the pinned tools')
  }
  return prepared
}

export async function runCli(options: CliRunOptions): Promise<CliRunResult> {
  const args = [
    options.peer,
    'send-to',
    '--secret-key',
    options.secretKeyHex,
  ]
  if (options.recipient !== undefined) {
    args.push('--address', options.recipient)
  }
  args.push('--amount', options.amount.toString())
  if (options.fee !== undefined) {
    args.push('--fee', options.fee.toString())
  }

  const result = await runProcess(requirePrepared().cliPath, args)
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  }
}

export async function runFixture(
  request: RustFixtureRequest,
): Promise<RustFixtureResult> {
  const payload = {
    outpoints: request.outpoints.map((outpoint) => ({
      tx_hash: outpoint.tx_hash,
      index: outpoint.index,
    })),
    outputs: request.outputs.map((output) => ({
      version: output.version,
      amount: output.amount,
      data: output.data,
      commitment: output.commitment,
    })),
    secrets: [...request.secrets],
    v1_outputs: (request.v1Outputs ?? []).map((output) => ({
      public_key: output.publicKey,
      amount: output.amount,
      data: output.data,
    })),
  }

  const result = await runProcess(requirePrepared().fixturePath, [], {
    input: stringifyLosslessJson(payload),
  })

  if (result.status !== 0) {
    throw new Error(
      `Rust fixture helper exited with status ${result.status}: ${result.stderr.trim()}`,
    )
  }

  try {
    return parseLosslessJson(result.stdout, (key, value) => {
      if (!isLosslessNumber(value)) {
        return value
      }
      const token = value.toString()
      if (key === 'amount') {
        return BigInt(token)
      }
      const numeric = Number(token)
      if (!Number.isFinite(numeric)) {
        throw new Error(`invalid fixture number for ${key}`)
      }
      return numeric
    }) as RustFixtureResult
  } catch (error) {
    throw new Error(`Rust fixture helper returned invalid JSON: ${result.stdout}`, {
      cause: error,
    })
  }
}
