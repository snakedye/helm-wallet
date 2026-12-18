import { describe, expect, it } from 'vitest'

import {
  VIEWS,
  isViewId,
  parseViewHash,
  viewMeta,
  viewPath,
} from '../../src/app/router'

describe('application router', () => {
  it('maps empty and unknown hashes to home', () => {
    for (const hash of ['', '#', '#/', '#/unknown', '#/send/extra'])
      expect(parseViewHash(hash)).toBe('home')
  })
  it('accepts slash and non-slash forms with a query', () => {
    expect(parseViewHash('#/send')).toBe('send')
    expect(parseViewHash('#send')).toBe('send')
    expect(parseViewHash('#/send?draft=1')).toBe('send')
    expect(parseViewHash('#/receive/')).toBe('receive')
  })
  it('exposes a unique path and label for every view', () => {
    const paths = VIEWS.map((view) => view.path)
    const labels = VIEWS.map((view) => view.label)
    expect(new Set(paths).size).toBe(paths.length)
    expect(new Set(labels).size).toBe(labels.length)
    expect(paths).toContain('#/settings')
    expect(paths).toContain('#/node')
    expect(viewPath('activity')).toBe('#/activity')
    expect(viewMeta('receive').title).toBe('Receive')
  })
  it('keeps the activity route on its existing id and path', () => {
    expect(viewMeta('activity')).toMatchObject({
      id: 'activity',
      path: '#/activity',
      label: 'Activity',
      title: 'Activity',
    })
    expect(viewPath('activity')).toBe('#/activity')
    expect(parseViewHash('#/activity')).toBe('activity')
  })
  it('reserves a node route for Advanced mode', () => {
    expect(isViewId('node')).toBe(true)
    expect(parseViewHash('#/node')).toBe('node')
    expect(viewMeta('node').label).toBe('Node')
  })
  it('recognizes only known view ids', () => {
    expect(isViewId('send')).toBe(true)
    expect(isViewId('nope')).toBe(false)
    expect(isViewId(42)).toBe(false)
  })
})
