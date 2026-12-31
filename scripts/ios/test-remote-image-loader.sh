#!/usr/bin/env bash
# The loader of the player's images imports no UIKit: it compiles and runs with swiftc alone, against a server of the
# test's own on this machine.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-remote-image-loader.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/network-session/ios/HeaderScope.swift modules/network-session/ios/RedirectHeaderGuard.swift \
  modules/mpv-player/ios/NativePlayer/RemoteImageLoader.swift \
  tests/native/RemoteImageLoaderTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
