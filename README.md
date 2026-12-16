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
- Revised-only node contract with profile-bound network identity checks, syncing, unbound, mismatch, unreachable, and incompatible states; sending is blocked until a fresh matching connection is ready.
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

The stack starts one pinned revised Helm node at commit `05a11642ef1e509bcdb920bfae75e18c26c4f15e` and publishes only the loopback wallet port and Helm peer-to-peer port. The node API stays on the private Compose network. The bundled node uses `HELM_NETWORK_PROFILE=helm-revised-pilot-v1`, gossip namespace `helm-exp-pilot`, and the fresh named volume `helm-revised-data` at `/var/lib/helm`; it does not mount or modify the previous `helm-data` volume. Both node healthchecks require a successful `/info` response only.

Mining is off by default, including in the development override. Setting `HELM_MINING_DIFFICULTY` enables the revised mining loop; actual difficulty comes from the selected network profile and parent mask, not the value. There is no default bootstrap peer. Existing `.env` files override Compose defaults, so review old values before starting the revised node. Revised nodes reject legacy storage with `storage_profile_mismatch`; the wallet has no legacy quarantine or reindex flow.

The development override serves the wallet from the mounted source tree, so edits under `src/` reload in the browser without rebuilding the image:

```bash
docker compose -f compose.yaml -f compose.dev.yaml up --build
```

The first start still builds the image and installs dependencies. After that, code changes are picked up automatically; re-run with `--build` only when `package.json` or `package-lock.json` changes.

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
3. Select the dedicated revised node (built-in pilot binding) or add and confirm a custom node profile.
4. Create or select an account and share its address from Receive.
5. Prepare a payment, review every field, then sign and submit.

The node cannot recover a forgotten password. Delete requires the password and typed `DELETE`; Reset removes local data without the password and requires typed `RESET`.

## Node profiles

The dedicated profile comes from `GET /api/config` and carries the compiled-in revised pilot network binding. Custom profiles are stored in local settings and selected at runtime.

- Use a full `http://` or `https://` URL; base paths are allowed.
- Credentials, query strings, fragments, encoded separators, and dot segments are rejected.
- Before a custom profile is used for financial reads, the wallet probes `/info` and shows the reported profile, network ID, and Genesis hash for confirmation. A custom profile may be saved unbound when the probe fails or confirmation is deferred, but it stays blocked until **Confirm network** succeeds.
- Editing a bound profile URL requires a fresh probe on the same network. A different network requires a new profile; a shared Genesis with a different network ID is still a mismatch.
- The network label is a user-assigned display label. Revised `/info` reports the node's network identity, and the wallet compares it with the profile binding to catch accidental switches, but a dishonest node can lie about its reported identity. A successful check proves neither honest balances nor synchronization.
- Plain HTTP shows a warning; use HTTPS for any node that is not local.

## Upgrading to the revised Helm network

This release supports revised Helm nodes only. Legacy nodes and their removed quarantine/reindex contract surface as incompatible, and the wallet neither deletes nor reindexes node data.

1. Back up the encrypted vault and snapshot the old `helm-data` node volume. Record old image digests, node key and ledger locations, and any custom profile settings. Keep a browser-profile backup if you need local Activity metadata across a rollback.
2. Stop the old stack and review existing `.env` values; they override Compose defaults. Use the revised defaults or your own reviewed values, with `HELM_NETWORK_PROFILE=helm-revised-pilot-v1` for the bundled pilot and no legacy bootstrap peer.
3. Start the revised stack. It uses the fresh `helm-revised-data` volume at `/var/lib/helm`; do not point it at the legacy volume. A custom `file:<path>` network profile requires its own node storage and a custom wallet connection.
4. Open the wallet, finish the atomic IndexedDB v5 upgrade, and unlock with the same password. Verify primary and derived addresses and confirm the bundled pilot identity or enroll and confirm a custom node. The encrypted vault, accounts, contacts, and local Activity remain; legacy unscoped financial values and history are not treated as current for the revised chain and old history is labeled `Legacy network`.
5. Legacy balances belong to the old chain and are not converted. A fresh revised chain may show zero until funded, while past activity remains locally readable.

For rollback, point the old node binaries and configuration at the preserved `helm-data` volume and use the previous wallet on its prior browser-profile snapshot or a separate browser profile/origin. The older app opens IndexedDB v4 and cannot directly open a migrated v5 database. Keep both node volumes and the revised browser profile when switching back. See [Release and upgrade guide](docs/release.md).

## Security model

Private keys and signing stay in the browser. The vault is encrypted with PBKDF2-SHA-256 (600,000 iterations) and AES-256-GCM. Non-key metadata is intentionally local plaintext. The gateway is stateless and never receives passwords, keys, or signed payloads outside the exact broadcast request.

The revised `/info` response reports a network profile, network ID, Genesis hash, supply, and work, and the wallet compares that reported identity with the selected profile binding. That response is a node assertion: a malicious node can lie about its reported identity, balances, confirmations, settlement work, UTXO spend state, health, fees, and mempool contents, and can observe queried addresses and submitted transactions. The identity check and subsequent node operation are separate requests, so a matching response does not prove chain identity or honest data.

Balance and Spendable Balance are split because a node listing can mark outputs as committed to pending payments; the wallet never selects those outputs or any non-V1 output version, and excludes V0 from reads. Activity contains payments submitted through this browser profile plus wallet-relevant mempool entries; Helm exposes current UTXOs, not complete history.

The gateway can reach private addresses for local and container nodes. Keep the wallet bound to localhost. Non-local exposure requires HTTPS, a reverse proxy, a matching `HELM_PUBLIC_ORIGIN`, an explicit `HELM_ALLOWED_HOSTS`, and access control in front of the wallet. See [Security](docs/security.md).

## Configuration

| Variable | Purpose |
|---|---|
| `WALLET_PORT` | Loopback host port for the wallet |
| `HELM_P2P_PORT` | Published Helm peer-to-peer port |
| `HELM_NETWORK_PROFILE` | Revised node network profile (`helm-revised-pilot-v1` default; custom `file:<path>` requires its own storage and wallet connection) |
| `HELM_NETWORK_NAME` | Node gossip network namespace (default `helm-exp-pilot`) |
| `HELM_BOOTSTRAP_MULTIADDR` | Optional peer bootstrap address; empty by default with no legacy peer default |
| `HELM_MINING_DIFFICULTY` | Optional switch enabling revised mining; actual difficulty comes from the profile and parent mask |
| `HELM_SECRET_KEY` | Optional explicit node key; use the generated volume key by default |
| `HELM_ALLOWED_HOSTS` | Bare Host names accepted by the gateway |
| `HELM_PUBLIC_ORIGIN` | Exact external HTTPS origin behind a reverse proxy |
| `HELM_DEDICATED_NODE_URL` | Internal node URL preconfigured in the wallet |
| `HELM_DEDICATED_NETWORK_LABEL` | User-visible label for that node (default `Helm revised pilot`) |

A generated node key is stored in the `helm-revised-data` volume with mode `0600`. The previous `helm-data` volume is preserved for rollback and is not used as revised storage. `docker compose down -v` deletes the current revised node key and ledger; back up the volume before removing it.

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

`npm run test:differential` builds the pinned revised Helm CLI and Rust fixture helper and checks protocol parity, including fixed-width transaction counts, data-tagged recipients, large integers, and non-V1 read-only hashes. `npm run test:integration` starts the real Compose revised pilot node, verifies revised `/info` identity, bootstraps V1 mining payouts, submits a data-tagged payment, checks pending duplicate handling, canonical status and exact credited work settlement, post-confirmation `422 invalid_transaction`, fresh-versus-mismatched storage behavior, and recreation persistence. Differential and integration tests need network/Rust or Docker access and can take several minutes.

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
