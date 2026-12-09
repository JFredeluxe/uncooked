# Changelog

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
