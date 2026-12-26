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
    name === 'index.html' ? body.toString().replaceAll('>Add<', '>Add it<') : body;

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

const saved = (page) => page.evaluate(() => localStorage.getItem('checklist'));

test('opens lists saved by the version before talking was added', async ({ page, app }) => {
  // Copied from the phone storage that the live version (commit 25d3297) wrote.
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
      results.push([name, localStorage.getItem('checklist') === JSON.stringify(store.everything())]);
    const id = store.addList('Packing');
    check('addList');
    store.addItem(id, 'Passport');
    check('addItem');
    store.addItem(id, 'Socks');
    store.addSpoken(id, '', ['Soap']);
    check('addSpoken');
    store.addSpoken(null, 'Costco', ['Corn']);
    check('addSpoken to a new list');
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
  expect(results).toHaveLength(14);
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
      store.addItem(store.lists()[0].id, 'Socks');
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

// A list too long for the screen: Item 1 to Item 30.
async function longList(page, name = 'Costco') {
  const items = Array.from({ length: 30 }, (_, i) => ({ text: `Item ${i + 1}`, done: false }));
  await page.evaluate(
    (data) => localStorage.setItem('checklist', data),
    JSON.stringify({ version: 1, lists: [{ id: 'long', name, items }] }),
  );
  await page.goto(`${page.url()}#/list/long`);
  await page.reload(); // the lists are read when the app opens
  await expect(names(page)).toHaveCount(30);
}

// The test browsers have no on-screen keyboard. This reports what an iPhone does
// when one comes up: less of the page can be seen, and the page is no shorter.
const seen = (page, height) =>
  page.evaluate((height) => {
    if (height) Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => height });
    else delete visualViewport.height;
    visualViewport.dispatchEvent(new Event('resize'));
  }, height);

test('keeps the title, the newest items and the New item box above the keyboard', async ({ page, app }) => {
  await longList(page);
  const input = page.locator('#add-input');
  const bottom = async (locator) => {
    const { y, height } = await locator.boundingBox();
    return y + height;
  };
  const full = page.viewportSize().height;
  const title = page.getByRole('heading', { name: 'Costco' });
  await expect(title).toBeInViewport({ ratio: 0.98 });
  await expect(input).toBeInViewport({ ratio: 0.98 });

  await input.focus();
  await seen(page, 420);
  expect(await bottom(input)).toBeLessThanOrEqual(420);
  await expect(title).toBeInViewport({ ratio: 0.98 });
  // The end of the list is showing, directly above the box.
  const last = () => page.locator('#rows li').last();
  await expect(last()).toBeInViewport({ ratio: 0.98 });
  expect(await bottom(last())).toBeLessThanOrEqual((await input.boundingBox()).y);

  for (const item of ['Soap', 'Foil']) {
    await input.fill(item);
    await input.press('Enter');
    await expect(last()).toHaveText(item);
    await expect(last()).toBeInViewport({ ratio: 0.98 });
    expect(await bottom(last())).toBeLessThanOrEqual((await input.boundingBox()).y);
    await expect(title).toBeInViewport({ ratio: 0.98 });
  }

  // With the keyboard gone, the box is back at the bottom of the screen.
  await input.blur();
  await seen(page, null);
  expect(await bottom(input)).toBeGreaterThan(full - 60);
});

test('the talking box has room for all of its hint', async ({ page, app }) => {
  await makeList(page, 'Packing', []);
  const talkBox = page.getByRole('textbox', { name: 'Say what to add' });
  const height = async () => (await talkBox.boundingBox()).height;
  const empty = await height();
  // The hint typed in as words shows how much room it takes.
  await talkBox.fill(await talkBox.getAttribute('placeholder'));
  expect(empty).toBeGreaterThanOrEqual(await height());
});

const bottomOf = async (locator) => {
  const { y, height } = await locator.boundingBox();
  return y + height;
};

// The last two items can be seen, between the top of the screen and the box.
async function twoNewestShow(page) {
  for (const row of [page.locator('#rows li').nth(-2), page.locator('#rows li').nth(-1)]) {
    await expect(row).toBeInViewport({ ratio: 0.98 });
    expect(await bottomOf(row)).toBeLessThanOrEqual((await page.locator('#add-input').boundingBox()).y);
  }
}

test('sideways with the keyboard up, the list and the talking box still have room', async ({ page, app }) => {
  await page.setViewportSize({ width: 852, height: 393 });
  await longList(page);
  const title = page.getByRole('heading', { name: 'Costco' });
  await expect(title).toBeVisible();
  // The app is narrower than the screen here; the sides have its color too.
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe('rgb(242, 242, 247)');

  await page.locator('#add-input').focus();
  await seen(page, 190);
  await twoNewestShow(page);

  const talkBox = page.getByRole('textbox', { name: 'Say what to add' });
  await talkBox.fill('At Costco I need corn, breakfast sausages, sauerkraut, chicken and nuts. '.repeat(4));
  await talkBox.focus();
  await seen(page, 190);
  // All of a long sentence, five lines here, is above the keyboard.
  expect((await talkBox.boundingBox()).height).toBeGreaterThan(100);
  await expect(talkBox).toBeInViewport({ ratio: 0.98 });
  expect(await bottomOf(talkBox)).toBeLessThanOrEqual(190);

  // With no key saved, a tap that lands on Show items says so.
  await page.getByRole('button', { name: 'Show items' }).click();
  await expect(page.getByRole('status')).toContainText('needs your Claude key');

  await talkBox.blur();
  await seen(page, null);
  await expect(title).toBeVisible();
  // The New item box is back, and stays when it is the one in use.
  await page.locator('#add-input').focus();
  await seen(page, 190);
  await twoNewestShow(page);
});

test('a very long list name does not push the list off the screen', async ({ page, app }) => {
  await longList(page, 'Things to pack for the trip '.repeat(7).trim());
  await page.locator('#add-input').focus();
  await seen(page, 420);
  await twoNewestShow(page);
});

test('tapping New item with the keyboard already up jumps to the newest item', async ({ page, app }) => {
  await longList(page);
  await page.getByRole('textbox', { name: 'Say what to add' }).focus();
  await seen(page, 420);
  const last = page.locator('#rows li').last();
  await expect(last).not.toBeInViewport();
  await page.locator('#add-input').focus(); // the keyboard stays, so nothing is resized
  await twoNewestShow(page);
});

test('a list opens at its top, however far down the screen before it was', async ({ page, app }) => {
  const items = Array.from({ length: 30 }, (_, i) => ({ text: `Item ${i + 1}`, done: false }));
  const lists = Array.from({ length: 30 }, (_, i) => ({ id: `l${i + 1}`, name: `List ${i + 1}`, items }));
  await page.evaluate((data) => localStorage.setItem('checklist', data), JSON.stringify({ version: 1, lists }));
  await page.reload();
  await page.getByRole('link', { name: 'List 30' }).click(); // scrolls down to reach it
  await expect(page.getByRole('heading', { name: 'List 30' })).toBeVisible();
  await expect(page.locator('#rows li').first()).toBeInViewport({ ratio: 0.98 });
});

// The tests cannot draw the iPhone's blur, so this looks for what the iPhone
// looks for before leaving it off: from a point at the top of the screen, the
// first fixed or sticky box must be as wide as the screen and have a background.
test('every screen has a solid bar at the top, so an iPhone does not blur the buttons', async ({ page, app }) => {
  const bar = () =>
    page.evaluate(() => {
      let node = document.elementFromPoint(innerWidth / 2, 4);
      while (node && !['fixed', 'sticky'].includes(getComputedStyle(node).position)) node = node.parentElement;
      return node && { tag: node.localName, short: innerWidth - node.offsetWidth, color: getComputedStyle(node).backgroundColor };
    });
  const solid = { tag: 'header', short: 0, color: 'rgb(242, 242, 247)' };

  expect(await bar()).toEqual(solid);
  await makeList(page, 'Packing', ['Socks']);
  expect(await bar()).toEqual(solid);
  await page.getByRole('button', { name: 'Edit' }).click();
  expect(await bar()).toEqual(solid);
  await toLists(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  expect(await bar()).toEqual(solid);
  await page.getByRole('link', { name: 'Microphone test' }).click();
  await expect(page.getByRole('heading', { name: 'Microphone test' })).toBeVisible();
  expect(await bar()).toEqual(solid);
});
