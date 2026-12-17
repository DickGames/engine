// Usage:
//   import { createQuest } from './quests.mjs';
//   const q = createQuest({ n1: { choices: [{ id: 'go', to: 'n2' }] }, n2: { terminal: true } }, 'n1');
//   q.choices([]); q.choose('go'); q.tick(); q.snapshot(); q.restore(snap);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;
const isNonNegInt = (v) => Number.isInteger(v) && v >= 0;
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function fail(msg) {
  throw new Error(msg);
}

function validateFacts(facts) {
  if (!Array.isArray(facts) || !facts.every((f) => typeof f === 'string')) fail('facts must be string[]');
}

export function createQuest(nodes, startId) {
  if (!isObj(nodes) || Object.keys(nodes).length === 0) fail('nodes must be a non-empty record');
  if (!isStr(startId) || !hasOwn(nodes, startId)) fail('startId must reference a node');
  const defs = Object.create(null);
  for (const id of Object.keys(nodes)) {
    if (!isStr(id)) fail('node id must be a non-empty string');
    const n = nodes[id];
    if (!isObj(n)) fail(`node ${id} must be an object`);
    let choices;
    if (n.choices !== undefined) {
      if (!Array.isArray(n.choices)) fail(`node ${id} choices must be an array`);
      choices = n.choices.map((c, i) => {
        if (!isObj(c) || !isStr(c.id) || !isStr(c.to)) fail(`node ${id} choice ${i} invalid`);
        if (!hasOwn(nodes, c.to)) fail(`node ${id} choice ${i} links to unknown node ${c.to}`);
        let requires;
        if (c.requires !== undefined) {
          if (!Array.isArray(c.requires) || !c.requires.every(isStr)) fail(`node ${id} choice ${i} requires must be string[]`);
          requires = c.requires.slice();
        }
        return { id: c.id, to: c.to, requires };
      });
      const ids = new Set();
      for (const c of choices) {
        if (ids.has(c.id)) fail(`node ${id} has duplicate choice ${c.id}`);
        ids.add(c.id);
      }
    }
    let deadline;
    if (n.deadline !== undefined) {
      if (!isNonNegInt(n.deadline)) fail(`node ${id} deadline must be non-negative integer`);
      deadline = n.deadline;
    }
    let failure;
    if (n.failure !== undefined) {
      if (typeof n.failure !== 'string') fail(`node ${id} failure must be string`);
      failure = n.failure;
    }
    let reward;
    if (n.reward !== undefined) {
      if (!isStr(n.reward)) fail(`node ${id} reward must be non-empty string`);
      reward = n.reward;
    }
    if (n.terminal !== undefined && typeof n.terminal !== 'boolean') fail(`node ${id} terminal must be boolean`);
    defs[id] = { choices, deadline, failure, reward, terminal: n.terminal === true };
  }

  let state;

  function claimReward(nodeId) {
    const r = defs[nodeId].reward;
    if (r && !state.rewardsClaimed[r]) state.rewardsClaimed[r] = true;
  }

  function enterNode(nodeId, countVisit) {
    if (countVisit) state.visited[nodeId] = (state.visited[nodeId] || 0) + 1;
    state.enteredAt = state.turns;
    if (defs[nodeId].terminal) state.done = true;
    claimReward(nodeId);
  }

  function reset() {
    const visited = Object.create(null);
    visited[startId] = 1;
    state = {
      nodeId: startId,
      turns: 0,
      enteredAt: 0,
      visited,
      rewardsClaimed: Object.create(null),
      failed: false,
      failureReason: null,
      done: false,
      history: [startId],
    };
    enterNode(startId, false);
  }

  reset();

  function activeNode() {
    return defs[state.nodeId];
  }

  function ensurePlayable() {
    if (state.failed) fail('quest has failed');
    if (state.done) fail('quest is terminal');
  }

  function snapshot() {
    return {
      nodeId: state.nodeId,
      turns: state.turns,
      visited: { ...state.visited },
      rewardsClaimed: { ...state.rewardsClaimed },
      failed: state.failed,
      failureReason: state.failureReason,
      done: state.done,
      history: state.history.slice(),
      enteredAt: state.enteredAt,
    };
  }

  function choices(facts) {
    validateFacts(facts);
    if (state.failed || state.done) return [];
    const n = activeNode();
    if (!n.choices) return [];
    const set = new Set(facts);
    const out = [];
    for (const c of n.choices) {
      if (c.requires && !c.requires.every((r) => set.has(r))) continue;
      out.push(c.id);
    }
    return out;
  }

  function choose(id, facts) {
    if (!isStr(id)) fail('choice id must be a non-empty string');
    validateFacts(facts);
    ensurePlayable();
    const list = activeNode().choices || [];
    const c = list.find((x) => x.id === id);
    if (!c) fail(`unknown choice ${id}`);
    const set = new Set(facts);
    if (c.requires && !c.requires.every((r) => set.has(r))) fail(`choice ${id} requires missing facts`);
    state.nodeId = c.to;
    state.history.push(c.to);
    enterNode(c.to, true);
    return snapshot();
  }

  function tick(n = 1) {
    if (!isNonNegInt(n)) fail('tick n must be a non-negative integer');
    if (n === 0 || state.failed || state.done) return snapshot();
    const d = activeNode();
    if (d.deadline !== undefined) {
      const remaining = state.enteredAt + d.deadline - state.turns;
      if (n > remaining) {
        state.turns = state.enteredAt + d.deadline + 1;
        state.failed = true;
        state.failureReason = d.failure !== undefined ? d.failure : 'deadline';
      } else {
        state.turns += n;
      }
    } else {
      state.turns += n;
    }
    return snapshot();
  }

  function restore(s) {
    if (!isObj(s)) fail('snapshot must be an object');
    if (!isStr(s.nodeId) || !hasOwn(defs, s.nodeId)) fail('snapshot nodeId invalid');
    if (!isNonNegInt(s.turns)) fail('snapshot turns invalid');
    if (!isNonNegInt(s.enteredAt) || s.enteredAt > s.turns) fail('snapshot enteredAt invalid');
    if (!isObj(s.visited)) fail('snapshot visited invalid');
    if (!isObj(s.rewardsClaimed)) fail('snapshot rewardsClaimed invalid');
    if (typeof s.failed !== 'boolean') fail('snapshot failed invalid');
    if (typeof s.done !== 'boolean') fail('snapshot done invalid');
    if (!Array.isArray(s.history) || s.history.length === 0 || !s.history.every(isStr)) {
      fail('snapshot history invalid');
    }
    if (s.history[0] !== startId || s.history[s.history.length - 1] !== s.nodeId) {
      fail('snapshot history endpoints invalid');
    }
    if (s.history.length === 1 && s.enteredAt !== 0) fail('snapshot enteredAt invalid');

    const expectedVisited = Object.create(null);
    const expectedRewards = Object.create(null);
    for (let i = 0; i < s.history.length; i += 1) {
      const id = s.history[i];
      if (!hasOwn(defs, id)) fail('snapshot history invalid');
      if (i > 0) {
        const prev = defs[s.history[i - 1]];
        if (prev.terminal || !prev.choices || !prev.choices.some((c) => c.to === id)) {
          fail('snapshot history transition invalid');
        }
      }
      expectedVisited[id] = (expectedVisited[id] || 0) + 1;
      const r = defs[id].reward;
      if (r !== undefined) expectedRewards[r] = true;
    }

    const visitedKeys = Object.keys(s.visited);
    if (visitedKeys.length !== Object.keys(expectedVisited).length) fail('snapshot visited invalid');
    const visited = Object.create(null);
    for (const k of visitedKeys) {
      if (!hasOwn(defs, k) || s.visited[k] !== expectedVisited[k]) fail('snapshot visited entry invalid');
      visited[k] = s.visited[k];
    }

    const rewardKeys = Object.keys(s.rewardsClaimed);
    if (rewardKeys.length !== Object.keys(expectedRewards).length) fail('snapshot rewardsClaimed invalid');
    const rewards = Object.create(null);
    for (const k of rewardKeys) {
      if (!hasOwn(expectedRewards, k) || s.rewardsClaimed[k] !== true) {
        fail('snapshot rewardsClaimed entry invalid');
      }
      rewards[k] = true;
    }

    const currentDef = defs[s.nodeId];
    if (s.done !== currentDef.terminal) fail('snapshot done invalid');
    if (s.failed && s.done) fail('snapshot cannot be both failed and done');
    if (s.done && s.turns !== s.enteredAt) fail('snapshot turns invalid');
    if (s.failed) {
      if (currentDef.deadline === undefined) fail('snapshot failed without deadline');
      const expectedReason = currentDef.failure !== undefined ? currentDef.failure : 'deadline';
      if (s.failureReason !== expectedReason) fail('snapshot failureReason invalid');
      if (s.turns !== s.enteredAt + currentDef.deadline + 1) fail('snapshot deadline turns invalid');
    } else {
      if (s.failureReason !== null) fail('snapshot failureReason invalid');
      if (currentDef.deadline !== undefined && !s.done && s.turns - s.enteredAt > currentDef.deadline) {
        fail('snapshot deadline expired without failure');
      }
    }

    state = {
      nodeId: s.nodeId,
      turns: s.turns,
      enteredAt: s.enteredAt,
      visited,
      rewardsClaimed: rewards,
      failed: s.failed,
      failureReason: s.failureReason,
      done: s.done,
      history: s.history.slice(),
    };
    return snapshot();
  }

  return {
    choices,
    choose,
    tick,
    snapshot,
    restore,
  };
}

export default createQuest;
