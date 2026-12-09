#!/usr/bin/env bash
# Installs the app on an Android emulator, connects it to a real server on this
# machine, and checks that a call rings, can be answered and can be declined.
# Usage (after `npm ci && npm run build`): bash scripts/android-smoke.sh app-debug.apk [release.apk]
set -eu

APK="$1"
RELEASE="${2:-}"
API="${ANDROID_API:-34}"
APP=com.jfredeluxe.uncooked
SERVER=http://127.0.0.1:8787
OUT="${OUT:-smoke}"
SDK="${ANDROID_HOME:-$ANDROID_SDK_ROOT}"
export PATH="$SDK/cmdline-tools/latest/bin:$SDK/platform-tools:$SDK/emulator:$PATH"
mkdir -p "$OUT"
# GitHub's runners point avdmanager and the emulator at different folders unless told.
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
mkdir -p "$ANDROID_AVD_HOME"
# Leave nothing running behind, or the CI step never finishes.
cleanup() { kill $(jobs -p) 2>/dev/null || true; timeout 20 adb kill-server >/dev/null 2>&1 || true; }
trap cleanup EXIT

say() { echo "== $*"; }
shot() { timeout 30 adb exec-out screencap -p > "$OUT/$1.png" || true; }
screen_xml() { timeout 40 adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 && timeout 20 adb exec-out cat /sdcard/ui.xml; }
fail() {
  echo "FAILED: $*"
  shot failure
  timeout 30 adb logcat -d -t 400 > "$OUT/logcat.txt" || true
  tail -20 "$OUT/emulator.log" 2>/dev/null || true
  tail -20 "$OUT/server.log" 2>/dev/null | grep -vE '[A-Z0-9]{4}-[A-Z0-9]{4}' || true
  echo "Resumed:"; timeout 20 adb shell dumpsys activity activities | grep ResumedActivity | head -3 || true
  echo "Power:"; timeout 20 adb shell dumpsys power | grep mWakefulness= || true
  echo "Notifications:"; timeout 20 adb shell dumpsys notification --noredact | grep -E "NotificationRecord.*$APP" | cut -c1-220 || true
  echo "Calls:"; api "$SERVER/api/calls" || true; echo
  echo "App log:"; timeout 30 adb logcat -d | grep -E "Uncooked|AndroidRuntime|ForegroundService" | tail -40 || true
  echo "On screen:"; screen_xml | grep -oE '(text|content-desc)="[^"]+"' | head -30 || true
  grep -E "Uncooked|AndroidRuntime|$APP" "$OUT/logcat.txt" | tail -60 || true
  exit 1
}
# eventually <seconds> <description> <command...>
eventually() {
  local limit=$1 what=$2; shift 2
  for _ in $(seq "$limit"); do
    if "$@"; then echo "ok: $what"; return 0; fi
    sleep 1
  done
  fail "$what"
}

say "Starting an Android $API emulator"
IMAGE="system-images;android-$API;google_apis;x86_64"
yes | sdkmanager --licenses >/dev/null 2>&1 || true
sdkmanager emulator platform-tools "$IMAGE" >/dev/null
echo "ok: image installed"
echo no | avdmanager create avd -n smoke -k "$IMAGE" -d pixel_6 --force >/dev/null
emulator -avd smoke -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect > "$OUT/emulator.log" 2>&1 &
EMULATOR=$!
sleep 10
kill -0 $EMULATOR 2>/dev/null || fail "the emulator exited straight away"
timeout 300 adb wait-for-device || fail "the emulator never connected"
timeout 600 bash -c 'until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d "\r")" = 1 ]; do sleep 3; done'
sleep 15

say "Starting the server"
DATA_DIR="$(mktemp -d)" PORT=8787 npm start > "$OUT/server.log" 2>&1 &
eventually 60 "server is up" curl -sf -o /dev/null "$SERVER/api/health"
sleep 2
CODE=$(grep -oE '\b[A-Z0-9]{4}-[A-Z0-9]{4}\b' "$OUT/server.log" | head -1)
TOKEN=$(curl -si -X POST "$SERVER/api/pair" -H 'content-type: application/json' \
  -d "{\"code\":\"$CODE\",\"name\":\"emulator\"}" | tr -d '\r' | sed -n 's/.*lyra_session=\([^;]*\).*/\1/p' | head -1)
[ -n "$TOKEN" ] || fail "could not pair"
api() { curl -sf -H "cookie: lyra_session=$TOKEN" -H 'content-type: application/json' "$@"; }

if [ -n "$RELEASE" ]; then
  say "Opening the APK that people download"
  adb install -r "$RELEASE" >/dev/null
  adb shell am start -W -n $APP/.MainActivity >/dev/null
  setup_screen() { screen_xml | grep -q "Type your server"; }
  eventually 40 "the release app opens to its setup screen" setup_screen
  shot 0-setup
  adb uninstall $APP >/dev/null
fi

say "Installing the app"
adb install -r "$APK" >/dev/null
adb shell pm grant $APP android.permission.POST_NOTIFICATIONS
adb shell appops set $APP USE_FULL_SCREEN_INTENT allow || true
adb shell dumpsys deviceidle whitelist +$APP >/dev/null || true
adb logcat -c || true

adb shell settings put system screen_off_timeout 600000

say "Opening it"
adb shell am start -W -n $APP/.MainActivity --es server http://10.0.2.2:8787 --es token "$TOKEN" --ez ringing true >/dev/null
sleep 12
shot 1-app
app_loaded() { screen_xml | grep -qE 'Wake Lyra up|Message Lyra'; }
eventually 60 "the app shows the chat" app_loaded
shot 1-app
service_running() { adb shell dumpsys activity services $APP | grep -q 'CallService'; }
eventually 20 "the call service is running" service_running

away() { ! adb shell dumpsys activity activities | grep ResumedActivity | grep -q "$APP/.MainActivity"; }
asleep() { adb shell dumpsys power | grep -qE "mWakefulness=(Asleep|Dozing)"; }
ring() {
  adb shell input keyevent KEYCODE_HOME
  eventually 30 "the app is in the background" away
  adb shell input keyevent KEYCODE_SLEEP
  eventually 30 "the screen is off" asleep
  sleep 2
  api -X POST "$SERVER/api/calls" -d "{\"reason\":\"$1\",\"inSeconds\":3}" >/dev/null
}
call_screen() { screen_xml | grep -q 'is calling you'; }
posted() { adb shell dumpsys notification --noredact | grep -E "NotificationRecord.*$APP" | grep -q 'channel=calls\|id=2'; }
tap() {
  local box
  box=$(screen_xml | tr '>' '\n' | grep "content-desc=\"$1\"" | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | head -1)
  [ -n "$box" ] || fail "no $1 button"
  read -r x1 y1 x2 y2 <<< "$(echo "$box" | grep -oE '[0-9]+' | tr '\n' ' ')"
  adb shell input tap $(((x1 + x2) / 2)) $(((y1 + y2) / 2))
}
said() { api "$SERVER/api/state" | grep -qF "$1"; }
quiet() { api "$SERVER/api/calls" | grep -q '"ringing":null'; }

say "Ringing with the app closed and the screen off"
ring "your econ quiz"
eventually 30 "a call notification is posted" posted
eventually 30 "the full-screen call appears" call_screen
shot 2-ringing

say "Answering"
tap Answer
eventually 30 "the server sees it answered" said "calling about your econ quiz"
eventually 15 "it stops ringing" quiet
sleep 6
shot 3-answered

say "Ringing again, then declining"
ring "rent"
eventually 30 "the full-screen call appears" call_screen
tap Decline
eventually 30 "the server sees it declined" said "I was calling about rent"

adb logcat -d > "$OUT/logcat.txt" || true
if grep -A8 "FATAL EXCEPTION" "$OUT/logcat.txt" | grep -q "$APP"; then fail "the app crashed"; fi
say "All checks passed"
