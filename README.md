<p align="center">
  <img src="public/logo-tile.svg" width="96" height="96" alt="Helm Wallet" />
</p>

# Helm Wallet

Non-custodial browser wallet for Helm nodes. Account keys are generated and used entirely in the browser, encrypted with a password, and never sent to the node or gateway.

## Features

- Independent Ed25519 accounts generated locally; optional raw-secret import.
- Multiple receiving addresses per account, derived from the same key using a vault-stored seed and one-based index; one balance across all addresses.
- Password-encrypted IndexedDB vault with encrypted whole-vault backups.
- Fifteen-minute inactivity lock with cross-tab lock and deletion propagation.
- Current-UTXO balance refresh with separate Spendable Balance and total Balance components (committed to pending payments and unsupported outputs), V1-only coin selection, optional-fee payment planning, and explicit review.
- Node-suggested fee helper that applies an exact absolute fee only on request.
- Canonical transaction status with confirmed, pending, orphaned, and unknown states; an accepted payment never regresses on a transient miss. Transaction details fetch on-demand settlement and show confirmations with exact credited work for canonical results.
- Helm 0.3 node contract with profile-bound network identity checks, syncing, unbound, mismatch, unreachable, and incompatible states; sending is blocked until a fresh matching connection is ready.
- One-shot signed submission with persisted crash recovery and duplicate prevention.
- Local activity for sent payments, observed incoming outputs, and wallet-relevant transactions still in the node mempool, with full transaction details and visible-tab confirmation polling (`10s`, then `60s` after five minutes). Legacy unscoped activity remains readable as `Legacy network` history without live controls.
- Strict same-origin gateway with Host/origin checks, bounded responses, and fixed Helm routes.
- Locally generated raw-address QR code and copy action.
- Helm or micro-helm display and entry, selectable per device.
- WCAG-oriented keyboard, focus, contrast, reduced-motion, and mobile behavior.
- No analytics, telemetry, third-party fonts, price feeds, or CDN assets.

## Quick start with Docker

```bash
test -f .env || cp .env.example .env
docker compose up --build
```

Open `http://127.0.0.1:8080`.

The stack starts Helm 0.3 at commit `05f13abbc6955182d0cea0127dee2a86e77869b2` and publishes only the loopback wallet port and Helm peer-to-peer port. The node API stays on the private Compose network. The bundled node uses the [built-in Helm 0.3 network](https://github.com/snakedye/helm/blob/05f13abbc6955182d0cea0127dee2a86e77869b2/WHITEPAPER.md#network-identity) and stores its key and ledger in `helm-v03-data` at `/var/lib/helm`. Both node healthchecks require a successful `/info` response.

Mining is off by default. Set `HELM_MINING_ENABLED=true` to enable it. The default `HELM_MINING_LAZY=true` mines only when the mempool contains a transaction. No bootstrap peer or gossip namespace is configured by default. Existing `.env` files override Compose defaults. Helm 0.3 rejects incompatible storage with `storage_profile_mismatch`. The wallet has no legacy quarantine or reindex flow.

The development override serves the wallet from the mounted source tree, so edits under `src/` reload in the browser without rebuilding the image:

```bash
docker compose -f compose.yaml -f compose.dev.yaml up --build
```

The development override switches both services to host networking with mDNS local discovery enabled (`HELM_MDNS=true`, `HELM_PEER_DISCOVERY=mdns`) so the bundled node can discover and be discovered by another compatible Helm 0.3 node on the same host or LAN. It keeps the node API bound to `127.0.0.1:3333` and the wallet bound to `127.0.0.1:${WALLET_PORT:-8080}` on the host, with the wallet connecting through loopback.

The first start still builds the image and installs dependencies. After that, code changes are picked up automatically; re-run with `--build` only when `package.json` or `package-lock.json` changes.

### Local peer discovery

To let the production stack discover and be discovered by another Helm 0.3 node on the same host or LAN using mDNS, add the local-discovery override:

```bash
docker compose -f compose.yaml -f compose.local-discovery.yaml up --build
```

This override switches both services to host networking so mDNS multicast is not isolated by the Docker bridge. It keeps the node API bound to `127.0.0.1:3333` on the host and the wallet bound to `127.0.0.1:${WALLET_PORT:-8080}`, with the wallet connecting through loopback. No bootstrap peer is required.

- Set a distinct `HELM_P2P_PORT` (for example `9001`) if another local node already uses `9000`; the listener and host port are the same under host networking.
- Both nodes must use compatible Helm 0.3 network identity and mDNS peer discovery.
- Use this override with the production stack; `compose.dev.yaml` already enables host networking and local discovery.

## Local development

Run the gateway and Vite in two terminals:

```bash
npm ci
npm run dev:server
```

```bash
npm run dev
```

Open the Vite URL (usually `http://127.0.0.1:5173`). Vite proxies `/api` to `http://127.0.0.1:8080`.

To run the built production server:

```bash
npm run build
npm start
```

## First use

1. Create a wallet with a password of at least 12 characters.
2. Unlock it, then download an encrypted backup from Settings.
3. Select the dedicated revised node (built-in Helm 0.3 binding) or add and confirm a custom node profile.
4. Create or select an account and share its address from Receive.
5. Prepare a payment, review every field, then sign and submit.

The node cannot recover a forgotten password. Delete requires the password and typed `DELETE`; Reset removes local data without the password and requires typed `RESET`.

## Node profiles

The dedicated profile comes from `GET /api/config` and carries the compiled-in Helm 0.3 network binding. Custom profiles are stored in local settings and selected at runtime.

- Use a full `http://` or `https://` URL; base paths are allowed.
- Credentials, query strings, fragments, encoded separators, and dot segments are rejected.
- Before a custom profile is used for financial reads, the wallet probes `/info` and shows the reported gossip namespace, network ID, and Genesis hash for confirmation. A custom profile may be saved unbound when the probe fails or confirmation is deferred, but it stays blocked until **Confirm network** succeeds.
- Editing a bound profile URL requires a fresh probe on the same network. A different network requires a new profile; a shared Genesis with a different network ID is still a mismatch.
- The dedicated network label uses the configured gossip namespace or defaults to `Helm 0.3`. Custom network labels are user-assigned. Revised `/info` reports the node's network identity, and the wallet compares it with the profile binding to catch accidental switches, but a dishonest node can lie about its reported identity. A successful check proves neither honest balances nor synchronization.
- Plain HTTP shows a warning; use HTTPS for any node that is not local.

## Upgrading to the revised Helm network

This release supports Helm 0.3 nodes. Legacy nodes and their removed quarantine/reindex contract surface as incompatible, and the wallet neither deletes nor reindexes node data.

1. Back up the encrypted vault and keep a browser-profile backup for local Activity metadata.
2. Stop the old stack. Use `.env.example` to review existing settings. Replace `HELM_NETWORK_NAME` with `HELM_GOSSIP_NAMESPACE` if needed and use `HELM_MINING_ENABLED` to opt in to mining. Helm 0.3 uses a built-in network and does not read `HELM_NETWORK_PROFILE`.
3. Start the Helm 0.3 stack with the fresh `helm-v03-data` volume. Funds on earlier chains stay on their original chains.
4. Open the wallet, finish the atomic IndexedDB v5 upgrade, and unlock with the same password. Verify primary and derived addresses and confirm the bundled Helm 0.3 identity or enroll and confirm a custom node. The encrypted vault, accounts, contacts, and local Activity remain; legacy unscoped financial values and history are not treated as current for the revised chain and old history is labeled `Legacy network`.
5. Legacy balances belong to the old chain and are not converted. A fresh revised chain may show zero until funded, while past activity remains locally readable.

Rollback to an earlier chain requires a separate backup of its node configuration and storage. Use the previous wallet with its browser-profile snapshot or a separate browser profile or origin. Wallet versions using IndexedDB v4 cannot open a migrated v5 database. See the [release guide](docs/release.md).

## Security model

Private keys and signing stay in the browser. The vault is encrypted with PBKDF2-SHA-256 (600,000 iterations) and AES-256-GCM. Non-key metadata is intentionally local plaintext. The gateway is stateless and never receives passwords, keys, or signed payloads outside the exact broadcast request.

The revised `/info` response reports a gossip namespace, network ID, Genesis hash, supply, and work, and the wallet compares that reported identity with the selected profile binding. That response is a node assertion: a malicious node can lie about its reported identity, balances, confirmations, settlement work, UTXO spend state, health, fees, and mempool contents, and can observe queried addresses and submitted transactions. The identity check and subsequent node operation are separate requests, so a matching response does not prove chain identity or honest data.

Balance and Spendable Balance are split because a node listing can mark outputs as committed to pending payments; the wallet never selects those outputs or any non-V1 output version, and excludes V0 from reads. Activity contains payments submitted through this browser profile plus wallet-relevant mempool entries; Helm exposes current UTXOs, not complete history.

The gateway can reach private addresses for local and container nodes. Keep the wallet bound to localhost. Non-local exposure requires HTTPS, a reverse proxy, a matching `HELM_PUBLIC_ORIGIN`, an explicit `HELM_ALLOWED_HOSTS`, and access control in front of the wallet. See [Security](docs/security.md).

## Configuration

| Variable | Purpose |
|---|---|
| `WALLET_PORT` | Loopback host port for the wallet |
| `HELM_P2P_PORT` | Published Helm peer-to-peer port (host listener port with host networking) |
| `HELM_BLOCK_FILE` | Full block store path. Keep the default for full storage or set it empty on fresh storage for a pruned node. |
| `HELM_GOSSIP_NAMESPACE` | Optional peer gossip namespace and dedicated wallet network label. An empty value displays `Helm 0.3` in the wallet. Network identity comes from the node build. |
| `HELM_BOOTSTRAP_MULTIADDR` | Optional peer bootstrap address; empty by default with no legacy peer default |
| `HELM_MINING_ENABLED` | Enable mining. Defaults to `false`. |
| `HELM_MINING_LAZY` | Mine only with a nonempty mempool when mining is enabled. Defaults to `true`. |
| `HELM_SECRET_KEY` | Optional explicit node key; use the generated volume key by default |
| `HELM_ALLOWED_HOSTS` | Bare Host names accepted by the gateway |
| `HELM_PUBLIC_ORIGIN` | Exact external HTTPS origin behind a reverse proxy |
| `HELM_DEDICATED_NODE_URL` | Internal node URL preconfigured in the wallet |

A generated node key is stored in `helm-v03-data` with mode `0600`. `docker compose down -v` deletes the current node key and ledger.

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

`npm run test:e2e` builds the frontend, starts the production server and gateway, and drives Chromium, Firefox, WebKit, mobile Chrome, and mobile Safari projects against a deterministic local stub Helm node. Install browsers once with `npx playwright install --with-deps chromium firefox webkit`.

`npm run test:differential` builds the pinned revised Helm CLI and Rust fixture helper and checks protocol parity, including fixed-width transaction counts, data-tagged recipients, large integers, and non-V1 read-only hashes. `npm run test:integration` starts the real Compose Helm 0.3 node, verifies revised `/info` identity, bootstraps V1 mining payouts, submits a data-tagged payment, checks pending duplicate handling, canonical status and exact credited work settlement, post-confirmation `422 invalid_transaction`, and recreation persistence. The Docker suite tests fresh storage and verifies node identity and funded outputs after recreation. Differential and integration tests need network/Rust or Docker access and can take several minutes.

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

Implementation and automated verification are complete. The operator confirmed that the credential previously found in Git history was rotated/revoked. No history rewrite was performed. See [Release and upgrade guide](docs/release.md).
