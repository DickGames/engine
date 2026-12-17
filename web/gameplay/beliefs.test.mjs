import test from 'node:test'
import assert from 'node:assert/strict'
import beliefs, { createBeliefs } from './beliefs.mjs'

function base(over = {}) {
  return {
    id: 'wolf',
    subject: 'wolf',
    position: [1, 2],
    confidence: 1,
    at: 0,
    source: 'self',
    faction: 'town',
    ...over,
  }
}

test('default export bundles createBeliefs', () => {
  assert.equal(beliefs.createBeliefs, createBeliefs)
})

test('rejects invalid options and reports', () => {
  assert.throws(() => createBeliefs({ ttl: -1 }), RangeError)
  assert.throws(() => createBeliefs({ trustFloor: 2 }), RangeError)
  assert.throws(() => createBeliefs([]), TypeError)
  const b = createBeliefs()
  assert.throws(() => b.report(null), TypeError)
  assert.throws(() => b.report({ ...base(), id: '' }), TypeError)
  assert.throws(() => b.report({ ...base(), position: [1] }), TypeError)
  assert.throws(() => b.report({ ...base(), position: [1, NaN] }), TypeError)
  assert.throws(() => b.report({ ...base(), confidence: 1.5 }), RangeError)
  assert.throws(() => b.report({ ...base(), at: Infinity }), TypeError)
  assert.throws(() => b.hear(null), TypeError)
  assert.throws(() => b.recall('x'), TypeError)
  assert.throws(() => b.share(0, []), TypeError)
  assert.throws(() => b.setTrust('', 0.5), TypeError)
  assert.throws(() => b.setThreat('a', 2), RangeError)
  assert.throws(() => b.restore({ ttl: 1, trustFloor: 0, entries: 'x' }), TypeError)
})

test('report merge: newer wins, stale rejected, stable ties, no caller mutation', () => {
  const b = createBeliefs({ ttl: 50 })
  const first = base({ position: [1, 2], confidence: 0.5, at: 1, source: 'b' })
  const before = JSON.stringify(first)
  const r1 = b.report(first)
  assert.equal(r1.accepted, true)
  assert.equal(JSON.stringify(first), before)

  const stale = b.report(base({ at: 0, confidence: 1, source: 'a' }))
  assert.equal(stale.accepted, false)
  assert.equal(stale.reason, 'stale')
  assert.deepEqual(b.recall(1)[0].position, [1, 2])

  const newer = b.report(base({ at: 2, position: [9, 8, 7], confidence: 0.4, source: 'z' }))
  assert.equal(newer.accepted, true)
  assert.deepEqual(b.recall(2)[0].position, [9, 8, 7])

  b.report(base({ id: 'tie', at: 5, confidence: 0.5, source: 'm', subject: 'a' }))
  const keep = b.report(base({ id: 'tie', at: 5, confidence: 0.5, source: 'z', subject: 'a' }))
  assert.equal(keep.accepted, false)
  const win = b.report(base({ id: 'tie', at: 5, confidence: 0.5, source: 'a', subject: 'a' }))
  assert.equal(win.accepted, true)
  assert.equal(b.recall(5).find((e) => e.id === 'tie').source, 'a')
})

test('hear scales by trust, rejects stale and low-trust gossip', () => {
  const b = createBeliefs({ ttl: 100, trustFloor: 0.3 })
  b.report(base({ at: 10, confidence: 0.6, position: [0, 0] }))
  b.setTrust('scout', 0.5)
  b.setTrust('liar', 0.1)

  const heard = b.hear([
    base({ at: 8, confidence: 1, source: 'scout', position: [5, 5] }),
    base({ at: 12, confidence: 1, source: 'scout', position: [3, 4] }),
    base({ id: 'fox', subject: 'fox', at: 12, confidence: 1, source: 'liar', position: [1, 1] }),
  ])
  assert.equal(heard.accepted.length, 1)
  assert.equal(heard.accepted[0].confidence, 0.5)
  assert.deepEqual(heard.accepted[0].position, [3, 4])
  assert.deepEqual(
    heard.rejected.map((r) => [r.id, r.reason]).sort(),
    [
      ['fox', 'trust'],
      ['wolf', 'stale'],
    ],
  )
  assert.equal(b.trust('scout'), 0.5)
  assert.equal(b.threat('wolf'), 0)
  b.setThreat('wolf', 0.8)
  assert.equal(b.threat('wolf'), 0.8)
})

test('TTL fades non-persistent; persistent survives; share hides private', () => {
  const b = createBeliefs({ ttl: 10 })
  b.report(base({ id: 'temp', at: 0, confidence: 1, private: false }))
  b.report(
    base({
      id: 'secret',
      subject: 'cache',
      at: 0,
      confidence: 1,
      private: true,
      persistent: true,
      position: [2, 3],
    }),
  )
  b.report(
    base({
      id: 'other',
      subject: 'bandit',
      at: 0,
      confidence: 0.9,
      faction: 'bandits',
      position: [4, 5],
    }),
  )

  const mid = b.recall(5)
  const temp = mid.find((e) => e.id === 'temp')
  assert.ok(temp.confidence > 0 && temp.confidence < 1)
  assert.ok(mid.some((e) => e.id === 'secret' && e.confidence === 1))

  const shared = b.share(5)
  assert.ok(!shared.some((e) => e.private || e.id === 'secret'))
  assert.ok(shared.every((e) => e.id === 'other' || e.id === 'temp'))

  const factionOnly = b.share(5, { faction: 'bandits', minConfidence: 0.1 })
  assert.deepEqual(factionOnly.map((e) => e.id), ['other'])

  assert.equal(b.recall(10).some((e) => e.id === 'temp'), false)
  assert.ok(b.recall(100).some((e) => e.id === 'secret'))
  assert.deepEqual(b.share(100).map((e) => e.id), [])
})

test('stable ordering and JSON-safe snapshot restore', () => {
  const b = createBeliefs({ ttl: 20 })
  b.report(base({ id: 'b', subject: 'b', confidence: 0.5, at: 0, position: [0, 0] }))
  b.report(base({ id: 'a', subject: 'a', confidence: 0.5, at: 0, position: [1, 1] }))
  b.report(base({ id: 'c', subject: 'c', confidence: 0.9, at: 0, position: [2, 2] }))
  b.setTrust('ally', 0.75)
  b.setThreat('b', 0.25)

  const rows = b.recall(0)
  assert.deepEqual(
    rows.map((e) => e.id),
    ['c', 'a', 'b'],
  )
  assert.equal(JSON.stringify(rows), JSON.stringify(JSON.parse(JSON.stringify(rows))))

  const snap = b.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  const b2 = createBeliefs({ ttl: 1 })
  b2.restore(snap)
  assert.deepEqual(b2.recall(0), rows)
  assert.equal(b2.trust('ally'), 0.75)
  assert.equal(b2.threat('b'), 0.25)
  assert.throws(
    () =>
      b2.restore({
        ttl: 1,
        trustFloor: 0,
        entries: [base(), base()],
        trust: {},
        threat: {},
      }),
    /duplicate/,
  )
})
