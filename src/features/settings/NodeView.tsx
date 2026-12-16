import { useCallback } from 'react'

import { useApp } from '../../app/appContext'
import { Icon } from '../../app/icons'
import { useViewRefresh } from '../../app/refresh'
import { Card } from '../../app/ui'
import { NodeSettings } from './NodeSettings'

/**
 * Advanced-only surface. Wallet mode never links here; Settings turns it on.
 * Node labels, URLs, hashes, and trust limits are allowed to be visible here.
 */
export function NodeView() {
  const {
    selectedProfile,
    nodeInfo,
    nodeConnection,
    nodeSyncing,
    nodeError,
    checkConnection,
  } = useApp()

  const runRefresh = useCallback(async () => {
    await checkConnection()
  }, [checkConnection])

  useViewRefresh('node', {
    label: 'Check connection',
    run: runRefresh,
    busy: nodeConnection === 'checking',
  })

  return (
    <div className="grid gap-6">
      <div className="max-w-3xl">
        <p className="flex items-center gap-2 text-[12px] font-medium text-muted">
          <Icon name="node" size={14} />
          Advanced
        </p>
        <h2 className="mt-1 text-[26px] font-semibold tracking-[-0.025em]">
          Node connection
        </h2>
        <p className="mt-2 text-[14px] leading-6 text-muted">
          Choose the node the wallet reads from and inspect its diagnostics.
          Wallet screens stay free of this detail unless Advanced mode is on.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <NodeSettings />

        <aside className="grid gap-4">
          <Card>
            <h3 className="text-[15px] font-semibold">Current node</h3>
            <dl
              aria-busy={nodeConnection === 'checking'}
              className="mt-3 grid gap-3 text-[13px]"
            >
              <div>
                <dt className="text-muted">Profile</dt>
                <dd className="mt-0.5 font-medium">
                  {selectedProfile?.name ?? 'None selected'}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Network label (yours)</dt>
                <dd className="mt-0.5">
                  {selectedProfile?.networkLabel ?? 'Not set'}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Connection</dt>
                <dd className="mt-0.5">{nodeConnection}</dd>
              </div>
              <div>
                <dt className="text-muted">Health</dt>
                <dd className="mt-0.5">
                  {nodeInfo === null ? 'Not loaded' : nodeInfo.status}
                  {nodeSyncing ? ' · syncing' : ''}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Tip height</dt>
                <dd className="mt-0.5 tabular-nums">
                  {nodeInfo === null ? 'Not loaded' : nodeInfo.tip_height.toString()}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Tip hash</dt>
                <dd className="mt-0.5 font-mono text-[13px] break-all">
                  {nodeInfo?.tip_hash ?? 'Not loaded'}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Peers</dt>
                <dd className="mt-0.5 tabular-nums">
                  {nodeInfo === null ? 'Not loaded' : nodeInfo.peers.length}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Cumulative work</dt>
                <dd className="mt-0.5 font-mono text-[13px] break-all">
                  {nodeInfo?.cumulative_work.toString() ?? 'Not loaded'}
                </dd>
              </div>
            </dl>
            {nodeError === null ? null : (
              <p className="mt-3 text-[13px] leading-5 text-warning">
                {nodeError}
              </p>
            )}
            {nodeConnection === 'quarantined' ? (
              <div className="mt-3 rounded-[10px] border border-warning/30 bg-warning-soft px-3 py-2.5 text-[13px] leading-5 text-warning">
                <p className="font-medium">Manual reindex required</p>
                <p className="mt-0.5">
                  Stop the node, delete only the index database
                  (<code className="font-mono text-[13px]">index.db</code>)
                  inside the node data volume, then restart it and let it
                  resync from peers. The ledger and node key stay in place. The
                  wallet never deletes node data automatically.
                </p>
                <a
                  href="https://github.com/ETS-Blockchain/helm-wallet/blob/main/docs/troubleshooting.md"
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1.5 inline-flex min-h-11 items-center font-semibold underline-offset-2 hover:underline"
                >
                  Reindex guide
                </a>
              </div>
            ) : null}
          </Card>

          <Card>
            <h3 className="text-[15px] font-semibold">Trust limits</h3>
            <p className="mt-2 text-[13px] leading-5 text-muted">
              A node can lie about balances and confirmations, and it can see
              the addresses you query and the payments you submit. Signing stays
              in this browser. The network label is yours; the Helm API does not
              prove chain identity.
            </p>
            <a
              href="#/settings"
              className="mt-3 inline-flex min-h-11 items-center gap-2 text-[13px] font-medium text-accent"
            >
              Settings
              <Icon name="chevron-right" size={14} />
            </a>
          </Card>
        </aside>
      </div>
    </div>
  )
}
