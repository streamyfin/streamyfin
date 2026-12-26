#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-audio-tls.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/MpvTlsOptions.swift \
  modules/mpv-player/ios/MpvTrustAnchors.swift \
  modules/mpv-player/ios/Audio/AudioTls.swift \
  tests/native/AudioTlsTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
