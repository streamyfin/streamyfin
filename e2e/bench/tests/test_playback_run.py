import contextlib
import io
import re
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from http.client import IncompleteRead
from pathlib import Path
from unittest import mock

from bench.devices import AdbFailed
from bench.frames import FrameError
from bench.jellyfin import AuthSession, JellyfinClient
from suites.playback import run
from suites.playback.run import FLOWS, Case, Outcome, Server, Stage, run_case

START = datetime(2026, 12, 30, 20, 0, tzinfo=timezone.utc)
CLASSIC_MPV = "12-30 20:00:01.000  42  43 I MPVLayerRenderer: MPV renderer started (owner=x)\n"
EXOPLAYER = "12-30 20:00:01.000  42  43 I ExoPlayerEngine: ExoPlayer engine started (owner=x)\n"


def setUpModule():
    # run_case prints the trace of each error the tests make.
    stderr = contextlib.redirect_stderr(io.StringIO())
    stderr.__enter__()
    unittest.addModuleCleanup(stderr.__exit__, None, None, None)


def answering(bodies):
    """urlopen for the real client: the body `bodies` has for the end of a request's path, an error raised if it is one."""
    def urlopen(request, timeout):
        body = next((body for end, body in bodies.items() if request.full_url.split("?")[0].endswith(end)), b"")
        answer = mock.MagicMock()
        answer.__enter__.return_value.read.side_effect = [body]
        return answer

    return mock.patch("bench.jellyfin.urlopen", urlopen)


class World:
    """The device, the server and Maestro in one, on one clock: an app that plays from the flow that
    presses Play to the one that leaves the player, and reports every ten seconds."""

    def __init__(self, logcat=CLASSIC_MPV, failing=(), frozen=False, stays_open=False, second_black=0, difference=94, broken=()):
        self.now = 0.0
        self.events: list[str] = []
        self.env: dict[str, dict] = {}
        self.logcat = logcat
        self.failing = set(failing)
        self.broken = set(broken)
        self.frozen = frozen
        self.stays_open = stays_open
        self.second_black = second_black
        self.difference = difference
        self.playing_since: float | None = None

    def stage(self) -> Stage:
        return Stage(
            play_flow=self.play_flow, device=self, server=self, artifacts=Path("/artifacts"),
            sleep=self.sleep, monotonic=lambda: self.now,
            pblack=lambda _image: self.second_black, pblack_difference=lambda _first, _second: self.difference,
        )

    def sleep(self, seconds):
        self.now += seconds

    def play_flow(self, flow, env):
        self.events.append(flow)
        self.env[flow] = env
        self.now += 5
        if flow.endswith("play-item"):
            # The film starts, and only then may the flow fail: on the player it finds.
            self.playing_since = self.now
        if flow in self.failing:
            return 1
        if flow == "leave-player" and not self.stays_open:
            self.playing_since = None
        return 0

    # The device.
    def screencap(self, target):
        self.events.append(f"screencap {target.name}")
        if target.name in self.broken:
            raise AdbFailed("adb exec-out screencap: device offline")
        return target

    def stop_app(self, package):
        self.events.append("stop app")
        self.playing_since = None
        if "stop app" in self.broken:
            raise AdbFailed("adb shell am force-stop: device offline")

    def skip_full_screen_notice(self):
        self.events.append("skip notice")

    def logcat_clear(self):
        self.events.append("logcat clear")

    def logcat_dump(self):
        self.events.append("logcat dump")
        if "logcat dump" in self.broken:
            raise AdbFailed("adb logcat: device offline")
        return self.logcat

    # The server.
    def forget_progress(self, item_id):
        self.events.append(f"forget {item_id}")

    def sessions(self):
        if "sessions after leaving" in self.broken and "leave-player" in self.events:
            raise OSError("the server does not answer")
        idle = {"Id": "bench", "Client": "Streamyfin E2E bench", "UserName": "syncplay-host"}
        if self.playing_since is None:
            return [idle]
        played = self.now - self.playing_since
        report = 0 if self.frozen else played // 10 * 10
        return [idle, {
            "Id": "app", "Client": "Streamyfin", "DeviceName": "TV", "UserName": "syncplay-host",
            "NowPlayingItem": {"Id": "clip-1", "Name": "SyncPlay Clip 1"},
            "PlayState": {"PositionTicks": int(played * 10_000_000), "IsPaused": False, "PlayMethod": "DirectPlay"},
            "LastPlaybackCheckIn": (START + timedelta(seconds=report)).isoformat(),
        }]


def case(**overrides) -> Case:
    return Case(**{"kind": "tv", "engine": "mpv", "controls": "classic", "item_id": "clip-1", "item_name": "SyncPlay Clip 1", "window_seconds": 30.0, "sign_in": True, **overrides})


class OrderTests(unittest.TestCase):
    def test_a_tv_case_in_order(self):
        world = World()
        outcome = run_case(case(), world.stage())
        self.assertEqual(outcome.failures, [])
        self.assertEqual(world.events, [
            "forget clip-1", "tv-sign-in", "tv-choose-player",
            # Cleared right before Play: an engine left over from an earlier case must not answer for this one.
            "logcat clear", "tv-play-item",
            "screencap start.png", "screencap end.png", "logcat dump", "leave-player",
        ])

    def test_a_phone_case_has_no_setting_to_choose(self):
        world = World()
        self.assertEqual(run_case(case(kind="phone"), world.stage()).failures, [])
        self.assertEqual([event for event in world.events if "-" in event and " " not in event], ["phone-sign-in", "phone-play-item", "leave-player"])
        # Android's notice comes with the first full screen, over the film, and takes the Back that leaves the player.
        self.assertLess(world.events.index("skip notice"), world.events.index("phone-play-item"))

    def test_an_app_already_signed_in_is_left_signed_in(self):
        world = World()
        run_case(case(sign_in=False), world.stage())
        self.assertNotIn("tv-sign-in", world.events)

    def test_a_native_case_puts_the_controls_back(self):
        world = World()
        self.assertEqual(run_case(case(controls="native"), world.stage()).failures, [])
        self.assertEqual(world.events[-2:], ["leave-player", "tv-choose-player"])
        self.assertEqual(world.env["tv-choose-player"], {"ENGINE_CHOICE": "MPV", "CONTROLS": "Disabled"})

    def test_the_controls_go_back_after_a_failure_too(self):
        world = World(failing={"tv-play-item"})
        outcome = run_case(case(controls="native"), world.stage())
        self.assertEqual(world.events[-1], "tv-choose-player")
        self.assertIn("tv-play-item", outcome.failures[0])


class MarkerTests(unittest.TestCase):
    def test_the_flow_waits_for_one_player_and_refuses_the_other_controls(self):
        for controls, engine, expected, refused in (
            ("classic", "mpv", "player-view-mpv", "native-player-.*"),
            ("classic", "exoplayer", "player-view-exoplayer", "native-player-.*"),
            ("native", "mpv", "native-player-mpv", "player-view-.*"),
            ("native", "exoplayer", "native-player-exoplayer", "player-view-.*"),
        ):
            with self.subTest(controls=controls, engine=engine):
                world = World(logcat=CLASSIC_MPV if engine == "mpv" else EXOPLAYER)
                self.assertEqual(run_case(case(controls=controls, engine=engine), world.stage()).failures, [])
                env = world.env["tv-play-item"]
                self.assertEqual((env["PLAYER_VIEW"], env["OTHER_CONTROLS"]), (expected, refused))
                self.assertEqual(env["ITEM_ID"], "clip-1")
                # Leaving is that player gone, not the film's page back: the page stays under a native player.
                self.assertEqual(world.env["leave-player"]["PLAYER_VIEW"], expected)

    def test_each_flow_is_given_the_variables_it_reads(self):
        for kind in ("tv", "phone"):
            world = World()
            run_case(case(kind=kind), world.stage())
            for name, env in world.env.items():
                given = {*env, "SERVER_URL", "USERNAME", "PASSWORD"} if name.endswith("sign-in") else set(env)
                with self.subTest(flow=name):
                    self.assertLessEqual(set(re.findall(r"\$\{(\w+)\}", FLOWS[name].read_text())), given)


class VerdictTests(unittest.TestCase):
    def failures(self, world, **overrides):
        return run_case(case(**overrides), world.stage()).failures

    def test_a_frozen_player_fails(self):
        [failure] = self.failures(World(frozen=True))
        self.assertIn("no playback report", failure)

    def test_the_other_engine_fails(self):
        [failure] = self.failures(World(logcat=EXOPLAYER))
        self.assertIn("mpv", failure)

    def test_a_black_or_frozen_picture_fails(self):
        self.assertEqual(len(self.failures(World(second_black=100, difference=100))), 2)

    def test_a_session_still_open_after_leaving_fails(self):
        [failure] = self.failures(World(stays_open=True))
        self.assertIn("still has the film playing", failure)

    def test_a_failed_sign_in_stops_the_case(self):
        world = World(failing={"tv-sign-in"})
        [failure] = self.failures(world)
        self.assertIn("tv-sign-in", failure)
        self.assertNotIn("tv-play-item", world.events)

    def test_a_player_that_never_shows_says_what_ran(self):
        # The journal is the first thing one reads when the player did not come up.
        world = World(failing={"tv-play-item"}, logcat=EXOPLAYER)
        outcome = run_case(case(), world.stage())
        self.assertEqual(outcome.data["engines"], ["exoplayer"])


class CleanUpTests(unittest.TestCase):
    """A case that fails leaves no film playing, and still ends on an outcome: main() writes the report from it."""

    def test_a_film_that_started_is_stopped_when_its_flow_fails(self):
        world = World(failing={"tv-play-item"})
        [failure] = run_case(case(), world.stage()).failures
        self.assertIn("tv-play-item", failure)
        self.assertIsNone(world.playing_since)

    def test_a_player_that_cannot_be_left_is_stopped(self):
        world = World(failing={"leave-player"})
        run_case(case(), world.stage())
        self.assertIsNone(world.playing_since)

    def test_a_native_case_stops_the_film_before_the_controls_go_back(self):
        world = World(failing={"tv-play-item"})
        run_case(case(controls="native"), world.stage())
        self.assertEqual(world.events[-2:], ["stop app", "tv-choose-player"])

    def test_a_case_that_left_the_player_does_not_stop_the_app(self):
        world = World()
        run_case(case(), world.stage())
        self.assertNotIn("stop app", world.events)

    def test_a_film_the_server_still_has_playing_is_stopped(self):
        world = World(stays_open=True)
        [failure] = run_case(case(), world.stage()).failures
        self.assertIn("still has the film playing", failure)
        self.assertEqual(world.events[-2:], ["leave-player", "stop app"])

    def test_a_server_that_cannot_say_the_film_stopped_has_it_stopped(self):
        world = World(broken={"sessions after leaving"})
        [failure] = run_case(case(), world.stage()).failures
        self.assertIn("does not answer", failure)
        self.assertEqual(world.events[-2:], ["leave-player", "stop app"])

    def test_an_answer_the_bench_cannot_read_is_a_failure(self):
        server = Server(JellyfinClient("http://localhost"), AuthSession("token", "user-1"))
        for name, body, expected in (
            ("cut short", IncompleteRead(b"[{"), "IncompleteRead"),
            ("not JSON", b"<html>", "Expecting value"),
            ("not text", b'[{"Id": "\xe9"}]', "can't decode"),
            ("not a list", b'{"error": "busy"}', "no list of sessions"),
            ("not a session", b"[null]", "AttributeError: "),
            ("not a state", b'[{"PlayState": [1]}]', "AttributeError: "),
            ("a date that is none", b'[{"LastActivityDate": "yesterday"}]', "yesterday"),
        ):
            world = World()
            stage = world.stage()
            stage.server = mock.Mock(sessions=server.sessions)
            with self.subTest(name), answering({"/Sessions": body}):
                [failure] = run_case(case(), stage).failures
                self.assertIn(expected, failure)
                self.assertIsNone(world.playing_since)

    def leave_on(self, body):
        """A case whose server answers `body` once the player was left, the film still playing."""
        world = World(stays_open=True)
        stage = world.stage()
        server = Server(JellyfinClient("http://localhost"), AuthSession("token", "user-1"))
        stage.server = mock.Mock(sessions=lambda: server.sessions() if "leave-player" in world.events else world.sessions())
        with answering({"/Sessions": body}):
            return run_case(case(), stage).failures, world.events

    def test_an_answer_that_names_no_session_does_not_close_one(self):
        for body in (b"", b"{}", b"null", b"false", b"0"):
            with self.subTest(body=body):
                failures, events = self.leave_on(body)
                self.assertEqual(len(failures), 1)
                self.assertIn("no list of sessions", failures[0])
                self.assertEqual(events[-1], "stop app")

    def test_an_error_keeps_its_trace_on_stderr(self):
        # A mistake in the bench is a failed case too: the trace is what tells it from a player that failed.
        stage = World().stage()
        stage.pblack = lambda _image: {}["a mistake"]
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors):
            [failure] = run_case(case(), stage).failures
        self.assertEqual(failure, "KeyError: 'a mistake'")
        self.assertRegex(errors.getvalue(), r"(?s)Traceback.+in _play.+KeyError: 'a mistake'")

    def test_an_interrupted_case_stops_the_film_and_stays_interrupted(self):
        world = World()
        stage = world.stage()
        stage.pblack = mock.Mock(side_effect=KeyboardInterrupt)
        with self.assertRaises(KeyboardInterrupt):
            run_case(case(), stage)
        self.assertEqual(world.events[-1], "stop app")

    def test_an_empty_list_is_a_closed_session(self):
        failures, events = self.leave_on(b"[]")
        self.assertEqual(failures, [])
        self.assertNotIn("stop app", events)

    def test_a_journal_that_cannot_be_read_does_not_hide_the_flow_that_failed(self):
        world = World(failing={"tv-play-item"}, broken={"logcat dump"})
        failures = run_case(case(), world.stage()).failures
        self.assertEqual(len(failures), 2)
        self.assertIn("tv-play-item", failures[0])
        self.assertIn("adb logcat", failures[1])

    def test_controls_that_cannot_go_back_do_not_hide_the_flow_that_failed(self):
        world = World(failing={"tv-play-item"})
        stage = world.stage()

        def no_maestro_to_put_them_back(name, env):
            if env.get("CONTROLS") == "Disabled":
                raise FileNotFoundError("maestro")
            return world.play_flow(name, env)

        stage.play_flow = no_maestro_to_put_them_back
        failures = run_case(case(controls="native"), stage).failures
        self.assertEqual(len(failures), 2)
        self.assertIn("tv-play-item", failures[0])
        self.assertIn("left on native", failures[1])

    def test_a_device_that_fails_is_a_failure_with_its_words(self):
        world = World(broken={"end.png"})
        [failure] = run_case(case(), world.stage()).failures
        self.assertIn("device offline", failure)
        self.assertIsNone(world.playing_since)

    def test_a_picture_that_cannot_be_measured_is_a_failure(self):
        world = World()
        stage = world.stage()

        def unreadable(_image):
            raise FrameError("ffmpeg: no frame")

        stage.pblack = unreadable
        [failure] = run_case(case(), stage).failures
        self.assertIn("no frame", failure)

    def test_an_app_that_cannot_be_stopped_is_said_too(self):
        world = World(failing={"tv-play-item"}, broken={"stop app"})
        failures = run_case(case(controls="native"), world.stage()).failures
        self.assertEqual(len(failures), 2)
        self.assertIn("force-stop", failures[1])
        self.assertEqual(world.events[-1], "tv-choose-player")


class SignOutTests(unittest.TestCase):
    """The sign-out only revokes a token: when it fails, that is said, and the case keeps its own ending."""

    def main(self, ending):
        """main() on a server that refuses the sign-out: its exit code, its output and its errors."""
        client = mock.Mock()
        client.find_item.return_value = {"Id": "clip-1", "Name": "SyncPlay Clip 1"}
        client.logout.side_effect = OSError("the server does not answer")
        env = {"SERVER_URL": "http://localhost", "USERNAME": "user", "PASSWORD": "password"}
        output, errors = io.StringIO(), io.StringIO()
        with (
            tempfile.TemporaryDirectory() as reports,
            mock.patch("bench.report.REPORTS_DIR", Path(reports)),
            mock.patch("bench.jellyfin.JellyfinClient", return_value=client),
            mock.patch("suites.syncplay.maestro_env.maestro_env", return_value=env),
            mock.patch.object(run, "run_case", side_effect=[ending]),
            contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors),
        ):
            try:
                code = run.main(["--device", "emulator-5554", "--kind", "tv"])
            except RuntimeError as error:
                code = error
        client.logout.assert_called_once()
        return code, output.getvalue(), errors.getvalue()

    def test_the_verdict_and_the_report_are_still_said(self):
        for outcome, code, verdict in ((Outcome(), 0, "PASSED"), (Outcome(failures=["the film froze"]), 1, "FAILED")):
            with self.subTest(verdict=verdict):
                ended, output, errors = self.main(outcome)
                self.assertEqual(ended, code)
                self.assertRegex(output, rf"{verdict} playback-tv-classic-mpv, report: .+\.md")
                self.assertIn("sign-out failed", errors)
                self.assertEqual("the film froze" in errors, bool(outcome.failures))

    def test_an_error_under_way_is_not_replaced(self):
        ended, _output, errors = self.main(RuntimeError("a bug in the case"))
        self.assertEqual(str(ended), "a bug in the case")
        self.assertIn("sign-out failed", errors)


class ReportTests(unittest.TestCase):
    def test_an_answer_that_cannot_be_read_keeps_the_report_and_the_pictures(self):
        """main() on the real client: only the device, Maestro and the network are doubles."""
        device = mock.Mock()
        device.screencap.side_effect = lambda target: target.write_bytes(b"png") and target
        env = {"SERVER_URL": "http://localhost", "USERNAME": "user", "PASSWORD": "password"}
        bodies = {
            "/Users/AuthenticateByName": b'{"AccessToken": "token", "User": {"Id": "user-1"}}',
            "/Items": b'{"Items": [{"Id": "clip-1", "Name": "SyncPlay Clip 1"}]}',
            "/Sessions": b"[null]",
        }
        output, errors = io.StringIO(), io.StringIO()
        with (
            tempfile.TemporaryDirectory() as reports,
            answering(bodies),
            mock.patch("bench.report.REPORTS_DIR", Path(reports)),
            mock.patch("suites.syncplay.maestro_env.maestro_env", return_value=env),
            mock.patch.object(run, "AndroidDevice", return_value=device),
            mock.patch.object(run, "maestro_player", return_value=lambda _name, _env: 0),
            mock.patch.object(run, "SETTLE_SECONDS", 0),
            contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors),
        ):
            code = run.main(["--device", "emulator-5554", "--kind", "tv"])
            [report] = Path(reports).rglob("*.md")
            self.assertIn("AttributeError: ", report.read_text())
            self.assertEqual([picture.read_bytes() for picture in Path(reports).rglob("*-start.png")], [b"png"])
        self.assertEqual(code, 1)
        self.assertIn("FAILED", output.getvalue())
        device.stop_app.assert_called_once_with(run.APP_ID)


class ArgumentTests(unittest.TestCase):
    def test_a_phone_only_plays_with_mpv_and_its_own_controls(self):
        for arguments in (["--engine", "exoplayer"], ["--controls", "native"]):
            with self.subTest(arguments=arguments), self.assertRaises(SystemExit):
                run.parse(["--device", "emulator-5554", "--kind", "phone", *arguments])
