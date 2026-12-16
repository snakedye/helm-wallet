import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { accountFromSecretKey } from '../../src/lib/helm/address'
import { HelmClient } from '../../src/lib/helm/client'
import { toHex } from '../../src/lib/helm/hex'
import type { RevisedNodeInfo } from '../../src/lib/helm/schemas'
import { createOutput, signTransaction } from '../../src/lib/helm/transaction'
import type {
  Hex32,
  OutputEntry,
  SignedTransaction,
} from '../../src/lib/helm/types'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const REVISED_PILOT_PROFILE = 'helm-revised-pilot-v1'
export const PILOT_INITIAL_SUPPLY = 1_000_000n
export const PILOT_BOOTSTRAP_DIFFICULTY = 4
export const PILOT_BOOTSTRAP_REWARD = 17_474n
export const PILOT_WORK_PER_BLOCK = 1n << BigInt(PILOT_BOOTSTRAP_DIFFICULTY)
export const INTERNAL_NODE_URL = 'http://helm-node:3333'
export const MINER_SECRET = '01'.repeat(32)
export const RECIPIENT_SECRET = '02'.repeat(32)
export const COMPOSE_FILES = ['compose.yaml', 'compose.dev.yaml'] as const
export const NODE_IMAGE = 'helm-wallet-node:local'
export const WALLET_IMAGE = 'helm-wallet-frontend:local'

interface CommandResult {
  status: number
  stdout: string
  stderr: string
}

interface CommandOptions {
  allowFailure?: boolean
  timeout?: number
}

export interface RecordedGatewayResponse {
  method: string
  path: string
  status: number
}

export interface GatewayClient {
  client: HelmClient
  responses: RecordedGatewayResponse[]
}

function sanitizedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      key.startsWith('HELM_') ||
      key === 'WALLET_PORT' ||
      key.startsWith('COMPOSE_')
    ) {
      delete env[key]
    }
  }
  return env
}

const testEnv = sanitizedEnv()

function run(
  command: string,
  args: readonly string[],
  options: CommandOptions & { cwd: string },
): CommandResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    env: testEnv,
    maxBuffer: 32 * 1024 * 1024,
    timeout: options.timeout ?? 120_000,
  })

  if (result.error !== undefined) {
    throw result.error
  }

  const status = result.status ?? 1
  const stdout = result.stdout ?? ''
  const stderr = result.stderr ?? ''
  if (status !== 0 && options.allowFailure !== true) {
    throw new Error(
      `${command} ${args.join(' ')} failed with exit code ${status}\n${stdout}\n${stderr}`,
    )
  }
  return { status, stdout, stderr }
}

/**
 * Reserves a currently free TCP port. The listener is closed before Compose
 * starts, so the port is only a collision-avoidance hint; the Compose project
 * name and fixed container ports do the rest.
 */
export function reservePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, host, () => {
      const address = server.address()
      if (typeof address !== 'object' || address === null) {
        server.close()
        reject(new Error('Could not reserve a free TCP port'))
        return
      }
      const port = address.port
      server.close((error) => {
        if (error) {
          reject(error)
        } else {
          resolvePort(port)
        }
      })
    })
  })
}

export function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, milliseconds)
  })
}

export async function waitFor<T>(
  label: string,
  timeoutMs: number,
  poll: () => Promise<T | undefined>,
  intervalMs = 500,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const value = await poll()
      if (value !== undefined) {
        return value
      }
    } catch (error) {
      lastError = error
    }
    await delay(intervalMs)
  }
  const detail =
    lastError instanceof Error ? `: ${lastError.message}` : ''
  throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}${detail}`)
}

export interface ComposeStackOptions {
  projectName: string
  networkName: string
  tempDirectory: string
  envFile: string
  walletPort: number
  p2pPort: number
}

export class ComposeStack {
  readonly projectName: string
  readonly networkName: string
  readonly tempDirectory: string
  readonly envFile: string
  readonly walletPort: number
  readonly p2pPort: number
  readonly walletOrigin: string
  private disposed = false

  private constructor(options: ComposeStackOptions) {
    this.projectName = options.projectName
    this.networkName = options.networkName
    this.tempDirectory = options.tempDirectory
    this.envFile = options.envFile
    this.walletPort = options.walletPort
    this.p2pPort = options.p2pPort
    this.walletOrigin = `http://127.0.0.1:${options.walletPort}`
  }

  static async create(): Promise<ComposeStack> {
    const walletPort = await reservePort('127.0.0.1')
    const p2pPort = await reservePort('0.0.0.0')
    const suffix = `${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 10)}`
    const projectName = `helm-aw012-${suffix}`
    const tempDirectory = mkdtempSync(resolve(tmpdir(), 'helm-aw012-'))
    const envFile = resolve(tempDirectory, 'stack.env')
    const networkName = `${projectName}-testnet`

    writeFileSync(
      envFile,
      [
        `HELM_NETWORK_NAME=${networkName}`,
        `HELM_NETWORK_PROFILE=${REVISED_PILOT_PROFILE}`,
        'HELM_API_PORT=3333',
        `HELM_SECRET_KEY=${MINER_SECRET}`,
        'HELM_BOOTSTRAP_MULTIADDR=',
        'HELM_MINING_DIFFICULTY=8',
        'HELM_DEDICATED_NODE_URL=http://helm-node:3333',
        `HELM_DEDICATED_NETWORK_LABEL=${networkName}`,
        'HELM_ALLOWED_HOSTS=localhost,127.0.0.1',
        `WALLET_PORT=${walletPort}`,
        `HELM_P2P_PORT=${p2pPort}`,
        '',
      ].join('\n'),
      { mode: 0o600 },
    )

    return new ComposeStack({
      projectName,
      networkName,
      tempDirectory,
      envFile,
      walletPort,
      p2pPort,
    })
  }

  private composeArgs(args: readonly string[]): string[] {
    const files = COMPOSE_FILES.flatMap((file) => [
      '-f',
      resolve(REPO_ROOT, file),
    ])
    return [
      'compose',
      '--project-name',
      this.projectName,
      '--env-file',
      this.envFile,
      ...files,
      ...args,
    ]
  }

  runDocker(args: readonly string[], options: CommandOptions = {}): CommandResult {
    return run('docker', args, {
      cwd: this.tempDirectory,
      allowFailure: options.allowFailure,
      timeout: options.timeout,
    })
  }

  runCompose(
    args: readonly string[],
    options: CommandOptions = {},
  ): CommandResult {
    return this.runDocker(this.composeArgs(args), options)
  }

  private buildImages(): void {
    this.runCompose(['build'], { timeout: 30 * 60_000 })
  }

  up(): void {
    this.buildImages()
    this.runCompose(
      ['up', '--detach', '--wait', '--wait-timeout', '180'],
      { timeout: 5 * 60_000 },
    )
  }

  recreateNode(): void {
    this.runCompose(
      [
        'up',
        '--detach',
        '--wait',
        '--wait-timeout',
        '120',
        '--force-recreate',
        'helm-node',
      ],
      { timeout: 3 * 60_000 },
    )
  }

  execNode(args: readonly string[]): string {
    return this.runCompose(['exec', '-T', 'helm-node', ...args], {
      timeout: 60_000,
    }).stdout
  }

  containerId(service: 'helm-node' | 'wallet'): string {
    const ids = this.runCompose(['ps', '--quiet', service])
      .stdout.split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    if (ids.length !== 1) {
      throw new Error(
        `Expected exactly one ${service} container, found ${ids.length}`,
      )
    }
    return ids[0] as string
  }

  inspect(service: 'helm-node' | 'wallet'): DockerInspectResult {
    const output = this.runDocker(['inspect', this.containerId(service)]).stdout
    const parsed: unknown = JSON.parse(output)
    if (!Array.isArray(parsed) || parsed.length !== 1) {
      throw new Error(`Unexpected docker inspect output for ${service}`)
    }
    return parsed[0] as DockerInspectResult
  }

  down(): void {
    this.runCompose(
      ['down', '--volumes', '--remove-orphans', '--timeout', '20'],
      { allowFailure: true, timeout: 2 * 60_000 },
    )
  }

  assertNoLeftovers(): void {
    const containers = this.runDocker([
      'ps',
      '--all',
      '--quiet',
      '--filter',
      `label=com.docker.compose.project=${this.projectName}`,
    ]).stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    if (containers.length > 0) {
      throw new Error(
        `Compose project ${this.projectName} left containers: ${containers.join(', ')}`,
      )
    }

    const labelledVolumes = this.runDocker([
      'volume',
      'ls',
      '--quiet',
      '--filter',
      `label=com.docker.compose.project=${this.projectName}`,
    ]).stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    const prefixedVolumes = this.runDocker([
      'volume',
      'ls',
      '--format',
      '{{.Name}}',
    ]).stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith(`${this.projectName}_`))
    const volumes = [...new Set([...labelledVolumes, ...prefixedVolumes])]
    if (volumes.length > 0) {
      throw new Error(
        `Compose project ${this.projectName} left volumes: ${volumes.join(', ')}`,
      )
    }

    const networks = this.runDocker([
      'network',
      'ls',
      '--quiet',
      '--filter',
      `label=com.docker.compose.project=${this.projectName}`,
    ]).stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    if (networks.length > 0) {
      throw new Error(
        `Compose project ${this.projectName} left networks: ${networks.join(', ')}`,
      )
    }
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    rmSync(this.tempDirectory, { recursive: true, force: true })
  }
}

export interface DockerInspectResult {
  Id: string
  Name: string
  Mounts: Array<{
    Type: string
    Name?: string
    Destination: string
  }>
  NetworkSettings: {
    Ports: Record<
      string,
      Array<{ HostIp: string; HostPort: string }> | null
    >
  }
}

export function createGatewayClient(walletOrigin: string): GatewayClient {
  const responses: RecordedGatewayResponse[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input), walletOrigin)
    const response = await fetch(url, init)
    responses.push({
      method: init?.method ?? 'GET',
      path: url.pathname,
      status: response.status,
    })
    return response
  }
  return {
    client: new HelmClient({
      nodeUrl: INTERNAL_NODE_URL,
      fetch: fetchImpl,
    }),
    responses,
  }
}

export async function waitForGatewayInfo(
  client: HelmClient,
  timeoutMs = 120_000,
): Promise<RevisedNodeInfo> {
  return waitFor('the gateway to report node info', timeoutMs, async () => {
    try {
      return await client.getNodeInfo({ signal: AbortSignal.timeout(10_000) })
    } catch {
      return undefined
    }
  })
}

export interface AddressOutputsOptions {
  signal?: AbortSignal
  /** Only list outputs whose address data matches this exact value. */
  data?: Hex32
}

export async function addressOutputs(
  client: HelmClient,
  address: Hex32,
  options: AddressOutputsOptions = {},
): Promise<OutputEntry[]> {
  const entries: OutputEntry[] = []
  let cursor: string | undefined
  for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
    const page = await client.getAddressUtxos(
      address,
      cursor === undefined ? { limit: 1000 } : { limit: 1000, cursor },
      options.signal === undefined ? undefined : { signal: options.signal },
    )
    for (const entry of page.items) {
      if (entry.output.version !== 1 || entry.spent_in_mempool) {
        continue
      }
      if (
        options.data !== undefined &&
        entry.output.data !== options.data
      ) {
        continue
      }
      entries.push({
        id: entry.id,
        output: {
          version: 1,
          amount: entry.output.amount,
          data: entry.output.data,
          commitment: entry.output.commitment,
        },
      })
    }
    if (page.next_cursor === null) {
      break
    }
    cursor = page.next_cursor
  }
  return entries
}

export interface ZeroSelfSendResult {
  hash: Hex32
  data: Hex32
  signed: SignedTransaction
}

/**
 * Upstream's test-only lazy-miner bootstrap: a zero-value V1 self-send with no
 * inputs and distinct 32-byte output data per round. With the relay fee floor
 * at zero each transaction enters the mempool and triggers one lazy mining
 * round that pays the node key the profile reward for difficulty 4.
 */
export async function broadcastZeroSelfSend(
  client: HelmClient,
  secretKey: Uint8Array,
  markerByte = 0,
): Promise<ZeroSelfSendResult> {
  if (
    !Number.isInteger(markerByte) ||
    markerByte < 0 ||
    markerByte > 255
  ) {
    throw new Error('bootstrap marker byte must be an unsigned byte')
  }
  const account = await accountFromSecretKey(secretKey)
  const data: Hex32 = toHex(
    Uint8Array.from({ length: 32 }, () => markerByte),
  )
  const signed = await signTransaction({
    outpoints: [],
    outputs: [createOutput(0n, account.address, data)],
    secretKey,
  })
  const outcome = await client.broadcastTransaction(signed.payload, signed.hash)
  return { hash: outcome.hash, data, signed }
}

export async function waitForConfirmation(
  client: HelmClient,
  hash: Hex32,
  timeoutMs = 90_000,
  intervalMs = 500,
): Promise<bigint> {
  let last = 0n
  return waitFor(
    `transaction ${hash} to reach one confirmation`,
    timeoutMs,
    async () => {
      const result = await client.getTransactionStatus(hash, {
        signal: AbortSignal.timeout(10_000),
      })
      last = result.confirmations
      return last >= 1n ? last : undefined
    },
    intervalMs,
  ).catch((error: unknown) => {
    const suffix = error instanceof Error ? ` (last count ${last})` : ''
    throw new Error(
      error instanceof Error ? `${error.message}${suffix}` : String(error),
    )
  })
}

export function totalAmount(entries: readonly { output: { amount: bigint } }[]): bigint {
  return entries.reduce((total, entry) => total + entry.output.amount, 0n)
}
