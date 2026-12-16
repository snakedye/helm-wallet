import { spawnSync } from 'node:child_process'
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
  'node identity and chain files survive Compose node recreation',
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

    const compose = (args, options = {}) =>
      run('docker', composeCommand(envFile, project, args), options)

    try {
      compose(['up', '--build', '--detach', '--wait', '--wait-timeout', '180'], {
        timeout: 5 * 60_000,
      })

      const before = await waitFor('gateway node info', 180_000, async () => {
        try {
          return await nodeInfo(origin)
        } catch {
          return undefined
        }
      })

      // A zero self-send needs no keys or local protocol code: it only has to
      // enter the mempool so the node mines a block and writes chain data.
      const transaction = JSON.stringify({
        inputs: [],
        outputs: [
          { version: 1, amount: 0, data: zero32, commitment: zero32 },
        ],
      })
      const broadcast = await gateway(origin, '/api/helm/transactions', {
        method: 'POST',
        body: transaction,
      })
      assert.equal(broadcast.status, 201)
      const transactionHash = await broadcast.json()
      assert.equal(transactionHash.length, 32)

      const mined = await waitFor('a mined block', 90_000, async () => {
        const info = await nodeInfo(origin)
        return info.tip_height >= 1 ? info : undefined
      })
      const filesBefore = statDataFiles(envFile, project)

      const volumeName = run('docker', [
        'volume',
        'ls',
        '--quiet',
        '--filter',
        `label=com.docker.compose.project=${project}`,
        '--filter',
        'label=com.docker.compose.volume=helm-revised-data',
      ]).stdout.trim()
      assert.ok(volumeName.startsWith(`${project}_`), volumeName)

      const nodeBefore = inspectService(envFile, project, 'helm-node')
      const mount = nodeBefore.Mounts.find(
        (entry) => entry.Destination === '/var/lib/helm',
      )
      assert.equal(mount?.Type, 'volume')
      assert.equal(mount?.Name, volumeName)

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
          return info.tip_height >= mined.tip_height ? info : undefined
        } catch {
          return undefined
        }
      })
      const filesAfter = statDataFiles(envFile, project)

      assert.equal(
        fileSize(filesAfter, '/var/lib/helm/blocks.dat'),
        fileSize(filesBefore, '/var/lib/helm/blocks.dat'),
      )
      assert.equal(after.public_key, before.public_key)
      assert.ok(after.tip_height >= mined.tip_height)
      assert.ok(after.tip_height >= before.tip_height)

      const nodeAfter = inspectService(envFile, project, 'helm-node')
      assert.equal(nodeAfter.NetworkSettings.Ports['3333/tcp'] ?? null, null)
      const p2p = nodeAfter.NetworkSettings.Ports['9000/tcp']
      assert.ok(p2p.some((entry) => entry.HostPort === String(p2pPort)))

      const wallet = inspectService(envFile, project, 'wallet')
      const walletPublish = wallet.NetworkSettings.Ports['8080/tcp']
      assert.equal(walletPublish.length, 1)
      assert.equal(walletPublish[0].HostIp, '127.0.0.1')
      assert.equal(walletPublish[0].HostPort, String(walletPort))

      compose(['down', '--volumes', '--remove-orphans', '--timeout', '20'], {
        allowFailure: true,
        timeout: 2 * 60_000,
      })
      assertNoLeftovers(project)

      console.log(
        `[AW-012 docker persistence] ${JSON.stringify({
          project,
          publicKeyBefore: before.public_key,
          publicKeyAfter: after.public_key,
          tipHeightBefore: before.tip_height,
          tipAfterMining: mined.tip_height,
          tipHeightAfter: after.tip_height,
          transactionHash,
          volume: volumeName,
          filesBefore,
          filesAfter,
          nodeApiPorts: nodeAfter.NetworkSettings.Ports['3333/tcp'] ?? null,
          walletPorts: walletPublish,
          containersAndVolumesRemaining: 0,
        })}`,
      )
    } finally {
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
