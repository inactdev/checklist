import { test as base, expect } from '@playwright/test';
import { readFile, readdir } from 'node:fs/promises';
import { start } from './server.js';

// Each test gets its own copy of the app, which it can stop or update.
const test = base.extend({
  app: async ({ page }, use) => {
    const app = await start();
    await page.goto(app.url);
    await use(app);
    await app.stop();
  },
});

const names = (page) => page.locator('#rows .name');
const box = (page, item) => page.getByRole('checkbox', { name: item });

async function add(page, text) {
  await page.locator('#add-input').fill(text);
  await page.getByRole('button', { name: 'Add' }).click();
}

async function makeList(page, name, items) {
  await add(page, name);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  for (const item of items) await add(page, item);
  await expect(names(page)).toHaveText(items);
}

async function toLists(page) {
  await page.getByRole('link', { name: 'Lists' }).click();
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
}

// Waits until the app's files are saved on the "phone".
const savedForOffline = (page) =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve));
    }
  });

test('makes lists, ticks items and shows progress, and remembers it all', async ({ page, app }) => {
  // Reload after each kind of change: a later change saves everything, which
  // would hide an earlier one that was not saved.
  await makeList(page, 'Packing', ['Passport', 'Charger', 'Socks']);
  await page.reload();
  await expect(names(page)).toHaveText(['Passport', 'Charger', 'Socks']);
  await box(page, 'Passport').check();
  await box(page, 'Charger').check();
  await expect(page.locator('#progress')).toHaveText('2 of 3');
  await page.reload();
  await expect(page.locator('#progress')).toHaveText('2 of 3');
  await toLists(page);
  await makeList(page, 'Shopping', []);
  await toLists(page);

  await page.reload();
  await expect(page.locator('#rows li')).toHaveText(['Packing2 of 3', 'ShoppingNo items']);
  await page.getByRole('link', { name: 'Packing' }).click();
  await expect(box(page, 'Passport')).toBeChecked();
  await expect(box(page, 'Socks')).not.toBeChecked();
});

test('ignores blank names', async ({ page, app }) => {
  await add(page, '   ');
  await expect(page.locator('#rows li')).toHaveCount(0);
  await makeList(page, 'Packing', []);
  await add(page, '   ');
  await expect(page.locator('#rows li')).toHaveCount(0);
});

test('Reset asks first, then unticks everything', async ({ page, app }) => {
  await makeList(page, 'Packing', ['Passport', 'Charger']);
  const reset = page.getByRole('button', { name: 'Reset' });
  await expect(reset).toBeDisabled();
  await box(page, 'Passport').check();

  page.once('dialog', (dialog) => dialog.dismiss());
  await reset.click();
  await expect(box(page, 'Passport')).toBeChecked();

  page.once('dialog', (dialog) => dialog.accept());
  await reset.click();
  await expect(box(page, 'Passport')).not.toBeChecked();
  await page.reload();
  await expect(page.locator('#progress')).toHaveText('0 of 2');
});

test('renames, reorders and deletes items', async ({ page, app }) => {
  await makeList(page, 'Packing', ['Passport', 'Charger', 'Socks']);
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('textbox', { name: 'Name of Socks' }).fill('Wool socks');
  await page.getByRole('button', { name: 'Done' }).click();
  await page.reload();
  await expect(names(page)).toHaveText(['Passport', 'Charger', 'Wool socks']);
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Move up Wool socks' }).click();
  await page.getByRole('button', { name: 'Move down Passport' }).click();
  await page.reload();
  await expect(names(page)).toHaveText(['Wool socks', 'Passport', 'Charger']);
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Delete Charger' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(names(page)).toHaveText(['Wool socks', 'Passport']);
  await page.reload();
  await expect(names(page)).toHaveText(['Wool socks', 'Passport']);
});

test('an erased name goes back to the old one', async ({ page, app }) => {
  // One Backspace at a time, as on a phone keyboard.
  const erase = async (name) => {
    await page.getByRole('button', { name: 'Edit' }).click();
    const input = page.getByRole('textbox', { name: `Name of ${name}` });
    await input.press('End');
    for (const _ of name) await input.press('Backspace');
    await expect(input).toHaveValue('');
    await page.getByRole('button', { name: 'Done' }).click();
    await page.reload();
    await expect(names(page)).toHaveText([name]);
  };
  await makeList(page, 'Packing', ['Socks']);
  await erase('Socks');
  await toLists(page);
  await erase('Packing');
});

test('renames and reorders lists, and asks before deleting one', async ({ page, app }) => {
  await makeList(page, 'Packing', ['Passport']);
  await toLists(page);
  await makeList(page, 'Shopping', []);
  await toLists(page);
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('textbox', { name: 'Name of Shopping' }).fill('Groceries');
  await page.reload();
  await expect(names(page)).toHaveText(['Packing', 'Groceries']);
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Move down Packing' }).click();

  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Delete Packing' }).click();
  await expect(page.getByRole('textbox', { name: 'Name of Packing' })).toBeVisible();
  await page.reload();
  await expect(names(page)).toHaveText(['Groceries', 'Packing']);

  await page.getByRole('button', { name: 'Edit' }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Delete Packing' }).click();
  await page.reload();
  await expect(names(page)).toHaveText(['Groceries']);
});

test('opens and works with no server to reach', async ({ page, app }) => {
  await makeList(page, 'Packing', ['Passport']);
  await savedForOffline(page);
  await app.stop();

  await page.goto(app.url);
  await page.getByRole('link', { name: 'Packing' }).click();
  await box(page, 'Passport').check();
  await page.reload();
  await expect(box(page, 'Passport')).toBeChecked();
});

test('picks up a newly published version and keeps the lists', async ({ page, app }) => {
  await makeList(page, 'Packing', ['Passport']);
  await toLists(page);
  await savedForOffline(page);

  app.release.version = 'next';
  app.release.edit = (name, body) =>
    name === 'index.html' ? body.toString().replace('>Add<', '>Add it<') : body;

  // The first opening after publishing fetches the new files; a later one shows them.
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole('button', { name: 'Add it' })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await expect(names(page)).toHaveText(['Packing']);
  expect(await page.evaluate(() => caches.keys())).toEqual(['checklist-next']);
});

test('saves a backup file and restores from it', async ({ page, app }) => {
  await makeList(page, 'Packing', ['Passport', 'Charger']);
  await box(page, 'Passport').check();
  await toLists(page);
  await page.getByRole('link', { name: 'Settings' }).click();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save a backup file' }).click();
  const file = await (await download).path();
  expect(JSON.parse(await readFile(file, 'utf8')).lists[0].name).toBe('Packing');

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByLabel('Restore from a backup file').setInputFiles(file);
  await expect(page.getByRole('status')).toHaveText('Restored 1 list.');

  await page.reload(); // what was restored has to still be there
  await toLists(page);
  await page.getByRole('link', { name: 'Packing' }).click();
  await expect(box(page, 'Passport')).toBeChecked();
  await expect(box(page, 'Charger')).not.toBeChecked();
});

test('leaves the lists alone for a wrong file or a cancelled restore', async ({ page, app }) => {
  await makeList(page, 'Packing', ['Passport']);
  await toLists(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  const restore = (content) =>
    page
      .getByLabel('Restore from a backup file')
      .setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(content) });

  for (const wrong of ['hello', '{"version":1,"lists":[{"name":"half a list"}]}']) {
    await page.reload(); // so no message is left over from the file before
    await restore(wrong);
    await expect(page.getByRole('status')).toHaveText('That file is not a Checklist backup. Nothing changed.');
  }

  const asked = page.waitForEvent('dialog');
  await restore('{"version":1,"lists":[]}');
  await (await asked).dismiss();
  await expect(page.getByRole('status')).toHaveText('');
  await toLists(page);
  await expect(names(page)).toHaveText(['Packing']);
});

test('on a phone with a share sheet, hands the backup to it', async ({ page, app }) => {
  await page.evaluate(() => {
    window.shared = [];
    navigator.canShare = () => true;
    navigator.share = async ({ files }) => {
      window.shared.push(await files[0].text());
      // The second time, act as if the share sheet was closed without saving.
      if (window.shared.length > 1) throw new DOMException('closed', 'AbortError');
    };
  });
  let downloads = 0;
  page.on('download', () => downloads++);
  await makeList(page, 'Packing', []);
  await toLists(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  const save = page.getByRole('button', { name: 'Save a backup file' });
  await save.click();
  await save.click();

  await expect.poll(() => page.evaluate(() => window.shared.length)).toBe(2);
  expect(await page.evaluate(() => JSON.parse(window.shared[0]).lists[0].name)).toBe('Packing');
  await page.waitForTimeout(500);
  expect(downloads).toBe(0);
});

test('never overwrites saved data it cannot read', async ({ page, app }) => {
  await page.evaluate(() => localStorage.setItem('checklist', 'damaged'));
  await page.reload();
  await page.locator('#add-input').fill('Packing');
  await page.getByRole('button', { name: 'Add' }).click();
  expect(await page.evaluate(() => localStorage.getItem('checklist'))).toBe('damaged');
});

const preview = (page) => page.locator('#preview-items .name');
const saved = (page) => page.evaluate(() => localStorage.getItem('checklist'));

test('splits a dictated line into items, and shows them before adding', async ({ page, app }) => {
  await makeList(page, 'Packing', []);
  await add(page, 'Socks, charger, and passport.');
  await expect(preview(page)).toHaveText(['Socks', 'charger', 'passport']);
  expect(JSON.parse(await saved(page)).lists[0].items).toEqual([]);
  await page.getByRole('button', { name: 'Add 3 items' }).click();
  await expect(names(page)).toHaveText(['Socks', 'charger', 'passport']);
  await expect(page.locator('#add-input')).toHaveValue('');
  await page.reload();
  await expect(names(page)).toHaveText(['Socks', 'charger', 'passport']);

  await add(page, 'soap AND towel and razor');
  await expect(preview(page)).toHaveText(['soap', 'towel', 'razor']);
});

test('joins two pieces that belong together', async ({ page, app }) => {
  await makeList(page, 'Dinner', []);
  await add(page, 'bread and mac and cheese, the good one');
  await expect(preview(page)).toHaveText(['bread', 'mac', 'cheese', 'the good one']);
  await page.getByRole('button', { name: 'Join cheese to mac' }).click();
  await page.getByRole('button', { name: 'Join the good one to mac and cheese' }).click();
  await expect(preview(page)).toHaveText(['bread', 'mac and cheese, the good one']);
  await page.getByRole('button', { name: 'Add 2 items' }).click();
  await page.reload();
  await expect(names(page)).toHaveText(['bread', 'mac and cheese, the good one']);
});

test('Cancel, or leaving the list, adds nothing', async ({ page, app }) => {
  await makeList(page, 'Packing', ['Passport']);
  await add(page, 'socks and charger');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#add-input')).toHaveValue('socks and charger');
  await expect(preview(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Add' }).click();
  await toLists(page);
  await page.getByRole('link', { name: 'Packing' }).click();
  await expect(preview(page)).toHaveCount(0);
  await expect(page.locator('#add-input')).toBeVisible();
  await expect(names(page)).toHaveText(['Passport']);
});

test('adds a single item at once, and never splits a list name', async ({ page, app }) => {
  await makeList(page, 'Bits and bobs', []);
  // "and" inside a word and the comma in a number are not places to split.
  for (const item of ['Sandals', 'Candy', 'Rock-and-roll', '1,000 staples', 'Call Dr.']) await add(page, item);
  await expect(names(page)).toHaveText(['Sandals', 'Candy', 'Rock-and-roll', '1,000 staples', 'Call Dr.']);
  await expect(page.locator('#preview')).toBeHidden();
});

test('adds a line with nothing to split exactly as typed', async ({ page, app }) => {
  await makeList(page, 'Films', []);
  const titles = ['And Then There Were None', 'And', 'Now and'];
  for (const title of titles) await add(page, title);
  await expect(names(page)).toHaveText(titles);
  await expect(page.locator('#preview')).toBeHidden();
});

test('takes a long dictated line whole', async ({ page, app }) => {
  await makeList(page, 'Packing', []);
  const items = Array.from({ length: 40 }, (_, i) => `thing number ${i}`);
  await page.locator('#add-input').focus();
  await page.keyboard.insertText(items.join(' and ')); // held to the box's length limit, unlike fill()
  await page.getByRole('button', { name: 'Add' }).click();
  await expect(preview(page)).toHaveText(items);
});

test('opens lists saved by the version before dictation', async ({ page, app }) => {
  // Copied from the phone storage that version (commit 25d3297) wrote.
  const before = JSON.stringify({
    version: 1,
    lists: [
      {
        id: 'my4iv8nl1vqs9r',
        name: 'Packing',
        items: [
          { text: 'Passport', done: true },
          { text: 'Charger', done: false },
          { text: 'Mac and cheese, the good one', done: false },
        ],
      },
      { id: 'my4iv8x98yjvdr', name: 'Shopping', items: [] },
    ],
  });
  await page.evaluate((data) => localStorage.setItem('checklist', data), before);
  await page.reload();
  await expect(page.locator('#rows li')).toHaveText(['Packing1 of 3', 'ShoppingNo items']);
  await page.getByRole('link', { name: 'Packing' }).click();
  await expect(box(page, 'Passport')).toBeChecked();
  await expect(names(page)).toHaveText(['Passport', 'Charger', 'Mac and cheese, the good one']);
  expect(await saved(page)).toBe(before); // opening changes nothing
});

test('only the store can change the lists, and it saves every change', async ({ page, app }) => {
  const results = await page.evaluate(async () => {
    const store = await import('./store.js');
    const results = [];
    // After each change, what the store hands out has to be what is saved.
    const check = (name) =>
      results.push([name, localStorage.getItem('checklist') === JSON.stringify({ version: 1, lists: store.lists() })]);
    const id = store.addList('Packing');
    check('addList');
    store.addItems(id, ['Passport', 'Socks']);
    check('addItems');
    store.setDone(id, 0, true);
    check('setDone');
    store.untickAll(id);
    check('untickAll');
    store.rename(id, 1, 'Wool socks');
    check('rename an item');
    store.rename(null, 0, 'Trip');
    check('rename a list');
    store.move(id, 1, 0);
    check('move');
    store.remove(id, 0);
    check('remove');
    store.restore({ version: 1, lists: [{ id: 'a', name: 'Old', items: [{ text: 'Map', done: false }] }] });
    check('restore');

    for (const [name, attempt] of [
      ['add a list directly', () => store.lists().push({})],
      ['rename a list directly', () => (store.lists()[0].name = 'x')],
      ['tick an item directly', () => (store.lists()[0].items[0].done = true)],
    ]) {
      const before = JSON.stringify(store.lists());
      // The app's own files get an error here; this code is only ignored.
      try {
        attempt();
      } catch {}
      results.push([name, JSON.stringify(store.lists()) === before]);
    }
    return results;
  });
  expect(results.filter(([, ok]) => !ok)).toEqual([]);
  expect(results).toHaveLength(12);
});

test('keeps a change only once it is saved', async ({ page, app }) => {
  await makeList(page, 'Packing', ['Passport']);
  const after = await page.evaluate(async () => {
    const store = await import('./store.js');
    // As when the phone has no room left.
    Storage.prototype.setItem = () => {
      throw new Error('full');
    };
    let error = null;
    try {
      store.addItems(store.lists()[0].id, ['Socks']);
    } catch ({ message }) {
      error = message;
    }
    return { error, items: store.lists()[0].items.map((item) => item.text) };
  });
  expect(after).toEqual({ error: 'full', items: ['Passport'] });
});

test('has what iPhone needs for the Home Screen', async ({ page, app }) => {
  const icon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  expect((await page.request.get(new URL(icon, app.url).href)).ok()).toBe(true);
  const manifest = await (await page.request.get(new URL('manifest.webmanifest', app.url).href)).json();
  expect(manifest.display).toBe('standalone');
  for (const { src } of manifest.icons) {
    expect((await page.request.get(new URL(src, app.url).href)).ok()).toBe(true);
  }
});

test('saves every app file for offline use', async ({ app }) => {
  const root = new URL('../app/', import.meta.url);
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => `${entry.parentPath}/${entry.name}`.slice(root.pathname.length).replace(/^\//, ''));
  const worker = await readFile(new URL('sw.js', root), 'utf8');
  for (const file of files.filter((f) => f !== 'sw.js')) expect(worker).toContain(`'${file}'`);
});
