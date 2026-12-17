import { useEffect, useId, useRef, useState } from 'react'

import { useApp } from '../../app/appContext'
import type { NodeProfileProbe } from '../../app/appContext'
import { Icon } from '../../app/icons'
import { Badge, Button, Card, InlineNotice } from '../../app/ui'
import { HELM_03_BINDING } from '../../lib/helm/schemas'
import type { NetworkBinding, NodeProfile } from '../../lib/helm/types'
import { ConnectionStatus } from './ConnectionStatus'
import { NodeProfileForm } from './NodeProfileForm'
import type { NodeProfileFormInput } from './NodeProfileForm'

function BindingDetails({ binding }: { binding: NetworkBinding }) {
  return (
    <dl className="mt-1.5 grid gap-1.5 text-xs">
      <div className="grid gap-0.5 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:gap-3">
        <dt className="text-muted">Network ID</dt>
        <dd className="min-w-0 font-mono break-all text-ink">
          {binding.networkId}
        </dd>
      </div>
      <div className="grid gap-0.5 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:gap-3">
        <dt className="text-muted">Genesis hash</dt>
        <dd className="min-w-0 font-mono break-all text-ink">
          {binding.genesisHash}
        </dd>
      </div>
    </dl>
  )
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
  const [editingProfile, setEditingProfile] = useState<NodeProfile | null>(
    null,
  )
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
    if (mode !== 'none') {
      return
    }
    const target = formReturnFocusRef.current
    if (target === null) {
      return
    }
    formReturnFocusRef.current = null
    if (target.kind === 'add') {
      addButtonRef.current?.focus()
    } else {
      editButtonRefs.current.get(target.id)?.focus()
    }
  }, [mode])

  useEffect(() => {
    if (networkReview === null) {
      const profileId = restoreConfirmFocusRef.current
      if (profileId !== null) {
        restoreConfirmFocusRef.current = null
        confirmButtonRefs.current.get(profileId)?.focus()
      }
      return
    }
    networkReviewHeadingRef.current?.focus()
  }, [networkReview])

  async function handleSelect(id: string): Promise<void> {
    setActionError(null)
    try {
      await selectProfile(id)
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : 'The node profile could not be selected.',
      )
    }
  }

  async function handleSave(input: NodeProfileFormInput): Promise<void> {
    if (mode === 'edit') {
      if (editingProfile === null) {
        setMode('none')
        return
      }
      await saveProfile({
        id: editingProfile.id,
        ...input,
        expectedProfile: editingProfile,
      })
    } else {
      await saveProfile(input)
    }
    setMode('none')
    setEditingProfile(null)
    setActionError(null)
  }

  function confirmationErrorMessage(error: unknown): string {
    return error instanceof Error && error.message.trim().length > 0
      ? error.message
      : 'The node network could not be confirmed.'
  }

  async function handleStartConfirmNetwork(profile: NodeProfile): Promise<void> {
    setActionError(null)
    setProbingId(profile.id)
    setNetworkReview(null)
    try {
      const probe = await probeProfile({ baseUrl: profile.baseUrl })
      setNetworkReview({ profileId: profile.id, probe })
    } catch (error) {
      setActionError(confirmationErrorMessage(error))
    } finally {
      setProbingId(null)
    }
  }

  async function handleConfirmNetworkBinding(
    profile: NodeProfile,
  ): Promise<void> {
    setConfirmingId(profile.id)
    setActionError(null)
    try {
      if (
        networkReview === null ||
        networkReview.profileId !== profile.id
      ) {
        return
      }
      await confirmProfileNetwork(
        profile.id,
        networkReview.probe.binding,
      )
      setNetworkReview(null)
    } catch (error) {
      setNetworkReview(null)
      setActionError(confirmationErrorMessage(error))
    } finally {
      setConfirmingId(null)
    }
  }

  function handleCancelNetworkReview(profileId: string): void {
    restoreConfirmFocusRef.current = profileId
    setNetworkReview(null)
    setActionError(null)
  }

  async function handleDelete(): Promise<void> {
    if (pendingDelete === null) {
      return
    }
    setBusy(true)
    setActionError(null)
    try {
      await deleteProfile(pendingDelete.id)
      setPendingDelete(null)
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : 'The node profile could not be deleted.',
      )
    } finally {
      setBusy(false)
    }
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
            Choose the dedicated node or add a custom revised Helm node.
            Profiles are selected at runtime and never compiled into the
            frontend. Custom profiles must confirm their reported network before
            use.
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
              const binding: NetworkBinding | undefined = builtIn
                ? (profile.network ?? { ...HELM_03_BINDING })
                : profile.network
              const isBound = binding !== undefined
              const bindingId = `${bindingIdPrefix}-${index}-network-binding`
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
                          onChange={() => {
                            void handleSelect(profile.id)
                          }}
                          aria-describedby={bindingId}
                        />
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-2 font-medium">
                            {profile.name}
                            {builtIn ? (
                              <Badge tone="accent" dot>
                                Built in
                              </Badge>
                            ) : isBound ? (
                              <Badge tone="success" dot>
                                Network confirmed
                              </Badge>
                            ) : (
                              <Badge tone="warning" dot>
                                Network not confirmed
                              </Badge>
                            )}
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
                        {builtIn ? (
                          <>
                            <p className="text-xs font-medium text-muted">
                              Built-in network binding (read-only)
                            </p>
                            <BindingDetails
                              binding={binding ?? { ...HELM_03_BINDING }}
                            />
                          </>
                        ) : isBound && binding !== undefined ? (
                          <>
                            <p className="text-xs font-medium text-muted">
                              Confirmed network binding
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
                        {!isBound && networkReview?.profileId !== profile.id ? (
                          <Button
                            ref={(node) => {
                              if (node === null) {
                                confirmButtonRefs.current.delete(profile.id)
                              } else {
                                confirmButtonRefs.current.set(profile.id, node)
                              }
                            }}
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={probingId === profile.id}
                            onClick={() => {
                              void handleStartConfirmNetwork(profile)
                            }}
                          >
                            <Icon name="check" size={14} />
                            {probingId === profile.id
                              ? 'Checking node…'
                              : 'Confirm network'}
                          </Button>
                        ) : null}
                        <Button
                          ref={(node) => {
                            if (node === null) {
                              editButtonRefs.current.delete(profile.id)
                            } else {
                              editButtonRefs.current.set(profile.id, node)
                            }
                          }}
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            formReturnFocusRef.current = {
                              kind: 'edit',
                              id: profile.id,
                            }
                            setEditingProfile(profile)
                            setMode('edit')
                            setActionError(null)
                          }}
                        >
                          <Icon name="pencil" size={14} />
                          Edit
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="danger"
                          onClick={() => {
                            setPendingDelete(profile)
                            setActionError(null)
                          }}
                        >
                          <Icon name="trash" size={14} />
                          Delete
                        </Button>
                      </div>
                    )}
                  </div>

                  {networkReview !== null &&
                  networkReview.profileId === profile.id ? (
                    <div
                      role="group"
                      aria-labelledby={`${bindingIdPrefix}-network-review`}
                      className="mt-4 min-w-0 rounded-[10px] border border-line bg-surface p-4"
                    >
                      <h4
                        id={`${bindingIdPrefix}-network-review`}
                        ref={networkReviewHeadingRef}
                        tabIndex={-1}
                        className="text-sm font-semibold"
                      >
                        Review network binding
                      </h4>
                      <p className="mt-1 text-sm leading-5 text-muted">
                        Confirm the network this node reports before binding the
                        profile. The wallet probes the node again when you save
                        the binding.
                      </p>
                      {networkReview.probe.info.syncing ? (
                        <p className="mt-2 text-sm leading-5 text-warning">
                          The node reports it is syncing. Network identity can be
                          confirmed, but balances and payments stay blocked until
                          sync finishes.
                        </p>
                      ) : null}
                      <dl className="mt-3 grid gap-2 text-sm">
                        <div className="min-w-0">
                          <dt className="text-xs text-muted">Gossip namespace</dt>
                          <dd className="mt-0.5 font-mono text-xs break-all">
                            {networkReview.probe.info.network_name || 'Not configured'}
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-xs text-muted">Network ID</dt>
                          <dd className="mt-0.5 font-mono text-xs break-all">
                            {networkReview.probe.binding.networkId}
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-xs text-muted">Genesis hash</dt>
                          <dd className="mt-0.5 font-mono text-xs break-all">
                            {networkReview.probe.binding.genesisHash}
                          </dd>
                        </div>
                      </dl>
                      <div className="mt-4 flex flex-wrap gap-2">
                        <Button
                          type="button"
                          onClick={() => {
                            void handleConfirmNetworkBinding(profile)
                          }}
                          disabled={confirmingId === profile.id}
                        >
                          {confirmingId === profile.id
                            ? 'Saving…'
                            : 'Confirm and bind'}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => handleCancelNetworkReview(profile.id)}
                          disabled={confirmingId === profile.id}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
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
                onClick={() => {
                  void handleDelete()
                }}
                disabled={busy}
              >
                {busy ? 'Deleting…' : 'Delete profile'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setPendingDelete(null)}
                disabled={busy}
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

      <p className="border-t border-line p-5 text-sm text-muted">
        A node operator can observe the addresses you query and the transactions
        you submit. A malicious node can lie about balances and confirmations.
      </p>
    </Card>
  )
}
