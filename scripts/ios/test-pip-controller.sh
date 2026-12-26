#!/usr/bin/env bash
# Built for Mac Catalyst: the iOS class and the real AVKit, run on macOS without a simulator.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-pip-controller.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
sdk=$(xcrun --sdk macosx --show-sdk-path)
swiftc -module-cache-path "$test_dir/modules" -sdk "$sdk" -target "$(uname -m)-apple-ios17.0-macabi" \
  -Fsystem "$sdk/System/iOSSupport/System/Library/Frameworks" \
  modules/mpv-player/ios/PictureInPictureAvailability.swift modules/mpv-player/ios/PiPClock.swift \
  modules/mpv-player/ios/PiPController.swift \
  tests/native/PiPControllerTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
