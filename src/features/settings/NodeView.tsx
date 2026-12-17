import { useCallback } from 'react'

import { useApp } from '../../app/appContext'
import { HelpTip } from '../../app/HelpTip'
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
      <h2 className="text-[26px] font-semibold tracking-[-0.025em]">
        Node connection
      </h2>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <NodeSettings />

        <aside className="grid min-w-0 gap-4">
          <Card
            role="region"
            aria-labelledby="node-technical-details-heading"
          >
            <div className="relative flex items-center justify-between">
              <h3 id="node-technical-details-heading" className="text-[15px] font-semibold">
                Node details
              </h3>
              <HelpTip label="Node trust limits">
                A connection check verifies that the node returned a compatible
                response. The node can misreport balances, confirmations, and
                network identity. It sees queried addresses and submitted payments.
                Signing stays in this browser. Custom network labels are for display.
              </HelpTip>
            </div>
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
        </aside>
      </div>
    </div>
  )
}
