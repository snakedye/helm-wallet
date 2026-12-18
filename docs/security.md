# Security and privacy

## Custody boundary

Private keys are generated, encrypted, decrypted, used for signing, and erased inside the browser tab.

- The node receives public addresses, current-UTXO queries, and one signed transaction when the user submits.
- The node never receives the vault password, decrypted private keys, or the encrypted vault envelope.
- The gateway is stateless. It forwards a fixed Helm route to the selected node and never stores wallet data.
- No server-side account, signing endpoint, or custodial recovery path exists.

## Vault protection

- Password-based key derivation: PBKDF2-HMAC-SHA-256, 600,000 iterations, random 128-bit salt.
- Encryption: AES-256-GCM with a random 96-bit initialization vector.
- Minimum password length: 12 characters.
- Envelope import bounds: exact version-1 parameters, a 16-byte salt, a 12-byte IV, and at most 1 MiB of ciphertext.
- The encrypted envelope is stored separately from public account metadata.
- Wrong passwords and tampered ciphertext fail authentication; no partial accounts are imported.
- The vault starts locked in every new tab/session and locks after fifteen minutes without user activity.
- The derived AES key is held in memory for the unlocked session so account edits do not repeat the 600,000-round derivation on every write. It is dropped when the session clears (manual lock, inactivity lock, cross-tab lock, storage conflict, or delete). WebCrypto `CryptoKey` objects cannot be zeroized, so releasing the only reference is the strongest guarantee available.
- Each commit still generates a fresh random 96-bit IV. The PBKDF2 salt is fixed for the lifetime of a vault, so one derivation stays valid across commits; a newly created vault still gets a fresh random salt.
- Locking clears decrypted references, zeroizes copied key arrays where practical, and cancels signing controllers. JavaScript runtimes cannot guarantee complete memory zeroization.

Generated account secrets are cleared from UI state after storage. The raw-secret reveal dialog requires the vault password, displays an explicit warning, and clears the secret when closed.

## Local data

Stored locally in IndexedDB:

- the encrypted vault;
- public account names, public keys, and addresses;
- locally submitted activity, scoped to its network when known;
- cached node balances/UTXOs, scoped to a node profile and network;
- node profiles with expected network bindings, and UI preferences.

Public metadata, activity, cache, and preferences are intentionally plaintext. They contain no private keys, passwords, or vault ciphertext outside the vault store. Browser storage is origin-scoped; clearing site data removes the wallet. The atomic IndexedDB v5 upgrade preserves the vault, accounts, contacts, and existing local history; legacy unscoped records remain readable as `Legacy network` history and never contribute to live balances, spendable totals, pending receipt matching, polling, or settlement details.

## Node trust

Revised `/info` reports the gossip namespace, network ID, Genesis hash,
sync state, supply fields, and exact cumulative work. The wallet compares the
reported network ID and Genesis hash with the selected profile binding to catch
accidental network switches. That report is still a node assertion: Helm exposes
no cryptographic network identity proof, and a dishonest node can present the
expected identity. Therefore:

- display labels are configured for presentation, and profile bindings compare the network
  identity the operator chose to trust;
- `/info` proves only what the responding node reports; it does not prove chain
  identity, synchronization, or honest data;
- the browser identity check and the subsequent node operation are separate
  requests;
- a malicious node can lie about its reported identity, balances, UTXOs,
  confirmations, settlement credited work, health, fees, and mempool contents;
- a node operator can observe queried addresses, transaction hashes, and
  submitted transactions.

Balance and Spendable Balance are separate. The wallet treats the node listing as
current UTXOs, never as complete history, and never selects outputs marked
spent-in-mempool or any non-V1 output version. The UI states these limits rather
than implying that browser signing makes node data trustworthy.

## Balance and output versions

- Spendable = confirmed V1 outputs not spent in the mempool and matching the V1
  commitment and data. It is the only amount used for selection, Max, and
  validation.
- Balance = Spendable + mempool-spent + unsupported outputs.
- Output Version 0 is excluded from wallet reads and spending. Every non-V1
  version is unsupported: listings and mempool decoding accept structurally valid
  nonzero versions so other rows stay readable, but non-V1 outputs are never
  selected for spending or treated as owned incoming outputs.
- Mempool relevance requires a matching V1 recipient or a known owned V1 outpoint
  in the same network scope. A public key in an arbitrary script input is not
  ownership evidence.
- Cache rows and legacy records without matching network scope are withheld from
  live reads until a fresh refresh succeeds.

The revised node has no quarantine or manual reindex state. If revised storage
does not match the compiled-in network, the node fails startup with
`storage_profile_mismatch`. An unclean index may undergo redb recovery before
the node can check its identity. The wallet shows the node as unreachable.
Start Helm 0.3 with fresh storage.

## Submission safety

- The signed payload is held in memory only and is never persisted.
- A `submitting` record is committed under a fingerprint-scoped cross-tab Web Lock before the single broadcast.
- Before forwarding the signed transaction, the gateway checks the selected node's current peer list. No connected peers or a failed peer check produces a definitive rejection with no upstream transaction POST. The peer check cannot prove that a peer receives the transaction.
- A matching 201, or a matching `409 duplicate_transaction` while pending, is accepted.
- `409 conflict`, `422 invalid_transaction`, and `400 invalid_request`/`invalid_path` are definitive rejections with a persisted reason.
- A profile or binding change detected before dispatch produces a local `rejected` outcome with zero broadcasts. Once dispatch begins, the outcome reconciles against the original record.
- Timeouts, transport failures, rate limits, `503 node_busy`/other 5xx, malformed success bodies, and mismatched hashes become `submission_unknown`.
- No ambiguous payload is retried automatically. A rejected payment may be prepared again explicitly.
- Startup converts abandoned `submitting` records to `submission_unknown` under the same lock discipline and never polls or rebroadcasts them.

## Locking and cross-tab state

- The inactivity clock resets only for user pointer/keyboard activity and successful user-initiated vault actions.
- Polling, timers, and synchronization messages do not count as activity.
- Activity timestamps, lock events, account changes, and deletion propagate through `BroadcastChannel`.
- A system wake is treated as a reason to lock immediately.
- Vault deletion locks every tab and clears decrypted references.

## Gateway exposure

The gateway accepts only the fixed Helm routes used by the wallet, including on-demand transaction settlement requests. It validates Host and origin, rejects cross-site fetch metadata, strips upstream headers, disables redirects, bounds request/response sizes, and returns sanitized errors.

The gateway can reach private and loopback targets because local and Docker nodes require it. This makes deployment placement important:

- Bind the wallet to `127.0.0.1` by default.
- Do not publish the node API on the host.
- For remote access, terminate HTTPS at a reverse proxy, set `HELM_PUBLIC_ORIGIN`, list the public host in `HELM_ALLOWED_HOSTS`, and add authentication/access control.
- Treat anyone who can reach the wallet as someone who can attempt password guesses.

## Privacy

The application includes no analytics, telemetry, advertising, price feeds, third-party fonts, or CDN assets. Content Security Policy permits only same-origin scripts, styles, images, and connections.

The gateway and wallet do not send data to any host other than the selected Helm node through the same-origin gateway. Transaction settlement is requested only when the user opens details for a revised transaction and uses its originating bound profile; it is not polled in the background.

## Environment and credentials

`.env` is untracked and ignored while remaining available locally. Existing `.env` values override Compose defaults, so review old files before switching to revised storage. Secret scanning runs in CI. The revised node key and ledger live in the new `helm-v03-data` volume.

A credential was previously present in tracked Git history. It must be rotated/revoked by the operator before a production release. No Git history rewrite is performed as part of normal implementation or release. See [Release](release.md).
