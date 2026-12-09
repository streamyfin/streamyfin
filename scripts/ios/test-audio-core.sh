#!/usr/bin/env bash
# The audio core imports nothing but Foundation, so it compiles and runs with swiftc alone, against the
# shared audio engine vectors its Kotlin twin replays.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-audio-core.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/Audio/AudioCore.swift tests/native/AudioCoreTests.swift \
  -o "$test_dir/test"
"$test_dir/test" e2e/fixtures/audio-engine
