# BaaiChat Android preview

This Android project opens the existing production website in a browser custom tab (or the default browser if custom tabs are unsupported). It does not replace the server or database, copy credentials into an Android WebView, or add native network/JavaScript bridges. Camera, microphone, media selection, and sign-in are handled by the browser.

## Build
Use JDK 17 or 21, Android SDK platform 36 and build tools 36.0.0, and Gradle 8.13. Run `gradle :app:assembleDebug :app:lintDebug` in this directory. The debug package is `com.baaichat.app.preview` with label BaaiChat Preview. The APK is in `app/build/outputs/apk/debug/`. It is for private testing, not Play Store submission. Install on Android 8 or later with a custom-tabs-capable browser installed and up to date.

## Before release
- Confirm the permanent application ID and establish protected release signing/Play App Signing.
- Integrate a Trusted Web Activity before public release. Publish the production signing certificate's SHA-256 fingerprint in the site's `/.well-known/assetlinks.json` and verify the relationship. Do NOT publish a debug certificate. The current preview intentionally displays the browser address bar; it is not a full-screen TWA yet.
- Verify Android navigation, new account creation, existing sign-in, photos, encrypted messaging and key persistence, audio, video calls, permissions and downloads on physical devices. Browser storage/keys might differ if another browser was previously used. No native-background calling, push notification delegation, or offline messaging is implemented by this shell.
- Complete security and privacy review, email provider setup, 2FA and Google Play account/data-safety requirements before public distribution.
- Never add release signing keys, API credentials or user records to this repository.

### Private test build without Gradle
Run `ANDROID_HOME=/path/to/sdk ./build-preview.sh` with the SDK tools above, a JDK (or the Eclipse compiler JAR supplied with `ECJ_JAR`), `zip` and `keytool`. This produces `app/build/preview/BaaiChat-Android-Preview.apk` and verifies its signature and package metadata. The preview is debug-signed with a local key, not a production signing key. Keep the preview key private; if rebuilding with a different key, existing preview installations may need to be uninstalled first.
