import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from bench.frames import FrameError, judge_frames, parse_pblack, pblack, pblack_difference

# What ffmpeg 9 writes for one image through blackframe=amount=0.
FFMPEG_LINE = "[Parsed_blackframe_1 @ 0x600003a10000] frame:0 pblack:94 pts:0 t:0.000000 type:I last_keyframe:0\n"


class ParseTests(unittest.TestCase):
    def test_reads_the_share_of_black(self):
        self.assertEqual(parse_pblack("Input #0, png_pipe\n" + FFMPEG_LINE), 94)

    def test_an_output_without_a_value_is_an_error(self):
        with self.assertRaises(FrameError):
            parse_pblack("Conversion failed!\n")


class JudgeTests(unittest.TestCase):
    def test_a_picture_that_moved_passes(self):
        self.assertEqual(judge_frames(second_black=0, difference_black=94), [])
        self.assertEqual(judge_frames(second_black=97, difference_black=98), [])

    def test_a_black_picture_fails(self):
        [failure] = judge_frames(second_black=98, difference_black=94)
        self.assertIn("black", failure)

    def test_a_frozen_picture_fails(self):
        # ffmpeg rounds down: 99 is already under 1 % of the pixels changed.
        for same in (99, 100):
            with self.subTest(same=same):
                [failure] = judge_frames(second_black=0, difference_black=same)
                self.assertIn("did not change", failure)


@unittest.skipIf(shutil.which("ffmpeg") is None, "ffmpeg is not installed")
class FfmpegTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        folder = Path(cls.folder.name)
        cls.black = cls.draw(folder / "black.png", "color=black:s=640x360")
        # The picture of the bench's clips (suites/syncplay/setup.py), at 5 s and at 35 s.
        cls.early = cls.draw(folder / "early.png", "testsrc2=size=640x360:rate=1", at=5)
        cls.late = cls.draw(folder / "late.png", "testsrc2=size=640x360:rate=1", at=35)

    @classmethod
    def tearDownClass(cls):
        cls.folder.cleanup()

    @staticmethod
    def draw(path, source, at=0):
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", source, "-ss", str(at), "-frames:v", "1", "-pix_fmt", "rgba", str(path)], check=True)
        return path

    def test_a_clip_that_plays_passes(self):
        self.assertEqual(judge_frames(pblack(self.late), pblack_difference(self.early, self.late)), [])

    def test_a_black_screen_and_a_frozen_one_fail(self):
        self.assertEqual(pblack(self.black), 100)
        self.assertEqual(pblack_difference(self.late, self.late), 100)

    def test_only_the_film_counts_on_an_upright_phone(self):
        """The film is a band across the middle: a clock that ticks under it is not a film that moves."""
        folder = Path(self.folder.name)

        def phone(name, film, clock):
            path = folder / name
            graph = f"[0:v]scale=360:-2,pad=360:780:0:(oh-ih)/2,drawbox=x=8:y=700:w={clock}:h=60:color=white:t=fill"
            subprocess.run(["ffmpeg", "-v", "error", "-i", str(film), "-filter_complex", graph, "-frames:v", "1", str(path)], check=True)
            return path

        before, clock_only = phone("before.png", self.early, 40), phone("clock.png", self.early, 200)
        self.assertEqual(pblack_difference(before, clock_only), 100)
        film = phone("film.png", self.late, 40)
        self.assertEqual(judge_frames(pblack(film), pblack_difference(before, film)), [])
        self.assertEqual(pblack(phone("no-film.png", self.black, 200)), 100)

    def test_a_missing_picture_is_an_error(self):
        with self.assertRaises(FrameError):
            pblack(Path(self.folder.name) / "missing.png")
