// Standalone WebAssembly wrapper for mauri-physics2-web (Rapier2D 2D physics).
// Zero JS imports; one WASM instantiation per created world.

const ERR_INVALID_WORLD = -1
const ERR_INVALID_BODY = -2
const ERR_INVALID_ARG = -3
const ERR_OVERFLOW = -4

const KIND_FIXED = 0
const KIND_DYNAMIC = 1
const DEBUG_STRIDE = 7

function requireFinite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`Expected finite number ${name}`)
  }
  return value
}

function requireId(id, name = 'id') {
  if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff) {
    throw new RangeError(`Expected positive integer ${name}`)
  }
  return id >>> 0
}

function errorFromCode(code, action) {
  if (code === ERR_INVALID_WORLD) return new Error(`Physics world disposed or invalid (${action})`)
  if (code === ERR_INVALID_BODY) return new RangeError(`Unknown physics body (${action})`)
  if (code === ERR_INVALID_ARG) return new RangeError(`Invalid physics argument (${action})`)
  if (code === ERR_OVERFLOW) return new RangeError(`Physics ID overflow (${action})`)
  return new Error(`Physics error ${code} (${action})`)
}

/**
 * Instantiate a standalone 2D Rapier physics world from compiled `mauri-physics2-web` WASM bytes.
 *
 * @param {ArrayBuffer | ArrayBufferView | WebAssembly.Module} bytes
 * @param {{ gravity?: number }} [options]
 */
export async function createPhysics(bytes, {gravity = 9.81} = {}) {
  requireFinite(gravity, 'gravity')

  let instance
  if (bytes instanceof WebAssembly.Module) {
    instance = await WebAssembly.instantiate(bytes, {})
  } else if (bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes)) {
    const result = await WebAssembly.instantiate(bytes, {})
    instance = result.instance
  } else {
    throw new TypeError('Expected WebAssembly bytes (ArrayBuffer, TypedArray, or WebAssembly.Module)')
  }

  const exports = instance.exports
  const worldId = exports.physics_world_new(gravity)
  if (worldId === 0) {
    throw errorFromCode(exports.physics_last_error(), 'createPhysics')
  }

  let disposed = false

  function assertAlive() {
    if (disposed) throw new Error('Physics world disposed')
  }

  function readF32(len) {
    if (len <= 0) return []
    const ptr = exports.physics_f32_ptr()
    const view = new Float32Array(exports.memory.buffer, ptr, len)
    return Array.from(view)
  }

  function readPairs(count) {
    if (count <= 0) return []
    const ptr = exports.physics_u32_ptr()
    const view = new Uint32Array(exports.memory.buffer, ptr, count * 2)
    const pairs = new Array(count)
    for (let i = 0; i < count; i++) {
      pairs[i] = [view[i * 2], view[i * 2 + 1]]
    }
    return pairs
  }

  return {
    add({kind = 'dynamic', x = 0, y = 0, width, height, radius = 0, sensor = false, ccd = false} = {}) {
      assertAlive()
      let kindCode
      if (kind === 'dynamic') kindCode = KIND_DYNAMIC
      else if (kind === 'fixed') kindCode = KIND_FIXED
      else throw new RangeError(`Expected kind "dynamic" or "fixed", got ${String(kind)}`)

      requireFinite(x, 'x')
      requireFinite(y, 'y')

      let w = 0
      let h = 0
      let r = 0
      if (radius !== undefined && radius !== null && radius !== 0) {
        r = requireFinite(radius, 'radius')
        if (r <= 0) throw new RangeError('Expected positive radius')
      } else {
        w = requireFinite(width, 'width')
        h = requireFinite(height, 'height')
        if (w <= 0 || h <= 0) throw new RangeError('Expected positive width and height')
      }

      const id = exports.physics_add_body(
        worldId,
        kindCode,
        x,
        y,
        w,
        h,
        r,
        sensor ? 1 : 0,
        ccd ? 1 : 0,
      )
      if (id === 0) throw errorFromCode(exports.physics_last_error(), 'add')
      return id
    },

    step(dt) {
      assertAlive()
      requireFinite(dt, 'dt')
      if (dt < 0) throw new RangeError('Expected non-negative dt')
      const rc = exports.physics_step(worldId, dt)
      if (rc < 0) throw errorFromCode(rc, 'step')
    },

    position(id) {
      assertAlive()
      const rc = exports.physics_position(worldId, requireId(id))
      if (rc < 0) throw errorFromCode(rc, 'position')
      return readF32(2)
    },

    velocity(id) {
      assertAlive()
      const rc = exports.physics_velocity(worldId, requireId(id))
      if (rc < 0) throw errorFromCode(rc, 'velocity')
      return readF32(2)
    },

    impulse(id, x, y) {
      assertAlive()
      const rc = exports.physics_impulse(
        worldId,
        requireId(id),
        requireFinite(x, 'x'),
        requireFinite(y, 'y'),
      )
      if (rc < 0) throw errorFromCode(rc, 'impulse')
    },

    remove(id) {
      assertAlive()
      const rc = exports.physics_remove_body(worldId, requireId(id))
      if (rc === ERR_INVALID_BODY) return false
      if (rc < 0) throw errorFromCode(rc, 'remove')
      return true
    },

    contacts() {
      assertAlive()
      const count = exports.physics_contacts(worldId)
      if (count < 0) throw errorFromCode(count, 'contacts')
      return readPairs(count)
    },

    sensors() {
      assertAlive()
      const count = exports.physics_sensors(worldId)
      if (count < 0) throw errorFromCode(count, 'sensors')
      return readPairs(count)
    },

    joint(a, b, ax, ay, bx, by) {
      assertAlive()
      const rc = exports.physics_joint(
        worldId,
        requireId(a, 'a'),
        requireId(b, 'b'),
        requireFinite(ax, 'ax'),
        requireFinite(ay, 'ay'),
        requireFinite(bx, 'bx'),
        requireFinite(by, 'by'),
      )
      if (rc < 0) throw errorFromCode(rc, 'joint')
    },

    sleeping(id) {
      assertAlive()
      const rc = exports.physics_is_sleeping(worldId, requireId(id))
      if (rc < 0) throw errorFromCode(rc, 'sleeping')
      return rc !== 0
    },

    debug() {
      assertAlive()
      const count = exports.physics_debug(worldId)
      if (count < 0) throw errorFromCode(count, 'debug')
      if (count === 0) return []
      const ids = new Uint32Array(exports.memory.buffer, exports.physics_u32_ptr(), count)
      const floats = new Float32Array(
        exports.memory.buffer,
        exports.physics_f32_ptr(),
        count * DEBUG_STRIDE,
      )
      const bodies = new Array(count)
      for (let i = 0; i < count; i++) {
        const o = i * DEBUG_STRIDE
        bodies[i] = {
          id: ids[i],
          x: floats[o],
          y: floats[o + 1],
          width: floats[o + 2],
          height: floats[o + 3],
          radius: floats[o + 4],
          angle: floats[o + 5],
          sensor: floats[o + 6] !== 0,
        }
      }
      return bodies
    },

    dispose() {
      if (disposed) return
      disposed = true
      exports.physics_world_dispose(worldId)
    },
  }
}
