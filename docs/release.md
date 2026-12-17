# Release and upgrade guide

## Release gates

Do not publish a production release until all of the following are true:

1. `npm ci` completes from the committed lockfile.
2. `npm run test`, `npm run test:e2e`, `npm run test:differential`, `npm run test:docker`, and `npm run test:integration` pass.
3. `npm run lint`, `npm run typecheck`, `npm run build`, `npm run test:secrets`, and `npm audit` pass.
4. Playwright passes on Chromium, Firefox, WebKit, mobile Chrome, and mobile Safari, or documented manual checks cover any unavailable host.
5. Manual release checks cover current stable Chromium, Firefox, Safari, and Edge on available desktop/mobile devices.
6. Node recreation preserves the Helm 0.3 identity, node key, block file, index, and a funded V1 UTXO.
7. The Helm 0.3 cutover has been walked through with the encrypted vault and browser-profile backup retained.
8. The historical credential found in Git history has been rotated or revoked. Record the operator's confirmation.
9. No Git history rewrite is performed unless separately approved. A normal release does not rewrite history.
10. `git ls-files --error-unmatch .env` fails, `git check-ignore .env` succeeds, and the local `.env` checksum is unchanged from the operator's file.

## Versioning

Use semantic versions and annotated tags:

```bash
git tag -a v0.1.0 -m "Helm Wallet 0.1.0"
git push origin v0.1.0
```

The optional GHCR workflow publishes versioned frontend and node images. Pinning by digest is safer than pinning by tag.

## Publishing images

The `Publish images` workflow runs on `v*` tags or explicit manual dispatch. It publishes `linux/amd64` images with version and commit tags, provenance, and SBOM data. It does not publish on branches, pull requests, or every commit, and it does not add a `latest` tag.

To publish manually, run the workflow with a version such as `v0.1.0`. To publish a tagged release:

```bash
git tag -a v0.1.0 -m "Helm Wallet 0.1.0"
git push origin v0.1.0
```

The workflow requires `contents: read` and `packages: write` and logs in with `GITHUB_TOKEN`. Review the published digests before pinning a deployment.

## Images

- Frontend/gateway: `ghcr.io/<owner>/helm-wallet-frontend`
- Dedicated revised node: `ghcr.io/<owner>/helm-wallet-node`

Each image receives a version tag and a commit tag. Multi-architecture publishing is not assumed; use the platform the node image actually builds for.

For a reproducible deployment, replace `build:` in a Compose override with the published image digest:

```yaml
services:
  wallet:
    image: ghcr.io/<owner>/helm-wallet-frontend@sha256:<digest>
  helm-node:
    image: ghcr.io/<owner>/helm-wallet-node@sha256:<digest>
```

## Upgrade

This release upgrades the bundled node to Helm 0.3. It uses a new network ID, Genesis, and node volume.

1. Back up the encrypted vault and stop the previous stack. Keep a browser-profile backup for local Activity metadata.
2. Review any existing `.env` file because its values override Compose defaults. Helm 0.3 replaces `HELM_NETWORK_NAME` with optional `HELM_GOSSIP_NAMESPACE`, and `HELM_MINING_DIFFICULTY` with `HELM_MINING_ENABLED` (default `false`). The release uses a compiled-in consensus network. The wallet uses the same gossip namespace for the dedicated network label and displays `Helm 0.3` when it is empty. Review the bootstrap peer.
3. Pull or rebuild both images and start the stack with fresh `helm-v03-data` at `/var/lib/helm`. Helm 0.3 rejects incompatible storage with `storage_profile_mismatch`. Confirm the node answers `/info` and the wallet responds to `/healthz`.
4. Open the wallet, complete the atomic IndexedDB v5 upgrade, and unlock with the same password. Verify primary and derived addresses, then confirm the bundled Helm 0.3 identity (network ID and Genesis hash) or enroll and confirm a custom profile. The vault, accounts, contacts, and local Activity remain; legacy unscoped financial values and history are not current for the revised network and old history is labeled `Legacy network`. Legacy balances are not converted, so a fresh revised chain may show zero until funded.
5. Submit a small V1 payment only after the connection and review are verified. After confirmation, transaction details should report canonical confirmations with exact credited work.

Vault schema changes must remain backward-compatible or include a tested migration. Restore is allowed only into empty local storage.

## Rollback

1. Stop the revised stack. Keep the `helm-v03-data` volume and the current browser profile so you can switch back later.
2. To return to an earlier network, use its original node binary, configuration, and a separate backup of its storage.
3. Use the previous wallet version on its prior browser-profile snapshot or a separate browser profile/origin. The older app opens IndexedDB v4 and cannot directly open a migrated v5 database; restore the encrypted backup taken before the upgrade if needed.
4. Confirm the old node identity and tip height, then unlock the wallet and verify addresses.

Keep a backup of the Helm 0.3 volume if you need to resume its ledger later.

## Manual browser checks

Automated Playwright projects cover Chromium, Firefox, WebKit, mobile Chrome, and mobile Safari, including QR decoding and axe scans. On available desktop/mobile devices, manually verify current stable Safari and Edge:

- legacy `/info` is reported incompatible, an unbound custom profile requires confirmation, and a network mismatch shows expected and reported identity;
- a syncing node blocks review and sending while matching stale values remain visible;
- create, lock, reload, and unlock a vault, preserving existing accounts and addresses after the v5 upgrade;
- receive and scan the QR, comparing the raw address;
- prepare, review, submit, and confirm a small V1 payment;
- open transaction details and verify canonical confirmations pair with exact credited work, with no background settlement polling;
- verify legacy Activity is labeled `Legacy network` and has no live controls;
- download a backup, delete, restore, and verify the address;
- keyboard navigation, visible focus, and 200% zoom without horizontal overflow.

Record the device, browser version, and result in the release notes. This manual step supplements, and does not replace, the automated matrix.

## Credential revocation

A credential was previously present in tracked Git history. The operator must rotate/revoke it at the issuing service before release. Do not assume that untracking `.env` or adding `.gitignore` removes the historical exposure.

No history rewrite is part of normal release work. If a rewrite is ever desired, treat it as a separate, explicitly approved operation with a fresh clone, coordinated force-push, and credential rotation.

## Post-release verification

- The published image digests match the build provenance.
- The wallet is reachable only through the intended host and HTTPS configuration.
- `HELM_ALLOWED_HOSTS` and `HELM_PUBLIC_ORIGIN` match the public origin.
- The node API is not published on the host; only the loopback wallet port and declared P2P port are published.
- Revised `/info` reports the gossip namespace, network ID, and Genesis hash, and node health depends on successful `/info` only.
- Helm 0.3 data lives in `helm-v03-data`.
- No analytics, telemetry, third-party asset requests, or unexpected hosts appear in the browser network panel.
- A signed V1 payment receives HTTP 201, later shows a reported confirmation, and its details show exact credited work when canonical.
- Activity remains local and does not claim complete chain history.
