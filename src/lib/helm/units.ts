import { MAX_U64 } from './hex'

/**
 * The node stores balances as integer micro-helm. One helm is 1 ɛ and one
 * micro-helm is 0.000001 ɛ, so every conversion below is integer-only.
 */
export const MICRO_HELM_PER_HELM = 1_000_000n
export const MAX_DISPLAY_DECIMALS = 6
export type AmountUnit = 'helm' | 'micro'
export type AmountParseCode =
  | 'EMPTY'
  | 'INVALID'
  | 'NEGATIVE'
  | 'ZERO'
  | 'TOO_MANY_DECIMALS'
  | 'WHOLE_ONLY'
  | 'TOO_LARGE'
export type AmountParseResult =
  | { ok: true; micro: bigint; normalized: string }
  | { ok: false; code: AmountParseCode; message: string }

const DECIMAL_INPUT = /^([0-9]*)(?:\.([0-9]*))?$/u
const fail = (code: AmountParseCode, message: string): AmountParseResult => ({
  ok: false,
  code,
  message,
})
const groupWhole = (value: string): string =>
  value.replace(/\B(?=(\d{3})+(?!\d))/gu, ',')

function parseMicroValue(
  micro: string | bigint | null | undefined,
): bigint | null {
  if (micro === null || micro === undefined) return null
  try {
    return typeof micro === 'bigint' ? micro : BigInt(micro)
  } catch {
    return null
  }
}

/** Formats a micro-helm integer for display; at least two decimals remain. */
export function formatHelm(micro: string | bigint | null | undefined): string {
  const parsed = parseMicroValue(micro)
  if (parsed === null) return '—'
  const negative = parsed < 0n
  const value = negative ? -parsed : parsed
  const whole = value / MICRO_HELM_PER_HELM
  const rawFraction = (value % MICRO_HELM_PER_HELM)
    .toString()
    .padStart(MAX_DISPLAY_DECIMALS, '0')
  const trimmed = rawFraction.replace(/0+$/u, '')
  const fraction = trimmed.length < 2 ? trimmed.padEnd(2, '0') : trimmed
  return `${negative ? '−' : ''}${groupWhole(whole.toString())}.${fraction}`
}
/** The same value without the group separator, for inputs and Max. */
export const formatHelmInput = (micro: string | bigint): string =>
  formatHelm(micro).replace(/,/gu, '')

/** Formats a micro-helm integer as a whole number with grouping and no decimals. */
export function formatMicro(micro: string | bigint | null | undefined): string {
  const parsed = parseMicroValue(micro)
  if (parsed === null) return '—'
  const negative = parsed < 0n
  return `${negative ? '−' : ''}${groupWhole((negative ? -parsed : parsed).toString())}`
}

export const formatAmount = (
  micro: string | bigint | null | undefined,
  unit: AmountUnit,
): string => (unit === 'micro' ? formatMicro(micro) : formatHelm(micro))
/** The selected unit without the group separator, for inputs and Max. */
export const formatAmountInput = (
  micro: string | bigint,
  unit: AmountUnit,
): string => formatAmount(micro, unit).replace(/,/gu, '')
export const amountUnitSymbol = (unit: AmountUnit): string =>
  unit === 'micro' ? 'µɛ' : 'ɛ'
export const amountUnitName = (unit: AmountUnit): string =>
  unit === 'micro' ? 'micro-helm' : 'helm'
export const parseAmount = (
  raw: string,
  unit: AmountUnit,
): AmountParseResult =>
  unit === 'micro' ? parseMicroAmount(raw) : parseHelmAmount(raw)

function checkPreamble(text: string): AmountParseResult | null {
  if (text.length === 0) return fail('EMPTY', 'Enter an amount.')
  if (text.startsWith('-'))
    return fail('NEGATIVE', 'Enter an amount greater than 0.')
  if (text.length > 40) return fail('TOO_LARGE', 'That amount is too large.')
  return null
}

function acceptMicro(
  micro: bigint,
  normalized: () => string,
): AmountParseResult {
  if (micro <= 0n) return fail('ZERO', 'Enter an amount greater than 0.')
  if (micro > MAX_U64)
    return fail('TOO_LARGE', 'That amount is larger than the wallet supports.')
  return { ok: true, micro, normalized: normalized() }
}

export function parseMicroAmount(raw: string): AmountParseResult {
  const text = raw.trim().replace(/,/gu, '')
  const preamble = checkPreamble(text)
  if (preamble !== null) return preamble
  if (text.includes('.'))
    return fail(
      'WHOLE_ONLY',
      'Micro-helm uses whole numbers. Switch to helm for decimals.',
    )
  if (!/^[0-9]+$/u.test(text))
    return fail('INVALID', 'Enter a whole number, like 1000000.')
  const micro = BigInt(text)
  return acceptMicro(micro, () => micro.toString())
}

export function parseHelmAmount(raw: string): AmountParseResult {
  const text = raw.trim().replace(/,/gu, '')
  const preamble = checkPreamble(text)
  if (preamble !== null) return preamble
  const match = DECIMAL_INPUT.exec(text)
  if (match === null || (match[1] === '' && match[2] === undefined))
    return fail('INVALID', 'Enter a number, like 1.50.')
  const wholeText = match[1] ?? ''
  const fractionText = match[2] ?? ''
  if (fractionText.length > MAX_DISPLAY_DECIMALS)
    return fail('TOO_MANY_DECIMALS', 'Use up to 6 decimals.')
  const micro =
    BigInt(wholeText === '' ? '0' : wholeText) * MICRO_HELM_PER_HELM +
    BigInt(fractionText.padEnd(MAX_DISPLAY_DECIMALS, '0') || '0')
  return acceptMicro(micro, () => formatHelmInput(micro))
}

export const shortAddress = (address: string): string =>
  address.length > 16 ? `${address.slice(0, 6)}…${address.slice(-6)}` : address
