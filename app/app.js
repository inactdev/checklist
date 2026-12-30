import * as mic from './mic.js';
import * as store from './store.js';
import * as sync from './sync.js';

const $ = (id) => document.getElementById(id);

let editing = false;
// What Claude found, waiting for Add: { said, target, name, items }, where target
// is a list's id, NEW, or '' while no list is chosen.
let pending = null;
// While a recording or its words are being worked on; aborting it gives it up.
let asking = null;
// What the Talk button is doing: '' when it is only waiting to be tapped, then
// 'waiting' for the microphone, 'listening' and 'working'.
let talking = '';
// Ends the recording, while listening.
let stopRecording = null;

// The words Claude could not be asked about, to try again without saying them.
let unsorted = '';

const NEW = 'new';
// Each device once kept its own Claude key. The sync service has it now.
localStorage.removeItem('checklist-claude-key');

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

// A row of what was found, to correct or take out before it is added.
function previewRow(text, index) {
  const input = element('input', { value: text, maxLength: 200, ariaLabel: `Item ${index + 1}` });
  input.addEventListener('input', () => {
    pending.items[index] = input.value;
    checkPreview();
  });
  const remove = element('button', {
    type: 'button',
    textContent: '✕',
    ariaLabel: `Leave out ${text}`,
    onclick: () => {
      pending.items.splice(index, 1);
      render();
    },
  });
  return element('li', { className: 'editing' }, input, remove);
}

const newListLabel = () => (pending.name.trim() ? `New list: ${pending.name.trim()}` : 'New list…');

// The question names the list, which may not be the one on screen.
function heading() {
  const name = pending.target === NEW ? pending.name.trim() : store.lists().find((l) => l.id === pending.target)?.name;
  $('preview-title').textContent = !name ? 'Add these?' : pending.target === NEW ? `Add to a new list, ${name}?` : `Add to ${name}?`;
}

// Add waits for a list and at least one item.
function checkPreview() {
  heading();
  const hasList = pending.target === NEW ? !!pending.name.trim() : !!pending.target;
  $('preview-add').disabled = !hasList || !pending.items.some((text) => text.trim());
}

function renderPreview() {
  $('preview').hidden = !pending;
  if (!pending) return;
  $('preview-said').textContent = `“${pending.said}”`;
  $('preview-list').replaceChildren(
    ...(pending.target ? [] : [new Option('Choose a list…', '')]),
    ...store.lists().map((list) => new Option(list.name, list.id)),
    new Option(newListLabel(), NEW),
  );
  $('preview-list').value = pending.target;
  $('preview-name').hidden = pending.target !== NEW;
  $('preview-name').value = pending.name;
  $('preview-items').replaceChildren(...pending.items.map(previewRow));
  checkPreview();
}

const TALK_LABEL = { '': 'Talk', waiting: 'Waiting for the microphone…', listening: 'Listening… tap when done', working: 'Working…' };

function render() {
  const { name, list } = screen();
  const entries = name === 'lists' ? store.lists() : name === 'list' ? list.items : [];
  if (!entries.length) editing = false;

  // Settings has no list on it, and so nothing to add to.
  const noList = name === 'settings';
  $('title').textContent = name === 'list' ? list.name : name === 'settings' ? 'Settings' : 'Lists';
  $('progress').textContent = name === 'list' && list.items.length ? count(list) : '';
  $('back').hidden = name === 'lists';
  $('settings-link').hidden = name !== 'lists';
  // No renaming or deleting while items are on their way to a list.
  $('edit').hidden = !entries.length || !!pending || !!asking;
  $('edit').textContent = editing ? 'Done' : 'Edit';

  $('rows').replaceChildren(
    ...entries.map((entry, index) => {
      if (editing) return editRow(entry, index, entries.length, name === 'lists' ? null : list.id);
      return name === 'lists' ? listRow(entry) : itemRow(list.id, entry, index);
    }),
  );

  $('empty').textContent = name === 'lists' ? 'No lists yet. Name your first one below.' : 'Nothing here yet.';
  $('empty').hidden = noList || entries.length > 0 || !!pending;
  $('add').hidden = noList || editing || !!pending;
  $('talk-bar').hidden = noList || editing || !!pending;
  // Talking goes through the sync service, so with none there is no button.
  $('talk-button').hidden = !sync.offered;
  $('talk-said').textContent = `You said: “${unsorted}”`;
  $('talk-said').hidden = $('talk-retry').hidden = !unsorted || !!asking;
  $('talk-button').disabled = !!asking && talking !== 'listening';
  $('talk-button').className = talking;
  $('talk-label').textContent = TALK_LABEL[talking];
  $('add-input').placeholder = name === 'list' ? 'New item' : 'New list';
  $('add-input').ariaLabel = $('add-input').placeholder;
  renderPreview();
  $('reset').hidden = name !== 'list' || editing || !!pending || !list.items.length;
  $('reset').disabled = name === 'list' && !list.items.some((i) => i.done);
  $('settings').hidden = name !== 'settings';
  renderSync();
}

// The answer to "Have you set this up before?": true, false, or null until given.
let setUpBefore = null;
// Why syncing or signing in failed, or when it last worked.
let syncProblem = '';
let signingIn = false;

function renderSync() {
  const inside = sync.signedIn();
  const tokened = inside || sync.waiting();
  const where = inside ? 'on this device and in your sync service' : 'stored only on this phone';
  $('stored').textContent = `Your lists are ${where}. Save a backup file now and then, and keep it somewhere safe.`;
  $('sync').hidden = !sync.offered;
  $('sync-out').hidden = tokened;
  if (tokened) setUpBefore = null; // so that signing out asks again
  $('sync-question').hidden = setUpBefore !== null;
  $('sync-again').hidden = setUpBefore !== true;
  $('sync-first').hidden = setUpBefore !== false;
  $('sync-back').hidden = setUpBefore === null;
  // With the password box showing, what went wrong is said right above it: below
  // it can be off the screen.
  if (setUpBefore === false) $('sync-form').before($('sync-state'));
  else $('sync').append($('sync-state'));
  $('sync-signout').hidden = !tokened;
  // Nothing can be changed while the lists are being fetched. The passkey screen
  // before that may never answer, so the app stays usable behind it.
  document.body.inert = signingIn && sync.waiting();
  $('sync-signin').disabled = $('sync-form').querySelector('button').disabled = signingIn;
  $('sync-state').textContent = signingIn ? 'Signing in…' : syncProblem || sync.status();
  // Being signed out without asking to be is worth saying on the first screen too.
  const lost = sync.lost();
  $('sync-note').textContent = lost ? sync.status() : '';
  $('sync-note').hidden = !lost || screen().name !== 'lists';
}

async function signIn(how) {
  if (signingIn) return;
  signingIn = true;
  syncProblem = '';
  renderSync();
  try {
    await how();
  } catch (error) {
    syncProblem = error.message;
    // The service said no, to the password or to a passkey it no longer knows:
    // the password box is what helps. A passkey already there only needs using.
    if (error.status === 401) setUpBefore = false;
    if (error.alreadyMade) setUpBefore = true;
  }
  signingIn = false;
  render();
}

function answer(value) {
  setUpBefore = value;
  syncProblem = '';
  renderSync();
}

$('sync-yes').addEventListener('click', () => answer(true));
$('sync-no').addEventListener('click', () => answer(false));
$('sync-back').addEventListener('click', () => answer(null));
$('sync-signin').addEventListener('click', () => signIn(sync.signIn));

$('sync-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const password = $('sync-password').value.trim();
  if (!password) return;
  signIn(async () => {
    await sync.register(password);
    $('sync-password').value = '';
  });
});

$('sync-signout').addEventListener('click', () => {
  const warning = 'Changes not sent yet go when you sign in again. Anything you delete while signed out comes back then.';
  if (!confirm(`Stop syncing on this device? The lists stay on it. ${warning}`)) return;
  syncProblem = '';
  sync.signOut();
  render();
});

$('add').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('add-input').value.trim();
  if (!text) return;
  const { name, list } = screen();
  $('add-input').value = '';
  localStorage.removeItem(HALF_TYPED);
  if (name === 'list') {
    store.addItem(list.id, text);
    unsorted = ''; // what failed was said instead of this
    say('');
    render();
    showNewest();
  } else {
    location.hash = `#/list/${store.addList(text)}`;
  }
});

// The version before this one had a box for a whole sentence, and kept what was
// typed in it. A sentence left there goes in the New item box, and stays until it
// is added or erased.
const HALF_TYPED = 'checklist-said';
const halfTyped = () => localStorage.getItem(HALF_TYPED) ?? '';
$('add-input').value = halfTyped();
$('add-input').addEventListener('input', () => {
  if (halfTyped()) localStorage.setItem(HALF_TYPED, $('add-input').value);
});

// The end of the list, where new entries go, just above the New item box.
function showNewest() {
  $('rows').lastElementChild?.scrollIntoView({ block: 'end' });
}

// The iPhone keyboard covers the bottom of the page without making the page any
// shorter. While a text box is in use, the app is fitted into the part that can
// still be seen, so the New item box sits on the keyboard with the list above it.
const view = window.visualViewport;
const typing = () => document.activeElement.matches('input:not([type=checkbox])');

function fit() {
  const { style } = document.documentElement;
  // Not while zoomed in, when the part seen is small for another reason.
  if (typing() && view.scale < 1.01) {
    style.setProperty('--height', `${view.height}px`);
    style.setProperty('--top', `${view.offsetTop}px`);
  } else {
    style.removeProperty('--height');
    style.removeProperty('--top');
  }
}

view.addEventListener('scroll', fit);
view.addEventListener('resize', () => {
  fit();
  if (document.activeElement === $('add-input')) showNewest();
  else if (typing()) document.activeElement.scrollIntoView({ block: 'nearest' });
});
$('add-input').addEventListener('focus', showNewest);

// Since when what Talk last said has been there to read. Infinity until the app
// is on screen to show it.
let saidAt = 0;

// Says why talking did not work, or what to expect of it.
function say(message) {
  $('talk-message').textContent = message;
  saidAt = document.visibilityState === 'hidden' ? Infinity : Date.now();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && saidAt === Infinity) saidAt = Date.now();
});

// Why talking cannot be done now, if it cannot.
function cannotTalk() {
  if (!sync.signedIn()) return 'Talking needs you to be signed in. Sign in under Settings.';
  if (!navigator.onLine) return 'There’s no internet, and talking needs it.';
  return '';
}

// Asks Claude which list and items are meant, and puts them up to be checked.
async function find(said, request) {
  const { list, items } = await sync.talk(said, store.lists().map((l) => l.name), request).catch((error) => {
    if (asking === request) unsorted = said;
    throw error;
  });
  const open = screen().list;
  const named = list && store.lists().find((l) => store.same(l.name, list));
  pending = { said, target: named?.id ?? (list ? NEW : (open?.id ?? (store.lists().length ? '' : NEW))), name: list ?? '', items };
}

// Runs one go at working out what was said. Leaving the screen gives it
// up, and then nothing of it is shown.
async function attempt(job) {
  const request = new AbortController();
  asking = request;
  unsorted = '';
  say('');
  render();
  try {
    await job(request);
  } catch (error) {
    if (asking === request) say(error.message);
  }
  if (asking !== request) return;
  asking = null;
  talking = '';
  render();
}

// Gives up on what is under way, and turns the microphone off.
function giveUp() {
  asking?.abort();
  asking = null;
  stopRecording?.();
  stopRecording = null;
  talking = '';
}

// Leaving the app while talking drops the recording and turns the microphone off.
const LEFT = 'Talking stopped when you left the app. Tap Talk to say it again.';
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden' || talking !== 'listening') return;
  giveUp();
  say(LEFT);
  render();
});

$('talk-retry').addEventListener('click', () => {
  const said = unsorted;
  const problem = cannotTalk();
  if (problem) return say(problem);
  talking = 'working';
  attempt((request) => find(said, request));
});

$('talk-button').addEventListener('click', () => {
  if (stopRecording) return stopRecording();
  if (asking) return;
  const problem = cannotTalk();
  if (problem) return say(problem);
  talking = 'waiting';
  attempt(async (request) => {
    const recording = await mic.record().catch((error) => {
      // The error's name is what tells one failure from another.
      if (error.name !== 'NotAllowedError') throw new Error(`The microphone did not start (${error.name}).`);
      throw new Error(
        'The microphone wasn’t allowed (NotAllowedError). Close the app fully, open it again, tap Talk and tap Allow. ' +
          'If the iPhone doesn’t ask, set Settings > Apps > Safari > Microphone to Ask.',
      );
    });
    if (asking !== request) return recording.stop();
    if (document.visibilityState === 'hidden') {
      recording.stop();
      throw new Error(LEFT);
    }
    stopRecording = recording.stop;
    talking = 'listening';
    say('Your words show when you finish.');
    render();
    const audio = await recording.said;
    if (asking !== request) return;
    stopRecording = null;
    talking = 'working';
    say('');
    render();
    const said = await sync.hear(audio, request);
    if (asking !== request) return;
    await find(said, request);
  });
});

$('preview-list').addEventListener('change', () => {
  pending.target = $('preview-list').value;
  render();
});

$('preview-name').addEventListener('input', () => {
  pending.name = $('preview-name').value;
  $('preview-list').selectedOptions[0].textContent = newListLabel();
  checkPreview();
});

$('preview-add').addEventListener('click', () => {
  const texts = pending.items.map((text) => text.trim()).filter(Boolean);
  const name = pending.name.trim();
  // A "new" list with the name of one that is there goes into that one.
  const listId = pending.target === NEW ? (store.lists().find((l) => store.same(l.name, name))?.id ?? null) : pending.target;
  const id = store.addSpoken(listId, name, texts);
  pending = null;
  // The screen stays as it was, even when the items went to another list.
  const what = texts.length > 3 ? `${texts.length} items` : new Intl.ListFormat('en-US', { type: 'conjunction' }).format(texts);
  say(`Added ${what} to ${store.lists().find((l) => l.id === id).name}.`);
  render();
  if (screen().list?.id === id) showNewest();
});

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
  const where = sync.signedIn() ? 'on every device' : 'on this phone';
  if (!confirm(`Replace what is ${where} (${lists(store.lists().length)}) with the backup (${lists(backup.lists.length)})?`)) return;
  store.restore(backup, sync.signedIn());
  $('message').textContent = `Restored ${lists(backup.lists.length)}.`;
});

addEventListener('hashchange', () => {
  editing = false;
  pending = null;
  unsorted = '';
  giveUp();
  say('');
  $('add-input').value = halfTyped();
  $('sync-password').value = '';
  setUpBefore = null;
  syncProblem = '';
  $('message').textContent = '';
  render();
  document.querySelector('main').scrollTop = 0;
});

render();
// Another tab of the app changed something. store.js has already taken it in.
addEventListener('storage', render);

sync.start({
  // New lists must not be drawn over something half typed or waiting for Add.
  busy: () => editing || !!pending || !!asking,
  lists: render,
  status: renderSync,
});

// Loading the page again would lose or cut off any of these.
const inUse = () =>
  !!asking || !!pending || !!unsorted || editing || typing() || sync.unsent() ||
  // Long enough to read what Talk has just said.
  (!!$('talk-message').textContent && Date.now() - saidAt < 10_000) ||
  // Text not yet added.
  $('add-input').value !== halfTyped() ||
  // Signing in, which goes on behind other screens.
  signingIn ||
  // The password box, and saving or restoring a backup.
  screen().name === 'settings';

// How far down the screen was, kept over the loading. The list scrolls inside
// <main>, so the browser does not put it back by itself.
const SCROLLED = 'checklist-scrolled';
document.querySelector('main').scrollTop = sessionStorage.getItem(SCROLLED) ?? 0;
sessionStorage.removeItem(SCROLLED);

// A new version has taken over: show it as soon as nothing is in the way.
function showNewVersion() {
  if (inUse()) return setTimeout(showNewVersion, 1000);
  sessionStorage.setItem(SCROLLED, document.querySelector('main').scrollTop);
  location.reload();
}

// Keeps a copy of the app on the phone so it opens with no internet.
const worker = navigator.serviceWorker;
// The first copy ever saved takes over too, with nothing new to show.
let hadCopy = !!worker?.controller;
worker?.addEventListener('controllerchange', () => {
  if (hadCopy) showNewVersion();
  hadCopy = true;
});
worker?.register('sw.js').then((registration) => {
  // Coming back to an app that was left open does not load it again, so ask here.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') registration.update().catch(() => {}); // no internet
  });
});
// Asks the phone not to clear the lists when it is short of space.
navigator.storage?.persist?.();
