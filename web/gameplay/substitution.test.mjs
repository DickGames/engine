import test from 'node:test'
import assert from 'node:assert/strict'
import createSubstitution, {
  createSubstitution as named,
  aggregateLegalChoices,
} from './substitution.mjs'

const CFG = {
  seats: [
    {id: '1', owner: 'alice'},
    {id: '0', owner: 'bob'},
  ],
}

test('default and named createSubstitution export match', () => {
  assert.equal(createSubstitution, named)
})

test('createSubstitution rejects invalid config', () => {
  assert.throws(() => createSubstitution(null), TypeError)
  assert.throws(() => createSubstitution({seats: []}), TypeError)
  assert.throws(() => createSubstitution({seats: [{id: '', owner: 'a'}]}), TypeError)
  assert.throws(() => createSubstitution({seats: [{id: '__proto__', owner: 'a'}]}), /Unsafe/)
  assert.throws(
    () =>
      createSubstitution({
        seats: [
          {id: 'a', owner: 'x'},
          {id: 'a', owner: 'y'},
        ],
      }),
    /duplicate/,
  )
})

test('seats are listed in stable id order', () => {
  const s = createSubstitution(CFG)
  assert.deepEqual(
    s.seats().map((r) => r.id),
    ['0', '1'],
  )
})

test('accepts monotonic human commands', () => {
  const s = createSubstitution(CFG)
  const a = s.submit({
    seatId: '0',
    owner: 'bob',
    generation: 1,
    seq: 1,
    type: 'play',
    data: {card: 'A'},
  })
  assert.equal(a.ok, true)
  assert.equal(a.ack, 1)
  assert.equal(a.command.type, 'play')
  const b = s.submit({seatId: '0', owner: 'bob', generation: 1, seq: 2, type: 'pass'})
  assert.equal(b.ok, true)
  assert.equal(s.seat('0').lastSeq, 2)
})

test('rejects duplicate sequence and sequence gaps', () => {
  const s = createSubstitution(CFG)
  s.submit({seatId: '1', owner: 'alice', generation: 1, seq: 1})
  const dup = s.submit({seatId: '1', owner: 'alice', generation: 1, seq: 1})
  assert.equal(dup.ok, false)
  assert.equal(dup.reason, 'duplicate_seq')
  const gap = s.submit({seatId: '1', owner: 'alice', generation: 1, seq: 3})
  assert.equal(gap.ok, false)
  assert.equal(gap.reason, 'gap_seq')
})

test('rejects wrong owner and stale generation', () => {
  const s = createSubstitution(CFG)
  const wrong = s.submit({seatId: '0', owner: 'alice', generation: 1, seq: 1})
  assert.equal(wrong.ok, false)
  assert.equal(wrong.reason, 'wrong_owner')
  s.disconnect({seatId: '0'})
  const stale = s.submit({seatId: '0', owner: 'bob', generation: 1, seq: 1})
  assert.equal(stale.ok, false)
  assert.equal(stale.reason, 'stale_generation')
})

test('disconnect switches to bot; human blocked until rejoin', () => {
  const s = createSubstitution(CFG)
  const d = s.disconnect({seatId: '1'})
  assert.equal(d.changed, true)
  assert.equal(d.seat.actor, 'bot')
  assert.equal(d.seat.generation, 2)
  const human = s.submit({seatId: '1', owner: 'alice', generation: 2, seq: 1})
  assert.equal(human.ok, false)
  assert.equal(human.reason, 'wrong_actor')
  const bot = s.submit({seatId: '1', generation: 2, seq: 1, actor: 'bot', type: 'auto'})
  assert.equal(bot.ok, true)
})

test('authenticated rejoin restores human and bumps generation', () => {
  const s = createSubstitution(CFG)
  s.disconnect({seatId: '0'})
  const bad = s.rejoin({seatId: '0', owner: 'alice'})
  assert.equal(bad.ok, false)
  assert.equal(bad.reason, 'wrong_owner')
  const ok = s.rejoin({seatId: '0', owner: 'bob'})
  assert.equal(ok.ok, true)
  assert.equal(ok.seat.actor, 'human')
  assert.equal(ok.seat.generation, 3)
  const cmd = s.submit({seatId: '0', owner: 'bob', generation: 3, seq: 1})
  assert.equal(cmd.ok, true)
})

test('submit rejects invalid commands', () => {
  const s = createSubstitution(CFG)
  assert.throws(() => s.submit(null), TypeError)
  assert.throws(() => s.submit({seatId: '0', owner: 'bob', generation: 0, seq: 1}), RangeError)
  assert.throws(() => s.submit({seatId: '0', owner: 'bob', generation: 1, seq: 0}), RangeError)
  const unknown = s.submit({seatId: '9', owner: 'bob', generation: 1, seq: 1})
  assert.equal(unknown.reason, 'unknown_seat')
})

test('snapshot JSON roundtrip is atomic and does not alias caller data', () => {
  const s = createSubstitution(CFG)
  s.submit({seatId: '0', owner: 'bob', generation: 1, seq: 1, data: {n: 1}})
  s.disconnect({seatId: '1'})
  const snap = s.snapshot()
  const json = JSON.parse(JSON.stringify(snap))
  const s2 = createSubstitution(CFG)
  const restored = s2.restore(json)
  assert.deepEqual(restored, snap)
  json.seats[0].lastSeq = 99
  assert.equal(s.seat('0').lastSeq, 1)
  s2.submit({seatId: '1', generation: 2, seq: 1, actor: 'bot', type: 't'})
  assert.equal(s.seat('1').lastSeq, 0)
})

test('restore rejects tampered snapshots', () => {
  const s = createSubstitution(CFG)
  const snap = s.snapshot()
  assert.throws(() => s.restore(null), TypeError)
  assert.throws(
    () => s.restore({...snap, seatOrder: ['0']}),
    RangeError,
  )
  const forged = JSON.parse(JSON.stringify(snap))
  forged.seats[0].generation = 0
  assert.throws(() => s.restore(forged), RangeError)
  const other = createSubstitution({seats: [{id: '0', owner: 'bob'}]})
  assert.throws(() => other.restore(snap), RangeError)
})

test('aggregateLegalChoices sums legal moves over plausible hidden states', () => {
  const view = {viewer: 'p1', trick: ['K']}
  const result = aggregateLegalChoices(view, {
    samples: 2,
    seed: 7,
    enumeratePlausibleStates(v) {
      assert.equal('hidden' in v, false)
      return [{hold: 'A'}, {hold: '9'}]
    },
    legalChoices(v, state) {
      return state.hold === 'A' ? [{play: 'A'}, {play: 'pass'}] : [{play: '9'}]
    },
  })
  assert.equal(result.samples, 2)
  assert.equal(result.stateCount, 4)
  assert.deepEqual(
    result.choices.map((r) => [r.choice.play, r.count]).sort(),
    [
      ['9', 2],
      ['A', 2],
      ['pass', 2],
    ],
  )
})

test('aggregateLegalChoices rejects invalid options and does not mutate view', () => {
  const view = {p: 1}
  assert.throws(() => aggregateLegalChoices(null, {samples: 1, seed: 0}), TypeError)
  assert.throws(
    () =>
      aggregateLegalChoices(view, {
        samples: 1,
        seed: 0,
        enumeratePlausibleStates: 1,
        legalChoices: () => [],
      }),
    TypeError,
  )
  assert.throws(
    () =>
      aggregateLegalChoices(view, {
        samples: 0,
        seed: 0,
        enumeratePlausibleStates: () => [],
        legalChoices: () => [],
      }),
    RangeError,
  )
  const before = JSON.stringify(view)
  aggregateLegalChoices(view, {
    samples: 2,
    seed: 1,
    enumeratePlausibleStates: () => [],
    legalChoices: () => [],
  })
  assert.equal(JSON.stringify(view), before)
})

test('aggregateLegalChoices validates callback results', () => {
  const view = {}
  assert.throws(
    () =>
      aggregateLegalChoices(view, {
        samples: 1,
        seed: 0,
        enumeratePlausibleStates: () => null,
        legalChoices: () => [],
      }),
    TypeError,
  )
  assert.throws(
    () =>
      aggregateLegalChoices(view, {
        samples: 1,
        seed: 0,
        enumeratePlausibleStates: () => [{}],
        legalChoices: () => 'bad',
      }),
    TypeError,
  )
})