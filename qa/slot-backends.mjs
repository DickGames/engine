import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { chromium } from '../tools/node_modules/playwright-core/index.mjs';

const GAME_A = 'alpha/one';
const GAME_B = 'alpha/one:extra';
const UNSAFE_INT_JSON =
  '{"format":1,"game":"alpha/one","id":9007199254740993,"neg":-9007199254740995,"big":18446744073709551615,"raw":  [ 1 ,  2 ],"text":"line1\\nline2\\u0000\\u2603"}';
const BETA_JSON = '{"game":"beta","n":9007199254740997}';
const MAX_SLOT = 'a'.repeat(64);
const INVALID_SLOTS = ['', 'UPPER', 'bad space', 'bad/slash', 'bad.dot', 'bad:colon', 'a'.repeat(65), null, 123];
const INVALID_SLOT_MESSAGE = 'Use 1\u201364 lowercase letters, digits, dashes or underscores for a slot';

const [saveSlotsSource, indexedDbSlotsSource] = await Promise.all([
  readFile(new URL('../web/save-slots.js', import.meta.url), 'utf8'),
  readFile(new URL('../web/indexeddb-slots.mjs', import.meta.url), 'utf8'),
]);

const routes = new Map([
  ['/', ['text/html; charset=utf-8', '<!doctype html><meta charset="utf-8"><title>slot-backends</title>']],
  ['/web/save-slots.js', ['text/javascript; charset=utf-8', saveSlotsSource]],
  ['/web/indexeddb-slots.mjs', ['text/javascript; charset=utf-8', indexedDbSlotsSource]],
]);

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  if (pathname === '/favicon.ico') {
    res.writeHead(204).end();
    return;
  }
  const entry = routes.get(pathname);
  if (!entry) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
    return;
  }
  res.writeHead(200, {
    'content-type': entry[0],
    'cache-control': 'no-store',
  }).end(entry[1]);
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});

const { port } = server.address();
const origin = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ channel: 'chrome' });

try {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    page.on('request', (req) => {
      if (!req.url().startsWith(origin)) errors.push(`external request: ${req.url()}`);
    });

    await page.goto(`${origin}/`, { waitUntil: 'load' });

    const phase1 = await page.evaluate(
      async ({ gameA, gameB, unsafeIntJson, betaJson, maxSlot, invalidSlots }) => {
        const { createMemorySlots, openSaveSlots } = await import('/web/save-slots.js');
        const { openIndexedDBSlots } = await import('/web/indexeddb-slots.mjs');

        async function capture(fn) {
          try {
            const value = await fn();
            return value === undefined ? { ok: true } : { ok: true, value };
          } catch (err) {
            return { ok: false, message: err instanceof Error ? err.message : String(err) };
          }
        }

        async function replay(openBackend) {
          const a = await openBackend(gameA);
          let b;
          try {
            b = await openBackend(gameB);
            const log = [];
            const step = async (name, fn) => {
              log.push([name, await capture(fn)]);
            };

            await step('init.listA', () => a.list());
            await step('init.listB', () => b.list());
            await step('init.readMissing', () => a.read('missing'));

            await step('write.z', () => a.write('slot_z', 'zeta'));
            await step('write.unsafe', () => a.write('a-1', unsafeIntJson));
            await step('write.empty', () => a.write('0_init', ''));
            await step('write.m1', () => a.write('m', 'first'));
            await step('write.max', () => a.write(maxSlot, 'boundary-64'));
            await step('write.m2', () => a.write('m', 'second'));
            await step('listA.sorted', () => a.list());
            await step('read.unsafe', () => a.read('a-1'));
            await step('read.empty', () => a.read('0_init'));
            await step('read.m2', () => a.read('m'));
            await step('read.max', () => a.read(maxSlot));

            await step('writeB.sharedName', () => b.write('a-1', betaJson));
            await step('writeB.only', () => b.write('beta_only', 'b-payload'));
            await step('listA.afterB', () => a.list());
            await step('listB.sorted', () => b.list());
            await step('readA.sharedName', () => a.read('a-1'));
            await step('readB.sharedName', () => b.read('a-1'));
            await step('readA.betaOnlyMissing', () => a.read('beta_only'));

            for (let i = 0; i < invalidSlots.length; i++) {
              const bad = invalidSlots[i];
              await step(`invalid[${i}].write`, () => a.write(bad, 'x'));
              await step(`invalid[${i}].read`, () => a.read(bad));
              await step(`invalid[${i}].remove`, () => a.remove(bad));
            }

            await step('remove.z.1', () => a.remove('slot_z'));
            await step('remove.z.2', () => a.remove('slot_z'));
            await step('read.z.afterRemove', () => a.read('slot_z'));
            await step('remove.never.1', () => a.remove('never_existed'));
            await step('remove.never.2', () => a.remove('never_existed'));
            await step('remove.max', () => a.remove(maxSlot));
            await step('listA.final', () => a.list());
            await step('listB.final', () => b.list());
            await step('readB.stillIntact', () => b.read('a-1'));

            return log;
          } finally {
            a.close?.();
            b?.close?.();
          }
        }

        return {
          memory: await replay((game) => createMemorySlots(game)),
          storage: await replay((game) => openSaveSlots(game, () => localStorage)),
          indexeddb: await replay((game) => openIndexedDBSlots(game)),
        };
      },
      {
        gameA: GAME_A,
        gameB: GAME_B,
        unsafeIntJson: UNSAFE_INT_JSON,
        betaJson: BETA_JSON,
        maxSlot: MAX_SLOT,
        invalidSlots: INVALID_SLOTS,
      },
    );

    assert.deepEqual(phase1.storage, phase1.memory, 'localStorage replay must match memory');
    assert.deepEqual(phase1.indexeddb, phase1.memory, 'IndexedDB replay must match memory');

    const steps = new Map(phase1.memory);
    assert.deepEqual(steps.get('init.listA'), { ok: true, value: [] });
    assert.deepEqual(steps.get('init.listB'), { ok: true, value: [] });
    assert.deepEqual(steps.get('init.readMissing'), { ok: false, message: 'No save in slot missing' });
    assert.deepEqual(steps.get('listA.sorted'), { ok: true, value: ['0_init', 'a-1', MAX_SLOT, 'm', 'slot_z'] });
    assert.deepEqual(steps.get('read.unsafe'), { ok: true, value: UNSAFE_INT_JSON });
    assert.deepEqual(steps.get('read.empty'), { ok: true, value: '' });
    assert.deepEqual(steps.get('read.m2'), { ok: true, value: 'second' });
    assert.deepEqual(steps.get('read.max'), { ok: true, value: 'boundary-64' });
    assert.deepEqual(steps.get('listA.afterB'), { ok: true, value: ['0_init', 'a-1', MAX_SLOT, 'm', 'slot_z'] });
    assert.deepEqual(steps.get('listB.sorted'), { ok: true, value: ['a-1', 'beta_only'] });
    assert.deepEqual(steps.get('readA.sharedName'), { ok: true, value: UNSAFE_INT_JSON });
    assert.deepEqual(steps.get('readB.sharedName'), { ok: true, value: BETA_JSON });
    assert.deepEqual(steps.get('readA.betaOnlyMissing'), { ok: false, message: 'No save in slot beta_only' });
    for (let i = 0; i < INVALID_SLOTS.length; i++) {
      assert.deepEqual(steps.get(`invalid[${i}].write`), { ok: false, message: INVALID_SLOT_MESSAGE });
      assert.deepEqual(steps.get(`invalid[${i}].read`), { ok: false, message: INVALID_SLOT_MESSAGE });
      assert.deepEqual(steps.get(`invalid[${i}].remove`), { ok: false, message: INVALID_SLOT_MESSAGE });
    }
    assert.deepEqual(steps.get('remove.z.1'), { ok: true });
    assert.deepEqual(steps.get('remove.z.2'), { ok: true });
    assert.deepEqual(steps.get('read.z.afterRemove'), { ok: false, message: 'No save in slot slot_z' });
    assert.deepEqual(steps.get('remove.never.1'), { ok: true });
    assert.deepEqual(steps.get('remove.never.2'), { ok: true });
    assert.deepEqual(steps.get('listA.final'), { ok: true, value: ['0_init', 'a-1', 'm'] });
    assert.deepEqual(steps.get('listB.final'), { ok: true, value: ['a-1', 'beta_only'] });
    assert.deepEqual(steps.get('readB.stillIntact'), { ok: true, value: BETA_JSON });

    await page.reload({ waitUntil: 'load' });

    const phase2 = await page.evaluate(
      async ({ gameA, gameB }) => {
        const { createMemorySlots, openSaveSlots, slotsNamespace } = await import('/web/save-slots.js');
        const { openIndexedDBSlots } = await import('/web/indexeddb-slots.mjs');

        async function capture(fn) {
          try {
            const value = await fn();
            return value === undefined ? { ok: true } : { ok: true, value };
          } catch (err) {
            return { ok: false, message: err instanceof Error ? err.message : String(err) };
          }
        }

        async function snapshot(openBackend) {
          const a = await openBackend(gameA);
          let b;
          try {
            b = await openBackend(gameB);
            const listA = await a.list();
            const listB = await b.list();
            const entriesA = {};
            for (const slot of listA) entriesA[slot] = await a.read(slot);
            const entriesB = {};
            for (const slot of listB) entriesB[slot] = await b.read(slot);
            return {
              listA,
              listB,
              entriesA,
              entriesB,
              readA1: await capture(() => a.read('a-1')),
            };
          } finally {
            a.close?.();
            b?.close?.();
          }
        }

        async function clearBackend(openBackend) {
          const a = await openBackend(gameA);
          let b;
          try {
            b = await openBackend(gameB);
            for (const slot of await a.list()) await a.remove(slot);
            for (const slot of await b.list()) await b.remove(slot);
            return { listA: await a.list(), listB: await b.list() };
          } finally {
            a.close?.();
            b?.close?.();
          }
        }

        function deleteDb(name) {
          return new Promise((resolve, reject) => {
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
            req.onblocked = () => reject(Error(`IndexedDB delete blocked: ${name}`));
          });
        }

        const afterReload = {
          memory: await snapshot((game) => createMemorySlots(game)),
          storage: await snapshot((game) => openSaveSlots(game, () => localStorage)),
          indexeddb: await snapshot((game) => openIndexedDBSlots(game)),
        };

        const cleanedStorage = await clearBackend((game) => openSaveSlots(game, () => localStorage));
        const cleanedIndexedDb = await clearBackend((game) => openIndexedDBSlots(game));
        await deleteDb(slotsNamespace(gameA).slice(0, -1));
        await deleteDb(slotsNamespace(gameB).slice(0, -1));

        return {
          afterReload,
          cleanup: {
            storage: cleanedStorage,
            indexeddb: cleanedIndexedDb,
            localStorageLength: localStorage.length,
          },
        };
      },
      { gameA: GAME_A, gameB: GAME_B },
    );

    const expectedPersisted = {
      listA: ['0_init', 'a-1', 'm'],
      listB: ['a-1', 'beta_only'],
      entriesA: {
        '0_init': '',
        'a-1': UNSAFE_INT_JSON,
        m: 'second',
      },
      entriesB: {
        'a-1': BETA_JSON,
        beta_only: 'b-payload',
      },
      readA1: { ok: true, value: UNSAFE_INT_JSON },
    };

    assert.deepEqual(phase2.afterReload.memory, {
      listA: [],
      listB: [],
      entriesA: {},
      entriesB: {},
      readA1: { ok: false, message: 'No save in slot a-1' },
    });
    assert.deepEqual(phase2.afterReload.storage, expectedPersisted);
    assert.deepEqual(phase2.afterReload.indexeddb, expectedPersisted);
    assert.deepEqual(phase2.cleanup, {
      storage: { listA: [], listB: [] },
      indexeddb: { listA: [], listB: [] },
      localStorageLength: 0,
    });
    assert.deepEqual(errors, []);
    console.log('Chrome slot-backends: memory, localStorage, IndexedDB OK');
  } finally {
    await context.close();
  }
} finally {
  await browser.close();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}
