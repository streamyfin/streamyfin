#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-mpv-tls-options.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/MpvTlsOptions.swift \
  modules/mpv-player/ios/MpvTrustAnchors.swift \
  tests/native/MpvTlsOptionsTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
