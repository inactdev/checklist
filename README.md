# Checklist

A checklist app for iPhone, made for lists you use again and again.

For example: make a list called "Packing" with Passport, Charger and Socks. Tick
them off as you pack. Before the next trip, tap **Reset** and they are all
unticked again.

## Add by talking

Tap **Talk**, say it the way you would ("At Costco I need corn, chicken and, um,
nuts") and tap the button again. By itself, the app then asks **Add to Costco?**
and shows Corn, Chicken and Nuts. Change anything that is wrong and tap **Add**.

Talk is just above **New item** and **New list**, and works for any list from any
screen. While you are in Costco, say "put the toothbrush in the packing list":
the app asks **Add to Packing?**, and after **Add** you are still in Costco, with
"Added Toothbrush to Packing." above the button.

- An item already on the list is not added twice. If it was ticked, it is unticked.
- If you name no list, it uses the one you have open, or asks which.
- A recording stops by itself after a minute. If you leave the app while talking,
  it is dropped and nothing is sent.
- If your words were heard but could not be sorted into items, **Try again** sends
  them again, with no need to repeat them.
- Typing in **New item** or **New list** adds exactly what you type, as one item or
  list, with no internet needed.

Talking goes through your sync service (below), so it needs that set up and the
device signed in. The service turns your voice into words with Whisper on
Cloudflare's Workers AI, then asks Claude, made by Anthropic, what they mean,
with your own key, which you add once:

1. In [the Claude Console](https://platform.claude.com/), sign in and make sure
   there is a balance on the [Billing page](https://platform.claude.com/spending/billing).
2. Set a monthly limit on the [Spend limits page](https://platform.claude.com/spending/spend-limits).
3. On the [API keys page](https://platform.claude.com/keys/api-keys), click
   **Create key** and copy it.
4. In this repository on GitHub, open **Settings > Environments > service**, add
   a secret named `CLAUDE_API_KEY` and paste the key.
5. Publish again: **Actions > Test and publish > Run workflow**.

Your recording goes to your sync service and on to Cloudflare's speech model, and
the app does not keep it. The words and the names of your lists are sent to
Anthropic; what is on the lists is not. Cloudflare's free daily allowance covers
about 200 minutes of talking. On its free plan, talking past that stops until the
next day (midnight UTC) and costs nothing. The key stays in GitHub and in the sync service: it never reaches a
device or the published page. To stop using a key, delete it in the Claude
Console. Removing the GitHub secret alone leaves the service's copy in place.

## Same lists on every device

For example: add "Nuts" to Costco on your laptop, and it is on your phone at the
store.

This needs a free sync service of your own on Cloudflare. Until it is set up, the
app syncs nothing and Settings does not offer to sign in.

- **Settings** first asks **Have you set this up before?** The first time,
  answer **No**, type the setup password and tap **Create passkey**. Your password
  manager keeps the passkey. After that, on any of your devices, answer
  **Yes** and tap **Sign in with Face ID or Touch ID**. It asks only
  when signing in.
- What you tick, rename or add on a device is kept when it signs in, even if it
  did so while signed out. For the same item, the later change wins.
- What you delete while a device is not signed in comes back when it signs in.
  A deletion reaches the others only from a signed-in device.
- A list or item typed separately with the same name as a synced one is taken to
  be that one, as the synced copy has it.
- A backup restored on a device that is not signed in cannot delete or change
  anything synced: at sign-in, the synced ticks, names and order stand. It can
  add things, so something you deleted may come back. To make a backup win, sign
  in first and then restore it.
- When two devices change one list, both changes are kept. For the same item,
  the later change wins, except that a deleted item stays deleted.
- Restoring a backup file while signed in replaces the lists on every device.
  Something added on another device that this one has not seen yet is kept.
- An open app looks for changes about every 20 seconds, and when you come back
  to it. With no internet, changes wait and go up later.
- Let your password manager make the setup password. Wrong tries are not limited, so a
  made-up one could be guessed; a random one of 16 characters or more cannot.
  The service refuses anything shorter.
- Changing the setup password, then publishing again, signs every device out and
  stops the old passkeys. Create a new passkey with the new password. Do this if
  you lose a device, and remove that device from your password manager too.
- A signed-in device can also use talking, at your cost.

The sync service holds your lists, and Cloudflare hosts it. The sign-in is kept
in the browser's storage, which other pages under the same github.io address
could read, so publish only pages you trust there.

## Put it on your iPhone

1. Open <https://inactdev.github.io/checklist/> in Safari.
2. Tap Share (in newer iOS it is inside the **⋯** button), then **Add to Home Screen**.
3. If you see **Open as Web App**, leave it on. Tap **Add**.
4. Open Checklist from the new icon and make your lists **there**. Lists made in
   Safari do not carry over to the icon.

## Good to know

- Unless you sign in to sync, your lists are saved only on your phone.
- It works with no internet after you have opened it once. Only talking and
  syncing need it.
- Deleting the icon can delete your lists. Save a backup first: **Settings >
  Save a backup file**, then **Save to Files**.
- After an update, open the app and give it a few seconds: it loads itself again
  and shows the new version, where you were. It waits while you are talking,
  checking what Talk found, typing, editing, signing in or in Settings, for a few
  seconds after Talk says something, and while a signed-in device has changes to
  send.

## For developers

Plain HTML, CSS and JavaScript with no build step. The app is the `app/` folder.

    npm install
    npx playwright install --with-deps chromium webkit   # once: the test browsers
    npm start     # serves the app at http://localhost:8080/checklist/
    npm test      # runs the tests in iPhone size

Only `app/store.js` can change the lists, and it saves every change itself. Add
new kinds of change there, and stamp the fields they set, so that syncing knows
which change is later. `app/merge.js` combines two copies; the app and the sync
service both use it.

The sync service is in `service/`. The tests run it on your computer, with no
Cloudflare account. On `master`, GitHub publishes it with secrets from the
`service` environment and writes its address into the app. It needs three:
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `SETUP_PASSWORD`. With none
of them set, it is skipped. With only some set, or if publishing the service
fails, the app is not published either, so a phone never loses syncing by
mistake. A fourth, `CLAUDE_API_KEY`, is optional and turns on talking.

A change merged into `master` is tested on GitHub and then published to GitHub
Pages. If you add a file to `app/`, add it to the list in `app/sw.js` so it works
offline; a test fails if you forget.
