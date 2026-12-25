export const VIEW_IDS = [
  'home',
  'send',
  'receive',
  'activity',
  'accounts',
  'settings',
  'node',
] as const
export type ViewId = (typeof VIEW_IDS)[number]
export interface ViewMeta {
  id: ViewId
  path: string
  label: string
  title: string
  description: string
}
const descriptions: Record<ViewId, string> = {
  home: 'Your balance and recent activity.',
  send: 'Send helm to an address.',
  receive: 'Share the selected account address.',
  activity: 'Payments sent and incoming funds seen by this wallet.',
  accounts: 'Independent keys held in the encrypted vault.',
  settings: 'Backup, units, appearance, and local data.',
  node: 'Connection diagnostics, only shown in Advanced mode.',
}
export const VIEWS: readonly ViewMeta[] = VIEW_IDS.map((id) => {
  const label = id.charAt(0).toUpperCase() + id.slice(1)
  return {
    id,
    path: id === 'home' ? '#/' : '#/' + id,
    label,
    title: label,
    description: descriptions[id],
  }
})
const VIEW_BY_ID = new Map<ViewId, ViewMeta>(
  VIEWS.map((view) => [view.id, view]),
)
export function isViewId(value: unknown): value is ViewId {
  return typeof value === 'string' && VIEW_BY_ID.has(value as ViewId)
}
export function viewMeta(id: ViewId): ViewMeta {
  return VIEW_BY_ID.get(id) ?? VIEW_BY_ID.get('home')!
}
export function parseViewHash(hash: string): ViewId {
  const withoutSlash = hash
    .replace(/^#/u, '')
    .split('?')[0]!
    .replace(/^\/+|\/+$/gu, '')
  return isViewId(withoutSlash) ? withoutSlash : 'home'
}
export function viewPath(id: ViewId): string {
  return viewMeta(id).path
}
