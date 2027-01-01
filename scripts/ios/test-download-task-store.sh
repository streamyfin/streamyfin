#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-download-task-store.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/background-downloader/ios/AppContainerPath.swift \
  modules/background-downloader/ios/TransferFailure.swift \
  modules/background-downloader/ios/DownloadRequest.swift \
  modules/background-downloader/ios/DownloadActivityAttributes.swift \
  modules/background-downloader/ios/DownloadQueue.swift \
  modules/background-downloader/ios/DownloadTaskStore.swift \
  tests/native/DownloadTaskStoreTests.swift \
  -o "$test_dir/test"
"$test_dir/test"
