import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()

export const HELM_REVISION_COMMIT =
  '05a11642ef1e509bcdb920bfae75e18c26c4f15e'
const PREVIOUS_COMMITS = [
  '6d695d0eb96af84a1e0346c31205b029287e8c47',
  '8b73c52b6f42b9fa6ea41b6012f209a6bda60f88',
  '6a1a712be218500a1b06c13e22eef3ec1686ab8c',
  '198fbc25c2b1468e8162271528e00b5453b7714e',
]

// Runtime, deployment, documentation, and configuration pins owned by this
// compatibility release. The differential oracle and funded integration suites
// update their own pins alongside their protocol/runtime changes.
const PINNED_FILES = [
  'AGENTS.md',
  'README.md',
  'compose.yaml',
  'docker/helm-node/Dockerfile',
  'docker/frontend/Dockerfile',
  'docs/glossary.md',
  'tests/docker/images.test.mjs',
  'tests/docker/compose-config.test.mjs',
  'tests/server/startup.test.ts',
] as const

function read(path: string): string {
  return readFileSync(resolve(ROOT, path), 'utf8')
}

describe('Helm revision pin consistency', () => {
  it.each(PINNED_FILES)('%s names the pinned commit', (path) => {
    expect(read(path)).toContain(HELM_REVISION_COMMIT)
  })

  it.each(PINNED_FILES)('%s keeps no previous pin', (path) => {
    const contents = read(path)
    for (const commit of PREVIOUS_COMMITS) {
      expect(contents, `${path} still references ${commit}`).not.toContain(
        commit,
      )
    }
  })

  it('uses one commit for the current runtime, docs, and configuration pins', () => {
    const sources = PINNED_FILES.map(read)
    const discovered = new Set<string>()
    for (const contents of sources) {
      for (const match of contents.matchAll(/\b[0-9a-f]{40}\b/gu)) {
        discovered.add(match[0])
      }
    }
    expect([...discovered]).toEqual([HELM_REVISION_COMMIT])
  })
})
