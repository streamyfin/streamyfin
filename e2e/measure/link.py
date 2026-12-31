"""Does a long read break the adb link of the emulator while a film's worth of data comes the other way?

Three arms in turn, in one emulator: the traffic through `adb reverse` as the nightly has it, the same traffic straight
from the host's address, and both over adbd's TCP port. Cuts are counted in the adb server's own log.
"""

from __future__ import annotations

import glob
import json
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

OUT = Path(sys.argv[1])
MINUTES = float(os.environ.get("LINK_MINUTES", "10"))
PIPE, TCP = "emulator-5554", "127.0.0.1:5600"
PORT = 19000
GUEST = "/data/local/tmp"
BLOB = f"{GUEST}/blob"
READS = {"none": ["shell", "sleep 1"], "logcat": ["shell", "logcat -v time -d"], "pull": ["pull", BLOB, "/tmp/blob"]}
# The arm: the link read, and the address the guest takes its traffic from.
ARMS = {"reverse": (PIPE, "127.0.0.1", 19001), "direct": (PIPE, "10.0.2.2", PORT), "tcp": (TCP, "127.0.0.1", 19002)}
sent = [0]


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


def serve() -> None:
    """Sends 16 MB to whoever connects, as fast as it is taken."""
    server = socket.create_server(("127.0.0.1", PORT))
    chunk = os.urandom(65536)

    def send(client: socket.socket) -> None:
        with client:
            try:
                for _ in range(256):
                    client.sendall(chunk)
                    sent[0] += len(chunk)
            except OSError:
                pass

    while True:
        threading.Thread(target=send, args=(server.accept()[0],), daemon=True).start()


def tunnel(link: str, port: int) -> None:
    """A cut takes the reverse with it."""
    if f"tcp:{port}".encode() not in adb(link, "reverse", "--list")[1]:
        adb(link, "reverse", f"tcp:{port}", f"tcp:{PORT}")


def traffic(on: bool, host: str = "", port: int = 0) -> None:
    if on:
        loop = f"echo $$ > {GUEST}/traffic; while :; do nc {host} {port} > /dev/null || sleep 0.2; done"
        adb(PIPE, "shell", f"setsid sh -c '{loop}' </dev/null >/dev/null 2>&1 &")
    else:
        adb(PIPE, "shell", f"kill -9 -- -$(cat {GUEST}/traffic); rm -f {GUEST}/traffic")


def main() -> int:
    threading.Thread(target=serve, daemon=True).start()
    print(adb(PIPE, "emu", "redir", "add", "tcp:5600:5555"), flush=True)
    print(subprocess.run(["adb", "connect", TCP], capture_output=True, text=True, timeout=30, check=False).stdout, flush=True)
    arms = [arm for arm, (link, *_) in ARMS.items() if ready(link)]
    print("links:", arms, flush=True)
    adb(PIPE, "shell", f"head -c 48000000 /dev/urandom > {BLOB}")
    adb(PIPE, "shell", "logcat -G 16M -c; m=$(head -c 720 /dev/urandom | base64 -w 0); for w in 1 2; do (i=0; while [ $i -lt 1700 ]; do log -t fill \"$i $m\"; i=$((i+1)); done) & done; wait", timeout=180)
    tally: dict[tuple, list[float]] = {}
    until, turn = time.time() + MINUTES * 60, 0
    with (OUT / "links.jsonl").open("a") as file:
        while time.time() < until:
            for step in range(len(arms)):
                arm = arms[(step + turn) % len(arms)]
                link, host, port = ARMS[arm]
                traffic(True, host, port)
                for _ in range(2):
                    for read, command in READS.items():
                        if port != PORT:
                            tunnel(link, port)
                        time.sleep(0.5)
                        before, started, moved = len(cuts()), time.time(), sent[0]
                        code, out = adb(link, *command)
                        seconds, moved = time.time() - started, sent[0] - moved
                        time.sleep(0.4)
                        broken = [line.split(" : ", 1)[1] for line in cuts()[before:]]
                        back = ready(link)
                        file.write(json.dumps({"at": round(started, 2), "turn": turn, "arm": arm, "read": read, "code": code, "bytes": len(out), "seconds": round(seconds, 2), "sent": moved, "cuts": broken, "back": back}) + "\n")
                        file.flush()
                        count = tally.setdefault((arm, read), [0, 0, 0, 0, 0])
                        for i, value in enumerate((any(link in line for line in broken), 1, code != 0, moved / 1e6, seconds)):
                            count[i] += value
                ready(PIPE)
                traffic(False)
            turn += 1
    for (arm, read), (cut, reads, failed, moved, seconds) in sorted(tally.items()):
        print(f"link: {arm:8} {read:7}: {cut} cuts, {failed} failed, of {reads} reads; {moved / seconds:.0f} MB/s to the guest meanwhile", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
