# Glossary

- **Helm** — the revised node and protocol this wallet talks to. The wallet
  supports revised Helm nodes only and pins commit
  `05a11642ef1e509bcdb920bfae75e18c26c4f15e`.
- **Revised network profile** — consensus parameters selected by
  `HELM_NETWORK_PROFILE`. `helm-revised-pilot-v1` is the published default;
  `file:<path>` selects a custom profile that needs its own node storage and
  wallet connection. Legacy profile selection is rejected.
- **Network ID / Genesis hash** — identity values for a revised network profile
  reported by `/info`. The wallet compares node-reported values with a profile's
  expected binding to catch mismatches, but the report is a node assertion and a
  dishonest node can lie about it.
- **ɛ (helm)** — the display unit. `1 ɛ = 1 helm = 1,000,000 micro-helm`.
- **micro-helm (µɛ)** — the node's integer unit. Whole numbers only.
- **Wallet gateway** — the same-origin `/api/helm` server that forwards a fixed
  route table to the selected node.
- **Node profile** — a user-named node URL, optional display label, and expected
  network binding (network ID and Genesis hash) once confirmed. The display label
  is user-assigned; unbound custom profiles stay blocked from financial reads
  until their network is confirmed.
- **Vault** — the password-encrypted local store of keys and metadata.
- **Address commitment / data** — an address is a 32-byte commitment; data is an
  optional 32-byte tag. Ownership requires both to match.
- **UTXO** — an unspent output the node currently reports. The node has no
  complete history API.
- **Spendable Balance** — confirmed V1 outputs not spent in the mempool and
  matching the V1 commitment and data. The only amount used for coin selection,
  Max, and amount validation.
- **Balance** — Spendable + Mempool-Spent + Unsupported.
- **Mempool-Spent** — a V1 output already committed to a pending payment.
- **Unsupported output** — every non-V1 output version (V2 and above) that the
  wallet can list but cannot spend or treat as owned incoming funds. Output
  Version 0 is excluded from wallet reads and spending.
- **Legacy network** — locally preserved historical activity or incoming
  observation without network provenance. Readable as history without live
  balance, pending, polling, or settlement controls.
- **Pending** — accepted by the node but not confirmed.
- **Confirmed** — included in the canonical chain.
- **Orphaned** — was in a block, no longer on the canonical chain. First-class
  warning state; do not resend blindly.
- **Settlement / credited work** — the revised settlement response for a
  transaction. Canonical settlement reports confirmations with exact credited
  work from the containing block through the tip (zero at Genesis). Transaction
  details request it once on open; it is not polled in the background.
- **Outcome unknown** — the broadcast may or may not have reached the node.
  Never auto-retried.
- **Rejected** — the node definitively refused the broadcast, or the wallet
  stopped dispatch because the connection changed. The persisted reason is shown
  in Activity.
- **Storage profile mismatch** — revised node startup failure
  (`storage_profile_mismatch`) when legacy storage or storage for another profile
  or schema is opened. Existing data is left unchanged; use fresh revised
  storage. There is no legacy quarantine or reindex flow.
- **Syncing** — the node reports it is below the chain tip. Distinct from a
  transport failure; blocks review and signing while matching stale values remain
  visible.
- **Differential oracle** — the pinned revised Rust Helm CLI and fixture binary
  used to prove the TypeScript protocol matches upstream.
