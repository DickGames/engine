// Pure deterministic alpha-beta + seeded UCT for Mauri gameplay. No imports.
// Usage: alphaBeta(s,{moves,play,evaluate,depth,maxNodes?}); monteCarlo(s,{moves,play,evaluate,iterations,seed,depth})

const UCT_C = Math.SQRT2

function fn(name, value) {
  if (typeof value !== 'function') throw new TypeError('Expected ' + name + ' function')
}

function intNonNeg(n, label) {
  if (!Number.isInteger(n) || n < 0) throw new RangeError('Expected non-negative integer ' + label)
}

function intPos(n, label) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('Expected positive integer ' + label)
}

function intAny(n, label) {
  if (!Number.isInteger(n)) throw new TypeError('Expected integer ' + label)
}

function legalMoves(state, moves) {
  const raw = moves(state)
  if (!Array.isArray(raw)) throw new TypeError('moves must return an array')
  return raw.slice()
}

function parseHooks(opts) {
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError('Expected options object')
  }
  fn('moves', opts.moves)
  fn('play', opts.play)
  fn('evaluate', opts.evaluate)
  return {
    moves: opts.moves,
    play: opts.play,
    evaluate: opts.evaluate,
  }
}

function makeRng(seed) {
  let a = seed >>> 0
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function alphaBeta(state, options) {
  const {moves, play, evaluate} = parseHooks(options)
  intNonNeg(options.depth, 'depth')
  const maxDepth = options.depth
  let maxNodes = options.maxNodes
  if (maxNodes !== undefined) intPos(maxNodes, 'maxNodes')

  const rootMoves=legalMoves(state,moves)
  if(!rootMoves.length || !maxDepth)
    return {move:rootMoves[0]??null,score:evaluate(state),nodes:0,complete:true}

  let nodes=0
  const limit=maxNodes??Infinity
  // Stop before calling play. An unfinished subtree cannot displace a scored move.
  function visit(parent,move,depth,alpha,beta,maxing){
    if(nodes>=limit)return null
    nodes++
    const s=play(parent,move)
    const list=depth ? legalMoves(s,moves) : []
    if(!list.length){
      const score=evaluate(s)
      if(!Number.isFinite(score))throw TypeError('Expected finite score')
      return score
    }
    let best=maxing?-Infinity:Infinity
    for(const next of list){
      const score=visit(s,next,depth-1,alpha,beta,!maxing)
      if(score===null)return null
      if(maxing){
        best=Math.max(best,score)
        alpha=Math.max(best,alpha)
      }else{
        best=Math.min(best,score)
        beta=Math.min(best,beta)
      }
      if(beta<=alpha)break
    }
    return best
  }
  let move=rootMoves[0],score=-Infinity
  for(const candidate of rootMoves){
    const value=visit(state,candidate,maxDepth-1,score,Infinity,false)
    if(value===null)return {move,score:score===-Infinity?evaluate(state):score,nodes,complete:false}
    if(value>score){move=candidate;score=value}
  }
  return {move,score,nodes,complete:true}
}

export function monteCarlo(state, options) {
  const {moves, play, evaluate} = parseHooks(options)
  intPos(options.iterations, 'iterations')
  intAny(options.seed, 'seed')
  intNonNeg(options.depth, 'depth')
  const iterations = options.iterations
  const rolloutDepth = options.depth
  const rng = makeRng(options.seed)

  const rootMoves = legalMoves(state, moves)
  if (rootMoves.length === 0) {
    return {
      move: null,
      score: evaluate(state),
      nodes: 1,
      iterations: 0,
      complete: true,
    }
  }

  if (!rolloutDepth) return {move:rootMoves[0],score:evaluate(state),nodes:1,iterations:0,complete:true}

  function rollout(s, plyLeft) {
    let cur = s
    let left = plyLeft
    while (left > 0) {
      const list = legalMoves(cur, moves)
      if (list.length === 0) break
      const idx = Math.floor(rng() * list.length)
      cur = play(cur, list[idx])
      left--
    }
    return evaluate(cur)
  }

  function createNode(s, moveFromParent) {
    return {state: s, move: moveFromParent, visits: 0, plays: 0, total: 0, children: [], untried: null}
  }

  const root = createNode(state, null)
  let nodes = 1

  function untried(node) {
    if (node.untried === null) node.untried = legalMoves(node.state, moves)
    return node.untried
  }

  function selectChild(node, ply, parentVisits) {
    const maxing = ply % 2 === 0
    let chosen = null
    let best = maxing ? -Infinity : Infinity
    const logN = Math.log(Math.max(parentVisits, 1))
    for (const c of node.children) {
      if (c.plays === 0) {
        chosen = c
        break
      }
      const q = c.total / c.plays
      const u = UCT_C * Math.sqrt(logN / c.plays)
      const uct = maxing ? q + u : q - u
      if (maxing) {
        if (uct > best) {
          best = uct
          chosen = c
        }
      } else if (uct < best) {
        best = uct
        chosen = c
      }
    }
    return chosen
  }

  for (let i = 0; i < iterations; i++) {
    const path = [{node: root, ply: 0}]
    let cur = root
    let ply = 0

    while (ply < rolloutDepth && untried(cur).length === 0 && cur.children.length > 0) {
      const child = selectChild(cur, ply, cur.visits)
      if (child === null) break
      cur = child
      ply++
      path.push({node: cur, ply})
    }

    const list = ply < rolloutDepth ? untried(cur) : []
    if (list.length > 0) {
      const move = list.shift()
      const next = play(cur.state, move)
      const child = createNode(next, move)
      cur.children.push(child)
      nodes++
      cur = child
      ply++
      path.push({node: cur, ply})
    }

    const value = rollout(cur.state, rolloutDepth - ply)
    for (const step of path) {
      step.node.visits++
      step.node.total += value
    }
    for (let i = 0; i < path.length - 1; i++) path[i].node.plays++
    cur.plays++
  }

  let bestChild = root.children[0]
  for (const c of root.children) {
    if (c.visits > bestChild.visits) bestChild = c
  }
  const score = bestChild.visits > 0 ? bestChild.total / bestChild.visits : evaluate(state)
  return {
    move: bestChild.move,
    score,
    nodes,
    iterations,
    complete: true,
  }
}

export default {alphaBeta, monteCarlo}