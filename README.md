# Checklist

A checklist app for iPhone, made for lists you use again and again.

For example: make a list called "Packing" with Passport, Charger and Socks. Tick
them off as you pack. Before the next trip, tap **Reset** and they are all
unticked again.

## Add several things at once

Open a list, tap the box, tap the microphone on your keyboard and say "socks and
charger and passport". Tap **Add**. The app splits at "and" and at commas, and
shows you the three items before it adds them. If it split something that
belongs together, such as "mac and cheese", tap **Join** next to the second half.

## Put it on your iPhone

1. Open <https://inactdev.github.io/checklist/> in Safari.
2. Tap Share (in newer iOS it is inside the **⋯** button), then **Add to Home Screen**.
3. If you see **Open as Web App**, leave it on. Tap **Add**.
4. Open Checklist from the new icon and make your lists **there**. Lists made in
   Safari do not carry over to the icon.

## Good to know

- Your lists are only on your phone. There is no account and nothing is synced.
- It works with no internet after you have opened it once.
- Deleting the icon can delete your lists. Save a backup first: **Settings >
  Save a backup file**, then **Save to Files**.
- After an update, close the app fully and open it again. It can take a second
  opening for the change to appear.

## For developers

Plain HTML, CSS and JavaScript with no build step. The app is the `app/` folder.

    npm install
    npx playwright install --with-deps chromium webkit   # once: the test browsers
    npm start     # serves the app at http://localhost:8080/checklist/
    npm test      # runs the tests in iPhone size

Only `app/store.js` can change the lists, and it saves every change itself. Add
new kinds of change there.

A change merged into `master` is tested on GitHub and then published to GitHub
Pages. If you add a file to `app/`, add it to the list in `app/sw.js` so it works
offline; a test fails if you forget.
