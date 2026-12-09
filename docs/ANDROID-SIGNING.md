# Android signing

Android only installs an update over an app when both are signed with the **same key**. Until you make one,
every build is signed with a throwaway key, so each new APK needs the old app removed first.

**You make and keep the key. I never see it and it never goes in the repo.**

## One-time setup (about 5 minutes, on any computer with Java)

1. Make the key. Pick two passwords and write them down somewhere safe (a password manager):

   ```
   keytool -genkeypair -v -keystore uncooked.jks -alias uncooked -keyalg RSA -keysize 4096 -validity 10000
   ```

2. **Back up `uncooked.jks` somewhere that is not this computer** (cloud drive, USB stick). If it is lost,
   nobody can ever update the installed app again; you would have to uninstall and start over.

3. Turn it into text so GitHub can hold it:

   ```
   base64 -w0 uncooked.jks        # on a Mac: base64 -i uncooked.jks
   ```

4. On GitHub: repo → Settings → Secrets and variables → Actions → New repository secret. Add four:

   | Name | Value |
   |---|---|
   | `ANDROID_KEYSTORE_BASE64` | the long text from step 3 |
   | `ANDROID_KEYSTORE_PASSWORD` | the keystore password |
   | `ANDROID_KEY_ALIAS` | `uncooked` |
   | `ANDROID_KEY_PASSWORD` | the key password |

5. Run the **Android** workflow again. The log says "Signing with the permanent key", and the verify step prints
   the certificate fingerprint (SHA-256). Write that fingerprint down: every future build must show the same one.

## Moving over from the throwaway key

The first APK signed with your key can't install over one signed with the throwaway key. Uninstall the old app once
(your data is on the server, so nothing is lost), install the new one, and from then on updates install over it.

## What this does not do

- It does not make Play Store releases. That needs a Play developer account and an upload key.
- Nothing here has been tried with a real key yet, because only you can make one. The build falls back to the
  throwaway key whenever the secrets are missing, so adding them is safe to try: if the build fails, delete the
  secrets and it goes back to how it was.
