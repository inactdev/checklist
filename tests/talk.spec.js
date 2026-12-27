// Adding by talking, against the real sync service running locally. Claude is
// played by a stand-in that gives the answers set here, so these check what the
// app and the service do with an answer, not how well Claude understands speech.
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';
import { start } from './server.js';

// The stand-in service needs nothing from Cloudflare.
process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';

const API = 'https://api.anthropic.com/v1/messages';
const KEY = 'sk-ant-test-key';
const PASSWORD = 'a long setup password';
const config = fileURLToPath(new URL('../service/wrangler.jsonc', import.meta.url));

const answer = (result, stop_reason = 'end_turn') => ({
  json: {
    type: 'message',
    stop_reason,
    content: [
      { type: 'thinking', thinking: '', signature: 'x' },
      { type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) },
    ],
  },
});
const failure = (status, type, message, details) => ({ status, json: { type: 'error', error: { type, message, details } } });

const test = base.extend({
  // The Claude key the service was published with. '' is none.
  secret: [KEY, { option: true }],
  // What the service sent, and what the stand-in says back. The service's calls
  // to the outside come through this process's fetch.
  claude: async ({}, use) => {
    const claude = { asked: [], reply: answer({ list: null, items: ['Corn'] }) };
    const real = globalThis.fetch;
    let end;
    const ended = new Promise((resolve) => (end = resolve));
    globalThis.fetch = async (url, init) => {
      if (String(url) !== API) return real(url, init);
      claude.asked.push({ headers: Object.fromEntries(init.headers), body: await init.json() });
      const reply = await Promise.race([claude.reply, ended]);
      const type = reply?.json ? 'application/json' : 'text/html';
      return new Response(reply?.json ? JSON.stringify(reply.json) : reply?.body, {
        status: reply?.status ?? 200,
        headers: { 'content-type': type },
      });
    };
    await use(claude);
    end();
    globalThis.fetch = real;
  },
  // The app, told where a fresh sync service is, open and signed in.
  app: async ({ page, context, secret, claude }, use) => {
    const app = await start();
    const vars = { ORIGIN: new URL(app.url).origin };
    const secrets = { SETUP_PASSWORD: PASSWORD, ...(secret && { CLAUDE_API_KEY: secret }) };
    const service = createTestHarness({ workers: [{ configPath: config, vars, secrets }] });
    const address = (await service.listen()).url.origin;
    app.release.edit = (name, body) => (name === 'config.js' ? `export const SERVICE = '${address}';` : body);
    await context.credentials.install();
    await page.goto(`${app.url}#/settings`);
    await page.getByRole('button', { name: 'No, this is the first time' }).click();
    await page.getByLabel('Setup password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create passkey' }).click();
    await expect(page.locator('#sync-state')).toContainText('Synced at');
    await page.getByRole('link', { name: 'Lists' }).click();
    await expect(box(page)).toBeVisible();
    await use({
      url: app.url,
      // A request to the service, sent from outside the app.
      talk: (token, body, from = vars.ORIGIN) =>
        fetch(`${address}/talk`, {
          method: 'POST',
          headers: { origin: from, ...(token && { authorization: `Bearer ${token}` }) },
          body: JSON.stringify(body),
        }),
      // The same service, published again with other secrets.
      publish: (more) =>
        service.update({ workers: [{ configPath: config, vars, secrets: { ...secrets, ...more } }] }),
    });
    await service.close();
    await app.stop();
  },
});
// Lets the stand-in passkey work; the offline copy of the app is tested elsewhere.
test.use({ serviceWorkers: 'block' });

const COSTCO = 'At Costco, I need to make sure that I get corn, breakfast sausages, sauerkraut, chicken, nuts, and protein shakes.';
const AT_COSTCO = ['Corn', 'Breakfast sausages', 'Sauerkraut', 'Chicken', 'Nuts', 'Protein shakes'];
const TRIP = "For the trip I need socks, um, my phone charger, oh and don't let me forget the passport. Actually, skip the socks.";

const box = (page) => page.getByRole('textbox', { name: 'Say what to add' });
const show = (page) => page.getByRole('button', { name: 'Show items' });
const addThem = (page) => page.locator('#preview-add');
const target = (page) => page.getByRole('combobox', { name: 'List to add to' }).locator('option:checked');
const found = (page) => page.locator('#preview-items input');
const names = (page) => page.locator('#rows .name');
const message = (page) => page.locator('#talk-message');
const tick = (page, item) => page.getByRole('checkbox', { name: item });
const values = (locator) => locator.evaluateAll((inputs) => inputs.map((input) => input.value));
const lists = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('checklist') ?? '{"lists":[]}').lists);

// Puts lists on the "phone": { Packing: ['Socks', '✓Passport'] }.
async function have(page, wanted) {
  const data = Object.entries(wanted).map(([name, items], i) => ({
    id: `list${i}`,
    name,
    items: items.map((item) => ({ text: item.replace('✓', ''), done: item.startsWith('✓') })),
  }));
  await page.evaluate((all) => localStorage.setItem('checklist', JSON.stringify({ version: 1, lists: all })), data);
  await page.reload();
}

// Waits for the screen: what is typed before it shows is cleared.
async function open(page, name) {
  await page.getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

async function talk(page, said) {
  await box(page).fill(said);
  await show(page).click();
}

test('shows the list and items first, and adds them on Add', async ({ page, app, claude }) => {
  await have(page, { Packing: ['Secret item'] });
  claude.reply = answer({ list: 'Costco', items: AT_COSTCO });
  await talk(page, COSTCO);

  await expect(target(page)).toHaveText('New list: Costco');
  await expect.poll(() => values(found(page))).toEqual(AT_COSTCO);
  expect(await lists(page)).toHaveLength(1); // nothing added yet

  // Only the words and the list names go to Claude, never what is on the lists.
  const [{ headers, body }] = claude.asked;
  expect(headers.authorization).toBe(`Bearer ${KEY}`);
  expect(headers['anthropic-version']).toBe('2026-10-21');
  expect(body.model).toBe('claude-haiku-5-5');
  expect(body.messages).toEqual([{ role: 'user', content: JSON.stringify({ lists: ['Packing'], said: COSTCO }) }]);
  expect(JSON.stringify(body)).not.toContain('Secret item');

  await addThem(page).click();
  await expect(page.getByRole('heading', { name: 'Costco' })).toBeVisible();
  await expect(names(page)).toHaveText(AT_COSTCO);
  await page.reload();
  await expect(names(page)).toHaveText(AT_COSTCO);
  await expect(box(page)).toHaveValue('');
});

test('does not add an item twice, and unticks one that was ticked', async ({ page, app, claude }) => {
  await have(page, { Trip: ['✓Passport', 'Toothbrush', '✓Map'] });
  await open(page, 'Trip');
  claude.reply = answer({ list: null, items: ['Phone charger', 'passport ', 'Toothbrush', 'Phone charger'] });
  await talk(page, TRIP);
  await expect(target(page)).toHaveText('Trip'); // no list named: the open one
  await addThem(page).click();
  await page.reload();
  await expect(names(page)).toHaveText(['Passport', 'Toothbrush', 'Map', 'Phone charger']);
  await expect(tick(page, 'Passport')).not.toBeChecked();
  await expect(tick(page, 'Map')).toBeChecked(); // not spoken of, so left as it was
});

test('adds to a list named from somewhere else', async ({ page, app, claude }) => {
  await have(page, { Trip: [], Costco: ['Eggs'] });
  await open(page, 'Trip');
  claude.reply = answer({ list: 'costco', items: ['Corn'] });
  await talk(page, 'corn at costco');
  await expect(target(page)).toHaveText('Costco');
  await addThem(page).click();
  await expect(page.getByRole('heading', { name: 'Costco' })).toBeVisible();
  await expect(names(page)).toHaveText(['Eggs', 'Corn']);
  expect((await lists(page)).map((list) => list.name)).toEqual(['Trip', 'Costco']);
});

test('asks which list when none is named or open', async ({ page, app, claude }) => {
  await have(page, { Trip: [], Costco: [] });
  await talk(page, 'corn');
  await expect(target(page)).toHaveText('Choose a list…');
  await expect(addThem(page)).toBeDisabled();
  await page.getByRole('combobox').selectOption({ label: 'Costco' });
  await addThem(page).click();
  await expect(page.getByRole('heading', { name: 'Costco' })).toBeVisible();
  await expect(names(page)).toHaveText(['Corn']);
});

test('with no lists and none named, asks for a name', async ({ page, app, claude }) => {
  await talk(page, 'corn');
  await expect(addThem(page)).toBeDisabled();
  await page.getByRole('textbox', { name: 'Name of the new list' }).fill('Food');
  await expect(target(page)).toHaveText('New list: Food');
  await addThem(page).click();
  await expect(page.getByRole('heading', { name: 'Food' })).toBeVisible();
  await expect(names(page)).toHaveText(['Corn']);
});

test('what was found can be corrected before it is added', async ({ page, app, claude }) => {
  await have(page, { Groceries: ['Bread'] });
  claude.reply = answer({ list: 'Cosco', items: ['Corm', 'Um', 'Nuts'] });
  await talk(page, 'corn um nuts');
  await page.getByRole('textbox', { name: 'Item 1' }).fill('Corn');
  await page.getByRole('button', { name: 'Leave out Um' }).click();
  await expect.poll(() => values(found(page))).toEqual(['Corn', 'Nuts']);
  // A new name that matches a list already there goes into that list.
  await page.getByRole('textbox', { name: 'Name of the new list' }).fill('groceries');
  await addThem(page).click();
  await expect(names(page)).toHaveText(['Bread', 'Corn', 'Nuts']);
  expect(await lists(page)).toHaveLength(1);
});

test('the list it picked can be changed', async ({ page, app, claude }) => {
  await have(page, { Trip: [], Costco: [] });
  claude.reply = answer({ list: 'Trip', items: ['Corn'] });
  await talk(page, 'corn');
  await page.getByRole('combobox').selectOption({ label: 'Costco' });
  await addThem(page).click();
  await expect(page.getByRole('heading', { name: 'Costco' })).toBeVisible();
  await expect(names(page)).toHaveText(['Corn']);
});

test('Cancel adds nothing and keeps the words', async ({ page, app, claude }) => {
  await talk(page, 'corn');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(box(page)).toHaveValue('corn');
  await expect(page.locator('#preview')).toBeHidden();
  expect(await lists(page)).toEqual([]);
});

test('with no internet, says so and keeps the words', async ({ page, app, context, claude }) => {
  await context.setOffline(true);
  await talk(page, 'corn');
  await expect(message(page)).toHaveText('There’s no internet, and talking needs it. What you said is still here.');
  await expect(box(page)).toHaveValue('corn');
  expect(claude.asked).toHaveLength(0);
});

test('says what went wrong in plain words, adds nothing and keeps the words', async ({ page, app, claude }) => {
  await have(page, { Trip: ['Map'] });
  const unclear = 'Claude’s answer didn’t make sense. Try again.';
  const cases = [
    [
      failure(401, 'authentication_error', 'invalid x-api-key'),
      'Claude didn’t accept the key. Check the CLAUDE_API_KEY secret in GitHub, then publish again.',
    ],
    [failure(402, 'billing_error', 'Payment problem'), 'Your Claude balance is used up. Add credit in the Claude Console.'],
    [failure(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.'), 'Your Claude balance is used up. Add credit in the Claude Console.'],
    [failure(400, 'invalid_request_error', 'You have reached your specified API usage limits.'), 'You’ve reached your Claude spending limit.'],
    [failure(429, 'rate_limit_error', 'Cap', { error_code: 'enforced_spend_limit_reached' }), 'You’ve reached your Claude spending limit.'],
    [failure(429, 'rate_limit_error', 'Slow down'), 'Claude is busy. Wait a minute and try again.'],
    [failure(529, 'overloaded_error', 'Overloaded'), 'Claude is having trouble right now. Try again in a minute.'],
    [failure(404, 'not_found_error', 'model: gone'), 'Claude couldn’t do that: model: gone'],
    [{ status: 200, body: '<html>Sign in to the Wi-Fi</html>' }, unclear],
    [answer('Sure! Here are your items.'), unclear],
    [answer({ items: ['Corn'] }), unclear],
    [answer({ list: null, items: [1] }), unclear],
    [answer({ list: null, items: ['Corn'] }, 'max_tokens'), unclear],
    [answer({ list: null, items: ['Corn'] }, 'refusal'), unclear],
    [answer({ list: 'Trip', items: [' '] }), 'Didn’t find anything to add in that. Try saying it another way.'],
  ];
  for (const [reply, words] of cases) {
    claude.reply = reply;
    await talk(page, 'corn');
    await expect(message(page)).toHaveText(`${words} What you said is still here.`);
    await expect(show(page)).toBeEnabled();
    await expect(box(page)).toHaveValue('corn');
    await expect(found(page)).toHaveCount(0);
  }
  expect(claude.asked).toHaveLength(cases.length);
  expect((await lists(page))[0].items.map(({ text, done }) => [text, done])).toEqual([['Map', false]]);
});

test('gives up on a slow answer and keeps the words', async ({ page, app, claude }) => {
  await page.clock.install();
  await have(page, { Trip: [] });
  claude.reply = new Promise(() => {});
  await talk(page, 'corn');
  await expect(page.getByRole('button', { name: 'Working…' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Edit' })).toBeHidden(); // the list can't be deleted meanwhile
  await page.clock.fastForward(31_000);
  await expect(message(page)).toHaveText('Claude took too long. Try again. What you said is still here.');
  await expect(box(page)).toHaveValue('corn');
});

test('drops an answer that arrives after leaving the screen', async ({ page, app, claude }) => {
  await have(page, { Trip: [], Costco: [] });
  await open(page, 'Trip');
  let reply;
  claude.reply = new Promise((resolve) => (reply = resolve));
  await talk(page, 'corn');
  await expect.poll(() => claude.asked.length).toBe(1);
  await page.getByRole('link', { name: 'Lists' }).click();
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
  await expect(message(page)).toHaveText(''); // giving up is not a problem to report
  await open(page, 'Costco');
  await expect(show(page)).toBeEnabled();
  reply(answer({ list: null, items: ['Corn'] }));
  await page.waitForTimeout(500);
  await expect(found(page)).toHaveCount(0);
  await expect(message(page)).toHaveText('');
});

test('the key stays in the service, and never reaches the device', async ({ page, app, claude }) => {
  const received = [];
  page.on('response', (response) => received.push(response.text().catch(() => '')));
  await have(page, { Trip: [] });
  await open(page, 'Trip');
  await talk(page, 'corn');
  await addThem(page).click();
  await expect(names(page)).toHaveText(['Corn']);
  claude.reply = failure(401, 'authentication_error', 'invalid x-api-key');
  await page.goto(app.url);
  await talk(page, 'corn');
  await expect(message(page)).toContainText('Claude didn’t accept the key.');
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.locator('#key, #key-state, #key-remove')).toHaveCount(0);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save a backup file' }).click();
  const backup = await readFile(await (await download).path(), 'utf8');
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  for (const text of [...(await Promise.all(received)), backup, stored, await page.content()]) {
    expect(text).not.toContain(KEY);
  }
});

test('a key an older version saved on the device is removed', async ({ page, app }) => {
  await page.evaluate((key) => localStorage.setItem('checklist-claude-key', key), KEY);
  await page.reload();
  await expect(box(page)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('checklist-claude-key'))).toBeNull();
});

test('nobody who is not signed in can use the key', async ({ page, app, claude }) => {
  const body = { said: 'corn', lists: [] };
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('checklist-sync')).token);
  expect((await app.talk(null, body)).status).toBe(401);
  expect((await app.talk('made-up', body)).status).toBe(401);
  expect((await app.talk(token, body, 'https://example.com')).status).toBe(403);
  expect(claude.asked).toHaveLength(0);
  expect((await app.talk(token, body)).status).toBe(200);
  expect((await app.talk(token, { said: 'x'.repeat(2001), lists: [] })).status).toBe(400);
  expect((await app.talk(token, { said: 'corn', lists: [1] })).status).toBe(400);

  // Signing out ends it, for the app and for the old sign-in.
  await page.getByRole('link', { name: 'Settings' }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Sign out of sync' }).click();
  // Asked with nothing to say, so that no try reaches Claude.
  await expect.poll(async () => (await app.talk(token, {})).status).toBe(401);
  await page.getByRole('link', { name: 'Lists' }).click();
  await talk(page, 'corn');
  await expect(message(page)).toHaveText(
    'Talking needs you to be signed in. Sign in under Settings. What you said is still here.',
  );
  expect(claude.asked).toHaveLength(1);
});

test('a device signed out by a new setup password is told so', async ({ page, app, claude }) => {
  await app.publish({ SETUP_PASSWORD: 'another long password' });
  await talk(page, 'corn');
  await expect(message(page)).toHaveText('Signed out. Sign in again. What you said is still here.');
  await expect(page.locator('#sync-note')).toContainText('Signed out of sync.');
  await expect(box(page)).toHaveValue('corn');
  expect(claude.asked).toHaveLength(0);
});

test.describe('published before the Claude key was added', () => {
  test.use({ secret: '' });

  test('syncs as before, and says what to do to talk', async ({ page, app, claude }) => {
    await have(page, { Trip: [] });
    await talk(page, 'corn');
    await expect(message(page)).toHaveText(
      'Talking isn’t set up yet: your sync service has no Claude key. Add the CLAUDE_API_KEY secret in GitHub, ' +
        'then publish again. What you said is still here.',
    );
    await expect(box(page)).toHaveValue('corn');
    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(page.locator('#sync-state')).toContainText('Synced at');
    expect(claude.asked).toHaveLength(0);

    // Publishing again with the key is all it takes.
    await app.publish({ CLAUDE_API_KEY: KEY });
    await page.getByRole('link', { name: 'Lists' }).click();
    await talk(page, 'corn');
    await expect(found(page)).toHaveCount(1);
  });
});

test.describe('with a shortened key in GitHub', () => {
  test.use({ secret: 'sk-ant-api03-AbC…' });

  test('says the secret is not a whole key', async ({ page, app, claude }) => {
    await talk(page, 'corn');
    await expect(message(page)).toContainText('isn’t a whole Claude key');
    expect(claude.asked).toHaveLength(0);
  });
});

test('a typed item is added exactly as typed, with no key or Claude', async ({ page, app, claude }) => {
  await have(page, { Dinner: [] });
  await open(page, 'Dinner');
  await page.locator('#add-input').fill('Bread and butter, sliced');
  await page.getByRole('button', { name: 'Add' }).click();
  await expect(names(page)).toHaveText(['Bread and butter, sliced']);
  expect(claude.asked).toHaveLength(0);
});
