# Playback Test Fixtures

Deterministic `ffmpeg` generator for reproducing 23.976 fps playback stutter, HDR detection, and frame-ordering profiles (originally built for [streamyfin/streamyfin#1902](https://github.com/streamyfin/streamyfin/issues/1902)). No binary `.mkv` files are committed to the repository.

## Prerequisites

- `ffmpeg` (built with `libx265` and `libsvtav1`)
- `ffprobe`

## Generating Fixtures

```bash
# Generate all three clips into a directory
./e2e/fixtures/playback/generate-playback-fixtures.sh ./out

# Generate only the lightweight HEVC clip (skips the ~151 MB 4K HDR10 clip)
./e2e/fixtures/playback/generate-playback-fixtures.sh --clip hevc ./out
```

Supported `--clip` values: `hevc`, `av1`, `hdr10`, `all` (default).

## Fixtures

All clips are 16 seconds long at `24000/1001` (23.976 fps) in 10-bit `yuv420p10le` with 5.1 channel audio.

| Flag | Output File | Video Profile | Audio / Subtitles | What It Reproduces |
| --- | --- | --- | --- | --- |
| `hevc` | `hevc-10bit-aac-srt.mkv` | 1920x960 HEVC Main 10 (`bframes=4:b-adapt=0`, ~886 kbps) | AAC 5.1 + SRT (2–6 s) | Low-bitrate 10-bit HEVC with forced 4-frame B-frame pyramids to expose decode-order / PTS reordering issues and subtitle overlay interaction. |
| `av1` | `av1-4k-10bit-eac3.mkv` | 3840x2160 AV1 Main 10-bit (~1650 kbps) | E-AC3 5.1 | 4K 10-bit AV1 decode load (software vs hardware) with E-AC3 5.1 audio. |
| `hdr10` | `hdr10-4k-75mbps-ac3-srt.mkv` | 3840x2160 HEVC Main 10 Level 5.1 High Tier, BT.2020/PQ HDR10 (~75 Mbps CBR) | AC3 5.1 + SRT (2–6 s) | High-bitrate 4K HDR10 remux-class throughput, buffer pressure, and HDR metadata handling. |

## Reading the Visual Test Pattern

Each frame overlays two motion diagnostics on top of `testsrc2`:

1. **Scrolling silver bar** (24 px wide, full height): advances right by 12 px per source frame (`mod((n-1)*12, W)`).
2. **Burned-in frame counter** (top-left `320x180` box): increments by 1 for every source frame.

When inspecting playback (or a high-fps slow-motion recording of the screen):

- **Cadence judder (3:2 pulldown on a 60 Hz display):** The bar holds for alternating 2- and 3-refresh intervals, while the frame counter still advances monotonically by 1 with no skipped numbers.
- **Dropped frames:** The bar jumps forward by a multiple of 12 px and the frame counter skips one or more integers.
- **B-frame reordering / decode-order bug:** The bar visibly steps backward and the frame counter briefly decrements or oscillates out of monotonic order (most easily triggered with `hevc-10bit-aac-srt.mkv`).

## Using with the Local Jellyfin Fixture Server

Generate the fixtures into a separate directory, for example `./out`:

```bash
./e2e/fixtures/playback/generate-playback-fixtures.sh ./out
```

Then mount that directory into your local Jellyfin instance and add it as a
separate library (Dashboard -> Libraries -> Add Media Library), and trigger a
library scan (Dashboard -> Libraries -> Scan All Libraries) so the new `.mkv`
items appear for playback testing.

Do NOT generate fixtures into `e2e/suites/syncplay/.state/media`. The SyncPlay
E2E stack (`e2e/suites/syncplay/compose.yml`) mounts that directory into
Jellyfin at `/media:ro`, and `e2e/suites/syncplay/setup.py` requires the
`/media` library to contain only its three SyncPlay clips. Placing extra files
there will break `bun run e2e:setup`.
