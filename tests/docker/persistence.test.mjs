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
const internalNodeUrl = 'http://helm-node:3333'
const zero32 = '00'.repeat(32)
const HELM_03 = {
  networkId: '5fb5ddf274aac2ed9502a96d6ecf33d758ad015f267f2755c4e052bf16184253',
  genesisHash: '77a082128134c5cdd35059ff6a17b3f60199d0f6e7a9c3485d0dc68d4c77d05f',
  initialSupply: '18446744073709551615',
}
const BOOTSTRAP_REWARD = 1_747_237

function sanitizedEnv() {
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

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    env: testEnv,
    maxBuffer: 32 * 1024 * 1024,
    timeout: options.timeout ?? 120_000,
  })
  if (result.error) {
    throw result.error
  }
  const status = result.status ?? 1
  if (status !== 0 && options.allowFailure !== true) {
    throw new Error(
      `${command} ${args.join(' ')} failed with exit code ${status}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    )
  }
  return { status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function reservePort(host) {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, host, () => {
      const address = server.address()
      if (typeof address !== 'object' || address === null) {
        server.close()
        reject(new Error('Could not reserve a port'))
        return
      }
      const { port } = address
      server.close((error) => (error ? reject(error) : resolvePort(port)))
    })
  })
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds))
}

async function waitFor(label, timeoutMs, poll) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await poll()
      if (value !== undefined) {
        return value
      }
    } catch (error) {
      lastError = error
    }
    await delay(500)
  }
  throw new Error(
    `Timed out after ${timeoutMs} ms waiting for ${label}${
      lastError instanceof Error ? `: ${lastError.message}` : ''
    }`,
  )
}

function composeCommand(envFile, project, args) {
  return [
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
}

async function gateway(origin, path, init = {}) {
  const headers = new Headers(init.headers)
  headers.set('X-Helm-Node-URL', internalNodeUrl)
  if (init.body !== undefined) {
    headers.set('Content-Type', 'application/json')
  }
  return fetch(`${origin}${path}`, { ...init, headers })
}

async function nodeInfo(origin) {
  const response = await gateway(origin, '/api/helm/info')
  assert.equal(response.status, 200)
  return response.json()
}

function assertHelm03Identity(info) {
  assert.equal(info.status, 'ok')
  assert.equal(info.syncing, false)
  assert.equal(info.network_id, HELM_03.networkId)
  assert.equal(info.genesis_hash, HELM_03.genesisHash)
  assert.equal(info.initial_supply, HELM_03.initialSupply)
  assert.match(info.public_key, /^[0-9a-f]{64}$/u)
}

function nodeAddressFor(publicKeyHex) {
  return createHash('blake2s256')
    .update(Buffer.from(publicKeyHex, 'hex'))
    .update(Buffer.alloc(32))
    .digest('hex')
}

async function broadcastBootstrapTransaction(origin, commitment, data) {
  const response = await gateway(origin, '/api/helm/transactions', {
    method: 'POST',
    body: JSON.stringify({
      inputs: [],
      outputs: [{ version: 1, amount: 0, data, commitment }],
    }),
  })
  const text = await response.text()
  assert.equal(response.status, 201, text)
  const hashBytes = JSON.parse(text)
  assert.ok(Array.isArray(hashBytes) && hashBytes.length === 32, text)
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
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const blocks = lines.find((line) => line.startsWith('/var/lib/helm/blocks.dat '))
  const index = lines.find((line) => line.startsWith('/var/lib/helm/index.db '))
  assert.ok(blocks, output)
  assert.ok(index, output)
  assert.ok(Number(blocks.split(/\s+/u)[1]) > 0, output)
  assert.ok(Number(index.split(/\s+/u)[1]) > 0, output)
  return output.trim()
}

function fileSize(output, path) {
  const line = output
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${path} `))
  assert.ok(line, output)
  return Number(line.split(/\s+/u)[1])
}

function inspectService(envFile, project, service) {
  const ids = run(
    'docker',
    composeCommand(envFile, project, ['ps', '--quiet', service]),
  ).stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  assert.equal(ids.length, 1, `expected one ${service} container`)
  const parsed = JSON.parse(run('docker', ['inspect', ids[0]]).stdout)
  return parsed[0]
}

function publishedPorts(inspect) {
  return Object.entries(inspect.NetworkSettings?.Ports ?? {}).filter(
    ([, entries]) => Array.isArray(entries) && entries.length > 0,
  )
}

function assertOnlyP2pAndLoopbackWalletPorts(
  nodeInspect,
  walletInspect,
  { p2pPort, walletPort },
) {
  assert.equal(nodeInspect.NetworkSettings.Ports['3333/tcp'] ?? null, null)
  const nodePorts = publishedPorts(nodeInspect)
  assert.deepEqual(
    nodePorts.map(([port]) => port),
    ['9000/tcp'],
  )
  const p2p = nodePorts[0][1]
  assert.ok(p2p.some((entry) => entry.HostPort === String(p2pPort)))
  assert.ok(
    p2p.every(
      (entry) => entry.HostIp === '0.0.0.0' || entry.HostIp === '::',
    ),
  )

  const walletPorts = publishedPorts(walletInspect)
  assert.deepEqual(
    walletPorts.map(([port]) => port),
    ['8080/tcp'],
  )
  const publish = walletPorts[0][1]
  assert.equal(publish.length, 1)
  assert.equal(publish[0].HostIp, '127.0.0.1')
  assert.equal(publish[0].HostPort, String(walletPort))
}

function assertNoLeftovers(project) {
  const containers = run('docker', [
    'ps',
    '--all',
    '--quiet',
    '--filter',
    `label=com.docker.compose.project=${project}`,
  ]).stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  assert.deepEqual(containers, [])

  const labelledVolumes = run('docker', [
    'volume',
    'ls',
    '--quiet',
    '--filter',
    `label=com.docker.compose.project=${project}`,
  ]).stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const prefixedVolumes = run('docker', ['volume', 'ls', '--format', '{{.Name}}']).stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((name) => name.startsWith(`${project}_`))
  assert.deepEqual(
    [...new Set([...labelledVolumes, ...prefixedVolumes])],
    [],
  )

  const labelledNetworks = run('docker', [
    'network',
    'ls',
    '--quiet',
    '--filter',
    `label=com.docker.compose.project=${project}`,
  ]).stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const prefixedNetworks = run('docker', [
    'network',
    'ls',
    '--format',
    '{{.Name}}',
  ]).stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((name) => name.startsWith(`${project}_`))
  assert.deepEqual(
    [...new Set([...labelledNetworks, ...prefixedNetworks])],
    [],
  )
}

test(
  'node identity, chain files, and funded payouts survive Compose node recreation',
  { timeout: 1_800_000 },
  async () => {
    run('docker', ['image', 'inspect', nodeImage, walletImage])

    const walletPort = await reservePort('127.0.0.1')
    const p2pPort = await reservePort('0.0.0.0')
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    const project = `helm-aw012-docker-${suffix}`
    const networkName = `${project}-testnet`
    const tempDirectory = mkdtempSync(resolve(tmpdir(), 'helm-aw012-docker-'))
    const envFile = resolve(tempDirectory, 'stack.env')
    const origin = `http://127.0.0.1:${walletPort}`

    writeFileSync(
      envFile,
      [
        `HELM_GOSSIP_NAMESPACE=${networkName}`,
        'HELM_BOOTSTRAP_MULTIADDR=',
        'HELM_MINING_ENABLED=true',
        'HELM_DEDICATED_NODE_URL=http://helm-node:3333',
        `HELM_DEDICATED_NETWORK_LABEL=${networkName}`,
        'HELM_ALLOWED_HOSTS=localhost,127.0.0.1',
        // Deliberately omit HELM_SECRET_KEY so the entrypoint generates it into
        // the named volume; recreation must therefore preserve the same key.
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
      compose(['up', '--build', '--detach', '--wait', '--wait-timeout', '180'], {
        timeout: 5 * 60_000,
      })

      const before = await waitFor('gateway Helm 0.3 node info', 180_000, async () => {
        try {
          return await nodeInfo(origin)
        } catch {
          return undefined
        }
      })
      assertHelm03Identity(before)
      assert.equal(before.network_name, networkName)
      assert.equal(Number(before.tip_height), 0)
      assert.equal(before.cumulative_work, '0')
      assert.equal(before.locked_supply, HELM_03.initialSupply)
      assert.equal(before.outside_pool, '0')
      assert.equal(before.tip_solved_difficulty, 0)
      assert.equal(before.tip_announced_difficulty, 4)

      // Upstream's lazy-miner bootstrap: two distinct zero-value V1 self-sends
      // with no inputs. The zero relay fee floor in Compose accepts each one
      // and each lazy mining round pays the node key 17,474 base units.
      const nodeAddress = nodeAddressFor(before.public_key)
      const bootstrapHashes = []
      for (let round = 0; round < 2; round += 1) {
        const txHash = await broadcastBootstrapTransaction(
          origin,
          nodeAddress,
          round === 0 ? zero32 : '01'.repeat(32),
        )
        assert.match(txHash, /^[0-9a-f]{64}$/u)
        bootstrapHashes.push(txHash)
        const mined = await waitFor(`bootstrap block ${round + 1}`, 90_000, async () => {
          try {
            const info = await nodeInfo(origin)
            return Number(info.tip_height) >= round + 1 ? info : undefined
          } catch {
            return undefined
          }
        })
        assert.equal(Number(mined.tip_height), round + 1)
      }
      assert.equal(new Set(bootstrapHashes).size, 2)

      const funded = await waitFor('lazy-miner V1 payout UTXOs', 30_000, async () => {
        const response = await gateway(
          origin,
          `/api/helm/addresses/${nodeAddress}/utxos?limit=1000`,
        )
        if (response.status !== 200) {
          return undefined
        }
        const page = await response.json()
        const payouts = page.items.filter(
          (entry) =>
            entry.output.version === 1 &&
            entry.output.amount === BOOTSTRAP_REWARD,
        )
        return payouts.length >= 2 ? { page, payouts } : undefined
      })
      assert.ok(funded.payouts.length >= 2)
      const payoutTotal = funded.payouts.reduce(
        (total, entry) => total + entry.output.amount,
        0,
      )
      assert.ok(payoutTotal >= 2 * BOOTSTRAP_REWARD)
      assert.ok(
        funded.payouts.every(
          (entry) =>
            entry.output.commitment === nodeAddress &&
            entry.output.data === zero32 &&
            entry.spent_in_mempool === false &&
            entry.pending === false,
        ),
      )
      const payoutOutpoints = funded.payouts
        .map((entry) => `${entry.id.tx_hash}:${entry.id.index}`)
        .sort()

      const infoAfterBootstrap = await nodeInfo(origin)
      assertHelm03Identity(infoAfterBootstrap)
      assert.equal(Number(infoAfterBootstrap.tip_height), 2)
      assert.equal(infoAfterBootstrap.cumulative_work, '32')
      assert.equal(infoAfterBootstrap.tip_solved_difficulty, 4)
      assert.equal(infoAfterBootstrap.tip_announced_difficulty, 4)
      const issued = 2n * BigInt(BOOTSTRAP_REWARD)
      assert.equal(BigInt(infoAfterBootstrap.locked_supply), BigInt(HELM_03.initialSupply) - issued)
      assert.equal(BigInt(infoAfterBootstrap.outside_pool), issued)
      assert.equal(BigInt(infoAfterBootstrap.historical_available_supply), issued)

      const filesBefore = statDataFiles(envFile, project)
      const nodeBefore = inspectService(envFile, project, 'helm-node')
      const mount = nodeBefore.Mounts.find(
        (entry) => entry.Destination === '/var/lib/helm',
      )
      assert.equal(mount?.Type, 'volume')
      volumeName = mount?.Name
      assert.equal(volumeName, `${project}_helm-v03-data`)
      assert.deepEqual(
        nodeBefore.Mounts.filter((entry) => entry.Type === 'volume').map(
          (entry) => entry.Name,
        ),
        [volumeName],
      )
      const walletBefore = inspectService(envFile, project, 'wallet')
      assertOnlyP2pAndLoopbackWalletPorts(nodeBefore, walletBefore, {
        p2pPort,
        walletPort,
      })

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

      const after = await waitFor('restored node tip after recreation', 180_000, async () => {
        try {
          const info = await nodeInfo(origin)
          return Number(info.tip_height) >= 2 ? info : undefined
        } catch {
          return undefined
        }
      })
      const filesAfter = statDataFiles(envFile, project)

      assertHelm03Identity(after)
      assert.equal(after.network_name, before.network_name)
      assert.equal(after.public_key, before.public_key)
      assert.equal(Number(after.tip_height), 2)
      assert.equal(after.cumulative_work, '32')
      assert.equal(
        fileSize(filesAfter, '/var/lib/helm/blocks.dat'),
        fileSize(filesBefore, '/var/lib/helm/blocks.dat'),
      )

      const payoutsAfterResponse = await gateway(
        origin,
        `/api/helm/addresses/${nodeAddress}/utxos?limit=1000`,
      )
      assert.equal(payoutsAfterResponse.status, 200)
      const payoutsAfter = await payoutsAfterResponse.json()
      const payoutOutpointsAfter = payoutsAfter.items
        .filter(
          (entry) =>
            entry.output.version === 1 &&
            entry.output.amount === BOOTSTRAP_REWARD,
        )
        .map((entry) => `${entry.id.tx_hash}:${entry.id.index}`)
        .sort()
      assert.deepEqual(payoutOutpointsAfter, payoutOutpoints)

      const nodeAfter = inspectService(envFile, project, 'helm-node')
      const mountAfter = nodeAfter.Mounts.find(
        (entry) => entry.Destination === '/var/lib/helm',
      )
      assert.equal(mountAfter?.Name, volumeName)
      const walletAfter = inspectService(envFile, project, 'wallet')
      assertOnlyP2pAndLoopbackWalletPorts(nodeAfter, walletAfter, {
        p2pPort,
        walletPort,
      })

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
          nodeApiPorts: nodeAfter.NetworkSettings.Ports['3333/tcp'] ?? null,
          walletPorts: walletAfter.NetworkSettings.Ports['8080/tcp'],
          containersAndVolumesRemaining: 0,
        })}`,
      )
    } finally {
      if (typeof volumeName === 'string') {
        run('docker', ['volume', 'rm', '-f', volumeName], { allowFailure: true })
      }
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
