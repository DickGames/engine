// Whole-world JSON revisions with idempotent commit receipts (process-local memory).

export const MAX_ID_BYTES = 128
/** Largest expected revision whose successor is an exact JS integer. */
export const MAX_EXPECTED_REVISION = Number.MAX_SAFE_INTEGER - 1

export class WorldStoreError extends Error {
  /**
   * @param {'InvalidInput' | 'AlreadyExists' | 'WouldBlock'} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message)
    this.name = 'WorldStoreError'
    this.code = code
  }
}

/**
 * @param {unknown} err
 * @param {'InvalidInput' | 'AlreadyExists' | 'WouldBlock'} code
 */
export function isWorldStoreError(err, code) {
  return err instanceof WorldStoreError && err.code === code
}

function idByteLength(id) {
  return new TextEncoder().encode(id).length
}

function validateId(id) {
  const len = idByteLength(id)
  if (len === 0 || len > MAX_ID_BYTES) {
    throw new WorldStoreError(
      'InvalidInput',
      'world and request ids must be 1–128 bytes',
    )
  }
}

/** Rejects empty or oversized world ids (>128 bytes). */
export function validateWorld(world) {
  if (typeof world !== 'string') {
    throw new WorldStoreError('InvalidInput', 'world and request ids must be 1–128 bytes')
  }
  validateId(world)
}

/** Rejects empty/oversized ids, invalid JSON bodies, and unsafe numeric revisions. */
export function validate(world, expected, request, body) {
  if (typeof world !== 'string' || typeof request !== 'string' || typeof body !== 'string') {
    throw new WorldStoreError('InvalidInput', 'world and request ids must be 1–128 bytes')
  }
  validateId(world)
  validateId(request)
  if (
    typeof expected !== 'number' ||
    !Number.isInteger(expected) ||
    expected < 0 ||
    expected > MAX_EXPECTED_REVISION
  ) {
    throw new WorldStoreError(
      'InvalidInput',
      'expected revision and successor must be safe integers',
    )
  }
  try {
    JSON.parse(body)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new WorldStoreError('InvalidInput', `invalid world JSON: ${msg}`)
  }
}

const RECEIPT_CONFLICT =
  'request already used with a different expected or body'
const STALE_REVISION = 'stale world revision'

/**
 * @param {Map<string, { revision: number, body: string }>} worlds
 * @param {Map<string, { expected: number, body: string, revision: number }>} receipts
 * @param {string} world
 * @param {string} request
 */
function receiptKey(world, request) {
  return `${world}\u0000${request}`
}

/**
 * @param {Map<string, { revision: number, body: string }>} worlds
 * @param {Map<string, { expected: number, body: string, revision: number }>} receipts
 */
export function commitMemoryWorld(worlds, receipts, world, expected, request, body) {
  validate(world, expected, request, body)
  const key = receiptKey(world, request)
  const prior = receipts.get(key)
  if (prior) {
    if (prior.expected === expected && prior.body === body) {
      return prior.revision
    }
    throw new WorldStoreError('AlreadyExists', RECEIPT_CONFLICT)
  }

  const current = worlds.get(world)?.revision ?? 0
  if (current !== expected) {
    throw new WorldStoreError('WouldBlock', STALE_REVISION)
  }

  const revision = expected + 1
  worlds.set(world, { revision, body })
  receipts.set(key, { expected, body, revision })
  return revision
}

/** Process-local world store. Independent instances do not share state. */
export function createMemoryWorldStore() {
  /** @type {Map<string, { revision: number, body: string }>} */
  const worlds = new Map()
  /** @type {Map<string, { expected: number, body: string, revision: number }>} */
  const receipts = new Map()

  return {
    /**
     * @param {string} world
     * @returns {null | { body: string, revision: number }}
     */
    load(world) {
      validateWorld(world)
      const snap = worlds.get(world)
      if (!snap) return null
      return { body: snap.body, revision: snap.revision }
    },

    /**
     * @param {string} world
     * @param {number} expected
     * @param {string} request
     * @param {string} body
     * @returns {number}
     */
    commit(world, expected, request, body) {
      return commitMemoryWorld(worlds, receipts, world, expected, request, body)
    },

    close() {},
  }
}