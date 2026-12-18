/**
 * One canonical UTXO cursor shape shared by the strict client decoder and the
 * gateway allowlist: `{64 lowercase hex}:{0..255 without leading zeros}`.
 *
 * Lives outside `src/` and `server/` because the production frontend image
 * copies only `server/` and `dist/`; the gateway must not import browser code.
 */
export const UTXO_CURSOR_PATTERN = /^([0-9a-f]{64}):(0|[1-9][0-9]*)$/u

export function isValidUtxoCursor(value: string): boolean {
  const match = UTXO_CURSOR_PATTERN.exec(value)
  return match !== null && Number(match[2]) <= 255
}
