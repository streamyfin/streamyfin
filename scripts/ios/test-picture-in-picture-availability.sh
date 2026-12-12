#!/usr/bin/env bash
# The picture in picture availability imports Foundation only, so it compiles and runs with swiftc
# alone, like the external display policy check: no Xcode test target, no simulator.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-picture-in-picture-availability.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/PictureInPictureAvailability.swift tests/native/PictureInPictureAvailabilityTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
