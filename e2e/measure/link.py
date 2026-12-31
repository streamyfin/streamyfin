"""Which link to the emulator breaks during a long read: its adb pipe, or adbd over TCP through a port redirection.

Both are read in turn, in one emulator and on one machine, so a difference comes from the link. The count is the adb
server's own log: a sample of `adb devices` once a second misses most of these cuts.
"""

from __future__ import annotations

import glob
import json
import os
import subprocess
import sys
import time
from pathlib import Path

OUT = Path(sys.argv[1])
MINUTES = float(os.environ.get("LINK_MINUTES", "15"))
PIPE, TCP = "emulator-5554", "127.0.0.1:5600"
GUEST = "/data/local/tmp"
BLOB = f"{GUEST}/blob"
READS = {
    # What Maestro 2.8.0 runs at the end of every flow: the whole log, and one as short as after leave-player.
    "logcat": ["shell", "logcat -v time -d"],
    "logcat-short": ["shell", "logcat -v time -d -t 30"],
    # It pulls the app's APK at every launchApp that names no permission.
    "pull": ["pull", BLOB, "/tmp/blob"],
}
SMALL = "small buffer"


def adb(link: str, *arguments: str, timeout: float = 60) -> tuple[int, bytes]:
    try:
        result = subprocess.run(["adb", "-s", link, *arguments], capture_output=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        return 124, b""
    return result.returncode, result.stdout


def cuts() -> list[str]:
    text = Path(glob.glob(f"/tmp/adb.{os.getuid()}.log")[0]).read_text(errors="replace")
    return [line for line in text.splitlines() if "connection terminated" in line]


def ready(link: str, seconds: float = 20) -> bool:
    until = time.time() + seconds
    while time.time() < until:
        if adb(link, "shell", "echo alive", timeout=8)[1].strip() == b"alive":
            return True
        if link == TCP:
            subprocess.run(["adb", "connect", TCP], capture_output=True, timeout=20, check=False)
        time.sleep(0.5)
    return False


def spin(on: bool) -> None:
    """Two loops that keep both guest cores busy, as a film does."""
    if on:
        adb(PIPE, "shell", f"for n in 1 2; do setsid sh -c 'echo $$ >> {GUEST}/spin; while :; do :; done' </dev/null >/dev/null 2>&1 & done")
    else:
        adb(PIPE, "shell", f"while read -r p; do kill $p; done < {GUEST}/spin; rm -f {GUEST}/spin")


def fill(buffer: str, lines: int) -> None:
    """`log` keeps 1 KB of a message, and a new size empties the buffer: written after it."""
    adb(PIPE, "shell", f"logcat -G {buffer} -c; m=$(head -c 720 /dev/urandom | base64 -w 0); for w in 1 2; do (i=0; while [ $i -lt {lines // 2} ]; do log -t fill \"$i $m\"; i=$((i+1)); done) & done; wait", timeout=180)


def main() -> int:
    print(adb(PIPE, "emu", "redir", "add", "tcp:5600:5555"), flush=True)
    print(subprocess.run(["adb", "connect", TCP], capture_output=True, text=True, timeout=30, check=False).stdout, flush=True)
    links = [link for link in (PIPE, TCP) if ready(link)]
    print("links:", links, flush=True)
    adb(PIPE, "shell", f"head -c 48000000 /dev/urandom > {BLOB}")
    tally: dict[tuple, list[int]] = {}
    until, turn = time.time() + MINUTES * 60, 0
    with (OUT / "links.jsonl").open("a") as file:

        def read_once(arm: str, link: str, read: str, busy: bool) -> None:
            before, started = len(cuts()), time.time()
            code, out = adb(link, *READS[read])
            seconds = time.time() - started
            time.sleep(0.4)
            broken = [line.split(" : ", 1)[1] for line in cuts()[before:]]
            back = ready(link)
            file.write(json.dumps({"at": round(started, 2), "turn": turn, "busy": busy, "arm": arm, "read": read, "code": code, "bytes": len(out), "seconds": round(seconds, 2), "cuts": broken, "back": back}) + "\n")
            file.flush()
            count = tally.setdefault((arm, read, busy), [0, 0, 0, 0])
            count[0] += any(link in line for line in broken)
            count[1] += 1
            count[2] += code != 0
            count[3] = max(count[3], len(out))

        while time.time() < until:
            busy = turn % 2 == 1
            fill("16M", 3400)
            if busy:
                spin(True)
            # The order turns too: neither link always comes first.
            order = links if turn % 4 < 2 else links[::-1]
            for _ in range(2):
                for read in READS:
                    for link in order:
                        read_once("normal" if link == PIPE else "tcp", link, read, busy)
            fill("256K", 400)
            for _ in range(2):
                read_once(SMALL, PIPE, "logcat", busy)
            if busy:
                ready(PIPE)
                spin(False)
            turn += 1
    for (arm, read, busy), (cut, reads, failed, most) in sorted(tally.items()):
        print(f"link: {arm:12} {read:13} {'busy' if busy else 'idle'}: {cut} cuts, {failed} failed, of {reads} reads, {most} bytes at most", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
