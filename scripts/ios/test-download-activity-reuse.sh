#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-download-activity-reuse.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/background-downloader/ios/DownloadActivityReuse.swift \
  tests/native/DownloadActivityReuseTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
