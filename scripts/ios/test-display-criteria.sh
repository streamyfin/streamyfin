#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-display-criteria.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/PlayerEngineProtocols.swift \
  modules/mpv-player/ios/Cast/ReceiverProtocol.swift \
  modules/mpv-player/ios/DisplayCriteria.swift \
  tests/native/DisplayCriteriaTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
