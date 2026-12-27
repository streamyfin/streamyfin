#!/usr/bin/env bash
# Play On's ports and engine import nothing but Foundation, so they compile and run with swiftc alone, on the real
# hub and holder and a fake Cast port.
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-play-on.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT
sources=(
  modules/mpv-player/ios/Cast/RemoteTarget.swift modules/mpv-player/ios/Cast/RemoteTargetHub.swift
  modules/mpv-player/ios/Cast/GoogleCastTargetPort.swift modules/mpv-player/ios/Cast/CastTargetProbe.swift
  modules/mpv-player/ios/Cast/FakeCastDevices.swift modules/mpv-player/ios/Cast/RemoteTargetConstants.swift
  modules/mpv-player/ios/Cast/PlayOnTargetPort.swift modules/mpv-player/ios/Cast/CombinedTargetPort.swift
  modules/mpv-player/ios/Cast/PlayOnEngine.swift modules/mpv-player/ios/Cast/RemotePlayback.swift
  modules/mpv-player/ios/Cast/RemotePlaybackSnapshot.swift modules/mpv-player/ios/Cast/ReceiverChannelHub.swift
  modules/mpv-player/ios/Cast/ReceiverProtocol.swift modules/mpv-player/ios/PlayerEngineProtocols.swift
  tests/native/FakeTargetPort.swift tests/native/PlayOnTests.swift
)
swiftc -module-cache-path "$test_dir/modules" "${sources[@]}" -o "$test_dir/test"
"$test_dir/test"
