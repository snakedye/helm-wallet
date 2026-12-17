import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const fixtures = []
const HELM_COMMIT = '05f13abbc6955182d0cea0127dee2a86e77869b2'

function makeEnvFile(contents) {
  const dir = mkdtempSync(resolve(tmpdir(), 'helm-wallet-compose-'))
  fixtures.push(dir)
  const path = resolve(dir, '.env')
  writeFileSync(path, contents)
  return path
}

function composeConfig({ envFile, files = ['compose.yaml'] }) {
  const args = ['compose', '--env-file', envFile]
  for (const file of files) {
    args.push('-f', file)
  }
  args.push('config', '--format', 'json')
  const result = spawnSync('docker', args, {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
  })
  assert.equal(
    result.status,
    0,
    `docker compose config failed:\n${result.stdout}\n${result.stderr}`,
  )
  return JSON.parse(result.stdout)
}

function service(config, name) {
  const value = config.services?.[name]
  assert.ok(value, `missing compose service ${name}`)
  return value
}

function portFor(serviceConfig, target) {
  return (serviceConfig.ports ?? []).find(
    (entry) => String(entry.target) === String(target),
  )
}

after(() => {
  for (const dir of fixtures.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('compose default deployment', () => {
  const envFile = makeEnvFile('\n')
  const config = composeConfig({ envFile })
  const node = service(config, 'helm-node')
  const wallet = service(config, 'wallet')

  it('builds both images from pinned local contexts', () => {
    assert.equal(node.build.context, resolve(root, 'docker/helm-node'))
    assert.match(String(node.build.dockerfile).replaceAll('\\', '/'), /Dockerfile$/)
    assert.equal(wallet.build.context, root)
    assert.equal(
      String(wallet.build.dockerfile).replaceAll('\\', '/'),
      'docker/frontend/Dockerfile',
    )
  })

  it('builds from the pinned revised Helm commit', () => {
    assert.equal(node.build.args.HELM_COMMIT, HELM_COMMIT)
    assert.equal(wallet.build.args.HELM_COMMIT, HELM_COMMIT)
  })

  it('keeps the node API private and only exposes it to Compose', () => {
    assert.ok(
      (node.expose ?? []).map(String).includes('3333'),
      'node service must expose 3333 on the Compose network',
    )
    for (const [name, entry] of Object.entries(config.services)) {
      for (const port of entry.ports ?? []) {
        assert.notEqual(String(port.target), '3333', `${name} publishes the node API`)
        assert.notEqual(String(port.published), '3333', `${name} publishes the node API`)
      }
    }
  })

  it('publishes only the wallet on loopback', () => {
    assert.equal((wallet.ports ?? []).length, 1)
    const walletPort = portFor(wallet, 8080)
    assert.ok(walletPort)
    assert.equal(walletPort.host_ip, '127.0.0.1')
    assert.equal(String(walletPort.published), '8080')
    assert.equal(walletPort.protocol ?? 'tcp', 'tcp')
  })

  it('publishes node P2P on its configurable port', () => {
    const p2p = portFor(node, 9000)
    assert.ok(p2p, 'node P2P port must be published')
    assert.equal(String(p2p.published), '9000')
    assert.notEqual(String(p2p.host_ip), '127.0.0.1')
  })

  it('persists revised node state in a fresh named volume', () => {
    const mount = (node.volumes ?? []).find(
      (entry) => entry.target === '/var/lib/helm',
    )
    assert.ok(mount, 'node data directory must be mounted')
    assert.equal(mount.type, 'volume')
    assert.equal(mount.source, 'helm-v03-data')
    const volumeNames = Object.keys(config.volumes ?? {})
    assert.ok(
      volumeNames.includes('helm-v03-data'),
      'the revised node volume must be declared at the top level',
    )
    assert.ok(
      !volumeNames.includes('helm-data'),
      'the legacy volume must not be mounted or declared by the revised stack',
    )
  })

  it('uses full storage and disabled mining defaults', () => {
    const env = node.environment ?? {}
    assert.equal(env.HELM_GOSSIP_NAMESPACE, '')
    assert.equal(env.HELM_API_PORT, '3333')
    assert.equal(env.HELM_P2P_PORT, '9000')
    assert.equal(env.HELM_INDEX_DB_PATH, '/var/lib/helm/index.db')
    assert.equal(env.HELM_BLOCK_FILE, '/var/lib/helm/blocks.dat')
    assert.equal(env.HELM_MINING_ENABLED, 'false')
    assert.equal(env.HELM_MINING_LAZY, 'true')
    assert.equal(env.HELM_BOOTSTRAP_MULTIADDR, '')
  })

  it('binds the node API to the Compose network with a guarded rate limit', () => {
    const env = node.environment ?? {}
    assert.equal(env.HELM_API_BIND, '0.0.0.0')
    assert.equal(env.HELM_API_CORS_ORIGINS, '')
    assert.equal(env.HELM_API_RATE_LIMIT_PER_MIN, '1200')
    assert.equal(env.HELM_MIN_RELAY_FEE_RATE, '0')
  })

  it('points the wallet at the private dedicated node', () => {
    const env = wallet.environment ?? {}
    assert.equal(env.HOST, '0.0.0.0')
    assert.equal(env.PORT, '8080')
    assert.equal(env.HELM_DEDICATED_NODE_URL, 'http://helm-node:3333')
    assert.equal(env.HELM_GOSSIP_NAMESPACE, '')
    assert.ok(env.HELM_ALLOWED_HOSTS.includes('localhost'))
    assert.ok(env.HELM_ALLOWED_HOSTS.includes('127.0.0.1'))
    assert.ok('HELM_PUBLIC_ORIGIN' in env)
  })

  it('starts the wallet when the node is unavailable and requires successful /info healthchecks', () => {
    assert.equal(wallet.depends_on?.['helm-node']?.condition, 'service_started')
    const nodeHealthcheck = JSON.stringify(node.healthcheck?.test)
    assert.match(nodeHealthcheck, /\/info/u)
    assert.match(nodeHealthcheck, /--fail/u)
    assert.doesNotMatch(nodeHealthcheck, /quarantined|needs_reindex|grep/i)
    assert.ok(!nodeHealthcheck.includes('/health '))
    assert.match(JSON.stringify(wallet.healthcheck?.test), /\/healthz/)
  })

  it('never mounts the Docker socket', () => {
    const serialized = JSON.stringify(config)
    assert.ok(!serialized.includes('/var/run/docker.sock'))
  })
})

describe('compose development override', () => {
  const envFile = makeEnvFile('\n')
  const config = composeConfig({
    envFile,
    files: ['compose.yaml', 'compose.dev.yaml'],
  })
  const node = service(config, 'helm-node')
  const wallet = service(config, 'wallet')

  it('keeps full storage defaults, host discovery, and mining disabled in development', () => {
    assert.equal(node.network_mode, 'host')
    assert.equal(wallet.network_mode, 'host')
    assert.equal(node.environment.HELM_MDNS, 'true')
    assert.equal(node.environment.HELM_PEER_DISCOVERY, 'mdns')
    assert.equal(node.environment.HELM_GOSSIP_NAMESPACE, '')
    assert.equal(node.environment.HELM_MINING_ENABLED, 'false')
    assert.equal(node.environment.HELM_BOOTSTRAP_MULTIADDR, '')
    assert.equal(wallet.environment.HELM_GOSSIP_NAMESPACE, '')
  })

  it('keeps the node API private and the wallet on loopback', () => {
    assert.equal(node.environment.HELM_API_BIND, '127.0.0.1')
    assert.equal(wallet.environment.HOST, '127.0.0.1')
    assert.equal(wallet.environment.PORT, '8081')
    assert.equal(
      wallet.environment.HELM_DEDICATED_NODE_URL,
      'http://127.0.0.1:3333',
    )
    assert.equal((node.ports ?? []).length, 0)
    assert.equal((wallet.ports ?? []).length, 0)
  })

  it('serves the wallet from the mounted source tree with hot reload', () => {
    assert.equal(wallet.build.target, 'dev')
    assert.match(wallet.command.join(' '), /npm run dev/u)
    assert.match(wallet.command.join(' '), /--host 127\.0\.0\.1 --port 8080/u)
    const sourceMount = (wallet.volumes ?? []).find(
      (entry) => entry.target === '/app' && entry.type === 'bind',
    )
    assert.ok(sourceMount, 'the working tree must be bind-mounted into the container')
    assert.equal(sourceMount.source, root)
    const modulesMount = (wallet.volumes ?? []).find(
      (entry) => entry.target === '/app/node_modules' && entry.type === 'volume',
    )
    assert.ok(modulesMount, 'container node_modules must be kept in a volume')
  })
})

describe('compose local discovery override', () => {
  const envFile = makeEnvFile('\n')
  const config = composeConfig({
    envFile,
    files: ['compose.yaml', 'compose.local-discovery.yaml'],
  })
  const node = service(config, 'helm-node')
  const wallet = service(config, 'wallet')

  it('uses host networking with mDNS enabled and no bootstrap peer', () => {
    assert.equal(node.network_mode, 'host')
    assert.equal(wallet.network_mode, 'host')
    assert.equal(node.environment.HELM_MDNS, 'true')
    assert.equal(node.environment.HELM_PEER_DISCOVERY, 'mdns')
    assert.equal(node.environment.HELM_P2P_PORT, '9000')
    assert.equal(node.environment.HELM_BOOTSTRAP_MULTIADDR, '')
  })

  it('keeps the node API and wallet on loopback without port publication', () => {
    assert.equal(node.environment.HELM_API_BIND, '127.0.0.1')
    assert.equal(wallet.environment.HOST, '127.0.0.1')
    assert.equal(wallet.environment.PORT, '8080')
    assert.equal(
      wallet.environment.HELM_DEDICATED_NODE_URL,
      'http://127.0.0.1:3333',
    )
    assert.equal((node.ports ?? []).length, 0)
    assert.equal((wallet.ports ?? []).length, 0)
  })

  it('honors wallet and P2P ports under host networking', () => {
    const overriddenEnv = makeEnvFile(
      'WALLET_PORT=8181\nHELM_P2P_PORT=9123\n',
    )
    const overridden = composeConfig({
      envFile: overriddenEnv,
      files: ['compose.yaml', 'compose.local-discovery.yaml'],
    })
    const overriddenNode = service(overridden, 'helm-node')
    const overriddenWallet = service(overridden, 'wallet')
    assert.equal(overriddenNode.environment.HELM_P2P_PORT, '9123')
    assert.equal(overriddenWallet.environment.PORT, '8181')
    assert.match(
      JSON.stringify(overriddenWallet.healthcheck?.test),
      /127\.0\.0\.1:8181\/healthz/u,
    )
  })
})

describe('compose publication overrides', () => {
  it('honors WALLET_PORT and HELM_P2P_PORT from the environment file', () => {
    const envFile = makeEnvFile('WALLET_PORT=8181\nHELM_P2P_PORT=9123\n')
    const config = composeConfig({ envFile })
    const wallet = service(config, 'wallet')
    const node = service(config, 'helm-node')
    assert.equal(String(portFor(wallet, 8080).published), '8181')
    assert.equal(String(portFor(node, 9000).published), '9123')
    assert.equal(node.environment.HELM_P2P_PORT, '9000')
  })

  it('honors WALLET_PORT for the development server port', () => {
    const envFile = makeEnvFile('WALLET_PORT=8181\n')
    const config = composeConfig({
      envFile,
      files: ['compose.yaml', 'compose.dev.yaml'],
    })
    const wallet = service(config, 'wallet')
    assert.equal(wallet.environment.PORT, '8081')
    assert.match(wallet.command.join(' '), /--host 127\.0\.0\.1 --port 8181/u)
  })

  it('honors reviewed revised-network settings from an existing environment file', () => {
    const envFile = makeEnvFile(
      [
        'HELM_GOSSIP_NAMESPACE=review-net',
        'HELM_BOOTSTRAP_MULTIADDR=/ip4/203.0.113.10/tcp/9000',
        'HELM_MINING_ENABLED=true',
        'HELM_MINING_LAZY=false',
        'HELM_BLOCK_FILE=',
        'HELM_DEDICATED_NODE_URL=http://127.0.0.1:4444',
        '',
      ].join('\n'),
    )
    const config = composeConfig({ envFile })
    const wallet = service(config, 'wallet')
    const node = service(config, 'helm-node')
    assert.equal(node.environment.HELM_GOSSIP_NAMESPACE, 'review-net')
    assert.equal(
      node.environment.HELM_BOOTSTRAP_MULTIADDR,
      '/ip4/203.0.113.10/tcp/9000',
    )
    assert.equal(node.environment.HELM_MINING_ENABLED, 'true')
    assert.equal(node.environment.HELM_MINING_LAZY, 'false')
    assert.equal(node.environment.HELM_BLOCK_FILE, '')
    assert.equal(wallet.environment.HELM_GOSSIP_NAMESPACE, 'review-net')
    assert.equal(
      wallet.environment.HELM_DEDICATED_NODE_URL,
      'http://127.0.0.1:4444',
    )
  })
})

describe('checked-in environment example', () => {
  const example = readFileSync(resolve(root, '.env.example'), 'utf8')

  it('documents deployment, gateway, node, and port settings', () => {
    for (const line of [
      'WALLET_PORT=8080',
      'HOST=0.0.0.0',
      'PORT=8080',
      'HELM_ALLOWED_HOSTS=',
      'HELM_PUBLIC_ORIGIN=',
      'HELM_DEDICATED_NODE_URL=http://helm-node:3333',
      'HELM_GOSSIP_NAMESPACE=',
      'HELM_P2P_PORT=9000',
    ]) {
      assert.ok(example.includes(line), `missing ${line}`)
    }
  })

  it('contains no real node secret, legacy bootstrap peer, or mining default', () => {
    assert.match(example, /^HELM_SECRET_KEY=\s*$/mu)
    assert.match(example, /^HELM_MINING_ENABLED=false$/mu)
    assert.match(example, /^HELM_BOOTSTRAP_MULTIADDR=\s*$/mu)
    assert.doesNotMatch(example, /142\.137\.247\.78|helm-testnet/u)
    assert.match(example, /helm-v03-data/u)
    assert.match(example, /Existing \.env files are never replaced[\s\S]*override the Compose defaults/iu)
    assert.match(example, /dishonest node can still lie/iu)
  })

  it('copies safely when no local environment exists', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'helm-wallet-setup-'))
    fixtures.push(dir)
    const examplePath = resolve(dir, '.env.example')
    const envPath = resolve(dir, '.env')
    writeFileSync(examplePath, 'PRESERVED=example\n')
    const setup = spawnSync('sh', ['-c', 'test -f .env || cp .env.example .env'], {
      cwd: dir,
      encoding: 'utf8',
    })
    assert.equal(setup.status, 0)
    assert.equal(readFileSync(envPath, 'utf8'), 'PRESERVED=example\n')
    writeFileSync(envPath, 'PRESERVED=local\n')
    const second = spawnSync('sh', ['-c', 'test -f .env || cp .env.example .env'], {
      cwd: dir,
      encoding: 'utf8',
    })
    assert.equal(second.status, 0)
    assert.equal(readFileSync(envPath, 'utf8'), 'PRESERVED=local\n')
  })
})
