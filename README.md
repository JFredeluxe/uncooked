# Uncooked 2.1

Your own assistant, **Lyra**, in a texting-style app. One private server, synced
across your devices, no accounts. Runs on your own Mistral and/or OpenRouter keys.

## What works

- Texting with replies that stream in, on Android, Mac and Windows. Lyra writes
  like she's texting: short, casual, a few messages in a row
- Light and dark, following your device, with liquid glass over a purple sky
- **Today**, **Lyra**, **List** and **You** screens. Open to Today or straight to
  the chat (**You → Devices → Open the app to**)
- Photos: attach, paste, drag in or snap one (syllabus, bill, flyer, screenshot)
- A task list Lyra fills in from your texts and photos, with undo
- Model picker grouped by company, cheapest first, Mistral key on top
- Settings under **You**: API keys, custom model IDs, monthly spending cap,
  paired devices
- Live sync between every paired device
- Voice calls: tap the phone icon and talk to Lyra
- Lyra calls you: ask her ("call me at 6 about the quiz") and she rings
- **Cooked meter:** shows how behind you are, and offers to dig you out
- **Lock in:** a focus timer that ends with a call ("lock me in for 25 min")
- **Morning rundown:** a daily call with what's due ("call me every morning at 8")
- **Reminders** before deadlines, and **repeating tasks** ("rent on the 1st, every month")
- **Memory:** "remember I have class Tuesdays". See and delete it under **You → Lyra**
- Voice notes: tap the mic by the message box
- Backup: **You → Devices** downloads your data (API keys are left out)
- **Spaces** (School, Work, Home), **automations**, and a **Today** screen with what is next and the week ahead
- **Memory** you can search, edit and expire, and an optional **plan and approve** step before Lyra does anything bigger than adding a task
- **Vault** for your files (DOCX, text, Markdown, images), searchable, with answers that say which file they came from
- **School:** classes, deadlines, weighted grades and "what do I need on the final". **Study:** flashcards, spaced repetition and quizzes made only from your own files
- **Call history**, with a summary only when you ask, and **quiet hours**
- **Calendar** from Google (read only), or an `.ics` file or link, shown on Today
- **Command palette** (`Ctrl/⌘ K`) and shortcuts on computers; the app opens offline with what it last saw
- Auto model pick (off until you turn it on), a spending breakdown by model, and a cap with a warning before it

What changed, release by release: [CHANGELOG.md](CHANGELOG.md).

## Calls

Calls use your Mistral key (Voxtral) to hear and speak, or OpenRouter if that is
the only key you have. Each call costs a little; it counts toward your cap.

- **You call Lyra:** tap the phone button. Talk, pause, and she answers.
  Tap her star mark to send without waiting. Headphones help in noisy places.
- **Lyra calls you:** ask her in chat. With the app open you get a ringing call
  screen. With it closed, the [Android app](#the-android-app) rings full screen
  with your ringtone; a browser install shows a buzzing notification with
  **Answer** and **Decline**.
- Turn it on first, on each device: **You → Lyra → Calls**. **Ring me** tests it.

Calls need the app opened over **https** (any option below), or on
`localhost`. Your server has to be running at the time of the call.

## The Android app

Android 8.1 or newer. It talks to your own server, so that has to be running and
reachable from the phone.

1. On the phone, download the newest build:
   [Uncooked-2.2.0-apk.zip](https://nightly.link/JFredeluxe/uncooked/workflows/android/main/Uncooked-2.2.0-apk.zip)
   (via [nightly.link](https://nightly.link), a third-party service, so no GitHub
   sign-in). Or sign in to GitHub and take it from **Actions → Android**, under
   **Artifacts**.
2. Open the zip, tap the `.apk`, and allow installing from that app when asked.
3. Type your server's address, or paste a pairing link from
   **You → Devices → Pair a new device**.
4. Say **Turn on** when it offers to let Lyra call, and allow what Android asks.

The app also adds **Send to Lyra** to the share menu (it fills the message box
and waits for you to press send), and shortcuts when you long-press its icon.

New in 2.1 (built and checked on an emulator, **not yet tried on a real phone**):

- **App lock:** **You → Devices → This phone**. After the app has been away for
  about two minutes it asks for your phone's PIN, pattern or fingerprint. While it is
  on, the app is hidden from screenshots and the recent apps list. Answering a call
  from the lock screen still works without it, and the app locks again as soon as you
  leave it.
- **Update check:** tap **Check** in the same place. It asks GitHub for this project's
  newest release and, if there is one, **Get it** opens its page in your browser. It
  never downloads or installs anything, and asks nothing until you tap. Until you
  publish a release on GitHub it will say none has been published.
- A **Call Lyra** tile for the quick settings panel (edit the panel and drag it in) and
  a home screen **widget** with Call, Lock in and Your list.

Each build is signed with its own throwaway key, so remove the old app before
installing a newer one. The app keeps a quiet "waiting for calls" notification;
that is what lets it ring while closed without any outside push service. Some
phones still stop background apps, so check its battery setting if calls go
missing.

## Not built yet, or waiting on you

- A permanent signing key for the Android app, so updates install over it
  ([how](docs/ANDROID-SIGNING.md)). You make it; it never goes in the repo
- Reading text inside **PDFs** in the Vault. It needs one small open-source package
  (`unpdf`) added to the project. PDFs are kept and found by name and tag until then
- Gmail and GitHub connections. They are listed but off; they need credentials
  from you. Google Calendar works once you add your own Google credentials
  ([how](docs/GOOGLE.md)); calendar files and links work with nothing. A repeat
  rule the calendar reader does not understand shows the event once and says so
- Email or bank connections. She can't send, cancel or pay anything
- A widget that shows your tasks (the widget today is three buttons)
- iPhone

## Try it on your computer

You need [Node.js](https://nodejs.org) 22.13 or newer.

On Windows, double-click `start-windows.bat`. Anywhere else (or by hand):

```
npm ci
npm run build
npm start
```

Open <http://localhost:8787>, enter the setup code the terminal prints, then add
your key under **You → Setup**. Never put API keys in a file in this folder.

`localhost` only works on that computer. For your phone and other devices, pick
one of the options below.

## Run it in the cloud (no computer of yours)

A free host runs Lyra. Supabase (free) keeps your data.

You need two things from [Supabase](https://supabase.com/dashboard): the
**Project URL** and a **secret key** (`sb_secret_…`, under Project Settings → API
Keys). Never paste the secret key anywhere but your host's settings.

### Northflank (stays awake)

1. Sign up at [northflank.com](https://northflank.com) with GitHub and let it
   access this repository. It may ask for a card to verify you; the Sandbox plan
   is free.
2. Create a project, then **Create new → Service → Combined**.
3. Repository: this one, branch `main`. Build type: **Dockerfile**.
4. Environment: add these **runtime variables** (the ENV editor takes them as is):

   ```
   SUPABASE_URL=https://your-project.supabase.co
   SUPABASE_SECRET_KEY=your sb_secret_ key
   SECRET_KEY=a long random sentence that you make up
   ```

5. Networking: port `8787`, HTTP, publicly exposed (it is picked up by itself).
6. Pick the free plan and create the service.
7. When it is running, open the `https://….code.run` address at the top of the
   page. If something is set up wrong, the page says what.
8. Find the setup code in the service's **Logs**, enter it in the app, then add
   your Mistral or OpenRouter key under **You → Setup**.

### Render (no card, but it sleeps)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/JFredeluxe/uncooked)

Paste the two Supabase values when asked. It sleeps after 15 minutes without
visitors and takes about a minute to wake; reminders can't fire while it sleeps,
so keep calls turned on in the Android app.

### Either way

- Run **one** server per Supabase project. Two would overwrite each other.
- Data is copied to a private `uncooked` storage bucket a few seconds after it
  changes, and brought back at startup. API keys are encrypted with `SECRET_KEY`;
  chats and photos are protected by the bucket being private. Change
  `SECRET_KEY` and you will be asked for your API keys again.
- Locked out (for example after reinstalling the app)? Restart the service. Every
  start prints a new setup code in the logs.
- Supabase pauses free projects after a week without activity. If Lyra won't
  start, check that the project is running.

## Option A: a free public address from your computer

Uses [Tailscale Funnel](https://tailscale.com/kb/1223/funnel). No card, no
domain. Your computer has to stay on and awake. Tailscale's free plan is for
personal, non-commercial use.

1. Install [Tailscale](https://tailscale.com/download) on the computer and sign in.
   Your phone does not need it.
2. Close Uncooked if it is running, then double-click `go-online-windows.bat`
   (elsewhere: `node scripts/go-online.mjs && npm start`).
3. The first time, Tailscale may print a link. Open it and switch Funnel on.
4. Type the `https://…ts.net` address it prints into the app.

The sign-in screen is then reachable by anyone who has the address. Getting in
still takes a pairing code, which works once and expires. To turn the address
off: `node scripts/go-online.mjs --off`.

To start it with Windows, press Win+R, run `shell:startup`, and put a shortcut to
`start-windows.bat` in the folder that opens.

## Option B: private to your own devices (also free)

1. Install Tailscale on the computer and on each device, signed in to the same
   account.
2. Run `tailscale serve --bg 8787`. It prints an `https://…ts.net` address.
3. Copy `.env.example` to `.env` and set `TRUST_PROXY=1` and `PUBLIC_URL` to
   that address.
4. `npm start`, then open the address on your devices.

## Option C: a cloud server (always on)

You need a Linux server with Docker, and a domain pointed at it.

1. Copy this folder to the server.
2. Copy `.env.example` to `.env` and set `DOMAIN`. Setting `SECRET_KEY` is a good
   idea too (`openssl rand -hex 32`).
3. `docker compose up -d --build`
4. `docker compose logs app` shows your setup code.

## Install it like an app

| Device  | How |
| ------- | --- |
| Android | Chrome → menu → **Add to Home screen** → Install |
| Mac     | Safari → File → **Add to Dock** (macOS Sonoma or newer), or Chrome → Install. No DMG |
| Windows | Edge or Chrome → install icon in the address bar |

## The glass

The liquid glass is [liquidglass](https://www.npmjs.com/package/@onlymoein/liquidglass)
(MIT). Chrome, Edge and the Android app bend what is behind it; other browsers
show a plain blur.

## Add another device

On a paired device: **You → Devices → Pair a new device**, then scan the code or open the
link. Codes work once and last 10 minutes.

Locked out of every device? On the server run `npm run pair`
(Docker: `docker compose exec app node server/dist/cli.js pair`).

## Logos

The app shows "M" and "OR" badges next to models. To use the official logos, see
`web/public/logos/README.txt`.

## Settings, updating and rolling back

Every setting (environment variable), how a release goes out, and how to go back
if one goes wrong: [docs/DEPLOY.md](docs/DEPLOY.md).

## Your data

Everything lives in the `data/` folder (Docker: the `data` volume): chats, photos,
tasks and your API keys, which are encrypted. Back up the whole folder. Unless you
set `SECRET_KEY`, the file that unlocks the keys (`data/secret.key`) is in there
too, so treat backups as private. Chats and photos themselves are not encrypted
on disk.

Your messages and photos are sent to whichever model you pick, through Mistral or
OpenRouter, under their terms. So is your voice during a call. Call notifications
travel through your browser maker's push service, encrypted.

## Development

```
npm run dev:server   # API on :8787
npm run dev:web      # app with hot reload
npm run typecheck
npm test             # server tests against a fake provider
bash scripts/android-checks.sh   # the plain-Java parts of the Android app
```

Browser test of the whole app (Node 22.18+):

```
npm i --no-save playwright && npx playwright install chromium
npm run e2e
```

`server/` is Fastify + SQLite. `web/` is React + Vite. Model prices for the
Mistral key are in `server/src/catalog.ts`, since Mistral's API doesn't report
them. OpenRouter prices come from its API.
