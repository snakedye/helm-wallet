import type { NodeConnectionState } from './connection'

export const CONNECTION_STATE_TONE: Record<
  NodeConnectionState,
  'neutral' | 'success' | 'warning' | 'danger'
> = {
  idle: 'neutral',
  checking: 'neutral',
  ready: 'success',
  syncing: 'warning',
  unbound: 'warning',
  mismatch: 'warning',
  unreachable: 'danger',
  incompatible: 'warning',
  quarantined: 'warning',
}

export const CONNECTION_STATE_LABEL: Record<NodeConnectionState, string> = {
  idle: 'Not checked',
  checking: 'Checking…',
  ready: 'Ready',
  syncing: 'Syncing',
  unbound: 'Network not confirmed',
  mismatch: 'Network mismatch',
  unreachable: 'Unreachable',
  incompatible: 'Incompatible',
  quarantined: 'Incompatible',
}

export function connectionErrorTone(
  state: NodeConnectionState,
): 'info' | 'warning' | 'danger' {
  if (state === 'unreachable') {
    return 'danger'
  }
  if (state === 'idle' || state === 'checking' || state === 'ready') {
    return 'info'
  }
  return 'warning'
}
