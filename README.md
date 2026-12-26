# Checklist

A checklist app for iPhone, made for lists you use again and again.

For example: make a list called "Packing" with Passport, Charger and Socks. Tick
them off as you pack. Before the next trip, tap **Reset** and they are all
unticked again.

## Add by talking

Tap the big box at the top, tap the microphone on your keyboard and say it the
way you would: "At Costco I need corn, chicken and, um, nuts." Then tap **Show
items**. The app shows **New list: Costco** (or your Costco list, if you have
one) with Corn, Chicken and Nuts. Change anything that is wrong and tap **Add**.

- An item already on the list is not added twice. If it was ticked, it is unticked.
- If you name no list, it uses the one you have open, or asks which.
- Typing in **New item** or **New list** still works as before, with no internet.

This uses Claude, made by Anthropic, and needs your own key:

1. In [the Claude Console](https://platform.claude.com/), sign in and make sure
   there is a balance on the [Billing page](https://platform.claude.com/spending/billing).
2. Set a monthly limit on the [Spend limits page](https://platform.claude.com/spending/spend-limits).
3. On the [API keys page](https://platform.claude.com/keys/api-keys), tap
   **Create key** and copy it.
4. In the app, open **Settings**, paste it and tap **Save key**.

What you say and the names of your lists are sent to Anthropic; what is on the
lists is not. The key stays on your phone and is not in backup files. Other pages
published under the same github.io address could read it, as they could the
lists, so publish only pages you trust there.

## Microphone test

**Settings > Microphone test** records your voice and plays it back, to find out
whether this works time after time on your phone. Nothing is sent or saved.

## Put it on your iPhone

1. Open <https://inactdev.github.io/checklist/> in Safari.
2. Tap Share (in newer iOS it is inside the **⋯** button), then **Add to Home Screen**.
3. If you see **Open as Web App**, leave it on. Tap **Add**.
4. Open Checklist from the new icon and make your lists **there**. Lists made in
   Safari do not carry over to the icon.

## Good to know

- Your lists are saved only on your phone. There is no account and nothing is synced.
- It works with no internet after you have opened it once. Only talking needs it.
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
