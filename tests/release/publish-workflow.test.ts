import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const WORKFLOW = readFileSync(
  resolve(process.cwd(), '.github/workflows/publish.yaml'),
  'utf8',
)
const RELEASE = readFileSync(
  resolve(process.cwd(), 'docs/release.md'),
  'utf8',
)

describe('publishing workflow', () => {
  it('publishes only on version tags or explicit manual dispatch', () => {
    expect(WORKFLOW).toMatch(/tags:\s*\n\s*-\s*'v\*'/)
    expect(WORKFLOW).toContain('workflow_dispatch:')
    expect(WORKFLOW).not.toContain('pull_request_target')
    expect(WORKFLOW).not.toMatch(/push:\s*\n\s*branches:/)
  })

  it('uses minimal permissions and a versioned GHCR login', () => {
    expect(WORKFLOW).toMatch(/permissions:\s*\n\s*contents: read\s*\n\s*packages: write/)
    expect(WORKFLOW).not.toContain('write-all')
    expect(WORKFLOW).toContain('registry: ghcr.io')
    expect(WORKFLOW).toContain('secrets.GITHUB_TOKEN')
  })

  it('pins every action to a full commit SHA', () => {
    const uses = [...WORKFLOW.matchAll(/uses:\s*([^\s#]+)/gu)].map(
      (match) => match[1]!,
    )
    expect(uses.length).toBeGreaterThan(0)
    for (const action of uses) {
      expect(action, action).toMatch(/@[0-9a-f]{40}$/u)
    }
  })

  it('publishes both images with version and commit tags', () => {
    expect(WORKFLOW).toContain(
      'ghcr.io/${{ github.repository_owner }}/helm-wallet-frontend',
    )
    expect(WORKFLOW).toContain(
      'ghcr.io/${{ github.repository_owner }}/helm-wallet-node',
    )
    expect(WORKFLOW).toContain('type=raw,value=${{ steps.version.outputs.value }}')
    expect(WORKFLOW).toContain('type=raw,value=sha-${{ github.sha }}')
    expect(WORKFLOW).not.toMatch(/value=latest/)
  })

  it('publishes the correct contexts with provenance and SBOM', () => {
    expect(WORKFLOW).toContain('file: docker/frontend/Dockerfile')
    expect(WORKFLOW).toMatch(/context: docker\/helm-node\s*\n\s*file: Dockerfile/)
    expect(WORKFLOW.match(/provenance: true/gu)).toHaveLength(2)
    expect(WORKFLOW.match(/sbom: true/gu)).toHaveLength(2)
    expect(WORKFLOW.match(/platforms: linux\/amd64/gu)).toHaveLength(2)
  })

  it('documents digest pinning, upgrades, rollback, and revocation', () => {
    expect(RELEASE).toMatch(/Pinning by digest/i)
    expect(RELEASE).toMatch(/## Upgrade/)
    expect(RELEASE).toMatch(/## Rollback/)
    expect(RELEASE).toMatch(/credential/i)
    expect(RELEASE).toMatch(/history rewrite/i)
  })

  it('documents the revised-network fresh-volume cutover and rollback', () => {
    expect(RELEASE).toContain('helm-revised-data')
    expect(RELEASE).toMatch(/old `helm-data`/i)
    expect(RELEASE).toContain('helm-revised-pilot-v1')
    expect(RELEASE).toContain('HELM_NETWORK_PROFILE')
    expect(RELEASE).toContain('storage_profile_mismatch')
    expect(RELEASE).toMatch(/existing `\.env`/i)
    expect(RELEASE).toMatch(/override Compose defaults/i)
    expect(RELEASE).toMatch(/IndexedDB v5|v5 database/i)
    expect(RELEASE).toMatch(/credited work/i)
    expect(RELEASE).not.toMatch(/delete only .*index\.db|requires? a reindex/i)
  })
})
