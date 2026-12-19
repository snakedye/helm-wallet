import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const HELM_COMMIT = '05f13abbc6955182d0cea0127dee2a86e77869b2'
const HELM_VERSION = '0.3.0'
const read = (path) => readFileSync(resolve(root, path), 'utf8')
const frontend = read('docker/frontend/Dockerfile')
const node = read('docker/helm-node/Dockerfile')
const entrypoint = read('docker/helm-node/entrypoint.sh')
const dockerignore = read('.dockerignore')
const gitattributes = read('.gitattributes')
function check(text, { match = [], absent = [], has = [], lacks = [] }) {
  for (const pattern of match) assert.match(text, pattern)
  for (const pattern of absent) assert.doesNotMatch(text, pattern)
  for (const value of has) assert.ok(text.includes(value))
  for (const value of lacks) assert.ok(!text.includes(value))
}
const table = (text, cases) =>
  cases.forEach(([name, spec, extra]) =>
    it(name, () => {
      check(text, spec)
      extra?.()
    }),
  )
describe('frontend image', () => {
  it('pins a Node base image at or above 22.18', () => {
    const match = frontend.match(/^FROM\s+node:(\d+)\.(\d+)(?:\.\d+)?-/mu)
    assert.ok(match, 'frontend must use a pinned node image')
    assert.ok(
      Number(match[1]) > 22 ||
        (Number(match[1]) === 22 && Number(match[2]) >= 18),
    )
    check(frontend, {
      match: [/node:22\.18-bookworm-slim@sha256:[0-9a-f]{64}/u],
      lacks: [':latest'],
    })
  })
  table(frontend, [
    [
      'installs locked dependencies and builds before the runtime stage',
      { match: [/RUN npm ci\b/u, /RUN npm run build\b/u] },
      () =>
        assert.ok(
          frontend.lastIndexOf(' AS runtime') >
            frontend.indexOf('npm run build'),
        ),
    ],
    [
      'runs the production server as the non-root node user',
      {
        match: [
          /^USER node$/mu,
          /CMD \["node", "server\/index\.ts"\]/u,
          /COPY --from=build \/app\/dist/u,
          /COPY --from=build \/app\/server/u,
          /COPY --from=build \/app\/shared/u,
        ],
        absent: [/^USER root$/mu],
      },
    ],
    [
      'binds the container interface and reports health on /healthz',
      { match: [/HOST=0\.0\.0\.0/u, /PORT=8080/u, /healthz/u] },
    ],
    [
      'records the pinned Helm revision in labels and runtime environment',
      {
        match: [
          /org\.opencontainers\.image\.revision/u,
          /HELM_COMMIT=\$\{HELM_COMMIT\}/u,
        ],
        has: [HELM_COMMIT],
      },
    ],
    [
      'carries the Helm release version in the image metadata',
      {
        match: [
          new RegExp(`ARG HELM_VERSION=${HELM_VERSION}`, 'u'),
          /\n\s+HELM_VERSION=\$\{HELM_VERSION\}/u,
          /org\.opencontainers\.image\.version=/u,
        ],
      },
    ],
  ])
})
describe('helm node image', () => {
  table(node, [
    [
      'builds the pinned Helm commit with Rust 1.93 bookworm',
      {
        match: [
          /^FROM rust:1\.93-bookworm@sha256:[0-9a-f]{64} AS \w+$/mu,
          /git (?:clone|init|fetch)/u,
          /git(?: -C \S+)? checkout --detach/u,
          /cargo build --release --locked --bin helm/u,
        ],
        has: [HELM_COMMIT],
        lacks: ['.env.template'],
      },
    ],
    [
      'uses a slim runtime with a dedicated non-root user and data directory',
      {
        match: [
          /^FROM debian:bookworm-slim@sha256:[0-9a-f]{64} AS \w+$/mu,
          /useradd[^\n]*helm/u,
          /\/var\/lib\/helm/u,
          /^USER helm$/mu,
        ],
        absent: [/^USER root$/mu],
      },
    ],
    [
      'starts through the key-initializing entrypoint',
      {
        match: [
          /ENTRYPOINT \["\/usr\/local\/bin\/helm-entrypoint"\]/u,
          /COPY(?: --chmod=\d+)? entrypoint\.sh \/usr\/local\/bin\/helm-entrypoint/u,
          /sed -i 's\/\\r\$\/\/'.*helm-entrypoint/u,
          /EXPOSE 3333 9000/u,
          /healthcheck/iu,
        ],
      },
    ],
    [
      'treats only a successful revised /info response as healthy',
      {},
      () =>
        check(node.slice(node.indexOf('HEALTHCHECK')), {
          match: [/\/info/u, /--fail/u],
          absent: [/quarantined|needs_reindex|grep/i],
          lacks: ['/health '],
        }),
    ],
    [
      'records the pinned Helm revision in labels and runtime environment',
      {
        match: [
          /org\.opencontainers\.image\.revision/u,
          /HELM_COMMIT=\$\{HELM_COMMIT\}/u,
        ],
        has: [HELM_COMMIT],
      },
      () => check(entrypoint, { match: [/revision \$\{HELM_COMMIT\}/u] }),
    ],
  ])
})
describe('node entrypoint', () => {
  table(entrypoint, [
    [
      'generates a 32-byte key from OS randomness with owner-only mode',
      {
        match: [/\/dev\/urandom/u, /-N\s*32/u, /chmod\s+600/u, /umask\s+077/u],
      },
    ],
    [
      'reads or creates the persistent key and honors an explicit key',
      {
        match: [
          /HELM_SECRET_KEY/u,
          /HELM_SECRET_KEY_FILE/u,
          /\/var\/lib\/helm\/secret\.key/u,
          /if \[ -f "\$KEY_FILE" \]/u,
        ],
      },
    ],
    [
      'sets the documented storage paths and ports, then execs helm',
      {
        match: [
          /HELM_API_PORT:=3333/u,
          /HELM_P2P_PORT:=9000/u,
          /HELM_INDEX_DB_PATH:=\/var\/lib\/helm\/index\.db/u,
          /HELM_BLOCK_FILE=\/var\/lib\/helm\/blocks\.dat/u,
          /exec "\$@"/u,
        ],
        lacks: ['helm-testnet'],
      },
    ],
    [
      'does not enable mining or a legacy bootstrap peer by default',
      { absent: [/HELM_MINING_ENABLED:=/u, /HELM_BOOTSTRAP_MULTIADDR:=/u] },
    ],
    [
      'never echoes or logs the secret',
      {
        absent: [
          /echo[^\n]*SECRET_KEY/u,
          /printf[^\n]*SECRET_KEY/u,
          /cat\s+"?\$KEY_FILE"?\s*$/mu,
        ],
      },
    ],
  ])
})
describe('docker build context and line endings', () => {
  it('normalizes shell scripts and text files to LF on Windows checkouts', () => {
    for (const line of ['* text=auto eol=lf', '*.sh text eol=lf'])
      assert.ok(
        gitattributes.split(/\r?\n/u).includes(line),
        `.gitattributes must contain ${line}`,
      )
    assert.ok(!entrypoint.includes('\r'), 'entrypoint must stay LF')
  })
  it('excludes local state, dependencies, and secrets', () => {
    for (const pattern of [
      '.git',
      'node_modules',
      'dist',
      'coverage',
      '.env',
      '.env.*',
      '!.env.example',
    ])
      assert.ok(
        dockerignore.split(/\r?\n/u).includes(pattern),
        `.dockerignore must contain ${pattern}`,
      )
  })
})
