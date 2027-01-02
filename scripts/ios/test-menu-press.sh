#!/usr/bin/env bash
# The rule runs on the Mac. What applies it is UIKit for tvOS alone, so it is
# checked against that SDK and not run.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-menu-press.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/MenuPressClaim.swift tests/native/MenuPressClaimTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
swiftc -typecheck -module-cache-path "$test_dir/modules" \
  -sdk "$(xcrun --sdk appletvsimulator --show-sdk-path)" -target "$(uname -m)-apple-tvos15.1-simulator" \
  modules/mpv-player/ios/MenuPressClaim.swift modules/mpv-player/ios/MenuPressCatcher.swift
