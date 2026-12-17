/**
 * Pure turn-based tactical combat helpers for the Mauri SDK.
 * Usage:
 *   import { resolveAttack, initiativeOrder, runReactionChain, lineOfSight } from './combat.mjs';
 *   const r = resolveAttack({ id:'a', power:5, ap:2 }, { id:'b', hp:10, armor:2 }, { cost:1, cover:0.5 });
 *   const order = initiativeOrder([{ id:'a', initiative:10 }, { id:'b', initiative:10 }]);
 *   const los = lineOfSight(0, 0, 4, 0, (x, y) => x === 2 && y === 0);
 */

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.length > 0;

function assert(condition, message) {
  if (!condition) throw new TypeError(message);
}

function requireId(value, label) {
  assert(isPlainObject(value), `${label} must be an object`);
  assert(isNonEmptyString(value.id), `${label}.id must be a non-empty string`);
  return value.id;
}

function clamp01(v) {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

/**
 * Resolve a single attack without mutating inputs.
 * @returns {{attacker: {id:string,power:number,ap:number}, target: {id:string,hp:number,armor:number}, damage: number, events: string[]}}
 */
export function resolveAttack(attacker, target, options = {}) {
  requireId(attacker, 'attacker');
  requireId(target, 'target');
  assert(isFiniteNumber(attacker.power) && attacker.power >= 0, 'attacker.power must be a finite number >= 0');
  assert(isFiniteNumber(attacker.ap) && attacker.ap >= 0, 'attacker.ap must be a finite number >= 0');
  assert(isFiniteNumber(target.hp), 'target.hp must be a finite number');
  assert(isFiniteNumber(target.armor) && target.armor >= 0, 'target.armor must be a finite number >= 0');
  assert(isPlainObject(options), 'options must be an object');

  const cost = options.cost === undefined ? 1 : options.cost;
  assert(isFiniteNumber(cost) && cost >= 0, 'options.cost must be a finite number >= 0');
  assert(isFiniteNumber(attacker.ap) && attacker.ap >= cost, 'attacker has insufficient action points for the attack cost');

  const cover = options.cover === undefined ? 0 : options.cover;
  assert(isFiniteNumber(cover) && cover >= 0 && cover <= 1, 'options.cover must be a finite number in [0, 1]');
  assert(options.block === undefined || typeof options.block === 'boolean', 'options.block must be a boolean');
  assert(options.reaction === undefined || typeof options.reaction === 'boolean', 'options.reaction must be a boolean');

  const events = [];
  events.push(`${attacker.id} attacks ${target.id}`);

  if (options.block === true) events.push('attack blocked');
  if (options.reaction === true) events.push('reaction triggered');

  let raw = attacker.power;
  if (options.block === true) raw = 0;
  const afterCover = raw * (1 - clamp01(cover));
  if (cover > 0) events.push(`cover reduces damage to ${afterCover}`);

  const damage = Math.max(0, afterCover - target.armor);
  events.push(`armor absorbs ${Math.min(afterCover, target.armor)}`);
  events.push(`damage dealt: ${damage}`);

  const remainingHp = Math.max(0, target.hp - damage);
  if (remainingHp === 0) events.push(`${target.id} defeated`);
  events.push(`action points remaining: ${attacker.ap - cost}`);

  return {
    attacker: { id: attacker.id, power: attacker.power, ap: attacker.ap },
    target: { id: target.id, hp: target.hp, armor: target.armor },
    damage,
    events
  };
}

/**
 * Stable initiative ordering. Higher initiative first; ties broken by original index.
 * @param {Array<{id:string, initiative:number}>} combatants
 * @returns {Array<{id:string, initiative:number}>}
 */
export function initiativeOrder(combatants) {
  assert(Array.isArray(combatants), 'combatants must be an array');
  const indexed = combatants.map((c, i) => {
    requireId(c, `combatants[${i}]`);
    assert(isFiniteNumber(c.initiative), `combatants[${i}].initiative must be a finite number`);
    return { id: c.id, initiative: c.initiative, _index: i };
  });
  indexed.sort((a, b) => (b.initiative - a.initiative) || (a._index - b._index));
  return indexed.map(({ id, initiative }) => ({ id, initiative }));
}

/**
 * Walk an opportunity reaction chain with cycle guard.
 * Each node: { id, reactions: [{ target, next? }] } or callback-based edges via `edges`.
 * Pass `nodes` as a Map or object keyed by id, and `edges` as function (id) => string[].
 * @param {string} start
 * @param {(id: string) => string[]} edges
 * @param {number} [maxSteps=64]
 * @returns {{order: string[], cycles: string[][], truncated: boolean}}
 */
export function runReactionChain(start, edges, maxSteps = 64) {
  assert(isNonEmptyString(start), 'start must be a non-empty string');
  assert(typeof edges === 'function', 'edges must be a function');
  assert(Number.isInteger(maxSteps) && maxSteps > 0, 'maxSteps must be a positive integer');

  const order = [];
  const cycles = [];
  const onStack = new Set();
  const stack = [];
  const visited = new Set();
  let truncated = false;

  const visit = (id) => {
    if (stack.length >= maxSteps) { truncated = true; return; }
    if (onStack.has(id)) {
      const idx = stack.indexOf(id);
      cycles.push(stack.slice(idx).concat(id));
      return;
    }
    if (visited.has(id)) return;
    visited.add(id);
    onStack.add(id);
    stack.push(id);
    order.push(id);

    const next = edges(id);
    assert(Array.isArray(next), `edges(${String(id)}) must return an array`);
    for (const n of next) {
      assert(isNonEmptyString(n), 'reaction edge targets must be non-empty strings');
      visit(n);
    }
    stack.pop();
    onStack.delete(id);
  };

  visit(start);
  return { order, cycles, truncated };
}

/**
 * Grid line of sight via Bresenham, fog-of-war visibility.
 * `blocked(x,y)` returns true if the cell blocks sight. Endpoints included if blocked.
 * @param {number} x0
 * @param {number} y0
 * @param {number} x1
 * @param {number} y1
 * @param {(x:number, y:number) => boolean} blocked
 * @returns {{x:number, y:number}[]}
 */
export function lineOfSight(x0, y0, x1, y1, blocked) {
  assert(Number.isInteger(x0) && Number.isInteger(y0) && Number.isInteger(x1) && Number.isInteger(y1), 'coordinates must be integers');
  assert(typeof blocked === 'function', 'blocked must be a function');
  const points = [];
  let x = x0, y = y0;
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    const b = blocked(x, y);
    assert(typeof b === 'boolean', 'blocked must return a boolean');
    if (b) { points.push({ x, y }); break; }
    points.push({ x, y });
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
  return points;
}
