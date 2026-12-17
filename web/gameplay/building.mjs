/**
 * Deterministic modular building placement for Mauri SDK.
 * Usage: place(grid, { cells: [3, 4] }) => new grid; record returned receipt for demolish/upgrade.
 */

const isInt = (v) => typeof v === "number" && Number.isInteger(v);

function assertGrid(grid) {
  if (!grid || typeof grid !== "object") throw new TypeError("grid must be an object");
  const { width, height, blocked, exits } = grid;
  if (!isInt(width) || width <= 0) throw new RangeError("grid.width must be a positive integer");
  if (!isInt(height) || height <= 0) throw new RangeError("grid.height must be a positive integer");
  if (!Array.isArray(blocked) || !blocked.every(isInt)) throw new TypeError("grid.blocked must be an integer array");
  if (!Array.isArray(exits) || !exits.every((e) => Array.isArray(e) && e.length === 2 && isInt(e[0]) && isInt(e[1]))) {
    throw new TypeError("grid.exits must be [number, number][]");
  }
  const n = width * height;
  for (const i of [...blocked, ...exits.flat()]) {
    if (i < 0 || i >= n) throw new RangeError("cell index out of bounds");
  }
}

function assertCells(cells) {
  if (!Array.isArray(cells) || cells.length === 0) throw new TypeError("cells must be a non-empty integer array");
  if (!cells.every(isInt)) throw new TypeError("cells must contain integers");
}

function neighbors(i, width, height) {
  const x = i % width, y = (i - x) / width;
  const out = [];
  if (x > 0) out.push(i - 1);
  if (x + 1 < width) out.push(i + 1);
  if (y > 0) out.push(i - width);
  if (y + 1 < height) out.push(i + width);
  return out;
}

function connected(width, height, blockedSet) {
  const n = width * height;
  const open = [];
  for (let i = 0; i < n; i++) if (!blockedSet.has(i)) open.push(i);
  if (open.length <= 1) return true;
  const seen = new Set([open[0]]);
  const q = [open[0]];
  for (let h = 0; h < q.length; h++) {
    for (const nb of neighbors(q[h], width, height)) {
      if (!blockedSet.has(nb) && !seen.has(nb)) { seen.add(nb); q.push(nb); }
    }
  }
  return seen.size === open.length;
}

function hasExits(grid, blockedSet) {
  const n = grid.width * grid.height;
  for (const [a, b] of grid.exits) {
    if (a < 0 || b < 0 || a >= n || b >= n) return false;
    if (blockedSet.has(a) || blockedSet.has(b)) return false;
  }
  return true;
}

function cloneGrid(grid, blocked) {
  return {
    width: grid.width,
    height: grid.height,
    blocked,
    generation:grid.generation??0,
    structures:(grid.structures??[]).map(r=>({id:r.id,cells:r.cells.slice(),supports:r.supports.slice()})),
    exits: grid.exits.map(([a, b]) => [a, b]),
  };
}

// Authoritative grid stores ownership, never trust cells supplied by a receipt.
function owned(grid, receipt) {
  if (!receipt || !Array.isArray(receipt.cells)) throw TypeError("receipt required")
  if (typeof receipt.id!=="string") throw Error("receipt not owned")
  const record=grid.structures?.find(row=>row.id===receipt.id)
  if (!record) throw Error("structure not owned")
  return record
}

/**
 * Place cells into a grid. Returns a new grid and receipt; throws on invalid input,
 * overlap, disconnected open cells, blocked exits, or unsatisfied prerequisites.
 * @param {{width:number,height:number,blocked:number[],exits:[number,number][]}} grid
 * @param {{cells:number[], supports?:number[], prerequisites?:number[]}} proposal
 */
export function place(grid, proposal) {
  assertGrid(grid);
  if (!proposal || typeof proposal !== "object") throw new TypeError("proposal must be an object");
  const cells = proposal.cells;
  assertCells(cells);
  const n = grid.width * grid.height;
  const blockedSet = new Set(grid.blocked);
  for (const c of cells) {
    if (c < 0 || c >= n) throw new RangeError("cell index out of bounds");
    if (blockedSet.has(c)) throw new Error("cell already occupied or blocked");
  }
  if (new Set(cells).size !== cells.length) throw new Error("duplicate cell in proposal");
  if (proposal.supports) {
    if (!Array.isArray(proposal.supports) || !proposal.supports.every(isInt)) throw new TypeError("supports must be integers");
    for (const s of proposal.supports) if (!blockedSet.has(s)) throw new Error("support prerequisite missing");
  }
  if (proposal.prerequisites) {
    if (!Array.isArray(proposal.prerequisites) || !proposal.prerequisites.every(isInt)) throw new TypeError("prerequisites must be integers");
    for (const p of proposal.prerequisites) if (!blockedSet.has(p)) throw new Error("prerequisite missing");
  }
  const next = new Set(blockedSet);
  for (const c of cells) next.add(c);
  if (!connected(grid.width, grid.height, next)) throw new Error("placement would disconnect grid");
  if (!hasExits(grid, next)) throw new Error("placement would block an exit");
  const sorted = [...cells].sort((a, b) => a - b);
  const blocked = [...next].sort((a, b) => a - b);
  const out = cloneGrid(grid, blocked);
  const id = String(++out.generation)
  out.structures.push({id,cells:sorted,supports:[...(proposal.supports??[])]})
  return {grid:out,receipt:{id,cells:sorted.slice()}}
}

/**
 * Demolish owned cells from a receipt.
 * @param {{width:number,height:number,blocked:number[],exits:[number,number][]}} grid
 * @param {{id:string,cells:number[]}} receipt
 */
export function demolish(grid, receipt) {
  assertGrid(grid);
  const row=owned(grid,receipt)
  const cells=new Set(row.cells)
  if(grid.structures.some(s=>s.supports.some(i=>cells.has(i))))throw Error("support still in use")
  const out=cloneGrid(grid,grid.blocked.filter(i=>!cells.has(i)))
  out.structures=out.structures.filter(s=>s.id!==row.id)
  return out
}

/**
 * Upgrade an owned placement by adding cells.
 * @param {{width:number,height:number,blocked:number[],exits:[number,number][]}} grid
 * @param {{id:string,cells:number[]}} receipt
 * @param {{add?:number[]}} proposal
 */
export function upgrade(grid, receipt, proposal) {
  assertGrid(grid);
  const row=owned(grid,receipt)
  const blockedSet=new Set(grid.blocked)
  if (!proposal || typeof proposal !== "object") throw new TypeError("proposal must be an object");
  const add = proposal.add;
  assertCells(add);
  const n = grid.width * grid.height;
  const next = new Set(blockedSet);
  for (const c of add) {
    if (c < 0 || c >= n) throw new RangeError("cell index out of bounds");
    if (next.has(c)) throw new Error("cell already occupied");
    next.add(c);
  }
  if (new Set(add).size !== add.length) throw new Error("duplicate cell in proposal");
  if (!connected(grid.width, grid.height, next)) throw new Error("upgrade would disconnect grid");
  if (!hasExits(grid, next)) throw new Error("upgrade would block an exit");
  const result=cloneGrid(grid, [...next].sort((a,b)=>a-b))
  result.structures.find(r=>r.id===row.id).cells.push(...add)
  return result
}
