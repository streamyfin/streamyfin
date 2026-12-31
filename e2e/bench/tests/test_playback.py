import unittest
from datetime import datetime, timedelta, timezone

from bench.playback import Sample, judge_window
from bench.tests.test_sessions import view

START = datetime(2026, 12, 30, 20, 0, tzinfo=timezone.utc)
WINDOW = 30.0


def samples(position, report, seconds=range(0, 31, 2), **overrides):
    """A session read every two seconds: `position` gives where the server says it is, `report` when
    the app last reported, both from the seconds elapsed."""
    return [
        Sample(
            at=float(at),
            view=view(
                **{
                    "item_id": "clip-1",
                    "is_paused": False,
                    "position_seconds": float(position(at)),
                    "last_playback_check_in": START + timedelta(seconds=report(at)),
                    **overrides,
                }
            ),
        )
        for at in seconds
    ]


def every_ten_seconds(at):
    return at // 10 * 10


class JudgeWindowTests(unittest.TestCase):
    def failures(self, taken):
        return judge_window(taken, WINDOW, item_id="clip-1").failures

    def test_a_real_playback_passes(self):
        verdict = judge_window(samples(lambda at: 8 + at, every_ten_seconds), WINDOW, item_id="clip-1")
        self.assertEqual(verdict.failures, [])
        self.assertEqual(verdict.advanced_seconds, 30.0)
        self.assertEqual(verdict.reports, 3)

    def test_the_server_advancing_alone_fails(self):
        # Jellyfin moves the position of a playing session by itself, once a second: a player frozen
        # after its first report "advances" for minutes.
        [failure] = self.failures(samples(lambda at: 8 + at, lambda at: 0))
        self.assertIn("no playback report", failure)

    def test_a_player_that_stops_reporting_midway_fails(self):
        [failure] = self.failures(samples(lambda at: 8 + at, lambda at: min(every_ten_seconds(at), 10)))
        self.assertIn("without a playback report", failure)

    def test_a_player_that_never_reported_in_the_first_half_fails(self):
        [failure] = self.failures(samples(lambda at: 8 + at, lambda at: 0 if at < 20 else 20))
        self.assertIn("without a playback report", failure)

    def test_the_gap_between_reports_is_the_server_s_not_the_reading_s(self):
        # Read every two seconds, a report shows up to two seconds late: 14.5 s apart can look like 16, and 15.8 like 14.
        def reports(*times):
            return lambda at: max([time for time in times if time <= at], default=-5)

        self.assertEqual(self.failures(samples(lambda at: 8 + at, reports(1.9, 16.4, 26))), [])
        [failure] = self.failures(samples(lambda at: 8 + at, reports(2.1, 17.9, 26)))
        self.assertIn("15.8 s without a playback report", failure)

    def test_reports_at_one_position_fail(self):
        # Each report puts the position back, and the server moves it until the next one.
        [failure] = self.failures(samples(lambda at: 8 + at % 10, every_ten_seconds))
        self.assertIn("position moved", failure)

    def test_a_pause_fails(self):
        failures = self.failures(samples(lambda at: 8, every_ten_seconds, is_paused=True))
        self.assertTrue(any("paused" in failure for failure in failures), failures)

    def test_another_item_fails(self):
        [failure] = self.failures(samples(lambda at: 8 + at, every_ten_seconds, item_id="clip-2"))
        self.assertIn("clip-2", failure)

    def test_a_session_gone_during_the_window_fails(self):
        taken = samples(lambda at: 8 + at, every_ten_seconds)
        taken[5] = Sample(at=taken[5].at, view=None)
        [failure] = self.failures(taken)
        self.assertIn("no session", failure)

    def test_a_server_that_sends_no_report_time_says_so(self):
        [failure] = self.failures(samples(lambda at: 8 + at, every_ten_seconds, last_playback_check_in=None))
        self.assertIn("LastPlaybackCheckIn", failure)

    def test_a_window_cut_short_fails(self):
        [failure] = self.failures(samples(lambda at: 8 + at, every_ten_seconds, seconds=range(0, 13, 2)))
        self.assertIn("window", failure)

    def test_nothing_read_fails(self):
        [failure] = self.failures([])
        self.assertIn("window", failure)
