#!/usr/bin/env bash
# The remote player's pure parts import no SDK and no UIKit: each test compiles with swiftc alone, against the
# engine protocols and the constants, like the other standalone checks.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-remote-player.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
# The remote engine's load face speaks the receiver's types: the engine protocols come with the receiver protocol.
shared=(
  modules/mpv-player/ios/PlayerEngineProtocols.swift
  modules/mpv-player/ios/Cast/ReceiverProtocol.swift
  modules/mpv-player/ios/Cast/CastEngineConstants.swift
  modules/mpv-player/ios/NativePlayer/PlayerConstants.swift
)

swiftc -module-cache-path "$test_dir/modules" "${shared[@]}" \
  modules/mpv-player/ios/NativePlayer/Remote/FakeRemoteEngine.swift \
  modules/mpv-player/ios/NativePlayer/ScrubOrigin.swift \
  tests/native/FakeRemoteEngineTests.swift \
  -o "$test_dir/fake-remote-engine"
"$test_dir/fake-remote-engine"

swiftc -module-cache-path "$test_dir/modules" "${shared[@]}" \
  modules/mpv-player/ios/NativePlayer/ChromeCapabilities.swift \
  modules/mpv-player/ios/NativePlayer/Audio/RelayEngine.swift \
  tests/native/RelayEngineTests.swift \
  -o "$test_dir/relay-engine"
"$test_dir/relay-engine"

swiftc -module-cache-path "$test_dir/modules" "${shared[@]}" \
  modules/mpv-player/ios/NativePlayer/Remote/FakeRemoteEngine.swift \
  modules/mpv-player/ios/Cast/RemoteTarget.swift \
  modules/mpv-player/ios/Cast/RemotePlaybackSnapshot.swift \
  modules/mpv-player/ios/Cast/RemotePlayback.swift \
  modules/mpv-player/ios/Cast/ReceiverChannelHub.swift \
  tests/native/RemotePlaybackTests.swift \
  -o "$test_dir/remote-playback"
"$test_dir/remote-playback"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/PlayerEngineProtocols.swift \
  modules/mpv-player/ios/Cast/ReceiverProtocol.swift \
  modules/mpv-player/ios/Cast/RemotePlaybackSnapshot.swift \
  modules/mpv-player/ios/NativePlayer/Remote/RemoteScreenModel.swift \
  tests/native/RemoteScreenModelTests.swift \
  -o "$test_dir/remote-screen-model"
"$test_dir/remote-screen-model"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/PlayerEngineProtocols.swift \
  modules/mpv-player/ios/Cast/ReceiverProtocol.swift \
  modules/mpv-player/ios/Cast/RemotePlaybackSnapshot.swift \
  modules/mpv-player/ios/NativePlayer/Remote/RemoteScreenModel.swift \
  modules/mpv-player/ios/NativePlayer/Audio/AudioScreenContent.swift \
  tests/native/AudioScreenContentTests.swift \
  -o "$test_dir/audio-screen-content"
"$test_dir/audio-screen-content"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/NativePlayer/PlayerConstants.swift \
  modules/mpv-player/ios/NativePlayer/Audio/LoadingDelay.swift \
  tests/native/LoadingDelayTests.swift \
  -o "$test_dir/loading-delay"
"$test_dir/loading-delay"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/NativePlayer/PlayerConstants.swift \
  modules/mpv-player/ios/NativePlayer/Audio/PlayerListPanelModel.swift \
  tests/native/PlayerListPanelModelTests.swift \
  -o "$test_dir/player-list-panel-model"
"$test_dir/player-list-panel-model"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/NativePlayer/NativeEngineKind.swift \
  modules/mpv-player/ios/NativePlayer/PresentRefusal.swift \
  modules/mpv-player/ios/NativePlayer/Remote/RemoteEvents.swift \
  tests/native/RemoteEventsTests.swift \
  -o "$test_dir/remote-events"
"$test_dir/remote-events"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/NativePlayer/PlayerConstants.swift \
  modules/mpv-player/ios/NativePlayer/Remote/RemoteLayout.swift \
  tests/native/RemoteLayoutTests.swift \
  -o "$test_dir/remote-layout"
"$test_dir/remote-layout"
swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/NativePlayer/PlayerConstants.swift \
  modules/mpv-player/ios/NativePlayer/Remote/RemoteLayout.swift \
  tests/native/RemoteArrangementTests.swift \
  -o "$test_dir/remote-arrangement"
"$test_dir/remote-arrangement"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/NativePlayer/PlayerConstants.swift \
  modules/mpv-player/ios/NativePlayer/Remote/RemoteLayout.swift \
  modules/mpv-player/ios/NativePlayer/Views/Remote/RemoteColumnStack.swift \
  tests/native/RemoteColumnStackTests.swift \
  -o "$test_dir/remote-column-stack"
"$test_dir/remote-column-stack"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/NativePlayer/PlayerConstants.swift \
  modules/mpv-player/ios/NativePlayer/Remote/RemoteGestures.swift \
  tests/native/RemoteGesturesTests.swift \
  -o "$test_dir/remote-gestures"
"$test_dir/remote-gestures"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/NativePlayer/PlayerConstants.swift \
  modules/mpv-player/ios/NativePlayer/Remote/VolumeIndicatorModel.swift \
  tests/native/VolumeIndicatorModelTests.swift \
  -o "$test_dir/volume-indicator"
"$test_dir/volume-indicator"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/NativePlayer/PlayerConstants.swift \
  modules/mpv-player/ios/NativePlayer/Remote/RemoteNavigation.swift \
  tests/native/RemoteNavigationTests.swift \
  -o "$test_dir/remote-navigation"
"$test_dir/remote-navigation"

swiftc -module-cache-path "$test_dir/modules" \
  modules/mpv-player/ios/NativePlayer/PlayerConstants.swift \
  modules/mpv-player/ios/NativePlayer/Remote/PlayerPanelFrame.swift \
  tests/native/PlayerPanelFrameTests.swift \
  -o "$test_dir/player-panel-frame"
"$test_dir/player-panel-frame"
