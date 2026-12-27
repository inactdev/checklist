// Syncing between two devices, against the real service running locally. The
// passkey is made by a stand-in for the phone's passkey app, which copies it to
// the second device as 1Password would.
import { test as base, expect } from '@playwright/test';
import { createTestHarness } from 'wrangler';
import { start } from './server.js';
import { workers } from './service.js';

// The stand-in service needs nothing from Cloudflare.
process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';

const PASSWORD = 'a long setup password';

const test = base.extend({
  // The app, told where a fresh sync service is.
  world: async ({ browser }, use) => {
    const app = await start();
    const origin = new URL(app.url).origin;
    const published = (password) => ({ workers: workers({ ORIGIN: origin }, { SETUP_PASSWORD: password }) });
    const service = createTestHarness(published(PASSWORD));
    const address = (await service.listen()).url.origin;
    app.release.edit = (name, body) => (name === 'config.js' ? `export const SERVICE = '${address}';` : body);
    const contexts = [];
    await use({
      url: app.url,
      origin,
      address,
      // A request to the service, sent from outside the app.
      call: (path, { body, headers, from = origin } = {}) =>
        fetch(`${address}${path}`, {
          method: body ? 'POST' : 'GET',
          headers: { origin: from, ...headers },
          body: body && JSON.stringify(body),
        }),
      changePassword: (password) => service.update(published(password)),
      // A device with its own storage, the app open on its first screen.
      async device() {
        const context = await browser.newContext({ serviceWorkers: 'block' });
        contexts.push(context);
        await context.credentials.install();
        const page = await context.newPage();
        await page.goto(app.url);
        return page;
      },
    });
    await Promise.all(contexts.map((context) => context.close()));
    await service.close();
    await app.stop();
  },
});

const names = (page) => page.locator('#rows .name');
const box = (page, item) => page.getByRole('checkbox', { name: item });
const state = (page) => page.locator('#sync-state');

async function add(page, text) {
  await page.locator('#add-input').fill(text);
  await page.locator('#add button').click();
}

async function open(page, url, name) {
  await page.goto(url);
  await page.getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

async function makeList(page, url, name, items) {
  await page.goto(url);
  await add(page, name);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  for (const item of items) await add(page, item);
}

// Signs in as someone who has set this up before, from the question in Settings.
async function faceID(page) {
  await page.getByRole('button', { name: 'Yes' }).click();
  await page.getByRole('button', { name: 'Sign in with Face ID or Touch ID' }).click();
}

async function createPasskey(page, url, password = PASSWORD) {
  await page.goto(`${url}#/settings`);
  await page.getByRole('button', { name: 'No, this is the first time' }).click();
  await page.getByLabel('Setup password').fill(password);
  await page.getByRole('button', { name: 'Create passkey' }).click();
}

// Signs a second device in with the passkey the first one made.
async function signIn(page, url, from) {
  for (const passkey of await from.context().credentials.get()) {
    await page.context().credentials.create(passkey.rpId, passkey);
  }
  await page.goto(`${url}#/settings`);
  await faceID(page);
  await expect(state(page)).toContainText('Synced at');
}

async function pair(world, items = ['Corn', 'Chicken']) {
  const phone = await world.device();
  await makeList(phone, world.url, 'Costco', items);
  await createPasskey(phone, world.url);
  await expect(state(phone)).toContainText('Synced at');
  const laptop = await world.device();
  await signIn(laptop, world.url, phone);
  return { phone, laptop };
}

// Waits until what a device has is what the service has.
async function sent(page, world) {
  await expect
    .poll(async () => {
      const [mine, token] = await page.evaluate(() => [
        JSON.parse(localStorage.getItem('checklist')),
        JSON.parse(localStorage.getItem('checklist-sync')).token,
      ]);
      const theirs = await (await world.call('/lists', { headers: { authorization: `Bearer ${token}` } })).json();
      const shown = ({ lists }) => lists.map((l) => [l.name, l.items.map((i) => [i.text, i.done])]);
      return JSON.stringify(shown(theirs)) === JSON.stringify(shown(mine));
    })
    .toBe(true);
}

// What happens when the app is brought back to the front.
const comeBack = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const offline = (page, on) => page.context().setOffline(on);

test('shows the same lists on two devices', async ({ world }) => {
  const { phone, laptop } = await pair(world);

  await open(laptop, world.url, 'Costco');
  await expect(names(laptop)).toHaveText(['Corn', 'Chicken']);
  await add(laptop, 'Nuts');
  await sent(laptop, world);

  await open(phone, world.url, 'Costco');
  await expect(names(phone)).toHaveText(['Corn', 'Chicken', 'Nuts']);
  await box(phone, 'Corn').check();
  await sent(phone, world);

  await comeBack(laptop); // the list is already on screen, and updates in place
  await expect(box(laptop, 'Corn')).toBeChecked();
});

test('an open app picks up changes by itself', async ({ world }) => {
  const { phone, laptop } = await pair(world);
  await open(phone, world.url, 'Costco');
  await phone.clock.install();
  await phone.reload();
  await open(laptop, world.url, 'Costco');
  await add(laptop, 'Nuts');
  await sent(laptop, world);
  await phone.clock.runFor(21_000);
  await expect(names(phone)).toHaveText(['Corn', 'Chicken', 'Nuts']);
});

test('keeps both changes when two devices change one list', async ({ world }) => {
  const { phone, laptop } = await pair(world, ['Corn', 'Chicken', 'Soap']);
  await open(phone, world.url, 'Costco');
  await open(laptop, world.url, 'Costco');

  await offline(phone, true);
  await add(phone, 'Nuts');
  await box(phone, 'Corn').check();
  await phone.getByRole('button', { name: 'Edit' }).click();
  await phone.getByRole('button', { name: 'Delete Soap' }).click();
  await phone.getByRole('button', { name: 'Done' }).click();

  await add(laptop, 'Eggs');
  await box(laptop, 'Chicken').check();
  await box(laptop, 'Soap').check(); // ticked after the phone deleted it
  await sent(laptop, world);

  await offline(phone, false);
  for (const page of [phone, laptop]) {
    await comeBack(page);
    await expect(names(page)).toHaveText(['Corn', 'Chicken', /Eggs|Nuts/, /Eggs|Nuts/]);
    await expect(box(page, 'Corn')).toBeChecked();
    await expect(box(page, 'Chicken')).toBeChecked();
  }
  expect(await names(phone).allTextContents()).toEqual(await names(laptop).allTextContents());
});

test('for the same item, the later change wins', async ({ world }) => {
  const { phone, laptop } = await pair(world, ['Corn']);
  await open(phone, world.url, 'Costco');
  await open(laptop, world.url, 'Costco');
  await offline(phone, true);
  await box(phone, 'Corn').check();
  await box(laptop, 'Corn').check();
  await box(laptop, 'Corn').uncheck(); // the last word
  await sent(laptop, world);
  await offline(phone, false);
  await comeBack(phone);
  await expect(box(phone, 'Corn')).not.toBeChecked();
});

test('adds what a second device already had, instead of replacing it', async ({ world }) => {
  const phone = await world.device();
  await makeList(phone, world.url, 'Costco', ['Corn']);
  await createPasskey(phone, world.url);
  await expect(state(phone)).toContainText('Synced at');

  const laptop = await world.device();
  await makeList(laptop, world.url, 'costco', ['corn', 'Eggs']);
  await makeList(laptop, world.url, 'Packing', ['Passport']);
  await signIn(laptop, world.url, phone);

  await comeBack(phone);
  for (const page of [phone, laptop]) {
    await page.goto(world.url);
    // "costco" typed on the laptop is the phone's Costco, not a second one.
    await expect(page.locator('#rows li')).toHaveText(['Costco0 of 2', 'Packing0 of 1']);
  }
});

test('tidying a signed-out device deletes and undoes nothing elsewhere', async ({ world }) => {
  const { phone, laptop } = await pair(world, ['Corn', 'Chicken']);
  await open(phone, world.url, 'Costco');
  await box(phone, 'Corn').check();
  await sent(phone, world);

  await laptop.goto(`${world.url}#/settings`);
  laptop.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('comes back');
    dialog.accept();
  });
  await laptop.getByRole('button', { name: 'Sign out of sync' }).click();
  // Tidying up the signed-out laptop, then typing what is partly there already.
  await laptop.goto(world.url);
  await laptop.getByRole('button', { name: 'Edit' }).click();
  laptop.once('dialog', (dialog) => dialog.accept());
  await laptop.getByRole('button', { name: 'Delete Costco' }).click();
  await makeList(laptop, world.url, 'Costco', ['corn', 'Eggs']);

  await laptop.goto(`${world.url}#/settings`);
  await faceID(laptop);
  await expect(state(laptop)).toContainText('Synced at');
  await comeBack(phone);
  for (const page of [phone, laptop]) {
    await open(page, world.url, 'Costco');
    await expect(names(page)).toHaveText(['Corn', /Chicken|Eggs/, /Chicken|Eggs/]);
    await expect(box(page, 'Corn')).toBeChecked();
  }
});

test('a device loaded from an old backup deletes and undoes nothing when it first signs in', async ({ world }) => {
  const phone = await world.device();
  await makeList(phone, world.url, 'Costco', ['Corn', 'Chicken']);
  await phone.goto(`${world.url}#/settings`);
  const download = phone.waitForEvent('download');
  await phone.getByRole('button', { name: 'Save a backup file' }).click();
  const backup = await (await download).path();
  await makeList(phone, world.url, 'Packing', ['Passport']);
  // After the backup, one item is renamed and another ticked.
  await open(phone, world.url, 'Costco');
  await phone.getByRole('button', { name: 'Edit' }).click();
  await phone.getByRole('textbox', { name: 'Name of Corn' }).fill('Sweet corn');
  await phone.getByRole('button', { name: 'Done' }).click();
  await box(phone, 'Chicken').check();
  await createPasskey(phone, world.url);
  await expect(state(phone)).toContainText('Synced at');

  const laptop = await world.device();
  await laptop.goto(`${world.url}#/settings`);
  laptop.once('dialog', (dialog) => dialog.accept());
  await laptop.getByLabel('Restore from a backup file').setInputFiles(backup);
  await expect(laptop.locator('#message')).toHaveText('Restored 1 list.'); // moving on sooner cuts the restore off
  await open(laptop, world.url, 'Costco');
  await laptop.getByRole('button', { name: 'Edit' }).click();
  await laptop.getByRole('button', { name: 'Delete Chicken' }).click();
  await signIn(laptop, world.url, phone);

  await comeBack(phone);
  for (const page of [phone, laptop]) {
    await open(page, world.url, 'Costco');
    await expect(names(page)).toHaveText(['Sweet corn', 'Chicken']);
    await expect(box(page, 'Chicken')).toBeChecked();
    await page.goto(world.url);
    await expect(names(page)).toHaveText(['Costco', 'Packing']);
  }
});

test('ticks and renames survive a sign-out nobody chose', async ({ world }) => {
  const { phone } = await pair(world, ['Corn', 'Chicken', 'Soap', 'Rice']);
  await open(phone, world.url, 'Costco');
  // Changes that have not gone up yet when the password is changed elsewhere.
  await offline(phone, true);
  await box(phone, 'Corn').check();
  await phone.getByRole('button', { name: 'Edit' }).click();
  await phone.getByRole('button', { name: 'Delete Soap' }).click();
  await phone.getByRole('button', { name: 'Done' }).click();
  await expect(phone.locator('#sync-note')).toBeHidden();
  await world.changePassword('another long password');
  await offline(phone, false);
  await comeBack(phone);
  await expect.poll(() => phone.evaluate(() => JSON.parse(localStorage.getItem('checklist-sync')).lost)).toBe(true);
  // And changes made after being signed out.
  await box(phone, 'Chicken').check();
  await phone.getByRole('button', { name: 'Edit' }).click();
  await phone.getByRole('textbox', { name: 'Name of Corn' }).fill('Sweet corn');
  await phone.getByRole('button', { name: 'Delete Rice' }).click();
  await phone.goto(world.url);
  await expect(phone.locator('#sync-note')).toContainText('Anything you delete before then comes back.');

  await createPasskey(phone, world.url, 'another long password');
  await expect(state(phone)).toContainText('Synced at');
  await open(phone, world.url, 'Costco');
  // Soap was deleted while signed in, so it stays deleted. Rice was not.
  await expect(names(phone)).toHaveText(['Sweet corn', 'Chicken', 'Rice']);
  await expect(box(phone, 'Sweet corn')).toBeChecked();
  await expect(box(phone, 'Chicken')).toBeChecked();
});

test('changes not yet sent survive a chosen sign-out', async ({ world }) => {
  // The device that signs in last goes out and back: the stand-in passkey counts
  // its uses, which 1Password's does not.
  const { phone: other, laptop: phone } = await pair(world, ['Corn', 'Soap']);
  await open(phone, world.url, 'Costco');
  await offline(phone, true);
  await box(phone, 'Corn').check();
  await phone.getByRole('button', { name: 'Edit' }).click();
  await phone.getByRole('button', { name: 'Delete Soap' }).click();
  await phone.getByRole('link', { name: 'Lists' }).click();
  await phone.getByRole('link', { name: 'Settings' }).click();
  phone.once('dialog', (dialog) => dialog.accept());
  await phone.getByRole('button', { name: 'Sign out of sync' }).click();
  await offline(phone, false);
  await faceID(phone);
  await expect(state(phone)).toContainText('Synced at');
  await open(other, world.url, 'Costco');
  await expect(names(other)).toHaveText(['Corn']);
  await expect(box(other, 'Corn')).toBeChecked();
});

test('is not signed in until the lists arrive, and keeps what is ticked meanwhile', async ({ world }) => {
  const { phone: other, laptop: phone } = await pair(world, ['Corn']);
  await phone.goto(`${world.url}#/settings`);
  phone.once('dialog', (dialog) => dialog.accept());
  await phone.getByRole('button', { name: 'Sign out of sync' }).click();
  // The passkey gets through, the lists do not.
  let down = true;
  await phone.route(`${world.address}/lists`, (route) => (down ? route.abort() : route.continue()));
  await faceID(phone);
  await expect(state(phone)).toContainText('Nothing is synced yet');
  await expect(state(phone)).not.toContainText('Changes are kept');
  await expect(phone.locator('#stored')).toContainText('only on this phone');

  await open(phone, world.url, 'Costco');
  await box(phone, 'Corn').check();
  down = false;
  await comeBack(phone);
  await sent(phone, world);
  await expect(box(phone, 'Corn')).toBeChecked();
  await open(other, world.url, 'Costco');
  await expect(box(other, 'Corn')).toBeChecked();
});

test('a sign-out after a half-finished sign-in passes on no deletions', async ({ world }) => {
  const { phone: other, laptop: phone } = await pair(world, ['Corn', 'Soap']);
  const signOut = async () => {
    await phone.goto(`${world.url}#/settings`);
    phone.once('dialog', (dialog) => dialog.accept());
    await phone.getByRole('button', { name: 'Sign out of sync' }).click();
  };
  await signOut();
  await open(phone, world.url, 'Costco');
  await phone.getByRole('button', { name: 'Edit' }).click();
  await phone.getByRole('button', { name: 'Delete Soap' }).click();
  // The passkey gets through, the lists do not, and the person gives up.
  await phone.route(`${world.address}/lists`, (route) => route.abort());
  await phone.goto(`${world.url}#/settings`);
  await faceID(phone);
  await expect(state(phone)).toContainText('Nothing is synced yet');
  await signOut();

  await phone.unroute(`${world.address}/lists`);
  await faceID(phone);
  await expect(state(phone)).toContainText('Synced at');
  await open(other, world.url, 'Costco');
  await expect(names(other)).toHaveText(['Corn', 'Soap']);
});

test('lets nothing be changed while it is signing in', async ({ world }) => {
  const phone = await world.device();
  let answer;
  const held = new Promise((resolve) => (answer = resolve));
  await phone.route(`${world.address}/lists`, async (route) => {
    await held;
    await route.continue();
  });
  const asked = phone.waitForRequest(`${world.address}/lists`);
  await createPasskey(phone, world.url);
  await asked;
  await expect(state(phone)).toHaveText('Signing in…');
  await expect(phone.getByRole('link', { name: 'Lists' }).click({ timeout: 1000 })).rejects.toThrow();
  await expect(phone.getByRole('heading', { name: 'Settings' })).toBeVisible();
  answer();
  await expect(state(phone)).toContainText('Synced at');
  await phone.getByRole('link', { name: 'Lists' }).click();
  await expect(phone.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
});

test('the lists can still be used while the passkey screen has not answered', async ({ world }) => {
  const phone = await world.device();
  await makeList(phone, world.url, 'Costco', ['Corn']);
  await phone.evaluate(() => (navigator.credentials.create = () => new Promise(() => {})));
  await createPasskey(phone, world.url);
  await expect(state(phone)).toHaveText('Signing in…');
  // By its links, since loading the page again would clear a lock.
  await phone.getByRole('link', { name: 'Lists' }).click({ timeout: 2000 });
  await phone.getByRole('link', { name: 'Costco' }).click();
  await box(phone, 'Corn').check();
  await expect(box(phone, 'Corn')).toBeChecked();
});

test('lists saved before times were kept undo nothing at the first sign-in', async ({ world }) => {
  // As the app before syncing saved them: no times, and the order as written.
  const saved = (...lists) =>
    JSON.stringify({
      version: 1,
      lists: lists.map(([id, name, ...items]) => ({
        id,
        name,
        items: items.map((text) => ({ text: text.replace('✓', ''), done: text.startsWith('✓') })),
      })),
    });
  const phone = await world.device();
  await phone.evaluate(
    (data) => localStorage.setItem('checklist', data),
    saved(['b', 'Packing'], ['a', 'Costco', '✓Soap', 'Corn']),
  );
  await phone.reload();
  await createPasskey(phone, world.url);
  await expect(state(phone)).toContainText('Synced at');

  // An older backup: another name, other ticks, and both orders the other way.
  const laptop = await world.device();
  await laptop.goto(`${world.url}#/settings`);
  laptop.once('dialog', (dialog) => dialog.accept());
  await laptop.getByLabel('Restore from a backup file').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(saved(['a', 'Groceries', '✓Corn', 'Soap'], ['b', 'Packing'])),
  });
  await expect(laptop.locator('#message')).toHaveText('Restored 2 lists.'); // as above
  await signIn(laptop, world.url, phone);

  await comeBack(phone);
  for (const page of [phone, laptop]) {
    await page.goto(world.url);
    await expect(names(page)).toHaveText(['Packing', 'Costco']);
    await open(page, world.url, 'Costco');
    await expect(names(page)).toHaveText(['Soap', 'Corn']);
    await expect(box(page, 'Corn')).not.toBeChecked();
    await expect(box(page, 'Soap')).toBeChecked();
  }
});

test('a second tab open during the first sign-in does not double a list', async ({ world }) => {
  const phone = await world.device();
  await makeList(phone, world.url, 'Costco', ['Corn']);
  await createPasskey(phone, world.url);
  await expect(state(phone)).toContainText('Synced at');

  const laptop = await world.device();
  await makeList(laptop, world.url, 'Costco', ['Corn', 'Eggs']);
  const tab = await laptop.context().newPage();
  await tab.goto(world.url);
  await signIn(laptop, world.url, phone);
  await comeBack(tab);
  await add(tab, 'Packing'); // the old tab saves something of its own
  await sent(tab, world);
  await comeBack(phone);
  await phone.goto(world.url);
  await expect(names(phone)).toHaveText(['Costco', 'Packing']);
});

test('passes on renames, a new order and deleted lists', async ({ world }) => {
  const { phone, laptop } = await pair(world, ['Corn', 'Chicken']);
  await open(laptop, world.url, 'Costco');
  await laptop.getByRole('button', { name: 'Edit' }).click();
  await laptop.getByRole('button', { name: 'Move up Chicken' }).click();
  await laptop.getByRole('textbox', { name: 'Name of Corn' }).fill('Sweet corn');
  await laptop.getByRole('button', { name: 'Done' }).click();
  await sent(laptop, world);
  await open(phone, world.url, 'Costco');
  await expect(names(phone)).toHaveText(['Chicken', 'Sweet corn']);

  await phone.goto(world.url);
  await phone.getByRole('button', { name: 'Edit' }).click();
  phone.once('dialog', (dialog) => dialog.accept());
  await phone.getByRole('button', { name: 'Delete Costco' }).click();
  await sent(phone, world);
  // The laptop still has the list on screen; it goes, and the app says nothing is left.
  await comeBack(laptop);
  await expect(laptop.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
  await expect(laptop.locator('#rows li')).toHaveCount(0);
});

test('does not redraw a list that is being edited', async ({ world }) => {
  const { phone, laptop } = await pair(world, ['Corn']);
  await open(phone, world.url, 'Costco');
  await phone.getByRole('button', { name: 'Edit' }).click();
  const name = phone.getByRole('textbox', { name: 'Name of Corn' });
  await name.fill('Sweet');
  await open(laptop, world.url, 'Costco');
  await add(laptop, 'Nuts');
  await sent(laptop, world);

  const answered = phone.waitForResponse((r) => r.url() === `${world.address}/lists` && r.request().method() === 'POST');
  await comeBack(phone);
  await answered;
  await phone.waitForTimeout(300);
  await expect(name).toHaveValue('Sweet');
  await expect(phone.locator('#rows li')).toHaveCount(1);

  await phone.getByRole('button', { name: 'Done' }).click();
  await comeBack(phone);
  await expect(names(phone)).toHaveText(['Sweet', 'Nuts']);
});

test('restoring a backup replaces the lists on every device, deleted ones too', async ({ world }) => {
  const { phone, laptop } = await pair(world, ['Corn', 'Soap']);
  await phone.goto(`${world.url}#/settings`);
  const download = phone.waitForEvent('download');
  await phone.getByRole('button', { name: 'Save a backup file' }).click();
  const backup = await (await download).path();

  // Then Corn is deleted, Soap renamed and something else added.
  await open(phone, world.url, 'Costco');
  await phone.getByRole('button', { name: 'Edit' }).click();
  await phone.getByRole('button', { name: 'Delete Corn' }).click();
  await phone.getByRole('textbox', { name: 'Name of Soap' }).fill('Dish soap');
  await phone.getByRole('button', { name: 'Done' }).click();
  await add(phone, 'Eggs');
  await sent(phone, world);

  await phone.goto(`${world.url}#/settings`);
  phone.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('on every device');
    dialog.accept();
  });
  await phone.getByLabel('Restore from a backup file').setInputFiles(backup);
  await expect(phone.locator('#message')).toHaveText('Restored 1 list.'); // as above
  await sent(phone, world);
  for (const page of [phone, laptop]) {
    await open(page, world.url, 'Costco');
    await expect(names(page)).toHaveText(['Corn', 'Soap']);
  }
});

test('asks for the passkey only to sign in, and signs out', async ({ world }) => {
  const phone = await world.device();
  await createPasskey(phone, world.url);
  await expect(state(phone)).toContainText('Synced at');
  await expect(phone.locator('#stored')).toContainText('in your sync service');

  // With no passkey left to use, opening the app again still syncs.
  const passkeys = await phone.context().credentials.get();
  for (const { id } of passkeys) await phone.context().credentials.delete(id);
  await phone.reload();
  await expect(state(phone)).toContainText('Synced at');
  for (const passkey of passkeys) await phone.context().credentials.create(passkey.rpId, passkey);

  const token = await phone.evaluate(() => JSON.parse(localStorage.getItem('checklist-sync')).token);
  phone.once('dialog', (dialog) => dialog.accept());
  await phone.getByRole('button', { name: 'Sign out of sync' }).click();
  await expect(phone.locator('#stored')).toContainText('only on this phone');
  await expect
    .poll(async () => (await world.call('/lists', { headers: { authorization: `Bearer ${token}` } })).status)
    .toBe(401);

  await faceID(phone);
  await expect(state(phone)).toContainText('Synced at');
});

test('asks one question before showing how to sign in', async ({ world }) => {
  const phone = await world.device();
  await phone.goto(`${world.url}#/settings`);
  const button = (name) => phone.getByRole('button', { name, exact: true });
  const password = phone.getByLabel('Setup password');
  const asks = async () => {
    await expect(phone.getByRole('heading', { name: 'Have you set this up before' })).toBeVisible();
    for (const hidden of [button('Sign in with Face ID or Touch ID'), button('Create passkey'), password, button('Back')]) {
      await expect(hidden).toBeHidden();
    }
  };

  await asks();
  await button('Yes').click();
  await expect(button('Sign in with Face ID or Touch ID')).toBeVisible();
  await expect(phone.getByText('No passkey yet? Tap Back and choose No.')).toBeVisible();
  await expect(password).toBeHidden();
  await button('Back').click();
  await asks();
  await button('No, this is the first time').click();
  await expect(password).toBeVisible();
  await expect(button('Sign in with Face ID or Touch ID')).toBeHidden();

  // Another visit to Settings starts from the question again.
  await phone.getByRole('link', { name: 'Lists' }).click();
  await phone.getByRole('link', { name: 'Settings' }).click();
  await asks();

  // So does signing out.
  await button('No, this is the first time').click();
  await password.fill(PASSWORD);
  await button('Create passkey').click();
  await expect(state(phone)).toContainText('Synced at');
  phone.once('dialog', (dialog) => dialog.accept());
  await button('Sign out of sync').click();
  await asks();
});

test('offers to sign in when the passkey is already there', async ({ world }) => {
  const phone = await world.device();
  await phone.goto(`${world.url}#/settings`);
  // What a passkey app answers when asked to make one it already has.
  await phone.evaluate(() => {
    navigator.credentials.create = async () => {
      throw new DOMException('no', 'InvalidStateError');
    };
  });
  await phone.getByRole('button', { name: 'No, this is the first time' }).click();
  await phone.getByLabel('Setup password').fill(PASSWORD);
  await phone.getByRole('button', { name: 'Create passkey' }).click();
  await expect(state(phone)).toContainText('There is already a passkey');
  await expect(phone.getByRole('button', { name: 'Sign in with Face ID or Touch ID' })).toBeVisible();
});

test('a new setup password signs every device out and stops the old passkeys', async ({ world }) => {
  const phone = await world.device();
  await createPasskey(phone, world.url);
  await expect(state(phone)).toContainText('Synced at');
  await world.changePassword('another long password');
  await phone.goto(world.url);
  await phone.reload();
  await expect(phone.locator('#sync-note')).toContainText('Signed out of sync. Sign in again in Settings.');
  await phone.reload(); // closing the app does not lose the news
  await expect(phone.locator('#sync-note')).toContainText('Signed out of sync. Sign in again in Settings.');

  await phone.getByRole('link', { name: 'Settings' }).click();
  await faceID(phone);
  await expect(state(phone)).toContainText('doesn’t know that passkey');
  // The box for the new password is already there.
  await phone.getByLabel('Setup password').fill('another long password');
  await phone.getByRole('button', { name: 'Create passkey' }).click();
  await expect(state(phone)).toContainText('Synced at');
});

test('a setup password short enough to guess is not accepted', async ({ world }) => {
  await world.changePassword('fifteen letters');
  const answer = await world.call('/register/options', { body: { password: 'fifteen letters' } });
  expect(answer.status).toBe(503);
  expect((await answer.json()).error).toContain('at least 16 characters');
});

test('keeps only what really is lists', async ({ world }) => {
  const phone = await world.device();
  await createPasskey(phone, world.url);
  await expect(state(phone)).toContainText('Synced at');
  const token = await phone.evaluate(() => JSON.parse(localStorage.getItem('checklist-sync')).token);
  const headers = { authorization: `Bearer ${token}` };
  const bad = { version: 1, lists: [{ id: 'a', name: 7, items: [] }] };
  expect((await world.call('/lists', { headers, body: bad })).status).toBe(400);
  expect((await (await world.call('/lists', { headers })).json()).lists).toEqual([]);
});

test('lets nobody in without the setup password, a passkey or a sign-in', async ({ world }) => {
  const phone = await world.device();
  await createPasskey(phone, world.url, 'a guess');
  await expect(state(phone)).toHaveText('That setup password is wrong.');
  // Above the password box, where it can be seen: below it can be off the screen.
  await expect(state(phone)).toBeInViewport({ ratio: 1 });
  const bottom = await state(phone).evaluate((node) => node.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual((await phone.getByLabel('Setup password').boundingBox()).y);
  expect(await phone.context().credentials.get()).toEqual([]);

  expect((await world.call('/lists')).status).toBe(401);
  expect((await world.call('/lists', { headers: { authorization: 'Bearer made-up' } })).status).toBe(401);
  expect((await world.call('/lists', { body: { version: 1, lists: [] } })).status).toBe(401);
  expect((await world.call('/signin/options', { body: {}, from: 'https://example.com' })).status).toBe(403);
  // A passkey the service was never told about is turned away.
  await phone.context().credentials.create('localhost');
  await phone.getByRole('button', { name: 'Back', exact: true }).click();
  await faceID(phone);
  await expect(state(phone)).toContainText('doesn’t know that passkey');
});

test('a challenge anyone can ask for cannot make a passkey', async ({ world }) => {
  const stranger = await world.device();
  // A stranger's page skips the password and puts an open sign-in challenge into
  // an otherwise proper request for a new passkey.
  await stranger.route(`${world.address}/register/options`, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.continue();
    const { challenge } = await (await world.call('/signin/options', { body: {} })).json();
    await route.fulfill({
      headers: { 'access-control-allow-origin': world.origin },
      json: {
        challenge,
        rp: { name: 'Checklist', id: 'localhost' },
        user: { id: 'b3duZXI', name: 'Checklist', displayName: '' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        excludeCredentials: [],
      },
    });
  });
  const refused = stranger.waitForResponse((r) => r.url() === `${world.address}/register` && r.request().method() === 'POST');
  await createPasskey(stranger, world.url, 'no idea');
  expect((await refused).ok()).toBe(false);
  expect(await stranger.evaluate(() => localStorage.getItem('checklist-sync'))).toBeNull();
});

test('strangers cannot get in the way of signing in', async ({ world }) => {
  for (let i = 0; i < 25; i++) await world.call('/register/options', { body: { password: `guess ${i}` } });
  const phone = await world.device();
  const made = phone.waitForRequest((r) => r.url() === `${world.address}/register` && r.method() === 'POST');
  await createPasskey(phone, world.url);
  await expect(state(phone)).toContainText('Synced at');
  // A passkey's answer is good once: sent again, it gets nobody a sign-in.
  expect((await world.call('/register', { body: (await made).postDataJSON() })).ok).toBe(false);
  phone.once('dialog', (dialog) => dialog.accept());
  await phone.getByRole('button', { name: 'Sign out of sync' }).click();

  // While the phone is signing in, a stranger asks for challenge after challenge.
  await phone.route(`${world.address}/signin`, async (route) => {
    if (route.request().method() === 'POST') {
      for (let i = 0; i < 25; i++) await world.call('/signin/options', { body: {} });
    }
    await route.continue();
  });
  await faceID(phone);
  await expect(state(phone)).toContainText('Synced at');
});

test('says when the passkey does not work, and leaves the lists alone', async ({ world }) => {
  const phone = await world.device();
  await makeList(phone, world.url, 'Costco', ['Corn']);
  await phone.goto(`${world.url}#/settings`);
  await phone.evaluate(() => {
    navigator.credentials.create = async () => {
      throw new DOMException('no', 'NotAllowedError');
    };
  });
  await phone.getByRole('button', { name: 'No, this is the first time' }).click();
  await phone.getByLabel('Setup password').fill(PASSWORD);
  await phone.getByRole('button', { name: 'Create passkey' }).click();
  await expect(state(phone)).toHaveText('The passkey didn’t work (NotAllowedError). Nothing was changed.');
  await open(phone, world.url, 'Costco');
  await expect(names(phone)).toHaveText(['Corn']);
});

test('without the service set up, offers no sync and calls nothing', async ({ browser }) => {
  const app = await start();
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const elsewhere = [];
  // By origin: iPhone's engine loads its own player icons as blob: addresses of the page.
  const own = new URL(app.url).origin;
  page.on('request', (request) => new URL(request.url()).origin === own || elsewhere.push(request.url()));
  await makeList(page, app.url, 'Costco', ['Corn']);
  await page.goto(`${app.url}#/settings`);
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Same lists on every device' })).toBeHidden();
  await comeBack(page);
  await page.waitForTimeout(800);
  expect(elsewhere).toEqual([]);
  await context.close();
  await app.stop();
});
