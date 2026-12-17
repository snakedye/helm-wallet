import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const nodeImage = 'helm-wallet-node:local'
const walletImage = 'helm-wallet-frontend:local'
const internalNodeUrl = 'http://127.0.0.1:3333'
const zero32 = '00'.repeat(32)
const HELM_03 = {
  networkId: '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253',
  genesisHash:
    '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f',
  initialSupply: '18446744073709551615',
}
const BOOTSTRAP_REWARD = 1_747_237
const testEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !key.startsWith('HELM_') &&
      key !== 'WALLET_PORT' &&
      !key.startsWith('COMPOSE_'),
  ),
)
const lines = (output) =>
  output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
const composeCommand = (envFile, project, args) => [
  'compose',
  '--project-name',
  project,
  '--env-file',
  envFile,
  '-f',
  resolve(root, 'compose.yaml'),
  '-f',
  resolve(root, 'compose.dev.yaml'),
  ...args,
]
function run(
  command,
  args,
  { cwd = root, timeout = 120_000, allowFailure = false } = {},
) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: testEnv,
    maxBuffer: 32 * 1024 * 1024,
    timeout,
  })
  if (result.error) throw result.error
  const status = result.status ?? 1
  if (status !== 0 && !allowFailure)
    throw new Error(
      `${command} ${args.join(' ')} failed with exit code ${status}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    )
  return { status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}
const reservePort = (host) =>
  new Promise((resolvePort, reject) => {
    const server = createServer().unref()
    server.once('error', reject)
    server.listen(0, host, () => {
      const port = server.address()?.port
      server.close((error) =>
        error
          ? reject(error)
          : port === undefined
            ? reject(new Error('Could not reserve a port'))
            : resolvePort(port),
      )
    })
  })
const waitFor = async (label, timeoutMs, poll) => {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await poll()
      if (value !== undefined) return value
    } catch (error) {
      lastError = error
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500))
  }
  throw new Error(
    `Timed out after ${timeoutMs} ms waiting for ${label}${lastError instanceof Error ? `: ${lastError.message}` : ''}`,
  )
}
const gateway = async (origin, path, init = {}) => {
  const headers = new Headers(init.headers)
  headers.set('X-Helm-Node-URL', internalNodeUrl)
  if (init.body !== undefined) headers.set('Content-Type', 'application/json')
  return fetch(`${origin}${path}`, { ...init, headers })
}
const nodeInfo = async (origin) => {
  const response = await gateway(origin, '/api/helm/info')
  assert.equal(response.status, 200)
  return response.json()
}
const waitNode = (origin, label, timeout, predicate) =>
  waitFor(label, timeout, async () => {
    try {
      const info = await nodeInfo(origin)
      return predicate(info) ? info : undefined
    } catch {
      return undefined
    }
  })
const assertHelm03Identity = (info) =>
  assert.deepEqual(
    {
      status: info.status,
      syncing: info.syncing,
      network_id: info.network_id,
      genesis_hash: info.genesis_hash,
      initial_supply: info.initial_supply,
      validPublicKey: /^[0-9a-f]{64}$/u.test(info.public_key),
    },
    {
      status: 'ok',
      syncing: false,
      network_id: HELM_03.networkId,
      genesis_hash: HELM_03.genesisHash,
      initial_supply: HELM_03.initialSupply,
      validPublicKey: true,
    },
  )
const nodeAddressFor = (publicKeyHex) =>
  createHash('blake2s256')
    .update(Buffer.from(publicKeyHex, 'hex'))
    .update(Buffer.alloc(32))
    .digest('hex')
const broadcastBootstrapTransaction = async (origin, commitment, data) => {
  const response = await gateway(origin, '/api/helm/transactions', {
    method: 'POST',
    body: JSON.stringify({
      inputs: [],
      outputs: [{ version: 1, amount: 0, data, commitment }],
    }),
  })
  const text = await response.text()
  const hashBytes = response.status === 201 ? JSON.parse(text) : undefined
  assert.ok(
    response.status === 201 &&
      Array.isArray(hashBytes) &&
      hashBytes.length === 32,
    text,
  )
  return Buffer.from(hashBytes).toString('hex')
}
function statDataFiles(envFile, project) {
  const output = run(
    'docker',
    composeCommand(envFile, project, [
      'exec',
      '-T',
      'helm-node',
      'sh',
      '-c',
      'stat -c "%n %s" /var/lib/helm/blocks.dat /var/lib/helm/index.db',
    ]),
  ).stdout
  assert.ok(
    lines(output).some((line) =>
      line.startsWith('/var/lib/helm/blocks.dat '),
    ) &&
      lines(output).some((line) => line.startsWith('/var/lib/helm/index.db ')),
    output,
  )
  assert.ok(
    fileSize(output, '/var/lib/helm/blocks.dat') > 0 &&
      fileSize(output, '/var/lib/helm/index.db') > 0,
    output,
  )
  return output.trim()
}
function fileSize(output, path) {
  const line = lines(output).find((entry) => entry.startsWith(`${path} `))
  assert.ok(line, output)
  return Number(line.split(/\s+/u)[1])
}
const inspectService = (envFile, project, service) => {
  const ids = lines(
    run('docker', composeCommand(envFile, project, ['ps', '--quiet', service]))
      .stdout,
  )
  assert.equal(ids.length, 1, `expected one ${service} container`)
  return JSON.parse(run('docker', ['inspect', ids[0]]).stdout)[0]
}
const publishedPorts = (inspect) =>
  Object.entries(inspect.NetworkSettings?.Ports ?? {}).filter(
    ([, entries]) => Array.isArray(entries) && entries.length > 0,
  )
const assertHostNetworkingWithoutPublishedPorts = (
  nodeInspect,
  walletInspect,
) => {
  for (const inspect of [nodeInspect, walletInspect])
    assert.deepEqual(
      [inspect.HostConfig?.NetworkMode, publishedPorts(inspect)],
      ['host', []],
    )
}
function assertNoLeftovers(project) {
  const filter = `label=com.docker.compose.project=${project}`
  const ids = (...args) => lines(run('docker', args).stdout)
  assert.deepEqual(ids('ps', '--all', '--quiet', '--filter', filter), [])
  for (const kind of ['volume', 'network'])
    assert.deepEqual(
      [
        ...new Set([
          ...ids(kind, 'ls', '--quiet', '--filter', filter),
          ...ids(kind, 'ls', '--format', '{{.Name}}').filter((name) =>
            name.startsWith(`${project}_`),
          ),
        ]),
      ],
      [],
    )
}
const isPayout = (entry) =>
  entry.output.version === 1 && entry.output.amount === BOOTSTRAP_REWARD
const outpoints = (entries) =>
  entries.map((entry) => `${entry.id.tx_hash}:${entry.id.index}`).sort()
test(
  'node identity, chain files, and funded payouts survive Compose node recreation',
  { timeout: 1_800_000 },
  async () => {
    run('docker', ['image', 'inspect', nodeImage, walletImage])
    const [walletPort, p2pPort] = await Promise.all([
      reservePort('127.0.0.1'),
      reservePort('0.0.0.0'),
    ])
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    const project = `helm-aw012-docker-${suffix}`
    const networkName = `${project}-testnet`
    const tempDirectory = mkdtempSync(resolve(tmpdir(), 'helm-aw012-docker-'))
    const envFile = resolve(tempDirectory, 'stack.env')
    const origin = `http://127.0.0.1:${walletPort}`
    // Deliberately omit HELM_SECRET_KEY so the entrypoint generates it into the named volume; recreation must preserve the same key.
    writeFileSync(
      envFile,
      [
        `HELM_GOSSIP_NAMESPACE=${networkName}`,
        'HELM_BOOTSTRAP_MULTIADDR=',
        'HELM_MINING_ENABLED=true',
        'HELM_DEDICATED_NODE_URL=http://127.0.0.1:3333',
        'HELM_ALLOWED_HOSTS=localhost,127.0.0.1',
        `WALLET_PORT=${walletPort}`,
        `HELM_P2P_PORT=${p2pPort}`,
        '',
      ].join('\n'),
      { mode: 0o600 },
    )
    const compose = (args, options = {}) =>
      run('docker', composeCommand(envFile, project, args), options)
    let volumeName
    try {
      compose(
        ['up', '--build', '--detach', '--wait', '--wait-timeout', '180'],
        { timeout: 5 * 60_000 },
      )
      const before = await waitNode(
        origin,
        'gateway Helm 0.3 node info',
        180_000,
        () => true,
      )
      assertHelm03Identity(before)
      assert.deepEqual(
        [
          before.network_name,
          before.locked_supply,
          Number(before.tip_height),
          before.cumulative_work,
          before.outside_pool,
          before.tip_solved_difficulty,
          before.tip_announced_difficulty,
        ],
        [networkName, HELM_03.initialSupply, 0, '0', '0', 0, 4],
      )
      // Upstream's lazy-miner bootstrap: two distinct zero-value V1 self-sends with no inputs. Compose's zero relay fee floor accepts each, and each lazy mining round pays the node key 17,474 base units.
      const nodeAddress = nodeAddressFor(before.public_key)
      const payoutsUrl = `/api/helm/addresses/${nodeAddress}/utxos?limit=1000`
      const bootstrapHashes = []
      for (let round = 0; round < 2; round += 1) {
        const txHash = await broadcastBootstrapTransaction(
          origin,
          nodeAddress,
          round === 0 ? zero32 : '01'.repeat(32),
        )
        assert.match(txHash, /^[0-9a-f]{64}$/u)
        bootstrapHashes.push(txHash)
        const mined = await waitNode(
          origin,
          `bootstrap block ${round + 1}`,
          90_000,
          (info) => Number(info.tip_height) >= round + 1,
        )
        assert.equal(Number(mined.tip_height), round + 1)
      }
      assert.equal(new Set(bootstrapHashes).size, 2)
      const funded = await waitFor(
        'lazy-miner V1 payout UTXOs',
        30_000,
        async () => {
          const response = await gateway(origin, payoutsUrl)
          const payouts =
            response.status === 200
              ? (await response.json()).items.filter(isPayout)
              : []
          return payouts.length >= 2 ? payouts : undefined
        },
      )
      const payoutTotal = funded.reduce(
        (total, entry) => total + entry.output.amount,
        0,
      )
      assert.deepEqual(
        [
          funded.length >= 2,
          payoutTotal >= 2 * BOOTSTRAP_REWARD,
          funded.every(
            (entry) =>
              entry.output.commitment === nodeAddress &&
              entry.output.data === zero32 &&
              entry.spent_in_mempool === false &&
              entry.pending === false,
          ),
        ],
        [true, true, true],
      )
      const payoutOutpoints = outpoints(funded)
      const infoAfterBootstrap = await nodeInfo(origin)
      assertHelm03Identity(infoAfterBootstrap)
      assert.deepEqual(
        [
          Number(infoAfterBootstrap.tip_height),
          infoAfterBootstrap.cumulative_work,
          infoAfterBootstrap.tip_solved_difficulty,
          infoAfterBootstrap.tip_announced_difficulty,
        ],
        [2, '32', 4, 4],
      )
      const issued = 2n * BigInt(BOOTSTRAP_REWARD)
      assert.deepEqual(
        [
          BigInt(infoAfterBootstrap.locked_supply),
          BigInt(infoAfterBootstrap.outside_pool),
          BigInt(infoAfterBootstrap.historical_available_supply),
        ],
        [BigInt(HELM_03.initialSupply) - issued, issued, issued],
      )
      const filesBefore = statDataFiles(envFile, project)
      const nodeBefore = inspectService(envFile, project, 'helm-node')
      const mount = nodeBefore.Mounts.find(
        (entry) => entry.Destination === '/var/lib/helm',
      )
      volumeName = mount?.Name
      assert.deepEqual(
        [mount?.Type, volumeName],
        ['volume', `${project}_helm-v03-data`],
      )
      assert.deepEqual(
        nodeBefore.Mounts.filter((entry) => entry.Type === 'volume').map(
          (entry) => entry.Name,
        ),
        [volumeName],
      )
      const walletBefore = inspectService(envFile, project, 'wallet')
      assertHostNetworkingWithoutPublishedPorts(nodeBefore, walletBefore)
      compose(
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
      const after = await waitNode(
        origin,
        'restored node tip after recreation',
        180_000,
        (info) => Number(info.tip_height) >= 2,
      )
      const filesAfter = statDataFiles(envFile, project)
      assertHelm03Identity(after)
      assert.deepEqual(
        [
          after.network_name,
          after.public_key,
          Number(after.tip_height),
          after.cumulative_work,
        ],
        [before.network_name, before.public_key, 2, '32'],
      )
      assert.equal(
        fileSize(filesAfter, '/var/lib/helm/blocks.dat'),
        fileSize(filesBefore, '/var/lib/helm/blocks.dat'),
      )
      const payoutsAfterResponse = await gateway(origin, payoutsUrl)
      const payoutOutpointsAfter =
        payoutsAfterResponse.status === 200
          ? outpoints(
              (await payoutsAfterResponse.json()).items.filter(isPayout),
            )
          : undefined
      assert.deepEqual(
        [payoutsAfterResponse.status, payoutOutpointsAfter],
        [200, payoutOutpoints],
      )
      const nodeAfter = inspectService(envFile, project, 'helm-node')
      assert.equal(
        nodeAfter.Mounts.find((entry) => entry.Destination === '/var/lib/helm')
          ?.Name,
        volumeName,
      )
      const walletAfter = inspectService(envFile, project, 'wallet')
      assertHostNetworkingWithoutPublishedPorts(nodeAfter, walletAfter)
      compose(['down', '--volumes', '--remove-orphans', '--timeout', '20'], {
        allowFailure: true,
        timeout: 2 * 60_000,
      })
      assertNoLeftovers(project)
      console.log(
        `[AW-012 docker persistence] ${JSON.stringify({
          project,
          gossipNamespace: after.network_name,
          networkId: after.network_id,
          genesisHash: after.genesis_hash,
          publicKeyBefore: before.public_key,
          publicKeyAfter: after.public_key,
          tipHeightBefore: before.tip_height,
          tipAfterMining: infoAfterBootstrap.tip_height,
          tipHeightAfter: after.tip_height,
          bootstrapHashes,
          payoutsBefore: payoutOutpoints,
          payoutsAfter: payoutOutpointsAfter,
          payoutTotal,
          volume: volumeName,
          filesBefore,
          filesAfter,
          hostNetworking: {
            node: nodeAfter.HostConfig?.NetworkMode,
            wallet: walletAfter.HostConfig?.NetworkMode,
          },
          containersAndVolumesRemaining: 0,
        })}`,
      )
    } finally {
      if (typeof volumeName === 'string')
        run('docker', ['volume', 'rm', '-f', volumeName], {
          allowFailure: true,
        })
      compose(['down', '--volumes', '--remove-orphans', '--timeout', '20'], {
        allowFailure: true,
        timeout: 2 * 60_000,
      })
      try {
        assertNoLeftovers(project)
      } finally {
        rmSync(tempDirectory, { recursive: true, force: true })
      }
    }
  },
)
