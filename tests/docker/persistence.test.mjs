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
const HELM_COMMIT = '05a11642ef1e509bcdb920bfae75e18c26c4f15e'
const PILOT = {
  profile: 'helm-revised-pilot-v1',
  networkId:
    '1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296',
  genesisHash:
    'a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc',
  initialSupply: '1000000',
}
const BOOTSTRAP_REWARD = 17_474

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

function composeCommand(envFile, project, args, extraFiles = []) {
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
    ...extraFiles.flatMap((file) => ['-f', file]),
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

function assertPilotIdentity(info) {
  assert.equal(info.status, 'ok')
  assert.equal(info.syncing, false)
  assert.equal(info.profile, PILOT.profile)
  assert.equal(info.network_id, PILOT.networkId)
  assert.equal(info.genesis_hash, PILOT.genesisHash)
  assert.equal(info.initial_supply, PILOT.initialSupply)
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

function volumeFingerprint(volumeName) {
  const script = [
    'for path in /data/index.db /data/blocks.dat /data/legacy-sentinel; do',
    '  if [ -f "$path" ]; then',
    '    printf "%s %s " "$path" "$(stat -c %s "$path")"',
    '    sha256sum "$path" | cut -d" " -f1',
    '  else',
    '    printf "%s missing 0\\n" "$path"',
    '  fi',
    'done',
  ].join('\n')
  return run('docker', [
    'run',
    '--rm',
    '--user',
    '0:0',
    '--entrypoint',
    'sh',
    '-v',
    `${volumeName}:/data:ro`,
    nodeImage,
    '-c',
    script,
  ]).stdout.trim()
}

function parseVolumeFingerprint(output) {
  return Object.fromEntries(
    output
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [path, size, hash] = line.split(/\s+/u)
        return [path, { size, hash }]
      }),
  )
}

function writeVolumeSentinel(volumeName, value) {
  run('docker', [
    'run',
    '--rm',
    '--user',
    '0:0',
    '--entrypoint',
    'sh',
    '-v',
    `${volumeName}:/data`,
    nodeImage,
    '-c',
    `printf '%s' '${value}' > /data/legacy-sentinel`,
  ])
}

function readVolumeSentinel(volumeName) {
  return run('docker', [
    'run',
    '--rm',
    '--user',
    '0:0',
    '--entrypoint',
    'sh',
    '-v',
    `${volumeName}:/data:ro`,
    nodeImage,
    '-c',
    'cat /data/legacy-sentinel',
  ]).stdout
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
  { timeout: 900_000 },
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
        `HELM_NETWORK_PROFILE=${PILOT.profile}`,
        `HELM_NETWORK_NAME=${networkName}`,
        'HELM_BOOTSTRAP_MULTIADDR=',
        'HELM_MINING_DIFFICULTY=8',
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

    const compose = (args, options = {}, extraFiles = []) =>
      run('docker', composeCommand(envFile, project, args, extraFiles), options)

    let volumeName
    try {
      compose(['up', '--build', '--detach', '--wait', '--wait-timeout', '180'], {
        timeout: 5 * 60_000,
      })

      const before = await waitFor('gateway revised pilot node info', 180_000, async () => {
        try {
          return await nodeInfo(origin)
        } catch {
          return undefined
        }
      })
      assertPilotIdentity(before)
      assert.equal(Number(before.tip_height), 0)
      assert.equal(before.cumulative_work, '0')
      assert.equal(before.locked_supply, '1000000')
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
      assertPilotIdentity(infoAfterBootstrap)
      assert.equal(Number(infoAfterBootstrap.tip_height), 2)
      assert.equal(infoAfterBootstrap.cumulative_work, '32')
      assert.equal(infoAfterBootstrap.tip_solved_difficulty, 4)
      assert.equal(infoAfterBootstrap.tip_announced_difficulty, 4)
      assert.equal(infoAfterBootstrap.locked_supply, '965052')
      assert.equal(infoAfterBootstrap.outside_pool, '34948')
      assert.equal(infoAfterBootstrap.historical_available_supply, '34948')

      const filesBefore = statDataFiles(envFile, project)
      const nodeBefore = inspectService(envFile, project, 'helm-node')
      const mount = nodeBefore.Mounts.find(
        (entry) => entry.Destination === '/var/lib/helm',
      )
      assert.equal(mount?.Type, 'volume')
      volumeName = mount?.Name
      assert.equal(volumeName, `${project}_helm-revised-data`)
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

      assertPilotIdentity(after)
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
          profile: after.profile,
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

test(
  'keeps differently bound storage unchanged and reports unreachable when pilot startup fails closed',
  { timeout: 900_000 },
  async () => {
    run('docker', ['image', 'inspect', nodeImage, walletImage])

    const walletPort = await reservePort('127.0.0.1')
    const p2pPort = await reservePort('0.0.0.0')
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    const project = `helm-aw012-mismatch-${suffix}`
    const networkName = `${project}-testnet`
    const tempDirectory = mkdtempSync(
      resolve(tmpdir(), 'helm-aw012-mismatch-'),
    )
    const envFile = resolve(tempDirectory, 'stack.env')
    const profilePath = resolve(tempDirectory, 'alt-profile.json')
    const overridePath = resolve(tempDirectory, 'alt-override.yaml')
    const origin = `http://127.0.0.1:${walletPort}`
    const altProfile = {
      name: 'helm-revised-aw012-alt-v1',
      initial_supply: 1000000,
      initial_mask: `0f${'00'.repeat(31)}`,
      max_difficulty: 16,
      max_increase: 1,
      reward_cap: 100000,
      reward_num: 61,
      reward_den: 64,
      descendant_block_version: 1,
      supply_semantics: 'outside_mint_pool',
    }

    writeFileSync(profilePath, `${JSON.stringify(altProfile)}\n`, {
      mode: 0o644,
    })
    writeFileSync(
      overridePath,
      [
        'services:',
        '  helm-node:',
        '    environment:',
        '      HELM_NETWORK_PROFILE: file:/tmp/alt-profile.json',
        '    volumes:',
        `      - '${profilePath}:/tmp/alt-profile.json:ro'`,
        '',
      ].join('\n'),
    )
    writeFileSync(
      envFile,
      [
        `HELM_NETWORK_PROFILE=${PILOT.profile}`,
        `HELM_NETWORK_NAME=${networkName}`,
        'HELM_BOOTSTRAP_MULTIADDR=',
        'HELM_MINING_DIFFICULTY=',
        'HELM_DEDICATED_NODE_URL=http://helm-node:3333',
        `HELM_DEDICATED_NETWORK_LABEL=${networkName}`,
        'HELM_ALLOWED_HOSTS=localhost,127.0.0.1',
        `WALLET_PORT=${walletPort}`,
        `HELM_P2P_PORT=${p2pPort}`,
        '',
      ].join('\n'),
      { mode: 0o600 },
    )

    const compose = (args, options = {}, extraFiles = []) =>
      run('docker', composeCommand(envFile, project, args, extraFiles), options)

    let volumeName
    try {
      // Create the Compose-project revised volume under a different revised
      // profile that shares the pilot Genesis but has a different network ID.
      compose(
        ['up', '--detach', '--wait', '--wait-timeout', '180', 'helm-node'],
        { timeout: 5 * 60_000 },
        [overridePath],
      )
      const altInfo = JSON.parse(
        compose(
          [
            'exec',
            '-T',
            'helm-node',
            'curl',
            '--fail',
            '--silent',
            'http://127.0.0.1:3333/info',
          ],
          {},
          [overridePath],
        ).stdout,
      )
      assert.equal(altInfo.status, 'ok')
      assert.equal(altInfo.profile, altProfile.name)
      assert.equal(altInfo.genesis_hash, PILOT.genesisHash)
      assert.notEqual(altInfo.network_id, PILOT.networkId)
      assert.equal(altInfo.initial_supply, PILOT.initialSupply)
      assert.equal(
        altInfo.network_id,
        // The alternate profile differs only in max_increase, so from_json
        // derives a distinct network identity while keeping Genesis.
        createHash('blake2s256')
          .update(
            Buffer.concat([
              Buffer.from('helm.revised.network-profile.v1', 'utf8'),
              Buffer.from([0, altProfile.name.length]),
              Buffer.from(altProfile.name, 'utf8'),
              Buffer.from(
                BigInt(altProfile.initial_supply).toString(16).padStart(16, '0'),
                'hex',
              ),
              Buffer.from(altProfile.initial_mask, 'hex'),
              Buffer.from([0, altProfile.max_difficulty]),
              Buffer.from([0, altProfile.max_increase]),
              Buffer.from(
                BigInt(altProfile.reward_cap).toString(16).padStart(16, '0'),
                'hex',
              ),
              Buffer.from([0, altProfile.reward_num]),
              Buffer.from([0, altProfile.reward_den]),
              Buffer.from([altProfile.descendant_block_version]),
              Buffer.from([1]),
              Buffer.from(PILOT.genesisHash, 'hex'),
            ]),
          )
          .digest('hex'),
      )

      const initNode = inspectService(envFile, project, 'helm-node')
      const mount = initNode.Mounts.find(
        (entry) => entry.Destination === '/var/lib/helm',
      )
      assert.equal(mount?.Type, 'volume')
      volumeName = mount?.Name
      assert.equal(volumeName, `${project}_helm-revised-data`)

      compose(
        ['down', '--remove-orphans', '--timeout', '20'],
        { allowFailure: true, timeout: 2 * 60_000 },
        [overridePath],
      )
      writeVolumeSentinel(volumeName, 'legacy-data-sentinel')
      assert.equal(readVolumeSentinel(volumeName), 'legacy-data-sentinel')
      const stateBefore = volumeFingerprint(volumeName)
      const beforeFiles = parseVolumeFingerprint(stateBefore)
      for (const path of [
        '/data/index.db',
        '/data/blocks.dat',
        '/data/legacy-sentinel',
      ]) {
        assert.match(beforeFiles[path]?.hash ?? '', /^[0-9a-f]{64}$/u, path)
        assert.ok(Number(beforeFiles[path]?.size) > 0, path)
      }

      // Fresh pilot configuration must fail closed on the mismatched volume.
      compose(['up', '--detach'], { timeout: 2 * 60_000 })
      const health = await waitFor('wallet health endpoint', 120_000, async () => {
        try {
          const response = await fetch(`${origin}/healthz`)
          return response.status === 200 ? response.status : undefined
        } catch {
          return undefined
        }
      })
      assert.equal(health, 200)

      const logs = await waitFor(
        'storage_profile_mismatch node log',
        60_000,
        async () => {
          const result = compose(
            ['logs', '--no-color', '--tail=300', 'helm-node'],
            { allowFailure: true },
          )
          const output = `${result.stdout}\n${result.stderr}`
          return output.includes('storage_profile_mismatch')
            ? output
            : undefined
        },
      )
      assert.match(logs, /storage_profile_mismatch/u)
      assert.match(logs, /fresh storage paths/u)
      assert.match(logs, new RegExp(PILOT.profile, 'u'))

      const unreachable = await waitFor(
        'gateway unreachable response',
        60_000,
        async () => {
          try {
            const response = await gateway(origin, '/api/helm/info')
            if (response.status !== 502) {
              return undefined
            }
            return await response.json()
          } catch {
            return undefined
          }
        },
      )
      assert.equal(unreachable?.error?.code, 'UPSTREAM_UNREACHABLE')

      const stateAfter = volumeFingerprint(volumeName)
      const afterFiles = parseVolumeFingerprint(stateAfter)
      // The block store and added legacy sentinel must remain byte-identical.
      // redb may repair its own header after an abrupt container stop, so the
      // index file is verified by size and by reopening the alternate profile.
      assert.deepEqual(afterFiles['/data/blocks.dat'], beforeFiles['/data/blocks.dat'])
      assert.deepEqual(
        afterFiles['/data/legacy-sentinel'],
        beforeFiles['/data/legacy-sentinel'],
      )
      assert.equal(
        afterFiles['/data/index.db']?.size,
        beforeFiles['/data/index.db']?.size,
      )
      const sentinelAfter = readVolumeSentinel(volumeName)
      assert.equal(sentinelAfter, 'legacy-data-sentinel')

      const wallet = inspectService(envFile, project, 'wallet')
      const walletPorts = publishedPorts(wallet)
      assert.deepEqual(
        walletPorts.map(([port]) => port),
        ['8080/tcp'],
      )
      assert.equal(walletPorts[0][1].length, 1)
      assert.equal(walletPorts[0][1][0].HostIp, '127.0.0.1')
      assert.equal(walletPorts[0][1][0].HostPort, String(walletPort))

      const nodeId = run('docker', [
        'ps',
        '--all',
        '--quiet',
        '--filter',
        `label=com.docker.compose.project=${project}`,
        '--filter',
        'label=com.docker.compose.service=helm-node',
      ])
        .stdout.split('\n')
        .map((line) => line.trim())
        .filter(Boolean)[0]
      assert.ok(nodeId, 'expected the failed helm-node container')
      const nodeInspect = JSON.parse(
        run('docker', ['inspect', nodeId]).stdout,
      )[0]
      const bindings = nodeInspect.HostConfig?.PortBindings ?? {}
      const publishedBindings = Object.entries(bindings)
        .filter(([, value]) => Array.isArray(value) && value.length > 0)
        .map(([port]) => port)
      assert.deepEqual(publishedBindings, ['9000/tcp'])
      assert.equal(bindings['3333/tcp'] ?? null, null)
      assert.equal(
        nodeInspect.Config?.Labels?.['org.opencontainers.image.revision'],
        HELM_COMMIT,
      )

      // Stop the failed pilot stack without deleting the volume, then reopen
      // the volume under its original alternate profile. The revised node
      // must still report the original identity and empty genesis tip.
      compose(['down', '--remove-orphans', '--timeout', '20'], {
        allowFailure: true,
        timeout: 2 * 60_000,
      })
      compose(
        ['up', '--detach', '--wait', '--wait-timeout', '180', 'helm-node'],
        { timeout: 5 * 60_000 },
        [overridePath],
      )
      const recoveredAltInfo = JSON.parse(
        compose(
          [
            'exec',
            '-T',
            'helm-node',
            'curl',
            '--fail',
            '--silent',
            'http://127.0.0.1:3333/info',
          ],
          {},
          [overridePath],
        ).stdout,
      )
      assert.equal(recoveredAltInfo.profile, altInfo.profile)
      assert.equal(recoveredAltInfo.network_id, altInfo.network_id)
      assert.equal(recoveredAltInfo.genesis_hash, altInfo.genesis_hash)
      assert.equal(Number(recoveredAltInfo.tip_height), Number(altInfo.tip_height))
      assert.equal(recoveredAltInfo.locked_supply, altInfo.locked_supply)

      compose(['down', '--volumes', '--remove-orphans', '--timeout', '20'], {
        allowFailure: true,
        timeout: 2 * 60_000,
      })
      assertNoLeftovers(project)

      console.log(
        `[AW-012 docker mismatch] ${JSON.stringify({
          project,
          pilotProfile: PILOT.profile,
          altProfile: altInfo.profile,
          pilotNetworkId: PILOT.networkId,
          altNetworkId: altInfo.network_id,
          genesisHash: altInfo.genesis_hash,
          legacyDataBefore: stateBefore,
          legacyDataAfter: stateAfter,
          recoveredAltProfile: recoveredAltInfo.profile,
          recoveredAltNetworkId: recoveredAltInfo.network_id,
          sentinel: sentinelAfter,
          gatewayStatus: 502,
          gatewayCode: unreachable.error.code,
          walletPorts: wallet.NetworkSettings.Ports['8080/tcp'],
          nodePublishedPorts: publishedBindings,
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
