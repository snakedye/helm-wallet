import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const WORKFLOW = readFileSync(
  resolve(process.cwd(), '.github/workflows/publish.yaml'),
  'utf8',
)
const RELEASE = readFileSync(resolve(process.cwd(), 'docs/release.md'), 'utf8')
const expectMatch = (text: string, patterns: RegExp[]) => {
  for (const pattern of patterns) expect(text).toMatch(pattern)
}

describe('publishing workflow', () => {
  it('publishes only on version tags or explicit manual dispatch', () => {
    expectMatch(WORKFLOW, [/tags:\s*\n\s*-\s*'v\*'/, /workflow_dispatch:/])
    expect(WORKFLOW).not.toContain('pull_request_target')
    expect(WORKFLOW).not.toMatch(/push:\s*\n\s*branches:/)
  })
  it('uses minimal permissions and a versioned GHCR login', () => {
    expectMatch(WORKFLOW, [
      /permissions:\s*\n\s*contents: read\s*\n\s*packages: write/,
      /registry: ghcr\.io/,
      /secrets\.GITHUB_TOKEN/,
    ])
    expect(WORKFLOW).not.toContain('write-all')
  })
  it('pins every action to a full commit SHA', () => {
    const uses = [...WORKFLOW.matchAll(/uses:\s*([^\s#]+)/gu)].map(
      (match) => match[1]!,
    )
    expect(uses.length).toBeGreaterThan(0)
    for (const action of uses) expect(action, action).toMatch(/@[0-9a-f]{40}$/u)
  })
  it('publishes both images with version and commit tags', () => {
    for (const text of [
      'ghcr.io/${{ github.repository_owner }}/helm-wallet-frontend',
      'ghcr.io/${{ github.repository_owner }}/helm-wallet-node',
      'type=raw,value=${{ steps.version.outputs.value }}',
      'type=raw,value=sha-${{ github.sha }}',
    ])
      expect(WORKFLOW).toContain(text)
    expect(WORKFLOW).not.toMatch(/value=latest/)
  })
  it('publishes the correct contexts with provenance and SBOM', () => {
    expectMatch(WORKFLOW, [
      /file: docker\/frontend\/Dockerfile/,
      /context: docker\/helm-node\s*\n\s*file: Dockerfile/,
      /provenance: true/,
    ])
    for (const pattern of [
      /provenance: true/gu,
      /sbom: true/gu,
      /platforms: linux\/amd64/gu,
    ])
      expect(WORKFLOW.match(pattern)).toHaveLength(2)
  })
  it('documents digest pinning, upgrades, rollback, and revocation', () => {
    expectMatch(RELEASE, [
      /Pinning by digest/i,
      /## Upgrade/,
      /## Rollback/,
      /credential/i,
      /history rewrite/i,
    ])
  })
  it('documents the revised-network fresh-volume cutover and rollback', () => {
    expect(RELEASE).toContain('helm-v03-data')
    expect(RELEASE).toContain('HELM_GOSSIP_NAMESPACE')
    expect(RELEASE).toContain('storage_profile_mismatch')
    expectMatch(RELEASE, [
      /existing `\.env`/i,
      /override Compose defaults/i,
      /IndexedDB v5|v5 database/i,
      /credited work/i,
    ])
    expect(RELEASE).not.toMatch(/delete only .*index\.db|requires? a reindex/i)
  })
})
