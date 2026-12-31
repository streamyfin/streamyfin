"""The nightly TV cases up to native MPV, then native MPV again and again until the time runs out.

The cases are run_case of suites/playback/run.py, unchanged. Only the trips to Settings that a repeat does not need are
skipped. A cut of adb is recorded, repaired, and the next case goes on, so one job gives a count.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from bench.config import Account
from bench.devices import AndroidDevice
from bench.jellyfin import JellyfinClient
from suites.playback import run as playback
from suites.syncplay import maestro_env

SERIAL = "emulator-5554"
GUEST = "/data/local/tmp"
OUT = Path(sys.argv[1])
JOB_START = float(os.environ["JOB_START"])
SOFT = JOB_START + float(os.environ.get("SOFT_MINUTES", "63")) * 60
HARD = JOB_START + float(os.environ.get("HARD_MINUTES", "67")) * 60


def adb(*arguments: str, timeout: float = 30) -> tuple[int, str]:
    try:
        result = subprocess.run(["adb", "-s", SERIAL, *arguments], capture_output=True, text=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        return 124, "timeout"
    return result.returncode, (result.stdout + result.stderr).strip()


def note(kind: str, **data) -> None:
    line = json.dumps({"at": round(time.time(), 3), "kind": kind, **data})
    print("measure:", line, flush=True)
    with (OUT / "cases.jsonl").open("a") as file:
        file.write(line + "\n")


def answers() -> bool:
    return adb("shell", "echo", "alive", timeout=8) == (0, "alive")


def wait_answer(seconds: float) -> bool:
    until = time.time() + seconds
    while time.time() < until:
        if answers():
            return True
        time.sleep(1)
    return False


def start_guest_logs() -> None:
    """Both loops, unless they run: a restart of adbd by init would take them with it."""
    heartbeat = adb("shell", "pgrep -f '[h]b.sh'")[1]
    logcat = adb("shell", "pgrep -f '[l]ogcat -b all'")[1]
    if not heartbeat:
        adb("shell", f"setsid sh {GUEST}/hb.sh </dev/null >/dev/null 2>&1 &")
    if not logcat:
        stamp = int(time.time())
        adb("shell", f"mkdir -p {GUEST}/lc; setsid logcat -b all -v threadtime -f {GUEST}/lc/{stamp}.txt -r 16384 -n 20 </dev/null >/dev/null 2>&1 &")
    note("guest-logs", heartbeat=heartbeat or "started", logcat=logcat or "started")


def recover() -> bool:
    """Back to an emulator that answers, by the mildest step that does it: which one it took says who was stuck."""
    if not answers():
        started = time.time()
        steps = (("wait", None, float(os.environ.get("WAIT_SECONDS", "120"))), ("adb reconnect", ["reconnect"], 45), ("adb server restarted", ["kill-server"], 60))
        for name, command, seconds in steps:
            if command:
                subprocess.run(["adb", *command], check=False, timeout=30)
            if wait_answer(min(seconds, max(5, HARD - time.time()))):
                note("recovered", by=name, seconds=round(time.time() - started, 1))
                break
        else:
            note("lost", seconds=round(time.time() - started, 1))
            return False
        start_guest_logs()
    if "tcp:18096" not in adb("reverse", "--list")[1]:
        note("reverse-lost")
        for _ in range(6):
            adb("reverse", "tcp:18096", "tcp:18096")
            time.sleep(3)
            if "tcp:18096" in adb("reverse", "--list")[1]:
                break
        else:
            note("lost", reason="no adb reverse")
            return False
    return True


def not_device_samples(since: float, until: float) -> list[str]:
    found = []
    for line in (OUT / "host.tsv").read_text().splitlines()[1:]:
        at, state, *_ = line.split("\t")
        if since <= float(at) <= until and state != "device":
            found.append(state)
    return found


def main() -> int:
    env = maestro_env.maestro_env()
    client = JellyfinClient(env["SERVER_URL"])
    session = client.authenticate(Account(username=env["USERNAME"], password=env["PASSWORD"]))
    item = client.find_item(session, "SyncPlay Clip 1")
    maestro = playback.maestro_player(SERIAL, {key: env[key] for key in ("SERVER_URL", "USERNAME", "PASSWORD")})
    settings = {"native": False}

    def case(engine: str, controls: str, sign_in: bool, repeat: bool) -> None:
        number = case.count = case.count + 1
        folder = OUT / f"{number:02d}-{controls}-{engine}"
        folder.mkdir()
        played, durations = [], []

        def play_flow(name: str, flow_env: dict[str, str]) -> int:
            if name == "tv-choose-player" and controls == "native" and (settings["native"] or "tv-play-item" in played):
                return 0
            playback.FLOW_TIMEOUT_SECONDS = max(10.0, min(300.0, HARD - time.time()))
            started = time.time()
            code = maestro(name, flow_env)
            played.append(name)
            durations.append([name, round(started, 1), round(time.time() - started, 1), code])
            if name == "tv-choose-player" and controls == "native" and code == 0:
                settings["native"] = True
            return code

        stage = playback.Stage(play_flow=play_flow, device=AndroidDevice(SERIAL), server=playback.Server(client, session), artifacts=folder)
        started = time.time()
        try:
            outcome = playback.run_case(playback.Case("tv", engine, controls, item["Id"], item["Name"], sign_in=sign_in), stage)
            failures, data = outcome.failures, outcome.data
        except Exception as error:  # noqa: BLE001 - one broken case must not end the count
            failures, data = [f"{type(error).__name__}: {error}"], {}
        ended = time.time()
        # The sampler runs once a second: let it see a cut that ended the case.
        time.sleep(2.5)
        lost = not_device_samples(started, ended + 2)
        note(
            "case", number=number, engine=engine, controls=controls, repeat=repeat, start=round(started, 1), seconds=round(ended - started, 1),
            passed=not failures, failures=failures, reachedPlay="tv-play-item" in played, adbLostSamples=len(lost), adbStates=sorted(set(lost)),
            flows=durations, advanced=data.get("advancedSeconds"), engines=data.get("engines"),
        )

    case.count = 0
    note("start", softIn=round(SOFT - time.time()), hardIn=round(HARD - time.time()))
    plan = [("mpv", "classic", True), ("exoplayer", "classic", False), ("mpv", "native", False)]
    while time.time() < SOFT:
        engine, controls, sign_in = plan.pop(0) if plan else ("mpv", "native", False)
        case(engine, controls, sign_in, repeat=not plan and case.count >= 3)
        if not recover():
            break
        adb("pull", f"{GUEST}/hb.txt", str(OUT / "hb.txt"), timeout=20)
    cases = [json.loads(line) for line in (OUT / "cases.jsonl").read_text().splitlines()]
    for controls in ("classic", "native"):
        ours = [entry for entry in cases if entry["kind"] == "case" and entry["controls"] == controls]
        print(f"measure: {controls}: {sum(bool(e['adbLostSamples']) for e in ours)} cuts, {sum(not e['passed'] for e in ours)} failed, of {len(ours)} cases")
    client.logout(session)
    return 0


if __name__ == "__main__":
    sys.exit(main())
