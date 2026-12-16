# Helm revision wallet compatibility

- Date — 2026-12-15
- Complexity — Complex
- Target — [Helm `helm-revision` at `05a11642ef1e509bcdb920bfae75e18c26c4f15e`](https://github.com/snakedye/helm/tree/05a11642ef1e509bcdb920bfae75e18c26c4f15e)

## Summary

Move Helm Wallet to the revised node contract so existing wallets can receive, review, sign, send, and track V1 payments on the revised pilot and custom networks. Preserve account keys and address derivation. Bind all live financial data to a node profile and its expected network identity, and expose credited work in transaction details.

## Context and scope

The React, TypeScript, and Vite wallet currently pins Helm at `6d695d0eb96af84a1e0346c31205b029287e8c47`. ADR 0002 made `/info` the authority for connection state and quarantine. Revised nodes require full block storage and a revised profile. They expose the profile name, network ID, Genesis hash, and exact work and supply through `/info`. The legacy structured quarantine response has been removed. A custom profile can share Genesis with the pilot and still have a different network ID. [Wallet ADR 0002](../adr/0002-pin-helm-info-health.md) · [Pinned pilot profile and storage rules](https://github.com/snakedye/helm/blob/05a11642ef1e509bcdb920bfae75e18c26c4f15e/docs/networks/helm-revised-pilot-v1.md)

The scope is revised-node support, compatibility of existing wallet features, and work in transaction details. Legacy connections, cross-chain balance transfer, script spending, multisig, node management, supply dashboards, and a frontend stack migration are outside this release.

## Design

### Architecture and ownership

```mermaid
flowchart LR
    Views["Home · Send · Activity · Settings"] --> Workflows["Wallet workflows"]
    Workflows --> State["IndexedDB · profile binding, cache, local activity"]
    Workflows --> Vault["Browser vault · V1 signing"]
    Workflows --> Client["HelmClient · fixed same-origin routes"]
    Client --> Gateway["Wallet gateway"]
    Gateway --> Node["Selected revised Helm node"]
```

| Component | Changes and dependencies |
| --- | --- |
| Wire contract | `src/lib/helm/{client,schemas,types,json,errors}.ts` decodes revised node info, canonical status and settlement, and read-only mempool transactions. `server/gateway.ts` adds one fixed read route. |
| Connection and profiles | `src/features/settings/{profileStore,connection,NodeSettings,NodeProfileForm,NodeView,ConnectionStatus}.*` and `src/app/providers.tsx` manage and display network bindings. Profile verification uses the strict `HelmClient.getInfo` response. |
| Wallet workflows | `src/lib/workflows/{wallet,fees,sweep-cache,submission,activity,mempool}.ts` and the account, send, and activity hooks thread profile identity through reads, signing, and reconciliation. |
| Protocol primitives | `src/lib/helm/{address,transaction,payment,fingerprint}.ts` keep V1 payments and introduce a network-bound fingerprint. Transaction hashing accepts ordinary output versions for read-only identification. The vault signer still signs only a reviewed V1 plan. |
| Local data and UX | `src/lib/storage/{db,migrations,activity,sync}.ts` preserve vault, accounts, contacts, and local history. Existing connection notices and `src/features/activity/TransactionDetailDialog.tsx` show actionable connection and settlement states. |
| Deployment and oracles | `compose.yaml`, `compose.dev.yaml`, `.env.example`, both Dockerfiles, `tests/differential/helm-source.ts`, and release checks use the same pinned source. Update `AGENTS.md`, README, security, operator, and verification docs with the new contract. |

### Node API

Every browser request goes through the same-origin gateway with `X-Helm-Node-URL`. Preserve route allowlisting, methods, query validation, body limits, Host/origin checks, header stripping, and sanitized errors. The gateway forwards only the following protocol operations. [Pinned API routes and handlers](https://github.com/snakedye/helm/blob/05a11642ef1e509bcdb920bfae75e18c26c4f15e/src/api/mod.rs)

| Wallet path under `/api/helm` | Node operation and result |
| --- | --- |
| `GET /info` | `GET /info`. HTTP 200 with the revised `NodeInfo` below. |
| `GET /addresses/{address}/utxos` | Same suffix. Existing bounded `limit`, `cursor`, and `min_amount` contract. Returns `{ items: WalletOutputEntry[], next_cursor: string \| null }`. Each item carries `id`, `output`, `spent_in_mempool`, and `pending`. |
| `GET /fees` | Same suffix, optional `tx_vsize`. Reuse the fee estimate codec, including its nullable absolute `suggested_fee`. |
| `GET /mempool` | Same suffix. Array of `{ transaction: OrdinaryTransaction, fee: u64 }`. |
| `POST /transactions` | Same suffix. The local V1 signed transaction body, with the existing `inputs` and `outputs` arrays. HTTP 201 returns a 32-element hash byte array. |
| `GET /transactions/{hash}/status` | Same suffix. `{ tx_hash, status, confirmations, block_hash, height, fee, vsize }`. Status remains `pending`, `confirmed`, `orphaned`, or `unknown`. |
| `GET /transactions/{hash}/settlement` | Same suffix. The new `TransactionSettlement` below. An unknown hash returns `404 transaction_not_found`. |

```ts
// Wire shapes. U64 is a JSON integer decoded losslessly.
type U64 = bigint
type Hex32 = string  // 64 lowercase hexadecimal characters
type Decimal = string  // canonical decimal string, with "0" for zero

interface NodeInfoWire {
  status: 'ok'
  syncing: boolean
  tip_hash: Hex32
  tip_height: U64
  profile: string
  network_id: Hex32
  genesis_hash: Hex32
  initial_supply: Decimal
  cumulative_work: Decimal
  tip_solved_difficulty: number  // u16
  tip_announced_difficulty: number  // u16
  locked_supply: Decimal
  outside_pool: Decimal
  historical_available_supply: Decimal
  public_key: Hex32
  peers: string[]
}

interface TransactionSettlementWire {
  tx_hash: Hex32
  canonical: boolean
  block_hash: Hex32 | null
  confirmations: U64
  credited_work: Decimal
  included_height: number | null  // u32
}
```

Use strict exact-key decoders in `schemas.ts` and lossless parsing in `json.ts`. Decode decimal strings to `bigint` using u64 bounds for initial, locked, and outside-pool amounts, u128 for historical issuance, and the upstream 128-digit bound for work. Require canonical decimal spelling and lowercase fixed-width IDs. `getTransactionSettlement(txHash, options?)` must match the requested hash. Canonical settlement carries block hash, height, and at least one confirmation. Noncanonical settlement carries zero confirmations and work, with block/height both present for a known orphan or both null for pending. A canonical result can carry zero credited work at Genesis. Remove `available_supply`, `cummulative_difficulty`, and the legacy 503 success-shaped decoder. [Pinned protocol types](https://github.com/snakedye/helm/blob/05a11642ef1e509bcdb920bfae75e18c26c4f15e/helm-net/src/protocol.rs) · [Work encoding](https://github.com/snakedye/helm/blob/05a11642ef1e509bcdb920bfae75e18c26c4f15e/helm-core/src/work.rs)

### Wallet data and protocol

```ts
interface NetworkBinding {
  networkId: Hex32
  genesisHash: Hex32
}
// NodeProfile adds network?: NetworkBinding. TransactionPlan requires a bound
// NodeProfile. ActivityRecord and CachedBalance add networkId?: Hex32.
// CachedBalance also adds ownedV1Outpoints?: OutputId[] for mempool ownership.
// Field absence identifies a legacy financial record or an unbound profile.
```

- The bundled dedicated profile has a compiled-in expected pilot network ID `1dc7e959721e15baab59554736bcb39341512a958c1256af31647210ee0c0296` and Genesis `a8d58ddd62444c14a036b3a1d33d97b4f7e82f6abb808835905ccbf51aa36afc`. Custom profiles retain the existing ID, URL, display name, and label in `helm.nodeProfiles.v1`. Persist the accepted binding with the profile. Review a fresh `/info` result before saving a binding. A custom profile may be saved without a binding when the probe fails or the user defers; it stays unbound and blocked from financial reads until **Confirm network** succeeds. A URL edit requires a new probe and confirmation. An existing bound profile can change URLs only to an endpoint on the same network. A different network requires a new profile. Probe outside IndexedDB, then read, compare, and update the profiles array in one read-write settings transaction. Compare the persisted target to the edit snapshot and merge into the latest array so concurrent edits to other profiles survive. Publish after commit through existing cross-tab sync.
- Add an IndexedDB v5 compound index `[nodeProfileId, networkId]` on activity. Existing hashes, IDs, statuses, and timestamps stay available as historical records. A missing `networkId` is never inferred from a reused profile ID. In cache and balance epochs, keep `[accountId, nodeProfileId]` as the key. A cache row is usable only when the persisted profile with that `nodeProfileId` exists, its current binding equals the cache row's recorded `networkId`, and its epoch matches. A same-network URL or display edit (and any profile switch) marks rows for that profile stale and bumps its epoch through the existing profile path, so an old row is never shown fresh; a changed binding never reuses the row. Unscoped legacy rows stay out of available balance, spendable balance, optimistic reservation totals, and live incoming detection. A successful refresh replaces the cache entry at the existing key.
- Store revised incoming observations under `helm.incomingActivity.v2` keyed by `networkId|accountId|txHash:outputIndex` with value `{ nodeProfileId, networkId, accountId, accountAddress, txHash, outputIndex, amount, firstSeenAt }`, retaining at most 100 newest observations. Duplicate observations merge only within the same network: keep the earliest `firstSeenAt` and the existing provenance profile. Read existing `helm.incomingActivity.v1` observations unchanged and render them as legacy history labeled `Legacy network`; do not rewrite, copy, or deduplicate them into v2, and never mark them `In balance`/`Spent` because they lack network scope. Suppress change, match pending receipts, and merge duplicate observations only within the same network (keyed by `networkId|txHash` against local sent records and profile caches). Include network and profile in caches for in-flight UTXO, fee, and mempool reads. The wallet reset/delete transaction clears both incoming settings keys along with existing financial stores.
- Keep raw and data-tagged V1 addresses, vault version 1, saved recipient format, and QR payloads byte-identical. A V1 output commitment is BLAKE2s-256 of the public key and its 32-byte data. A spendable output must match both the V1 commitment and data, be confirmed, and have no known mempool spender. Exclude V0 from wallet reads and spending. Decode structurally valid nonzero u8 output versions for ordinary mempool transactions and UTXO listings. At the pinned commit an ordinary transaction can create a version above 3, although the node rejects attempts to spend it. Classify every non-V1 version as unsupported for selection and incoming ownership. A matching V1 recipient makes a mempool transaction relevant. Classify a transaction as an external spend only if it spends a known owned V1 outpoint from the same scope. Record those public outpoints from complete balance sweeps, including those flagged as spent in the mempool, separately from the spendable list. A public key in an arbitrary script input is insufficient evidence of ownership.
- The ordinary transaction hash uses BLAKE2s-256 over a big-endian u64 input count, each input's hash, byte index, witness, public key, a big-endian u64 output count, and each output's version byte, big-endian u64 amount, 32-byte data, and 32-byte commitment. The sighash retains the existing outpoint and output concatenation with no counts, witnesses, keys, or signatures. The wallet emits V1 inputs with empty witnesses and Ed25519 signatures. Replace the host-width `usizeBe` naming and oracle assumptions with fixed-width u64 encoding. Keep the existing 255-input payment selection limit, positive recipient amount, optional fee, and zero-change omission. The wallet exposes a narrower V1 payment policy than revised consensus.
- Bump the canonical plan fingerprint domain to `helm-wallet-plan/v2`. Retain every v1 field (`accountId`, `senderAddress`, `nodeProfile`, `recipient`, `amount`, `fee`, ordered `inputs`, ordered `outputs`, `sighash`); recipient data remains encoded in the recipient output's `data` field, with no separate key. Serialize `nodeProfile` with its existing normalized fields plus required `network: { networkId, genesisHash }`, so the bound profile and network identity are covered by the SHA-256 of RFC 8785 canonical JSON. Update fingerprint fixtures and assertions for the new domain and bound payload. Revised rows are tracked by this fingerprint using the existing per-fingerprint cross-tab lock. Persist only public metadata and the result hash. Keep custody, revision-checked vault mutations, inactivity lock, and the 1 MiB ciphertext limit. [Pinned V1 construction and hash](https://github.com/snakedye/helm/blob/05a11642ef1e509bcdb920bfae75e18c26c4f15e/helm-core/src/transaction.rs) · [Pinned ordinary validation](https://github.com/snakedye/helm/blob/05a11642ef1e509bcdb920bfae75e18c26c4f15e/helm-core/src/validation.rs)

### Data flow and user states

1. **Connect and refresh.** Probe `/info` before using a profile for financial reads. Compare the network ID and Genesis to its binding. Group checks per profile within one read cycle and reuse the result for that cycle's balance pages or due confirmation records. Use the active profile revision and existing balance epoch to discard superseded responses. Network and Genesis changes are typed mismatches. A reported matching identity helps detect accidental network switches. The upstream response is a node assertion and a dishonest node can present the expected values. The browser check and the subsequent node operation are separate requests.
2. **Prepare and send.** Read fresh balances and fees under the bound profile, then show the existing review including the network label. On confirmation, under the fingerprint lock, check the current selected profile and binding against review, fetch uncached `/info` and UTXOs, and recompute the fingerprint. Before signing, compare the persisted profile snapshot and balance epoch again to discard work superseded during the sweep. Abort before signing if any check fails. Sign once, persist `submitting` and invalidate the scoped balance atomically. Capture the reviewed URL and binding at preflight. Immediately before invoking the POST, recheck the saved profile and selected ID, including changes delivered by cross-tab sync. The POST uses the captured URL. If a profile change stops dispatch, persist `rejected` with local reason `profile_changed_before_broadcast` and show “The connection changed before sending.” If that outcome cannot be saved, startup treats the remaining `submitting` record as unknown. Once dispatch begins, reconcile the outcome against the original record even if the visible connection changes. Preserve the existing startup recovery. Recovery changes abandoned `submitting` records to `submission_unknown`. It updates historic rows locally and does not poll or rebroadcast them.
3. **Track and inspect.** Keep the visibility-aware, per-record `/status` poll schedule. Poll only revised records whose saved profile and network still match the checked binding. Pending, confirmed, and orphaned remain distinct. An unknown response keeps the last accepted state. A lower canonical confirmation count or an orphaned result signals reorganization. On opening detail for a revised sent payment or incoming observation, request settlement once for its originating bound profile. Show that response's confirmation count and exact credited work together when canonical. Pending, orphaned, missing, and failed settlement responses leave credited work unavailable and leave lifecycle reconciliation with `/status`. Cancel or disregard an old detail request on dialog close, scope change, or a conflicting status update. No background settlement poll and no confirmation-work threshold.
4. **Present the connection outcome.** Use the existing header refresh affordance, warning status styling, shell, and tokens. Settings → Node shows reported profile, full IDs, work, and difficulty in its technical details. Custom profiles without a binding get a clear `Confirm network` action in Settings. Send surfaces the blocking reason and link to Settings, while retaining the draft for a compatible connection. Show last known balance only if it belongs to the current binding, with its existing stale status. Label historical Activity as `Legacy network`; those details lack live controls. Use existing dialog focus restoration and accessible status text. Verify narrow screens, keyboard operation, both themes, wrapping for long IDs, and no extra refresh controls, following `.ui-craft/brief.md`.

### Errors and retry behavior

| Condition | Behavior |
| --- | --- |
| Offline, unreachable, malformed `/info`, or legacy shape | Keep the last matching balance stale, block review/submit, and show the existing offline, unreachable, or incompatible state. Provide retry through header refresh. |
| Node identity unconfirmed or mismatched | Block financial requests and signing for that profile. Show the expected and reported identity in Settings. On mismatch, reconnect to the expected network or add a separate profile. |
| Checking a profile, or node is syncing | Keep the last matching values visible as stale. “Syncing” is distinct from transport failure. Block review and signing until a fresh, matching, nonsyncing response and complete UTXO sweep succeed. |
| Rate limit, timeout, interrupted pagination | Respect existing `Retry-After` and visibility/backoff rules. Keep the last complete scoped balance. Discard partial sweeps and results from deleted or superseded profiles. |
| Broadcast response | Accept a matching 201 or matching `409 duplicate_transaction`. Definitive rejection codes stay typed, including `409 conflict`, `422 invalid_transaction`, and `400 invalid_request`/`invalid_path`. Remove `node_requires_reindex` from revised handling. Timeouts, unexpected 5xx, malformed success, and mismatched hashes become `submission_unknown`, with no automatic resend. |
| Node cannot start with current storage | Wallet shows unreachable. Operator checks node logs for `storage_profile_mismatch` and follows fresh-volume instructions. No wallet action mutates node storage. |

## Migration and rollback

1. **Prepare.** Back up the encrypted vault and stop the old node before snapshotting its volume. Record old image digests, profile settings, node key and ledger location. The old vault backup protects keys and addresses. A browser-profile backup is needed to retain its separate local Activity metadata across a rollback.
2. **Cut over.** Use a new Compose named volume `helm-revised-data`, mounted at `/var/lib/helm`. Set `HELM_NETWORK_PROFILE=helm-revised-pilot-v1` for the bundled node and use pilot-specific defaults for the gossip name and display label. Start with no default legacy bootstrap peer. Existing `.env` files need an explicit settings review because Compose overrides defaults from them. A different custom `file:<path>` profile needs its own node storage and a custom wallet connection. Both node healthchecks use successful `/info` only. The node API remains private to Compose. Mining remains disabled by default. If enabled, `HELM_MINING_DIFFICULTY` is an enable switch upstream and the profile/parent mask determines actual difficulty.
3. **Resume.** Open the wallet, finish the atomic v5 upgrade, unlock with the same password, and verify primary and derived addresses. Confirm the bundled identity or enroll the custom connection and refresh. Past activity remains locally readable. Legacy balances are tied to the old chain and there is no upstream ledger conversion. A fresh revised chain may show zero until funded.
4. **Roll back.** Point old node binaries at the old volume and old configuration. Use the old wallet on its prior browser profile snapshot or a separate browser profile/origin, restoring the encrypted backup if needed. The older app opens IndexedDB v4, which cannot directly open a migrated v5 database. Keep both node volumes and the revised browser profile for switching back. [Wallet release guide](../release.md) · [Pinned node startup rules](https://github.com/snakedye/helm/blob/05a11642ef1e509bcdb920bfae75e18c26c4f15e/src/main.rs)

## Testing strategy

| Suite | Acceptance cases |
| --- | --- |
| Unit and component, `npm run test` | Decode the pinned pilot info and reject the legacy shape, mismatched and malformed IDs, leading-zero work, and invalid settlement combinations. Round-trip `u64::MAX`, `u128::MAX`, and work beyond 256 bits. Check mixed V1/V3/V4 mempool and UTXO reads, including that a V4 output leaves other rows readable and only eligible V1 UTXOs reach the planner. Verify settlement allowlist and uppercase/query rejection. |
| Workflow and persistence, `npm run test` | Open a v4 fixture with an encrypted vault, derived address, contact, preexisting cache and pending/submitting history. Compare addresses and preserved rows after migration and test legacy isolation and legacy v1 incoming observations. Switch a URL to a different network with identical Genesis and reused outpoints. Check that preparation/signing and polling stop, late reads stay out of current data, and matching profiles resume. Exercise concurrent custom profile adds and edits in two tabs, including edits to different profiles that must both survive. Pause a sweep, signing, and the durable submission write in turn, then change the selected profile. Assert zero POSTs and a locally rejected row when the write had already completed. Change selection after dispatch and assert exactly one POST to the reviewed URL and reconciliation only on the original record. Verify a syncing node blocks review and signing until a fresh matching nonsyncing response succeeds; verify settlement is requested at most once per open detail, cancelled or ignored on close/scope change/conflicting status update, and never polled in the background. Update v1 plan-fingerprint fixtures to the v2 bound payload. Cover preflight and storage failure, and unknown recovery with zero rebroadcasts. |
| Protocol differential, `npm run test:differential` | Rebuild the pinned Rust fixture and CLI per `tests/differential/README.md`. Compare ordinary V1 address, sighash, signature, wire JSON, and hash against upstream, including data-tagged recipients, large integers and a boundary outpoint index of 255. Keep the CLI parity cases for shared selection policy. Use the Rust oracle for non-CLI plans, fixed-width count vectors, and metadata for a V3 read-only hash. Key build caches and provenance to the revised commit. |
| Browser, `npm run test:e2e` | Replace the quarantine scenario with a legacy/unbound/mismatch flow. Test profile confirmation on desktop and mobile, stale refresh without hiding scoped balances, receive with an existing vault, one reviewed send, and work in details through a status reorg. Confirm no historic row is polled through the updated URL. Cover keyboard focus, axe, and responsive behavior with the existing five projects. |
| Real node and containers, `npm run test:integration` and `npm run test:docker` | Assert pilot identity and verify V1 funding and payment against the pinned node. Match upstream's test-only lazy-miner bootstrap with two distinct zero-value V1 self-sends, no inputs, and relay fee floor zero. Wait for each, expect at least `2 × 17,474` base units of V1 miner payouts, then submit a `10,000` payment to a data-tagged address. Verify pending duplicate handling, canonical status and credited work, post-confirmation rejection, recipient ownership, and persistence across container recreation. Compare fresh pilot deployment against mismatch on an isolated legacy fixture or a differently bound revised test volume. Assert that legacy data is preserved and only P2P and loopback wallet ports are published. |
| Release | Run `npm run lint`, `npm run typecheck`, `npm run build`, `npm run test:secrets`, `npm audit --audit-level=low`, the full suites above, and manual upgrade/rollback from `docs/release.md`. Update the pin assertions for current runtime and oracle files while keeping historical ADRs and release notes accurate. |

## Open questions

None. The compatibility target comes from the request; on 2026-12-15 the user confirmed revised-only support, compiled-in pilot binding with confirmed custom profiles, and credited work in transaction details only.

## Decision log

The compatibility target comes from the request. The support range, enrollment defaults, and detail scope were explicitly confirmed on 2026-12-15.

| Decision | Options | Choice and rationale |
| --- | --- | --- |
| Support target | Revised only or dual protocol | Revised only. Different storage, health, and identity contracts make a legacy adapter a separate feature. |
| Network enrollment | Confirm every connection or pin the bundled pilot | Pin the published pilot identity and require confirmation for custom nodes. This keeps built-in setup direct while making custom bindings explicit. |
| Activity scope | Counts only, work in details, or broader network metrics | Preserve counts and add exact credited work to the transaction dialog. The existing Activity feed and poll budget cover everyday use. |
| Legacy browser data | Carry onto the revised network, discard, or keep as history | Keep history and cryptographic account material. Require network provenance for values used in live workflows. |
| Node migration | Reuse the legacy volume or start a fresh volume | Start fresh and preserve the old volume for rollback. The revised node rejects legacy storage. |
