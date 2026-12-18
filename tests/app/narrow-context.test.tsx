import 'fake-indexeddb/auto'

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { Amount } from '../../src/app/Amount'
import {
  ActivityContext,
  AppContextHarness,
  BalancesContext,
  ProfilesContext,
  SessionContext,
  useAppSession,
} from '../../src/app/appContext'
import type {
  ActivityContextValue,
  AppContextValue,
  BalancesContextValue,
  ProfilesContextValue,
  SessionContextValue,
} from '../../src/app/appContext'
import { makeAppContext } from './appFixture'

let renders = 0
const value = <T,>() => makeAppContext().app as unknown as T

function SessionOnly() {
  const { unit } = useAppSession()
  renders += 1
  return <span data-testid="unit">{unit}</span>
}

/**
 * `balances` and the full `AppContext` are rebuilt on every render, as the old
 * provider did. A session-only consumer must not subscribe to either.
 */
function Harness({ bump }: { bump: number }) {
  const session = useMemo(() => value<SessionContextValue>(), [])
  const profiles = useMemo(() => value<ProfilesContextValue>(), [])
  const activity = useMemo(() => value<ActivityContextValue>(), [])
  const balances = useMemo(
    () =>
      ({
        ...value<BalancesContextValue>(),
        balanceVersion: bump,
      }) as BalancesContextValue,
    [bump],
  )
  const full = value<AppContextValue>()
  const child = useMemo(() => <SessionOnly />, [])
  return (
    <AppContextHarness value={full}>
      <SessionContext.Provider value={session}>
        <ProfilesContext.Provider value={profiles}>
          <BalancesContext.Provider value={balances}>
            <ActivityContext.Provider value={activity}>
              {child}
            </ActivityContext.Provider>
          </BalancesContext.Provider>
        </ProfilesContext.Provider>
      </SessionContext.Provider>
    </AppContextHarness>
  )
}

function Driver() {
  const [bump, setBump] = useState(0)
  return (
    <div>
      <button type="button" onClick={() => setBump((b) => b + 1)}>
        bump
      </button>
      <Harness bump={bump} />
    </div>
  )
}

afterEach(() => {
  renders = 0
})

describe('narrow app context', () => {
  it('does not re-render a session-only consumer when balances change', () => {
    render(<Driver />)
    expect(screen.getByTestId('unit')).toBeInTheDocument()
    const baseline = renders
    const bump = screen.getByRole('button', { name: 'bump' })
    fireEvent.click(bump)
    fireEvent.click(bump)
    fireEvent.click(bump)
    expect(renders).toBe(baseline)
  })
  it('keeps Amount rendering the current unit', async () => {
    render(
      <SessionContext.Provider value={value<SessionContextValue>()}>
        <Amount micro="1500000" />
      </SessionContext.Provider>,
    )
    await waitFor(() => expect(screen.getByText(/1\.5/)).toBeInTheDocument())
  })
})
