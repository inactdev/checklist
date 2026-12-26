// A challenge is what a passkey signs. Each is good once, for five minutes, and
// only for what it was asked for. `storage` is the Durable Object's.
const LIFE = 5 * 60_000;
// How many old ones are looked at each time. Anyone can ask for a challenge, so
// reading them all would let a stranger use up the free daily allowance.
const TIDY = 16;

// Each is kept by itself, so that strangers asking for many cannot push out one
// that is in use.
export async function expect(storage, purpose, challenge, now = Date.now()) {
  const some = [...(await storage.list({ prefix: 'challenge:', limit: TIDY }))];
  const expired = some.filter(([, c]) => c.until < now).map(([key]) => key);
  if (expired.length) await storage.delete(expired);
  await storage.put(`challenge:${challenge}`, { purpose, until: now + LIFE });
}

export async function take(storage, purpose, challenge, now = Date.now()) {
  const key = `challenge:${challenge}`;
  const found = await storage.get(key);
  if (found?.purpose !== purpose || found.until < now) return false;
  await storage.delete(key);
  return true;
}
