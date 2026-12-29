import argparse
import contextlib
import fnmatch
import json
import os
import stat
import sys
import tempfile
import time
import types
import unittest
from dataclasses import dataclass
from pathlib import Path
from unittest import mock

from bench import sender
from bench.jellyfin import TICKS_PER_SECOND
from bench.sender import (
    should_sign_out,
    BusCollector,
    BusMessage,
    SenderTimeout,
    build_message,
    parse_bus_message,
    receiver_name_for,
    refresh_status,
    summarize_bus,
    to_receiver_device_name,
    wait_for_playing,
    watch,
)
from bench.tests.fakes import DEVICE_UUID, OTHER_APP_ID, RECEIVER_APP_ID, FakeClient, FakeClock, FakeReceiver, FakeServer, FakeStatus, bench_run, playing

VECTORS = Path(__file__).resolve().parents[2] / "fixtures" / "receiver-protocol"
V01 = {"Id": "item-v01", "Name": "H.264 8 bits 1080p", "Type": "Movie", "MediaType": "Video"}


def vector(name: str) -> dict:
    return json.loads((VECTORS / name).read_text())


def bus_payload(case: dict) -> str:
    # An object input is the message as the receiver builds it; pychromecast hands it over serialized.
    return case["input"] if isinstance(case["input"], str) else json.dumps(case["input"])


class SharedVectorTests(unittest.TestCase):
    def test_build_message_matches_shared_vector(self):
        for case in vector("play-now.json")["cases"]:
            if "refused" in case["expected"]:
                # No message is built for it: see the refusal test below.
                continue
            session = case["session"]
            with self.subTest(case["name"]):
                built = build_message(
                    case["command"],
                    session["basePath"],
                    session["accessToken"],
                    session["userId"],
                    # A plain command's options go through the sender; PlayNow's are sent as given.
                    case.get("options", case["expected"]["options"]),
                    receiver_name=session.get("receiverName"),
                    max_bitrate=session.get("maxBitrate"),
                    receiver_id=session.get("receiverId"),
                )
                self.assertEqual(built, case["expected"])
                self.assertEqual(list(built), list(case["expected"]))

    def test_play_now_refuses_the_containers_the_shared_vector_refuses(self):
        # A container anywhere in the request is refused before a message is built; any other item
        # goes through.
        for case in vector("play-now.json")["cases"]:
            if case["command"] != "PlayNow":
                continue
            with self.subTest(case["name"]):
                items = case["request"]["items"]
                if case["expected"].get("refused") == "container":
                    with self.assertRaises(sender.ContainerRefused):
                        sender.play_now_options(items)
                else:
                    self.assertEqual(len(sender.play_now_options(items)["items"]), len(items))

    def test_receiver_name_matches_shared_vector(self):
        data = vector("receiver-name.json")
        for case in data["receiverNameFor"]:
            with self.subTest(case["name"]):
                self.assertEqual(receiver_name_for(case["input"]), case["expected"])
        for case in data["toReceiverDeviceName"]:
            with self.subTest(case["name"]):
                self.assertEqual(to_receiver_device_name(case["input"]), case["expected"])

    def test_parse_bus_message_types(self):
        for case in vector("bus-messages.json")["cases"]:
            with self.subTest(case["name"]):
                parsed = parse_bus_message(bus_payload(case))
                if case["expected"].get("invalid"):
                    self.assertEqual(parsed, BusMessage(type="invalid", message=case["input"], data=None))
                else:
                    expected = case["expected"]
                    self.assertEqual(parsed, BusMessage(type=expected["type"], message=expected.get("message"), data=expected.get("data")))

    def test_capabilities_match_shared_vector(self):
        data = vector("capabilities.json")
        request = data["request"]
        built = build_message(request["command"], "https://a.example", "token", "user", request["options"])
        self.assertEqual({"command": built["command"], "options": built["options"]}, request)
        self.assertEqual(sender.CAPABILITIES_TIMEOUT_SECONDS * 1000, data["timeoutMs"])
        for case in data["cases"]:
            with self.subTest(case["name"]):
                # A null input is no answer at all: the wait, cut to nothing here, runs out.
                bus = [] if case["input"] is None else [parse_bus_message(json.dumps(case["input"]))]
                self.assertEqual(sender.wait_for_capabilities(bus, 0, timeout=0), case["expected"])

    def test_a_speed_too_large_to_read_leaves_the_other_features(self):
        # The app reads such a number as Infinity, and leaves the speed out.
        raw = '{"type": "capabilities", "data": {"version": "1", "features": {"m4b": {}, "playbackRate": {"min": 1, "max": 1' + "0" * 400 + "}}}}"
        self.assertEqual(sender.read_capabilities(parse_bus_message(raw)), {"version": "1", "features": {"m4b": {}}})

    def test_queue_edits_match_shared_vector(self):
        for case in vector("queue-edit.json")["cases"]:
            with self.subTest(case["name"]):
                request = case["input"]["request"]
                options = request["options"]
                if request["command"] == "GetQueue":
                    built = build_message("GetQueue", "https://a.example", "token", "user", {})
                elif request["command"] == "QueueInsertNext":
                    built = build_message(request["command"], "https://a.example", "token", "user", sender.queue_insert_next_options(options["items"], options["baseVersion"]))
                elif request["command"] == "QueueRemove":
                    built = build_message(request["command"], "https://a.example", "token", "user", sender.queue_remove_options(options["index"], options["id"], options["baseVersion"]))
                else:
                    built = build_message(request["command"], "https://a.example", "token", "user", sender.queue_move_options(options["from"], options["to"], options["id"], options["baseVersion"]))
                self.assertEqual({"command": built["command"], "options": built["options"]}, request)

                def read(data: dict) -> dict:
                    return {"version": data["version"], "index": data["index"], "ids": [item["id"] for item in data["items"]]}

                bus = [parse_bus_message(json.dumps(message)) for message in case["expected"]]
                for message, expected in zip(bus, case["expected"]):
                    if expected["type"] == "queue":
                        self.assertEqual(sender.read_queue(message), read(expected["data"]))
                        self.assertIsNone(sender.read_queue_rejected(message))
                    else:
                        self.assertEqual(sender.read_queue_rejected(message), expected["data"])
                        self.assertIsNone(sender.read_queue(message))
                # A refusal is followed by the queue: the last one published is the receiver's word.
                self.assertEqual(sender.wait_for_queue(bus, 0, timeout=0), read(case["expected"][-1]["data"]))

    def test_sleep_timer_matches_shared_vector(self):
        for case in vector("sleep-timer.json")["cases"]:
            with self.subTest(case["name"]):
                requests = [case["input"]["request"], *(step["request"] for step in case["input"]["steps"] if "request" in step)]
                for request in requests:
                    if request["command"] != "SetSleepTimer":
                        continue
                    options = request["options"]
                    value = options.get("seconds", options.get("positionSeconds"))
                    built = build_message("SetSleepTimer", "https://a.example", "token", "user", sender.sleep_timer_options(options["mode"], value))
                    self.assertEqual({"command": built["command"], "options": built["options"]}, request)
                for message in case["expected"]["messages"]:
                    self.assertEqual(sender.read_sleep_timer(parse_bus_message(json.dumps(message))), message["data"])

    def test_playback_rate_matches_shared_vector(self):
        cases = vector("playback-rate.json")["cases"]
        # The range the receiver announces for the media every case plays but the live one.
        announced = next(case["expected"]["feature"] for case in cases if case["expected"].get("feature"))
        for case in cases:
            with self.subTest(case["name"]):
                request = case["input"]["request"]
                if request["command"] == "SetPlaybackRate":
                    options = sender.playback_rate_options(request["options"]["rate"])
                else:
                    options = {}
                built = build_message(request["command"], "https://a.example", "token", "user", options)
                self.assertEqual({"command": built["command"], "options": built["options"]}, request)
                expected = case["expected"]
                if "playbackRate" in expected:
                    self.assertEqual(sender.rate_on_receiver(request["options"]["rate"], announced), expected["playbackRate"])
                    continue
                features = {"playbackRate": expected["feature"]} if expected["feature"] else {}
                read = sender.read_capabilities(parse_bus_message(json.dumps({"data": {"features": features}, "type": "capabilities"})))
                self.assertEqual(read["features"].get("playbackRate"), expected["feature"])

    def test_a_sleep_timer_that_does_not_read_is_none(self):
        for data in (
            {"mode": "chapter", "remainingSeconds": None, "expired": False},
            {"mode": "duration", "remainingSeconds": None, "expired": False},
            {"mode": "duration", "remainingSeconds": -1, "expired": False},
            {"mode": "off", "remainingSeconds": None, "expired": "no"},
            {"mode": [], "remainingSeconds": None, "expired": False},
            {"mode": {}, "remainingSeconds": None, "expired": False},
        ):
            with self.subTest(data=data):
                self.assertIsNone(sender.read_sleep_timer(parse_bus_message(json.dumps({"data": data, "type": "sleepTimer"}))))
        self.assertIsNone(sender.read_sleep_timer(parse_bus_message(json.dumps({"data": {"version": 1}, "type": "queue"}))))

    def test_a_queue_that_does_not_read_is_no_queue(self):
        for data in ({"version": "1", "index": 0, "items": []}, {"version": 1, "index": 1, "items": [{"id": "a"}]}, {"version": 1, "index": 0, "items": [{}]}):
            with self.subTest(data=data):
                self.assertIsNone(sender.read_queue(parse_bus_message(json.dumps({"data": data, "type": "queue"}))))
        self.assertIsNone(sender.wait_for_queue([], 0, timeout=0))

    def test_only_an_answer_after_the_request_is_its_answer(self):
        answer = {"data": {"features": {"queueEdit": {}}, "protocol": 1, "version": "1a2b3c4"}, "type": "capabilities"}
        bus = [
            parse_bus_message(json.dumps(answer)),
            parse_bus_message(json.dumps({"message": "Unknown command: SetPlaybackRate", "type": "error"})),
        ]
        self.assertEqual(sender.wait_for_capabilities(bus, 1, timeout=0), {"version": None, "features": {}})

    def test_summarize_bus_reads_the_position_of_every_status_message(self):
        # Every status message carries the receiver's state, not only the progress reports: after a
        # pause or a stop, the last position is the one that message gave.
        for case in vector("bus-messages.json")["cases"]:
            state = (case["expected"].get("data") or {}).get("PlayState")
            if state is None:
                continue
            with self.subTest(case["name"]):
                summary = summarize_bus([parse_bus_message(bus_payload(case))])
                self.assertEqual(summary["lastProgress"]["positionSeconds"], state["PositionTicks"] / 10_000_000)
                self.assertEqual(summary["lastProgress"]["isPaused"], state["IsPaused"])


@dataclass
class FakeStatus:
    player_state: str = "IDLE"
    current_time: float = 0.0
    media_custom_data: dict = None


class FakeMediaController:
    def __init__(self, states):
        self.states = list(states)
        self.status = FakeStatus(*self.states[0])
        self.updates = 0

    def update_status(self, callback_function=None):
        self.updates += 1
        if len(self.states) > 1:
            self.states.pop(0)
        self.status = FakeStatus(*self.states[0])
        if callback_function:
            callback_function(True, None)


class FakeCast:
    def __init__(self, states):
        self.media_controller = FakeMediaController(states)


def custom(item_id: str, play_session: str, method: str = "DirectStream") -> dict:
    return {"itemId": item_id, "playSessionId": play_session, "playMethod": method}


def seen(state: str, answered: bool = True, media_session: bool = True) -> sender.MediaSample:
    return sender.MediaSample(at=0.0, player_state=state, current_time=0.0, custom_data={}, answered=answered, media_session=media_session)


class SilentCast(FakeCast):
    """A receiver that stopped answering status requests: pychromecast keeps its last status."""

    def __init__(self, states):
        super().__init__(states)
        self.media_controller.update_status = lambda callback_function=None: None


class FailingCast(FakeCast):
    """A status request that failed: pychromecast calls the callback with False, after a closed socket
    or a failed write, and keeps its last status."""

    def __init__(self, states):
        super().__init__(states)
        self.media_controller.update_status = lambda callback_function=None: callback_function(False, None)


class WatchTests(unittest.TestCase):
    # The receiver keeps the token of the last message for its own requests (progress,
    # transcoded segments); a sign-out while it still plays would cut them off.
    def test_sign_out_waits_for_the_receiver_to_stop(self):
        self.assertFalse(should_sign_out(seen("PLAYING")))
        self.assertFalse(should_sign_out(seen("PAUSED")))
        self.assertFalse(should_sign_out(seen("BUFFERING")))
        self.assertTrue(should_sign_out(seen("IDLE")))

    def test_a_stop_the_receiver_did_not_obey_keeps_the_token(self):
        # A Stop lost on the way, or ignored, leaves the receiver playing with the token: revoking
        # it after any stop cut the stream on the TV.
        self.assertFalse(should_sign_out(seen("PLAYING")))

    def test_a_state_unread_after_sending_keeps_the_token(self):
        # A Ctrl-C during the watch, or a lost connection, leaves the state unknown while the
        # receiver may well play with the token: revoking it broke the playback on the TV.
        self.assertFalse(should_sign_out(None))

    def test_only_a_receiver_seen_idle_lets_the_token_go(self):
        # pychromecast says UNKNOWN until a status arrives, and keeps its last one when a request
        # goes unanswered: neither is a receiver seen idle.
        self.assertFalse(should_sign_out(seen("UNKNOWN")))
        self.assertFalse(should_sign_out(seen("IDLE", answered=False)))

    def test_a_receiver_that_answers_it_has_no_media_lets_the_token_go(self):
        # An answer with no media session leaves pychromecast's state UNKNOWN: nothing plays.
        self.assertTrue(should_sign_out(seen("UNKNOWN", media_session=False)))
        self.assertFalse(should_sign_out(seen("UNKNOWN", answered=False, media_session=False)))

    def test_a_status_request_left_unanswered_is_not_an_answer(self):
        cast = SilentCast([("IDLE", 0.0, {})])
        status = refresh_status(cast, timeout=0.01)
        self.assertFalse(status.answered)
        self.assertEqual(status.player_state, "IDLE")
        self.assertTrue(refresh_status(FakeCast([("IDLE", 0.0, {})]), timeout=0.5).answered)

    def test_a_status_request_that_failed_is_not_an_answer(self):
        # The callback ran, with False: the cached IDLE it leaves let the run revoke a token the
        # receiver may still play with.
        status = refresh_status(FailingCast([("IDLE", 0.0, {})]), timeout=0.5)
        self.assertFalse(status.answered)
        self.assertFalse(should_sign_out(status))

    def test_watch_raises_named_timeout_when_never_playing(self):
        cast = FakeCast([("IDLE", 0.0, {})])
        with self.assertRaises(SenderTimeout) as caught:
            wait_for_playing(cast, sender.Load("item-1"), timeout=0.2, every=0.05)
        self.assertIn("playing", str(caught.exception))
        self.assertEqual(caught.exception.what, "playing")

    def test_wait_for_playing_returns_the_first_playing_sample(self):
        cast = FakeCast([("BUFFERING", 0.0, custom("item-1", "ps-1")), ("PLAYING", 1.5, custom("item-1", "ps-1"))])
        sample = wait_for_playing(cast, sender.Load("item-1"), timeout=1.0, every=0.01)
        self.assertEqual(sample.player_state, "PLAYING")
        self.assertEqual(sample.custom_data["playMethod"], "DirectStream")

    def test_wait_for_playing_skips_the_media_still_on_the_receiver(self):
        # The receiver still plays V01 when V02 is sent: its cached PLAYING is not the new load.
        cast = FakeCast(
            [("PLAYING", 300.0, custom("item-v01", "ps-0")), ("BUFFERING", 0.0, custom("item-v02", "ps-1")), ("PLAYING", 0.5, custom("item-v02", "ps-1"))]
        )
        sample = wait_for_playing(cast, sender.Load("item-v02", previous_session="ps-0"), timeout=1.0, every=0.01)
        self.assertEqual(sample.custom_data, custom("item-v02", "ps-1"))
        self.assertEqual(sample.current_time, 0.5)

    def test_wait_for_playing_times_out_on_a_stale_status_alone(self):
        cast = FakeCast([("PLAYING", 300.0, custom("item-v01", "ps-0"))])
        with self.assertRaises(SenderTimeout):
            wait_for_playing(cast, sender.Load("item-v02", previous_session="ps-0"), timeout=0.2, every=0.05)

    def test_wait_for_playing_skips_the_item_under_its_previous_play_session(self):
        # A recast of the item already on the TV: only a new play session is the new load.
        cast = FakeCast([("PLAYING", 300.0, custom("item-1", "ps-0")), ("PLAYING", 302.0, custom("item-1", "ps-0")), ("PLAYING", 0.5, custom("item-1", "ps-1"))])
        sample = wait_for_playing(cast, sender.Load("item-1", previous_session="ps-0"), timeout=1.0, every=0.01)
        self.assertEqual(sample.custom_data["playSessionId"], "ps-1")
        with self.assertRaises(SenderTimeout):
            wait_for_playing(FakeCast([("PLAYING", 300.0, custom("item-1", "ps-0"))]), sender.Load("item-1", previous_session="ps-0"), timeout=0.2, every=0.05)

    def test_wait_for_playing_fails_at_once_on_a_receiver_error(self):
        bus = [BusMessage(type="playbackerror", message="RateLimitExceeded"), BusMessage(type="playbackstart", data={"PlayState": {"PositionTicks": 0}})]
        cast = FakeCast([("IDLE", 0.0, {})])
        load = sender.Load("item-1", bus_start=len(bus))
        bus.append(BusMessage(type="playbackerror", message="NotAllowed"))
        started = time.monotonic()
        with self.assertRaises(sender.LoadFailed) as caught:
            wait_for_playing(cast, load, bus, timeout=5.0, every=0.01)
        self.assertLess(time.monotonic() - started, 1.0)
        self.assertEqual(str(caught.exception), "playbackerror: NotAllowed")

    def test_an_error_before_the_send_does_not_fail_the_load(self):
        bus = [BusMessage(type="connectionerror", message="")]
        cast = FakeCast([("BUFFERING", 0.0, custom("item-1", "ps-1")), ("PLAYING", 1.0, custom("item-1", "ps-1"))])
        sample = wait_for_playing(cast, sender.Load("item-1", bus_start=len(bus)), bus, timeout=1.0, every=0.01)
        self.assertEqual(sample.player_state, "PLAYING")

    def test_watch_samples_the_media_status(self):
        cast = FakeCast([("PLAYING", 1.0, {}), ("PLAYING", 2.0, {}), ("PLAYING", 3.0, {})])
        started = time.monotonic()
        seen = []
        samples = watch(cast, seconds=0.1, every=0.03, on_sample=seen.append)
        self.assertGreaterEqual(len(samples), 2)
        self.assertEqual(seen, samples)
        self.assertTrue(all(s.player_state == "PLAYING" for s in samples))
        self.assertLess(time.monotonic() - started, 1.0)
        self.assertGreater(samples[-1].at, samples[0].at)
        self.assertGreaterEqual(cast.media_controller.updates, 2)

    def test_refresh_status_waits_for_the_receiver_answer(self):
        cast = FakeCast([("PAUSED", 4.0, {"playMethod": "DirectPlay"})])
        self.assertEqual(refresh_status(cast, timeout=0.5).player_state, "PAUSED")
        self.assertEqual(cast.media_controller.updates, 1)


def status_message(kind: str, seconds: float, paused: bool = False, play_session: str = "ps-1") -> str:
    state = {"PlaySessionId": play_session, "PositionTicks": round(seconds * TICKS_PER_SECOND), "PlayMethod": "Transcode", "IsPaused": paused}
    return json.dumps({"data": {"PlayState": state, "NowPlayingItem": {"Id": "x"}}, "type": kind})


def final_status(player_state: str, play_session: str | None = "ps-1") -> sender.MediaSample:
    """The status the sender reads after an Identify."""
    return sender.MediaSample(at=0.0, player_state=player_state, current_time=0.0, custom_data=custom("x", play_session) if play_session else {})


class BusCollectorTests(unittest.TestCase):
    def test_collect_parses_and_keeps_every_message(self):
        collector = BusCollector()
        collector.collect(status_message("playbackstart", 0))
        collector.collect("garbage")
        self.assertEqual([m.type for m in collector.bus], ["playbackstart", "invalid"])
        self.assertEqual(collector.bus[0].data["PlayState"]["PositionTicks"], 0)

    def test_summarize_bus_counts_types_and_keeps_the_last_position(self):
        # The receiver reports its state several times a second with the whole item inside:
        # a proof needs counts and the last position, not hundreds of copies of the item. The last
        # one here is the pause, which is no progress report.
        collector = BusCollector()
        collector.collect(status_message("playbackstart", 0))
        collector.collect(status_message("playbackprogress", 1))
        collector.collect(status_message("playstatechange", 3, paused=True))
        collector.collect('{"message":"NoCompatibleStream","type":"playbackerror"}')
        summary = summarize_bus(collector.bus)
        self.assertEqual(summary["counts"], {"playbackstart": 1, "playbackprogress": 1, "playstatechange": 1, "playbackerror": 1})
        self.assertEqual(summary["lastProgress"], {"positionSeconds": 3.0, "playMethod": "Transcode", "isPaused": True})
        self.assertEqual(summary["errors"], ["playbackerror: NoCompatibleStream"])
        self.assertNotIn("identifyAnswered", summary)

    def test_the_playbackstop_answering_identify_is_not_a_stop(self):
        # A receiver that plays or pauses answers Identify with a playbackstop carrying its state, its
        # play session among it, and plays on: only a playbackstop after that answer is a stop.
        collector = BusCollector()
        collector.collect(status_message("playbackprogress", 10))
        identified_at = len(collector.bus)
        collector.collect(status_message("playbackstop", 12))
        collector.collect(status_message("playbackprogress", 13))
        for final in (final_status("PLAYING"), final_status("PAUSED")):
            with self.subTest(final.player_state):
                summary = summarize_bus(collector.bus, identified_at, final)
                self.assertEqual(summary["counts"], {"playbackprogress": 2})
                self.assertTrue(summary["identifyAnswered"])
                self.assertEqual(summary["lastProgress"]["positionSeconds"], 13.0)
        collector.collect(status_message("playbackstop", 14))
        self.assertEqual(summarize_bus(collector.bus, identified_at, final_status("PLAYING"))["counts"], {"playbackprogress": 2, "playbackstop": 1})

    def test_the_playbackstart_answering_identify_is_not_a_start(self):
        # The Streamyfin receiver answers Identify with a playbackstart carrying its state, where the
        # Jellyfin one sends a playbackstop: either is the answer, and neither counts.
        collector = BusCollector()
        collector.collect(status_message("playbackstart", 0))
        collector.collect(status_message("playbackprogress", 10))
        identified_at = len(collector.bus)
        collector.collect(status_message("playbackstart", 12))
        collector.collect(status_message("playbackprogress", 13))
        summary = summarize_bus(collector.bus, identified_at, final_status("PLAYING"))
        self.assertEqual(summary["counts"], {"playbackstart": 1, "playbackprogress": 2})
        self.assertTrue(summary["identifyAnswered"])

    def test_a_playbackstop_of_media_no_longer_playing_is_a_stop(self):
        # Playing when read, the media ended as the Identify left: the receiver's playbackstop is a
        # real stop, and the Identify reached an idle receiver, which does not answer. Nor does the
        # stop of a track the queue moved past answer for the next one.
        collector = BusCollector()
        collector.collect(status_message("playbackprogress", 10))
        identified_at = len(collector.bus)
        collector.collect(status_message("playbackstop", 12))
        for final in (final_status("IDLE", None), final_status("PLAYING", "ps-2")):
            with self.subTest(final.player_state):
                summary = summarize_bus(collector.bus, identified_at, final)
                self.assertEqual(summary["counts"], {"playbackprogress": 1, "playbackstop": 1})
                self.assertFalse(summary["identifyAnswered"])

    def test_a_position_that_is_not_a_number_does_not_stop_the_summary(self):
        # Every status message's position is read; a malformed one raised a TypeError that cost the
        # run its final note and the matrix its report.
        message = BusMessage(type="playbackprogress", data={"PlayState": {"PositionTicks": "10000000", "PlayMethod": "DirectStream"}})
        summary = summarize_bus([message])
        self.assertIsNone(summary["lastProgress"]["positionSeconds"])
        self.assertEqual(summary["lastProgress"]["playMethod"], "DirectStream")

    def test_an_identify_left_unanswered_says_so(self):
        # Idle, the receiver shows its waiting screen and sends nothing back.
        collector = BusCollector()
        summary = summarize_bus(collector.bus, identified_at=0)
        self.assertEqual(summary["counts"], {})
        self.assertFalse(summary["identifyAnswered"])


class AppIdTests(unittest.TestCase):
    def test_an_app_id_is_eight_hex_digits_in_upper_case(self):
        self.assertEqual(sender.parse_app_id("c0ffee42"), "C0FFEE42")
        for bad in ("", "C0FFEE4", "C0FFEE420", "G0FFEE42", "C0FF EE42"):
            with self.subTest(bad=bad), self.assertRaises(argparse.ArgumentTypeError):
                sender.parse_app_id(bad)


class ConnectTests(unittest.TestCase):
    def connect(self, device):
        hosts = []
        cast = mock.Mock()
        pychromecast = types.SimpleNamespace(get_chromecast_from_host=lambda host, timeout=None: hosts.append(host) or cast)
        dial = types.SimpleNamespace(get_device_info=lambda host, timeout=30: device)
        with mock.patch.dict(sys.modules, {"pychromecast": pychromecast, "pychromecast.dial": dial}):
            self.assertIs(sender.connect(types.SimpleNamespace(host="living-room.example.test")), cast)
        return hosts[0]

    def test_a_cast_reached_by_its_address_learns_the_devices_own_id(self):
        # pychromecast takes a device's id from its mDNS record only: reached by address, the cast had
        # none, so the bench could not send it as the app does.
        self.assertEqual(self.connect(types.SimpleNamespace(uuid=DEVICE_UUID))[2], DEVICE_UUID)

    def test_a_device_that_does_not_say_its_id_is_still_reached(self):
        self.assertIsNone(self.connect(None)[2])


class LaunchTests(unittest.TestCase):
    def test_fresh_launch_restarts_a_running_receiver(self):
        # The receiver keeps the device name of the first message it got: a measure on a receiver
        # another sender started would run under that sender's name.
        cast = FakeReceiver(app_id=RECEIVER_APP_ID)
        sender.launch(cast, fresh=True)
        self.assertEqual(cast.events, ["quit", "start"])
        self.assertEqual(cast.app_id, RECEIVER_APP_ID)

    def test_launch_keeps_a_running_receiver_and_starts_a_missing_one(self):
        running = FakeReceiver(app_id=RECEIVER_APP_ID)
        sender.launch(running)
        self.assertEqual(running.events, [])
        other = FakeReceiver(app_id=OTHER_APP_ID)
        sender.launch(other, fresh=True)
        self.assertEqual(other.events, ["start"])
        self.assertEqual(other.app_id, RECEIVER_APP_ID)

    def test_launch_starts_the_app_it_is_given(self):
        cast = FakeReceiver(app_id=RECEIVER_APP_ID)
        sender.launch(cast, OTHER_APP_ID, fresh=True)
        # The app asked for is not the one running: there is nothing of its own to quit first.
        self.assertEqual(cast.events, ["start"])
        self.assertEqual(cast.app_id, OTHER_APP_ID)

    def test_a_launch_the_device_refuses_says_which_app(self):
        cast = FakeReceiver(app_id=None)
        cast.start_app = mock.Mock(side_effect=RuntimeError("Failed to execute start app"))
        with self.assertRaises(sender.LaunchRefused) as refused:
            sender.launch(cast, OTHER_APP_ID)
        self.assertEqual(refused.exception.app_id, OTHER_APP_ID)
        self.assertIn("Failed to execute start app", refused.exception.reason)


class ReceiverTokensTests(unittest.TestCase):
    def test_tokens_are_kept_per_server_profile_and_target_for_the_owner_only(self):
        from bench.jellyfin import AuthSession

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tokens.json"
            tokens = sender.ReceiverTokens(path)
            tokens.put("beta13", "test", "Living room", AuthSession("tok1", "user-1"))
            tokens.put("beta13", "test", "Kitchen", AuthSession("tok2", "user-1"))
            self.assertEqual(sender.ReceiverTokens(path).get("beta13", "test", "Living room"), AuthSession("tok1", "user-1"))
            self.assertIsNone(tokens.get("beta13", "standard", "Living room"))
            self.assertIsNone(tokens.get("beta12", "test", "Living room"))
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            tokens.drop("beta13", "test", "Living room")
            self.assertIsNone(tokens.get("beta13", "test", "Living room"))
            self.assertEqual(tokens.get("beta13", "test", "Kitchen"), AuthSession("tok2", "user-1"))
            tokens.drop("beta13", "test", "Kitchen")
            self.assertEqual(json.loads(path.read_text()), {})

    def test_an_interrupted_write_leaves_the_previous_tokens(self):
        # The file was truncated as it opened: a Ctrl-C before the write ended left it empty, and
        # the next run failed on it with every token it held lost.
        from bench.jellyfin import AuthSession

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tokens.local.json"
            tokens = sender.ReceiverTokens(path)
            tokens.put("beta13", "test", "Living room", AuthSession("tok1", "user-1"))
            with mock.patch("bench.sender.json.dumps", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
                tokens.put("beta13", "test", "Kitchen", AuthSession("tok2", "user-1"))
            self.assertEqual(sender.ReceiverTokens(path).get("beta13", "test", "Living room"), AuthSession("tok1", "user-1"))
            self.assertEqual([entry.name for entry in Path(tmp).iterdir() if entry.suffix == ".tmp"], [])

    def test_a_write_waits_for_another_run_to_finish_its_own(self):
        # Two runs ending together read the same file, and the later write dropped the other's
        # token: alive on the server with no record left to revoke it.
        import fcntl
        import threading

        from bench.jellyfin import AuthSession

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tokens.local.json"
            tokens = sender.ReceiverTokens(path)
            writer = threading.Thread(target=tokens.put, args=("beta13", "test", "Kitchen", AuthSession("tok2", "user-1")))
            with open(tokens.lock_path, "a") as other_run:
                fcntl.flock(other_run, fcntl.LOCK_EX)
                writer.start()
                writer.join(0.3)
                self.assertTrue(writer.is_alive())
                self.assertFalse(path.exists())
            writer.join(5)
            self.assertEqual(tokens.get("beta13", "test", "Kitchen"), AuthSession("tok2", "user-1"))

    def test_a_replaced_token_waits_for_its_sign_out(self):
        # A token another write replaced was still valid on the server, with no record left of it.
        from bench.jellyfin import AuthSession

        with tempfile.TemporaryDirectory() as tmp:
            tokens = sender.ReceiverTokens(Path(tmp) / "tokens.local.json")
            tokens.put("beta13", "test", "Living room", AuthSession("tok1", "user-1"))
            tokens.put("beta13", "test", "Living room", AuthSession("tok1", "user-1"))
            self.assertEqual(tokens.orphans("beta13", "test"), [])
            tokens.put("beta13", "test", "Living room", AuthSession("tok2", "user-1"))
            self.assertEqual(tokens.orphans("beta13", "test"), [AuthSession("tok1", "user-1")])
            self.assertEqual(stat.S_IMODE(tokens.path.stat().st_mode), 0o600)
            tokens.forget_orphan("beta13", "test", "tok1")
            self.assertEqual(tokens.orphans("beta13", "test"), [])
            self.assertNotIn("orphans", json.loads(tokens.path.read_text()))

    def test_a_replaced_token_leaves_its_sessions_cap_behind(self):
        # An orphan is a token to sign out: the cap of the session it drove is not kept with it.
        from bench.jellyfin import AuthSession

        with tempfile.TemporaryDirectory() as tmp:
            tokens = sender.ReceiverTokens(Path(tmp) / "tokens.local.json")
            tokens.put("beta13", "test", "Living room", AuthSession("tok1", "user-1"), 3_000_000)
            self.assertEqual(tokens.max_bitrate("beta13", "test", "Living room"), 3_000_000)
            tokens.put("beta13", "test", "Living room", AuthSession("tok2", "user-1"))
            stored = json.loads(tokens.path.read_text())
            self.assertEqual(stored["orphans"]["beta13"]["test"], [{"token": "tok1", "userId": "user-1"}])
            self.assertIsNone(tokens.max_bitrate("beta13", "test", "Living room"))

    def test_a_token_is_never_both_held_and_orphaned(self):
        # Split over two files, a run stopped between the orphan's write and the held token's left
        # the old token in both, and the next run revoked the token the receiver still held. Each
        # write is stopped in turn: the store is the one before the put or the one after it.
        from bench.jellyfin import AuthSession

        before = ("tok1", [])
        after = ("tok2", ["tok1"])
        for stopped in (1, 2):
            with self.subTest(stopped_write=stopped), tempfile.TemporaryDirectory() as tmp:
                tokens = sender.ReceiverTokens(Path(tmp) / "tokens.local.json")
                tokens.put("beta13", "test", "Living room", AuthSession("tok1", "user-1"))
                writes = []
                # The patch replaces os.replace for every caller, this double included.
                real_replace = os.replace

                def stop_at_write(source, destination, stopped=stopped):
                    writes.append(destination)
                    if len(writes) == stopped:
                        raise OSError("run stopped during a write")
                    real_replace(source, destination)

                with mock.patch("bench.sender.os.replace", side_effect=stop_at_write), contextlib.suppress(OSError):
                    tokens.put("beta13", "test", "Living room", AuthSession("tok2", "user-1"))
                state = (tokens.get("beta13", "test", "Living room").token, [orphan.token for orphan in tokens.orphans("beta13", "test")])
                self.assertIn(state, (before, after))
                if stopped == 1:
                    # Nothing reached the disk: the held token stays and no orphan is added.
                    self.assertEqual(state, before)

    def test_a_receiver_driven_by_one_run_is_refused_to_another(self):
        with tempfile.TemporaryDirectory() as tmp:
            tokens = sender.ReceiverTokens(Path(tmp) / "tokens.local.json")
            with tokens.claim("Living room"):
                with self.assertRaises(sender.ReceiverBusy) as caught, sender.ReceiverTokens(tokens.path).claim("Living room"):
                    pass
                self.assertIn("Living room", str(caught.exception))
                # Another receiver is another lock.
                with sender.ReceiverTokens(tokens.path).claim("Kitchen"):
                    pass
            with sender.ReceiverTokens(tokens.path).claim("Living room"):
                pass

    def test_names_that_differ_only_in_punctuation_are_two_receivers(self):
        # Both names gave the file den-tv: a run on one receiver was refused while it was free.
        with tempfile.TemporaryDirectory() as tmp:
            tokens = sender.ReceiverTokens(Path(tmp) / "tokens.local.json")
            self.assertNotEqual(tokens.claim_path("Den TV"), tokens.claim_path("Den-TV"))
            with tokens.claim("Den TV"), sender.ReceiverTokens(tokens.path).claim("Den-TV"):
                pass

    def test_the_file_lives_where_git_and_biome_ignore_it(self):
        self.assertEqual(sender.TOKENS_PATH, Path(__file__).resolve().parents[1] / "receiver-tokens.local.json")
        tokens = sender.ReceiverTokens()
        for path in (tokens.lock_path, tokens.claim_path("Living room")):
            with self.subTest(path=path.name):
                self.assertEqual(path.parent, sender.TOKENS_PATH.parent)
                self.assertTrue(fnmatch.fnmatch(path.name, "*.local.*"), path.name)

    def test_a_record_without_an_app_belongs_to_jellyfins_receiver(self):
        # Kept before the bench recorded apps, when it drove Jellyfin's receiver only: read as the
        # Streamyfin stable one since the default moved, it passed for a token of the app driven now.
        from bench.jellyfin import AuthSession

        with tempfile.TemporaryDirectory() as root:
            tokens = sender.ReceiverTokens(Path(root) / "tokens.json")
            tokens.path.write_text(json.dumps({"held": {"beta13": {"test": {"Living room": {"token": "t", "userId": "u"}}}}}))
            self.assertEqual(tokens.held_app("beta13", "test", "Living room"), sender.JELLYFIN_RECEIVER_APP_ID)
            self.assertIsNone(tokens.held_app("beta13", "test", "Den"))
            tokens.put("beta13", "test", "Den", AuthSession(token="t2", user_id="u"), app_id=OTHER_APP_ID)
            self.assertEqual(tokens.held_app("beta13", "test", "Den"), OTHER_APP_ID)


def sender_main(*args: str) -> int:
    return sender.main(["--server", "beta13", "--target", "Living room", *args])


def keep_tokens_without_apps(root: Path) -> None:
    """Rewrites the token store as the bench kept it before it recorded an app with each token."""
    path = root / "receiver-tokens.local.json"
    data = json.loads(path.read_text())
    for profiles in data["held"].values():
        for targets in profiles.values():
            for entry in targets.values():
                del entry["appId"]
    path.write_text(json.dumps(data))


class ReadHookServer(FakeServer):
    """A server that runs `on_read` before each read of its sessions."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.on_read = lambda: None

    def client(self, *args, **kwargs) -> FakeClient:
        server = self

        class Client(FakeClient):
            def sessions(self, token: str) -> list[dict]:
                server.on_read()
                return super().sessions(token)

        return Client(self)


class StopReportingReceiver(FakeReceiver):
    """A receiver whose server session shows what it plays. Its stop reaches the server a few reads
    of the sessions after its status reads idle, with the token of its last message: a token revoked
    by then answers the report 401, and the server goes on showing the receiver playing."""

    def __init__(self, server: FakeServer, reads_before_report: int = 2):
        super().__init__()
        self.server = server
        self.reads_before_report = reads_before_report
        self.reads_left: int | None = None
        self.rejected_reports = 0
        self.device = to_receiver_device_name(receiver_name_for({"friendlyName": "Living room", "deviceId": None}))

    def send(self, message: dict) -> None:
        super().send(message)
        if message["command"] == "PlayNow":
            item = message["options"]["items"][0]["Id"]
            self.server.sessions = [{"Id": "rx", "DeviceName": self.device, "Client": "Chromecast", "UserId": "user-1", "NowPlayingItem": {"Id": item}, "PlayState": {}}]
        elif message["command"] == "Stop":
            self.reads_left = self.reads_before_report

    def server_read(self) -> None:
        if self.reads_left is None:
            return
        self.reads_left -= 1
        if self.reads_left <= 0:
            self.report_stop()

    def report_stop(self) -> None:
        if self.reads_left is None:
            return
        self.reads_left = None
        if self.token not in self.server.live:
            self.rejected_reports += 1
            return
        for session in self.server.sessions:
            session.pop("NowPlayingItem", None)


class BufferingUntilIdentify(FakeReceiver):
    """A receiver still buffering whenever the sender reads its state, and playing by the time an
    Identify reaches it."""

    def update_status(self, callback_function=None) -> None:
        if self.status.player_state != "BUFFERING":
            super().update_status(callback_function)
        elif callback_function:
            callback_function(True, None)

    def send(self, message: dict) -> None:
        if message["command"] == "Identify" and self.status.player_state == "BUFFERING":
            self.status.player_state = "PLAYING"
        super().send(message)


class LateIdentifyAnswer(FakeReceiver):
    """A receiver whose answer to Identify reaches the sender only once its status was read after the
    send, as a socket can deliver it."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.held: list = []
        self.read_after_identify = False

    def send(self, message: dict) -> None:
        before = len(self.bus)
        super().send(message)
        if message["command"] == "Identify":
            self.held.extend(self.bus[before:])
            del self.bus[before:]

    def update_status(self, callback_function=None) -> None:
        super().update_status(callback_function)
        self.read_after_identify = bool(self.held)

    def deliver(self) -> None:
        if self.read_after_identify:
            self.bus.extend(self.held)
            self.held.clear()


class SenderMainTests(unittest.TestCase):
    def test_every_message_names_the_cast_device_as_the_app_does(self):
        # The app sends the Cast device's own id, which the receiver takes as its DeviceId. Without it
        # the receiver made one from the name, and the same TV showed up as two devices on the server.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver):
            sender_main("play-now", "--item", "V01", "--watch", "0")
            sender_main("stop")
        self.assertEqual([message["command"] for message in receiver.received], ["PlayNow", "Stop"])
        self.assertEqual([message.get("receiverId") for message in receiver.received], [DEVICE_UUID.hex] * 2)

    def test_a_device_without_an_id_sends_none(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver(uuid=None)
        with bench_run(server, receiver):
            sender_main("play-now", "--item", "V01", "--watch", "0")
        self.assertNotIn("receiverId", receiver.received[-1])

    def test_an_interrupted_play_keeps_the_token_the_receiver_plays_with(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run, mock.patch("bench.sender.watch", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                sender_main("play-now", "--item", "V01", "--watch", "20")
            report = run.report_text()
        self.assertEqual(server.revoked, [])
        self.assertIn(receiver.token, server.live)
        self.assertIn("token kept", report)

    def test_play_then_stop_leaves_no_token_alive(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver):
            self.assertEqual(sender_main("play-now", "--item", "V01", "--watch", "0"), 0)
            self.assertEqual(receiver.status.player_state, "PLAYING")
            self.assertEqual(sender_main("stop"), 0)
        self.assertEqual(server.live, [])
        # The stop went out with the token the receiver played with.
        self.assertEqual([m["accessToken"] for m in receiver.received], ["tok1", "tok1"])

    # Bench, 14/11: the token was revoked as soon as the receiver read IDLE, its own stop report then
    # answered 401, and the server showed it playing on its own until its cleanup.
    def test_a_stop_signs_out_once_the_receiver_reported_its_stop(self):
        server = ReadHookServer(items={"V01": V01})
        receiver = StopReportingReceiver(server)
        server.on_read = receiver.server_read
        with bench_run(server, receiver):
            sender_main("play-now", "--item", "V01", "--watch", "0")
            self.assertEqual(sender_main("stop"), 0)
            # What is still on its way reaches the server now.
            receiver.report_stop()
        self.assertEqual(receiver.rejected_reports, 0)
        self.assertEqual([session.get("NowPlayingItem") for session in server.sessions], [None])
        self.assertEqual(server.live, [])

    def test_a_stop_wait_cut_short_keeps_a_fresh_token_on_record(self):
        # A fresh play-now the receiver ends at once (a load it refuses): its token was never stored, and a
        # Ctrl-C during the wait for the stop report left it alive on the server with no record of it.
        class EndsAtOnce(FakeReceiver):
            def send(self, message: dict) -> None:
                super().send(message)
                if message["command"] == "PlayNow":
                    self.status = FakeStatus()

        server = FakeServer(items={"V01": V01})
        receiver = EndsAtOnce()
        with (
            bench_run(server, receiver) as run,
            mock.patch("bench.sender.wait_for_playing", side_effect=sender.LoadFailed(BusMessage(type="playbackerror", message="NotAllowed"))),
            mock.patch("bench.sender.wait_for_stop_report", side_effect=KeyboardInterrupt),
        ):
            with self.assertRaises(KeyboardInterrupt):
                sender_main("play-now", "--item", "V01", "--watch", "0")
            path = run.root / "receiver-tokens.local.json"
            stored = json.loads(path.read_text()) if path.exists() else {}
        self.assertIn("tok1", server.live)
        self.assertEqual(stored.get("held", {}).get("beta13", {}).get("test", {}).get("Living room", {}).get("token"), "tok1")

    def test_a_stop_report_that_never_comes_still_signs_out(self):
        # A receiver closed under the run never reports: the token goes all the same, after the wait.
        server = ReadHookServer(items={"V01": V01})
        receiver = StopReportingReceiver(server, reads_before_report=10_000)
        server.on_read = receiver.server_read
        with bench_run(server, receiver):
            sender_main("play-now", "--item", "V01", "--watch", "0")
            self.assertEqual(sender_main("stop"), 0)
        self.assertEqual(server.live, [])

    def test_a_later_command_reuses_the_token_the_receiver_holds(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver):
            sender_main("play-now", "--item", "V01", "--watch", "0")
            sender_main("pause")
            sender_main("status")
        self.assertEqual([m["command"] for m in receiver.received], ["PlayNow", "Pause"])
        self.assertEqual({m["accessToken"] for m in receiver.received}, {"tok1"})
        self.assertEqual(receiver.status.player_state, "PAUSED")
        self.assertEqual(server.live, ["tok1"])

    def test_identify_while_playing_is_not_counted_as_a_stop(self):
        # The receiver answers Identify with a playbackstop and plays on: the proof of an identify
        # must not read as a receiver that stopped.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0")
            self.assertEqual(sender_main("identify"), 0)
            [report] = [path for path in run.reports(".json") if "identify" in path.name]
            steps = json.loads(report.read_text())["steps"]
        bus = next(step["data"]["bus"] for step in steps if step["step"] == "final")
        self.assertEqual([message.type for message in receiver.bus], ["playbackstop"])
        self.assertNotIn("playbackstop", bus["counts"])
        self.assertTrue(bus["identifyAnswered"])
        self.assertEqual(receiver.status.player_state, "PLAYING")

    def test_identify_answered_after_its_state_was_read_is_not_counted_as_a_stop(self):
        # The state read before the send can be out of date when the Identify arrives: still buffering
        # when read, after a seek that reloads say, the receiver plays by then and answers it.
        server = FakeServer()
        receiver = BufferingUntilIdentify(status=FakeStatus("BUFFERING", 0.0, custom("item-1", "ps-1")))
        with bench_run(server, receiver) as run:
            # Started elsewhere, the session's cap is unknown and the command states one.
            self.assertEqual(sender_main("identify", "--max-bitrate", "8000000"), 0)
            [report] = run.reports(".json")
            steps = json.loads(report.read_text())["steps"]
        bus = next(step["data"]["bus"] for step in steps if step["step"] == "final")
        self.assertEqual([message.type for message in receiver.bus], ["playbackstop"])
        self.assertNotIn("playbackstop", bus["counts"])
        self.assertTrue(bus["identifyAnswered"])

    def test_identify_answered_after_the_status_read_is_still_seen(self):
        # A fixed wait then one status read summed the bus up before a late answer: reported as
        # unanswered, and the answer counted as a stop.
        server = FakeServer(items={"V01": V01})
        receiver = LateIdentifyAnswer()
        waits = types.SimpleNamespace(sleep=lambda _seconds: receiver.deliver(), monotonic=time.monotonic, strftime=time.strftime)
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0")
            with mock.patch("bench.sender.time", waits):
                self.assertEqual(sender_main("identify"), 0)
            [report] = [path for path in run.reports(".json") if "identify" in path.name]
            steps = json.loads(report.read_text())["steps"]
        bus = next(step["data"]["bus"] for step in steps if step["step"] == "final")
        self.assertTrue(bus["identifyAnswered"])
        self.assertNotIn("playbackstop", bus["counts"])

    def test_a_start_too_large_for_ticks_is_a_usage_error(self):
        # Above about 1.8e301 seconds the tick count overflows to inf, and int() raised an
        # OverflowError past main instead of a usage error.
        import contextlib
        import io

        server = FakeServer(items={"V01": V01})
        with bench_run(server, FakeReceiver()), contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as caught:
            sender_main("play-now", "--item", "V01", "--start-seconds", "1e302")
        self.assertEqual(caught.exception.code, 2)

    def test_a_later_command_carries_the_cap_the_play_started_with(self):
        # The receiver applies the cap of every message to the loads after it, and an audio change
        # reloads the stream: sent uncapped, it lifted the cap the run was measuring under.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver):
            sender_main("play-now", "--item", "V01", "--watch", "0", "--max-bitrate", "3000000")
            sender_main("audio", "--index", "2")
        self.assertEqual([m["command"] for m in receiver.received], ["PlayNow", "SetAudioStreamIndex"])
        self.assertEqual(receiver.received[-1]["maxBitrate"], 3000000)

    def test_a_cap_a_later_command_asks_for_is_the_session_cap_from_then_on(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0", "--max-bitrate", "3000000")
            sender_main("seek", "--seconds", "60", "--max-bitrate", "1500000")
            sender_main("pause")
            stored = json.loads((run.root / "receiver-tokens.local.json").read_text())
            # A new play starts a session of its own, uncapped unless it asks for a cap.
            sender_main("play-now", "--item", "V01", "--watch", "0")
            sender_main("unpause")
        self.assertEqual(
            [(m["command"], m["maxBitrate"]) for m in receiver.received],
            [("PlayNow", 3000000), ("Seek", 1500000), ("Pause", 1500000), ("PlayNow", 120000000), ("Unpause", 120000000)],
        )
        self.assertEqual(stored["held"]["beta13"]["test"]["Living room"], {"token": "tok1", "userId": "user-1", "appId": RECEIVER_APP_ID, "maxBitrate": 1500000})

    def test_a_container_is_refused_before_anything_is_sent(self):
        server = FakeServer(items={"P01": {"Id": "playlist-1", "Name": "Road trip", "Type": "Playlist", "IsFolder": True}})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            self.assertEqual(sender_main("play-now", "--item", "P01"), 2)
            report = run.report_text()
        self.assertEqual(receiver.received, [])
        self.assertEqual(server.live, [])
        self.assertIn("cannot cast Playlist playlist-1", report)

    def test_status_does_not_keep_a_token_it_never_handed(self):
        server = FakeServer()
        receiver = FakeReceiver(status=playing("item-from-the-app"))
        with bench_run(server, receiver):
            self.assertEqual(sender_main("status"), 0)
        self.assertEqual(receiver.received, [])
        self.assertEqual(server.issued, ["tok1"])
        self.assertEqual(server.live, [])

    def test_a_run_that_finds_the_receiver_idle_revokes_its_token(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0")
            self.assertEqual(server.live, ["tok1"])
            # The movie ends on the TV, nobody sends a stop.
            receiver.status = FakeStatus()
            sender_main("status")
            self.assertEqual(server.live, [])
            stored = json.loads((run.root / "receiver-tokens.local.json").read_text())
        self.assertEqual(stored, {})

    def test_only_play_now_starts_the_receiver(self):
        # Status or stop on a TV showing another app used to close that app for nothing.
        for action, code in (("status", 0), ("stop", 0), ("pause", 1)):
            with self.subTest(action=action):
                server = FakeServer()
                receiver = FakeReceiver(app_id=OTHER_APP_ID)
                with bench_run(server, receiver):
                    self.assertEqual(sender_main(action), code)
                self.assertNotIn("start", receiver.events)
                self.assertNotIn("quit", receiver.events)
                self.assertEqual(receiver.app_id, OTHER_APP_ID)
                self.assertEqual(receiver.received, [])
                self.assertEqual(server.live, [])

    def test_a_held_token_whose_sign_out_fails_stays_recorded(self):
        # Its sign-out failing, the old token stays valid on the server: dropped from the run, it was
        # overwritten in the store by the run's own token and stayed alive for good.
        from urllib.error import URLError

        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0")
            # The movie ends on the TV, and the server cannot be reached for the sign-out.
            receiver.status = FakeStatus()
            server.logout_error = URLError("server away")
            sender_main("play-now", "--item", "V01", "--watch", "0")
            stored = json.loads((run.root / "receiver-tokens.local.json").read_text())
        self.assertEqual(stored["held"]["beta13"]["test"]["Living room"]["token"], "tok1")
        self.assertEqual(receiver.received[-1]["accessToken"], "tok1")

    def test_a_kept_session_whose_cap_is_unknown_takes_one_from_the_command(self):
        # Kept before the caps were, a session has none on record: sent uncapped, a seek lifted the
        # cap it may have been started with, so the command must state one. A stop needs none.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0", "--max-bitrate", "3000000")
            path = run.root / "receiver-tokens.local.json"
            stored = json.loads(path.read_text())
            del stored["held"]["beta13"]["test"]["Living room"]["maxBitrate"]
            path.write_text(json.dumps(stored))
            self.assertEqual(sender_main("seek", "--seconds", "60"), 2)
            self.assertEqual([m["command"] for m in receiver.received], ["PlayNow"])
            self.assertIn("--max-bitrate", run.stdout.getvalue())
            self.assertEqual(sender_main("seek", "--seconds", "60", "--max-bitrate", "2000000"), 0)
            self.assertEqual(sender_main("stop"), 0)
        self.assertEqual([(m["command"], m["maxBitrate"]) for m in receiver.received], [("PlayNow", 3000000), ("Seek", 2000000), ("Stop", 2000000)])

    def test_a_session_started_elsewhere_has_an_unknown_cap(self):
        # The app may have started the playback under a cap, and an uncapped seek from the bench
        # lifted it: without a kept session, a command states the cap, as for a kept one without.
        server = FakeServer()
        receiver = FakeReceiver(status=playing("item-1", "ps-1"))
        with bench_run(server, receiver) as run:
            self.assertEqual(sender_main("seek", "--seconds", "60"), 2)
            self.assertEqual(receiver.received, [])
            self.assertIn("--max-bitrate", run.stdout.getvalue())
            self.assertEqual(sender_main("seek", "--seconds", "60", "--max-bitrate", "2000000"), 0)
        self.assertEqual([(m["command"], m["maxBitrate"]) for m in receiver.received], [("Seek", 2000000)])

    def test_a_stop_under_an_unknown_cap_leaves_it_unknown(self):
        # A stop needs no cap and goes out uncapped: kept as the session's when the playback
        # outlived the stop, that guess let the next command lift a cap the bench never knew.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run, mock.patch("bench.sender.STOP_TIMEOUT_SECONDS", 0.05):
            sender_main("play-now", "--item", "V01", "--watch", "0", "--max-bitrate", "3000000")
            path = run.root / "receiver-tokens.local.json"
            stored = json.loads(path.read_text())
            del stored["held"]["beta13"]["test"]["Living room"]["maxBitrate"]
            path.write_text(json.dumps(stored))
            # The receiver takes the Stop and plays on, which the run reports as a stop not obeyed.
            receiver.ignores = {"Stop"}
            self.assertEqual(sender_main("stop"), 1)
            self.assertEqual(sender_main("seek", "--seconds", "60"), 2)
        self.assertEqual([m["command"] for m in receiver.received], ["PlayNow", "Stop"])

    def test_an_uncapped_session_is_kept_as_uncapped(self):
        # Without a cap on record, an uncapped session read as one whose cap is unknown.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0")
            stored = json.loads((run.root / "receiver-tokens.local.json").read_text())
            self.assertEqual(sender_main("pause"), 0)
        self.assertEqual(stored["held"]["beta13"]["test"]["Living room"]["maxBitrate"], sender.UNCAPPED_BITRATE)
        self.assertEqual(receiver.received[-1]["maxBitrate"], sender.UNCAPPED_BITRATE)

    def test_a_cap_is_kept_only_once_its_message_went_out(self):
        # The cap was recorded before the send: a send that failed left on record a cap the
        # receiver never had, and the next command restated it.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0", "--max-bitrate", "3000000")
            with mock.patch.object(receiver, "send", side_effect=OSError("connection lost")), self.assertRaises(OSError):
                sender_main("seek", "--seconds", "60", "--max-bitrate", "1500000")
            stored = json.loads((run.root / "receiver-tokens.local.json").read_text())
        self.assertEqual(stored["held"]["beta13"]["test"]["Living room"]["maxBitrate"], 3000000)

    def test_a_cap_must_be_a_positive_number_of_bits(self):
        # 0 read as no cap and went out uncapped, and a negative cap went out as it was.
        import contextlib
        import io

        for argv in (("play-now", "--item", "V01", "--max-bitrate", "0"), ("seek", "--seconds", "1", "--max-bitrate", "-5")):
            with self.subTest(argv=argv), contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as caught:
                sender_main(*argv)
            self.assertEqual(caught.exception.code, 2)

    def test_seconds_must_be_finite_and_not_below_zero(self):
        # nan and inf passed the parser, then raised in the rounding with a traceback.
        import contextlib
        import io

        for argv in (
            ("seek", "--seconds", "nan"),
            ("seek", "--seconds", "inf"),
            ("seek", "--seconds", "-1"),
            ("play-now", "--item", "V01", "--start-seconds", "nan"),
            ("play-now", "--item", "V01", "--watch", "inf"),
        ):
            with self.subTest(argv=argv), contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as caught:
                sender_main(*argv)
            self.assertEqual(caught.exception.code, 2)

    def test_an_item_the_receiver_cannot_play_leaves_the_tv_alone(self):
        # The receiver started before the item was looked up: a refused or missing item still
        # closed what the TV showed.
        items = {"P01": {"Id": "playlist-1", "Name": "Road trip", "Type": "Playlist", "IsFolder": True}}
        for query in ("P01", "NOPE"):
            with self.subTest(item=query):
                server = FakeServer(items=items)
                receiver = FakeReceiver(app_id=OTHER_APP_ID)
                with bench_run(server, receiver):
                    self.assertEqual(sender_main("play-now", "--item", query), 2)
                self.assertNotIn("start", receiver.events)
                self.assertEqual(receiver.app_id, OTHER_APP_ID)
                self.assertEqual(server.live, [])
    def test_a_receiver_that_stops_answering_keeps_its_token(self):
        # The status pychromecast keeps is the last one it got: read after a request that went
        # unanswered, a cached IDLE let the run revoke the token the receiver played with.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver), mock.patch("bench.sender.STATUS_TIMEOUT_SECONDS", 0.01):
            sender_main("play-now", "--item", "V01", "--watch", "0")
            receiver.status = FakeStatus()
            receiver.answers = False
            self.assertEqual(sender_main("status"), 0)
        self.assertEqual(server.live, ["tok1"])

    def test_a_stop_the_receiver_ignores_fails_and_keeps_the_token(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run, mock.patch("bench.sender.STOP_TIMEOUT_SECONDS", 0.05):
            sender_main("play-now", "--item", "V01", "--watch", "0")
            receiver.ignores = {"Stop"}
            self.assertEqual(sender_main("stop"), 1)
            report = run.reports()[-1].read_text()
        self.assertEqual(receiver.status.player_state, "PLAYING")
        self.assertEqual(server.live, ["tok1"])
        self.assertIn("stop not obeyed", report)

    def test_the_runs_own_token_whose_sign_out_failed_is_revoked_by_the_next_run(self):
        from urllib.error import URLError

        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver):
            sender_main("play-now", "--item", "V01", "--watch", "0")
            # The pause goes out with the receiver's token, tok1; the run's own, tok2, fails to sign out.
            server.logout_error = URLError("server away")
            sender_main("pause")
            self.assertEqual(server.live, ["tok1", "tok2"])
            server.logout_error = None
            sender_main("unpause")
        self.assertEqual(server.live, ["tok1"])
        self.assertEqual({m["accessToken"] for m in receiver.received}, {"tok1"})

    def test_a_sweep_cut_short_still_revokes_the_runs_own_token(self):
        # The orphan sweep ran before the cleanup covered the run's token: a store write failing
        # there, or a Ctrl-C during its sign-outs, left that token alive with no record, and no report.
        for failure in (OSError("disk full"), KeyboardInterrupt()):
            with self.subTest(failure=type(failure).__name__):
                server = FakeServer(items={"V01": V01})
                with bench_run(server, FakeReceiver()) as run:
                    tokens = sender.ReceiverTokens(run.root / "receiver-tokens.local.json")
                    tokens.orphan("beta13", "test", server.client("").authenticate(None))
                    with mock.patch.object(sender.ReceiverTokens, "forget_orphan", side_effect=failure), self.assertRaises(type(failure)):
                        sender_main("status")
                    reports = list(run.root.rglob("sender-status-*.md"))
                # The orphan's sign-out went through before its record failed; the run's own followed.
                self.assertEqual(server.live, [])
                self.assertEqual(len(reports), 1)

    def test_a_run_on_a_receiver_another_run_drives_does_nothing(self):
        # Two runs both without a held token handed the receiver one each, and the store kept the
        # one the receiver no longer had.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            with sender.ReceiverTokens(run.root / "receiver-tokens.local.json").claim("Living room"):
                self.assertEqual(sender_main("play-now", "--item", "V01", "--watch", "0"), 2)
            stderr = run.stderr.getvalue()
        self.assertIn("another run is driving Living room", stderr)
        self.assertEqual(receiver.received, [])
        self.assertEqual(server.issued, [])

    def test_report_steps_carry_the_time_they_happened(self):
        clock = FakeClock()
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver(clock=clock)
        with bench_run(server, receiver, clock=clock) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0")
            [report] = run.reports(".json")
            steps = json.loads(report.read_text())["steps"]
        times = {step["step"]: step["at"] for step in steps}
        self.assertEqual(times["connected"], "2026-10-30T12:00:00+00:00")
        self.assertLess(times["connected"], times["playing"])
        self.assertLess(times["playing"], times["final"])


    def test_app_id_drives_another_receiver_app(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver(app_id=RECEIVER_APP_ID)
        with bench_run(server, receiver) as run:
            self.assertEqual(sender_main("--app-id", OTHER_APP_ID, "play-now", "--item", "V01", "--watch", "0"), 0)
            report = run.report_text()
        self.assertEqual(receiver.app_id, OTHER_APP_ID)
        self.assertIn(OTHER_APP_ID, report)

    def test_a_command_to_one_app_leaves_the_token_of_the_app_that_plays(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver):
            sender_main("play-now", "--item", "V01", "--watch", "0")
            self.assertEqual(sender_main("--app-id", OTHER_APP_ID, "status"), 0)
        # The default receiver still plays with it.
        self.assertEqual(server.live, ["tok1"])
        self.assertEqual(receiver.app_id, RECEIVER_APP_ID)

    def test_a_token_kept_before_apps_were_recorded_stays_with_jellyfins_receiver(self):
        # Such a token was handed to Jellyfin's receiver: a command to the stable receiver revoked it
        # while Jellyfin's played with it.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver(app_id=sender.JELLYFIN_RECEIVER_APP_ID)
        with bench_run(server, receiver) as run:
            sender_main("--app-id", sender.JELLYFIN_RECEIVER_APP_ID, "play-now", "--item", "V01", "--watch", "0")
            keep_tokens_without_apps(run.root)
            self.assertEqual(sender_main("status"), 0)
        self.assertEqual(server.live, ["tok1"])

    def test_a_token_kept_before_apps_were_recorded_is_not_the_stable_receivers(self):
        # Read as the stable receiver's, such a token was kept while the stable receiver ran, and sent
        # again with its next command.
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0")
            keep_tokens_without_apps(run.root)
            self.assertEqual(sender_main("status"), 0)
        self.assertNotIn("tok1", server.live)

    def test_launching_another_app_revokes_the_token_of_the_one_it_closes(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0")
            sender_main("--app-id", OTHER_APP_ID, "play-now", "--item", "V01", "--watch", "0")
            stored = json.loads((run.root / "receiver-tokens.local.json").read_text())
        self.assertNotIn("tok1", server.live)
        self.assertEqual(stored["held"]["beta13"]["test"]["Living room"]["appId"], OTHER_APP_ID)

    def test_a_token_whose_sign_out_fails_is_not_handed_to_the_app_that_replaced_its_own(self):
        # Still valid on the server, the old app's token stays on record for a later sign-out: sent to the
        # new app, it was then kept under that app and never retired (review of #2646).
        from urllib.error import URLError

        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver()
        with bench_run(server, receiver) as run:
            sender_main("play-now", "--item", "V01", "--watch", "0")
            sent_before = len(receiver.received)
            server.logout_error = URLError("server away")
            code = sender_main("--app-id", OTHER_APP_ID, "play-now", "--item", "V01", "--watch", "0")
            stored = json.loads((run.root / "receiver-tokens.local.json").read_text())
        self.assertNotIn("tok1", [m["accessToken"] for m in receiver.received[sent_before:]])
        self.assertEqual(code, 0)
        held = stored["held"]["beta13"]["test"]["Living room"]
        self.assertEqual((held["token"], held["appId"]), ("tok2", OTHER_APP_ID))
        self.assertIn({"token": "tok1", "userId": "user-1"}, stored["orphans"]["beta13"]["test"])

    def test_a_refused_launch_ends_the_run_with_a_note(self):
        server = FakeServer(items={"V01": V01})
        receiver = FakeReceiver(app_id=None)
        receiver.start_app = mock.Mock(side_effect=RuntimeError("Failed to execute start app"))
        with bench_run(server, receiver) as run:
            self.assertEqual(sender_main("--app-id", OTHER_APP_ID, "play-now", "--item", "V01"), 1)
            report = run.report_text()
        self.assertIn("launch refused", report)
        self.assertEqual(server.live, [])


if __name__ == "__main__":
    unittest.main()


class SeekPositionTests(unittest.TestCase):
    def build_seek(self, position):
        return build_message("Seek", "https://jellyfin.example.test", "tok-123", "user-1", {"position": position})

    def test_a_position_json_cannot_hold_goes_as_null(self):
        # JSON.stringify writes NaN and the infinities as null; json.dumps would write invalid JSON.
        for position in (float("nan"), float("inf"), float("-inf")):
            with self.subTest(position=position):
                self.assertIsNone(self.build_seek(position)["options"]["position"])

    def test_a_boolean_is_not_a_position(self):
        # bool is an int in Python; the app sends it as it is.
        self.assertIs(self.build_seek(True)["options"]["position"], True)
