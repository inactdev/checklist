// The only part of the app that can change the lists. Every change below is
// saved before it returns, and what it hands out is frozen, so no other part
// can change a list and forget to save it.
//
// A backup file has the same shape as the saved data:
// { version: 1, lists: [{ id, name, items: [{ text, done }] }] }
// plus what syncing needs to combine two copies, described in merge.js.

import { complete, merge, valid } from './merge.js';

// Every page under inactdev.github.io shares one storage area, so the name matters.
const KEY = 'checklist';

export function parse(text) {
  const data = JSON.parse(text);
  if (!valid(data)) throw new Error('Not a Checklist backup');
  return data;
}

// If the saved data cannot be read, this throws, so nothing overwrites it.
function load() {
  const saved = localStorage.getItem(KEY);
  return saved === null ? { version: 1, lists: [] } : parse(saved);
}

function freeze(value) {
  if (typeof value === 'object' && value !== null) Object.values(value).forEach(freeze);
  return Object.freeze(value);
}

let data = freeze(complete(load()));
let watcher = () => {};

export const lists = () => data.lists;
// Everything, including what was deleted, as the sync service needs it.
export const everything = () => data;
export const backupText = () => JSON.stringify({ version: 1, lists: data.lists }, null, 2);
// Calls `fn` after each change made on this device.
export const watch = (fn) => (watcher = fn);

function save(next) {
  localStorage.setItem(KEY, JSON.stringify(next));
  data = freeze(next);
}

// Works on a copy, which replaces the lists only once it is saved.
function change(edit) {
  const next = structuredClone(data);
  edit(next);
  save(next);
  watcher();
}

// Sets a field and notes when, so that the later of two changes can win. It is
// later than what it replaces even if this device's clock is behind.
function set(entry, field, value) {
  entry[field] = value;
  entry.at = { ...entry.at, [field]: Math.max(Date.now(), (entry.at?.[field] ?? 0) + 1) };
}

const listIn = (next, id) => next.lists.find((list) => list.id === id);
// The rows of one list, or the lists themselves when listId is null.
const rows = (next, listId) => (listId === null ? next.lists : listIn(next, listId).items);

// Another tab of the app saved: take its lists, so that this one cannot write old
// ones back over them.
addEventListener('storage', (event) => {
  if (event.key === KEY) data = freeze(complete(load()));
});

// Whether two names or items are the same thing, however they are capitalized.
export function same(a, b) {
  const plain = (text) => text.trim().replace(/\s+/g, ' ').replace(/’/g, "'").toLowerCase();
  return plain(a) === plain(b);
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// A new list or item, placed after the ones in `rows`.
function make(rows, fields) {
  const entry = { id: newId() };
  const pos = rows.length ? Math.max(...rows.map((row) => row.pos)) + 1 : 0;
  for (const [field, value] of Object.entries({ ...fields, pos })) set(entry, field, value);
  return entry;
}

const newList = (next, name) => ({ ...make(next.lists, { name }), items: [] });
const addTo = (items, text) => items.push(make(items, { text, done: false }));

export function addList(name) {
  let id;
  change((next) => {
    const list = newList(next, name);
    id = list.id;
    next.lists.push(list);
  });
  return id;
}

export function addItem(listId, text) {
  change((next) => addTo(listIn(next, listId).items, text));
}

// Adds what was said, in one save. A listId of null makes a list called `name`
// first. An item already on the list is not added again, but unticked. Returns
// the list's id.
export function addSpoken(listId, name, texts) {
  let id = listId;
  change((next) => {
    if (id === null) {
      const list = newList(next, name);
      id = list.id;
      next.lists.push(list);
    }
    const { items } = listIn(next, id);
    for (const text of texts) {
      const there = items.find((item) => same(item.text, text));
      if (there) set(there, 'done', false);
      else addTo(items, text);
    }
  });
  return id;
}

export function setDone(listId, index, done) {
  change((next) => set(listIn(next, listId).items[index], 'done', done));
}

export function untickAll(listId) {
  change((next) => listIn(next, listId).items.forEach((item) => set(item, 'done', false)));
}

// Renames a list (listId null) or an item.
export function rename(listId, index, text) {
  change((next) => set(rows(next, listId)[index], listId === null ? 'name' : 'text', text));
}

export function move(listId, from, to) {
  change((next) => {
    const array = rows(next, listId);
    const places = array.map((row) => row.pos);
    // Two devices can give two rows the same place; then they are all renumbered.
    const distinct = places.every((pos, i) => i === 0 || pos > places[i - 1]);
    array.splice(to, 0, ...array.splice(from, 1));
    array.forEach((row, i) => {
      const pos = distinct ? places[i] : i;
      if (row.pos !== pos) set(row, 'pos', pos);
    });
  });
}

// Every id in these lists: the lists' own and their items'.
const ids = (lists) => lists.flatMap((list) => [list.id, ...list.items.map((item) => item.id)]);

export function remove(listId, index) {
  change((next) => {
    const [row] = rows(next, listId).splice(index, 1);
    for (const id of listId === null ? ids([row]) : [row.id]) next.gone[id] = Date.now();
  });
}

// Puts a backup, as returned by parse, in place of everything. With `synced`, it
// replaces the lists on every device; without, what is in it counts as older than
// anything the sync service has.
export function restore(backup, synced) {
  change((next) => {
    const wanted = complete({ version: 1, lists: backup.lists.map(({ id, name, items }) => ({
      id,
      name,
      items: items.map(({ id, text, done }) => ({ id, text, done })),
    })) }).lists;
    const kept = new Set(ids(wanted));
    for (const id of ids(next.lists)) if (!kept.has(id)) next.gone[id] = Date.now();
    wanted.forEach((list, i) => {
      // Something deleted stays deleted on other devices, so it returns as new.
      const revive = (entry, fields) => {
        if (Object.hasOwn(next.gone, entry.id)) entry.id = newId();
        if (synced) for (const field of fields) set(entry, field, entry[field]);
      };
      list.pos = i;
      revive(list, ['name', 'pos']);
      list.items.forEach((item) => revive(item, ['text', 'done', 'pos']));
    });
    next.lists = wanted;
  });
}

// What shows on screen, leaving out the notes kept for syncing.
const shown = (lists) => JSON.stringify(lists.map((l) => [l.id, l.name, l.items.map((i) => [i.id, i.text, i.done])]));

// Takes in the sync service's copy. Says whether anything on screen changed.
export function combine(theirs) {
  const next = merge(data, theirs);
  const changed = shown(next.lists) !== shown(data.lists);
  if (JSON.stringify(next) !== JSON.stringify(data)) save(next);
  return changed;
}

// A value with no time on it may be older than anything, since lists saved
// before times were kept have none. So the service's stands.
function defer(mine, theirs) {
  for (const field of ['name', 'text', 'done', 'pos']) {
    if (field in mine && !mine.at?.[field]) mine[field] = theirs[field];
  }
}

// For a device's first sync after signing in. What was ticked, renamed or added
// here is kept, and for the same item the later change wins. A deletion is passed
// on only if it was made before `until`, when this device last stopped syncing:
// one made while not syncing never deletes anything elsewhere.
export function join(theirs, until = 0) {
  const mine = structuredClone(data.lists);
  const known = new Set(ids(mine));
  const free = theirs.lists.filter((list) => !known.has(list.id));
  for (const list of mine) {
    let other = theirs.lists.find((there) => there.id === list.id);
    if (!other) {
      const i = free.findIndex((there) => same(there.name, list.name));
      if (i < 0) continue;
      // Typed separately, but the same list: it stays as the service has it.
      [other] = free.splice(i, 1);
      Object.assign(list, { ...other, items: list.items });
    }
    defer(list, other);
    const spare = other.items.filter((item) => !known.has(item.id));
    // The same for an item: the one the service has stands for both.
    list.items = list.items.filter((item) => {
      const twin = other.items.find((there) => there.id === item.id);
      if (twin) {
        defer(item, twin);
        return true;
      }
      const i = spare.findIndex((there) => same(there.text, item.text));
      if (i >= 0) spare.splice(i, 1);
      return i < 0;
    });
  }
  const gone = Object.fromEntries(Object.entries(data.gone).filter(([, time]) => time <= until));
  save(merge(theirs, { version: 1, lists: mine, gone }));
}
