// The only part of the app that can change the lists. Every change below is
// saved before it returns, and what it hands out is frozen, so no other part
// can change a list and forget to save it.
//
// A backup file has the same shape as the saved data:
// { version: 1, lists: [{ id, name, items: [{ text, done }] }] }

// Every page under inactdev.github.io shares one storage area, so the name matters.
const KEY = 'checklist';

export function parse(text) {
  const data = JSON.parse(text);
  const isText = (value) => typeof value === 'string';
  const valid =
    data?.version === 1 &&
    Array.isArray(data.lists) &&
    data.lists.every(
      (list) =>
        isText(list?.id) &&
        isText(list.name) &&
        Array.isArray(list.items) &&
        list.items.every((item) => isText(item?.text) && typeof item.done === 'boolean'),
    );
  if (!valid) throw new Error('Not a Checklist backup');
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

let data = freeze(load());

export const lists = () => data.lists;
export const backupText = () => JSON.stringify(data, null, 2);

// Works on a copy, which replaces the lists only once it is saved.
function change(edit) {
  const next = structuredClone(data);
  edit(next);
  localStorage.setItem(KEY, JSON.stringify(next));
  data = freeze(next);
}

const listIn = (next, id) => next.lists.find((list) => list.id === id);
// The rows of one list, or the lists themselves when listId is null.
const rows = (next, listId) => (listId === null ? next.lists : listIn(next, listId).items);

export function addList(name) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  change((next) => next.lists.push({ id, name, items: [] }));
  return id;
}

export function addItems(listId, texts) {
  change((next) => listIn(next, listId).items.push(...texts.map((text) => ({ text, done: false }))));
}

export function setDone(listId, index, done) {
  change((next) => (listIn(next, listId).items[index].done = done));
}

export function untickAll(listId) {
  change((next) => listIn(next, listId).items.forEach((item) => (item.done = false)));
}

// Renames a list (listId null) or an item.
export function rename(listId, index, text) {
  change((next) => (rows(next, listId)[index][listId === null ? 'name' : 'text'] = text));
}

export function move(listId, from, to) {
  change((next) => {
    const array = rows(next, listId);
    array.splice(to, 0, ...array.splice(from, 1));
  });
}

export function remove(listId, index) {
  change((next) => rows(next, listId).splice(index, 1));
}

// Puts a backup, as returned by parse, in place of everything.
export function restore(backup) {
  change((next) => (next.lists = backup.lists));
}
