// Pure warehouse routing + socket building for Mauri. No imports.
// Usage:
//   const s = createSupply()
//   s.addWarehouse('a','wood',10); s.addWarehouse('b','wood',0)
//   s.addRoute('r1','a','b','wood',5,2); s.send('a','b','wood',4); s.tick(2)
//   s.addExit('e1'); s.addSocket('pillar','wood',1)
//   s.build('pillar','footing','wood',[],['e1'],true)

export function createSupply(config = {}) {
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const ok = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const nonNeg = (n, label) => {
    const v = n;
    ok(Number.isSafeInteger(v) && v >= 0, `invalid ${label}`);
    return v === 0 ? 0 : Math.floor(v);
  };
  const pos = (n, label) => {
    const v = nonNeg(n, label);
    ok(v > 0, `invalid ${label}`);
    return v;
  };
  const idOf = (v, label) => {
    ok(typeof v === 'string' && v.length > 0, `invalid ${label}`);
    return v;
  };

  const parse = (snapshot) => {
    ok(snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot), 'invalid snapshot');
    const src = snapshot;
    const warehouses = (Array.isArray(src.warehouses) ? src.warehouses : []).map((w) => ({
      id: idOf(w.id, 'warehouse'),
      material: idOf(w.material, 'material'),
      stock: nonNeg(w.stock == null ? 0 : w.stock, 'stock'),
    })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const routes = (Array.isArray(src.routes) ? src.routes : []).map((r) => ({
      id: idOf(r.id, 'route'),
      from: idOf(r.from, 'route from'),
      to: idOf(r.to, 'route to'),
      material: idOf(r.material, 'material'),
      capacity: nonNeg(r.capacity, 'capacity'),
      travelTicks: pos(r.travelTicks == null ? 1 : r.travelTicks, 'travelTicks'),
    })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const consignments = (Array.isArray(src.consignments) ? src.consignments : []).map((c) => ({
      id: idOf(c.id, 'consignment'),
      material: idOf(c.material, 'material'),
      amount: nonNeg(c.amount, 'amount'),
      remainingPath: (Array.isArray(c.remainingPath) ? c.remainingPath : []).map((p) => idOf(p, 'path')),
      routeIndex: nonNeg(c.routeIndex == null ? 0 : c.routeIndex, 'routeIndex'),
      ticksLeft: nonNeg(c.ticksLeft == null ? 0 : c.ticksLeft, 'ticksLeft'),
      origin: idOf(c.origin, 'origin'),
      destination: idOf(c.destination, 'destination'),
    })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const sockets = (Array.isArray(src.sockets) ? src.sockets : []).map((s) => ({
      id: idOf(s.id, 'socket'),
      material: idOf(s.material, 'material'),
      cost: nonNeg(s.cost == null ? 0 : s.cost, 'cost'),
    })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const exits = (Array.isArray(src.exits) ? src.exits : []).map((e) => ({
      id: idOf(e.id, 'exit'),
      age: nonNeg(e.age == null ? 0 : e.age, 'age'),
    })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const structures = (Array.isArray(src.structures) ? src.structures : []).map((s) => ({
      id: idOf(s.id, 'structure'),
      type: idOf(s.type, 'type'),
      cost: nonNeg(s.cost, 'cost'),
      material: idOf(s.material, 'material'),
      supportIds: (Array.isArray(s.supportIds) ? s.supportIds : []).map((x) => idOf(x, 'support')).sort(),
      exitIds: (Array.isArray(s.exitIds) ? s.exitIds : []).map((x) => idOf(x, 'exit')).sort(),
      loadBearing: !!s.loadBearing,
    })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    for (const rows of [warehouses, routes, consignments, sockets, exits, structures]) {
      ok(new Set(rows.map(row => row.id)).size === rows.length, 'duplicate id');
    }
    for (const r of routes) {
      ok(r.from !== r.to && [r.from,r.to].every(id => warehouses.some(w => w.id === id && w.material === r.material)), 'invalid route');
    }
    const reserved = new Map();
    for (const c of consignments) {
      let at = c.origin;
      ok(c.amount > 0 && c.routeIndex < c.remainingPath.length && c.ticksLeft > 0, 'invalid consignment');
      for (const [index, id] of c.remainingPath.entries()) {
        const r = routes.find(row => row.id === id);
        ok(r && r.from === at && r.material === c.material, 'invalid path');
        if (index === c.routeIndex) ok(c.ticksLeft <= r.travelTicks, 'invalid transit time');
        if (index >= c.routeIndex) {
          reserved.set(id, (reserved.get(id) ?? 0) + c.amount);
          ok(reserved.get(id) <= r.capacity, 'route capacity exceeded');
        }
        at = r.to;
      }
      ok(at === c.destination, 'invalid destination');
    }
    for (const row of structures) {
      ok(!sockets.some(s => s.id === row.id), 'occupied socket');
      ok(row.exitIds.length && row.exitIds.every(id => exits.some(e => e.id === id)), 'invalid exit');
    }
    const supported = new Set();
    for (let n = 0; n < structures.length; n++) {
      const before = supported.size;
      for (const row of structures) {
        if ((row.loadBearing || row.supportIds.length) && row.supportIds.every(id => supported.has(id))) supported.add(row.id);
      }
      if (supported.size === before) break;
    }
    ok(supported.size === structures.length, 'invalid support graph');
    return {
      warehouses,
      routes,
      consignments,
      sockets,
      exits,
      structures,
      tick: nonNeg(src.tick == null ? 0 : src.tick, 'tick'),
    };
  };

  let data = parse(config && typeof config === 'object' && !Array.isArray(config) ? config : {});

  const warehouse = (id) => data.warehouses.find((w) => w.id === id);
  const route = (id) => data.routes.find((r) => r.id === id);
  const materialAt = (id, material) => {
    const w = warehouse(id);
    ok(w, 'unknown warehouse');
    ok(w.material === material, 'material mismatch');
    return w;
  };
  // Reserve all future legs at dispatch. Release each leg when it is passed.
  const available = r => r.capacity - data.consignments.reduce((sum, c) =>
    sum + (c.remainingPath.includes(r.id, c.routeIndex) ? c.amount : 0), 0);

  const findPath = (from, to, material, amount=0) => {
    ok(from !== to && warehouse(from) && warehouse(to), 'unknown endpoint');
    const queue = [[from, []]];
    const seen = new Set([from]);
    while (queue.length) {
      const [at, path] = queue.shift();
      for (const r of data.routes) {
        if (r.from !== at || r.material !== material || available(r) < amount || seen.has(r.to)) continue;
        const next = path.concat(r.id);
        if (r.to === to) return next;
        seen.add(r.to);
        queue.push([r.to, next]);
      }
    }
    if (amount>0) {findPath(from,to,material); throw new Error('route capacity exceeded');}
    throw new Error('no route');
  };

  const atomic = (fn) => {
    const before = clone(data);
    try {
      const out = fn();
      return out;
    } catch (e) {
      data = before;
      throw e;
    }
  };

  const api = {
    snapshot() {
      return clone(data);
    },

    restore(snapshot) {
      return atomic(() => {
        data = parse(clone(snapshot));
        return api.snapshot();
      });
    },

    addWarehouse(id, material, stock) {
      id = idOf(id, 'warehouse');
      material = idOf(material, 'material');
      stock = nonNeg(stock, 'stock');
      ok(!warehouse(id), 'duplicate warehouse');
      data.warehouses.push({ id, material, stock });
      data.warehouses.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      return api.snapshot();
    },

    addRoute(id, from, to, material, capacity, travelTicks) {
      id = idOf(id, 'route');
      from = idOf(from, 'route from');
      to = idOf(to, 'route to');
      material = idOf(material, 'material');
      ok(warehouse(from) && warehouse(to) && from !== to, 'invalid route');
      materialAt(from, material); materialAt(to, material);
      capacity = pos(capacity, 'capacity');
      travelTicks = pos(travelTicks, 'travelTicks');
      ok(!route(id), 'duplicate route');
      data.routes.push({ id, from, to, material, capacity, travelTicks });
      data.routes.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      return api.snapshot();
    },

    send(origin, destination, material, amount) {
      return atomic(() => {
        origin = idOf(origin, 'origin');
        destination = idOf(destination, 'destination');
        material = idOf(material, 'material');
        amount = pos(amount, 'amount');
        ok(origin !== destination && warehouse(origin) && warehouse(destination), 'unknown endpoint');
        const w = materialAt(origin, material);
        const dest = warehouse(destination);
        ok(dest.material === material, 'destination material mismatch');
        ok(w.stock >= amount, 'insufficient stock');
        const path = findPath(origin, destination, material, amount);
        ok(path.length > 0, 'no route');
        const first = route(path[0]);
        ok(first && first.capacity >= amount, 'route capacity exceeded');
        w.stock -= amount;
        data.consignments.push({
          id: `c${data.tick}-${data.consignments.length + 1}`,
          material,
          amount,
          remainingPath: path.slice(),
          routeIndex: 0,
          ticksLeft: first.travelTicks,
          origin,
          destination,
        });
        data.consignments.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        return api.snapshot();
      });
    },

    tick(amount = 1) {
      return atomic(() => {
        amount = nonNeg(amount, 'ticks');
        for (let i = 0; i < amount; i++) {
          data.tick++;
          for (const c of data.consignments) {
            c.ticksLeft--;
            if (c.ticksLeft !== 0) continue;
            c.routeIndex++;
            if (c.routeIndex >= c.remainingPath.length) {
              materialAt(c.destination, c.material).stock += c.amount;
              c.amount = 0;
            } else {
              const r = route(c.remainingPath[c.routeIndex]);
              ok(r && r.capacity >= c.amount, 'route capacity exceeded');
              c.ticksLeft = r.travelTicks;
            }
          }
          data.consignments = data.consignments
            .filter((c) => c.amount > 0)
            .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        }
        return api.snapshot();
      });
    },

    addExit(id, age = 0) {
      id = idOf(id, 'exit');
      age = nonNeg(age, 'age');
      ok(!data.exits.some((e) => e.id === id), 'duplicate exit');
      data.exits.push({ id, age });
      data.exits.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      return api.snapshot();
    },

    addSocket(id, material, cost) {
      id = idOf(id, 'socket');
      material = idOf(material, 'material');
      cost = nonNeg(cost, 'cost');
      ok(!data.structures.some(s => s.id === id), 'occupied socket');
      ok(!data.sockets.some((s) => s.id === id), 'duplicate socket');
      data.sockets.push({ id, material, cost });
      data.sockets.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      return api.snapshot();
    },

    build(id, type, material, supportIds = [], exitIds = [], loadBearing = false) {
      return atomic(() => {
        id = idOf(id, 'structure');
        type = idOf(type, 'type');
        material = idOf(material, 'material');
        ok(Array.isArray(supportIds) && Array.isArray(exitIds), 'invalid support or exit');
        ok(!data.structures.some((s) => s.id === id), 'duplicate structure');
        const supports = supportIds.map((s) => idOf(s, 'support'));
        const exits = exitIds.map((e) => idOf(e, 'exit'));
        ok(supports.length > 0 || loadBearing, 'support required');
        ok(exits.length > 0, 'exit required');
        const socket = data.sockets.find((s) => s.id === id);
        ok(socket, 'socket required');
        ok(socket.material === material, 'socket material mismatch');
        ok(supports.every((s) => data.structures.some((x) => x.id === s)), 'unknown support');
        ok(exits.every((e) => data.exits.some((x) => x.id === e)), 'unknown exit');
        const w = data.warehouses.find((x) => x.material === material && x.stock >= socket.cost);
        ok(w, 'insufficient materials');
        w.stock -= socket.cost;
        data.structures.push({
          id,
          type,
          material,
          cost: socket.cost,
          supportIds: [...new Set(supports)].sort(),
          exitIds: [...new Set(exits)].sort(),
          loadBearing: !!loadBearing,
        });
        data.structures.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        data.sockets = data.sockets.filter((s) => s.id !== id);
        return api.snapshot();
      });
    },

    removeStructure(id) {
      return atomic(() => {
        id = idOf(id, 'structure');
        const s = data.structures.find((x) => x.id === id);
        ok(s, 'unknown structure');
        ok(!s.loadBearing, 'load bearing structure');
        ok(!data.structures.some((x) => x.id !== id && x.supportIds.includes(id)), 'structure supports others');
        data.structures = data.structures.filter((x) => x.id !== id);
        data.sockets.push({ id, material: s.material, cost: s.cost });
        data.sockets.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        return api.snapshot();
      });
    },
  };

  return api;
}
