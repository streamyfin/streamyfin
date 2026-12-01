import Foundation

// The JS side keys on these names; a renamed state would silently break every screen.
@main
enum CastMappingTests {
    static func main() throws {
        precondition(CastMapping.castStateName(0) == "noDevicesAvailable")
        precondition(CastMapping.castStateName(1) == "notConnected")
        precondition(CastMapping.castStateName(2) == "connecting")
        precondition(CastMapping.castStateName(3) == "connected")
        precondition(CastMapping.castStateName(9) == nil)

        precondition(CastMapping.playerStateName(0) == "unknown")
        precondition(CastMapping.playerStateName(1) == "idle")
        precondition(CastMapping.playerStateName(2) == "playing")
        precondition(CastMapping.playerStateName(3) == "paused")
        precondition(CastMapping.playerStateName(4) == "buffering")
        precondition(CastMapping.playerStateName(5) == "loading")
        precondition(CastMapping.playerStateName(42) == "unknown")

        // The stop reporter takes a session that ended without an error for a cast the user
        // stopped, which also closed the receiver app; anything else may leave the TV playing.
        precondition(CastMapping.sessionEndError(nil) == nil)
        let error = NSError(domain: "com.google.GCKError", code: 2, userInfo: [NSLocalizedDescriptionKey: "Network error"])
        let described = CastMapping.sessionEndError(error)
        precondition(described?.hasPrefix("com.google.GCKError 2") == true, "\(String(describing: described))")
        precondition(described?.contains("Network error") == true)

        let STABLE_ID = String(repeating: "A", count: 8)
        let BETA_ID = String(repeating: "B", count: 8)
        let plist: [String: Any] = [
            "StreamyfinCastStableAppId": STABLE_ID, "StreamyfinCastBetaAppId": BETA_ID,
            "StreamyfinCastDefaultChannel": "beta",
        ]
        // followsTheBuildDefaultWhileNothingIsStored
        precondition(CastMapping.receiverChannel(stored: nil, infoPlist: plist) == .beta)
        // aStoredChoiceOutlivesANewDefault
        precondition(CastMapping.receiverChannel(stored: "stable", infoPlist: plist) == .stable)
        // unknownStoredChannelFallsBackToTheBuildDefault
        for stored in ["canary", "", "Beta"] {
            precondition(CastMapping.receiverChannel(stored: stored, infoPlist: plist) == .beta, stored)
        }
        // A build that wrote no default, or an unknown one, is on stable.
        precondition(CastMapping.receiverChannel(stored: nil, infoPlist: [:]) == .stable)
        precondition(CastMapping.receiverChannel(stored: nil, infoPlist: ["StreamyfinCastDefaultChannel": "canary"]) == .stable)
        precondition(CastMapping.receiverAppId(for: .stable, infoPlist: plist) == STABLE_ID)
        precondition(CastMapping.receiverAppId(for: .beta, infoPlist: plist) == BETA_ID)
        // No fallback to another receiver: without its key a channel has no id, and Cast is unavailable.
        precondition(CastMapping.receiverAppId(for: .beta, infoPlist: [:]) == nil)
        precondition(CastMapping.receiverAppId(for: .stable, infoPlist: ["StreamyfinCastStableAppId": ""]) == nil)

        let suite = "CastMappingTests.\(ProcessInfo.processInfo.processIdentifier)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        precondition(CastMapping.storeReceiverChannel("stable", in: defaults, infoPlist: plist) == .stable)
        precondition(defaults.string(forKey: "StreamyfinCastReceiverChannel") == "stable")
        // clearingTheChoiceFollowsTheBuildDefaultAgain: nothing stays stored.
        precondition(CastMapping.storeReceiverChannel(nil, in: defaults, infoPlist: plist) == .beta)
        precondition(defaults.object(forKey: "StreamyfinCastReceiverChannel") == nil)
        // An unknown name is no choice.
        precondition(CastMapping.storeReceiverChannel("canary", in: defaults, infoPlist: plist) == .beta)
        precondition(defaults.object(forKey: "StreamyfinCastReceiverChannel") == nil)

        // Tapping the playing media in the Cast dialog opens the SDK's expanded controls, as it did
        // with react-native-google-cast; false would only post a notification nothing observes.
        precondition(CastMapping.useDefaultExpandedMediaControls == true)

        // GCKMediaPlayerIdleReason: none 0, finished 1, cancelled 2, interrupted 3, error 4. The engine
        // tells an end from an error by it.
        precondition(CastMapping.idleReasonName(0) == "none")
        precondition(CastMapping.idleReasonName(1) == "finished")
        precondition(CastMapping.idleReasonName(2) == "cancelled")
        precondition(CastMapping.idleReasonName(3) == "interrupted")
        precondition(CastMapping.idleReasonName(4) == "error")
        precondition(CastMapping.idleReasonName(42) == "none")

        // GCKMediaTrackType: unknown 0, text 1, audio 2, video 3. A subtitle change goes over the bus
        // only when the media has text tracks; without any, it reloads.
        precondition(CastMapping.hasTextTracks([2, 1]))
        precondition(!CastMapping.hasTextTracks([2, 3]))
        precondition(!CastMapping.hasTextTracks([]))

        // A stop from the TV leaves the idle media with its metadata: the sheet must not offer to stop it again.
        // GCKMediaPlayerState: unknown 0, idle 1, playing 2, paused 3, buffering 4, loading 5.
        precondition((2...5).allSatisfy(CastMapping.isPlaying))
        precondition(!CastMapping.isPlaying(1) && !CastMapping.isPlaying(0))
        precondition((2...5).allSatisfy { CastMapping.playingTitle($0, title: "Big Buck Bunny") == "Big Buck Bunny" })
        precondition(CastMapping.playingTitle(1, title: "Big Buck Bunny") == nil)
        precondition(CastMapping.playingTitle(0, title: "Big Buck Bunny") == nil)

        // Only a Jellyfin item goes on on this phone: not media another sender loaded, live TV, nor a music track
        // (B4). GCKMediaMetadataType: generic 0, movie 1, TV show 2, music track 3.
        precondition(CastMapping.goesOnHere(metadataType: 2, contentType: "video/mp4", itemId: "item-1", liveStreamId: nil))
        precondition(CastMapping.goesOnHere(metadataType: nil, contentType: nil, itemId: "item-1", liveStreamId: nil))
        precondition(!CastMapping.goesOnHere(metadataType: 1, contentType: "video/mp4", itemId: nil, liveStreamId: nil))
        precondition(
          !CastMapping.goesOnHere(metadataType: 0, contentType: "video/mp4", itemId: "item-1", liveStreamId: "live-1"))
        precondition(!CastMapping.goesOnHere(metadataType: 3, contentType: "audio/flac", itemId: "item-1", liveStreamId: nil))

        // The Jellyfin receiver gives an audiobook the generic metadata type (bench, 06/11: type 0, audio/mp3): its
        // audio content type tells it from a video, and audio stays on the receiver until B4.
        precondition(!CastMapping.goesOnHere(metadataType: 0, contentType: "audio/mp3", itemId: "book-1", liveStreamId: nil))
        precondition(CastMapping.goesOnHere(metadataType: 0, contentType: "video/mkv", itemId: "item-1", liveStreamId: nil))
        precondition(
          CastMapping.goesOnHere(
            metadataType: 2, contentType: "application/x-mpegURL", itemId: "item-1", liveStreamId: nil))

        print("PASS: Cast state, player state, idle reason, text tracks, session end error, receiver id, expanded controls, playing title and what goes on here")
    }
}
