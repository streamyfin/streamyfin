import unittest
from pathlib import Path

from bench.engines import engine_failures, engines_in, player_errors

NOISE = "12-30 20:00:00.000  1000  1000 I ActivityManager: Start proc com.fredrikburmester.streamyfin\n"
# As a release build wrote them on an Android TV emulator, under the app's own controls.
MPV = (
    "12-30 23:39:01.186 16619 16780 I MPVLayerRenderer: CA file for mpv ready in 23 ms\n"
    "12-30 23:39:01.205 16619 16619 I MPVLayerRenderer: MPV renderer started (owner=EMBEDDED_VIEW)\n"
)
EXO_CLASSIC = "12-30 23:42:01.214 17845 17845 W ExoPlayerView: Rebuffer: pos=0s buffered=0.0s speed=1.0 playWhenReady=false\n"
EXO_NATIVE = "12-31 01:18:40.887 17164 17164 I ExoPlayerEngine: ExoPlayer engine started (owner=NATIVE_SESSION)\n"
REPO = Path(__file__).resolve().parents[3]


class EnginesTests(unittest.TestCase):
    def test_each_engine_is_known_by_its_line(self):
        self.assertEqual(engines_in(NOISE + MPV), {"mpv"})
        self.assertEqual(engines_in(NOISE + EXO_CLASSIC), {"exoplayer"})
        self.assertEqual(engines_in(NOISE + EXO_NATIVE), {"exoplayer"})

    def test_a_tag_quoted_in_another_line_is_not_an_engine(self):
        self.assertEqual(engines_in("12-30 20:00:01.000  1  1 I ReactNativeJS: ExoPlayerView: mounted\n"), set())

    def test_the_engine_asked_for_alone_passes(self):
        self.assertEqual(engine_failures(NOISE + MPV, "mpv"), [])
        self.assertEqual(engine_failures(NOISE + EXO_NATIVE, "exoplayer"), [])

    def test_a_journal_without_any_engine_is_never_a_success(self):
        for journal in ("", NOISE):
            with self.subTest(journal=journal):
                [failure] = engine_failures(journal, "mpv")
                self.assertIn("unknown engine", failure)

    def test_the_other_engine_fails_even_beside_the_right_one(self):
        self.assertEqual(len(engine_failures(EXO_NATIVE, "mpv")), 1)
        self.assertEqual(len(engine_failures(MPV + EXO_CLASSIC, "mpv")), 1)

    def test_a_player_error_fails(self):
        error = "12-30 20:00:09.000  4242  4242 E ExoPlayerEngine: Player error: Source error\n"
        self.assertEqual(player_errors(error), [error.strip()])
        self.assertEqual(len(engine_failures(EXO_NATIVE + error, "exoplayer")), 1)

    def test_mpv_refusing_to_start_is_a_player_error(self):
        error = "12-30 20:00:09.000  4242  4242 E MPVLayerRenderer: Failed to start MPV renderer: no context\n"
        self.assertEqual(player_errors(error), [error.strip()])


class SourceTests(unittest.TestCase):
    """The lines are a contract with the native players: rewording one there blinds the bench."""

    def test_the_players_still_write_the_lines_the_bench_reads(self):
        mpv = REPO / "modules/mpv-player/android/src/main/java/expo/modules/mpvplayer"
        exo = REPO / "modules/exoplayer-player/android/src/main/java/expo/modules/exoplayerplayer"
        for path, tag, line in (
            (mpv / "MPVLayerRenderer.kt", "MPVLayerRenderer", "MPV renderer started"),
            (mpv / "MPVLayerRenderer.kt", "MPVLayerRenderer", "Failed to start MPV renderer"),
            (mpv / "nativeplayer/engine/ExoPlayerEngine.kt", "ExoPlayerEngine", "ExoPlayer engine started"),
            (mpv / "nativeplayer/engine/ExoPlayerEngine.kt", "ExoPlayerEngine", "Player error: "),
            (exo / "ExoPlayerView.kt", "ExoPlayerView", "Player error: "),
        ):
            with self.subTest(line=line, file=path.name):
                source = path.read_text()
                self.assertIn(f'TAG = "{tag}"', source)
                self.assertIn(f'(TAG, "{line}', source)
