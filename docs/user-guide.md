# Helm Wallet user guide

This guide describes the shipped browser wallet. It assumes the wallet is served from the same origin as its gateway and that a node profile is available.

## 1. Create a wallet

1. Open the wallet URL.
2. Choose **Create new**.
3. Name the first account and choose a vault password of at least 12 characters.
4. Confirm the password and select **Create wallet**.
5. Read the backup warning, select **Unlock wallet**, and unlock with the same password.
6. Open **Settings** and download an encrypted backup.

The password encrypts the vault locally. There is no password recovery. The node never receives the password or a private key.

Create a fresh vault with **Delete vault** (password plus typed `DELETE`) or **Reset local wallet** (typed `RESET`, no password) before restoring a backup.

## 2. Unlock and lock

The vault starts locked in every new browser session. Unlock with the vault password.

The wallet locks after fifteen minutes without user activity. Pointer and keyboard activity in any wallet tab reset the clock; polling and timers do not. Locking in one tab locks the shared vault in other tabs. Selecting **Lock** locks immediately.

On the lock screen, **Forgot password?** opens **Reset local wallet**. Confirming the reset removes local ciphertext and cache without revealing secrets. A backup is required to recover the accounts afterwards.

## 3. Accounts

Open **Accounts**.

- **Create account** generates a new independent Ed25519 key locally.
- **Import secret** accepts exactly 32 bytes of hexadecimal secret material (with or without `0x`) and encrypts it into the vault.
- The radio control selects the active account for Receive and Send.
- **New address** derives another receiving address from the same key. The vault stores a per-account address seed and the one-based index of each derived address; the 32-byte data tag is regenerated from the seed and index. The key and secret do not change.
- **Rename** changes only the local display name.
- **Show public key** reveals the account's public key in the management panel; it is not secret.
- **Reveal** asks for the vault password and shows the raw secret only after an explicit warning. Close the dialog when finished.
- **Delete** removes the account after inline confirmation. Without a backup that key is unrecoverable.

Account names and addresses are public local metadata. Raw secrets and address seeds are stored only inside the encrypted vault. Extra derived addresses are part of the encrypted vault and its backup; restoring only a raw secret recreates the primary zero-data address.

## 4. Receive

Open **Receive** to see the selected account's address and a locally generated QR code. Click the address card to open the list of all addresses and choose another; the reload button beside **Copy address** creates a new address and selects it. Every address shares the same balance.

- The primary address is the standard 64-character Helm address and uses 32 zero bytes of output data.
- A derived address is shown as 128 hexadecimal characters: the 32-byte data value followed by the 32-byte address. The sender needs both parts.
- **Copy address** copies the exact displayed payload.
- The QR contains exactly the displayed payload, with no prefix, checksum, or case change.
- Verify the address with the sender. A node operator can see the addresses you query.

## 5. Home and balance

Home leads with **Spendable Balance**, the amount available for sending. Under it,
**Balance** is the total of every output the node reports for your addresses:

- **Committed to pending payments** — V1 outputs already spent by a payment still
  in the mempool.
- **In outputs this wallet cannot spend** — every non-V1 output version. Version
  0 is excluded from reads; the wallet may list supported nonzero non-V1 rows but
  never selects them for spending or incoming ownership.

Balance data is scoped to the network binding of the selected node profile. If
the last balance was cached before this wallet version or belongs to a different
network binding, it is not shown as current; Spendable shows as unavailable until
the next matching refresh. Unknown is never shown as zero.

The refresh button in the header is the wallet's only refresh control. It
reloads what the current view shows: the balance and the connection check on
Home, the balance, connection, and suggested fee on Send, the activity list and
confirmation counts on Activity, and the connection check on Node. Views that
show no node data (Receive, Accounts, Settings) do not show it. It is disabled
while the browser is offline.

The same control carries the connection state, so the header has no separate
status button. It shows the usual sync glyph while the node answers; when the
node is unreachable, incompatible, syncing, unbound, or mismatched with the
profile binding, or the browser is offline, the glyph becomes a broken link in
the warning colour and its tooltip names the problem. The reason also appears on
the view itself, and Advanced mode keeps the full detail on **Node**.

## 6. Send

Open **Send**.

1. Enter the recipient's 64-character address or 128-character data-tagged address, paste it, scan a QR code, or choose a saved name.
2. Enter an amount, or select **Max** to use the full Spendable Balance. The amount uses the base unit selected in Settings.
3. Optionally enter a **Fee**. Leave it empty for a zero-fee payment. **Apply suggested fee** asks the node for its current rate, plans on fresh Spendable outputs, and writes the exact absolute fee. It never adds a fee on its own. **Max** subtracts the fee from the amount.
4. Select **Review**. The wallet fetches current UTXOs and shows the recipient, amount, fee, total, and network label.
5. Select **Send** once. The result screen shows **Pending**, **Confirmed**, **Orphaned**, **Rejected**, or an unknown outcome.

Review and sending are blocked until the selected profile has a confirmed network
binding and a fresh, matching, nonsyncing node response; syncing or an unbound or
mismatched profile keeps the draft but blocks preparation and signing. Changing
the account, node profile, recipient, or amount invalidates the review. The
wallet also refetches UTXOs and rechecks the plan fingerprint before signing. If
UTXOs changed, review the payment again.

## 7. Base unit

Open **Settings → Base unit** to choose **Helm** or **Micro-helm** for balances, activity, and payment entry. The choice is stored on this device.

- **Helm** displays amounts with up to six decimals followed by the wallet’s unit mark, written as ɛ in plain text.
- **Micro-helm** adds a µ prefix to the mark (µɛ in plain text). One helm is 1,000,000 micro-helm.
- Both units spend the same funds. Micro-helm accepts whole numbers only; switch to helm to enter decimals.

The wallet checks for connected peers at send time. If the node has no peers or the check fails, the wallet shows **Payment not sent** and records the reason in Activity. Once the node is connected, you can review the payment and send it again.

The wallet makes at most one broadcast for a reviewed payment. A matching 201, or a matching duplicate while the payment is still pending, is shown as **Payment sent**. A conflict, `422 invalid_transaction`, or invalid request is shown as **Payment not sent** with the node's reason. If the selected profile or its binding changes before dispatch, the wallet records a local **Rejected** outcome saying “The connection changed before sending.” and sends nothing. A broadcast timeout, network failure, rate limit, 5xx, or malformed success is shown as **Outcome unknown** and is never retried automatically. A rebroadcast after confirmation is a definitive rejection; the wallet does not offer it.

If the browser reloads after the submission record was saved but before a definitive result, startup marks the record unknown. Check Activity for confirmations; if it never confirms, prepare a new payment explicitly.

## 8. Activity

Activity lists payments sent through this browser, incoming funds this wallet has seen, and wallet-relevant transactions still waiting in the selected node's mempool. It is not a complete chain history.

Helm exposes current unspent outputs, not full transaction history. Incoming entries are the first time this wallet saw an output; the displayed time is that observation, not the original chain timestamp. A received output stays listed after it is spent.

A mempool entry is a transaction the node has accepted but not yet mined. The wallet shows entries within the current network scope that pay one of its V1 addresses or spend a known owned V1 outpoint, marked **In mempool** and **Pending**. A public key in an arbitrary script input is not ownership evidence, and non-V1 outputs are not treated as owned incoming funds. An incoming pending entry is not part of the balance until it confirms; a pending outgoing payment should not be sent again. Mempool contents are node-reported and unordered.

- **Received**: a V1 output this wallet saw for one of its accounts in the current network scope. **In balance** means it is still unspent; **Spent** means it has left the current UTXO set.
- **Legacy network**: an older record or observation without network provenance. It remains readable as local history, but it does not contribute to live balance or pending status and its details have no live settlement controls.
- **Submitting**: the persisted attempt has not reached a final result.
- **Submitted**: the node returned a matching acceptance (created or pending duplicate).
  **Refresh activity** discards a pending send if its original node reports it is absent from both the mempool and the chain.
- **Confirmed**: the canonical status route reports the transaction in a block.
- **Orphaned**: the transaction was in a block but is no longer on the canonical chain. Treat it as a warning; do not resend blindly.
- **Outcome unknown**: no definitive acceptance was observed. Do not retry the signed payload. Confirmation lookup remains available.
- **Rejected**: the node definitively refused the broadcast, or the connection changed before dispatch. The persisted reason is shown and remains after reload. Prepare a new payment explicitly to try again.

Select any entry to open **Transaction details** with the amount, status, dates, fee and total, full address, and transaction hash. Received entries show the account, output index, and first-seen time. For revised sent payments and incoming observations, opening details requests settlement once from the originating bound profile. When the settlement result is canonical, the dialog shows its confirmation count and exact credited work (the work from the containing block through the tip; Genesis credit is zero) together. Pending, orphaned, missing, or failed settlement responses leave credited work unavailable, and lifecycle reconciliation remains with the status route. Settlement is never polled in the background.

Confirmation polling runs only while a wallet tab is visible and unlocked. Anything still pending is checked every 10 seconds. A settled payment is checked on a slower schedule that grows with its age since the last change: every 10 seconds for the first 5 minutes, then about once a minute up to 30 minutes, every 3 minutes up to 2 hours, every 10 minutes up to 4 hours, and every 15 minutes beyond that. Locking the wallet or hiding the tab stops polling entirely.

The header refresh button performs an immediate confirmation check and reloads the balance, so you never have to wait for the next automatic check.

Home shows when the balance was last updated. That timestamp only turns amber once the balance is older than roughly twenty minutes, so a wallet that is simply idle between slow checks does not look broken.

Zero means “No confirmations reported.” A decreased count remains visible and shows a chain-reorganization warning; the wallet does not assert that a reorganization definitely occurred.

Because settled payments are checked less often, a chain reorganization that affects an old payment can take up to about 15 minutes to appear. Use the header refresh button to check immediately.

## 9. Node profiles

Turn on **Advanced mode** in Settings, then open the **Node** tab. Select the info button beside **Node details** to read the node trust limits.

- **Dedicated Node** is supplied by the deployment's runtime configuration with the compiled-in Helm 0.3 network binding and cannot be edited.
- **Add node profile** accepts a display name, full `http://` or `https://` URL, and network label. Base paths are allowed.
- Credentials, query strings, fragments, encoded separators, and dot segments are rejected.
- Adding or confirming a custom profile probes `/info` and shows the node-reported gossip namespace, network ID, and Genesis hash for review. A profile may be saved unbound when the probe fails or confirmation is deferred, but it remains blocked from financial reads until **Confirm network** succeeds. Review a fresh `/info` result before committing a binding.
- Editing the URL of a bound profile requires a fresh probe and confirmation on the same network. A different network requires a new profile; the same Genesis with another network ID is still a different network.
- The header refresh button on this view checks the connection: it requests `/info` through the same-origin gateway and reports **Ready**, **Syncing**, **Unbound**, **Mismatch**, **Unreachable**, or **Incompatible**.
- On a mismatch, the view shows the expected and reported identity so you can reconnect to the intended network or add a separate profile. Technical details show the reported gossip namespace, full network ID and Genesis hash, cumulative work, solved and announced difficulty, tip height, and peers.
- Switching profiles marks cached data stale, scopes new reads to the profile binding, and clears any prepared payment.

The dedicated network label is set by the deployment. Custom node profiles use your own display labels. Revised `/info` reports a network identity assertion that the wallet compares with the profile binding, so accidental switches are visible, but a dishonest node can lie about its reported identity. A successful `/info` check does not prove synchronization or honest balances, and the check and following requests are separate.

## 10. Backup and restore

### Encrypted backup

**Download backup** in Settings downloads `helm-wallet-backup.helm-wallet.json`. It contains the encrypted envelope, not plaintext keys. Keep it offline and remember its password.

### Restore an encrypted backup

Restore is available only when this browser has no wallet.

1. Delete or reset the existing local vault.
2. Choose **Restore backup**.
3. Select the `.helm-wallet.json` file and enter its password.
4. The wallet validates the envelope and derives every address before storing it.
5. Unlock the restored vault and verify the addresses.

### Restore a raw secret

Choose **Restore secret** to create a new encrypted vault from one raw 32-byte secret. This path requires a new vault password. Raw secrets are unencrypted material; use an encrypted backup when possible.

## 11. Offline and browser behavior

- Offline mode keeps local public state visible but disables node refresh, payment preparation, and confirmation polling.
- The application stores only public metadata outside the encrypted vault.
- The vault starts locked after a reload or new tab.
- Keyboard navigation, visible focus, reduced-motion preferences, 200% text layout, and mobile viewports are supported.
- Copying falls back to manual selection when the Clipboard API is unavailable.

## 12. Security limits

- A malicious node can lie about its reported network identity, balances, confirmations, settlement work, and mempool contents.
- A node operator can observe queried addresses, transaction hashes, and submitted transactions.
- Helm exposes current UTXOs, not complete transaction history.
- Revised `/info` exposes node-reported network identity, which the wallet can only compare with the chosen profile binding; it provides no cryptographic proof of chain identity or synchronization.
- Keep the wallet on localhost. Remote exposure requires HTTPS, a reverse proxy, an allowed-host list, and access control.
- No analytics, telemetry, price feeds, or third-party assets are loaded.

See [Security](security.md) and [Troubleshooting](troubleshooting.md).
