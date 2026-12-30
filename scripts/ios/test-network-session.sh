#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-network-session.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/network-session/ios/HeaderScope.swift \
  modules/network-session/ios/NetworkSessionConfiguration.swift \
  modules/network-session/ios/RedirectHeaderGuard.swift \
  modules/network-session/ios/ResponseCacheReset.swift \
  modules/mpv-player/ios/NativePlayer/TrickplaySession.swift \
  tests/native/NetworkSessionTests.swift \
  -o "$test_dir/test"
"$test_dir/test" "$test_dir/cache"
