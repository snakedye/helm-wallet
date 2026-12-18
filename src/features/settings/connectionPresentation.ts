import type { NodeConnectionState } from './connection'

type Tone = 'neutral' | 'success' | 'warning' | 'danger'
export const CONNECTION_STATE_TONE: Record<NodeConnectionState, Tone> = {
  idle: 'neutral',
  checking: 'neutral',
  ready: 'success',
  syncing: 'warning',
  unbound: 'warning',
  mismatch: 'warning',
  unreachable: 'danger',
  incompatible: 'warning',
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
}
export function connectionErrorTone(
  state: NodeConnectionState,
): 'info' | 'warning' | 'danger' {
  if (state === 'unreachable') return 'danger'
  return state === 'idle' || state === 'checking' || state === 'ready'
    ? 'info'
    : 'warning'
}
