const EPS = 1e-9;

function validatePoint(point, label) {
  if (
    !Array.isArray(point) ||
    point.length !== 2 ||
    typeof point[0] !== "number" ||
    typeof point[1] !== "number" ||
    !Number.isFinite(point[0]) ||
    !Number.isFinite(point[1])
  ) {
    throw new TypeError(`${label} must be a [x, y] pair of finite numbers`);
  }
  return [point[0], point[1]];
}

function cross(ax, ay, bx, by) {
  return ax * by - ay * bx;
}

function dist(a, b) {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function normalizeConvexPolygon(rawPoints, regionId) {
  if (!Array.isArray(rawPoints) || rawPoints.length < 3) {
    throw new TypeError(`Region "${regionId}" must have at least 3 points`);
  }
  const points = rawPoints.map((pt, idx) =>
    validatePoint(pt, `Region "${regionId}" point[${idx}]`)
  );

  const n = points.length;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    area2 += cross(a[0], a[1], b[0], b[1]);
  }
  if (Math.abs(area2) <= EPS) {
    throw new RangeError(`Region "${regionId}" has zero area`);
  }
  if (area2 < 0) {
    points.reverse();
  }

  let totalTurn = 0;
  const edgeLengths = new Array(n);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n];
    const curr = points[i];
    const next = points[(i + 1) % n];

    if (curr[0] < minX) minX = curr[0];
    if (curr[1] < minY) minY = curr[1];
    if (curr[0] > maxX) maxX = curr[0];
    if (curr[1] > maxY) maxY = curr[1];

    const e1x = curr[0] - prev[0];
    const e1y = curr[1] - prev[1];
    const e2x = next[0] - curr[0];
    const e2y = next[1] - curr[1];
    const len1 = Math.hypot(e1x, e1y);
    const len2 = Math.hypot(e2x, e2y);

    if (len1 <= EPS || len2 <= EPS) {
      throw new RangeError(`Region "${regionId}" has a degenerate edge`);
    }
    edgeLengths[i] = len2;

    const c = cross(e1x, e1y, e2x, e2y);
    const d = e1x * e2x + e1y * e2y;
    const tol = EPS * len1 * len2;

    if (c < -tol) {
      throw new RangeError(`Region "${regionId}" must be convex`);
    }
    if (Math.abs(c) <= tol && d < 0) {
      throw new RangeError(`Region "${regionId}" has a 180-degree turn`);
    }
    totalTurn += Math.atan2(Math.max(0, c), d);
  }

  if (Math.abs(totalTurn - 2 * Math.PI) > 1e-4) {
    throw new RangeError(`Region "${regionId}" must be a simple convex polygon`);
  }

  return { points, edgeLengths, minX, minY, maxX, maxY };
}

function pointInRegion(point, region) {
  const px = point[0];
  const py = point[1];
  if (
    px < region.minX - EPS ||
    px > region.maxX + EPS ||
    py < region.minY - EPS ||
    py > region.maxY + EPS
  ) {
    return false;
  }
  const pts = region.points;
  const lens = region.edgeLengths;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const c = cross(b[0] - a[0], b[1] - a[1], px - a[0], py - a[1]);
    if (c < -EPS * lens[i]) {
      return false;
    }
  }
  return true;
}

function findSharedPortal(regA, regB) {
  if (
    regA.maxX < regB.minX - EPS ||
    regB.maxX < regA.minX - EPS ||
    regA.maxY < regB.minY - EPS ||
    regB.maxY < regA.minY - EPS
  ) {
    return null;
  }

  const ptsA = regA.points;
  const ptsB = regB.points;
  const lenA = regA.edgeLengths;
  const nA = ptsA.length;
  const nB = ptsB.length;

  for (let i = 0; i < nA; i++) {
    const a1 = ptsA[i];
    const a2 = ptsA[(i + 1) % nA];
    const segLen = lenA[i];
    const ux = (a2[0] - a1[0]) / segLen;
    const uy = (a2[1] - a1[1]) / segLen;

    for (let j = 0; j < nB; j++) {
      const b1 = ptsB[j];
      const b2 = ptsB[(j + 1) % nB];

      // Adjacent non-overlapping CCW polygons have anti-parallel shared edges.
      const bx = b2[0] - b1[0];
      const by = b2[1] - b1[1];
      if (ux * bx + uy * by >= -EPS) {
        continue;
      }

      const d1 = cross(ux, uy, b1[0] - a1[0], b1[1] - a1[1]);
      if (Math.abs(d1) > EPS) continue;
      const d2 = cross(ux, uy, b2[0] - a1[0], b2[1] - a1[1]);
      if (Math.abs(d2) > EPS) continue;

      const t1 = (b1[0] - a1[0]) * ux + (b1[1] - a1[1]) * uy;
      const t2 = (b2[0] - a1[0]) * ux + (b2[1] - a1[1]) * uy;
      const tMin = Math.max(0, Math.min(t1, t2));
      const tMax = Math.min(segLen, Math.max(t1, t2));

      if (tMax - tMin > EPS) {
        const tMid = (tMin + tMax) * 0.5;
        return {
          p1: [a1[0] + ux * tMin, a1[1] + uy * tMin],
          p2: [a1[0] + ux * tMax, a1[1] + uy * tMax],
          mid: [a1[0] + ux * tMid, a1[1] + uy * tMid],
        };
      }
    }
  }
  return null;
}

function createMinHeap() {
  const heap = [];

  function less(a, b) {
    return a.dist !== b.dist ? a.dist < b.dist : a.id < b.id;
  }

  return {
    get size() {
      return heap.length;
    },
    push(item) {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (!less(heap[i], heap[parent])) break;
        const tmp = heap[i];
        heap[i] = heap[parent];
        heap[parent] = tmp;
        i = parent;
      }
    },
    pop() {
      if (heap.length === 0) return null;
      const top = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        const len = heap.length;
        while (true) {
          const left = i * 2 + 1;
          const right = left + 1;
          let smallest = i;
          if (left < len && less(heap[left], heap[smallest])) {
            smallest = left;
          }
          if (right < len && less(heap[right], heap[smallest])) {
            smallest = right;
          }
          if (smallest === i) break;
          const tmp = heap[i];
          heap[i] = heap[smallest];
          heap[smallest] = tmp;
          i = smallest;
        }
      }
      return top;
    },
  };
}

function isCollinearBetween(a, b, c) {
  const acx = c[0] - a[0];
  const acy = c[1] - a[1];
  const lenAC = Math.hypot(acx, acy);
  if (lenAC <= EPS) return true;
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  if (Math.abs(cross(acx, acy, abx, aby)) > EPS * lenAC) {
    return false;
  }
  const proj = abx * acx + aby * acy;
  return proj >= -EPS * lenAC && proj <= lenAC * lenAC + EPS * lenAC;
}

export function createNavMesh(regions, links = []) {
  if (!Array.isArray(regions)) {
    throw new TypeError("regions must be an array");
  }
  if (!Array.isArray(links)) {
    throw new TypeError("links must be an array");
  }

  const regionList = [];
  const regionById = new Map();

  for (let i = 0; i < regions.length; i++) {
    const raw = regions[i];
    if (!raw || typeof raw !== "object") {
      throw new TypeError(`regions[${i}] must be an object`);
    }
    if (typeof raw.id !== "string" || raw.id.length === 0) {
      throw new TypeError(`regions[${i}].id must be a non-empty string`);
    }
    if (regionById.has(raw.id)) {
      throw new RangeError(`Duplicate region id "${raw.id}"`);
    }
    if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
      throw new TypeError(`Region "${raw.id}".enabled must be a boolean`);
    }

    const poly = normalizeConvexPolygon(raw.points, raw.id);
    const region = {
      index: i,
      id: raw.id,
      enabled: raw.enabled ?? true,
      points: poly.points,
      edgeLengths: poly.edgeLengths,
      minX: poly.minX,
      minY: poly.minY,
      maxX: poly.maxX,
      maxY: poly.maxY,
      outgoing: [],
    };
    regionList.push(region);
    regionById.set(raw.id, region);
  }

  // Transitions indexed 0..T-1; state IDs: START = 0, END = 1, transition t = t + 2.
  const transitions = [];

  function addTransition(fromIdx, toIdx, entry, exit, kind) {
    const t = {
      id: transitions.length,
      from: fromIdx,
      to: toIdx,
      entry,
      exit,
      crossCost: kind === "portal" ? 0 : dist(entry, exit),
      kind,
    };
    transitions.push(t);
    regionList[fromIdx].outgoing.push(t);
  }

  // Infer shared edges between all pairs of regions in deterministic input order.
  for (let i = 0; i < regionList.length; i++) {
    for (let j = i + 1; j < regionList.length; j++) {
      const portal = findSharedPortal(regionList[i], regionList[j]);
      if (portal) {
        addTransition(i, j, portal.mid, portal.mid, "portal");
        addTransition(j, i, portal.mid, portal.mid, "portal");
      }
    }
  }

  // Register explicit links.
  for (let i = 0; i < links.length; i++) {
    const raw = links[i];
    if (!raw || typeof raw !== "object") {
      throw new TypeError(`links[${i}] must be an object`);
    }
    if (typeof raw.from !== "string" || !regionById.has(raw.from)) {
      throw new RangeError(`links[${i}].from references unknown region "${raw.from}"`);
    }
    if (typeof raw.to !== "string" || !regionById.has(raw.to)) {
      throw new RangeError(`links[${i}].to references unknown region "${raw.to}"`);
    }
    if (raw.bidirectional !== undefined && typeof raw.bidirectional !== "boolean") {
      throw new TypeError(`links[${i}].bidirectional must be a boolean`);
    }
    const a = validatePoint(raw.a, `links[${i}].a`);
    const b = validatePoint(raw.b, `links[${i}].b`);
    const bidirectional = raw.bidirectional ?? true;

    const fromRegion = regionById.get(raw.from);
    const toRegion = regionById.get(raw.to);

    addTransition(fromRegion.index, toRegion.index, a, b, "link");
    if (bidirectional) {
      addTransition(toRegion.index, fromRegion.index, b, a, "link");
    }
  }

  let revision = 0;

  function locateEnabledRegions(point) {
    const matches = [];
    for (let i = 0; i < regionList.length; i++) {
      const r = regionList[i];
      if (r.enabled && pointInRegion(point, r)) {
        matches.push(r.index);
      }
    }
    return matches;
  }

  function locate(point) {
    const pt = validatePoint(point, "point");
    for (let i = 0; i < regionList.length; i++) {
      const r = regionList[i];
      if (r.enabled && pointInRegion(pt, r)) {
        return r.id;
      }
    }
    return null;
  }

  function setEnabled(id, enabled) {
    if (typeof id !== "string" || !regionById.has(id)) {
      throw new RangeError(`Unknown region id "${id}"`);
    }
    if (typeof enabled !== "boolean") {
      throw new TypeError("enabled must be a boolean");
    }
    const region = regionById.get(id);
    if (region.enabled !== enabled) {
      region.enabled = enabled;
      revision += 1;
    }
  }

  function route(start, end) {
    const startPt = validatePoint(start, "start");
    const endPt = validatePoint(end, "end");

    const startRegions = locateEnabledRegions(startPt);
    if (startRegions.length === 0) return [];
    const endRegions = locateEnabledRegions(endPt);
    if (endRegions.length === 0) return [];

    const endRegionSet = new Set(endRegions);
    for (let i = 0; i < startRegions.length; i++) {
      if (endRegionSet.has(startRegions[i])) {
        if (dist(startPt, endPt) <= EPS) {
          return [[startPt[0], startPt[1]]];
        }
        return [
          [startPt[0], startPt[1]],
          [endPt[0], endPt[1]],
        ];
      }
    }

    const START_STATE = 0;
    const END_STATE = 1;
    const numStates = transitions.length + 2;
    const bestDist = new Float64Array(numStates);
    bestDist.fill(Infinity);
    const prevState = new Int32Array(numStates);
    prevState.fill(-1);

    const heap = createMinHeap();
    bestDist[START_STATE] = 0;
    heap.push({ id: START_STATE, dist: 0 });

    function relax(fromId, toId, newDist) {
      if (
        newDist < bestDist[toId] ||
        (newDist === bestDist[toId] && fromId < prevState[toId])
      ) {
        bestDist[toId] = newDist;
        prevState[toId] = fromId;
        heap.push({ id: toId, dist: newDist });
      }
    }

    while (heap.size > 0) {
      const current = heap.pop();
      if (current.dist > bestDist[current.id]) continue;
      if (current.id === END_STATE) break;

      if (current.id === START_STATE) {
        for (let i = 0; i < startRegions.length; i++) {
          const reg = regionList[startRegions[i]];
          const outgoing = reg.outgoing;
          for (let j = 0; j < outgoing.length; j++) {
            const t = outgoing[j];
            if (!regionList[t.to].enabled) continue;
            const cost = dist(startPt, t.entry) + t.crossCost;
            relax(START_STATE, t.id + 2, current.dist + cost);
          }
        }
      } else {
        const t = transitions[current.id - 2];
        const reg = regionList[t.to];
        if (!reg.enabled) continue;

        if (endRegionSet.has(reg.index)) {
          relax(current.id, END_STATE, current.dist + dist(t.exit, endPt));
        }

        const outgoing = reg.outgoing;
        for (let j = 0; j < outgoing.length; j++) {
          const nextT = outgoing[j];
          if (!regionList[nextT.to].enabled) continue;
          const cost = dist(t.exit, nextT.entry) + nextT.crossCost;
          relax(current.id, nextT.id + 2, current.dist + cost);
        }
      }
    }

    if (!Number.isFinite(bestDist[END_STATE])) {
      return [];
    }

    const chain = [];
    let cursor = prevState[END_STATE];
    while (cursor !== START_STATE && cursor !== -1) {
      chain.push(transitions[cursor - 2]);
      cursor = prevState[cursor];
    }
    chain.reverse();

    const rawWaypoints = [{ point: [startPt[0], startPt[1]], removable: false }];
    for (let i = 0; i < chain.length; i++) {
      const t = chain[i];
      if (t.kind === "portal") {
        rawWaypoints.push({ point: [t.entry[0], t.entry[1]], removable: true });
      } else {
        rawWaypoints.push({ point: [t.entry[0], t.entry[1]], removable: false });
        rawWaypoints.push({ point: [t.exit[0], t.exit[1]], removable: false });
      }
    }
    rawWaypoints.push({ point: [endPt[0], endPt[1]], removable: false });

    // Deduplicate consecutive coincident points while preserving endpoints and link anchors.
    const deduped = [rawWaypoints[0]];
    for (let i = 1; i < rawWaypoints.length; i++) {
      const prev = deduped[deduped.length - 1];
      const curr = rawWaypoints[i];
      if (dist(prev.point, curr.point) <= EPS) {
        if (!curr.removable && prev.removable) {
          deduped[deduped.length - 1] = curr;
        } else if (i === rawWaypoints.length - 1 && deduped.length > 1) {
          deduped[deduped.length - 1] = curr;
        }
      } else {
        deduped.push(curr);
      }
    }

    // Remove strictly collinear intermediate portal midpoints (never alters walkable coverage).
    const simplified = [deduped[0]];
    for (let i = 1; i < deduped.length - 1; i++) {
      const prev = simplified[simplified.length - 1];
      const curr = deduped[i];
      const next = deduped[i + 1];
      if (curr.removable && isCollinearBetween(prev.point, curr.point, next.point)) {
        continue;
      }
      simplified.push(curr);
    }
    if (deduped.length > 1) {
      simplified.push(deduped[deduped.length - 1]);
    }

    return simplified.map((w) => w.point);
  }

  return {
    route,
    setEnabled,
    locate,
    get revision() {
      return revision;
    },
  };
}
