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
const makeEnvFile = (contents) => {
  const dir = mkdtempSync(resolve(tmpdir(), 'helm-wallet-compose-'))
  fixtures.push(dir)
  writeFileSync(resolve(dir, '.env'), contents)
  return resolve(dir, '.env')
}
function composeConfig({ envFile, files = ['compose.yaml'] }) {
  const args = [
    'compose',
    '--env-file',
    envFile,
    ...files.flatMap((file) => ['-f', file]),
    'config',
    '--format',
    'json',
  ]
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
const service = (config, name) => {
  const value = config.services?.[name]
  assert.ok(value, `missing compose service ${name}`)
  return value
}
const portFor = (serviceConfig, target) =>
  (serviceConfig.ports ?? []).find(
    (entry) => String(entry.target) === String(target),
  )
const pick = (object, keys) =>
  Object.fromEntries(keys.map((key) => [key, object[key]]))
const expectEnv = (svc, expected) =>
  assert.deepEqual(pick(svc.environment ?? {}, Object.keys(expected)), expected)
const stack = (files = ['compose.yaml'], env = '\n') => {
  const config = composeConfig({ envFile: makeEnvFile(env), files })
  return {
    config,
    node: service(config, 'helm-node'),
    wallet: service(config, 'wallet'),
  }
}
const checkText = (text, { match = [], absent = [], lacks = [] } = {}) => {
  for (const pattern of match) assert.match(text, pattern)
  for (const pattern of absent) assert.doesNotMatch(text, pattern)
  for (const value of lacks) assert.ok(!text.includes(value))
}
const define = (cases) => cases.forEach(([name, fn]) => it(name, fn))
after(() =>
  fixtures
    .splice(0)
    .forEach((dir) => rmSync(dir, { recursive: true, force: true })),
)
describe('compose default deployment', () => {
  const { config, node, wallet } = stack()
  define([
    [
      'builds both images from pinned local contexts',
      () =>
        assert.deepEqual(
          [
            node.build.context,
            /Dockerfile$/.test(
              String(node.build.dockerfile).replaceAll('\\', '/'),
            ),
            wallet.build.context,
            String(wallet.build.dockerfile).replaceAll('\\', '/'),
          ],
          [
            resolve(root, 'docker/helm-node'),
            true,
            root,
            'docker/frontend/Dockerfile',
          ],
        ),
    ],
    [
      'builds from the pinned revised Helm commit',
      () =>
        assert.deepEqual(
          [node.build.args.HELM_COMMIT, wallet.build.args.HELM_COMMIT],
          [HELM_COMMIT, HELM_COMMIT],
        ),
    ],
    [
      'keeps the node API private and only exposes it to Compose',
      () => {
        assert.ok(
          (node.expose ?? []).map(String).includes('3333'),
          'node service must expose 3333 on the Compose network',
        )
        assert.deepEqual(
          Object.entries(config.services).flatMap(([name, entry]) =>
            (entry.ports ?? []).flatMap((port) =>
              [port.target, port.published]
                .filter((value) => String(value) === '3333')
                .map((value) => `${name}:${value}`),
            ),
          ),
          [],
        )
      },
    ],
    [
      'publishes only the wallet on loopback',
      () => {
        assert.equal((wallet.ports ?? []).length, 1)
        const walletPort = portFor(wallet, 8080)
        assert.ok(walletPort)
        assert.deepEqual(
          [
            walletPort.host_ip,
            String(walletPort.published),
            walletPort.protocol ?? 'tcp',
          ],
          ['127.0.0.1', '8080', 'tcp'],
        )
      },
    ],
    [
      'publishes node P2P on its configurable port',
      () => {
        const p2p = portFor(node, 9000)
        assert.deepEqual(
          [
            Boolean(p2p),
            String(p2p?.published),
            String(p2p?.host_ip) === '127.0.0.1',
          ],
          [true, '9000', false],
        )
      },
    ],
    [
      'persists revised node state in a fresh named volume',
      () => {
        const mount = (node.volumes ?? []).find(
          (entry) => entry.target === '/var/lib/helm',
        )
        assert.ok(mount, 'node data directory must be mounted')
        assert.deepEqual(
          [mount.type, mount.source],
          ['volume', 'helm-v03-data'],
        )
        const volumeNames = Object.keys(config.volumes ?? {})
        assert.deepEqual(
          [
            volumeNames.includes('helm-v03-data'),
            volumeNames.includes('helm-data'),
          ],
          [true, false],
        )
      },
    ],
    [
      'uses full storage and disabled mining defaults',
      () =>
        expectEnv(node, {
          HELM_GOSSIP_NAMESPACE: '',
          HELM_API_PORT: '3333',
          HELM_P2P_PORT: '9000',
          HELM_INDEX_DB_PATH: '/var/lib/helm/index.db',
          HELM_BLOCK_FILE: '/var/lib/helm/blocks.dat',
          HELM_MINING_ENABLED: 'false',
          HELM_MINING_LAZY: 'true',
          HELM_BOOTSTRAP_MULTIADDR: '',
        }),
    ],
    [
      'binds the node API to the Compose network with a guarded rate limit',
      () =>
        expectEnv(node, {
          HELM_API_BIND: '0.0.0.0',
          HELM_API_CORS_ORIGINS: '',
          HELM_API_RATE_LIMIT_PER_MIN: '1200',
          HELM_MIN_RELAY_FEE_RATE: '0',
        }),
    ],
    [
      'points the wallet at the private dedicated node',
      () => {
        expectEnv(wallet, {
          HOST: '0.0.0.0',
          PORT: '8080',
          HELM_DEDICATED_NODE_URL: 'http://helm-node:3333',
          HELM_GOSSIP_NAMESPACE: '',
        })
        assert.deepEqual(
          [
            wallet.environment.HELM_ALLOWED_HOSTS.includes('localhost'),
            wallet.environment.HELM_ALLOWED_HOSTS.includes('127.0.0.1'),
            'HELM_PUBLIC_ORIGIN' in wallet.environment,
          ],
          [true, true, true],
        )
      },
    ],
    [
      'starts the wallet when the node is unavailable and requires successful /info healthchecks',
      () => {
        assert.equal(
          wallet.depends_on?.['helm-node']?.condition,
          'service_started',
        )
        checkText(JSON.stringify(node.healthcheck?.test), {
          match: [/\/info/u, /--fail/u],
          absent: [/quarantined|needs_reindex|grep/i],
          lacks: ['/health '],
        })
        assert.match(JSON.stringify(wallet.healthcheck?.test), /\/healthz/)
      },
    ],
    [
      'never mounts the Docker socket',
      () => assert.ok(!JSON.stringify(config).includes('/var/run/docker.sock')),
    ],
  ])
})
describe('compose development override', () => {
  const { node, wallet } = stack(['compose.yaml', 'compose.dev.yaml'])
  define([
    [
      'keeps full storage defaults, host discovery, and mining disabled in development',
      () => {
        assert.deepEqual(
          [
            node.network_mode,
            wallet.network_mode,
            wallet.environment.HELM_GOSSIP_NAMESPACE,
          ],
          ['host', 'host', ''],
        )
        expectEnv(node, {
          HELM_MDNS: 'true',
          HELM_PEER_DISCOVERY: 'mdns',
          HELM_GOSSIP_NAMESPACE: '',
          HELM_MINING_ENABLED: 'false',
          HELM_BOOTSTRAP_MULTIADDR: '',
        })
      },
    ],
    [
      'keeps the node API private and the wallet on loopback',
      () => {
        expectEnv(wallet, {
          HOST: '127.0.0.1',
          PORT: '8081',
          HELM_DEDICATED_NODE_URL: 'http://127.0.0.1:3333',
        })
        assert.deepEqual(
          [
            node.environment.HELM_API_BIND,
            (node.ports ?? []).length,
            (wallet.ports ?? []).length,
          ],
          ['127.0.0.1', 0, 0],
        )
      },
    ],
    [
      'serves the wallet from the mounted source tree with hot reload',
      () => {
        assert.equal(wallet.build.target, 'dev')
        checkText(wallet.command.join(' '), {
          match: [/npm run dev/u, /--host 127\.0\.0\.1 --port 8080/u],
        })
        const sourceMount = (wallet.volumes ?? []).find(
          (entry) => entry.target === '/app' && entry.type === 'bind',
        )
        const modulesMount = (wallet.volumes ?? []).find(
          (entry) =>
            entry.target === '/app/node_modules' && entry.type === 'volume',
        )
        assert.deepEqual(
          [Boolean(sourceMount), Boolean(modulesMount), sourceMount?.source],
          [true, true, root],
        )
      },
    ],
  ])
})
describe('compose local discovery override', () => {
  const { node, wallet } = stack([
    'compose.yaml',
    'compose.local-discovery.yaml',
  ])
  define([
    [
      'uses host networking with mDNS enabled and no bootstrap peer',
      () => {
        assert.deepEqual(
          [node.network_mode, wallet.network_mode],
          ['host', 'host'],
        )
        expectEnv(node, {
          HELM_MDNS: 'true',
          HELM_PEER_DISCOVERY: 'mdns',
          HELM_P2P_PORT: '9000',
          HELM_BOOTSTRAP_MULTIADDR: '',
        })
      },
    ],
    [
      'keeps the node API and wallet on loopback without port publication',
      () => {
        expectEnv(wallet, {
          HOST: '127.0.0.1',
          PORT: '8080',
          HELM_DEDICATED_NODE_URL: 'http://127.0.0.1:3333',
        })
        assert.deepEqual(
          [
            node.environment.HELM_API_BIND,
            (node.ports ?? []).length,
            (wallet.ports ?? []).length,
          ],
          ['127.0.0.1', 0, 0],
        )
      },
    ],
    [
      'honors wallet and P2P ports under host networking',
      () => {
        const config = composeConfig({
          envFile: makeEnvFile('WALLET_PORT=8181\nHELM_P2P_PORT=9123\n'),
          files: ['compose.yaml', 'compose.local-discovery.yaml'],
        })
        const overriddenWallet = service(config, 'wallet')
        assert.equal(
          service(config, 'helm-node').environment.HELM_P2P_PORT,
          '9123',
        )
        assert.equal(overriddenWallet.environment.PORT, '8181')
        assert.match(
          JSON.stringify(overriddenWallet.healthcheck?.test),
          /127\.0\.0\.1:8181\/healthz/u,
        )
      },
    ],
  ])
})
describe('compose publication overrides', () => {
  define([
    [
      'honors WALLET_PORT and HELM_P2P_PORT from the environment file',
      () => {
        const config = composeConfig({
          envFile: makeEnvFile('WALLET_PORT=8181\nHELM_P2P_PORT=9123\n'),
        })
        const wallet = service(config, 'wallet')
        const node = service(config, 'helm-node')
        assert.deepEqual(
          [
            String(portFor(wallet, 8080).published),
            String(portFor(node, 9000).published),
            node.environment.HELM_P2P_PORT,
          ],
          ['8181', '9123', '9000'],
        )
      },
    ],
    [
      'honors WALLET_PORT for the development server port',
      () => {
        const { wallet } = stack(
          ['compose.yaml', 'compose.dev.yaml'],
          'WALLET_PORT=8181\n',
        )
        assert.equal(wallet.environment.PORT, '8081')
        assert.match(
          wallet.command.join(' '),
          /--host 127\.0\.0\.1 --port 8181/u,
        )
      },
    ],
    [
      'honors reviewed revised-network settings from an existing environment file',
      () => {
        const { node, wallet } = stack(
          ['compose.yaml'],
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
        expectEnv(node, {
          HELM_GOSSIP_NAMESPACE: 'review-net',
          HELM_BOOTSTRAP_MULTIADDR: '/ip4/203.0.113.10/tcp/9000',
          HELM_MINING_ENABLED: 'true',
          HELM_MINING_LAZY: 'false',
          HELM_BLOCK_FILE: '',
        })
        assert.deepEqual(
          [
            wallet.environment.HELM_GOSSIP_NAMESPACE,
            wallet.environment.HELM_DEDICATED_NODE_URL,
          ],
          ['review-net', 'http://127.0.0.1:4444'],
        )
      },
    ],
  ])
})
describe('checked-in environment example', () => {
  const example = readFileSync(resolve(root, '.env.example'), 'utf8')
  define([
    [
      'documents deployment, gateway, node, and port settings',
      () => {
        for (const line of [
          'WALLET_PORT=8080',
          'HOST=0.0.0.0',
          'PORT=8080',
          'HELM_ALLOWED_HOSTS=',
          'HELM_PUBLIC_ORIGIN=',
          'HELM_DEDICATED_NODE_URL=http://helm-node:3333',
          'HELM_GOSSIP_NAMESPACE=',
          'HELM_P2P_PORT=9000',
        ])
          assert.ok(example.includes(line), `missing ${line}`)
      },
    ],
    [
      'contains no real node secret, legacy bootstrap peer, or mining default',
      () =>
        checkText(example, {
          match: [
            /^HELM_SECRET_KEY=\s*$/mu,
            /^HELM_MINING_ENABLED=false$/mu,
            /^HELM_BOOTSTRAP_MULTIADDR=\s*$/mu,
            /helm-v03-data/u,
            /Existing \.env files are never replaced[\s\S]*override the Compose defaults/iu,
            /dishonest node can still lie/iu,
          ],
          absent: [/142\.137\.247\.78|helm-testnet/u],
        }),
    ],
    [
      'copies safely when no local environment exists',
      () => {
        const dir = mkdtempSync(resolve(tmpdir(), 'helm-wallet-setup-'))
        fixtures.push(dir)
        const envPath = resolve(dir, '.env')
        writeFileSync(resolve(dir, '.env.example'), 'PRESERVED=example\n')
        const setup = () =>
          spawnSync('sh', ['-c', 'test -f .env || cp .env.example .env'], {
            cwd: dir,
            encoding: 'utf8',
          })
        assert.equal(setup().status, 0)
        assert.equal(readFileSync(envPath, 'utf8'), 'PRESERVED=example\n')
        writeFileSync(envPath, 'PRESERVED=local\n')
        assert.equal(setup().status, 0)
        assert.equal(readFileSync(envPath, 'utf8'), 'PRESERVED=local\n')
      },
    ],
  ])
})
