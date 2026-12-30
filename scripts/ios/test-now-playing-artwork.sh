#!/usr/bin/env bash
# The lock screen's manager imports UIKit and MediaPlayer: built for Mac Catalyst, it runs here with swiftc alone,
# against the system's own Now Playing center and no simulator.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-now-playing-artwork.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
sdk=$(xcrun --sdk macosx --show-sdk-path)
swiftc -module-cache-path "$test_dir/modules" \
  -sdk "$sdk" -target "$(uname -m)-apple-ios17.0-macabi" \
  -Fsystem "$sdk/System/iOSSupport/System/Library/Frameworks" \
  modules/network-session/ios/HeaderScope.swift modules/network-session/ios/RedirectHeaderGuard.swift \
  modules/mpv-player/ios/PlayerAudioSession.swift modules/mpv-player/ios/MPVNowPlayingManager.swift \
  tests/native/NowPlayingArtworkTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
