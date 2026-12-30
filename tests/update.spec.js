// A newly published version shows by itself, but never in the middle of
// something. The sync service here is a stand-in that answers when it is told to.
import { test as base, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { start } from './server.js';

// Answers as the sync service does, holding back or refusing what a test says.
async function standInService() {
  const service = { down: new Set(), held: {}, asked: [] };
  const server = createServer(async (request, response) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    let body = '';
    for await (const chunk of request) body += chunk;
    if (request.method === 'OPTIONS') return response.writeHead(204, headers).end();
    const down = service.down.has(request.url);
    service.asked.push(request.url);
    await service.held[request.url];
    const answers = {
      '/signin/options': JSON.stringify({ challenge: 'AAAA' }),
      '/lists': body || JSON.stringify({ version: 1, lists: [], gone: {} }),
      '/hear': JSON.stringify({ text: 'corn' }),
      '/talk': JSON.stringify({ list: null, items: ['Corn'] }),
    };
    response.writeHead(down ? 503 : 200, headers).end(down ? '{}' : answers[request.url]);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  service.url = `http://localhost:${server.address().port}`;
  // Holds the answers to `path` until the function returned is called.
  service.hold = (path) => {
    let release;
    service.held[path] = new Promise((resolve) => (release = resolve));
    return release;
  };
  service.stop = () => {
    server.closeAllConnections();
    server.close();
  };
  return service;
}

const test = base.extend({
  // Whether the app has a sync service, and whether this device is signed in to it.
  hasService: [false, { option: true }],
  signedIn: [false, { option: true }],
  app: async ({ page, hasService, signedIn }, use) => {
    const app = await start();
    const service = (hasService || signedIn) && (await standInService());
    if (service) app.release.edit = (name, body) => (name === 'config.js' ? `export const SERVICE = '${service.url}';` : body);
    if (signedIn) {
      await page.addInitScript(() => {
        localStorage.setItem('checklist-sync', JSON.stringify({ token: 'test', joined: true }));
        // A microphone that hears something.
        Object.defineProperty(navigator, 'mediaDevices', {
          value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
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
              this.ondataavailable({ data: new Blob(['corn']) });
              this.onstop();
            });
          }
        };
      });
    }
    await page.goto(app.url);
    await savedForOffline(page);
    await use({
      url: app.url,
      service,
      // Publishes a new version, which is told apart by its title.
      publish() {
        const edit = app.release.edit;
        app.release.version = 'two';
        app.release.edit = (name, body) =>
          name === 'index.html' ? body.toString().replace('<title>Checklist<', '<title>Checklist two<') : edit(name, body);
      },
    });
    if (service) service.stop();
    await app.stop();
  },
});

const savedForOffline = (page) =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve));
    }
  });

// Puts the app in the background, or brings it back.
const putAway = (page, away) =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, away ? 'hidden' : 'visible');

// What an app that was left open sees when it is opened again.
const comeBack = (page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));

// Publishes, and waits until the new version has taken over behind the open app.
async function publishBehind(page, app) {
  await page.evaluate(() => {
    window.stillOpen = true;
    navigator.serviceWorker.addEventListener('controllerchange', () => (window.tookOver = true));
  });
  app.publish();
  await comeBack(page);
  await page.waitForFunction(() => window.tookOver);
}

// The app looks every second for a moment when nothing is in the way.
async function expectStillOpen(page) {
  await page.waitForTimeout(2500);
  expect(await page.evaluate(() => window.stillOpen)).toBe(true);
  await expect(page).toHaveTitle('Checklist');
}

const shown = (page) => expect(page).toHaveTitle('Checklist two');

const names = (page) => page.locator('#rows .name');

async function add(page, text) {
  await page.locator('#add-input').fill(text);
  await page.locator('#add button').click();
}

async function makeList(page, name) {
  await add(page, name);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await page.locator('#add-input').blur();
}

test('shows a new version the first time the app is opened', async ({ page, app }) => {
  app.publish();
  await page.reload();
  await shown(page);
});

test('looks for a new version when an app left open is opened again', async ({ page, app }) => {
  app.publish();
  await comeBack(page);
  await shown(page);
});

test('does not load itself again when the first copy is saved', async ({ page, app }) => {
  await page.waitForTimeout(2500);
  expect(await page.evaluate(() => performance.getEntriesByType('navigation')[0].type)).toBe('navigate');
});

test('stays as far down a long list as it was', async ({ page, app }) => {
  await makeList(page, 'Costco');
  for (let i = 1; i <= 30; i++) await add(page, `Item ${i}`);
  await page.locator('#add-input').blur();
  const scrolled = () => page.evaluate(() => document.querySelector('main').scrollTop);
  await page.evaluate(() => (document.querySelector('main').scrollTop = 600));
  app.publish();
  await comeBack(page);
  await shown(page);
  await expect(names(page)).toHaveCount(30);
  expect(await scrolled()).toBe(600);
});

test('a device still holding a sign-in loads itself even with no sync service', async ({ page, app }) => {
  await page.evaluate(() => localStorage.setItem('checklist-sync', JSON.stringify({ token: 'old', joined: true })));
  app.publish();
  await comeBack(page);
  await shown(page);
});

const inTheWay = {
  'a text box is in use': {
    begin: (page) => page.locator('#add-input').focus(),
    end: (page) => page.locator('#add-input').blur(),
  },
  'typed text is not added yet': {
    begin: async (page) => {
      await page.locator('#add-input').fill('Packing');
      await page.locator('#add-input').blur();
    },
    end: (page) => page.locator('#add button').click(),
  },
  'the list is being edited': {
    before: async (page) => {
      await makeList(page, 'Packing');
      await add(page, 'Socks');
      await page.locator('#add-input').blur();
    },
    begin: (page) => page.getByRole('button', { name: 'Edit' }).click(),
    end: (page) => page.getByRole('button', { name: 'Done' }).click(),
  },
  'Settings is open': {
    begin: (page) => page.getByRole('link', { name: 'Settings' }).click(),
    end: (page) => page.getByRole('link', { name: 'Lists' }).click(),
  },
};

for (const [name, { before, begin, end }] of Object.entries(inTheWay)) {
  test(`waits while ${name}`, async ({ page, app }) => {
    await before?.(page);
    await begin(page);
    await publishBehind(page, app);
    await expectStillOpen(page);
    await end(page);
    await shown(page);
  });
}

test.describe('with a sync service, signed out', () => {
  test.use({ hasService: true });

  test('waits while a sign-in is under way, even back on the lists', async ({ page, app }) => {
    await page.getByRole('link', { name: 'Settings' }).click();
    await publishBehind(page, app); // held by Settings until the sign-in is under way
    const answer = app.service.hold('/signin/options');
    await page.getByRole('button', { name: 'Yes' }).click();
    await page.getByRole('button', { name: 'Sign in with Face ID or Touch ID' }).click();
    await page.getByRole('link', { name: 'Lists' }).click();
    await expectStillOpen(page);
    app.service.down.add('/signin/options');
    answer(); // the sign-in ends, here with no passkey asked for
    await shown(page);
  });
});

test.describe('signed in', () => {
  test.use({ signedIn: true });

  test('waits while Talk records, works and is checked, and while its answer is read', async ({ page, app }) => {
    test.slow();
    await makeList(page, 'Costco');
    await expect(page.locator('#talk-button')).toBeVisible();
    await page.locator('#talk-button').click();
    await expect(page.locator('#talk-button')).toHaveText('Listening… tap when done');
    await publishBehind(page, app);
    await expectStillOpen(page);

    const heard = app.service.hold('/hear');
    await page.locator('#talk-button').click();
    await expect(page.locator('#talk-button')).toHaveText('Working…');
    await expectStillOpen(page);

    heard();
    await expect(page.locator('#preview-title')).toHaveText('Add to Costco?');
    await expectStillOpen(page);

    await page.locator('#preview-add').click();
    await expect(page.locator('#talk-message')).toHaveText('Added Corn to Costco.');
    await expectStillOpen(page);
    await expect(page).toHaveTitle('Checklist two', { timeout: 15_000 }); // once the message has had its time
  });

  test('keeps the reason Talk stopped until the app is back to show it', async ({ page, app }) => {
    test.slow();
    await makeList(page, 'Costco');
    await page.locator('#talk-button').click();
    await expect(page.locator('#talk-button')).toHaveText('Listening… tap when done');
    await putAway(page, true);
    await page.evaluate(() => {
      window.stillOpen = true;
      navigator.serviceWorker.addEventListener('controllerchange', () => (window.tookOver = true));
    });
    app.publish();
    await page.evaluate(async () => void (await navigator.serviceWorker.ready).update());
    await page.waitForFunction(() => window.tookOver);
    await page.waitForTimeout(10_000); // longer than the message is held on screen
    await putAway(page, false);
    await expectStillOpen(page);
    await expect(page.locator('#talk-message')).toContainText('Talking stopped');
    await expect(page).toHaveTitle('Checklist two', { timeout: 15_000 });
  });

  test('keeps what Talk had said when the app is left and brought back', async ({ page, app }) => {
    test.slow();
    await makeList(page, 'Costco');
    app.service.down.add('/hear');
    await page.locator('#talk-button').click();
    await expect(page.locator('#talk-button')).toHaveText('Listening… tap when done');
    await page.locator('#talk-button').click();
    await expect(page.locator('#talk-message')).toContainText('answered 503');
    await publishBehind(page, app);
    await putAway(page, true);
    await page.waitForTimeout(11_000); // longer than the message is held on screen
    await putAway(page, false);
    await expectStillOpen(page);
    await expect(page.locator('#talk-message')).toContainText('answered 503');
    await expect(page).toHaveTitle('Checklist two', { timeout: 15_000 });
  });

  test('waits for a change made while the one before was going up', async ({ page, app }) => {
    await makeList(page, 'Costco');
    await expect(page.locator('#sync-state')).toContainText('Synced at');
    await page.waitForTimeout(1000); // the new list has gone up
    await page.locator('#add-input').focus(); // holds the loading while this is set up
    await publishBehind(page, app);
    const answer = app.service.hold('/lists');
    const before = app.service.asked.length;
    await add(page, 'Corn');
    await expect.poll(() => app.service.asked.length).toBeGreaterThan(before);
    await add(page, 'Nuts');
    app.service.down.add('/lists'); // Corn gets there, Nuts does not
    await page.locator('#add-input').blur();
    answer();
    await expectStillOpen(page);
  });

  test('waits while the words heard could not be sorted', async ({ page, app }) => {
    test.slow();
    await makeList(page, 'Costco');
    await page.locator('#talk-button').click();
    await expect(page.locator('#talk-button')).toHaveText('Listening… tap when done');
    app.service.down.add('/talk'); // the words are heard, but not sorted
    await page.locator('#talk-button').click();
    await expect(page.locator('#talk-said')).toHaveText('You said: “corn”');
    await publishBehind(page, app);
    await page.waitForTimeout(10_000); // longer than a message alone holds it
    await expectStillOpen(page);
    await page.getByRole('link', { name: 'Lists' }).click();
    await shown(page);
  });

  test('waits after opening until the sync service has had what is here', async ({ page, app }) => {
    app.service.down.add('/lists');
    await page.reload(); // what was changed before this opening may not have gone up
    await publishBehind(page, app);
    await expectStillOpen(page);
    app.service.down.delete('/lists');
    await comeBack(page); // which syncs again
    await shown(page);
  });

  test('waits until a change has reached the sync service', async ({ page, app }) => {
    await makeList(page, 'Costco');
    await expect(page.locator('#sync-state')).toContainText('Synced at');
    app.service.down.add('/lists');
    await add(page, 'Corn');
    await page.locator('#add-input').blur();
    await publishBehind(page, app);
    await expectStillOpen(page);
    app.service.down.delete('/lists');
    await comeBack(page); // which syncs again
    await shown(page);
  });
});
