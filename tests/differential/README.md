# Helm differential fixtures

This directory proves the TypeScript protocol and payment modules against the
unmodified pinned Helm binaries. No production code is imported for the oracle
side: the CLI and `helm-core` are compiled from the pinned commit.

## Pinned source

- Repository: `https://github.com/snakedye/helm.git`
- Commit: `05f13abbc6955182d0cea0127dee2a86e77869b2`
- CLI: `helm-cli/src/main.rs` (`send-to`)
- Core: `helm-core/src/transaction.rs` (`sighash`, `Transaction::hash`,
  `Output::to_address`)
- Count encoding: `Transaction::hash` and the Rust fixture helper use fixed
  eight-byte big-endian `u64` input/output counts on every target. The oracle
  reports `hash_count_width_bytes: 8`; no test or cache metadata assumes the
  host pointer width.

The pinned commit has no `--json` flag, so the test parses the CLI's formatted
wallet, transaction, and broadcast sections. The CLI still prints the wallet
address and local transaction hash; signatures are read from the recorded
signed `POST /transactions` body, and sighash is independently recomputed from
the captured outpoints and outputs. The captured body and the Rust oracle's
transaction are also compared losslessly with production wire JSON encoding.

## Files

- `recording-cli.test.ts`: 36 deterministic single/multi-input exact-match
  fixtures plus core-policy differentials: zero change, sufficient prefix, the
  255-input payment cap, arbitrary explicit plans at outpoint index 255,
  data-tagged V1 address and plan parity, full-range `u64` amounts with an
  explicit CLI fee, a V3 read-only transaction hash, and 0/1/2/255 fixed-width
  input/output count vectors. It covers the CLI’s 256-input selection alongside
  the wallet’s 255-input cap and verifies the cache provenance.
- `fixtures.ts`: deterministic secret, recipient, UTXO, amount, and change
  generation. Every multi-input fixture satisfies
  `sum(first n-1) < amount < sum(all n)` with non-zero change, so the CLI and
  wallet must spend every supplied UTXO.
- `stub.ts`: recording HTTP stub. `POST /outputs/search` returns the crafted
  `OutputEntry[]` with exact JSON `u64` amounts; `POST /transactions` records
  the complete signed body and returns HTTP 201 with a 32-byte hash array for
  the CLI decoder. The CLI verifies the response against its locally computed hash.
- `../fixtures/rust-helm/`: policy-free Rust fixture crate linked to the same
  pinned `helm-core`. It reads explicit outpoints, outputs (including nonzero
  versions above V1), secrets, and optional V1 address-derivation probes from
  stdin and emits sighash, signed transaction JSON, signatures, public keys,
  hash, derived V1 outputs, and `hash_count_width_bytes: 8`.

## Cache and network assumptions

By default the test clones the pinned repository and builds both binaries once
in `beforeAll` (15-minute build timeout) under:

```text
${TMPDIR:-/tmp}/helm-wallet-differential/05f13abbc6955182d0cea0127dee2a86e77869b2
${TMPDIR:-/tmp}/helm-wallet-differential/fixture-target/05f13abbc6955182d0cea0127dee2a86e77869b2
```

The build writes provenance to `build-info.json` and the commit-keyed
`build-info-05f13abbc6955182d0cea0127dee2a86e77869b2.json` in the cache root.
Each record contains the source revision, checkout, Cargo/Rust versions, target
architecture, `hashCountWidthBytes: 8`, Node version, repository URL, and
generated timestamp. The fixture project is staged inside the cache and uses a direct path to the pinned `helm-core`, so Cargo can resolve its upstream workspace settings.

Environment overrides:

- `HELM_DIFFERENTIAL_CACHE`: cache root.
- `HELM_SOURCE_DIR`: use an existing clean checkout at the pinned commit
  instead of cloning.
- `HELM_REPO_URL`: alternate clone URL.

A cold run needs Git access to the pinned repository and Cargo access to
crates.io. A warm run only needs the cache. If either network dependency is
unavailable the test fails with the attempted command; it does not substitute
local or fabricated fixtures.

## Verification commands

```bash
npm run test:differential
```

The differential suite builds the pinned revised CLI and Rust fixture helper,
then checks CLI exact-match parity, data-tagged recipients, full-range `u64`
amounts, outpoint index 255, the 255-input policy cap, V3 read-only hashing,
0/1/2/255 fixed-width count vectors, and revised cache provenance.
