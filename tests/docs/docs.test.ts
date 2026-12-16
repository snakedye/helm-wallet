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

function read(doc: string): string {
  return readFileSync(resolve(ROOT, doc), 'utf8')
}

describe('documentation consistency', () => {
  it('references only configured npm scripts', () => {
    const scripts = new Set<string>()
    for (const doc of DOCS) {
      for (const match of read(doc).matchAll(/npm run ([a-z][a-z0-9:-]*)/gu)) {
        scripts.add(match[1]!)
      }
    }
    for (const script of scripts) {
      expect(PACKAGE.scripts[script], `missing package script: ${script}`).toBeDefined()
    }
    expect(PACKAGE.scripts['test:e2e']).toBeDefined()
  })

  it('keeps relative links resolvable', () => {
    for (const doc of DOCS) {
      const directory = dirname(resolve(ROOT, doc))
      for (const match of read(doc).matchAll(/\]\(([^)\s]+)\)/gu)) {
        const target = match[1]!
        if (
          target.startsWith('http://') ||
          target.startsWith('https://') ||
          target.startsWith('#') ||
          target.startsWith('mailto:')
        ) {
          continue
        }
        const withoutFragment = target.split('#')[0]!
        expect(
          existsSync(resolve(directory, withoutFragment)),
          `${doc}: broken link ${target}`,
        ).toBe(true)
      }
    }
  })

  it('documents only environment variables present in .env.example', () => {
    const readme = read('README.md')
    for (const match of readme.matchAll(/^\| `([A-Z][A-Z0-9_]*)` \|/gmu)) {
      expect(
        ENV_EXAMPLE,
        `missing .env.example variable: ${match[1]}`,
      ).toContain(`${match[1]}=`)
    }
  })

  it('has no stale legacy-UI release warning', () => {
    const readme = read('README.md')
    expect(readme).not.toMatch(/Do not use the current UI/i)
    expect(readme).not.toContain('src/App.tsx')
  })

  it('requires credential revocation and no implicit history rewrite', () => {
    const release = read('docs/release.md')
    expect(release).toMatch(/credential/i)
    expect(release).toMatch(/revoke|revoked|revocation/i)
    expect(release).toMatch(/No Git history rewrite|No history rewrite/i)
  })

  it('states the node trust, privacy, and local-activity limits', () => {
    const security = read('docs/security.md')
    expect(security).toMatch(/malicious node can lie/i)
    expect(security).toMatch(/no cryptographic network identity proof/i)
    expect(security).toMatch(/node assertion/i)
    expect(security).toMatch(/analytics/i)
    const guide = read('docs/user-guide.md')
    expect(guide).toMatch(/not a complete chain history/i)
    expect(guide).toMatch(/No confirmations reported/i)
  })

  it('documents the revised-only contract, identity limits, and storage cutover', () => {
    const readme = read('README.md')
    expect(readme).toContain('05a11642ef1e509bcdb920bfae75e18c26c4f15e')
    expect(readme).toContain('helm-revised-pilot-v1')
    expect(readme).toContain('helm-revised-data')
    expect(readme).toMatch(/revised Helm nodes only/i)
    expect(readme).toMatch(/dishonest node can lie/i)
    expect(readme).toMatch(/Existing `\.env`/i)
    expect(readme).toMatch(/legacy quarantine or reindex flow/i)

    const security = read('docs/security.md')
    expect(security).toMatch(/dishonest node can present the\s+expected identity/i)
    expect(security).toMatch(/storage_profile_mismatch/)
    expect(security).toMatch(/no quarantine or manual reindex state/i)

    const guide = read('docs/user-guide.md')
    expect(guide).toMatch(/Legacy network/)
    expect(guide).toMatch(/credited work/i)
    expect(guide).toMatch(/non-V1/i)
    expect(guide).toMatch(/Confirm network/)
    expect(guide).toMatch(/Mismatch/)

    const troubleshooting = read('docs/troubleshooting.md')
    expect(troubleshooting).toContain('storage_profile_mismatch')
    expect(troubleshooting).toMatch(/no legacy quarantine or reindex flow/i)
    expect(troubleshooting).toContain('helm-revised-data')
    expect(troubleshooting).toMatch(/Legacy network/)

    const glossary = read('docs/glossary.md')
    expect(glossary).toContain('05a11642ef1e509bcdb920bfae75e18c26c4f15e')
    expect(glossary).toMatch(/credited work/i)
    expect(glossary).toMatch(/storage_profile_mismatch/)
    expect(glossary).toMatch(/no legacy quarantine or reindex flow/i)

    const release = read('docs/release.md')
    expect(release).toContain('helm-revised-data')
    expect(release).toMatch(/old `helm-data`/i)
    expect(release).toMatch(/IndexedDB v5|v5 database/i)
    expect(release).toContain('HELM_NETWORK_PROFILE')
    expect(release).toMatch(/override Compose defaults/i)
    expect(release).toMatch(/helm-revised-pilot-v1/)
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
