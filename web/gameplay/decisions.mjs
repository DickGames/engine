/**
 * Pure, deterministic gameplay decision primitives for the Mauri 2D + 3D SDK.
 *
 * Usage:
 *   const pick = chooseUtility([{ id: 'heal', score: 0.9 }, { id: 'flee', score: 0.9 }]);
 *   const fsm = createFSM('combat.aim', [{ from: 'combat', event: 'stun', to: 'stunned' }]);
 *   fsm.send('stun'); // -> { changed: true, handled: true, from: 'combat.aim', to: 'stunned', event: 'stun', matched: 'combat' }
 *   const bt = createTree({ type: 'sequence', children: [{ type: 'condition', check: (c) => c.ready }, { type: 'action', tick: () => 'success' }] });
 *   bt.tick({ ready: true }); // -> 'success'
 */

const VALID_STATUSES = new Set(['running', 'success', 'failure']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
}

function assertStateName(value, label) {
  assertNonEmptyString(value, label);
  const parts = value.split('.');
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i].length === 0) {
      throw new RangeError(`${label} must not contain empty dotted segments: "${value}"`);
    }
  }
}

function compareUtilityEntries(a, b) {
  if (a.score !== b.score) {
    return b.score - a.score;
  }
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * Evaluates utility options and selects the highest-scoring allowed option.
 * Ties are broken deterministically by ordinal smaller `id` first.
 */
export function chooseUtility(options) {
  if (!Array.isArray(options)) {
    throw new TypeError('options must be an array');
  }

  const seenIds = new Set();
  const ranked = [];
  const excluded = [];

  for (let i = 0; i < options.length; i += 1) {
    const opt = options[i];
    if (!isPlainObject(opt)) {
      throw new TypeError(`options[${i}] must be a plain object`);
    }
    assertNonEmptyString(opt.id, `options[${i}].id`);
    if (seenIds.has(opt.id)) {
      throw new RangeError(`Duplicate option id: "${opt.id}"`);
    }
    seenIds.add(opt.id);

    if (typeof opt.score !== 'number' || !Number.isFinite(opt.score)) {
      throw new TypeError(`options[${i}].score must be a finite number`);
    }
    if (opt.allowed !== undefined && typeof opt.allowed !== 'boolean') {
      throw new TypeError(`options[${i}].allowed must be a boolean when provided`);
    }
    if (opt.reason !== undefined && typeof opt.reason !== 'string') {
      throw new TypeError(`options[${i}].reason must be a string when provided`);
    }

    const entry = {
      id: opt.id,
      score: opt.score === 0 ? 0 : opt.score,
      allowed: opt.allowed !== false,
    };
    if (opt.reason !== undefined) {
      entry.reason = opt.reason;
    }

    if (entry.allowed) {
      ranked.push(entry);
    } else {
      excluded.push(entry);
    }
  }

  ranked.sort(compareUtilityEntries);
  excluded.sort(compareUtilityEntries);

  return {
    choice: ranked.length > 0 ? ranked[0].id : null,
    ranked,
    excluded,
  };
}

/**
 * Creates a deterministic hierarchical finite state machine using dotted state names.
 * Unmatched events fall back from child states to parent states.
 */
export function createFSM(initial, transitions) {
  assertStateName(initial, 'initial');
  if (!Array.isArray(transitions)) {
    throw new TypeError('transitions must be an array');
  }

  /** @type {Map<string, Map<string, string>>} */
  const table = new Map();

  for (let i = 0; i < transitions.length; i += 1) {
    const t = transitions[i];
    if (!isPlainObject(t)) {
      throw new TypeError(`transitions[${i}] must be a plain object`);
    }
    assertStateName(t.from, `transitions[${i}].from`);
    assertNonEmptyString(t.event, `transitions[${i}].event`);
    assertStateName(t.to, `transitions[${i}].to`);

    let byEvent = table.get(t.from);
    if (!byEvent) {
      byEvent = new Map();
      table.set(t.from, byEvent);
    }
    if (byEvent.has(t.event)) {
      throw new RangeError(`Duplicate transition for state "${t.from}" and event "${t.event}"`);
    }
    byEvent.set(t.event, t.to);
  }

  let current = initial;
  const knownStates = new Set([initial]);
  for (const [from, byEvent] of table) {
    knownStates.add(from);
    for (const to of byEvent.values()) {
      knownStates.add(to);
    }
  }

  function findTransition(stateName, event) {
    let candidate = stateName;
    while (candidate.length > 0) {
      const byEvent = table.get(candidate);
      if (byEvent && byEvent.has(event)) {
        return { matched: candidate, to: byEvent.get(event) };
      }
      const dot = candidate.lastIndexOf('.');
      if (dot === -1) break;
      candidate = candidate.slice(0, dot);
    }
    return null;
  }

  return {
    state() {
      return current;
    },

    send(event) {
      assertNonEmptyString(event, 'event');
      const prev = current;
      const found = findTransition(prev, event);
      if (!found) {
        return {
          changed: false,
          handled: false,
          from: prev,
          to: prev,
          event,
          matched: null,
        };
      }
      current = found.to;
      return {
        changed: current !== prev,
        handled: true,
        from: prev,
        to: current,
        event,
        matched: found.matched,
      };
    },

    can(event) {
      assertNonEmptyString(event, 'event');
      return findTransition(current, event) !== null;
    },

    matches(statePrefix) {
      assertStateName(statePrefix, 'statePrefix');
      return current === statePrefix || current.startsWith(`${statePrefix}.`);
    },

    reset() {
      current = initial;
      return current;
    },

    snapshot() {
      return { state: current };
    },

    restore(snap) {
      if (!isPlainObject(snap)) {
        throw new TypeError('snapshot must be a plain object');
      }
      assertStateName(snap.state, 'snapshot.state');
      if (!knownStates.has(snap.state)) {
        throw new RangeError(`snapshot.state "${snap.state}" is not compatible with this FSM`);
      }
      current = snap.state;
    },
  };
}

function compileTreeNode(node, path, ancestors) {
  if (!isPlainObject(node)) {
    throw new TypeError(`${path} must be a plain object`);
  }
  if (ancestors.has(node)) {
    throw new RangeError(`${path} contains a cyclic reference`);
  }
  if (node.id !== undefined) {
    assertNonEmptyString(node.id, `${path}.id`);
  }

  if (node.type === 'sequence' || node.type === 'selector') {
    if (!Array.isArray(node.children)) {
      throw new TypeError(`${path}.children must be an array`);
    }
    ancestors.add(node);
    const children = [];
    for (let i = 0; i < node.children.length; i += 1) {
      children.push(compileTreeNode(node.children[i], `${path}.children[${i}]`, ancestors));
    }
    ancestors.delete(node);
    return {
      type: node.type,
      id: node.id,
      children,
      index: 0,
      running: false,
    };
  }

  if (node.type === 'condition') {
    if (typeof node.check !== 'function') {
      throw new TypeError(`${path}.check must be a function`);
    }
    return {
      type: 'condition',
      id: node.id,
      check: node.check,
      running: false,
    };
  }

  if (node.type === 'action') {
    if (typeof node.tick !== 'function') {
      throw new TypeError(`${path}.tick must be a function`);
    }
    if (node.onCancel !== undefined && typeof node.onCancel !== 'function') {
      throw new TypeError(`${path}.onCancel must be a function when provided`);
    }
    if (node.onReset !== undefined && typeof node.onReset !== 'function') {
      throw new TypeError(`${path}.onReset must be a function when provided`);
    }
    return {
      type: 'action',
      id: node.id,
      tick: node.tick,
      onCancel: node.onCancel,
      onReset: node.onReset,
      running: false,
    };
  }

  throw new TypeError(`${path}.type must be "sequence", "selector", "condition", or "action"`);
}

function tickNode(node, context) {
  if (node.type === 'condition') {
    const passed = node.check(context);
    if (typeof passed !== 'boolean') {
      throw new TypeError('Condition check must return a boolean');
    }
    return passed ? 'success' : 'failure';
  }

  if (node.type === 'action') {
    const result = node.tick(context);
    if (typeof result !== 'string' || !VALID_STATUSES.has(result)) {
      throw new TypeError('Action tick must return "running", "success", or "failure"');
    }
    node.running = result === 'running';
    return result;
  }

  const isSequence = node.type === 'sequence';
  for (let i = node.index; i < node.children.length; i += 1) {
    const childStatus = tickNode(node.children[i], context);
    if (childStatus === 'running') {
      node.index = i;
      node.running = true;
      return 'running';
    }
    if (isSequence && childStatus === 'failure') {
      node.index = 0;
      node.running = false;
      return 'failure';
    }
    if (!isSequence && childStatus === 'success') {
      node.index = 0;
      node.running = false;
      return 'success';
    }
  }

  node.index = 0;
  node.running = false;
  return isSequence ? 'success' : 'failure';
}

function resetNode(node, context) {
  node.running = false;
  if (node.type === 'sequence' || node.type === 'selector') {
    node.index = 0;
    for (let i = 0; i < node.children.length; i += 1) {
      resetNode(node.children[i], context);
    }
    return;
  }
  if (node.type === 'action' && node.onReset) {
    node.onReset(context);
  }
}

function cancelNode(node, context) {
  if (!node.running) {
    if (node.type === 'sequence' || node.type === 'selector') {
      node.index = 0;
    }
    return false;
  }

  node.running = false;
  if (node.type === 'sequence' || node.type === 'selector') {
    const activeIndex = node.index;
    node.index = 0;
    let cancelled = false;
    if (activeIndex < node.children.length) {
      cancelled = cancelNode(node.children[activeIndex], context);
    }
    return cancelled || true;
  }

  if (node.type === 'action') {
    if (node.onCancel) {
      node.onCancel(context);
    }
    return true;
  }

  return false;
}

function snapshotNode(node) {
  if (node.type === 'sequence' || node.type === 'selector') {
    const children = [];
    for (let i = 0; i < node.children.length; i += 1) {
      children.push(snapshotNode(node.children[i]));
    }
    return {
      type: node.type,
      index: node.index,
      running: node.running,
      children,
    };
  }
  return { type: node.type, running: node.running };
}

function parseNodeSnapshot(snap, template, path) {
  if (!isPlainObject(snap)) {
    throw new TypeError(`${path} must be a plain object`);
  }
  if (snap.type !== template.type) {
    throw new RangeError(`${path}.type must be "${template.type}"`);
  }
  if (typeof snap.running !== 'boolean') {
    throw new TypeError(`${path}.running must be a boolean`);
  }

  if (template.type === 'sequence' || template.type === 'selector') {
    if (typeof snap.index !== 'number' || !Number.isInteger(snap.index) || snap.index < 0) {
      throw new TypeError(`${path}.index must be a non-negative integer`);
    }
    if (!Array.isArray(snap.children)) {
      throw new TypeError(`${path}.children must be an array`);
    }
    if (snap.children.length !== template.children.length) {
      throw new RangeError(`${path}.children length mismatch`);
    }
    const len = template.children.length;
    if (len === 0 ? snap.index !== 0 : snap.index >= len) {
      throw new RangeError(`${path}.index out of range`);
    }
    const children = [];
    for (let i = 0; i < len; i += 1) {
      children.push(parseNodeSnapshot(snap.children[i], template.children[i], `${path}.children[${i}]`));
    }
    return {
      type: snap.type,
      index: snap.index,
      running: snap.running,
      children,
    };
  }

  return { type: snap.type, running: snap.running };
}

function applyNodeSnapshot(node, snap) {
  node.running = snap.running;
  if (node.type === 'sequence' || node.type === 'selector') {
    node.index = snap.index;
    for (let i = 0; i < node.children.length; i += 1) {
      applyNodeSnapshot(node.children[i], snap.children[i]);
    }
  }
}

/**
 * Creates a stateful deterministic behavior tree supporting sequence, selector,
 * condition, and action nodes with running/success/failure status and reset/cancel.
 */
export function createTree(root) {
  const compiled = compileTreeNode(root, 'root', new Set());
  let lastStatus = 'idle';

  return {
    tick(context) {
      lastStatus = tickNode(compiled, context);
      return lastStatus;
    },

    status() {
      return lastStatus;
    },

    reset(context) {
      resetNode(compiled, context);
      lastStatus = 'idle';
      return lastStatus;
    },

    cancel(context) {
      const wasRunning = lastStatus === 'running';
      const cancelled = cancelNode(compiled, context);
      lastStatus = 'idle';
      return wasRunning || cancelled;
    },

    snapshot() {
      return {
        status: lastStatus,
        root: snapshotNode(compiled),
      };
    },

    restore(snap) {
      if (!isPlainObject(snap)) {
        throw new TypeError('snapshot must be a plain object');
      }
      if (
        snap.status !== 'idle' &&
        snap.status !== 'running' &&
        snap.status !== 'success' &&
        snap.status !== 'failure'
      ) {
        throw new TypeError('snapshot.status is invalid');
      }
      const nextRoot = parseNodeSnapshot(snap.root, compiled, 'snapshot.root');
      applyNodeSnapshot(compiled, nextRoot);
      lastStatus = snap.status;
    },
  };
}
