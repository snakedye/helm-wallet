import { useCallback } from 'react'

import { useApp } from '../../app/appContext'
import { Icon } from '../../app/icons'
import { useViewRefresh } from '../../app/refresh'
import { Card } from '../../app/ui'
import { CONNECTION_STATE_LABEL } from './connectionPresentation'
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

        <aside className="grid min-w-0 gap-4">
          <Card
            role="region"
            aria-labelledby="node-technical-details-heading"
          >
            <h3
              id="node-technical-details-heading"
              className="text-[15px] font-semibold"
            >
              Node technical details
            </h3>
            <dl
              aria-busy={nodeConnection === 'checking'}
              className="mt-3 grid gap-3 text-[13px]"
            >
              <div className="min-w-0">
                <dt className="text-muted">Profile</dt>
                <dd className="mt-0.5 font-medium break-words">
                  {selectedProfile?.name ?? 'None selected'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">
                  {selectedProfile?.dedicated ? 'Network label' : 'Network label (yours)'}
                </dt>
                <dd className="mt-0.5 break-words">
                  {selectedProfile?.networkLabel ?? 'Not set'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">Connection</dt>
                <dd className="mt-0.5">
                  {CONNECTION_STATE_LABEL[nodeConnection]}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">Gossip namespace</dt>
                <dd className="mt-0.5 font-mono text-[13px] break-all">
                  {nodeInfo ? nodeInfo.network_name || 'Not configured' : 'Not loaded'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">Network ID</dt>
                <dd className="mt-0.5 font-mono text-[13px] break-all">
                  {nodeInfo?.network_id ?? 'Not loaded'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">Genesis hash</dt>
                <dd className="mt-0.5 font-mono text-[13px] break-all">
                  {nodeInfo?.genesis_hash ?? 'Not loaded'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">Cumulative work</dt>
                <dd className="mt-0.5 font-mono text-[13px] break-all">
                  {nodeInfo?.cumulative_work.toString() ?? 'Not loaded'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">Tip solved difficulty</dt>
                <dd className="mt-0.5 tabular-nums">
                  {nodeInfo === null
                    ? 'Not loaded'
                    : nodeInfo.tip_solved_difficulty.toString()}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">Tip announced difficulty</dt>
                <dd className="mt-0.5 tabular-nums">
                  {nodeInfo === null
                    ? 'Not loaded'
                    : nodeInfo.tip_announced_difficulty.toString()}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">Tip height</dt>
                <dd className="mt-0.5 tabular-nums">
                  {nodeInfo === null
                    ? 'Not loaded'
                    : nodeInfo.tip_height.toString()}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">Tip hash</dt>
                <dd className="mt-0.5 font-mono text-[13px] break-all">
                  {nodeInfo?.tip_hash ?? 'Not loaded'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted">Peers</dt>
                <dd className="mt-0.5">
                  {nodeInfo === null ? (
                    'Not loaded'
                  ) : (
                    <>
                      <span className="tabular-nums">
                        {nodeInfo.peers.length}
                      </span>
                      {nodeInfo.peers.length > 0 ? (
                        <span className="mt-1 block font-mono text-[12px] break-all text-muted">
                          {nodeInfo.peers.join(', ')}
                        </span>
                      ) : null}
                    </>
                  )}
                </dd>
              </div>
            </dl>
          </Card>

          <Card>
            <h3 className="text-[15px] font-semibold">Trust limits</h3>
            <p className="mt-2 text-[13px] leading-5 text-muted">
              A node can lie about balances and confirmations, and it can see
              the addresses you query and the payments you submit. Signing stays
              in this browser. The network label is yours; the reported network
              identity is the node's assertion.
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
