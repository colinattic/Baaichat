#!/usr/bin/env bash
# Build a private, debug-signed preview using only the official Android SDK command-line tools.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
: "${SDK:?Set ANDROID_HOME to an installed Android SDK}"
TOOLS="$SDK/build-tools/36.0.0"
PLATFORM="$SDK/platforms/android-36/android.jar"
OUT="$PWD/app/build/preview"
mkdir -p "$OUT/classes" "$OUT/dex" "$OUT/compiled" "$OUT/res"
# Use preview label without changing the release resources.
cp -R app/src/main/res/. "$OUT/res/"
cp app/src/debug/res/values/strings.xml "$OUT/res/values/preview.xml"
sed -i '/name="app_name"/d' "$OUT/res/values/strings.xml"
"$TOOLS/aapt2" compile --dir "$OUT/res" -o "$OUT/compiled/resources.zip"
sed 's/<manifest /<manifest package="com.baaichat.app.preview" /' app/src/main/AndroidManifest.xml > "$OUT/AndroidManifest.xml"
"$TOOLS/aapt2" link -I "$PLATFORM" --manifest "$OUT/AndroidManifest.xml" --min-sdk-version 26 --target-sdk-version 36 --version-code 1 --version-name 0.1.0-preview --debug-mode -o "$OUT/base.apk" "$OUT/compiled/resources.zip"
if command -v javac >/dev/null; then
  javac --release 8 -classpath "$PLATFORM" -d "$OUT/classes" app/src/main/java/com/baaichat/app/PreviewActivity.java
else
  : "${ECJ_JAR:?Install a JDK or set ECJ_JAR to an Eclipse Java compiler JAR}"
  java -jar "$ECJ_JAR" -source 8 -target 8 -bootclasspath "$PLATFORM" -proc:none -d "$OUT/classes" app/src/main/java/com/baaichat/app/PreviewActivity.java
fi
"$TOOLS/d8" --lib "$PLATFORM" --min-api 26 --output "$OUT/dex" "$OUT/classes/com/baaichat/app/"*.class
(cd "$OUT/dex" && zip -q "$OUT/base.apk" classes.dex)
"$TOOLS/zipalign" -f -p 4 "$OUT/base.apk" "$OUT/aligned.apk"
KEY="${BAAICHAT_PREVIEW_KEYSTORE:-$HOME/.android/baaichat-preview-debug.keystore}"
mkdir -p "$(dirname "$KEY")"
if [ ! -f "$KEY" ]; then
  umask 077
  keytool -genkeypair -keystore "$KEY" -alias preview -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 365 -dname 'CN=BaaiChat Private Preview' >/dev/null 2>&1
fi
"$TOOLS/apksigner" sign --ks "$KEY" --ks-key-alias preview --ks-pass pass:android --key-pass pass:android --out "$OUT/BaaiChat-Android-Preview.apk" "$OUT/aligned.apk"
"$TOOLS/apksigner" verify --verbose "$OUT/BaaiChat-Android-Preview.apk"
"$TOOLS/aapt2" dump badging "$OUT/BaaiChat-Android-Preview.apk"
