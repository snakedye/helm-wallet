import { useCallback } from 'react'
import type { ReactNode } from 'react'

import { useApp } from '../../app/appContext'
import { HelpTip } from '../../app/HelpTip'
import { useViewRefresh } from '../../app/refresh'
import { Card } from '../../app/ui'
import { CONNECTION_STATE_LABEL } from './connectionPresentation'
import { NodeSettings } from './NodeSettings'

function Detail({
  label,
  className,
  children,
}: {
  label: string
  className?: string
  children: ReactNode
}) {
  return (
    <div className="min-w-0">
      <dt className="text-muted">{label}</dt>
      <dd className={`mt-0.5 ${className ?? ''}`}>{children}</dd>
    </div>
  )
}

/**
 * Advanced-only surface. Wallet mode never links here; Settings turns it on.
 * Node labels, URLs, hashes, and trust limits are allowed to be visible here.
 */
export function NodeView() {
  const { selectedProfile, nodeInfo, nodeConnection, checkConnection } =
    useApp()
  const runRefresh = useCallback(
    async () => checkConnection(),
    [checkConnection],
  )
  useViewRefresh('node', {
    label: 'Check connection',
    run: runRefresh,
    busy: nodeConnection === 'checking',
  })
  const mono = 'font-mono text-[13px] break-all'
  const numeric = (value: bigint | number | undefined) =>
    nodeInfo === null || value === undefined ? 'Not loaded' : value.toString()
  return (
    <div className="grid gap-6">
      <h2 className="text-[26px] font-semibold tracking-[-0.025em]">
        Node connection
      </h2>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <NodeSettings />
        <aside className="grid min-w-0 gap-4">
          <Card role="region" aria-labelledby="node-technical-details-heading">
            <div className="relative flex items-center justify-between">
              <h3
                id="node-technical-details-heading"
                className="text-[15px] font-semibold"
              >
                Node details
              </h3>
              <HelpTip label="Node trust limits">
                A connection check verifies that the node returned a compatible
                response. The node can misreport balances, confirmations, and
                network identity. It sees queried addresses and submitted
                payments. Signing stays in this browser. Custom network labels
                are for display.
              </HelpTip>
            </div>
            <dl
              aria-busy={nodeConnection === 'checking'}
              className="mt-3 grid gap-3 text-[13px]"
            >
              <Detail label="Profile" className="font-medium break-words">
                {selectedProfile?.name ?? 'None selected'}
              </Detail>
              <Detail
                label={
                  selectedProfile?.dedicated
                    ? 'Network label'
                    : 'Network label (yours)'
                }
                className="break-words"
              >
                {selectedProfile?.networkLabel ?? 'Not set'}
              </Detail>
              <Detail label="Connection">
                {CONNECTION_STATE_LABEL[nodeConnection]}
              </Detail>
              <Detail label="Gossip namespace" className={mono}>
                {nodeInfo
                  ? nodeInfo.network_name || 'Not configured'
                  : 'Not loaded'}
              </Detail>
              <Detail label="Network ID" className={mono}>
                {nodeInfo?.network_id ?? 'Not loaded'}
              </Detail>
              <Detail label="Genesis hash" className={mono}>
                {nodeInfo?.genesis_hash ?? 'Not loaded'}
              </Detail>
              <Detail label="Cumulative work" className={mono}>
                {nodeInfo?.cumulative_work.toString() ?? 'Not loaded'}
              </Detail>
              <Detail label="Tip solved difficulty" className="tabular-nums">
                {numeric(nodeInfo?.tip_solved_difficulty)}
              </Detail>
              <Detail label="Tip announced difficulty" className="tabular-nums">
                {numeric(nodeInfo?.tip_announced_difficulty)}
              </Detail>
              <Detail label="Tip height" className="tabular-nums">
                {numeric(nodeInfo?.tip_height)}
              </Detail>
              <Detail label="Tip hash" className={mono}>
                {nodeInfo?.tip_hash ?? 'Not loaded'}
              </Detail>
              <Detail label="Peers">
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
              </Detail>
            </dl>
          </Card>
        </aside>
      </div>
    </div>
  )
}
