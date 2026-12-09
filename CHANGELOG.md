# Changelog

## 2.2

**Google Calendar, for real**

- Sign in with Google once (**You → Lyra → Connections → Connect**) and your
  calendar shows on Today. Lyra knows what is on, title, time and place only
- Read only: Uncooked asks Google for `calendar.readonly` and nothing else.
  Gmail and Drive are not touched
- Your own Google credentials, set as `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET` on your server. Setup steps are in
  [docs/GOOGLE.md](docs/GOOGLE.md)
- The sign-in is locked with your `SECRET_KEY` and never sent to a device.
  **Disconnect** tells Google to cancel it, then forgets the calendar
- If Google ends the sign-in, the calendar says so, keeps what it had, and
  offers **Connect again**

**Fixed**

- An all-day event showed on the day after as well

## 2.1

A big one. Everything new is additive: your 2.0 data upgrades in place (a copy is
saved first) and the older app can still read it, see [docs/DEPLOY.md](docs/DEPLOY.md#rolling-back).

**Safer and steadier**

- Database upgrades are numbered and tested, with a copy of your data saved
  before each one
- Backups in Supabase are now locked with your `SECRET_KEY`, checked before
  anything is restored, and refuse to overwrite your data if the copy is damaged
- Spending is recorded per request, with a warning before your cap and a
  breakdown by model under **You → Setup**
- Limits on how fast chat, uploads and voice can be used, and a short pause on
  pairing after too many wrong codes
- Text from files, calendars and websites is treated as information, never as
  instructions to Lyra

**Smarter**

- **Memory:** kinds and categories, where each memory came from, expiry,
  search, editing, and a switch for whether Lyra saves things by herself, asks
  first, or never does
- Lyra only sees the tasks and notes that matter to what you are asking, and
  says how many she left out
- **Plans you approve:** for anything bigger than adding a task, Lyra writes the
  steps, you say yes, she does them, checks each one, and can undo. Deleting
  always asks
- **Auto model pick:** off by default. When on, she may pick a cheaper model from
  a pool you choose, and shows why

**Organised**

- **Spaces:** School, Work and Home apart, each with its own tasks and
  instructions for Lyra
- **Automations:** "when this, do that", with quiet hours and a history. They start off
- **Cooked Meter 2.0:** explains itself, an **Uncook me** plan, can be turned off
- **Today** shows progress, what is next by urgency, and the week ahead
- **Vault:** keep DOCX, text, Markdown and image files. Search inside them, tag them and
  see which file an answer came from
- **School:** classes, assignments, exams and weighted grades ("what do I need
  on the final?"). A syllabus scan finds deadlines and grading weights and shows
  the line it read them from. Nothing is added until you say so
- **Study:** flashcards, spaced repetition, quizzes and exam plans made only from
  your own files, with every card quoting where it came from. Lyra can quiz you
  by text or on a call
- **Calendar:** add an `.ics` file or a calendar link and it shows on Today. Links to
  private addresses are refused. Google and GitHub are listed but stay off

**Calls**

- **Call history** with what was said, and a short summary only when you ask
- **Quiet hours:** no daily call or automation rings during them; a held rundown is
  posted in the chat instead

**Around the app**

- **Command palette** (`Ctrl/⌘ K`) and keyboard shortcuts on computers
- **Offline:** the app opens with what it last saw and says so, then catches up
- Small vibrations on phones, with a switch
- Light and dark and reduced motion checked, and every control reachable by keyboard

**Android**

- **App lock** with your phone's screen lock; hides the app from screenshots
  and recent apps while on
- **Update check** that only looks when you tap and only opens the release page
- A **Call Lyra** quick settings tile and a home screen **widget**
- Built and checked on an emulator, but not yet tried on a real phone

Updating on Android: the app version number goes up (versionCode `20100`), so an
APK signed with the same key installs over the old one. If you have been using the
throwaway-key builds, remove the old app first.

## 2.0

- **All-new look.** Purple sky, liquid glass, light and dark following your
  device, on the web app and the Android screens, plus a new icon
- **New layout:** Today, Lyra (the chat), List and You. Choose which one opens
  first under You → Devices
- **Lyra texts like a person:** short, casual messages, a few in a row
- Admin is now called **You**
- Search on your list

Updating on Android: remove the old app first, install the new one, then pair
again. Your data stays on your server.

## 1.0

New

- **Cooked meter.** The orb and a bar warm up as things pile up, from
  Uncooked to Burnt, with an "Uncook me" button when it gets bad
- **Lock in.** A focus timer; Lyra calls you when it is over
- **Morning rundown.** Turn it on and she calls each day with what's due
- **Reminders** before things are due, as a text from her and a buzz
- **Repeating tasks:** daily, weekdays, weekly, monthly
- **Memory.** She remembers what you tell her to; read and delete it in Admin
- **Voice notes** in the message box
- **Android:** share text or photos to Lyra from other apps, long-press the icon
  for Call, Lock in and Your list, and reminder notifications
- **Backup:** download your data from Admin
- A free public address in one double-click (`go-online-windows.bat`)
- Run it with no computer of yours: on Northflank or Render's free tier, with
  your data kept in Supabase
- A server that is set up wrong now says why, in the browser and in the Android
  app, instead of just not starting

Changed

- A cleaner look: Admin split into Lyra, Setup and Devices; better phone layout
- Only a proxy on the same machine or private network is believed about who is
  calling, which matters once the app has a public address

Updating from the alpha: your data carries over. On Android, remove the alpha app
first, then install 1.0 and pair again.

Known limits: tested with stand-ins for Mistral, OpenRouter and Supabase and on
an Android emulator, not with real keys, a real Render deploy or a real phone.

## Alpha 0.1 (0.1.0-alpha)

First alpha.

- Texting-style chat with Lyra, with photo support
- Task list she fills in from texts and photos, with undo
- Voice calls to Lyra
- Lyra can ring you: call screen in the app, buzzing notification when closed
- Mistral and OpenRouter keys, model picker, spending cap
- Paired devices with live sync, no accounts
- Android app (APK): full-screen ringing with your ringtone, even when closed
- Installable on Mac and Windows from the browser

Known limits: tested with a stand-in for Mistral and OpenRouter and on an
Android emulator, not yet with real keys or on a real phone.
