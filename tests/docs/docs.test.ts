import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const PACKAGE = JSON.parse(
  readFileSync(resolve(ROOT, 'package.json'), 'utf8'),
) as { scripts: Record<string, string> }
const DOCS = [
  'README.md',
  'docs/user-guide.md',
  'docs/security.md',
  'docs/troubleshooting.md',
  'docs/glossary.md',
  'docs/release.md',
]
const ENV_EXAMPLE = readFileSync(resolve(ROOT, '.env.example'), 'utf8')
const read = (doc: string) => readFileSync(resolve(ROOT, doc), 'utf8')
const expectMatch = (text: string, patterns: RegExp[]) => {
  for (const pattern of patterns) expect(text).toMatch(pattern)
}

describe('documentation consistency', () => {
  it('references only configured npm scripts', () => {
    const scripts = new Set<string>()
    for (const doc of DOCS)
      for (const match of read(doc).matchAll(/npm run ([a-z][a-z0-9:-]*)/gu))
        scripts.add(match[1]!)
    for (const script of scripts)
      expect(
        PACKAGE.scripts[script],
        `missing package script: ${script}`,
      ).toBeDefined()
    expect(PACKAGE.scripts['test:e2e']).toBeDefined()
  })
  it('keeps relative links resolvable', () => {
    for (const doc of DOCS)
      for (const match of read(doc).matchAll(/\]\(([^)\s]+)\)/gu)) {
        const target = match[1]!
        if (/^(https?:\/\/|#|mailto:)/u.test(target)) continue
        const path = resolve(dirname(resolve(ROOT, doc)), target.split('#')[0]!)
        expect(existsSync(path), `${doc}: broken link ${target}`).toBe(true)
      }
  })
  it('documents only environment variables present in .env.example', () => {
    for (const match of read('README.md').matchAll(
      /^\| `([A-Z][A-Z0-9_]*)` \|/gmu,
    ))
      expect(
        ENV_EXAMPLE,
        `missing .env.example variable: ${match[1]}`,
      ).toContain(`${match[1]}=`)
  })
  it('has no stale legacy-UI release warning', () => {
    const readme = read('README.md')
    expect(readme).not.toMatch(/Do not use the current UI/i)
    expect(readme).not.toContain('src/App.tsx')
  })
  it('requires credential revocation and no implicit history rewrite', () => {
    expectMatch(read('docs/release.md'), [
      /credential/i,
      /revoke|revoked|revocation/i,
      /No Git history rewrite|No history rewrite/i,
    ])
  })
  it('states the node trust, privacy, and local-activity limits', () => {
    expectMatch(read('docs/security.md'), [
      /malicious node can lie/i,
      /no cryptographic network identity proof/i,
      /node assertion/i,
      /analytics/i,
    ])
    expectMatch(read('docs/user-guide.md'), [
      /not a complete chain history/i,
      /No confirmations reported/i,
    ])
  })
  it('documents the revised-only contract, identity limits, and storage cutover', () => {
    const readme = read('README.md')
    for (const text of [
      '05f13abbc6955182d0cea0127dee2a86e77869b2',
      'HELM_GOSSIP_NAMESPACE',
      'helm-v03-data',
    ])
      expect(readme).toContain(text)
    expectMatch(readme, [
      /Helm 0\.3 nodes/i,
      /dishonest node can lie/i,
      /Existing `\.env`/i,
      /legacy quarantine or reindex flow/i,
    ])
    expectMatch(read('docs/security.md'), [
      /dishonest node can present the\s+expected identity/i,
      /storage_profile_mismatch/,
      /no quarantine or manual reindex state/i,
    ])
    expectMatch(read('docs/user-guide.md'), [
      /Legacy network/,
      /credited work/i,
      /non-V1/i,
      /Confirm network/,
      /Mismatch/,
    ])
    const troubleshooting = read('docs/troubleshooting.md')
    for (const text of ['storage_profile_mismatch', 'helm-v03-data'])
      expect(troubleshooting).toContain(text)
    expectMatch(troubleshooting, [
      /no legacy quarantine or reindex flow/i,
      /Legacy network/,
    ])
    const glossary = read('docs/glossary.md')
    expect(glossary).toContain('05f13abbc6955182d0cea0127dee2a86e77869b2')
    expectMatch(glossary, [
      /credited work/i,
      /storage_profile_mismatch/,
      /no legacy quarantine or reindex flow/i,
    ])
    const release = read('docs/release.md')
    for (const text of ['helm-v03-data', 'HELM_GOSSIP_NAMESPACE'])
      expect(release).toContain(text)
    expectMatch(release, [
      /IndexedDB v5|v5 database/i,
      /override Compose defaults/i,
    ])
  })
  it('does not describe the removed quarantine and reindex flow as current behavior', () => {
    for (const doc of DOCS) {
      const contents = read(doc)
      expect(contents, doc).not.toContain('status: "quarantined"')
      expect(contents, doc).not.toContain('node_requires_reindex')
      expect(contents, doc).not.toMatch(/manual reindex path/i)
      expect(contents, doc).not.toContain('helm-testnet')
    }
  })
})
