#!/usr/bin/env bash
# The real view model, built for Mac Catalyst against a stub of Expo's module: no Xcode target, no simulator.
# A new file the view model or its records read goes into `sources`.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-player-auto-hide.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
sdk=$(xcrun --sdk macosx --show-sdk-path)
flags=(
  -module-cache-path "$test_dir/modules" -sdk "$sdk" -target "$(uname -m)-apple-ios17.0-macabi"
  -Fsystem "$sdk/System/iOSSupport/System/Library/Frameworks"
)
swiftc "${flags[@]}" -parse-as-library -emit-module -emit-library -static -module-name ExpoModulesCore \
  -emit-module-path "$test_dir/ExpoModulesCore.swiftmodule" -o "$test_dir/libExpoModulesCore.a" \
  tests/native/Stubs/ExpoModulesCore.swift
ios=modules/mpv-player/ios
player=$ios/NativePlayer
sources=(
  $ios/Logger.swift
  $ios/MpvLoadFailure.swift
  $ios/PlayerEngineProtocols.swift
  modules/network-session/ios/HeaderScope.swift
  modules/network-session/ios/RedirectHeaderGuard.swift
  $ios/Cast/ReceiverProtocol.swift
  $ios/Cast/RemotePlaybackSnapshot.swift
  $ios/Cast/RemoteTarget.swift
  $ios/Cast/RemoteTargetConstants.swift
  $ios/Cast/RemoteTargetHub.swift
  $ios/ExternalDisplay/ApplicationScene.swift
  $ios/ExternalDisplay/ExternalDisplayPolicy.swift
  $player/Audio/AudioScreenContent.swift
  $player/Audio/PlayerListPanelModel.swift
  $player/ChromeCapabilities.swift
  $player/OpenOverlay.swift
  $player/OpeningLength.swift
  $player/PlayerConfig.swift
  $player/PlayerConstants.swift
  $player/PlayerViewModel.swift
  $player/RemoteImageLoader.swift
  $player/Remote/RemoteNavigation.swift
  $player/Remote/RemoteScreenModel.swift
  $player/ScrubOrigin.swift
  $player/SyncPlayCommandScheduler.swift
  $player/SystemControlsController.swift
  $player/TrickplayProvider.swift
  $player/TrickplaySession.swift
  $player/Views/SegmentSkipLabel.swift
  $ios/OnScreen/FaceFinder.swift
  $ios/OnScreen/FramePainter.swift
  $ios/OnScreen/OnScreenMatch.swift
  $ios/OnScreen/OnScreenPeopleModel.swift
)
swiftc "${flags[@]}" -I "$test_dir" -L "$test_dir" -lExpoModulesCore \
  "${sources[@]}" tests/native/PlayerAutoHideTests.swift -o "$test_dir/test"
"$test_dir/test"
