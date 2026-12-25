// The saved data and the rules for it. A backup file has the same shape:
// { version: 1, lists: [{ id, name, items: [{ id, text, done }] }] }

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
        list.items.every((item) => isText(item?.id) && isText(item.text) && typeof item.done === 'boolean'),
    );
  if (!valid) throw new Error('Not a Checklist backup');
  return data;
}

// If the saved data cannot be read, this throws, so nothing overwrites it.
export function load() {
  const saved = localStorage.getItem(KEY);
  return saved === null ? { version: 1, lists: [] } : parse(saved);
}

export function save(data) {
  localStorage.setItem(KEY, JSON.stringify(data));
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
