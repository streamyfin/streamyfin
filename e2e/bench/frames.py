"""Judge two screenshots of a playing video: the picture is not black, and it moved.

ffmpeg's `blackframe` filter does the counting, with its default pixel threshold: a pixel under 32
is black, and the filter calls a picture black from 98 % of them.
"""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

# blackframe's own default for a black picture.
BLACK_PICTURE_PERCENT = 98
# Of the difference between two pictures. ffmpeg rounds down: from it on, under 1 % of the film changed.
UNCHANGED_PICTURE_PERCENT = 99
FFMPEG_TIMEOUT_SECONDS = 30.0
PBLACK = re.compile(r"\bpblack:(\d+)")
# amount=0 prints the value of every picture, not only of the black ones.
COUNT_BLACK = "blackframe=amount=0"
# The film alone, 16:9 like the bench's clips and centred: the whole screen of a TV, a band across an upright phone,
# where the player's clock under the film would pass for a picture that moves.
FILM = "crop=w='min(iw,ih*16/9)':h='min(ih,iw*9/16)',format=gray"


class FrameError(Exception):
    """A screenshot ffmpeg could not read or measure."""


def parse_pblack(output: str) -> int:
    values = PBLACK.findall(output)
    if not values:
        raise FrameError(f"ffmpeg gave no share of black pixels: {output.strip()[-300:]}")
    return int(values[-1])


def _measure(images: list[Path], graph: str) -> int:
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise FrameError("ffmpeg is not installed")
    inputs = [argument for image in images for argument in ("-i", str(image))]
    command = [ffmpeg, "-hide_banner", "-nostdin", *inputs, "-filter_complex", graph, "-f", "null", "-"]
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=FFMPEG_TIMEOUT_SECONDS, check=False)
    except subprocess.TimeoutExpired as error:
        raise FrameError(f"ffmpeg gave no answer in {FFMPEG_TIMEOUT_SECONDS:g} s") from error
    if result.returncode != 0:
        raise FrameError(f"ffmpeg failed with {result.returncode}: {result.stderr.strip()[-300:]}")
    return parse_pblack(result.stderr)


def pblack(image: Path) -> int:
    """The share of black pixels of the film in a screenshot, in percent."""
    return _measure([image], f"[0:v]{FILM},{COUNT_BLACK}")


def pblack_difference(first: Path, second: Path) -> int:
    """The share of the film's pixels two screenshots have in common, in percent."""
    return _measure([first, second], f"[0:v]{FILM}[a];[1:v]{FILM}[b];[a][b]blend=all_mode=difference,{COUNT_BLACK}")


def judge_frames(second_black: int, difference_black: int) -> list[str]:
    failures = []
    if second_black >= BLACK_PICTURE_PERCENT:
        failures.append(f"The picture is black: {second_black} % of its pixels")
    if difference_black >= UNCHANGED_PICTURE_PERCENT:
        failures.append(f"The picture did not change during the window: {difference_black} % of its pixels are the same")
    return failures
