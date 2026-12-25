#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-tab-bar-placement.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/system-volume/ios/TabBarPlacementRule.swift tests/native/TabBarPlacementRuleTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
