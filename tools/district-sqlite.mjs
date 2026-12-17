// SQLite whole-world snapshots. Durability is table rows, not file locks.

import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  WorldStoreError,
  validate,
  validateWorld,
} from '../web/gameplay/district-world.mjs'

const RECEIPT_CONFLICT =
  'request already used with a different expected or body'
const STALE_REVISION = 'stale world revision'

/**
 * @param {string} path
 */
export function createSqliteWorldStore(path) {
  if (typeof path !== 'string' || path === '') {
    throw new TypeError('Expected non-empty path')
  }
  const parent = dirname(path)
  if (parent && parent !== '.') {
    mkdirSync(parent, { recursive: true })
  }

  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout = 8000')
  db.exec(readFileSync(new URL('../crates/persistence/src/world.sql',import.meta.url),'utf8'))

  const selectWorld = db.prepare(
    'SELECT revision, body FROM mauri_worlds WHERE world = ?',
  )
  const selectReceipt = db.prepare(
    `SELECT expected, body, revision FROM mauri_world_receipts
     WHERE world = ? AND request = ?`,
  )
  const selectRevision = db.prepare(
    'SELECT revision FROM mauri_worlds WHERE world = ?',
  )
  const upsertWorld = db.prepare(
    `INSERT INTO mauri_worlds(world, revision, body) VALUES(?, ?, ?)
     ON CONFLICT(world) DO UPDATE SET
       revision = excluded.revision,
       body = excluded.body`,
  )
  const insertReceipt = db.prepare(
    `INSERT INTO mauri_world_receipts(world, request, expected, body, revision)
     VALUES(?, ?, ?, ?, ?)`,
  )

  function rollbackQuiet() {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* no active transaction */
    }
  }

  return {
    /**
     * @param {string} world
     * @returns {null | { body: string, revision: number }}
     */
    load(world) {
      validateWorld(world)
      const row = selectWorld.get(world)
      if (!row) return null
      return { body: row.body, revision: Number(row.revision) }
    },

    /**
     * @param {string} world
     * @param {number} expected
     * @param {string} request
     * @param {string} body
     * @returns {number}
     */
    commit(world, expected, request, body) {
      validate(world, expected, request, body)
      db.exec('BEGIN IMMEDIATE')
      try {
        const receipt = selectReceipt.get(world, request)
        if (receipt) {
          const gotExpected = Number(receipt.expected)
          const gotBody = receipt.body
          const gotRevision = Number(receipt.revision)
          if (gotExpected === expected && gotBody === body) {
            rollbackQuiet()
            return gotRevision
          }
          rollbackQuiet()
          throw new WorldStoreError('AlreadyExists', RECEIPT_CONFLICT)
        }

        const currentRow = selectRevision.get(world)
        const current = currentRow ? Number(currentRow.revision) : 0
        if (current !== expected) {
          rollbackQuiet()
          throw new WorldStoreError('WouldBlock', STALE_REVISION)
        }

        const revision = expected + 1
        upsertWorld.run(world, revision, body)
        insertReceipt.run(world, request, expected, body, revision)
        db.exec('COMMIT')
        return revision
      } catch (err) {
        rollbackQuiet()
        throw err
      }
    },

    close() {
      db.close()
    },
  }
}