// Usage: import { createDialogue } from './dialogue.mjs';
// const d = createDialogue({ start: { text: 'Hi', answers: [] }, ... }, 'start');
// d.view() -> visible answer ids; d.say(id); d.snapshot(); d.restore(snapshot).

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

function freezeDeep(value) {
  if (Array.isArray(value)) {
    value.forEach(freezeDeep);
    return Object.freeze(value);
  }
  if (isObject(value)) {
    for (const key of Object.keys(value)) freezeDeep(value[key]);
    return Object.freeze(value);
  }
  return value;
}

function validateNodes(nodes, start) {
  if (!isObject(nodes) || Object.keys(nodes).length === 0) {
    throw new TypeError('nodes must be a non-empty object map');
  }
  if (typeof start !== 'string' || !Object.prototype.hasOwnProperty.call(nodes, start)) {
    throw new RangeError('start must reference an existing dialogue node');
  }

  const clean = {};
  for (const [nodeId, node] of Object.entries(nodes)) {
    if (!isObject(node)) throw new TypeError(`node "${nodeId}" must be an object`);
    if (typeof node.text !== 'string') throw new TypeError(`node "${nodeId}" text must be a string`);
    if (typeof node.speaker !== 'string') throw new TypeError(`node "${nodeId}" speaker must be a string`);
    if (node.end !== undefined && typeof node.end !== 'boolean') {
      throw new TypeError(`node "${nodeId}" end must be a boolean`);
    }
    if (!Array.isArray(node.answers)) throw new TypeError(`node "${nodeId}" answers must be an array`);

    const ids = new Set();
    const answers = node.answers.map((answer, index) => {
      const label = `node "${nodeId}" answer ${index}`;
      if (!isObject(answer)) throw new TypeError(`${label} must be an object`);
      if (typeof answer.id !== 'string' || answer.id.length === 0) {
        throw new TypeError(`${label} id must be a non-empty string`);
      }
      if (ids.has(answer.id)) throw new RangeError(`duplicate answer id "${answer.id}" in node "${nodeId}"`);
      ids.add(answer.id);
      if (typeof answer.to !== 'string' || !Object.prototype.hasOwnProperty.call(nodes, answer.to)) {
        throw new RangeError(`${label} to must reference an existing node`);
      }
      if (answer.requires !== undefined && !isStringArray(answer.requires)) {
        throw new TypeError(`${label} requires must be an array of strings`);
      }
      if (answer.grant !== undefined && !isStringArray(answer.grant)) {
        throw new TypeError(`${label} grant must be an array of strings`);
      }
      if (answer.reputation !== undefined && (typeof answer.reputation !== 'number' || !Number.isFinite(answer.reputation))) {
        throw new TypeError(`${label} reputation must be a finite number`);
      }
      const out = { id: answer.id, to: answer.to };
      if (answer.requires !== undefined) out.requires = [...answer.requires];
      if (answer.grant !== undefined) out.grant = [...answer.grant];
      if (answer.reputation !== undefined) out.reputation = answer.reputation;
      return out;
    });

    clean[nodeId] = { text: node.text, speaker: node.speaker, answers, end: node.end === true };
  }
  return freezeDeep(clean);
}

function validateSnapshot(snapshot) {
  if (!isObject(snapshot)) throw new TypeError('snapshot must be an object');
  if (typeof snapshot.current !== 'string') throw new TypeError('snapshot.current must be a string');
  if (!isStringArray(snapshot.history)) throw new TypeError('snapshot.history must be an array of strings');
  if (!isStringArray(snapshot.flags)) throw new TypeError('snapshot.flags must be an array of strings');
  if (typeof snapshot.reputation !== 'number' || !Number.isFinite(snapshot.reputation)) {
    throw new TypeError('snapshot.reputation must be a finite number');
  }
  return snapshot;
}

export function createDialogue(nodes, start) {
  const graph = validateNodes(nodes, start);
  let current = start;
  let history = [];
  let flags = new Set();
  let reputation = 0;

  const isVisible = (answer) => !answer.requires || answer.requires.every((flag) => flags.has(flag));

  const applyAnswer = (nodeId, answerId) => {
    const node = graph[nodeId];
    if (!node) throw new RangeError(`unknown dialogue node "${nodeId}"`);
    const answer = node.answers.find((a) => a.id === answerId);
    if (!answer) throw new RangeError(`unknown answer "${answerId}" in node "${nodeId}"`);
    if (!isVisible(answer)) throw new RangeError(`answer "${answerId}" is not available`);
    if (answer.grant) for (const flag of answer.grant) flags.add(flag);
    if (answer.reputation !== undefined) reputation += answer.reputation;
    current = answer.to;
    history.push(answerId);
  };

  const api = {
    view() {
      return graph[current].answers.filter(isVisible).map((answer) => answer.id);
    },

    say(id) {
      if (typeof id !== 'string') throw new TypeError('answer id must be a string');
      applyAnswer(current, id);
      return api.snapshot();
    },

    snapshot() {
      return {
        current,
        history: [...history],
        flags: [...flags].sort(),
        reputation,
      };
    },

    restore(snapshot) {
      const s = validateSnapshot(snapshot);
      if (!Object.prototype.hasOwnProperty.call(graph, s.current)) {
        throw new RangeError(`snapshot.current references unknown node "${s.current}"`);
      }
      // Replay from the start to guarantee consistency and safe branching.
      let next = start;
      let nextHistory = [];
      let nextFlags = new Set();
      let nextReputation = 0;
      for (const answerId of s.history) {
        const node = graph[next];
        const answer = node.answers.find((a) => a.id === answerId);
        if (!answer) throw new RangeError(`snapshot history has unknown answer "${answerId}" in node "${next}"`);
        if (answer.requires && !answer.requires.every((flag) => nextFlags.has(flag))) {
          throw new RangeError(`snapshot history uses unavailable answer "${answerId}"`);
        }
        if (answer.grant) for (const flag of answer.grant) nextFlags.add(flag);
        if (answer.reputation !== undefined) nextReputation += answer.reputation;
        next = answer.to;
        nextHistory = nextHistory.concat(answerId);
      }
      if (next !== s.current) {
        throw new RangeError('snapshot current does not match replayed history');
      }
      if (nextReputation !== s.reputation) {
        throw new RangeError('snapshot reputation does not match replayed history');
      }
      const replayedFlags = [...nextFlags].sort();
      const suppliedFlags = [...new Set(s.flags)].sort();
      if (replayedFlags.length !== suppliedFlags.length || replayedFlags.some((f, i) => f !== suppliedFlags[i])) {
        throw new RangeError('snapshot flags do not match replayed history');
      }
      current = next;
      history = nextHistory;
      flags = nextFlags;
      reputation = nextReputation;
      return api.snapshot();
    },
  };

  return api;
}
