"""Three ways to reach the TV emulator, turn about on the same native MPV case, to see which one adb does not lose.

The case is run_case of suites/playback/run.py, unchanged. A cut is a line of the adb server's own log, in the name of
the link the case used. What each arm really did is measured too: the bytes of every connection of the adb server.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from bench import devices
from bench.config import Account
from bench.devices import AndroidDevice
from bench.jellyfin import JellyfinClient
from suites.playback import run as playback
from suites.syncplay import maestro_env

PIPE, TCP = "emulator-5554", "127.0.0.1:5600"
PORTS = {PIPE: 5555, TCP: 5600}
GUEST = "/data/local/tmp"
OUT = Path(sys.argv[1])
ADB_LOG = Path(os.environ.get("ADB_SERVER_LOG", f"/tmp/adb.{os.getuid()}.log"))
JOB_START = float(os.environ["JOB_START"])
SOFT = JOB_START + float(os.environ.get("SOFT_MINUTES", "65")) * 60
HARD = JOB_START + float(os.environ.get("HARD_MINUTES", "68")) * 60
CHECK = bool(os.environ.get("CHECK"))
SLOT = int(re.sub(r"\D", "", os.environ.get("SLOT", "1")) or 1)


@dataclass(frozen=True)
class Arm:
    link: str
    buffer: str = "16M"
    permissions: bool = False
    # logd counts its size compressed, and what Maestro writes there, the screen it reads, is nine tenths of the log and
    # packs very well: 256K still held 3.3 MB. So its tag is silenced too.
    maestro_log: bool = True


ARMS = {"normal": Arm(PIPE), "tcp": Arm(TCP), "less": Arm(PIPE, buffer="256K", permissions=True, maestro_log=False)}
# Every order of the three, so that each arm comes after each other one as often.
ORDERS = [order.split() for order in ("normal tcp less", "less tcp normal", "tcp less normal", "normal less tcp", "less normal tcp", "tcp normal less")]
# What `all: allow`, Maestro's default, ends up granting on API 36: named, so that it need not read them in the APK.
PERMISSIONS = "- launchApp:\n    permissions:\n" + "".join(f"      {name}: allow\n" for name in ("location", "camera", "microphone", "notifications"))


def adb(link: str, *arguments: str, timeout: float = 30) -> tuple[int, str]:
    try:
        result = subprocess.run(["adb", "-s", link, *arguments], capture_output=True, text=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        return 124, "timeout"
    return result.returncode, (result.stdout + result.stderr).strip()


def note(kind: str, **data) -> None:
    line = json.dumps({"at": round(time.time(), 3), "kind": kind, **data})
    print("measure:", line, flush=True)
    with (OUT / "cases.jsonl").open("a") as file:
        file.write(line + "\n")


def cuts() -> list[str]:
    return [line for line in ADB_LOG.read_text(errors="replace").splitlines() if "connection terminated" in line]


class Traffic(threading.Thread):
    """Bytes the adb server has sent to and received from the emulator, by the port of the link."""

    def __init__(self) -> None:
        super().__init__(daemon=True)
        self.totals: dict[int, list[int]] = defaultdict(lambda: [0, 0])
        self.seen: dict[str, tuple[int, int]] = {}
        self.lock = threading.Lock()

    def read(self) -> dict[int, tuple[int, int]]:
        with self.lock:
            text = subprocess.run(["ss", "-tinHO", "state", "established", "( dport = :5555 or dport = :5600 )"], capture_output=True, text=True, timeout=10, check=False).stdout
            for line in text.splitlines():
                ends = re.search(r"\S+:\d+\s+\S+:(5555|5600)\b", line)
                if not ends:
                    continue
                # Left out by ss while they are 0.
                now = tuple(int(found.group(1)) if (found := re.search(rf"\b{name}:(\d+)", line)) else 0 for name in ("bytes_sent", "bytes_received"))
                before = self.seen.get(ends.group(0), (0, 0))
                before = before if now[0] >= before[0] and now[1] >= before[1] else (0, 0)
                for way in (0, 1):
                    self.totals[int(ends.group(1))][way] += now[way] - before[way]
                self.seen[ends.group(0)] = now
            return {port: tuple(values) for port, values in self.totals.items()}

    def run(self) -> None:
        with (OUT / "bytes.tsv").open("a", buffering=1) as file:
            while True:
                try:
                    now = self.read()
                    file.write(f"{time.time():.2f}\t" + "\t".join(f"{port}:{sent}:{received}" for port, (sent, received) in sorted(now.items())) + "\n")
                except (OSError, subprocess.SubprocessError) as error:
                    print(f"measure: traffic not read ({error})", flush=True)
                time.sleep(0.5)


def answers(link: str) -> bool:
    return adb(link, "shell", "echo", "alive", timeout=8) == (0, "alive")


def wait_answer(seconds: float) -> bool:
    """Both links, whichever arm comes next."""
    until = time.time() + seconds
    while time.time() < until:
        up = answers(PIPE)
        if not answers(TCP):
            subprocess.run(["adb", "connect", TCP], capture_output=True, timeout=20, check=False)
            up = answers(TCP) and up
        if up:
            return True
        time.sleep(1)
    return False


def recover() -> bool:
    started = time.time()
    steps = (("wait", None, 120), ("adb reconnect", ["reconnect"], 45), ("adb server restarted", ["kill-server"], 60))
    for name, command, seconds in steps:
        if command:
            subprocess.run(["adb", *command], check=False, timeout=30)
        if wait_answer(min(seconds, max(5, HARD - time.time()))):
            if time.time() - started > 5:
                note("recovered", by=name, seconds=round(time.time() - started, 1))
            return True
    note("lost", seconds=round(time.time() - started, 1))
    return False


def tunnel(link: str) -> bool:
    """The film's way to the server. adbd keeps one listener for the port: asked again, it moves to this link."""
    for _ in range(6):
        adb(link, "reverse", "tcp:18096", "tcp:18096")
        if "tcp:18096" in adb(link, "reverse", "--list")[1]:
            return True
        time.sleep(3)
    return False


def named_permissions(flow: Path) -> Path:
    """The same flow, beside the first one because it names others by their path, with its permissions written in it."""
    text, count = re.subn(r"^- launchApp\n", PERMISSIONS, flow.read_text(), flags=re.MULTILINE)
    assert count == 1, flow
    copy = flow.with_name(f"{flow.stem}-named.yml")
    copy.write_text(text)
    return copy


def let_maestro_log(link: str, on: bool) -> bool:
    """Whether a line under Maestro's tag now reaches the log, tried for real."""
    adb(link, "shell", "setprop log.tag.Maestro " + ("''" if on else "S"))
    mark = f"mark-{time.time():.0f}"
    adb(link, "shell", f"log -t Maestro {mark}")
    return mark in adb(link, "shell", "logcat -d -t 200 -s Maestro")[1]


class CountingDevice(AndroidDevice):
    dumped: int | None = None

    def logcat_dump(self) -> str:
        text = super().logcat_dump()
        self.dumped = len(text)
        return text


def main() -> int:
    env = maestro_env.maestro_env()
    client = JellyfinClient(env["SERVER_URL"])
    session = client.authenticate(Account(username=env["USERNAME"], password=env["PASSWORD"]))
    item = client.find_item(session, "SyncPlay Clip 1")
    sign_in = {key: env[key] for key in ("SERVER_URL", "USERNAME", "PASSWORD")}
    plain = playback.FLOWS["tv-play-item"]
    flows = {False: plain, True: named_permissions(plain)}
    traffic = Traffic()
    traffic.start()

    print(adb(PIPE, "emu", "redir", "add", "tcp:5600:5555"), flush=True)
    note("links", ready=wait_answer(60), adb=subprocess.run(["adb", "devices"], capture_output=True, text=True, timeout=20, check=False).stdout.split()[4:])

    def set_up() -> bool:
        """Signed in and on the native player: once, by the normal link, outside the count."""
        for attempt in range(3):
            before = len(cuts())
            tunnel(PIPE)
            maestro = playback.maestro_player(PIPE, sign_in)
            codes = [maestro("tv-sign-in", {}), maestro("tv-choose-player", playback.player_choice("mpv", "native"))]
            note("set-up", attempt=attempt, codes=codes, cuts=len(cuts()) - before)
            if codes == [0, 0]:
                return True
            recover()
        return False

    def case(number: int, block: int, name: str) -> None:
        arm = ARMS[name]
        folder = OUT / f"{number:02d}-{name}"
        folder.mkdir()
        # AndroidDevice reads the size when it clears the log, at the start of the case.
        devices.LOGCAT_BUFFER = arm.buffer
        playback.FLOWS["tv-play-item"] = flows[arm.permissions]
        maestro = playback.maestro_player(arm.link, sign_in)
        device = CountingDevice(arm.link)
        played = []

        def play_flow(flow: str, flow_env: dict[str, str]) -> int:
            if flow == "tv-choose-player":
                return 0
            playback.FLOW_TIMEOUT_SECONDS = max(10.0, min(300.0, HARD - time.time()))
            started = time.time()
            code = maestro(flow, flow_env)
            logs = sorted(Path.home().glob(".maestro/tests/*/*/logs/device-logcat.txt"), key=lambda path: path.stat().st_mtime)
            size = logs[-1].stat().st_size if logs and logs[-1].stat().st_mtime >= started else None
            played.append([flow, round(started, 1), round(time.time() - started, 1), code, size])
            return code

        tunneled = tunnel(arm.link)
        logs_maestro = let_maestro_log(arm.link, arm.maestro_log)
        stage = playback.Stage(play_flow=play_flow, device=device, server=playback.Server(client, session), artifacts=folder)
        bytes_before, cuts_before, started = traffic.read(), len(cuts()), time.time()
        try:
            outcome = playback.run_case(playback.Case("tv", "mpv", "native", item["Id"], item["Name"], sign_in=False), stage)
            failures, data = outcome.failures, outcome.data
        except Exception as error:  # noqa: BLE001 - one broken case must not end the count
            failures, data = [f"{type(error).__name__}: {error}"], {}
        ended = time.time()
        time.sleep(2.5)
        lines, bytes_after = cuts()[cuts_before:], traffic.read()
        moved = {str(port): [round((bytes_after.get(port, (0, 0))[way] - bytes_before.get(port, (0, 0))[way]) / 1e6, 2) for way in (0, 1)] for port in (5555, 5600)}
        mine = [line for line in lines if f"{arm.link}:" in line]
        note(
            "case", number=number, block=block, arm=name, start=round(started, 1), seconds=round(ended - started, 1), tunnel=tunneled, maestroLogs=logs_maestro,
            cuts=[line.split(" : ", 1)[-1] for line in mine], otherCuts=[line.split(" : ", 1)[-1] for line in lines if line not in mine],
            passed=not failures, failures=failures, flows=played, benchLog=device.dumped, sentReceivedMB=moved,
            advanced=data.get("advancedSeconds"), engines=data.get("engines"),
        )

    if not set_up():
        note("lost", reason="no set-up")
        return 1
    note("start", softIn=round(SOFT - time.time()), hardIn=round(HARD - time.time()))
    number = block = 0
    alive = True
    while alive and time.time() < SOFT and not (CHECK and block):
        for name in ORDERS[(block + 2 * (SLOT - 1)) % len(ORDERS)]:
            if time.time() >= SOFT:
                break
            number += 1
            case(number, block, name)
            alive = recover()
            if not alive:
                break
        block += 1
    if CHECK:
        # The counter has to see a cut of either link, under its own name, before a 0 means anything.
        for link in (PIPE, TCP):
            before = len(cuts())
            answer = adb(link, "reconnect", "device")
            time.sleep(3)
            note("control", link=link, answer=answer, cuts=[line.split(" : ", 1)[-1] for line in cuts()[before:]], back=recover())
    entries = [json.loads(line) for line in (OUT / "cases.jsonl").read_text().splitlines()]
    machine = next((line.split(":", 1)[1].strip() for line in Path("/proc/cpuinfo").read_text().splitlines() if line.startswith("model name")), "?")
    for name in ARMS:
        ours = [entry for entry in entries if entry["kind"] == "case" and entry["arm"] == name]
        whole = [entry for entry in ours if not entry["cuts"]]
        print(
            f"measure: {machine}: {name}: {sum(bool(e['cuts']) for e in ours)} cut of {len(ours)} cases, {sum(len(e['cuts']) for e in ours)} lines, "
            f"{sum(not e['passed'] for e in whole)} failed without a cut", flush=True,
        )
    client.logout(session)
    return 0


if __name__ == "__main__":
    sys.exit(main())
