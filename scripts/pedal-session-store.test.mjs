import test from 'node:test'
import assert from 'node:assert/strict'
import { usePedalStore } from '../lib/store/pedal-store.ts'

test('session, snapshots and avg force persist in the store across component unmounts', () => {
  const store = usePedalStore.getState()
  store.clearSession()
  store.resetSnapshots()
  store.setAvgForce('A', null)
  store.setAvgForce('B', null)

  usePedalStore.getState().startSession(['A', 'B'])
  assert.deepEqual(usePedalStore.getState().session?.sides, ['A', 'B'])
  assert.ok(usePedalStore.getState().session?.startedAt)

  usePedalStore.getState().setSnapshotField('A', 'startH', 100)
  usePedalStore.getState().setSnapshotField('A', 'endH', 105)
  usePedalStore.getState().setAvgForce('A', 20.5)
  assert.equal(usePedalStore.getState().snapshots.A.startH, 100)
  assert.equal(usePedalStore.getState().snapshots.A.endH, 105)
  assert.equal(usePedalStore.getState().avgForce.A, 20.5)

  usePedalStore.getState().resetSnapshots()
  assert.equal(usePedalStore.getState().snapshots.A.startH, null)
  assert.equal(usePedalStore.getState().snapshots.A.endH, null)

  usePedalStore.getState().clearSession()
  assert.equal(usePedalStore.getState().session, null)
})
