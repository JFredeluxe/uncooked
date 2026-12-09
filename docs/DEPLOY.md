# Deploying, updating and rolling back

Uncooked is one Node server (`npm start`, or the `Dockerfile`) and a built web app it serves.
Northflank rebuilds from the `main` branch on every push, so **what is on `main` is what runs**.

## Settings (environment variables)

Everything is optional for trying it on your own computer. Put them in `.env` (copy
`.env.example`) or in your host's settings. **Never put API keys here**; those go in the app
under **You → Setup**.

| Name | Default | What it does |
| --- | --- | --- |
| `PORT` | `8787` | Port the server listens on |
| `HOST` | `127.0.0.1` | Address it listens on. The Docker image sets `0.0.0.0` |
| `DATA_DIR` | `./data` | Where the database, photos and Vault files live |
| `WEB_DIR` | `./web/dist` | The built web app |
| `PUBLIC_URL` | picked up on Render and Northflank | The `https` address your devices use. Goes into pairing links |
| `TRUST_PROXY` | `1` on Northflank, else off | `1` when something in front handles https (Caddy, Tailscale) |
| `SECRET_KEY` | a key file in `DATA_DIR` | A long random sentence. Locks your API keys and cloud backups. Needed with Supabase |
| `SECRET_KEY_PREVIOUS` | none | Set to your **old** `SECRET_KEY` while changing it. The server reads the old backup and keys with it, then locks everything again with the new one. Remove it afterwards |
| `SUPABASE_URL` | none | Keeps a locked copy of your data in Supabase, for hosts that wipe their disk |
| `SUPABASE_SECRET_KEY` | none | The `sb_secret_…` key for that project. Server only |
| `VAULT_MAX_MB` | `500` | The most the Vault can ever hold. You choose a lower limit in the app |
| `VAULT_FILE_MAX_MB` | `15` | The biggest single file the Vault accepts |
| `GOOGLE_CLIENT_ID` | none | Turns on Google Calendar with the next one. From your own Google Cloud project, see [GOOGLE.md](GOOGLE.md) |
| `GOOGLE_CLIENT_SECRET` | none | The matching secret. Set it as a secret variable on your host, never in a file you commit |
| `GOOGLE_BASE_URL` | Google's servers | Only for testing against a stand-in |
| `MISTRAL_BASE_URL` | Mistral's API | Only for testing against a stand-in |
| `OPENROUTER_BASE_URL` | OpenRouter's API | Only for testing against a stand-in |
| `DOMAIN` | none | Docker + Caddy setup only: the domain that points at your server |

Nothing new is required for 2.1. A server with the settings it has today keeps working.

## Updating

1. Look at the pull request. Its checks must be green: tests, the browser run, the Docker build, and the
   Android build with its emulator run.
2. Merge to `main`. Northflank builds and swaps the new version in.
3. Open the app. The first start after an upgrade saves a copy of your database next to it
   (`lyra.db.before-v<N>`) and then applies the new steps. `/api/health` shows the version running.
4. Android: install the new APK. It only installs over the old one if both are signed with the same key
   ([ANDROID-SIGNING.md](ANDROID-SIGNING.md)).

## Rolling back

New database steps only ever **add** things (no table or column is dropped or renamed), so the 2.0
server can run on a database that 2.1 has already upgraded.

**If something is wrong right after an upgrade**

- Northflank: open the service, then **Builds** (or **Deployments**), pick the last good one and
  **Redeploy**. Or revert the merge on `main` and let it rebuild.
- Docker or your own computer: check out the previous release (`git checkout <tag or commit>`), then
  `npm ci && npm run build && npm start` (Docker: `docker compose up -d --build`).
- Your data stays where it is. The copy made before the upgrade is in `DATA_DIR` as
  `lyra.db.before-v<N>`; to go back to exactly how things were, stop the server and copy it over `lyra.db`.

**Hosts that wipe their disk (the free plans on Northflank and Render) and Supabase**

2.1 keeps its locked backup as `lyra.db.enc`. It does not touch the old unlocked `lyra.db.gz` that 2.0
wrote, and it offers to delete that only when you ask it to (**You → Setup → Backup → Delete**, shown while that copy exists). So:

- Do not delete the old copy until you are sure you will not go back.
- If you roll back **and the disk is empty**, 2.0 restores from `lyra.db.gz`, which is your data as it was at
  the moment you upgraded. Anything added since is in `lyra.db.enc`, which 2.0 cannot read. Going forward to
  2.1 again brings it back.
- Before rolling back, **You → Devices → Backup → Save** downloads everything as one file as a safety net.
- Changing `SECRET_KEY` while rolled back means entering your API keys again.

**Android**

Install the older APK over the new one only if it has a higher `versionCode`; Android refuses to go down.
Otherwise remove the app and install the older one (your data is on the server, so you pair again).

## Checking a release yourself

```
npm ci
npm run typecheck
npm test                      # server tests, against a stand-in for Mistral and OpenRouter
npm run build
npm i --no-save playwright && npx playwright install chromium
npm run e2e                   # the whole app in a real browser
bash scripts/android-checks.sh   # the plain-Java parts of the Android app
```

The Android build and its emulator run happen in GitHub Actions (**Actions → Android**).

## Changing the version

```
node scripts/set-version.mjs 2.2.0
```

changes every place that carries it (packages, server, web, Android, workflow, README), and
`server/test/version.test.ts` fails if any of them disagree. Add a `## 2.2` entry to `CHANGELOG.md` too.
