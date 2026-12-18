import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
type Tokens = Record<string, string>
function parseTokenBlock(selector: string): Tokens {
  const start = CSS.indexOf(selector),
    open = CSS.indexOf('{', start),
    tokens: Tokens = {}
  expect(start).toBeGreaterThanOrEqual(0)
  const block = CSS.slice(open + 1, CSS.indexOf('}', open))
  for (const match of block.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})/gu))
    tokens[match[1]!] = match[2]!
  return tokens
}
function luminance(hex: string): number {
  const channels = hex
    .slice(1)
    .match(/../gu)!
    .map((part) => Number.parseInt(part, 16) / 255)
    .map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    )
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
}
function contrast(a: string, b: string): number {
  const first = luminance(a),
    second = luminance(b)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}
const LIGHT = parseTokenBlock(':root {'),
  DARK = parseTokenBlock(':root.dark {')
const TEXT_PAIRS: Array<[string, string]> = [
  ['ink', 'canvas'],
  ['ink', 'surface'],
  ['ink', 'surface-muted'],
  ['muted', 'canvas'],
  ['muted', 'surface'],
  ['muted', 'surface-muted'],
  ['accent-ink', 'accent'],
  ['danger-ink', 'danger'],
  ['success-ink', 'success'],
  ['warning-ink', 'warning'],
  ['accent', 'accent-soft'],
  ['danger', 'danger-soft'],
  ['success', 'success-soft'],
  ['warning', 'warning-soft'],
]

describe('semantic color contrast', () => {
  for (const [themeName, tokens] of [
    ['light', LIGHT],
    ['dark', DARK],
  ] as const) {
    it(`meets WCAG AA text contrast in ${themeName}`, () => {
      for (const [foreground, background] of TEXT_PAIRS)
        expect(
          contrast(tokens[foreground]!, tokens[background]!),
          `${themeName}: ${foreground} on ${background}`,
        ).toBeGreaterThanOrEqual(4.5)
    })
    it(`keeps focus and control boundaries visible in ${themeName}`, () => {
      expect(contrast(tokens.focus!, tokens.canvas!)).toBeGreaterThanOrEqual(3)
      expect(contrast(tokens.focus!, tokens.surface!)).toBeGreaterThanOrEqual(3)
      expect(
        contrast(tokens['control-line']!, tokens.surface!),
      ).toBeGreaterThanOrEqual(3)
    })
  }
  it('disables non-essential motion for reduced-motion users', () => {
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)/)
    expect(CSS).toMatch(/transition-duration:\s*0\.01ms/)
    expect(CSS).toMatch(/animation-duration:\s*0\.01ms/)
  })
})
