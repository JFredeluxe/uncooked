# Google Calendar

Sign in with Google once and your calendar shows on **Today**. Lyra also knows
what is on (title, time and place only).

- **Read only.** Uncooked asks Google for one permission, `calendar.readonly`.
  It can never add, change or delete anything in your calendar.
- **Only your main calendar.** Gmail, Drive and your other Google data are not
  part of this.
- **Your own Google project.** Nothing is shared with anyone else. You make the
  sign-in credentials, so only your server can use them.

If you only want events on Today and don't want to set this up, the secret
"iCal" link works with no sign-in. See **You → Lyra → Connections**.

## Set it up (about 10 minutes, once)

1. Open the [Google Cloud console](https://console.cloud.google.com/) and make a
   project, or pick one you already have.
2. **APIs & Services → Library**, search **Google Calendar API**, press **Enable**.
3. **Google Auth Platform → Branding.** Give it any app name (Uncooked is fine)
   and your email. Under **Audience**, choose **External**.
4. **Audience → Publish app → In production.** This matters: while the app is
   left in **Testing**, Google ends the sign-in after **7 days** and you would
   have to connect again every week. You do not need to submit it for
   verification. For one person, the "Google hasn't verified this app" warning
   on the sign-in page is expected: press **Advanced**, then **Go to
   Uncooked (unsafe)**. It is your own app.
5. **Data Access → Add or remove scopes**, add
   `https://www.googleapis.com/auth/calendar.readonly` and save.
6. **Clients → Create client → Web application.**
   Under **Authorized redirect URIs** add exactly:

   ```
   https://YOUR-ADDRESS/api/connectors/google/callback
   ```

   `YOUR-ADDRESS` is the `https` address you open Uncooked at. No trailing
   slash, and it has to match letter for letter, or Google refuses with
   `redirect_uri_mismatch`.
7. Google shows a **Client ID** and a **Client secret**. The secret is shown
   once, so copy it somewhere safe now.
8. Add them to your host as environment variables, **never** in the repo and
   never in a chat:

   | Variable | Value |
   | --- | --- |
   | `GOOGLE_CLIENT_ID` | the Client ID |
   | `GOOGLE_CLIENT_SECRET` | the Client secret |

   On Northflank: your service → **Environment → Runtime variables**, add both,
   save. The service restarts by itself. On Render, Docker or your own
   computer, put them where `SECRET_KEY` lives.
9. Open Uncooked → **You → Lyra → Connections → Connect**. Pick your Google
   account and allow it to see your calendar. You land back in Uncooked and the
   events show on Today.

`PUBLIC_URL` is picked up on Northflank and Render. Anywhere else, set it to
your `https` address too, so the server knows what to tell Google.

## What gets stored

- Your Google **refresh token** is locked with your `SECRET_KEY`, the same way
  your calendar links and API keys are. It is never sent to a device, never
  shown, and never written to a log.
- The **client secret** only lives in your host's environment.
- Events are copied (title, time, place, a short note) so Today works offline,
  and refreshed every few hours and when you press **Refresh**. About 90 days
  ahead and one day back are read.
- Cancelled events and ones you declined are left out.

## Signing in safely

The sign-in uses a one-time random code (`state`) and PKCE, because Google's
reply arrives from another website and can't carry your Uncooked login. A
reply that doesn't match the sign-in you started is refused. The page it
shows reflects nothing it was sent.

On the Android app, the Google page opens in your browser (Google doesn't
allow sign-in inside an app's embedded page). When it says **Connected**, go
back to the app.

## Disconnecting

**You → Lyra → Connections → Disconnect.** Uncooked tells Google to cancel the
sign-in, then forgets the calendar and its events. If Google can't be reached
at that moment, it is still removed here, and you can finish the job at
[myaccount.google.com/permissions](https://myaccount.google.com/permissions)
by removing Uncooked.

## When something goes wrong

| What you see | What it means |
| --- | --- |
| Connect is missing, "Needs: …" | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` or `PUBLIC_URL` isn't set yet |
| `redirect_uri_mismatch` at Google | The address in step 6 doesn't match the one you open Uncooked at |
| "Access blocked" or "app not verified" with no way forward | In step 3, choose **External**, and add yourself under **Test users** if you left it in Testing |
| "Google didn't accept this server's client ID or secret" | Copy them again from **Clients** in Google. A secret can't be viewed again, so make a new one if it was lost |
| "Connect again" on the calendar | Google ended the sign-in (you removed access, the password changed, or the app was in Testing for 7 days). Press **Connect again** |
| "…or the Calendar API is switched off in your Google Cloud project" | Step 2 |
| Sign-in works, no events | Only your **primary** calendar is read. Other calendars: share them to it, or add their secret iCal link |

## Limits

- Your primary calendar only, one or more Google accounts (up to 12 calendars in
  total across everything).
- Read only, no notifications from Google, and a few hours' delay on changes.
- Repeating events are expanded by Google, so each one shows on its own day.
