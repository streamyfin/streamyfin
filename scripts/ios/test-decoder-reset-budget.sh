#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-decoder-reset-budget.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/DecoderResetBudget.swift tests/native/DecoderResetBudgetTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
