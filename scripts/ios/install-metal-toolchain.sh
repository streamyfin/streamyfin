#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Metal Toolchain install is only relevant on macOS."
  exit 0
fi

# Run metal rather than look it up: Xcode ships a `metal` stub even without the
# Metal Toolchain component, so `xcrun --find metal` succeeds on a fresh Mac and
# only running it reports "missing Metal Toolchain".
metal_version() {
  xcrun -sdk macosx metal --version 2>&1
}

if version=$(metal_version); then
  echo "Metal Toolchain installed: ${version%%$'\n'*}"
  exit 0
fi

echo "Metal toolchain missing."
echo "Installing via: xcodebuild -downloadComponent MetalToolchain"
echo "If this fails, ensure Xcode is selected (xcode-select) and you accepted the license."
echo

xcodebuild -downloadComponent MetalToolchain

if ! version=$(metal_version); then
  echo "Metal Toolchain still unusable after the download:" >&2
  echo "$version" >&2
  exit 1
fi

echo
echo "Done: ${version%%$'\n'*}"

