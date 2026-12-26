// The sync service. It holds one copy of the lists, and combines it with what
// each signed-in device sends. A device signs in with a passkey; making the
// first passkey takes the setup password.
import { DurableObject } from 'cloudflare:workers';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { merge, valid } from '../app/merge.js';

const MINUTE = 60_000;
const MAX_BODY = 1_000_000; // far more than lists typed by hand
const MAX_WRONG = 10; // wrong setup passwords an hour

class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const bytes = (length) => crypto.getRandomValues(new Uint8Array(length));
const base64url = (data) => btoa(String.fromCharCode(...data)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const hash = async (text) => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));

export default {
  async fetch(request, env) {
    const cors = {
      'access-control-allow-origin': env.ORIGIN,
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'GET, POST',
      'access-control-max-age': '86400',
      vary: 'origin',
    };
    if (request.headers.get('origin') !== env.ORIGIN) return new Response('Not for this page', { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const answer = await env.VAULT.getByName('vault').fetch(request);
    const response = new Response(answer.body, answer);
    for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
    return response;
  },
};

// One object holds everything, so two devices are always handled one at a time.
export class Vault extends DurableObject {
  async fetch(request) {
    const route = `${request.method} ${new URL(request.url).pathname}`;
    try {
      const text = await request.text();
      if (text.length > MAX_BODY) throw new Refused(413, 'The lists are too big to sync.');
      return Response.json(await this.answer(route, text ? JSON.parse(text) : {}, request));
    } catch (error) {
      if (error instanceof Refused) return Response.json({ error: error.message }, { status: error.status });
      console.error(route, error.message);
      return Response.json({ error: `The sync service couldn’t do that (${error.name}).` }, { status: 400 });
    }
  }

  async answer(route, body, request) {
    const { ORIGIN, SETUP_PASSWORD } = this.env;
    if (!SETUP_PASSWORD) throw new Refused(503, 'The sync service has no setup password yet.');
    const storage = this.ctx.storage;
    const rpID = new URL(ORIGIN).hostname;
    const passkeys = (await storage.get('passkeys')) ?? [];

    switch (route) {
      case 'POST /register/options': {
        await this.checkPassword(body.password);
        const options = await generateRegistrationOptions({
          rpName: 'Checklist',
          rpID,
          // One person uses this, so every passkey is for the same account.
          userName: 'Checklist',
          userID: new TextEncoder().encode('owner'),
          excludeCredentials: passkeys.map(({ id, transports }) => ({ id, transports })),
          authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
        });
        await this.expect('register', options.challenge);
        return options;
      }

      case 'POST /register': {
        const { verified, registrationInfo } = await verifyRegistrationResponse({
          response: body,
          expectedChallenge: (challenge) => this.take('register', challenge),
          expectedOrigin: ORIGIN,
          expectedRPID: rpID,
          requireUserVerification: false,
        });
        if (!verified) throw new Refused(401, 'That passkey wasn’t accepted.');
        await storage.put('passkeys', [...passkeys, registrationInfo.credential]);
        return this.signIn();
      }

      case 'POST /signin/options': {
        const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred' });
        await this.expect('signin', options.challenge);
        return options;
      }

      case 'POST /signin': {
        const passkey = passkeys.find(({ id }) => id === body.id);
        if (!passkey) throw new Refused(401, 'The service doesn’t know that passkey. Create a new one with your setup password.');
        const { verified, authenticationInfo } = await verifyAuthenticationResponse({
          response: body,
          expectedChallenge: (challenge) => this.take('signin', challenge),
          expectedOrigin: ORIGIN,
          expectedRPID: rpID,
          credential: passkey,
          requireUserVerification: false,
        });
        if (!verified) throw new Refused(401, 'That passkey wasn’t accepted.');
        passkey.counter = authenticationInfo.newCounter;
        await storage.put('passkeys', passkeys);
        return this.signIn();
      }

      case 'GET /lists':
        await this.session(request);
        return (await storage.get('lists')) ?? { version: 1, lists: [], gone: {} };

      case 'POST /lists': {
        await this.session(request);
        const mine = (await storage.get('lists')) ?? { version: 1, lists: [], gone: {} };
        if (!valid(body)) throw new Refused(400, 'Those aren’t lists.');
        const next = merge(mine, body);
        if (JSON.stringify(next) !== JSON.stringify(mine)) await storage.put('lists', next);
        return next;
      }

      case 'POST /signout':
        await storage.delete(await this.session(request));
        return {};

      default:
        throw new Refused(404, 'No such thing.');
    }
  }

  async checkPassword(password) {
    const { storage } = this.ctx;
    const now = Date.now();
    let wrong = await storage.get('wrong');
    if (!wrong || now - wrong.since > 60 * MINUTE) wrong = { since: now, count: 0 };
    if (wrong.count >= MAX_WRONG) throw new Refused(429, 'Too many wrong setup passwords. Try again in an hour.');
    // Hashes are compared, so the time taken says nothing about the password.
    if ((await hash(String(password))) !== (await hash(this.env.SETUP_PASSWORD))) {
      await storage.put('wrong', { ...wrong, count: wrong.count + 1 });
      throw new Refused(401, 'That setup password is wrong.');
    }
  }

  // A challenge is what a passkey signs. Each is good once, for five minutes.
  async expect(purpose, challenge) {
    const open = (await this.ctx.storage.get('challenges')) ?? [];
    const fresh = open.filter((c) => c.until > Date.now()).slice(-19);
    await this.ctx.storage.put('challenges', [...fresh, { purpose, challenge, until: Date.now() + 5 * MINUTE }]);
  }

  async take(purpose, challenge) {
    const open = (await this.ctx.storage.get('challenges')) ?? [];
    const found = open.find((c) => c.purpose === purpose && c.challenge === challenge && c.until > Date.now());
    if (found) await this.ctx.storage.put('challenges', open.filter((c) => c !== found));
    return !!found;
  }

  // A signed-in device keeps a long random token. Only its hash is kept here,
  // with the setup password's, so that changing that password signs everyone out.
  async signIn() {
    const token = base64url(bytes(32));
    await this.ctx.storage.put(`session:${await hash(token)}`, await hash(this.env.SETUP_PASSWORD));
    return { token };
  }

  // The stored name of the caller's session.
  async session(request) {
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
    const key = `session:${await hash(token)}`;
    if ((await this.ctx.storage.get(key)) !== (await hash(this.env.SETUP_PASSWORD))) {
      throw new Refused(401, 'Signed out. Sign in again.');
    }
    return key;
  }
}
