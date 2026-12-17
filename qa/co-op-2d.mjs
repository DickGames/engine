import assert from 'node:assert/strict'
import {WireCodec} from '../../multiplayer-sdk/sdk/browser/match-v1.js'
import {forecast, hash, initial} from '../examples/breakwater/rules.mjs'

const MATCH = 'm'
const RELEASE = 'r1'
const DEADLINE_MS = 15_000

const schemaBytes = (() => {
  const binder = new WireCodec()
  return binder.encode({
    type: 'schema',
    matchId: MATCH,
    release: RELEASE,
    wireSchema: {
      Input: {to: [1, 'uint32']},
      View: {hash: [1, 'uint32']},
      Result: {ok: [1, 'bool']},
    },
  })
})()

function codec() {
  const c = new WireCodec()
  c.decode(schemaBytes)
  return c
}

const enc = codec()

let game = initial()
let tick = 0
const applied = new Set()
const ack = [0, 0]
const sockets = [null, null, null]

function seatKey(seat, seq) {
  return `${seat}:${seq}`
}

function sendResult(ws, ok) {
  ws.send(enc.encode({type: ok?'ack':'error',matchId:MATCH,ack:ack[Number(ws.data.seat)]||0}))
}

function broadcastState() {
  const view = {hash: hash(game)}
  sockets.forEach((ws,i)=>ws?.send(enc.encode({
    type:'state',matchId:MATCH,tick,processedAck:ack[i]??0,view
  })))
}

function applyInput(seat, seq, to) {
  const key = seatKey(seat, seq)
  if (applied.has(key)) {
    broadcastState()
    return {dup: true}
  }
  if (seq!==ack[seat]+1 || tick % 2 !== seat) {
    sendResult(sockets[seat], false)
    return {dup: false, rejected: true}
  }
  const step = forecast(game, to)
  if (!step) {
    sendResult(sockets[seat], false)
    return {dup: false, rejected: true}
  }
  applied.add(key)
  game = step.next
  tick += 1
  ack[seat] = seq
  broadcastState()
  return {dup: false}
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req, srv) {
    const seat = new URL(req.url).searchParams.get('seat')
    if (!seat) return new Response('seat required', {status: 400})
    if (srv.upgrade(req, {data: {seat}})) return
    return new Response('upgrade failed', {status: 500})
  },
  websocket: {
    open(ws) {
      const seat = ws.data.seat
      const n = seat==='observer'?2:Number(seat)
      if (n !== 0 && n !== 1 && n !== 2) {
        ws.close(4408, 'seat')
        return
      }
      if (sockets[n]) sockets[n].close(4000, 'replaced')
      sockets[n] = ws
      ws.send(schemaBytes)
      sendResult(ws, true)
      broadcastState()
    },
    message(ws, raw) {
      if (typeof raw === 'string') {
        ws.close(4400, 'text')
        return
      }
      const seat = Number(ws.data.seat)
      if (seat !== 0 && seat !== 1) return sendResult(ws,false)
      const msg = enc.decode(new Uint8Array(raw))
      if (msg.type !== 'input' || (msg.matchId ?? enc.matchId) !== MATCH) return
      const to = msg.payload?.to
      applyInput(seat, msg.seq, to)
    },
    close(ws) {
      const seat = ws.data.seat==='observer'?2:Number(ws.data.seat)
      if (seat === 0 || seat === 1 || seat===2) {
        if (sockets[seat] === ws) sockets[seat] = null
      }
    },
  },
})

function connect(seat) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/?seat=${seat}`)
    ws.binaryType = 'arraybuffer'
    const inbox = []
    const waiters = []
    let peer = null
    let closed = false

    const flush = () => {
      for (let w = 0; w < waiters.length; ) {
        const {resolve: ok, pred} = waiters[w]
        const i = pred ? inbox.findIndex(pred) : inbox.length ? 0 : -1
        if (i < 0) {
          w += 1
          continue
        }
        const msg = inbox.splice(i, 1)[0]
        waiters.splice(w, 1)
        ok(msg)
      }
    }

    let live = false

    ws.onerror = () => {
      if (!live) reject(new Error(`ws error seat=${seat}`))
    }
    ws.onclose = () => {
      closed = true
      for (const w of waiters) w.reject(new Error('closed'))
      waiters.length = 0
    }
    ws.onmessage = ev => {
      if (typeof ev.data === 'string') throw new Error('text frame')
      const u8 = new Uint8Array(ev.data)
      if (!peer) {
        peer = new WireCodec()
        const msg = peer.decode(u8)
        assert.equal(msg.type, 'schema')
        live = true
        resolve({
          ws,
          seat,
          send(obj) {
            ws.send(peer.encode(obj))
          },
          wait(pred) {
            const i = pred ? inbox.findIndex(pred) : inbox.length ? 0 : -1
            if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0])
            if (closed) return Promise.reject(new Error('closed'))
            return new Promise((ok, rej) => {
              waiters.push({resolve: ok, reject: rej, pred})
            })
          },
          close() {
            ws.close()
          },
        })
        return
      }
      inbox.push(peer.decode(u8))
      flush()
    }
  })
}

function waitResult(peer) {
  return peer.wait(m => m.type === 'ack')
}

function waitState(peer, pred) {
  return peer.wait(m => m.type === 'state' && (!pred || pred(m)))
}

const after41 = forecast(initial(), 41).next
const after25 = forecast(after41, 25).next
const h41 = hash(after41)
const h25 = hash(after25)

const deadline = setTimeout(() => {
  console.error('timeout in multiplayer recovery'); server.stop(true); process.exit(1)
}, DEADLINE_MS)

try {
  const observer=await connect('observer')
  await waitResult(observer)
  observer.send({type:'input',matchId:MATCH,seq:1,payload:{to:41}})
  await observer.wait(m=>m.type==='error')
  assert.equal(tick,0)

  const seat0 = await connect(0)
  const seat1 = await connect(1)
  await waitResult(seat0)
  await waitResult(seat1)

  seat0.send({type: 'input', matchId: MATCH, seq: 1, payload: {to: 41}})
  await waitState(observer,s=>s.tick===1)
  seat0.close()

  const seat0b = await connect(0)
  await waitResult(seat0b)

  const restored = await waitState(seat0b, s => s.tick === 1)
  assert.equal(restored.view.hash,h41)
  assert.equal(restored.processedAck,1)
  seat0b.send({type: 'input', matchId: MATCH, seq: 1, payload: {to: 41}})
  const stReplay = await waitState(seat0b, s => s.tick === 1)
  assert.equal(stReplay.view.hash, h41)
  assert.equal(stReplay.processedAck, 1)
  assert.equal(tick, 1)
  assert.equal(hash(game), h41)

  seat0b.send({type: 'input', matchId: MATCH, seq: 1, payload: {to: 41}})
  const stDup = await waitState(seat0b, s => s.type === 'state')
  assert.equal(stDup.view.hash, h41)
  assert.equal(tick, 1)

  seat1.send({type: 'input', matchId: MATCH, seq: 3, payload: {to: 25}})
  await seat1.wait(m=>m.type==='error')
  assert.equal(tick,1)
  seat1.send({type: 'input', matchId: MATCH, seq: 1, payload: {to: 25}})
  const st2 = await waitState(seat1, s => s.tick === 2)
  assert.equal(st2.view.hash, h25)
  assert.equal(st2.processedAck, 1)
  assert.equal(tick, 2)
  assert.equal(hash(game), h25)

  assert.equal((await waitState(observer,s=>s.tick===2)).view.hash,h25)
  observer.close()
  console.log('protobuf v1 + ws, observer, disconnect, resume, dedup OK')
  seat0b.close()
  seat1.close()
} finally {
  clearTimeout(deadline)
  for (const ws of sockets) ws?.close()
  server.stop(true)
}