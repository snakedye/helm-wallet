import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const HELM_COMMIT = '05a11642ef1e509bcdb920bfae75e18c26c4f15e'
const HELM_VERSION = '0.2.3'

const frontend = readFileSync(resolve(root, 'docker/frontend/Dockerfile'), 'utf8')
const node = readFileSync(resolve(root, 'docker/helm-node/Dockerfile'), 'utf8')
const entrypoint = readFileSync(resolve(root, 'docker/helm-node/entrypoint.sh'), 'utf8')
const dockerignore = readFileSync(resolve(root, '.dockerignore'), 'utf8')

describe('frontend image', () => {
  it('pins a Node base image at or above 22.18', () => {
    const match = frontend.match(/^FROM\s+node:(\d+)\.(\d+)(?:\.\d+)?-/mu)
    assert.ok(match, 'frontend must use a pinned node image')
    assert.ok(Number(match[1]) > 22 || (Number(match[1]) === 22 && Number(match[2]) >= 18))
    assert.match(frontend, /node:22\.18-bookworm-slim@sha256:[0-9a-f]{64}/u)
    assert.ok(!frontend.includes(':latest'))
  })

  it('installs locked dependencies and builds before the runtime stage', () => {
    assert.match(frontend, /RUN npm ci\b/u)
    assert.match(frontend, /RUN npm run build\b/u)
    const runtime = frontend.lastIndexOf(' AS runtime')
    assert.ok(runtime > frontend.indexOf('npm run build'))
  })

  it('runs the production server as the non-root node user', () => {
    assert.match(frontend, /^USER node$/mu)
    assert.match(frontend, /CMD \["node", "server\/index\.ts"\]/u)
    assert.match(frontend, /COPY --from=build \/app\/dist/u)
    assert.match(frontend, /COPY --from=build \/app\/server/u)
    assert.match(frontend, /COPY --from=build \/app\/shared/u)
    assert.ok(!/^USER root$/mu.test(frontend))
  })

  it('binds the container interface and reports health on /healthz', () => {
    assert.match(frontend, /HOST=0\.0\.0\.0/u)
    assert.match(frontend, /PORT=8080/u)
    assert.match(frontend, /healthz/u)
  })

  it('records the pinned Helm revision in labels and runtime environment', () => {
    assert.match(frontend, /org\.opencontainers\.image\.revision/u)
    assert.ok(frontend.includes(HELM_COMMIT))
    assert.match(frontend, /HELM_COMMIT=\$\{HELM_COMMIT\}/u)
  })

  it('carries the Helm release version in the image metadata', () => {
    assert.match(frontend, new RegExp(`ARG HELM_VERSION=${HELM_VERSION}`, 'u'))
    assert.match(frontend, /\n\s+HELM_VERSION=\$\{HELM_VERSION\}/u)
    assert.match(frontend, /org\.opencontainers\.image\.version=/u)
  })
})

describe('helm node image', () => {
  it('builds the pinned Helm commit with Rust 1.93 bookworm', () => {
    assert.match(
      node,
      /^FROM rust:1\.93-bookworm@sha256:[0-9a-f]{64} AS \w+$/mu,
    )
    assert.match(node, /git (?:clone|init|fetch)/u)
    assert.ok(node.includes(HELM_COMMIT))
    assert.match(node, /git(?: -C \S+)? checkout --detach/u)
    assert.match(node, /cargo build --release --locked --bin helm/u)
    assert.ok(!node.includes('.env.template'), 'must not enable the upstream template defaults')
  })

  it('uses a slim runtime with a dedicated non-root user and data directory', () => {
    assert.match(
      node,
      /^FROM debian:bookworm-slim@sha256:[0-9a-f]{64} AS \w+$/mu,
    )
    assert.match(node, /useradd[^\n]*helm/u)
    assert.match(node, /\/var\/lib\/helm/u)
    assert.match(node, /^USER helm$/mu)
    assert.ok(!/^USER root$/mu.test(node))
  })

  it('starts through the key-initializing entrypoint', () => {
    assert.match(node, /ENTRYPOINT \["\/usr\/local\/bin\/helm-entrypoint"\]/u)
    assert.match(node, /COPY(?: --chmod=\d+)? entrypoint\.sh \/usr\/local\/bin\/helm-entrypoint/u)
    assert.match(node, /EXPOSE 3333 9000/u)
    assert.match(node, /healthcheck/iu)
  })

  it('defaults to the revised pilot network profile', () => {
    assert.match(node, /HELM_NETWORK_PROFILE=helm-revised-pilot-v1/u)
    assert.match(node, /HELM_NETWORK_NAME=helm-exp-pilot/u)
    assert.ok(!node.includes('helm-testnet'))
  })

  it('treats only a successful revised /info response as healthy', () => {
    const healthcheck = node.slice(node.indexOf('HEALTHCHECK'))
    assert.match(healthcheck, /\/info/u)
    assert.match(healthcheck, /--fail/u)
    assert.doesNotMatch(healthcheck, /quarantined|needs_reindex|grep/i)
    assert.ok(!healthcheck.includes('/health '))
  })

  it('records the pinned Helm revision in labels and runtime environment', () => {
    assert.match(node, /org\.opencontainers\.image\.revision/u)
    assert.ok(node.includes(HELM_COMMIT))
    assert.match(node, /HELM_COMMIT=\$\{HELM_COMMIT\}/u)
    assert.match(entrypoint, /revision \$\{HELM_COMMIT\}/u)
  })
})

describe('node entrypoint', () => {
  it('generates a 32-byte key from OS randomness with owner-only mode', () => {
    assert.match(entrypoint, /\/dev\/urandom/u)
    assert.match(entrypoint, /-N\s*32/u)
    assert.match(entrypoint, /chmod\s+600/u)
    assert.match(entrypoint, /umask\s+077/u)
  })

  it('reads or creates the persistent key and honors an explicit key', () => {
    assert.match(entrypoint, /HELM_SECRET_KEY/u)
    assert.match(entrypoint, /HELM_SECRET_KEY_FILE/u)
    assert.match(entrypoint, /\/var\/lib\/helm\/secret\.key/u)
    assert.match(entrypoint, /if \[ -f "\$KEY_FILE" \]/u)
  })

  it('sets the documented revised profile, paths, ports, and execs helm', () => {
    assert.match(entrypoint, /HELM_NETWORK_PROFILE:=helm-revised-pilot-v1/u)
    assert.match(entrypoint, /HELM_NETWORK_NAME:=helm-exp-pilot/u)
    assert.match(entrypoint, /HELM_API_PORT:=3333/u)
    assert.match(entrypoint, /HELM_P2P_PORT:=9000/u)
    assert.match(entrypoint, /HELM_INDEX_DB_PATH:=\/var\/lib\/helm\/index\.db/u)
    assert.match(entrypoint, /HELM_BLOCK_FILE:=\/var\/lib\/helm\/blocks\.dat/u)
    assert.match(entrypoint, /exec "\$@"/u)
    assert.ok(!entrypoint.includes('helm-testnet'))
  })

  it('does not enable mining or a legacy bootstrap peer by default', () => {
    assert.ok(!/HELM_MINING_DIFFICULTY:=/u.test(entrypoint))
    assert.ok(!/HELM_BOOTSTRAP_MULTIADDR:=/u.test(entrypoint))
  })

  it('never echoes or logs the secret', () => {
    assert.ok(!/echo[^\n]*SECRET_KEY/u.test(entrypoint))
    assert.ok(!/printf[^\n]*SECRET_KEY/u.test(entrypoint))
    assert.ok(!/cat\s+"?\$KEY_FILE"?\s*$/mu.test(entrypoint))
  })
})

describe('docker build context', () => {
  it('excludes local state, dependencies, and secrets', () => {
    for (const pattern of [
      '.git',
      'node_modules',
      'dist',
      'coverage',
      '.env',
      '.env.*',
      '!.env.example',
    ]) {
      assert.ok(
        dockerignore.split(/\r?\n/u).includes(pattern),
        `.dockerignore must contain ${pattern}`,
      )
    }
  })
})
