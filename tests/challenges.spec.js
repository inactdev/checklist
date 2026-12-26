// The challenges passkeys sign, against a stand-in for the service's storage.
// No page: these run the code itself.
import { test, expect } from '@playwright/test';
import * as challenges from '../service/challenges.js';

function storage() {
  const kept = new Map();
  const reads = [];
  return {
    kept,
    reads,
    async get(key) {
      reads.push(1);
      return kept.get(key);
    },
    async list({ prefix, limit = Infinity }) {
      const found = [...kept].filter(([key]) => key.startsWith(prefix)).sort().slice(0, limit);
      reads.push(found.length);
      return new Map(found);
    },
    put: async (key, value) => kept.set(key, value),
    delete: async (keys) => [keys].flat().forEach((key) => kept.delete(key)),
  };
}

const MINUTE = 60_000;

test('asking for a challenge reads only a few, however many are open', async () => {
  const store = storage();
  for (let i = 0; i < 200; i++) await challenges.expect(store, 'signin', `c${i}`, 0);
  expect(Math.max(...store.reads)).toBeLessThanOrEqual(16);
  expect(store.kept.size).toBe(200); // none pushed out

  // Once they are old, later requests clear them away.
  for (let i = 0; i < 20; i++) await challenges.expect(store, 'signin', `d${i}`, 6 * MINUTE);
  expect(store.kept.size).toBe(20);
});

test('a challenge is good once, for five minutes, for what it was asked for', async () => {
  const store = storage();
  await challenges.expect(store, 'signin', 'a', 0);
  expect(await challenges.take(store, 'register', 'a', 0)).toBe(false);
  expect(await challenges.take(store, 'signin', 'a', 6 * MINUTE)).toBe(false);
  expect(await challenges.take(store, 'signin', 'a', MINUTE)).toBe(true);
  expect(await challenges.take(store, 'signin', 'a', MINUTE)).toBe(false);
});
