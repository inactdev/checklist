import * as store from './store.js';

const $ = (id) => document.getElementById(id);

let editing = false;
// The pieces of a typed or dictated line, waiting for a yes before they are added.
let pending = null;

// Where a line is split: at commas and at the word "and". The comma in a number
// such as 1,000 is left alone.
const SEPARATOR = /((?:\s*(?:(?<!\d),|,(?!\d)|(?<!\S)and(?![^\s,])))+\s*)/i;

// Each piece keeps what stood before it, so that two can be joined again.
function split(line) {
  // Dictation often ends a sentence with a period.
  const parts = (SEPARATOR.test(line) ? line.replace(/\.$/, '') : line).split(SEPARATOR);
  const pieces = [];
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i]) pieces.push({ text: parts[i], before: parts[i - 1] });
  }
  return pieces;
}

// The address after "#" says which screen is showing.
function screen() {
  if (location.hash === '#/settings') return { name: 'settings' };
  const id = location.hash.match(/^#\/list\/(.+)$/)?.[1];
  const list = store.lists().find((l) => l.id === id);
  return list ? { name: 'list', list } : { name: 'lists' };
}

function element(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const count = (list) =>
  list.items.length ? `${list.items.filter((i) => i.done).length} of ${list.items.length}` : 'No items';

// A row in Edit mode: rename in place, move up or down, delete. listId is null
// when the rows are the lists themselves.
function editRow(entry, index, total, listId) {
  const name = listId === null ? entry.name : entry.text;
  const input = element('input', { value: name, maxLength: 200, ariaLabel: `Name of ${name}` });
  input.addEventListener('input', () => {
    store.rename(listId, index, input.value.trim() || name); // an emptied box keeps the old name
  });
  const button = (text, label, onclick, disabled = false) =>
    element('button', { type: 'button', textContent: text, ariaLabel: `${label} ${name}`, onclick, disabled });
  const move = (to) => {
    store.move(listId, index, to);
    render();
  };
  return element(
    'li',
    { className: 'editing' },
    input,
    button('↑', 'Move up', () => move(index - 1), index === 0),
    button('↓', 'Move down', () => move(index + 1), index === total - 1),
    button('✕', 'Delete', () => {
      // Read the name again: it may have been edited since this row was drawn.
      if (listId === null && !confirm(`Delete the list "${store.lists()[index].name}" and everything in it?`)) return;
      store.remove(listId, index);
      render();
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

function itemRow(listId, item, index) {
  const box = element('input', { type: 'checkbox', checked: item.done });
  box.addEventListener('change', () => {
    store.setDone(listId, index, box.checked);
    render();
  });
  return element('li', {}, element('label', {}, box, element('span', { className: 'name', textContent: item.text })));
}

// A row of the check before several items are added.
function previewRow(piece, index) {
  const row = element('li', {}, element('span', { className: 'name', textContent: piece.text }));
  if (index) {
    const above = pending[index - 1];
    const join = () => {
      pending.splice(index - 1, 2, { text: above.text + piece.before + piece.text, before: above.before });
      render();
    };
    const label = `Join ${piece.text} to ${above.text}`;
    row.append(element('button', { type: 'button', textContent: 'Join ↑', ariaLabel: label, onclick: join }));
  }
  return row;
}

function render() {
  const { name, list } = screen();
  const entries = name === 'lists' ? store.lists() : name === 'list' ? list.items : [];
  if (!entries.length) editing = false;

  $('title').textContent = name === 'list' ? list.name : name === 'settings' ? 'Settings' : 'Lists';
  $('progress').textContent = name === 'list' && list.items.length ? count(list) : '';
  $('back').hidden = name === 'lists';
  $('settings-link').hidden = name !== 'lists';
  $('edit').hidden = !entries.length || !!pending;
  $('edit').textContent = editing ? 'Done' : 'Edit';

  $('rows').replaceChildren(
    ...entries.map((entry, index) => {
      if (editing) return editRow(entry, index, entries.length, name === 'lists' ? null : list.id);
      return name === 'lists' ? listRow(entry) : itemRow(list.id, entry, index);
    }),
  );

  $('empty').textContent = name === 'lists' ? 'No lists yet. Name your first one below.' : 'Nothing here yet.';
  $('empty').hidden = name === 'settings' || entries.length > 0 || !!pending;
  $('add').hidden = name === 'settings' || editing || !!pending;
  $('add-input').placeholder = name === 'list' ? 'New item' : 'New list';
  $('add-input').ariaLabel = $('add-input').placeholder;
  $('add-input').maxLength = name === 'list' ? 2000 : 200; // room to dictate many items at once
  $('preview').hidden = !pending;
  $('preview-items').replaceChildren(...(pending ?? []).map(previewRow));
  $('preview-add').textContent = pending?.length === 1 ? 'Add 1 item' : `Add ${pending?.length} items`;
  $('reset').hidden = name !== 'list' || editing || !!pending || !list.items.length;
  $('reset').disabled = name === 'list' && !list.items.some((i) => i.done);
  $('settings').hidden = name !== 'settings';
}

function addItems(listId, pieces) {
  store.addItems(listId, pieces.map((piece) => piece.text));
  $('add-input').value = '';
  pending = null;
  render();
}

$('add').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('add-input').value.trim();
  if (!text) return;
  const { name, list } = screen();
  if (name !== 'list') {
    $('add-input').value = '';
    location.hash = `#/list/${store.addList(text)}`;
    return;
  }
  const pieces = split(text);
  // With nothing to split, the line is added exactly as typed, "and" and all.
  if (pieces.length < 2) return addItems(list.id, [{ text }]);
  // The line stays in the box until the yes, so Cancel gives it back.
  pending = pieces;
  render();
  $('preview').scrollIntoView({ block: 'nearest' });
});

$('preview-add').addEventListener('click', () => addItems(screen().list.id, pending));

$('preview-cancel').addEventListener('click', () => {
  pending = null;
  render();
});

$('edit').addEventListener('click', () => {
  editing = !editing;
  render();
});

$('reset').addEventListener('click', () => {
  const { list } = screen();
  if (!confirm(`Untick everything in "${list.name}"?`)) return;
  store.untickAll(list.id);
  render();
});

function download(file) {
  const url = URL.createObjectURL(file);
  element('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// On iPhone this opens the share sheet, where "Save to Files" keeps the backup.
$('save').addEventListener('click', async () => {
  const day = new Date().toLocaleDateString('sv'); // YYYY-MM-DD
  const file = new File([store.backupText()], `checklist-backup-${day}.json`, {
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
    backup = store.parse(await file.text());
  } catch {
    $('message').textContent = 'That file is not a Checklist backup. Nothing changed.';
    return;
  }
  const lists = (n) => (n === 1 ? '1 list' : `${n} lists`);
  if (!confirm(`Replace what is on this phone (${lists(store.lists().length)}) with the backup (${lists(backup.lists.length)})?`)) return;
  store.restore(backup);
  $('message').textContent = `Restored ${lists(backup.lists.length)}.`;
});

addEventListener('hashchange', () => {
  editing = false;
  pending = null;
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
