#!/usr/bin/env bash
# What the tier 1 job plays on its emulator, once the APK is built and the throwaway server is up:
#   e2e/suites/tier1-android.sh phone|tv [apk]
# A flow that fails stops there. The playback cases all run, so one night says which of them fail.
set -euo pipefail

device=${1:?usage: tier1-android.sh phone|tv [apk]}
apk=${2:-android/app/build/outputs/apk/release/app-release.apk}
serial=${ANDROID_SERIAL:-emulator-5554}
cd "$(dirname "$0")/../.."

flow() {
  local file=$1
  shift
  echo "::group::$file"
  python3 e2e/bench/maestro.py --device "$serial" --flow "e2e/suites/$file" --timeout 300 "$@"
  echo "::endgroup::"
}

failed=0
play() {
  echo "::group::playback $*"
  python3 e2e/suites/playback/run.py --device "$serial" --kind "$device" "$@" || failed=1
  echo "::endgroup::"
}

adb -s "$serial" install -r "$apk"
# A TV that has just booted can drop the tunnel it was given: asked for again until it is listed.
for _ in 1 2 3 4 5 6; do
  adb -s "$serial" reverse tcp:18096 tcp:18096
  sleep 5
  if adb -s "$serial" reverse --list | grep -q tcp:18096; then break; fi
done
adb -s "$serial" reverse --list | grep tcp:18096

case $device in
  phone)
    flow cast/flows/smoke-launch.yml
    flow cast/flows/output-sheet-fake-receivers.yml --syncplay
    flow login/flows/browser-quick-connect-android.yml --syncplay --env USERNAME=syncplay-guest
    play
    ;;
  tv)
    flow tv/flows/tv-smoke-launch.yml
    # The first case signs in and the others keep its session.
    play --engine mpv --controls classic
    play --engine exoplayer --controls classic --signed-in
    play --engine mpv --controls native --signed-in
    play --engine exoplayer --controls native --signed-in
    ;;
  *)
    echo "unknown device: $device" >&2
    exit 2
    ;;
esac
exit "$failed"
