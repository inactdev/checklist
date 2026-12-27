// Adding by talking, against the real sync service running locally. Claude is
// played by a stand-in that gives the answers set here, so these check what the
// app and the service do with an answer, not how well Claude understands speech.
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createTestHarness } from 'wrangler';
import { start } from './server.js';
import { workers } from './service.js';

// The stand-in service needs nothing from Cloudflare.
process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';

const API = 'https://api.anthropic.com/v1/messages';
const SPEECH = 'https://workers-ai.test/run';
const KEY = 'sk-ant-test-key';
const PASSWORD = 'a long setup password';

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
    // `words` and `recordings` are the same for the speech model.
    const claude = { asked: [], reply: answer({ list: null, items: ['Corn'] }), recordings: [], words: { text: '' } };
    const real = globalThis.fetch;
    let end;
    const ended = new Promise((resolve) => (end = resolve));
    globalThis.fetch = async (url, init) => {
      if (String(url) === SPEECH) {
        claude.recordings.push(await new Response(init.body).json());
        return Response.json(await claude.words);
      }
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
    const service = createTestHarness({ workers: workers(vars, secrets) });
    const address = (await service.listen()).url.origin;
    app.release.edit = (name, body) => (name === 'config.js' ? `export const SERVICE = '${address}';` : body);
    await context.credentials.install();
    await page.addInitScript(standIn); // for the microphone
    await page.goto(`${app.url}#/settings`);
    await page.getByRole('button', { name: 'No, this is the first time' }).click();
    await page.getByLabel('Setup password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create passkey' }).click();
    await expect(page.locator('#sync-state')).toContainText('Synced at');
    await page.getByRole('link', { name: 'Lists' }).click();
    await expect(button(page)).toBeVisible();
    await use({
      url: app.url,
      // A request to the service, sent from outside the app.
      talk: (token, body, from = vars.ORIGIN) =>
        fetch(`${address}/talk`, {
          method: 'POST',
          headers: { origin: from, ...(token && { authorization: `Bearer ${token}` }) },
          body: JSON.stringify(body),
        }),
      hear: (token, body, from = vars.ORIGIN) =>
        fetch(`${address}/hear`, {
          method: 'POST',
          headers: { origin: from, ...(token && { authorization: `Bearer ${token}` }) },
          body: JSON.stringify(body),
        }),
      // The same service, published again with other secrets.
      publish: (more) => service.update({ workers: workers(vars, { ...secrets, ...more }) }),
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

const again = (page) => page.getByRole('button', { name: 'Try again' });
const failed = (page) => page.locator('#talk-said'); // the words kept to try again
const question = (page) => page.locator('#preview-title');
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

// The stand-in speech model hears `said`.
async function talk(page, claude, said) {
  claude.words = { text: said };
  await speak(page);
}

test('shows the list and items first, and adds them on Add', async ({ page, app, claude }) => {
  await have(page, { Packing: ['Secret item'] });
  claude.reply = answer({ list: 'Costco', items: AT_COSTCO });
  await talk(page, claude, COSTCO);

  await expect(target(page)).toHaveText('New list: Costco');
  await expect(question(page)).toHaveText('Add to a new list, Costco?');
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
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
  await expect(message(page)).toHaveText('Added 6 items to Costco.');
  await open(page, 'Costco');
  await expect(message(page)).toHaveText('');
  await expect(names(page)).toHaveText(AT_COSTCO);
  await page.reload();
  await expect(names(page)).toHaveText(AT_COSTCO);
});

test('does not add an item twice, and unticks one that was ticked', async ({ page, app, claude }) => {
  await have(page, { Trip: ['✓Passport', 'Toothbrush', '✓Map'] });
  await open(page, 'Trip');
  claude.reply = answer({ list: null, items: ['Phone charger', 'passport ', 'Toothbrush', 'Phone charger'] });
  await talk(page, claude, TRIP);
  await expect(target(page)).toHaveText('Trip'); // no list named: the open one
  await addThem(page).click();
  await page.reload();
  await expect(names(page)).toHaveText(['Passport', 'Toothbrush', 'Map', 'Phone charger']);
  await expect(tick(page, 'Passport')).not.toBeChecked();
  await expect(tick(page, 'Map')).toBeChecked(); // not spoken of, so left as it was
});

test('adds to another list from inside one, and stays where it was', async ({ page, app, claude }) => {
  const items = Array.from({ length: 30 }, (_, i) => `Item ${i + 1}`);
  await have(page, { Costco: items, Packing: ['Socks'] });
  await open(page, 'Costco');
  const scrolled = () => page.locator('main').evaluate((main) => main.scrollTop);
  await page.locator('main').evaluate((main) => (main.scrollTop = 300));
  claude.reply = answer({ list: 'packing', items: ['Toothbrush'] });
  await talk(page, claude, 'Oh, I just remembered, put the toothbrush in the packing list.');
  await expect(question(page)).toHaveText('Add to Packing?');
  await expect(target(page)).toHaveText('Packing');
  await addThem(page).click();

  await expect(message(page)).toHaveText('Added Toothbrush to Packing.');
  await expect(page.getByRole('heading', { name: 'Costco' })).toBeVisible();
  await expect(names(page)).toHaveText(items);
  expect(await scrolled()).toBe(300);
  await page.getByRole('link', { name: 'Lists' }).click();
  await open(page, 'Packing');
  await expect(names(page)).toHaveText(['Socks', 'Toothbrush']);
});

test('asks which list when none is named or open', async ({ page, app, claude }) => {
  await have(page, { Trip: [], Costco: [] });
  await talk(page, claude, 'corn');
  await expect(target(page)).toHaveText('Choose a list…');
  await expect(question(page)).toHaveText('Add these?');
  await expect(addThem(page)).toBeDisabled();
  await page.getByRole('combobox').selectOption({ label: 'Costco' });
  await expect(question(page)).toHaveText('Add to Costco?');
  await addThem(page).click();
  await expect(message(page)).toHaveText('Added Corn to Costco.');
  await open(page, 'Costco');
  await expect(names(page)).toHaveText(['Corn']);
});

test('with no lists and none named, asks for a name', async ({ page, app, claude }) => {
  await talk(page, claude, 'corn');
  await expect(addThem(page)).toBeDisabled();
  await page.getByRole('textbox', { name: 'Name of the new list' }).fill('Food');
  await expect(target(page)).toHaveText('New list: Food');
  await addThem(page).click();
  await open(page, 'Food');
  await expect(names(page)).toHaveText(['Corn']);
});

test('what was found can be corrected before it is added', async ({ page, app, claude }) => {
  await have(page, { Groceries: ['Bread'] });
  claude.reply = answer({ list: 'Cosco', items: ['Corm', 'Um', 'Nuts'] });
  await talk(page, claude, 'corn um nuts');
  await page.getByRole('textbox', { name: 'Item 1' }).fill('Corn');
  await page.getByRole('button', { name: 'Leave out Um' }).click();
  await expect.poll(() => values(found(page))).toEqual(['Corn', 'Nuts']);
  // A new name that matches a list already there goes into that list.
  await page.getByRole('textbox', { name: 'Name of the new list' }).fill('groceries');
  await addThem(page).click();
  await expect(message(page)).toHaveText('Added Corn and Nuts to Groceries.');
  await open(page, 'Groceries');
  await expect(names(page)).toHaveText(['Bread', 'Corn', 'Nuts']);
  expect(await lists(page)).toHaveLength(1);
});

test('the list it picked can be changed', async ({ page, app, claude }) => {
  await have(page, { Trip: [], Costco: [] });
  claude.reply = answer({ list: 'Trip', items: ['Corn'] });
  await talk(page, claude, 'corn');
  await page.getByRole('combobox').selectOption({ label: 'Costco' });
  await addThem(page).click();
  await open(page, 'Costco');
  await expect(names(page)).toHaveText(['Corn']);
});

test('Cancel adds nothing', async ({ page, app, claude }) => {
  await talk(page, claude, 'corn');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#preview')).toBeHidden();
  await expect(button(page)).toBeVisible();
  expect(await lists(page)).toEqual([]);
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
    await talk(page, claude, 'corn');
    await expect(message(page)).toHaveText(words);
    await expect(failed(page)).toHaveText('You said: “corn”');
    await expect(button(page)).toBeEnabled();
    await expect(again(page)).toBeVisible();
    await expect(found(page)).toHaveCount(0);
  }
  expect(claude.asked).toHaveLength(cases.length);
  expect((await lists(page))[0].items.map(({ text, done }) => [text, done])).toEqual([['Map', false]]);
});

test('gives up on a slow answer and keeps the words', async ({ page, app, claude }) => {
  await page.clock.install();
  await have(page, { Trip: [] });
  claude.reply = new Promise(() => {});
  await talk(page, claude, 'corn');
  await expect.poll(() => claude.asked.length).toBe(1); // the words are back; now it is Claude's turn
  await expect(page.getByRole('button', { name: 'Working…' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Edit' })).toBeHidden(); // the list can't be deleted meanwhile
  await page.clock.fastForward(31_000);
  await expect(message(page)).toHaveText('Claude took too long. Try again.');
  await expect(failed(page)).toHaveText('You said: “corn”');
});

test('drops an answer that arrives after leaving the screen', async ({ page, app, claude }) => {
  await have(page, { Trip: [], Costco: [] });
  await open(page, 'Trip');
  let reply;
  claude.reply = new Promise((resolve) => (reply = resolve));
  await talk(page, claude, 'corn');
  await expect.poll(() => claude.asked.length).toBe(1);
  await page.getByRole('link', { name: 'Lists' }).click();
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
  await expect(message(page)).toHaveText(''); // giving up is not a problem to report
  await open(page, 'Costco');
  await expect(button(page)).toBeEnabled();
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
  await talk(page, claude, 'corn');
  await addThem(page).click();
  await expect(names(page)).toHaveText(['Corn']);
  claude.reply = failure(401, 'authentication_error', 'invalid x-api-key');
  await page.goto(app.url);
  await talk(page, claude, 'corn');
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
  await expect(button(page)).toBeVisible();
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
  await button(page).click();
  await expect(message(page)).toHaveText('Talking needs you to be signed in. Sign in under Settings.');
  expect(await microphone(page)).toEqual([0, 0]);
  expect(claude.asked).toHaveLength(1);
});

test('a device signed out by a new setup password is told so', async ({ page, app, claude }) => {
  await app.publish({ SETUP_PASSWORD: 'another long password' });
  await talk(page, claude, 'corn');
  await expect(message(page)).toHaveText('Signed out. Sign in again.');
  await expect(page.locator('#sync-note')).toContainText('Signed out of sync.');
  expect(claude.recordings).toHaveLength(0);
  expect(claude.asked).toHaveLength(0);
});

test.describe('published before the Claude key was added', () => {
  test.use({ secret: '' });

  test('syncs as before, and says what to do to talk', async ({ page, app, claude }) => {
    await have(page, { Trip: [] });
    await talk(page, claude, 'corn');
    await expect(message(page)).toHaveText(
      'Talking isn’t set up yet: your sync service has no Claude key. Add the CLAUDE_API_KEY secret in GitHub, ' +
        'then publish again.',
    );
    await expect(failed(page)).toHaveText('You said: “corn”');
    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(page.locator('#sync-state')).toContainText('Synced at');
    expect(claude.asked).toHaveLength(0);

    // Publishing again with the key is all it takes.
    await app.publish({ CLAUDE_API_KEY: KEY });
    await page.getByRole('link', { name: 'Lists' }).click();
    await talk(page, claude, 'corn');
    await expect(found(page)).toHaveCount(1);
  });
});

test.describe('with a shortened key in GitHub', () => {
  test.use({ secret: 'sk-ant-api03-AbC…' });

  test('says the secret is not a whole key', async ({ page, app, claude }) => {
    await talk(page, claude, 'corn');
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

// The Talk button. The test browsers have no microphone, so a stand-in plays it,
// and the speech model is played as Claude is: these check what the app and the
// service do with a recording and its words, not whether an iPhone records or
// how well Whisper hears.

// window.phone says how many times the microphone was asked for and whether it
// is on. Set `answer` to make the next request wait, or to refuse it.
function standIn() {
  const phone = (window.phone = { asked: 0, on: 0, answer: null });
  Object.defineProperty(navigator, 'mediaDevices', {
    value: {
      async getUserMedia() {
        phone.asked++;
        await phone.answer;
        phone.on++;
        return { getTracks: () => [{ stop: () => phone.on-- }] };
      },
    },
  });
  window.MediaRecorder = class {
    mimeType = 'audio/mp4';
    state = 'inactive';
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      setTimeout(() => {
        this.ondataavailable({ data: new Blob(['what was said']) });
        this.onstop();
      });
    }
  };
}

const button = (page) => page.locator('#talk-button');
const heard = (page) => page.locator('#preview-said');
const microphone = (page) => page.evaluate(() => [window.phone.asked, window.phone.on]);

// Tap, say it, tap again.
async function speak(page) {
  await button(page).click();
  await expect(button(page)).toHaveText('Listening… tap when done');
  await button(page).click();
}

test('Talk: tap, speak, tap again, and the items show by themselves', async ({ page, app, claude }) => {
  await have(page, { Packing: ['Secret item'] });
  claude.words = { text: ' At Costco, I need corn and nuts.' };
  claude.reply = answer({ list: 'Costco', items: ['Corn', 'Nuts'] });

  await button(page).click();
  await expect(button(page)).toHaveText('Listening… tap when done');
  await expect(message(page)).toHaveText('Your words show when you finish.');
  await expect(page.getByRole('button', { name: 'Edit' })).toBeHidden();
  expect(await microphone(page)).toEqual([1, 1]);
  expect(claude.recordings).toHaveLength(0); // nothing is sent while talking
  await button(page).click();

  await expect.poll(() => values(found(page))).toEqual(['Corn', 'Nuts']);
  await expect(target(page)).toHaveText('New list: Costco');
  await expect(heard(page)).toHaveText('“At Costco, I need corn and nuts.”');
  expect(await microphone(page)).toEqual([1, 0]); // the microphone is off again
  expect(claude.recordings).toEqual([
    {
      model: '@cf/openai/whisper-large-v3-turbo',
      input: { audio: Buffer.from('what was said').toString('base64'), language: 'en', vad_filter: true },
    },
  ]);
  expect(claude.asked[0].body.messages[0].content).toBe(
    JSON.stringify({ lists: ['Packing'], said: 'At Costco, I need corn and nuts.' }),
  );
  expect(await lists(page)).toHaveLength(1); // nothing added yet

  await addThem(page).click();
  await expect(message(page)).toHaveText('Added Corn and Nuts to Costco.');
  await expect(button(page)).toHaveText('Talk');
  await open(page, 'Costco');
  await expect(names(page)).toHaveText(['Corn', 'Nuts']);
});

test('Talk: the list stays in view while talking and while checking', async ({ page, app, claude }) => {
  const items = Array.from({ length: 20 }, (_, i) => `Item ${i + 1}`);
  await have(page, { Costco: items });
  await open(page, 'Costco');
  claude.words = { text: 'corn, nuts and more' };
  claude.reply = answer({ list: null, items: ['Corn', 'Nuts', 'Eggs', 'Milk', 'Soap', 'Foil', 'Rice', 'Salt'] });
  const first = page.locator('#rows li').first();

  await expect(button(page)).toBeInViewport({ ratio: 0.98 });
  await button(page).click();
  await expect(button(page)).toHaveText('Listening… tap when done');
  await expect(first).toBeInViewport({ ratio: 0.98 });
  await button(page).click();

  await expect(found(page)).toHaveCount(8);
  await expect(first).toBeInViewport({ ratio: 0.98 });
  await expect(addThem(page)).toBeInViewport({ ratio: 0.98 });
  // More items than fit scroll among themselves, down to the last one.
  await found(page).last().scrollIntoViewIfNeeded();
  await expect(found(page).last()).toBeInViewport({ ratio: 0.98 });
  await expect(addThem(page)).toBeInViewport({ ratio: 0.98 });

  await addThem(page).click();
  // Down to where the new items are.
  await expect(names(page).last()).toHaveText('Salt');
  await expect(names(page).last()).toBeInViewport({ ratio: 0.98 });
});

test('Talk: stops by itself after a minute', async ({ page, app, claude }) => {
  await page.clock.install();
  await page.reload();
  claude.words = { text: 'corn' };
  await button(page).click();
  await expect(button(page)).toHaveText('Listening… tap when done');
  await page.clock.fastForward(59_000);
  await expect(button(page)).toHaveText('Listening… tap when done');
  await page.clock.fastForward(2_000);
  await expect.poll(() => values(found(page))).toEqual(['Corn']);
});

test('Talk: says what went wrong with the recording, and can be tried again', async ({ page, app, claude }) => {
  await have(page, { Trip: [] });
  const cases = [
    [{ error: '3036: You have used up your daily free allocation of 10,000 neurons.' }, 'Today’s free talking time is used up. You can still type.'],
    [{ error: '3040: Capacity temporarily exceeded' }, 'Your sync service couldn’t turn that into words. Try again.'],
    [{ text: ' ' }, 'Didn’t hear any words. Tap Talk and try again.'],
  ];
  for (const [words, said] of cases) {
    claude.words = words;
    await speak(page);
    await expect(message(page)).toHaveText(said);
    await expect(button(page)).toHaveText('Talk');
    await expect(button(page)).toBeEnabled();
  }
  expect(claude.asked).toHaveLength(0);
  expect(await microphone(page)).toEqual([3, 0]);
});

test('Talk: keeps the words when Claude fails, to try again without talking', async ({ page, app, context, claude }) => {
  await expect(again(page)).toBeHidden();
  claude.reply = failure(529, 'overloaded_error', 'Overloaded');
  await talk(page, claude, 'corn at Costco');
  await expect(message(page)).toHaveText('Claude is having trouble right now. Try again in a minute.');
  await expect(failed(page)).toHaveText('You said: “corn at Costco”');

  await context.setOffline(true);
  await again(page).click();
  await expect(message(page)).toHaveText('There’s no internet, and talking needs it.');
  await expect(failed(page)).toHaveText('You said: “corn at Costco”');
  await context.setOffline(false);
  claude.reply = answer({ list: 'Costco', items: ['Corn'] });
  await again(page).click();
  await expect.poll(() => values(found(page))).toEqual(['Corn']);
  await expect(heard(page)).toHaveText('“corn at Costco”');
  await expect(again(page)).toBeHidden();
  expect(claude.recordings).toHaveLength(1);
});

test('Talk: a long sentence that could not be sorted leaves the list and both buttons in view', async ({ page, app, claude }) => {
  await have(page, { Trip: Array.from({ length: 20 }, (_, i) => `Item ${i + 1}`) });
  await open(page, 'Trip');
  claude.reply = failure(529, 'overloaded_error', 'Overloaded');
  await talk(page, claude, COSTCO.repeat(7)); // about a minute of talking
  await expect(again(page)).toBeInViewport({ ratio: 0.98 });
  expect((await failed(page).boundingBox()).height).toBeLessThan(50); // two lines
  await expect(button(page)).toBeInViewport({ ratio: 0.98 });
  await expect(page.locator('#add button')).toBeInViewport({ ratio: 0.98 });
  await expect(page.locator('#rows li').nth(2)).toBeInViewport({ ratio: 0.98 });

  // Typing the item instead puts the whole failure away.
  await page.locator('#add-input').fill('Corn');
  await page.locator('#add-input').press('Enter');
  await expect(names(page).last()).toHaveText('Corn');
  await expect(message(page)).toHaveText('');
  await expect(failed(page)).toBeHidden();
  await expect(again(page)).toBeHidden();
});

test('Talk: Add stays in view for a new list with the keyboard up', async ({ page, app, claude }) => {
  claude.reply = answer({ list: 'Costco', items: ['Corn', 'Nuts'] });
  await talk(page, claude, COSTCO);
  await expect(heard(page)).toBeVisible();
  await page.getByRole('textbox', { name: 'Name of the new list' }).focus();
  // The test browsers have no keyboard: this reports what an iPhone does with one up.
  for (const height of [460, 420]) {
    await page.evaluate((value) => {
      Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => value });
      visualViewport.dispatchEvent(new Event('resize'));
    }, height);
    await expect(addThem(page)).toBeInViewport({ ratio: 0.98 });
    const { y, height: tall } = await addThem(page).boundingBox();
    expect(y + tall).toBeLessThanOrEqual(height);
  }
});

test('Talk: says why the microphone did not start', async ({ page, app }) => {
  await page.evaluate(() => {
    window.phone.answer = Promise.reject(new DOMException('no', 'NotAllowedError'));
    window.phone.answer.catch(() => {});
  });
  await button(page).click();
  await expect(message(page)).toContainText('The microphone wasn’t allowed (NotAllowedError).');
  await expect(message(page)).toContainText('tap Talk and tap Allow');
  await page.evaluate(() => (window.phone.answer = null));
  await button(page).click();
  await expect(button(page)).toHaveText('Listening… tap when done');
  await expect(message(page)).toHaveText('Your words show when you finish.');
});

test('Talk: leaving the screen turns the microphone off and sends nothing', async ({ page, app, claude }) => {
  await have(page, { Trip: [] });
  await open(page, 'Trip');
  await button(page).click();
  await expect(button(page)).toHaveText('Listening… tap when done');
  await page.getByRole('link', { name: 'Lists' }).click();
  await expect(button(page)).toHaveText('Talk');
  await expect.poll(() => microphone(page)).toEqual([1, 0]);
  await expect(message(page)).toHaveText('');

  // The same while the phone is still asking to use the microphone.
  await page.evaluate(() => {
    window.phone.answer = new Promise((resolve) => (window.allow = resolve));
  });
  await button(page).click();
  await expect(button(page)).toHaveText('Waiting for the microphone…');
  await expect(button(page)).toBeDisabled();
  await open(page, 'Trip');
  await page.evaluate(() => window.allow());
  await expect.poll(() => microphone(page)).toEqual([2, 0]);
  await expect(button(page)).toHaveText('Talk');
  await page.waitForTimeout(500);
  expect(claude.recordings).toHaveLength(0);
});

// What happens when the app is put away, or brought back.
const putAway = (page, state = 'hidden') =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

test('Talk: putting the app away turns the microphone off and sends nothing', async ({ page, app, claude }) => {
  const left = 'Talking stopped when you left the app. Tap Talk to say it again.';
  await button(page).click();
  await expect(button(page)).toHaveText('Listening… tap when done');
  await putAway(page);
  await expect.poll(() => microphone(page)).toEqual([1, 0]);
  await expect(button(page)).toHaveText('Talk');
  await expect(message(page)).toHaveText(left);

  // The same when the microphone arrives after the app was put away.
  await putAway(page, 'visible');
  await page.evaluate(() => {
    window.phone.answer = new Promise((resolve) => (window.allow = resolve));
  });
  await button(page).click();
  await putAway(page);
  await page.evaluate(() => window.allow());
  await expect.poll(() => microphone(page)).toEqual([2, 0]);
  await expect(button(page)).toHaveText('Talk');
  await expect(message(page)).toHaveText(left);
  await page.waitForTimeout(500);
  expect(claude.recordings).toHaveLength(0);
});

test('Talk: stretches across, above New list and New item, and stays with the keyboard up', async ({ page, app, claude }) => {
  const box = (selector) => page.locator(selector).boundingBox();
  const above = async () => {
    const [talkButton, form] = [await box('#talk-button'), await box('#add')];
    expect(Math.round(talkButton.width)).toBe(page.viewportSize().width - 32); // the margins only
    expect(talkButton.height).toBeCloseTo(form.height - 16, 0); // as tall as the box under it
    expect(talkButton.y + talkButton.height).toBeLessThanOrEqual(form.y + 1);
  };
  await above(); // the first screen, over New list
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(button(page)).toHaveCSS('background-color', 'rgb(10, 102, 214)'); // the blue white text shows on
  await page.emulateMedia({ colorScheme: 'light' });
  await have(page, { Trip: Array.from({ length: 30 }, (_, i) => `Item ${i + 1}`) });
  await open(page, 'Trip');
  await above();

  // The test browsers have no keyboard: this reports what an iPhone does with one up.
  await page.locator('#add-input').focus();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => 420 });
    visualViewport.dispatchEvent(new Event('resize'));
  });
  await expect(button(page)).toBeInViewport({ ratio: 0.98 });
  await above();
  for (const row of [page.locator('#rows li').nth(-2), page.locator('#rows li').nth(-1)]) {
    await expect(row).toBeInViewport({ ratio: 0.98 });
    const { y, height } = await row.boundingBox();
    expect(y + height).toBeLessThanOrEqual((await box('#talk-bar')).y + 1);
  }
});

test('Talk: does not ask for the microphone when talking cannot work', async ({ page, app, context }) => {
  await context.setOffline(true);
  await button(page).click();
  await expect(message(page)).toHaveText('There’s no internet, and talking needs it.');
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Settings' }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Sign out of sync' }).click();
  await expect(button(page)).toBeHidden(); // nothing to add to in Settings
  await page.getByRole('link', { name: 'Lists' }).click();
  await button(page).click();
  await expect(message(page)).toHaveText('Talking needs you to be signed in. Sign in under Settings.');
  expect(await microphone(page)).toEqual([0, 0]);
});

test('Talk: only a signed-in device can have a recording turned into words', async ({ page, app, claude }) => {
  claude.words = { text: 'corn' };
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('checklist-sync')).token);
  const recording = { audio: 'c2FpZA==' };
  expect((await app.hear(null, recording)).status).toBe(401);
  expect((await app.hear('made-up', recording)).status).toBe(401);
  expect((await app.hear(token, recording, 'https://example.com')).status).toBe(403);
  expect(claude.recordings).toHaveLength(0);
  const good = await app.hear(token, recording);
  expect([good.status, await good.json()]).toEqual([200, { text: 'corn' }]);
  expect((await app.hear(token, {})).status).toBe(400);
  // Longer than the lists may be, which a minute of speech can be, and then too long.
  expect((await app.hear(token, { audio: 'a'.repeat(2_000_000) })).status).toBe(200);
  expect((await app.hear(token, { audio: 'a'.repeat(3_000_000) })).status).toBe(413);
});
