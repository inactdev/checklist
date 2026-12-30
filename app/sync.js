// Keeps this device's lists the same as the sync service's: signs in with a
// passkey, sends this device's copy and takes in the combined one. Everything
// still works without it, and nothing is sent until someone signs in. It also asks the
// service what was meant by what was said.
import { SERVICE } from './config.js';
import * as store from './store.js';

// Kept apart from the lists, so a backup file never holds the sign-in.
const KEY = 'checklist-sync';
// How often an open app looks for changes made on another device.
const EVERY = 20_000;
// How long to wait for what was said to be understood.
const TALK_WAIT = 30_000;

export const offered = !!SERVICE;
const saved = () => JSON.parse(localStorage.getItem(KEY) ?? '{}');
// A device is signed in once the service's lists have arrived. Until then it is
// only waiting for them.
export const signedIn = () => !!saved().joined;
export const waiting = () => !!saved().token && !saved().joined;
// The service ended this sign-in. It is remembered, so that the app still says
// so after being closed and opened again.
export const lost = () => !!saved().lost;

// The app says when it cannot take a new copy, and redraws after one.
let app = { busy: () => false, lists: () => {}, status: () => {} };
let message = '';
// What is said when this device is not syncing, about what it deletes meanwhile.
const COMES_BACK = 'Anything you delete before then comes back.';
export const status = () => (lost() ? `Signed out of sync. Sign in again in Settings. ${COMES_BACK}` : message);

// Ends the sign-in, noting when this device last stopped syncing.
function leave(more) {
  const { joined, until } = saved();
  localStorage.setItem(KEY, JSON.stringify({ ...more, until: joined ? Date.now() : until }));
}

function say(text) {
  message = text;
  app.status();
}

async function call(path, body, token = saved().token, signal = AbortSignal.timeout(20_000)) {
  const text = body && JSON.stringify(body);
  let response;
  try {
    response = await fetch(`${SERVICE}${path}`, {
      method: text ? 'POST' : 'GET',
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...(text && { 'content-type': 'application/json' }) },
      body: text,
      // Lets a change still go up as the app is being closed; browsers cap the size.
      keepalive: document.visibilityState === 'hidden' && (text?.length ?? 0) < 60_000,
      signal,
    });
  } catch {
    throw new Error('Couldn’t reach the sync service.');
  }
  const answer = await response.json().catch(() => ({}));
  if (response.ok) return answer;
  throw Object.assign(new Error(answer.error ?? `The sync service answered ${response.status}.`), { status: response.status });
}

let running = false;
let again = false;
let timer;

// Changes made on this device since it was opened, and how many of them the
// service has had. What it has had from earlier openings is not known, so a
// signed-in device starts with something to send.
let made = 0;
let sent = -1;
export const unsent = () => offered && !!saved().token && sent < made;

export async function sync() {
  clearTimeout(timer);
  const { token, joined, until } = saved();
  if (!offered || !token) return;
  if (running) {
    again = true;
    return;
  }
  running = true;
  again = false;
  // Signing out, or in again, while a request is out makes its answer void.
  const stale = () => saved().token !== token;
  try {
    if (!joined) {
      const theirs = await call('/lists');
      if (stale() || app.busy()) return;
      store.join(theirs, until);
      localStorage.setItem(KEY, JSON.stringify({ token, joined: true }));
      app.lists();
    }
    const upTo = made;
    const theirs = await call('/lists', store.everything());
    if (stale()) return;
    sent = upTo;
    // A copy that arrives while something is being edited waits for the next round.
    if (!app.busy() && store.combine(theirs)) app.lists();
    say(`Synced at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`);
  } catch (error) {
    if (stale()) return;
    if (error.status === 401) {
      leave({ lost: true });
      say('');
    } else if (signedIn()) {
      say(`${error.message} Changes are kept here and go up later.`);
    } else {
      say(`${error.message} Nothing is synced yet, and it will try again. ${COMES_BACK}`);
    }
  } finally {
    running = false;
    if (again) soon();
  }
}

// Waits a moment, so that a burst of changes goes up together.
export function soon() {
  clearTimeout(timer);
  timer = setTimeout(sync, 500);
}

// Passkeys are bytes; the service sends and receives them as base64url text.
const toBytes = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const toText = (buffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const described = (credential) => ({ ...credential, id: toBytes(credential.id) });

// What went wrong with the phone's passkey screen. The error's name is kept, as
// it is what tells one failure from another.
function passkeyProblem(error) {
  if (error.name === 'InvalidStateError') return 'There is already a passkey for this. Tap “Sign in with Face ID or Touch ID”.';
  return `The passkey didn’t work (${error.name}). Nothing was changed.`;
}

// Asks the password manager to make or use one, and packs what it returns.
async function passkey(kind, options) {
  let credential;
  try {
    credential =
      kind === 'create'
        ? await navigator.credentials.create({
            publicKey: {
              ...options,
              challenge: toBytes(options.challenge),
              user: { ...options.user, id: toBytes(options.user.id) },
              excludeCredentials: options.excludeCredentials.map(described),
            },
          })
        : await navigator.credentials.get({
            publicKey: {
              ...options,
              challenge: toBytes(options.challenge),
              allowCredentials: options.allowCredentials?.map(described),
            },
          });
  } catch (error) {
    throw Object.assign(new Error(passkeyProblem(error)), { alreadyMade: error.name === 'InvalidStateError' });
  }
  const { response } = credential;
  const names =
    kind === 'create' ? ['clientDataJSON', 'attestationObject'] : ['clientDataJSON', 'authenticatorData', 'signature'];
  return {
    id: credential.id,
    rawId: toText(credential.rawId),
    type: credential.type,
    clientExtensionResults: {},
    response: {
      ...Object.fromEntries(names.map((name) => [name, toText(response[name])])),
      ...(kind === 'create' && { transports: response.getTransports?.() ?? [] }),
    },
  };
}

async function signInWith(path, kind, options) {
  const { token } = await call(path, await passkey(kind, options), '');
  localStorage.setItem(KEY, JSON.stringify({ token, joined: false, until: saved().until }));
  say('Getting your lists…');
  await sync();
}

// Asks the service for help with talking. Throws an Error whose message is ready
// to show. `cancel` stops the request; `who` is named if it takes too long.
async function help(who, path, body, cancel) {
  let slow = false;
  const timer = setTimeout(() => {
    slow = true;
    cancel.abort();
  }, TALK_WAIT);
  try {
    return await call(path, body, saved().token, cancel.signal);
  } catch (error) {
    if (slow) throw new Error(`${who} took too long. Try again.`);
    if (error.status === 401) sync(); // which notes that this device is signed out
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const UNCLEAR = 'The sync service’s answer didn’t make sense. Try again.';

// Sends a recording to the service, which returns the words in it.
export async function hear(recording, cancel) {
  const audio = new Uint8Array(await recording.arrayBuffer()).toBase64();
  const { text } = await help('Your sync service', '/hear', { audio }, cancel);
  if (!text) throw new Error(UNCLEAR);
  return text;
}

// Sends what was said, and the names of the lists, to the service, which asks
// Claude. Returns { list: a name or null, items: [text] }.
export async function talk(said, lists, cancel) {
  const answer = await help('Claude', '/talk', { said, lists }, cancel);
  if (!answer.items) throw new Error(UNCLEAR);
  return answer;
}

// Makes a passkey, which takes the setup password, and signs in.
export async function register(password) {
  await signInWith('/register', 'create', await call('/register/options', { password }, ''));
}

export async function signIn() {
  await signInWith('/signin', 'get', await call('/signin/options', {}, ''));
}

export async function signOut() {
  const { token } = saved();
  leave();
  say('');
  // Signing out here must work with no internet, so this is only tried.
  await call('/signout', {}, token).catch(() => {});
}

export function start(callbacks) {
  app = callbacks;
  if (!offered) return;
  store.watch(() => {
    made++;
    soon();
  });
  addEventListener('online', sync);
  // Sync on coming back to the app, and send what is waiting on leaving it.
  document.addEventListener('visibilitychange', () => sync());
  setInterval(() => document.visibilityState === 'visible' && sync(), EVERY);
  sync();
}
