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

## Full-screen production preparation
The release-only manifest now launches a Trusted Web Activity using Android Browser Helper 2.8.0. The debug APK still uses the previous Custom Tabs launcher. Target SDK 36; no native permissions or JavaScript bridge; no verified incoming web-link intent filters or native notification delegation yet. Those must be reviewed on devices.

For the Play distribution build, run `gradle :app:bundleRelease :app:lintRelease` with the toolchain above. Configure signing in Android Studio or a protected CI signing environment; the project does not ship a signing key. Never upload a debug-signed APK to Play. Do not publish a debug certificate on the live site.

The production service has an opt-in association endpoint `https://www.baaichat.com/.well-known/assetlinks.json`. Its default state is HTTP 404. Only after confirming the permanent `com.baaichat.app` release package and owner-controlled Google Play App Signing certificate, set `BAAICHAT_ANDROID_CERT_SHA256` to its colon-separated SHA-256 fingerprint and `BAAICHAT_ANDROID_ASSOCIATION_ENABLED=true` in Render. This is a public certificate fingerprint, not a private key. It authorizes the exact package/certificate pair on www.baaichat.com only. The app will fall back to a visible browser tab until the browser verifies the association.

The web app has standalone display metadata and 192px/512px/maskable PNG icons, so it can be installed from a supported Android browser as a separate full-screen web app. The existing call-alert worker remains notification-only; no offline cache of account data or private messages is added. Browser-based call alerts still require browser permission and authenticated call subscription; native/background behavior requires device testing.
