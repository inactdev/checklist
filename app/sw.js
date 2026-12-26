// Saves the app's files on the phone and serves them from there, so it opens
// fast and works with no internet. Publishing replaces 'dev' with the commit id.
// A new id means the phone downloads all the files again, in the background,
// and shows them the next time the app is opened.
const VERSION = 'dev';
const CACHE = `checklist-${VERSION}`;
const FILES = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'store.js',
  'merge.js',
  'sync.js',
  'config.js',
  'claude.js',
  'mic.js',
  'manifest.webmanifest',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // 'reload' skips the browser's ordinary cache, which may hold old files.
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      // Only this app's old copies: other apps on the same site keep theirs.
      .then((names) => names.filter((n) => n.startsWith('checklist-') && n !== CACHE))
      .then((old) => Promise.all(old.map((n) => caches.delete(n))))
      .then(() => clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(event.request))
      .then((saved) => saved ?? fetch(event.request)),
  );
});
