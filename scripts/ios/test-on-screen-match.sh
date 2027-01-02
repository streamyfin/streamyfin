#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-on-screen-match.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/OnScreen/FaceFinder.swift \
  modules/mpv-player/ios/OnScreen/OnScreenMatch.swift \
  tests/native/OnScreenMatchTests.swift \
  -o "$test_dir/test"
"$test_dir/test" tests/native/Fixtures/on-screen-match.json
