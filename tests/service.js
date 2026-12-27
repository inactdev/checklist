// The sync service as the tests run it: the real one, with a stand-in for
// Cloudflare's speech model, which can only run on Cloudflare.
import { fileURLToPath } from 'node:url';

const path = (file) => fileURLToPath(new URL(file, import.meta.url));

export const workers = (vars, secrets) => [
  { configPath: path('../service/wrangler.jsonc'), vars, secrets, bindingOverrides: { AI: 'stand-in-ai' } },
  { config: { name: 'stand-in-ai', main: path('./stand-in-ai.js'), compatibility_date: '2026-12-01' } },
];
