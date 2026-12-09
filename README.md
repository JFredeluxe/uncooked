# Uncooked (Alpha 0.1)

Your own assistant, **Lyra**, in a texting-style app. One private server, synced
across your devices, no accounts. Runs on your own Mistral and/or OpenRouter keys.

## What works

- Texting with replies that stream in, on Android, Mac and Windows
- Photos: attach, paste, drag in or snap one (syllabus, bill, flyer, screenshot)
- A task list Lyra fills in from your texts and photos, with undo
- Model picker grouped by company, cheapest first, Mistral key on top
- Admin: API keys, custom model IDs, monthly spending cap, paired devices
- Live sync between every paired device
- Voice calls: tap the phone icon and talk to Lyra
- Lyra calls you: ask her ("call me at 6 about the quiz") and she rings

## Calls

Calls use your Mistral key (Voxtral) to hear and speak, or OpenRouter if that is
the only key you have. Each call costs a little; it counts toward your cap.

- **You call Lyra:** tap the phone at the top. Talk, pause, and she answers.
  Tap the orb to send without waiting. Headphones help in noisy places.
- **Lyra calls you:** ask her in chat. With the app open you get a ringing call
  screen. With it closed you get a notification that buzzes with **Answer** and
  **Decline**.
- Turn notifications on first, on each device: **Admin → Calls → Turn on**.
  **Ring me** tests it.

Calls and notifications need the app opened over **https** (Option A or B below),
or on `localhost`. A web app cannot take over the screen like a real phone call
or play your ringtone; that would need a native Android app. Your server has to
be running at the time of the call.

## Not built yet

- A native Android app (full-screen ringing)
- Reminder notifications other than calls
- Calendar, email or bank connections. She can't send, cancel or pay anything
- Voice messages and PDF or other file attachments
- Fingerprint lock for key changes

## Try it on your computer

You need [Node.js](https://nodejs.org) 22.13 or newer.

On Windows, double-click `start-windows.bat`. Anywhere else (or by hand):

```
npm ci
npm run build
npm start
```

Open <http://localhost:8787>, enter the setup code the terminal prints, then add
your key under **Admin**. Never put API keys in a file in this folder.

`localhost` only works on that computer. For your phone and other devices, pick
one of the two options below.

## Option A: your own computer + Tailscale (free)

Your computer has to stay on and awake.

1. Install [Tailscale](https://tailscale.com) on the computer and on each device,
   signed in to the same account.
2. Run `tailscale serve --bg 8787`. It prints an `https://…ts.net` address.
3. Copy `.env.example` to `.env` and set `TRUST_PROXY=1` and `PUBLIC_URL` to
   that address.
4. `npm start`, then open the address on your devices.

## Option B: a small cloud server (always on)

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

## Add another device

On a paired device: **Admin → Pair a new device**, then scan the code or open the
link. Codes work once and last 10 minutes.

Locked out of every device? On the server run `npm run pair`
(Docker: `docker compose exec app node server/dist/cli.js pair`).

## Logos

The app shows "M" and "OR" badges next to models. To use the official logos, see
`web/public/logos/README.txt`.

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
```

Browser test of the whole app (Node 22.18+):

```
npm i --no-save playwright && npx playwright install chromium
npm run e2e
```

`server/` is Fastify + SQLite. `web/` is React + Vite. Model prices for the
Mistral key are in `server/src/catalog.ts`, since Mistral's API doesn't report
them. OpenRouter prices come from its API.
