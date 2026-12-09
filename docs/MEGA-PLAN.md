# Mega update: audit and checklist

Work happens on the `mega` branch. Nothing here goes to `main` (which Northflank
deploys) until the owner says so.

Baseline on `main` at 2.0.0 (commit 1f8252a): typecheck clean, 99 server tests
pass, browser test (24 steps) passes, Android emulator test passes.

Now on `mega` at 2.1.0: typecheck clean, 549 server tests pass, browser test (38 steps) passes,
Android build and emulator test pass.

## What already exists (audit)

| Area | Today | Gap against the brief |
| --- | --- | --- |
| Schema | `CREATE IF NOT EXISTS` plus a list of `ALTER ADD COLUMN`s | No versions, no pre-upgrade copy, no way to test an upgrade |
| Backup | Gzipped SQLite copy in a private Supabase bucket, restored at boot, restore refuses to overwrite on failure | Not encrypted, no integrity check before swapping in, no restore test of a corrupt or tampered copy |
| Encryption | API keys sealed with AES-256-GCM from `SECRET_KEY` | Chat, memories and files are plain on the live disk |
| Pairing | Codes expire in 10 minutes, single use, hashed, rate limited to 10 a minute per address | No global failure lockout |
| Devices | Token per device, hashed, removable, sockets dropped on removal | Fine |
| WebSocket | Same checks as HTTP (origin and device token), 4 KB message limit | Needs a test that proves it |
| Rate limits | Pairing only | Nothing on chat, uploads, voice |
| Validation | zod on every body, image sniffing, 8 MB image and 4 image limits | Fine, extend to new routes |
| Idempotency | Messages carry a `clientId` | Tasks do not |
| Duplicates | The agent's `add_task` refuses an identical open task | Not on the plain API, automations or imports |
| Spend | Monthly cap blocks chat and calls, running total only | No per-request record, no warning before the cap, no breakdown by model |
| Memory | 100 plain sentences, forget with 30 day undo | No kinds, categories, sources, expiry, search, conflicts, edit |
| Context | Last 40 messages, every open task (40), every memory | Sends everything. No relevance step |
| Agent tools | Ten small, undoable tools. No delete tool, on purpose | No plan or approval step for risky actions, no verification record |
| Model choice | Manual, with a default fallback list | No automatic mode, no availability tracking |
| Calls | Scheduler tick, answered, declined, missed, daily rundown, focus | No history screen, transcripts, summaries or quiet hours |
| Offline | Reconnects on `online` | Nothing is kept for offline reading or queued sends |
| Android | WebView shell, native ringing, shortcuts, share target | No biometric lock, widget, Quick Settings tile, offline cache |

Search is covered: the SQLite that ships with Node 22 has FTS5 (3.54), so the
Vault and context engine need no new service.

## Decisions

1. **Migrations:** `schema_migrations` table plus ordered steps. Step 1 is the
   current 2.0 schema. A copy of the database is made before any pending step runs.
2. **Backups are sealed:** AES-256-GCM, key derived from `SECRET_KEY` with its own
   salt. An old unsealed backup is still readable. Restore goes to a scratch file,
   gets an `integrity_check`, and only then replaces the live file.
3. **No field-level encryption of chat or Vault text on the live disk.** Full-text
   search has to read it. It is protected where it leaves the machine (sealed
   backups) and by the host's disk. API keys and connector tokens stay sealed in
   the database.
4. **No vector database.** Retrieval is FTS5 with BM25, plus recency and
   metadata filters. Semantic search stays an optional later add-on.
5. **Actions that matter are proposals.** The agent can propose; the owner
   approves; the server runs it and checks the result before it says "done".
6. **Untrusted text is fenced.** Documents, calendar text and pasted material are
   wrapped as data, and anything the agent proposes while that text is in context
   needs approval.
7. **Feature flags** in settings. External connectors, automations that notify or
   call, and automatic model routing are off until the owner turns them on.
8. **New dependencies are kept to what cannot reasonably be written here:** a PDF
   text reader only. DOCX is a zip of XML and is read with `node:zlib`.

## Checklist

### Phase 1: foundation, security, reliability
- [x] Versioned migrations, with an upgrade test from a real 2.0 database
- [x] Sealed backups, integrity-checked restore, tests for tampering and a wrong key
- [x] Usage ledger (every model, voice and tool request) and spend safeguards
- [x] Rate limits by device on chat, uploads and voice
- [x] Pairing failure lockout (pauses pairing for 5 min after 20 wrong guesses; real codes are kept, so you are only ever delayed)
- [x] Task idempotency key and shared duplicate guard
- [x] Untrusted-content fencing
- [x] WebSocket authentication test
- [x] Android signing plan documented (owner creates the key)

### Phase 2: intelligence
- [x] Memory 2.0: kinds, categories, timestamps, provenance, expiry, conflicts, edit, search, auto-memory control (on / ask first / off)
- [x] Context engine with a size budget (only relevant tasks and notes are sent, and Lyra is told how many were left out)
- [x] Action proposals: plan, approve, run, verify, undo, cancel (deleting needs a yes; every step is checked after it runs; a failed step puts back what it did; restart mid-plan is reported honestly)
- [x] Model router: off by default, opt-in pool, cheaper-only, skips failing models, cap-aware, shows why (server/src/router.ts)

### Phase 3: spaces, dashboard, automations
- [x] Spaces (create, rename, reorder, archive, restore, delete with or without its tasks, templates, instructions for Lyra, shared spaces; server/src/spaces.ts)
- [x] Automation engine (triggers, conditions, actions, history, quiet hours, time zones, restart safe)
- [x] Cooked Meter 2.0 (explained, "Uncook Me" plan, tone, sensitivity, look-ahead, can be turned off; server/src/cooked.ts)
- [x] Today dashboard upgrade (progress, up next grouped by urgency, week ahead; server/src/today.ts) and usage dashboard (spend, per-model breakdown, caps, backup status)

### Phase 4: school and Vault
- [x] Vault: upload, parse (DOCX, TXT, Markdown; images kept and found by name/tag; PDF reading is built but needs the `unpdf` package, see below), search, tags, categories, duplicates, previews, citations, delete, storage limits (server/src/library*.ts)
- [x] School: classes, assignments and exams (dated ones are also tasks), weighted grades and "what do I need", syllabus scan for deadlines and grading weights with the source line and page, review before anything is added (server/src/school*.ts, grades.ts, syllabus.ts)
- [x] Study guides, flashcards, spaced repetition, adaptive quizzes, exam plans, session summaries, progress without streaks; study material only from Vault files, and every card or point must quote them or it is thrown away; Lyra can quiz by chat or call (server/src/srs.ts, study-gen.ts)

### Phase 5: voice and Android
- [x] Call history, optional transcripts and summaries (only when asked, fenced as untrusted), quiet hours (server/src/call-history.ts, calls.ts)
- [x] Android: app lock (the phone's screen lock, with a grace period and a hidden-from-screenshots window), update check (manual, notify-only), widget (three buttons), Quick Settings tile, haptics, offline cache. All built; compile and emulator-registration checked in CI, **not tried on a real phone**. Biometric prompts are the phone's own screen-lock prompt, so they follow whatever the phone offers
- [x] Offline: the web app keeps a trimmed, version-stamped copy of the last state and opens with it read-only when the server cannot be reached

### Phase 6: connectors, polish
- [x] Connector framework: ICS works (file and link, private addresses refused), Google and GitHub stay disabled and labeled until the owner supplies credentials (server/src/connectors.ts, calendar*.ts)
- [x] Command palette and keyboard shortcuts (server/src/palette.ts ranking, web/src/components/Palette.tsx)
- [x] Design pass: light and dark, reduced motion and keyboard reach checked in the browser run (screenshots 29 and 30), every control Tab reaches shows a focus ring

### Release
- [x] README, changelog, environment variables, rollback steps (docs/DEPLOY.md)
- [x] One version number everywhere: 2.1.0, set by scripts/set-version.mjs and enforced by server/test/version.test.ts
- [x] CI green on the branch (checks, Docker, Android build and emulator run)
- [x] Final report (in the pull request description / chat)

## Needs the owner, so it stays off or documented
- Permission to add the `unpdf` npm package (pure JavaScript, no native code) so the Vault can read PDF text. Without it PDFs are saved and found by name and tag, and the app says so
- A permanent Android signing key (owner creates and keeps it)
- Google OAuth client credentials for Gmail, Drive and Tasks (Calendar is built in 2.2 and needs only the owner's own client, see docs/GOOGLE.md) and any provider review
- A GitHub token or OAuth app for the GitHub connector
- Testing calls, notifications, biometrics and widgets on a real phone
- Trying real Mistral and OpenRouter responses (tests use a fake provider)
