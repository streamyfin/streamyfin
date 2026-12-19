#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-deinterlace-log.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/DeinterlaceLog.swift tests/native/DeinterlaceLogTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
