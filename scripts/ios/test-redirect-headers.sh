#!/usr/bin/env bash
# The rule on where request headers go after a redirect, and the native clients that apply it and stand alone: built
# for Mac Catalyst, for the lock screen's manager, it runs here with swiftc alone against servers of the test's own.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-redirect-headers.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
sdk=$(xcrun --sdk macosx --show-sdk-path)
swiftc -module-cache-path "$test_dir/modules" \
  -sdk "$sdk" -target "$(uname -m)-apple-ios17.0-macabi" \
  -Fsystem "$sdk/System/iOSSupport/System/Library/Frameworks" \
  modules/network-session/ios/HeaderScope.swift modules/network-session/ios/RedirectHeaderGuard.swift \
  modules/mpv-player/ios/NativePlayer/RemoteImageLoader.swift \
  modules/mpv-player/ios/NativePlayer/TrickplaySession.swift \
  modules/mpv-player/ios/PlayerAudioSession.swift modules/mpv-player/ios/MPVNowPlayingManager.swift \
  tests/native/RedirectHeadersTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
