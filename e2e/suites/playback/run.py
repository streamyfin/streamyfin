"""Plays one film in the app on an Android TV or phone, and proves that it played.

Maestro drives the app to the player. The bench then watches a window of it from three sides, none of
which is the app's own word: the session the server records, the picture on the screen, and the line
the native player wrote to logcat. See README.md in this folder for what each one proves.

    python3 e2e/suites/playback/run.py --device emulator-5554 --kind tv --engine mpv --controls native
"""

from __future__ import annotations

import argparse
import os
import shutil
import sys
import tempfile
import time
import traceback
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Callable

if __name__ == "__main__":
    # Run as a script: put `e2e/` on the path so `bench.*` and `suites.*` import.
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from bench import frames, maestro
from bench.devices import AndroidDevice
from bench.engines import engine_failures, engines_in
from bench.jellyfin import CLIENT_NAME
from bench.playback import Sample, judge_window
from bench.report import Report
from bench.sessions import SessionView, snapshot

SUITES = Path(__file__).resolve().parents[1]
FLOWS = {path.stem: path for suite in ("login", "playback") for path in (SUITES / suite / "flows").glob("*.yml")}

APP_ID = "com.fredrikburmester.streamyfin"
DEFAULT_WINDOW_SECONDS = 30.0
POLL_SECONDS = 2.0
# On a TV the controls show over the film when it starts, and leave by themselves: a first picture taken with
# them on would differ from the second one even if the film stood still.
SETTLE_SECONDS = 8.0
SESSION_CLOSE_SECONDS = 15.0
FLOW_TIMEOUT_SECONDS = 300.0

ENGINE_CHOICES = {"mpv": "MPV", "exoplayer": "ExoPlayer"}
# What the row of nativeVideoPlayerAndroidTV reads in English.
CONTROLS_VALUES = {"classic": "Disabled", "native": "Enabled"}
# The root view of each player: the testID of VideoPlayerView.tsx, the testTag of TvPlayerScreen.kt.
PLAYER_PREFIXES = {"classic": "player-view-", "native": "native-player-"}
# The films of suites/syncplay/setup.py are in this library.
LIBRARY = "SyncPlay Fixtures"
PLAY_BUTTONS = {"tv": "tv-play-button", "phone": "play-button"}


@dataclass(frozen=True)
class Case:
    kind: str
    engine: str
    controls: str
    item_id: str
    item_name: str
    window_seconds: float = DEFAULT_WINDOW_SECONDS
    sign_in: bool = True


@dataclass
class Stage:
    """What a case acts on and reads, handed over so the tests run one without a device."""

    play_flow: Callable[[str, dict[str, str]], int]
    device: AndroidDevice
    server: Server
    artifacts: Path
    sleep: Callable[[float], None] = time.sleep
    monotonic: Callable[[], float] = time.monotonic
    pblack: Callable[[Path], int] = frames.pblack
    pblack_difference: Callable[[Path, Path], int] = frames.pblack_difference


@dataclass
class Outcome:
    failures: list[str] = field(default_factory=list)
    data: dict = field(default_factory=dict)


class Server:
    """The Jellyfin server as the account that plays sees it."""

    def __init__(self, client, session):
        self.client = client
        self.session = session

    def sessions(self) -> list[dict]:
        # Not client.sessions(), which reads an empty answer as no session: here that would be a film that stopped.
        answer = self.client.get("/Sessions", token=self.session.token)
        if not isinstance(answer, list):
            raise ValueError(f"The server gave no list of sessions: {str(answer)[:200]}")
        return answer

    def forget_progress(self, item_id: str) -> None:
        """Back to never played: a film with a position asks on a TV whether to resume."""
        self.client.request("DELETE", f"/UserPlayedItems/{item_id}", params={"userId": self.session.user_id}, token=self.session.token)


class FlowFailed(Exception):
    pass


def told(error: Exception) -> str:
    """An error as a failure of the case. Its trace goes to stderr, where a mistake in the bench still shows."""
    traceback.print_exception(error)
    return f"{type(error).__name__}: {error}"


def player_choice(engine: str, controls: str) -> dict[str, str]:
    return {"ENGINE_CHOICE": ENGINE_CHOICES[engine], "CONTROLS": CONTROLS_VALUES[controls]}


def player_view(case: Case) -> str:
    return f"{PLAYER_PREFIXES[case.controls]}{case.engine}"


def playing_session(sessions: list[dict]) -> SessionView | None:
    """The app's session while it plays. The throwaway server has no other client but the bench."""
    playing = [view for view in snapshot(sessions) if view.client != CLIENT_NAME and view.is_playing_something]
    return playing[0] if playing else None


def watch(stage: Stage, seconds: float) -> list[Sample]:
    samples: list[Sample] = []
    while not samples or samples[-1].at - samples[0].at < seconds:
        if samples:
            stage.sleep(POLL_SECONDS)
        view = playing_session(stage.server.sessions())
        samples.append(Sample(at=stage.monotonic(), view=view))
    return samples


def session_closed(stage: Stage) -> bool:
    deadline = stage.monotonic() + SESSION_CLOSE_SECONDS
    while playing_session(stage.server.sessions()) is not None:
        if stage.monotonic() >= deadline:
            return False
        stage.sleep(POLL_SECONDS)
    return True


def run_case(case: Case, stage: Stage) -> Outcome:
    outcome = Outcome()
    may_play = False

    def flow(name: str, **env: str) -> None:
        code = stage.play_flow(name, env)
        if code != 0:
            raise FlowFailed(f"The flow {name} ended with {code}")

    try:
        stage.server.forget_progress(case.item_id)
        if case.sign_in:
            flow(f"{case.kind}-sign-in")
        if case.kind == "tv":
            flow("tv-choose-player", **player_choice(case.engine, case.controls))
        else:
            stage.device.skip_full_screen_notice()
        stage.device.logcat_clear()
        may_play = True
        try:
            _play(case, stage, outcome, flow)
        except FlowFailed as error:
            # Written down first: the journal may be unreadable too, and must not take its place.
            outcome.failures.append(told(error))
            outcome.data["engines"] = sorted(engines_in(stage.device.logcat_dump()))
            return outcome
        flow("leave-player", PLAYER_VIEW=player_view(case), PLAY_BUTTON=PLAY_BUTTONS[case.kind])
        # The player gone from the screen is not the film stopped: only the server says that.
        may_play = not session_closed(stage)
        if may_play:
            outcome.failures.append(f"The server still has the film playing {SESSION_CLOSE_SECONDS:g} s after the player was left")
    # Whatever it is, on the device, in ffmpeg, on the server or in the bench: an error that left here would take the
    # report and the pictures with it. Ctrl+C is no Exception, and does leave.
    except Exception as error:  # noqa: BLE001
        outcome.failures.append(told(error))
    finally:
        # A flow can fail on the player it opened, or the session stay open: the film would go on playing.
        if may_play:
            try:
                stage.device.stop_app(APP_ID)
            except Exception as error:  # noqa: BLE001 - as above
                outcome.failures.append(f"The film may still be playing: {told(error)}")
        # The native controls are off unless asked for, and the next case on this device starts there.
        if case.kind == "tv" and case.controls == "native":
            try:
                flow("tv-choose-player", **player_choice(case.engine, "classic"))
            except Exception as error:  # noqa: BLE001 - as above
                outcome.failures.append(f"The controls were left on native: {told(error)}")
    return outcome


def _play(case: Case, stage: Stage, outcome: Outcome, flow) -> None:
    other = "native" if case.controls == "classic" else "classic"
    flow(
        f"{case.kind}-play-item",
        ITEM_ID=case.item_id,
        ITEM_NAME=case.item_name,
        LIBRARY=LIBRARY,
        PLAYER_VIEW=player_view(case),
        OTHER_CONTROLS=f"{PLAYER_PREFIXES[other]}.*",
    )
    stage.sleep(SETTLE_SECONDS)
    start = stage.device.screencap(stage.artifacts / "start.png")
    samples = watch(stage, case.window_seconds)
    end = stage.device.screencap(stage.artifacts / "end.png")
    logcat = stage.device.logcat_dump()

    verdict = judge_window(samples, case.window_seconds, case.item_id)
    second_black, difference_black = stage.pblack(end), stage.pblack_difference(start, end)
    outcome.failures += verdict.failures
    outcome.failures += frames.judge_frames(second_black, difference_black)
    outcome.failures += engine_failures(logcat, case.engine)
    outcome.data.update(
        engines=sorted(engines_in(logcat)),
        advancedSeconds=verdict.advanced_seconds,
        reports=verdict.reports,
        pblackEnd=second_black,
        pblackDifference=difference_black,
        # Written down, not asserted: the file is direct played today, and a transcode is still a playback.
        playMethods=sorted({sample.view.play_method for sample in samples if sample.view and sample.view.play_method}),
        samples=[
            {"at": round(sample.at - samples[0].at, 1), "position": sample.view.position_seconds, "reported": sample.view.last_playback_check_in}
            if sample.view else {"at": round(sample.at - samples[0].at, 1), "session": None}
            for sample in samples
        ],
    )


def maestro_player(device: str, sign_in: dict[str, str]) -> Callable[[str, dict[str, str]], int]:
    process_env = dict(os.environ)
    java_home = maestro.resolve_java_home(process_env)
    if java_home:
        process_env["JAVA_HOME"] = java_home

    def play_flow(name: str, env: dict[str, str]) -> int:
        command = maestro.build_command(FLOWS[name], device, {**(sign_in if name.endswith("sign-in") else {}), **env})
        print("$", maestro.describe_command(command), flush=True)
        return maestro.run_flow(command, process_env, FLOW_TIMEOUT_SECONDS)

    return play_flow


def parse(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--device", required=True, help="adb serial")
    parser.add_argument("--kind", required=True, choices=("tv", "phone"))
    parser.add_argument("--engine", choices=tuple(ENGINE_CHOICES), default="mpv")
    parser.add_argument("--controls", choices=tuple(CONTROLS_VALUES), default="classic", help="Android TV: the app's own controls, or the native player's")
    parser.add_argument("--item", default="SyncPlay Clip 1", help="a clip of the throwaway server, by its name")
    parser.add_argument("--window", type=float, default=DEFAULT_WINDOW_SECONDS, help="seconds of playback to watch")
    parser.add_argument("--signed-in", action="store_true", help="the app is signed in already, by an earlier case: keep its data")
    args = parser.parse_args(argv)
    if args.kind == "phone" and (args.engine, args.controls) != ("mpv", "classic"):
        parser.error("ExoPlayer and the choice of controls are Android TV's: a phone plays with --engine mpv --controls classic")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse(argv)
    from bench.config import Account
    from bench.jellyfin import JellyfinClient
    from suites.syncplay import maestro_env

    env = maestro_env.maestro_env()
    client = JellyfinClient(env["SERVER_URL"])
    session = client.authenticate(Account(username=env["USERNAME"], password=env["PASSWORD"]))
    name = f"playback-{args.kind}-{args.controls}-{args.engine}"
    try:
        item = client.find_item(session, args.item)
        if item is None:
            print(f"playback: no film named {args.item} on the server, run e2e/suites/syncplay/setup.py", file=sys.stderr)
            return 2
        case = Case(args.kind, args.engine, args.controls, item["Id"], item["Name"], args.window, sign_in=not args.signed_in)
        with tempfile.TemporaryDirectory() as folder:
            stage = Stage(
                play_flow=maestro_player(args.device, {key: env[key] for key in ("SERVER_URL", "USERNAME", "PASSWORD")}),
                device=AndroidDevice(args.device), server=Server(client, session), artifacts=Path(folder),
            )
            outcome = run_case(case, stage)
            report = Report(name)
            report.add("case", **asdict(case))
            report.add("playback", **outcome.data)
            report.add("verdict", passed=not outcome.failures, failures=outcome.failures)
            paths = report.save()
            for picture in sorted(Path(folder).glob("*.png")):
                shutil.move(picture, paths.markdown.with_name(f"{paths.markdown.stem}-{picture.name}"))
    finally:
        # A failed sign-out only leaves a token on the throwaway server: it is said,
        # and changes neither the verdict, nor the exit code, nor an error under way.
        try:
            client.logout(session)
        except Exception as error:  # noqa: BLE001 - whatever it is, it must not take the place of the case's ending
            print(f"playback: sign-out failed, the token stays on the server ({error})", file=sys.stderr)
    for failure in outcome.failures:
        print(f"playback: {failure}", file=sys.stderr)
    print(f"{'FAILED' if outcome.failures else 'PASSED'} {name}, report: {paths.markdown}")
    return 1 if outcome.failures else 0


if __name__ == "__main__":
    sys.exit(main())
