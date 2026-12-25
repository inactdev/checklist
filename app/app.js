import { load, save, parse, newId } from './store.js';

const $ = (id) => document.getElementById(id);

let data = load();
let editing = false;

// The address after "#" says which screen is showing.
function screen() {
  if (location.hash === '#/settings') return { name: 'settings' };
  const id = location.hash.match(/^#\/list\/(.+)$/)?.[1];
  const list = data.lists.find((l) => l.id === id);
  return list ? { name: 'list', list } : { name: 'lists' };
}

function element(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const count = (list) =>
  list.items.length ? `${list.items.filter((i) => i.done).length} of ${list.items.length}` : 'No items';

function commit() {
  save(data);
  render();
}

function move(array, from, to) {
  array.splice(to, 0, ...array.splice(from, 1));
  commit();
}

// A row in Edit mode: rename in place, move up or down, delete.
function editRow(entry, index, array, field, confirmDelete) {
  const name = entry[field];
  const input = element('input', { value: name, maxLength: 200, ariaLabel: `Name of ${name}` });
  input.addEventListener('input', () => {
    entry[field] = input.value.trim() || name; // an emptied box keeps the old name
    save(data);
  });
  const button = (text, label, onclick, disabled = false) =>
    element('button', { type: 'button', textContent: text, ariaLabel: `${label} ${name}`, onclick, disabled });
  return element(
    'li',
    { className: 'editing' },
    input,
    button('↑', 'Move up', () => move(array, index, index - 1), index === 0),
    button('↓', 'Move down', () => move(array, index, index + 1), index === array.length - 1),
    button('✕', 'Delete', () => {
      if (confirmDelete && !confirm(confirmDelete(entry))) return;
      array.splice(array.indexOf(entry), 1);
      commit();
    }),
  );
}

function listRow(list) {
  return element(
    'li',
    {},
    element(
      'a',
      { href: `#/list/${list.id}` },
      element('span', { className: 'name', textContent: list.name }),
      element('span', { className: 'count', textContent: count(list) }),
    ),
  );
}

function itemRow(item) {
  const box = element('input', { type: 'checkbox', checked: item.done });
  box.addEventListener('change', () => {
    item.done = box.checked;
    commit();
  });
  return element('li', {}, element('label', {}, box, element('span', { className: 'name', textContent: item.text })));
}

function render() {
  const { name, list } = screen();
  const entries = name === 'lists' ? data.lists : name === 'list' ? list.items : [];
  if (!entries.length) editing = false;

  $('title').textContent = name === 'list' ? list.name : name === 'settings' ? 'Settings' : 'Lists';
  $('progress').textContent = name === 'list' && list.items.length ? count(list) : '';
  $('back').hidden = name === 'lists';
  $('settings-link').hidden = name !== 'lists';
  $('edit').hidden = !entries.length;
  $('edit').textContent = editing ? 'Done' : 'Edit';

  $('rows').replaceChildren(
    ...entries.map((entry, index) => {
      if (!editing) return name === 'lists' ? listRow(entry) : itemRow(entry);
      return name === 'lists'
        ? editRow(entry, index, data.lists, 'name', (l) => `Delete the list "${l.name}" and everything in it?`)
        : editRow(entry, index, list.items, 'text');
    }),
  );

  $('empty').textContent = name === 'lists' ? 'No lists yet. Name your first one below.' : 'Nothing here yet.';
  $('empty').hidden = name === 'settings' || entries.length > 0;
  $('add').hidden = name === 'settings' || editing;
  $('add-input').placeholder = name === 'list' ? 'New item' : 'New list';
  $('add-input').ariaLabel = $('add-input').placeholder;
  $('reset').hidden = name !== 'list' || editing || !list.items.length;
  $('reset').disabled = name === 'list' && !list.items.some((i) => i.done);
  $('settings').hidden = name !== 'settings';
}

$('add').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('add-input').value.trim();
  if (!text) return;
  const { name, list } = screen();
  $('add-input').value = '';
  if (name === 'list') {
    list.items.push({ text, done: false });
    commit();
  } else {
    const id = newId();
    data.lists.push({ id, name: text, items: [] });
    save(data);
    location.hash = `#/list/${id}`;
  }
});

$('edit').addEventListener('click', () => {
  editing = !editing;
  render();
});

$('reset').addEventListener('click', () => {
  const { list } = screen();
  if (!confirm(`Untick everything in "${list.name}"?`)) return;
  list.items.forEach((item) => (item.done = false));
  commit();
});

function download(file) {
  const url = URL.createObjectURL(file);
  element('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// On iPhone this opens the share sheet, where "Save to Files" keeps the backup.
$('save').addEventListener('click', async () => {
  const day = new Date().toLocaleDateString('sv'); // YYYY-MM-DD
  const file = new File([JSON.stringify(data, null, 2)], `checklist-backup-${day}.json`, {
    type: 'application/json',
  });
  if (!navigator.canShare?.({ files: [file] })) return download(file);
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    if (error.name !== 'AbortError') download(file); // AbortError: the share sheet was closed
  }
});

$('restore').addEventListener('change', async () => {
  const [file] = $('restore').files;
  $('restore').value = ''; // so the same file can be picked again
  if (!file) return;
  $('message').textContent = '';
  let backup;
  try {
    backup = parse(await file.text());
  } catch {
    $('message').textContent = 'That file is not a Checklist backup. Nothing changed.';
    return;
  }
  const lists = (n) => (n === 1 ? '1 list' : `${n} lists`);
  if (!confirm(`Replace what is on this phone (${lists(data.lists.length)}) with the backup (${lists(backup.lists.length)})?`)) return;
  data = backup;
  save(data);
  $('message').textContent = `Restored ${lists(data.lists.length)}.`;
});

addEventListener('hashchange', () => {
  editing = false;
  $('add-input').value = '';
  $('message').textContent = '';
  render();
  scrollTo(0, 0);
});

render();

// Keeps a copy of the app on the phone so it opens with no internet.
navigator.serviceWorker?.register('sw.js');
// Asks the phone not to clear the lists when it is short of space.
navigator.storage?.persist?.();
