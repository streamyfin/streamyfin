#!/usr/bin/env bash
# The external display rules import Foundation only, so they compile and run with swiftc alone,
# like the keyboard policy check: no Xcode test target, no simulator.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-external-display-policy.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/ExternalDisplay/ExternalDisplayPolicy.swift tests/native/ExternalDisplayPolicyTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
