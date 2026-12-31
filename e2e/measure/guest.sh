# Runs inside the guest, detached from adb: one line a second, so a hole in it is a guest that stood still.
cd /data/local/tmp || exit 1
while true; do
  read -r up rest < /proc/uptime
  read -r load rest < /proc/loadavg
  mem=$(grep MemAvailable /proc/meminfo)
  echo "$(date +%s.%N) up=$up load=$load mem=${mem##*: } tvlauncher=$(pidof com.google.android.tvlauncher) app=$(pidof com.fredrikburmester.streamyfin) adbd=$(pidof adbd) system_server=$(pidof system_server)" >> hb.txt
  sleep 1
done
