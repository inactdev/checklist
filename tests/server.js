// Serves app/ under /checklist/, the same way GitHub Pages does.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../app/', import.meta.url);
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

// `release` stands in for a newly published version: it can swap the version id
// and change files, the way publishing does.
export async function start(port = 0) {
  const release = { version: 'dev', edit: (name, body) => body };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const name = path.replace(/^\/checklist\//, '') || 'index.html';
    try {
      if (!path.startsWith('/checklist/')) throw new Error('outside the app');
      let body = await readFile(fileURLToPath(new URL(name, root)));
      if (name === 'sw.js') body = body.toString().replace("const VERSION = 'dev'", `const VERSION = '${release.version}'`);
      body = release.edit(name, body);
      response.writeHead(200, { 'content-type': types[extname(name)] ?? 'application/octet-stream' });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    url: `http://localhost:${server.address().port}/checklist/`,
    release,
    stop() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log((await start(8080)).url);
}
