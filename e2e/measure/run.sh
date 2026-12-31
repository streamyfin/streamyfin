#!/usr/bin/env bash
# What a job of the measure plays on its emulator: run.sh LAUNCHER(on|off)
set -uo pipefail
launcher=$1
cd "$(dirname "$0")/../.."
out=$PWD/measure-out
mkdir -p "$out"
S=emulator-5554
python3 e2e/measure/sampler.py "$out" 2> "$out/sampler.err" &
sampler=$!

{ grep -E 'ram|cpu|gpu|lcd|disk' "$HOME/.android/avd/test.avd/config.ini"
  adb -s $S shell 'getprop ro.build.fingerprint; getprop ro.hardware.egl; dumpsys SurfaceFlinger | grep GLES; grep MemTotal /proc/meminfo; nproc; df -h /data; pidof com.google.android.tvlauncher'
} > "$out/guest-facts.txt" 2>&1

[ -n "${PROBE:-}" ] || adb -s $S install -r android/app/build/outputs/apk/release/app-release.apk || exit 1
if [ "$launcher" = off ]; then
  { echo "before: $(adb -s $S shell pidof com.google.android.tvlauncher)"
    adb -s $S shell pm disable-user --user 0 com.google.android.tvlauncher
    # Disabled while it is in front, the system starts it again at once for its activity: stopped after that.
    adb -s $S shell am force-stop com.google.android.tvlauncher
    sleep 3
    echo "after: $(adb -s $S shell pidof com.google.android.tvlauncher)"
    adb -s $S shell input keyevent HOME
    sleep 3
    echo "after Home: $(adb -s $S shell pidof com.google.android.tvlauncher)"
    adb -s $S shell pm list packages -d
  } 2>&1 | tee "$out/launcher.txt"
fi
for _ in 1 2 3 4 5 6; do
  adb -s $S reverse tcp:18096 tcp:18096
  sleep 5
  if adb -s $S reverse --list | grep -q tcp:18096; then break; fi
done
adb -s $S push e2e/measure/guest.sh /data/local/tmp/hb.sh
adb -s $S shell 'setsid sh /data/local/tmp/hb.sh </dev/null >/dev/null 2>&1 &'
adb -s $S shell 'mkdir -p /data/local/tmp/lc; setsid logcat -b all -v threadtime -f /data/local/tmp/lc/0.txt -r 16384 -n 20 </dev/null >/dev/null 2>&1 &'

if [ -n "${PROBE:-}" ]; then
  # The guest's loops have to outlive a lost transport, or a cut would hide itself.
  sleep 20; adb reconnect; sleep 10; adb kill-server; sleep 5; adb devices; sleep 15
  code=0
else
  python3 e2e/bench/maestro.py --device $S --flow e2e/suites/tv/flows/tv-smoke-launch.yml --timeout 300
  python3 -u e2e/measure/measure.py "$out"
  code=$?
fi

timeout 60 adb -s $S shell 'df -h /data; ls -la /data/local/tmp /data/local/tmp/lc; ps -A -o PID,PPID,ETIME,NAME | grep -E "adbd|logcat|tvlauncher|system_server"' > "$out/guest-end.txt" 2>&1
timeout 30 adb -s $S pull /data/local/tmp/hb.txt "$out/hb.txt"
timeout 100 adb -s $S pull /data/local/tmp/lc "$out/logcat"
kill "$sampler"
exit $code
