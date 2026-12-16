import { useState } from 'react'

import { useApp } from '../../app/appContext'
import { Icon } from '../../app/icons'
import { Badge, Button, Card, InlineNotice } from '../../app/ui'
import type { NodeProfile } from '../../lib/helm/types'
import { ConnectionStatus } from './ConnectionStatus'
import { NodeProfileForm } from './NodeProfileForm'

export function NodeSettings() {
  const {
    profiles,
    dedicatedProfile,
    selectedProfileId,
    selectedProfile,
    selectProfile,
    saveProfile,
    deleteProfile,
    nodeConnection,
    nodeInfo,
    nodeError,
    online,
  } = useApp()

  const [mode, setMode] = useState<'none' | 'add' | 'edit'>('none')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<NodeProfile | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const editingProfile =
    mode === 'edit'
      ? (profiles.find((profile) => profile.id === editingId) ?? null)
      : null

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

  async function handleSave(input: {
    name: string
    baseUrl: string
    networkLabel: string
  }): Promise<void> {
    if (mode === 'edit' && editingProfile !== null) {
      await saveProfile({
        id: editingProfile.id,
        ...input,
        expectedProfile: editingProfile,
      })
    } else {
      await saveProfile(input)
    }
    setMode('none')
    setEditingId(null)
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
            Choose the dedicated node or a compatible node you operate. Profiles
            are selected at runtime and never compiled into the frontend.
          </p>
        </div>
        {mode === 'none' ? (
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setMode('add')
              setEditingId(null)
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
            {profiles.map((profile) => {
              const builtIn =
                profile.dedicated || profile.id === dedicatedProfile?.id
              return (
                <li key={profile.id} className="p-4 sm:p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start">
                    <label className="flex min-h-11 min-w-0 flex-1 items-start gap-3">
                      <input
                        type="radio"
                        name="node-profile"
                        className="mt-1 size-5 accent-[var(--accent)]"
                        checked={profile.id === selectedProfileId}
                        onChange={() => {
                          void handleSelect(profile.id)
                        }}
                      />
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-2 font-medium">
                          {profile.name}
                          {builtIn ? (
                            <Badge tone="accent" dot>
                              Built in
                            </Badge>
                          ) : null}
                        </span>
                        <span className="mt-1 block font-mono text-xs break-all text-muted">
                          {profile.baseUrl}
                        </span>
                        <span className="mt-1 block text-sm text-muted">
                          Network label: {profile.networkLabel} (user-assigned)
                        </span>
                      </span>
                    </label>

                    {builtIn ? null : (
                      <div className="flex gap-2 sm:ml-auto sm:justify-end">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setEditingId(profile.id)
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
                onSubmit={handleSave}
                onCancel={() => {
                  setMode('none')
                  setEditingId(null)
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
