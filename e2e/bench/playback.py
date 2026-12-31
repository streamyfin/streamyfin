"""Judge whether a player really plays, from what the server records about its session.

Jellyfin moves the position of a playing session by itself, once a second, so a position that
advances proves nothing: a player frozen after its first report "advances" for minutes. What the
server cannot make up is `LastPlaybackCheckIn`, the time of the client's own last report.
"""

from __future__ import annotations

from dataclasses import dataclass

from bench.sessions import SessionView

# Of the window: a stall while the stream starts is allowed, a player that stopped is not.
MIN_ADVANCE_RATIO = 0.5
# The app reports every 10 s (PROGRESS_REPORT_INTERVAL): half an interval late still counts.
MAX_REPORT_GAP_SECONDS = 15.0


@dataclass(frozen=True)
class Sample:
    """The session as the server gave it `at` seconds on the bench's clock; None when it had none."""

    at: float
    view: SessionView | None


@dataclass(frozen=True)
class WindowVerdict:
    failures: list[str]
    advanced_seconds: float | None = None
    reports: int = 0


def judge_window(samples: list[Sample], window_seconds: float, item_id: str) -> WindowVerdict:
    """Whether `item_id` played through the window: position forward and reports coming in."""
    watched = samples[-1].at - samples[0].at if samples else 0.0
    if watched < window_seconds:
        return WindowVerdict([f"The window was {window_seconds:g} s, the session was only read for {watched:g} s"])
    views = [sample.view for sample in samples]
    if any(view is None or not view.is_playing_something for view in views):
        return WindowVerdict(["The server had no session playing during part of the window"])
    others = sorted({view.item_id for view in views if view.item_id != item_id})
    if others:
        return WindowVerdict([f"Expected item {item_id}, the session played {', '.join(others)}"])

    failures = []
    if any(view.is_paused for view in views):
        failures.append("The session was paused during the window")
    advanced = (views[-1].position_seconds or 0.0) - (views[0].position_seconds or 0.0)
    if advanced < window_seconds * MIN_ADVANCE_RATIO:
        failures.append(f"The position moved {advanced:.1f} s in {window_seconds:g} s, expected at least {window_seconds * MIN_ADVANCE_RATIO:g} s")

    if any(view.last_playback_check_in is None for view in views):
        failures.append("The server gives no LastPlaybackCheckIn, so nothing says the player reported")
        return WindowVerdict(failures, advanced)
    # On the server's clock: a report is only read up to one poll after it came in.
    check_ins = [views[0].last_playback_check_in]
    read_at = samples[0].at
    for sample in samples[1:]:
        if sample.view.last_playback_check_in != check_ins[-1]:
            check_ins.append(sample.view.last_playback_check_in)
            read_at = sample.at
    if len(check_ins) == 1:
        failures.append("The player sent no playback report during the window: the server moved the position alone")
    else:
        gaps = [(after - before).total_seconds() for before, after in zip(check_ins, check_ins[1:])]
        # After the last one, the silence is at least the time since it was read.
        gap = max(*gaps, samples[-1].at - read_at)
        if gap > MAX_REPORT_GAP_SECONDS:
            failures.append(f"The session went {gap:.1f} s without a playback report, {MAX_REPORT_GAP_SECONDS:g} s at most")
    return WindowVerdict(failures, advanced, len(check_ins) - 1)
