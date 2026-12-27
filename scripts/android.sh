#!/usr/bin/env bash
# Builds the Android app. Usage: npm run android:dev (phone over USB) | npm run android:apk (debug APK).
set -euo pipefail
cd "$(dirname "$0")/.."

# Gradle runs on the JDK that Android Studio ships (21) unless JAVA_HOME is already set.
STUDIO_JDK="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
if [[ -z "${JAVA_HOME:-}" && -x "$STUDIO_JDK/bin/java" ]]; then export JAVA_HOME="$STUDIO_JDK"; fi
if [[ -z "${JAVA_HOME:-}" ]]; then
  echo "Set JAVA_HOME to a JDK 21, or install Android Studio (it ships one)." >&2
  exit 1
fi
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"

echo "› Building the web bundle"
npx vite build -c vite.android.config.ts --logLevel warn
echo "› Copying it into the Android project"
npx cap sync android

case "${1:-}" in
  dev)
    # Installs and opens the app on a phone connected over USB (or a running emulator).
    npx cap run android
    ;;
  apk)
    echo "› Building the debug APK"
    (cd android && ./gradlew --quiet assembleDebug)
    mkdir -p release/android
    cp android/app/build/outputs/apk/debug/app-debug.apk release/android/tally-debug.apk
    echo "✓ release/android/tally-debug.apk"
    ;;
  *)
    echo "Usage: scripts/android.sh dev|apk" >&2
    exit 1
    ;;
esac
