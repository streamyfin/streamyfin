"""Which playback engine ran, from the lines the native players write to logcat.

The lines are a contract: `test_engines.py` checks that the Kotlin sources still write them.
"""

from __future__ import annotations

import re

# `adb logcat -v threadtime`: date, time, pid, tid, level, then the tag and its message. Matched from
# the start of the line, so a tag quoted in another line does not count.
LINE = r"^\S+\s+\S+\s+\d+\s+\d+\s+[VDIWEF]\s+"
ENGINE_SIGNATURES = {
    "mpv": (re.compile(LINE + r"MPVLayerRenderer\s*: MPV renderer started", re.MULTILINE),),
    "exoplayer": (
        # The JS player's view writes no line of its own when it starts: any line under its tag is it.
        re.compile(LINE + r"ExoPlayerView\s*: ", re.MULTILINE),
        re.compile(LINE + r"ExoPlayerEngine\s*: ExoPlayer engine started", re.MULTILINE),
    ),
}
PLAYER_ERROR = re.compile(LINE + r"(?:(?:ExoPlayerView|ExoPlayerEngine)\s*: Player error|MPVLayerRenderer\s*: Failed to start MPV renderer).*$", re.MULTILINE)


def engines_in(logcat: str) -> set[str]:
    return {engine for engine, signatures in ENGINE_SIGNATURES.items() if any(signature.search(logcat) for signature in signatures)}


def player_errors(logcat: str) -> list[str]:
    return [match.group(0).strip() for match in PLAYER_ERROR.finditer(logcat)]


def engine_failures(logcat: str, expected: str) -> list[str]:
    """Empty when `expected` ran, alone and without an error. A journal that names no engine is a
    failure: it means the bench no longer knows how to tell."""
    failures = []
    found = engines_in(logcat)
    if not found:
        failures.append(f"Expected the {expected} engine, got an unknown engine: no line of a known one in logcat")
    elif found != {expected}:
        failures.append(f"Expected the {expected} engine alone, logcat shows {', '.join(sorted(found))}")
    failures += [f"The player reported an error: {line}" for line in player_errors(logcat)]
    return failures
