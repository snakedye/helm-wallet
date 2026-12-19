<p align="center">
  <img src="public/logo-tile.svg" width="96" height="96" alt="Helm Wallet" />
</p>

# Helm Wallet

A non-custodial browser wallet for Helm nodes.
The browser generates and holds every account key.
It encrypts keys with your password and never sends keys or the password to the node or the gateway.

## Contents

- [Features](#features)
- [Quick start with Docker](#quick-start-with-docker)
- [Local development](#local-development)
- [First use](#first-use)
- [Node profiles](#node-profiles)
- [Upgrading to the revised Helm network](#upgrading-to-the-revised-helm-network)
- [Security model](#security-model)
- [Configuration](#configuration)
- [Verification](#verification)
- [Documentation](#documentation)
- [Project layout](#project-layout)

## Features

### Accounts and vault

- Independent Ed25519 accounts, generated locally. Optional import of a raw secret.
- Several receiving addresses per account. The wallet derives them from the same key, using a vault-stored seed and a one-based index. All addresses of an account share one balance.
- Password-encrypted vault in IndexedDB. You can download encrypted whole-vault backups.
- Automatic lock after fifteen minutes without activity. Locking and deletion propagate to other open tabs.

### Balances and payments

- Balance refresh reads the node's current UTXO set.
- Spendable Balance and total Balance appear separately. The total breaks out amounts committed to pending payments and amounts in unsupported outputs.
- Coin selection uses V1 outputs only. See [Security model](#security-model) for the full rule.
- Payment planning supports an optional fee. You review every field before signing.
- A fee helper can fetch the node-suggested fee. It applies that exact absolute fee only when you ask it to.
- Submission is one-shot, with persisted crash recovery. The wallet does not broadcast a payment twice.

### Node connection

- Helm 0.3 node contract, with a profile-bound network identity check.
- Sending stays blocked until a fresh matching connection is ready. The wallet reports syncing, unbound, mismatch, unreachable, and incompatible states.
- A strict same-origin gateway sits between the browser and the node. It checks Host and origin, bounds response sizes, and exposes only fixed Helm routes.

### Activity and display

- Canonical transaction status: confirmed, pending, orphaned, or unknown. An accepted payment does not regress on a transient miss.
- Transaction details fetch settlement on demand. Canonical results show confirmations together with the exact credited work.
- Local activity covers sent payments, observed incoming outputs, and wallet-relevant transactions still in the node mempool. The wallet polls confirmations in visible tabs every 10 seconds, then every 60 seconds after five minutes.
- Legacy unscoped activity stays readable as `Legacy network` history. It has no live controls.
- Receive shows a QR code for the raw address, generated locally, plus a copy action.
- Amounts display and accept entry in Helm or micro-helm. You select the unit per device.
- Keyboard, focus, contrast, reduced-motion, and mobile behavior follow WCAG-oriented practice.
- No analytics, telemetry, third-party fonts, price feeds, or CDN assets.

## Quick start with Docker

Use Docker Desktop with Linux containers on Windows.

macOS or Linux:

```bash
test -f .env || cp .env.example .env
docker compose up --build
```

Windows PowerShell:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
docker compose up --build
```

Both commands keep an existing `.env` unchanged. Open `http://127.0.0.1:8080`.

### What the stack runs

- The wallet publishes only on loopback, at `127.0.0.1:${WALLET_PORT:-8080}`.
- The node publishes only its peer-to-peer port. Its API stays on the private Compose network, reachable through the wallet gateway.
- The bundled node is Helm 0.3 at commit `05f13abbc6955182d0cea0127dee2a86e77869b2`. It uses the [built-in Helm 0.3 network](https://github.com/snakedye/helm/blob/05f13abbc6955182d0cea0127dee2a86e77869b2/WHITEPAPER.md#network-identity).
- The node stores its key and ledger in the `helm-v03-data` volume at `/var/lib/helm`. The node healthcheck requires a successful `/info` response.
- Mining is off by default. Set `HELM_MINING_ENABLED=true` to enable it, and `HELM_MINING_LAZY=true` (the default) mines only when the mempool holds a transaction.
- No bootstrap peer and no gossip namespace are configured by default.
- Helm 0.3 rejects incompatible storage with `storage_profile_mismatch`. The wallet has no legacy quarantine or reindex flow.

> **Warning:** `docker compose down -v` deletes the node key and ledger in `helm-v03-data`.

### Development override (Docker)

Use this override while editing wallet code. It serves the wallet from the mounted source tree, so changes under `src/` reload in the browser without rebuilding the image.

```bash
docker compose -f compose.yaml -f compose.dev.yaml up --build
```

Both services switch to host networking, with mDNS local discovery on (`HELM_MDNS=true`, `HELM_PEER_DISCOVERY=mdns`). The bundled node can then find, and be found by, another compatible Helm 0.3 node on the same host or LAN. The node API binds to `127.0.0.1:3333` on the host, the wallet binds to `127.0.0.1:${WALLET_PORT:-8080}`, and the wallet reaches the node over loopback.

The first start builds the image and installs dependencies. After that, code changes apply automatically. Re-run with `--build` only when `package.json` or `package-lock.json` changes.

On Windows, the development override uses host networking for mDNS local discovery. Enable host networking in Docker Desktop (**Settings → Resources → Network → Enable host networking**) or use the default Compose stack without the development override. Both services still run as Linux containers on Windows.

## Local development

Run the gateway and Vite in two terminals.

Terminal 1, the gateway:

```bash
npm ci
npm run dev:server
```

Terminal 2, Vite:

```bash
npm run dev
```

Open the Vite URL (usually `http://127.0.0.1:5173`). Vite proxies `/api` to `http://127.0.0.1:8080`.

To run the built production server instead:

```bash
npm run build
npm start
```

## First use

1. Create a wallet with a password of at least 12 characters.
2. Unlock it, then download an encrypted backup from Settings.
3. Select the dedicated node (built-in Helm 0.3 binding), or add a custom node profile and confirm it. See [Node profiles](#node-profiles).
4. Create or select an account, then share its address from Receive.
5. Prepare a payment, review every field, then sign and submit.

> **Forgotten password:** the node cannot recover it, so keep the encrypted backup safe. Deleting the wallet requires the password and the typed word `DELETE`. Reset removes local data without the password and requires the typed word `RESET`.

## Node profiles

The dedicated profile comes from `GET /api/config` and carries the compiled-in Helm 0.3 network binding. Custom profiles live in local settings, and you select one at runtime.

- Use a full `http://` or `https://` URL. Base paths are allowed. The wallet rejects credentials, query strings, fragments, encoded separators, and dot segments.
- Before a custom profile serves financial reads, the wallet probes `/info`. It shows you the reported gossip namespace, network ID, and Genesis hash for confirmation. A failed probe or deferred confirmation can still save the profile as unbound. An unbound profile stays blocked until **Confirm network** succeeds.
- Editing the URL of a bound profile needs a fresh probe on the same network. A different network needs a new profile. A shared Genesis with a different network ID is still a mismatch.
- The dedicated label uses the configured gossip namespace, or defaults to `Helm 0.3`. You assign labels to custom networks yourself.
- The wallet warns on plain HTTP. Use HTTPS for any node that is not local.
- The wallet compares the reported identity with the profile binding, to catch accidental switches. [Security model](#security-model) explains why that check cannot prove honest data.

## Upgrading to the revised Helm network

This release supports Helm 0.3 nodes only. A legacy node, or its removed quarantine and reindex contract, surfaces as incompatible. The wallet does not delete or reindex node data.

1. Back up the encrypted vault. Keep a browser-profile backup too, for local Activity metadata.
2. Stop the old stack, then review your settings against `.env.example`. Replace `HELM_NETWORK_NAME` with `HELM_GOSSIP_NAMESPACE` if you still set it. Set `HELM_MINING_ENABLED` to opt in to mining. Helm 0.3 uses a built-in network and ignores `HELM_NETWORK_PROFILE`.
3. Start the Helm 0.3 stack with the fresh `helm-v03-data` volume. Funds on earlier chains stay on those chains.
4. Open the wallet and finish the atomic IndexedDB v5 upgrade. Unlock with the same password. Verify the primary and derived addresses. Confirm the bundled Helm 0.3 identity, or enroll and confirm a custom node.
5. Expect a zero balance on a fresh revised chain until you fund it.

Your encrypted vault, accounts, contacts, and local Activity carry over. The wallet does not treat legacy unscoped balances or history as current for the revised chain, and it labels old history `Legacy network`. Legacy balances are not converted.

### Rollback

Rollback needs a separate backup of the earlier chain's node configuration and storage. Run the previous wallet against its browser-profile snapshot, or in a separate browser profile or origin. Wallets on IndexedDB v4 cannot open a migrated v5 database. See the [release guide](docs/release.md).

## Security model

### Keys and vault

Private keys and signing stay in the browser. The vault uses PBKDF2-SHA-256 with 600,000 iterations, then AES-256-GCM. Non-key metadata is local plaintext by design. The gateway is stateless. It never receives passwords, keys, or signed payloads outside the exact broadcast request.

### What a node can do

The `/info` response reports a gossip namespace, network ID, Genesis hash, supply, and work. The wallet compares that reported identity with the selected profile binding.

Treat that response as a node assertion. A dishonest node can lie about its reported identity, balances, confirmations, settlement work, UTXO spend state, health, fees, and mempool contents. It can also observe the addresses you query and the transactions you submit. The identity check and the later node operation are separate requests. A matching response therefore proves neither chain identity nor honest data.

### Balances and activity limits

Balance and Spendable Balance differ because a node listing can mark outputs as committed to pending payments. The wallet never selects those outputs. It also never selects a non-V1 output version, and it excludes V0 outputs from reads.

Activity lists payments submitted through this browser profile, plus wallet-relevant mempool entries. Helm exposes current UTXOs only, not a complete history. Do not read Activity as a complete chain history.

### Exposing the gateway

The gateway can reach private addresses, for local and container nodes. Keep the wallet bound to localhost. Non-local exposure needs HTTPS, a reverse proxy, a matching `HELM_PUBLIC_ORIGIN`, an explicit `HELM_ALLOWED_HOSTS`, and access control in front of the wallet. See [Security](docs/security.md) for the full requirements.

## Configuration

Values in `.env` override the Compose defaults. The table lists the variables you are most likely to set.

| Variable | Purpose |
|---|---|
| `WALLET_PORT` | Loopback host port for the wallet |
| `HELM_P2P_PORT` | Published Helm peer-to-peer port. With host networking, this is the host listener port too. |
| `HELM_BLOCK_FILE` | Full block store path. Keep the default for full storage, or set it empty on fresh storage for a pruned node. |
| `HELM_GOSSIP_NAMESPACE` | Optional gossip namespace and dedicated network label. Empty displays `Helm 0.3`. The node build sets the network identity. |
| `HELM_BOOTSTRAP_MULTIADDR` | Optional bootstrap peer address. Empty by default, with no legacy peer default. |
| `HELM_MINING_ENABLED` | Enable mining. Defaults to `false`. |
| `HELM_MINING_LAZY` | Mine only with a nonempty mempool. Defaults to `true` when mining is on. |
| `HELM_SECRET_KEY` | Optional explicit node key. Empty uses the generated volume key. |
| `HELM_ALLOWED_HOSTS` | Bare Host names the gateway accepts. |
| `HELM_PUBLIC_ORIGIN` | Exact external HTTPS origin, behind a reverse proxy. |
| `HELM_DEDICATED_NODE_URL` | Internal node URL preconfigured in the wallet. |

The generated node key sits in `helm-v03-data` with mode `0600`. See the warning under [Quick start with Docker](#quick-start-with-docker) before you remove that volume.

## Verification

```bash
npm ci
npm run test
npm run test:e2e
npm run test:differential
npm run test:docker
npm run test:integration
npm run lint
npm run typecheck
npm run build
npm run test:secrets
npm audit
```

- `test:e2e` builds the frontend and starts the production server and gateway. It drives Chromium, Firefox, WebKit, mobile Chrome, and mobile Safari against a deterministic local stub node. Install the browsers once with `npx playwright install --with-deps chromium firefox webkit`.
- `test:differential` builds the pinned revised Helm CLI and a Rust fixture helper. It checks protocol parity, including fixed-width transaction counts, data-tagged recipients, large integers, and non-V1 read-only hashes.
- `test:integration` starts the real Compose Helm 0.3 node. It verifies the revised `/info` identity, bootstraps V1 mining payouts, and submits a data-tagged payment. It then checks pending duplicate handling, canonical status, exact credited work settlement, the post-confirmation `422 invalid_transaction`, and persistence across recreation.
- `test:docker` covers fresh storage. It verifies node identity and funded outputs after the node is recreated.
- Differential tests need Rust and network access. Integration and Docker tests need Docker. Expect several minutes for those suites.

## Documentation

- [User guide](docs/user-guide.md)
- [Security and privacy](docs/security.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Release and upgrade guide](docs/release.md)
- [Approved revision compatibility design](docs/plans/2026-12-15-helm-revision-compatibility-design.md)
- [Original wallet rebuild design](docs/plans/2026-12-01-helm-wallet-rebuild-design.md)

## Project layout

- `src/app/`: shell, providers, routing, theme, shared UI.
- `src/features/`: vault, accounts, send, receive, activity, settings.
- `src/lib/helm/`: protocol, API client, payment planning, fingerprints.
- `src/lib/vault/`: encrypted vault, account helpers, inactivity locking.
- `src/lib/storage/`: IndexedDB persistence, activity, cache, settings.
- `src/lib/workflows/`: refresh, preparation, submission, confirmation lifecycle.
- `server/`: same-origin gateway and production static server.
- `docker/`: frontend and pinned Helm node images.
- `tests/e2e/`: Playwright flows and deterministic stub node.

## Release status

Implementation and automated verification are complete. The operator confirmed that the credential previously found in Git history was rotated or revoked. No history rewrite was performed. See the [release guide](docs/release.md).
