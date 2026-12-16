# Agent instructions

## Required workflow

- Every UI/UX task MUST use the `ui-craft` skill. Load it before designing or changing UI code and follow its discovery and validation workflow.
- Run the checks relevant to the change. Do not skip failing tests or add lint/type suppressions to force a pass.

## Setup and verification

Node.js 22.18 or newer is required.

```bash
npm ci
test -f .env || cp .env.example .env
```

The second command preserves an existing `.env`. Keep that file ignored and untracked.

| Check | Command |
| --- | --- |
| Unit and component tests | `npm run test` |
| Lint | `npm run lint` |
| Strict typecheck | `npm run typecheck` |
| Production build | `npm run build` |
| Browser end-to-end tests | `npm run test:e2e` |
| Protocol differential oracle | `npm run test:differential` |
| Funded real-node integration | `npm run test:integration` |
| Docker and Compose checks | `npm run test:docker` |
| Environment and secret checks | `npm run test:secrets` |
| Dependency audit used by CI | `npm audit --audit-level=low` |

Focused checks:

```bash
npm run test -- tests/helm/payment.test.ts
npm run test -- tests/workflows/submission.test.ts -t "signs once"
npm run test:e2e -- --project=chromium tests/e2e/send.spec.ts
```

For local development, run `npm run dev:server` and `npm run dev` in separate terminals. Vite proxies `/api` to `127.0.0.1:8080`. For the production server, run `npm run build`, then `npm start`.

## Test prerequisites and scope

- The default Vitest suite excludes `tests/differential/`, `tests/integration/`, `tests/docker/`, and `tests/e2e/`. Use their dedicated commands above.
- `npm run test:e2e` builds the frontend and starts the production gateway plus the deterministic `tests/e2e/stub-node.ts` node. Install browsers once with `npx playwright install --with-deps chromium firefox webkit`. The full run covers five desktop and mobile projects.
- `npm run test:differential` requires Rust/Cargo and an x86_64 target. A cold cache also needs Git and network access. Read `tests/differential/README.md` before changing protocol fixtures or oracle provenance, and use it for cache locations and environment overrides.
- `npm run test:integration` and `npm run test:docker` require Docker. Integration builds and mines a real Compose node, so expect several minutes and run only one funded-node integration at a time.
- Release gates require every verification suite, the full browser matrix, and manual checks. Use `docs/release.md` before releasing or upgrading.

## Architecture

- `src/main.tsx` enters `src/app/App.tsx`. `src/app/providers.tsx` composes runtime configuration, repositories, `VaultService`, `HelmClient`, submission recovery, and activity polling.
- `src/app/` owns the shell, routing, theme, and shared accessible UI. `src/features/` owns vault, accounts, send, receive, activity, and settings views.
- `src/lib/helm/` owns strict wire codecs, Ed25519 transactions, payment planning, fingerprints, node profiles, and `HelmClient`.
- `src/lib/vault/` owns encrypted envelopes, account operations, recovery, inactivity locking, and one-shot signing.
- `src/lib/storage/` owns the versioned IndexedDB schema, repositories, and cross-tab synchronization.
- `src/lib/workflows/` owns cache refresh, payment preparation, persisted submission, mempool activity, and confirmation polling.
- `server/index.ts` is the production static server and same-origin gateway. `server/gateway.ts` defines the fixed `/api/helm` routes.

The UI uses `HelmClient`, the vault service, and workflow modules with runtime node profiles. `HelmClient` calls only same-origin `/api/helm` routes and passes the selected node URL in `X-Helm-Node-URL`. Add node operations through `HelmClient` and the fixed `server/gateway.ts` route table together. Keep browser code off direct node connections and build-time node configuration; the gateway accepts no arbitrary proxy routes.

## Protocol and security invariants

- Keep passwords, private keys, and signing in the browser. Never send passwords or private keys to the gateway or node. Send signatures only inside the exact signed transaction broadcast, and never persist signed payloads or key material in activity records or logs.
- Use `bigint` for Helm amounts. Amount-bearing JSON must use `src/lib/helm/json.ts`; native JSON numbers cannot safely represent every Helm `u64` value.
- Validate user-provided hex with the strict helpers in `src/lib/helm/hex.ts` before protocol use. Wire hex is canonical, even-length, lowercase, and unprefixed.
- Preserve atomic, revision-checked vault writes and the 1 MiB ciphertext limit enforced by `src/lib/vault/crypto.ts`.
- `src/lib/workflows/submission.ts` must persist `submitting` before exactly one broadcast. Persist ambiguous outcomes as `submission_unknown`; never auto-retry them or rebroadcast abandoned submissions during recovery.
- Use typed errors and type guards from the owning module. Do not branch on error message strings.
- Current-UTXO search is the only supported balance source. Helm has no complete history API, so activity must not claim complete chain history.
- Wallet reads and spending are V1-only. Decode structurally valid nonzero output versions for listings and mempool reads, exclude V0, and classify every non-V1 version as unsupported; never select non-V1 outputs or infer ownership from public-key matches alone.
- Revised Helm `/info` reports the network profile, network ID, and Genesis hash. Node profiles bind the expected network ID and Genesis; a dishonest node can lie about its reported identity, and node display labels are user-assigned.
- Legacy unscoped financial records remain local history only. Never infer network scope from a reused profile ID or use legacy records for live balances, pending receipt matching, or polling.
- Credited work belongs to on-demand transaction detail settlement lookups tied to the originating bound profile. Show confirmations and exact credited work together only for canonical settlement responses; do not poll settlement in the background.

## Pins and deployment

- Deployment images pin Helm commit `05a11642ef1e509bcdb920bfae75e18c26c4f15e` in `compose.yaml` and `docker/`.
- The differential CLI and Rust fixture oracle pin `05a11642ef1e509bcdb920bfae75e18c26c4f15e` in `tests/differential/helm-source.ts`. These tools are test oracles, not runtime dependencies. Keep each pin synchronized with its owning tests and documentation when changing it.
- Compose defaults use `HELM_NETWORK_PROFILE=helm-revised-pilot-v1`, `HELM_NETWORK_NAME=helm-exp-pilot`, `HELM_DEDICATED_NETWORK_LABEL=Helm revised pilot`, and no default bootstrap peer. Existing `.env` values override these defaults, so review old files during cutover. Revised nodes reject legacy storage with `storage_profile_mismatch`; there is no legacy quarantine/reindex flow.
- Behind a reverse proxy, preserve `HELM_ALLOWED_HOSTS` and the exact external `HELM_PUBLIC_ORIGIN`. Non-local exposure also requires HTTPS and access control; keep the node API off host-published ports.
- Never commit `.env` or generated node keys. The Compose `helm-revised-data` volume contains the current node key and ledger, so `docker compose down -v` destroys both. Preserve the previous `helm-data` volume untouched for rollback instead of reusing it as revised storage.

## References

- Use `README.md` for setup, deployment, security behavior, and the full verification commands.
- Use `docs/security.md` when changing trust boundaries, vault handling, submission, or gateway behavior.
- Use `docs/user-guide.md` and `docs/troubleshooting.md` when changing shipped behavior or operator-facing recovery.
- Use `docs/plans/2026-12-01-helm-wallet-rebuild-design.md` for approved protocol invariants and design decisions.
