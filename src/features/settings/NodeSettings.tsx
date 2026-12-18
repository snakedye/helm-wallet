import { useEffect, useId, useRef, useState } from 'react'

import { useApp } from '../../app/appContext'
import type { NodeProfileProbe } from '../../app/appContext'
import { Icon } from '../../app/icons'
import { Badge, Button, Card, InlineNotice } from '../../app/ui'
import { HELM_03_BINDING } from '../../lib/helm/schemas'
import type { NodeProfile } from '../../lib/helm/types'
import { ConnectionStatus } from './ConnectionStatus'
import { NodeProfileForm } from './NodeProfileForm'
import type { NodeProfileFormInput } from './NodeProfileForm'
import { errorMessage } from './errorMessage'
import { BindingDetails, NetworkReviewCard } from './networkBindingUi'

function refFor(refs: Map<string, HTMLButtonElement>, id: string) {
  return (node: HTMLButtonElement | null) => {
    if (node === null) refs.delete(id)
    else refs.set(id, node)
  }
}
export function NodeSettings() {
  const {
    profiles,
    dedicatedProfile,
    selectedProfileId,
    selectedProfile,
    selectProfile,
    probeProfile,
    saveProfile,
    confirmProfileNetwork,
    deleteProfile,
    nodeConnection,
    nodeInfo,
    nodeError,
    online,
  } = useApp()
  const [mode, setMode] = useState<'none' | 'add' | 'edit'>('none')
  const [editingProfile, setEditingProfile] = useState<NodeProfile | null>(null)
  const [pendingDelete, setPendingDelete] = useState<NodeProfile | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [probingId, setProbingId] = useState<string | null>(null)
  const [networkReview, setNetworkReview] = useState<{
    profileId: string
    probe: NodeProfileProbe
  } | null>(null)
  const bindingIdPrefix = useId()
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const editButtonRefs = useRef(new Map<string, HTMLButtonElement>())
  const confirmButtonRefs = useRef(new Map<string, HTMLButtonElement>())
  const formReturnFocusRef = useRef<
    { kind: 'add' } | { kind: 'edit'; id: string } | null
  >(null)
  const networkReviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const restoreConfirmFocusRef = useRef<string | null>(null)

  useEffect(() => {
    if (mode !== 'none') return
    const target = formReturnFocusRef.current
    formReturnFocusRef.current = null
    if (target?.kind === 'add') addButtonRef.current?.focus()
    else if (target != null) editButtonRefs.current.get(target.id)?.focus()
  }, [mode])
  useEffect(() => {
    if (networkReview !== null) return networkReviewHeadingRef.current?.focus()
    const profileId = restoreConfirmFocusRef.current
    restoreConfirmFocusRef.current = null
    if (profileId !== null) confirmButtonRefs.current.get(profileId)?.focus()
  }, [networkReview])
  async function runAction(
    action: () => Promise<void>,
    fallback: string,
  ): Promise<void> {
    setActionError(null)
    try {
      await action()
    } catch (error) {
      setActionError(errorMessage(error, fallback))
    }
  }
  async function handleSelect(id: string): Promise<void> {
    await runAction(
      () => selectProfile(id),
      'The node profile could not be selected.',
    )
  }
  async function handleSave(input: NodeProfileFormInput): Promise<void> {
    if (mode === 'edit' && editingProfile === null) return setMode('none')
    await (mode === 'edit' && editingProfile !== null
      ? saveProfile({
          id: editingProfile.id,
          ...input,
          expectedProfile: editingProfile,
        })
      : saveProfile(input))
    setMode('none')
    setEditingProfile(null)
    setActionError(null)
  }
  async function handleStartConfirmNetwork(
    profile: NodeProfile,
  ): Promise<void> {
    setProbingId(profile.id)
    setNetworkReview(null)
    await runAction(async () => {
      setNetworkReview({
        profileId: profile.id,
        probe: await probeProfile({ baseUrl: profile.baseUrl }),
      })
    }, 'The node network could not be confirmed.')
    setProbingId(null)
  }
  async function handleConfirmNetworkBinding(
    profile: NodeProfile,
  ): Promise<void> {
    setConfirmingId(profile.id)
    setActionError(null)
    const review = networkReview
    if (review !== null && review.profileId === profile.id) {
      await runAction(async () => {
        try {
          await confirmProfileNetwork(profile.id, review.probe.binding)
        } finally {
          setNetworkReview(null)
        }
      }, 'The node network could not be confirmed.')
    }
    setConfirmingId(null)
  }
  function handleCancelNetworkReview(profileId: string): void {
    restoreConfirmFocusRef.current = profileId
    setNetworkReview(null)
    setActionError(null)
  }
  async function handleDelete(): Promise<void> {
    if (pendingDelete === null) return
    setBusy(true)
    await runAction(async () => {
      await deleteProfile(pendingDelete.id)
      setPendingDelete(null)
    }, 'The node profile could not be deleted.')
    setBusy(false)
  }
  function startEdit(profile: NodeProfile): void {
    formReturnFocusRef.current = { kind: 'edit', id: profile.id }
    setEditingProfile(profile)
    setMode('edit')
    setActionError(null)
  }
  function askDelete(profile: NodeProfile): void {
    setPendingDelete(profile)
    setActionError(null)
  }
  return (
    <Card padding="none">
      <div className="flex flex-wrap items-start justify-between gap-3 p-5">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-[9px] bg-surface-muted text-accent">
              <Icon name="node" size={17} />
            </span>
            <h2 className="text-lg font-semibold tracking-[-0.01em]">
              Node profiles
            </h2>
          </div>
          <p className="mt-2 max-w-xl text-sm text-muted">
            Confirm the network before using a custom profile.
          </p>
        </div>
        {mode === 'none' ? (
          <Button
            ref={addButtonRef}
            type="button"
            size="sm"
            onClick={() => {
              formReturnFocusRef.current = { kind: 'add' }
              setMode('add')
              setEditingProfile(null)
            }}
          >
            <Icon name="plus" size={15} />
            Add node profile
          </Button>
        ) : null}
      </div>
      {actionError === null ? null : (
        <div className="px-5 pb-5">
          <InlineNotice tone="danger">{actionError}</InlineNotice>
        </div>
      )}
      <fieldset className="border-t border-line">
        <legend className="sr-only">Select a node profile</legend>
        {profiles.length === 0 ? (
          <div className="p-5">
            <p className="text-sm text-muted">
              No node profile is configured. Add one to prepare payments.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {profiles.map((profile, index) => {
              const builtIn =
                profile.dedicated || profile.id === dedicatedProfile?.id
              const binding = builtIn
                ? (profile.network ?? { ...HELM_03_BINDING })
                : profile.network
              const isBound = binding !== undefined
              const bindingId = `${bindingIdPrefix}-${index}-network-binding`
              const status = builtIn
                ? (['accent', 'Built in'] as const)
                : isBound
                  ? (['success', 'Network confirmed'] as const)
                  : (['warning', 'Network not confirmed'] as const)
              const bindingLabel = builtIn
                ? 'Built-in network binding (read-only)'
                : isBound
                  ? 'Confirmed network binding'
                  : null
              const reviewOpen =
                networkReview !== null && networkReview.profileId === profile.id
              const confirming = confirmingId === profile.id
              return (
                <li key={profile.id} className="p-4 sm:p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start">
                    <div className="min-w-0 flex-1">
                      <label className="flex min-h-11 min-w-0 items-start gap-3">
                        <input
                          type="radio"
                          name="node-profile"
                          className="mt-1 size-5 accent-[var(--accent)]"
                          checked={profile.id === selectedProfileId}
                          aria-describedby={bindingId}
                          onChange={() => void handleSelect(profile.id)}
                        />
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-2 font-medium">
                            {profile.name}
                            <Badge tone={status[0]} dot>
                              {status[1]}
                            </Badge>
                          </span>
                          <span className="mt-1 block font-mono text-xs break-all text-muted">
                            {profile.baseUrl}
                          </span>
                          <span className="mt-1 block text-sm text-muted">
                            Network label: {profile.networkLabel}
                            {builtIn ? null : ' (user-assigned)'}
                          </span>
                        </span>
                      </label>
                      <div id={bindingId} className="mt-3 min-w-0 sm:ml-8">
                        {bindingLabel !== null && binding !== undefined ? (
                          <>
                            <p className="text-xs font-medium text-muted">
                              {bindingLabel}
                            </p>
                            <BindingDetails binding={binding} />
                          </>
                        ) : (
                          <p className="text-sm leading-5 text-muted">
                            Confirm this node's reported network before balances
                            and payments use the profile.
                          </p>
                        )}
                      </div>
                    </div>
                    {builtIn ? null : (
                      <div className="flex flex-wrap gap-2 sm:ml-auto sm:justify-end">
                        {!isBound && !reviewOpen ? (
                          <Button
                            ref={refFor(confirmButtonRefs.current, profile.id)}
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={probingId === profile.id}
                            onClick={() =>
                              void handleStartConfirmNetwork(profile)
                            }
                          >
                            <Icon name="check" size={14} />
                            {probingId === profile.id
                              ? 'Checking node…'
                              : 'Confirm network'}
                          </Button>
                        ) : null}
                        <Button
                          ref={refFor(editButtonRefs.current, profile.id)}
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => startEdit(profile)}
                        >
                          <Icon name="pencil" size={14} />
                          Edit
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="danger"
                          onClick={() => askDelete(profile)}
                        >
                          <Icon name="trash" size={14} />
                          Delete
                        </Button>
                      </div>
                    )}
                  </div>
                  {reviewOpen ? (
                    <NetworkReviewCard
                      title="Review network binding"
                      titleId={`${bindingIdPrefix}-network-review`}
                      headingRef={networkReviewHeadingRef}
                      description="Confirm the network this node reports before binding the profile. The wallet probes the node again when you save the binding."
                      networkName={networkReview.probe.info.network_name}
                      binding={networkReview.probe.binding}
                      syncing={networkReview.probe.info.syncing}
                      className="mt-4"
                    >
                      <div className="mt-4 flex flex-wrap gap-2">
                        <Button
                          type="button"
                          disabled={confirming}
                          onClick={() =>
                            void handleConfirmNetworkBinding(profile)
                          }
                        >
                          {confirming ? 'Saving…' : 'Confirm and bind'}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={confirming}
                          onClick={() => handleCancelNetworkReview(profile.id)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </NetworkReviewCard>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </fieldset>
      {pendingDelete === null ? null : (
        <div className="border-t border-line p-5">
          <InlineNotice tone="warning">
            <p>
              Delete the node profile “{pendingDelete.name}”? Cached data for
              this profile becomes stale.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={() => void handleDelete()}
              >
                {busy ? 'Deleting…' : 'Delete profile'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => setPendingDelete(null)}
              >
                Cancel
              </Button>
            </div>
          </InlineNotice>
        </div>
      )}
      {mode === 'none' ? null : (
        <div className="border-t border-line p-5">
          <div className="rounded-[12px] border border-line bg-surface-muted/40 p-4">
            <h3 className="text-sm font-semibold">
              {mode === 'edit' ? 'Edit node profile' : 'Add node profile'}
            </h3>
            <div className="mt-3">
              <NodeProfileForm
                key={editingProfile?.id ?? 'new'}
                initial={editingProfile ?? undefined}
                submitLabel={mode === 'edit' ? 'Save profile' : 'Add profile'}
                probeProfile={probeProfile}
                onSubmit={handleSave}
                onCancel={() => {
                  setMode('none')
                  setEditingProfile(null)
                }}
              />
            </div>
          </div>
        </div>
      )}
      <div className="border-t border-line p-5">
        <div className="flex items-center gap-2">
          <Icon name="activity" size={15} className="text-muted" />
          <h3 className="text-sm font-semibold">Connection status</h3>
        </div>
        <p className="mt-1 text-sm text-muted">
          Selected: {selectedProfile?.name ?? 'None'}
        </p>
        <div className="mt-3">
          <ConnectionStatus
            profile={selectedProfile}
            state={nodeConnection}
            info={nodeInfo}
            error={nodeError}
            online={online}
          />
        </div>
      </div>
    </Card>
  )
}
