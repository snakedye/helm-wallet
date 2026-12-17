## 1. Product purpose (1 sentence)

Helm Wallet is a non-custodial browser wallet that creates, encrypts, and signs with Helm account keys locally, then sends ɛ through a same-origin gateway without ever giving the node the password or private keys.

## 2. Primary user (1 sentence)

A first-time Helm holder sending ɛ from a phone or a 13-inch laptop, who does not know what a UTXO, mempool, or node profile is and expects the wallet to keep those out of the task.

## 3. Three to five principles (the operating beliefs)

When principles conflict, the lower number wins.

1. **Keys and signing never leave the browser.** The node and gateway get addresses and one signed transaction, never the password, the vault, or a private key.
2. **A payment is proven or unknown — never guessed.** Ambiguous outcomes stay unknown, are never auto-retried, and are never reported as success.
3. **Show the limit, not a reassurance.** State what the node cannot prove: balances are current UTXOs, network labels are unverified, and Activity is not complete chain history.
4. **The wallet is the product, not the node.** Wallet surfaces hide node operations, hashes, and profile details; operators find them in Advanced mode.
5. **One screen, one decision.** The primary path shows only what the current decision needs; optional fields, saved recipients, and diagnostics wait for a click.

## 4. Success metric for the surface (1-2 sentences)

On a 375px phone, a first-time sender completes one reviewed payment in under 90 seconds and can say whether it is pending, confirmed, rejected, or unknown without opening Advanced.

## 5. Out of scope (bullet list)

- Does not custody funds, recover passwords, or hold keys server-side.
- Does not show complete chain history or claim to; it shows current UTXOs and locally observed activity.
- Does not expose node operation, transaction hashes, or profile URLs on wallet surfaces.
- Does not queue payments offline or automatically retry an ambiguous submission.
- Does not add analytics, telemetry, price feeds, third-party fonts, or CDN assets.

## 6. Learned constraints (optional, append-only)

- ~~**2026-12-09** — Send first paint shows only To and Amount; the fee, saved recipients, and technical detail are one click away or absent. *Why:* a first-time mobile sender should make two decisions, not configure a node.~~ — deprecated 2026-12-09: the fee is part of the payment decision, so it cannot be hidden.
- **2026-12-09** — Send shows the fee as an always-visible rate slider with the absolute fee beside it; the suggested rate is selected by default and the user can lower or raise it. *Why:* the fee changes the total and must be visible before Review, not hidden behind a disclosure.
- **2026-12-09** — The fee slider stays movable when the node reports a zero or flat fee signal; a `Max` stop above the suggested rate keeps raising available. The fee amount's small unit lifts off the baseline so it optically centers on the value. *Why:* a disabled slider hid the only way to tip, and a baseline unit read as a subscript.
- **2026-12-09** — The saved-recipient popup separates sections with spacing and dividers only between rows inside a list; it does not draw a rule around every list. *Why:* stacked full-width rules made one short list read as three unrelated blocks.
- **2026-12-09** — Activity rows keep the summary only; transaction hashes, node names, and exact times live in the row's transaction dialog, not in an inline disclosure. *Why:* the dialog is already one click away and duplicating the same fields doubled the reading path.
- **2026-12-10** — One refresh control lives in the header, icon-only, and it refreshes only what the current view shows; a view with no node data hides it. *Why:* embedded refresh and retry buttons across Home, Send, Activity, and Node made one action look like four, and a message like "Refresh the balance before sending" had no control next to it.
- **2026-12-10** — A refresh never blanks data that is already on screen: the last answer stays visible while the recheck runs, then updates in place. *Why:* on the Node tab a refresh collapsed the diagnostics to "Not loaded" and shifted the layout before repopulating, so the control felt abrupt instead of smooth.
- **2026-12-11** — The header has no separate connection button. A healthy connection shows nothing; when the node is unreachable, incompatible, quarantined, or the browser is offline, the sync control itself swaps to a broken-link glyph in the warning colour and its tooltip names the problem. *Why:* a permanent "Connected" label restated the normal state, took the strongest visual spot for a non-event, and split one control into two.

- **2026-12-17** — Keep settings in compact, aligned rows and put secondary explanations beside the relevant label as on-demand help. Keep consequences and next actions visible where users make decisions. The unlocked header uses the Helm mark as the home link and shows only the active account name in the picker. *Why:* stacked cards, repeated links, and competing labels made routine actions harder to scan.
- Show ɛ and µɛ alongside the unit names in Settings. Center info icons on their labels and inset the hover and open backgrounds within the touch target so the control reads as part of the label.
