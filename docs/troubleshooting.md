# Troubleshooting

## The wallet says storage cannot be opened

The browser must allow IndexedDB for the wallet origin. Private windows, storage policies, or a full disk can block it.

- Confirm the origin is correct.
- Allow site data/IndexedDB.
- Free browser storage space.
- Reload the page.

Do not delete site data until you have an encrypted backup if the wallet contains funds.

## The password is rejected

- Confirm caps lock and keyboard layout.
- A wrong password and a damaged vault produce the same generic failure by design.
- Try another tab only if you recently changed the vault there.
- If the password is truly lost, use **Reset local wallet** and restore an encrypted backup. There is no password recovery.

## The wallet locked unexpectedly

The vault locks after fifteen minutes without user activity, after a manual lock, after another tab locks it, or after wake from sleep. Unlock again. Polling and timers do not extend the session.

## Node connection is unreachable

- Confirm the node is running.
- Check the profile URL and base path.
- Confirm the wallet gateway can reach the node address.
- For Docker, the dedicated URL is internal to the Compose network.
- Check the browser network panel for `/api/helm/*` failures.

The gateway intentionally allows private/loopback targets; an unreachable private address is usually a deployment or node problem, not a browser CORS problem.

## Node connection is incompatible

The node answered but did not return the exact revised `/info` fields, or returned an error status. Confirm the node is built from the pinned revised Helm commit and that the URL points at the Helm API, not a proxy error page. Legacy nodes using older `/info` fields or the removed quarantine response shape are reported as incompatible, never as a zero balance.

## The revised node will not start after upgrade

A revised node requires fresh or matching revised storage. Legacy v1 storage, storage for another network profile, or an unsupported schema fails startup with `storage_profile_mismatch`. An unclean index may undergo redb recovery before the identity check. The wallet cannot repair node storage and shows the node as unreachable. There is no legacy quarantine or reindex flow; do not delete `index.db` to attempt a reindex.

1. Stop the old stack and back up the encrypted wallet vault. Review any existing `.env` values because they override Compose defaults, including the gossip namespace, bootstrap peer, and mining setting.
2. Use a fresh volume when moving from an earlier chain.
3. Start the revised stack with the fresh `helm-v03-data` volume mounted at `/var/lib/helm`.
4. Check the node logs for `storage_profile_mismatch` and confirm a successful `/info` response.
5. Unlock the wallet, verify the accounts and addresses, and confirm the Helm 0.3 identity or enroll the custom node. Legacy balances belong to the old chain and are not carried over; old local history is labeled `Legacy network`.

`docker compose down -v` destroys the whole `helm-v03-data` volume, including the current node key and ledger. It is not a storage reset or reindex procedure. See the [release guide](release.md).

## The wallet reports unbound or network mismatch

- **Unbound** means a custom node profile has no confirmed network binding. Open **Settings → Node profiles**, review a fresh `/info` result, and select **Confirm network**.
- **Mismatch** means the reported network ID or Genesis hash differs from the profile binding. Reconnect to the expected network or add a separate profile. Editing a bound profile URL requires a fresh probe on the same network; a different network needs a new profile.
- **Syncing** is distinct from a transport failure. Wait for a fresh, matching, nonsyncing response; review and signing remain blocked until then.
- The binding check detects accidental switches, but the identity comes from the node and a dishonest node can lie about it.

## Plain HTTP warning

HTTP is unencrypted. It is acceptable only for a loopback/private test node on a trusted machine. Use HTTPS for any remote node.

## Payment preparation is disabled

Preparation is blocked when:

- the browser is offline;
- the selected node is unreachable, incompatible, checking, syncing, unbound, or mismatched with its profile binding;
- cached node data is stale after a failed refresh or lacks matching network scope;
- no account or node profile is selected.

Use the refresh button in the header with a matching bound profile, then prepare again.

## “The available UTXOs changed”

Another transaction changed the account's UTXO set between review and signing. The wallet invalidated the plan. Select **Change payment**, review the new amount/change/input set, and sign again.

## “The connection changed before sending.”

A profile, binding, or selected-profile change reached the wallet after signing but before the broadcast request. The wallet persisted a local **Rejected** outcome with reason `profile_changed_before_broadcast` and sent nothing. Reconnect to the intended profile, review again, and submit explicitly if needed.

## “Your Helm node has no connected peers.”

The wallet stopped the send before posting the transaction to the node. Activity records the attempt as **Rejected**. Once the node reconnects to a peer, you can review the payment and send it again. If a previously accepted payment is still **Pending**, use **Refresh activity** to discard it when the original node reports it is absent from both the mempool and the chain.

## Submission outcome is unknown

The node did not return a definitive HTTP 201 with the matching local hash. The wallet never retries that signed payload automatically.

- Open **Activity** and wait for confirmation reporting.
- Do not create a duplicate payment merely because the first request timed out.
- If the transaction never appears or confirms, prepare a new payment explicitly.

## Duplicate submission blocked

A record with the same plan fingerprint is already `submitting`, `submitted`, `confirmed`, or `submission_unknown`. Open Activity. This is intentional cross-tab/duplicate protection.

## Confirmations show zero

Zero confirmations alone gives no indication of whether a payment is in the mempool. **Refresh activity** checks transaction status to distinguish pending payments from missing ones.

## Confirmation count decreased

A decreased count remains visible and shows a chain-reorganization warning. The wallet does not assert that a reorganization definitely occurred.

## An old payment still shows the previous status

Settled payments are checked on a slower schedule than recent ones: every 10 seconds while a payment is still pending, then about once a minute, every 3 minutes, every 10, and every 15 minutes for older history. A reorganization affecting an old payment can therefore take up to about 15 minutes to appear.

- Use the header refresh button to check immediately.
- If the node cannot be reached, the status is left unchanged rather than guessed.

## Old activity is labeled Legacy network

Records and incoming observations created before network scoping lack network provenance. They remain readable as local history labeled **Legacy network**, but they are not counted in live balances or pending receipts, have no live settlement controls, and are not polled through later profile URLs. Refresh under a matching bound profile to view current activity and balances.

## Credited work is unavailable in transaction details

For a revised transaction, opening details requests settlement once from its originating bound profile. Credited work is paired with confirmations only when the node returns a canonical settlement response. Pending or orphaned transactions, an unknown hash, a network/scope change, or a failed request leave credited work unavailable. Settlement is requested on demand, not polled in the background; lifecycle status continues to come from the status route.

## The balance says “Not updated yet” or looks amber

“Not updated yet” means no successful read exists in this browser session; it is not a zero balance.

The update time turns amber only after roughly twenty minutes without a successful read. That threshold is deliberately longer than the slowest automatic check, so an idle wallet does not report itself as stale between checks. Use the header refresh button, or check **Node** for connection problems.

## QR code will not scan

- Verify the address text instead; it is the authoritative value.
- Increase screen brightness and distance.
- Use another scanner.
- The QR encodes exactly the displayed raw payload: 64 characters for the primary address, or 128 characters (data plus address) for a derived address, with no prefix.

## Copy failed

The Clipboard API may be unavailable outside a secure context. Select the address text manually and copy it, or use HTTPS/localhost.

## Docker wallet is unreachable

- Check `WALLET_PORT` and open `http://127.0.0.1:<port>`.
- On Windows, confirm Docker Desktop is set to Linux containers and that the checkout was made with the repository's `.gitattributes` line-ending rules. If an older checkout produced CRLF shell scripts, rebuild the node image with `docker compose build --no-cache helm-node`.
- Confirm `docker compose ps` reports healthy services; the node healthcheck requires a successful `/info` response.
- Check `docker compose logs wallet helm-node`.
- If the node log shows `storage_profile_mismatch`, follow the fresh-storage steps above and review the existing `.env`.
- The node API is not published; use the internal dedicated-node URL.
- Do not publish the node API to fix wallet access.

## The Docker node does not discover a local node

The default Compose node uses a private bridge network, so mDNS multicast cannot reach another node on your device. The development override (`compose.dev.yaml`) uses host networking with mDNS local discovery enabled, so use it when you need local discovery:

```bash
docker compose -f compose.yaml -f compose.dev.yaml up --build
```

- Confirm both nodes use Helm 0.3 with compatible network identity and mDNS enabled (`HELM_MDNS=true`, `HELM_PEER_DISCOVERY=mdns` or `auto`).
- Set a distinct `HELM_P2P_PORT` if another local node already uses `9000`.
- The development override keeps the node API bound to `127.0.0.1:3333` and the wallet bound to `127.0.0.1:${WALLET_PORT:-8080}` on the host.
- On Windows, enable host networking in Docker Desktop (**Settings → Resources → Network → Enable host networking**) or use the default Compose stack, which uses bridge networking and works on all platforms.

## Port 8080 is already in use

`npm run test:e2e` and `npm start` use port 8080. Stop an existing Compose wallet or change the port before running them. Playwright starts its own server and does not reuse an existing deployment.

## Docker node data disappeared

`docker compose down -v` deletes the current `helm-v03-data` volume, including the node key and ledger. Use `docker compose down` without `-v` to preserve it.

## Playwright cannot launch Firefox or WebKit

Install browser dependencies:

```bash
npx playwright install --with-deps chromium firefox webkit
```

On an unsupported Linux distribution, Firefox may run with `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1` if its runtime libraries are present. WebKit still requires the distribution packages Playwright expects. CI installs the supported dependencies.

## Tests leave reports behind

`playwright-report/`, `test-results/`, and `coverage/` are ignored build artifacts. Remove them freely.

## Resetting a broken local state

1. Download an encrypted backup if possible.
2. **Reset local wallet** with typed `RESET`.
3. Restore the backup with its password.
4. Unlock and verify the account addresses.

Reset removes the encrypted vault, account metadata, activity, and cached node data. It does not reveal or recover secrets.
