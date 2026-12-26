#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-video-decoders.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/HevcLevel.swift modules/mpv-player/ios/VideoDecoders.swift \
  modules/mpv-player/ios/SupplementalDecoders.swift \
  tests/native/VideoDecodersTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
