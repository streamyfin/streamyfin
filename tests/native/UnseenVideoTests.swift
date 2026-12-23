/// While nothing can show the picture, mpv's video track goes off and only the
/// sound plays; it comes back by being selected again, never by a seek. Before
/// this, mpv decoded on in the background: iOS took the hardware decoder away,
/// mpv fell back to software decoding, the VideoToolbox retry rebuilt the
/// decoder again, the picture stayed away while the clock ran, and a paused
/// player came back black. These cases pin when the track goes off and on.
@main
enum UnseenVideoTests {
    static func expect(_ actual: Bool, _ expected: Bool, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    /// A handle whose current load has opened.
    static func opened(keepsDeselectedVideo: Bool = true, videoAtHand: Bool = true) -> UnseenVideo {
        var video = UnseenVideo(keepsDeselectedVideo: keepsDeselectedVideo)
        video.loadRequested(videoAtHand: videoAtHand)
        _ = video.playbackRestarted()
        return video
    }

    static func main() {
        var video = opened()
        expect(video.hidden(videoSelected: true, audioSelected: true), true, "nothing can show the picture: the track goes off")
        expect(video.isOff, true, "the track is off")
        expect(video.hidden(videoSelected: true, audioSelected: true), false, "the app's and the scene's background notifications turn it off once")
        expect(video.shown(), true, "seen again: the track is selected again")
        expect(video.isOff, false, "the track is on")
        expect(video.shown(), false, "a second activation leaves the track alone")

        // The published MPVKit drops a deselected track's packets: selecting it
        // again read them from the server once more, a minute for a 4K stream.
        video = opened(keepsDeselectedVideo: false)
        expect(video.hidden(videoSelected: true, audioSelected: true), false, "an mpv without demuxer-keep-unselected-video keeps decoding")
        expect(video.shown(), false, "and has nothing to turn on")
        expect(video.redrawsPausedFrame(videoSelected: true, paused: true), false, "nor a paused frame to draw by toggling")

        video = opened(videoAtHand: false)
        expect(video.hidden(videoSelected: true, audioSelected: true), false, "a stream mpv keeps no packets of keeps decoding")

        // Turning the track off while a file opens costs the open another request.
        video = UnseenVideo(keepsDeselectedVideo: true)
        video.loadRequested(videoAtHand: true)
        expect(video.hidden(videoSelected: true, audioSelected: true), false, "a file still opening keeps its track")
        expect(video.playbackRestarted(), true, "the first playback restart ends the open")
        expect(video.hidden(videoSelected: true, audioSelected: true), true, "an open that ended with nothing on screen turns the track off then")
        expect(video.playbackRestarted(), false, "a seek's restart is not the end of an open")

        video = opened()
        expect(video.hidden(videoSelected: false, audioSelected: true), false, "a file with no video track has nothing to turn off")
        expect(video.shown(), false, "and nothing to turn on")

        // mpv keeps the track selection across files: the next episode starts
        // with no video while the app is away, and comes on when it is seen,
        // even before its own open ends.
        video = opened()
        _ = video.hidden(videoSelected: true, audioSelected: true)
        video.loadRequested(videoAtHand: true)
        expect(video.isOff, true, "a load while the track is off leaves it off")
        expect(video.shown(), true, "the new file's video comes on once seen")

        // A file with no packets kept cannot turn its track on later by
        // toggling, so it must not inherit the off track.
        video = opened()
        _ = video.hidden(videoSelected: true, audioSelected: true)
        expect(video.loadRequested(videoAtHand: false), true, "a load that keeps no packets selects the video first")
        expect(video.isOff, false, "and the track is no longer off")
        expect(video.shown(), false, "so a later sighting has nothing to turn on")
        expect(video.loadRequested(videoAtHand: false), false, "a track that is on needs no selecting")
        video = opened()
        _ = video.hidden(videoSelected: true, audioSelected: true)
        expect(video.loadRequested(videoAtHand: true), false, "a load that keeps its packets inherits the off track")

        // With its only track off, a silent video's clock stops, and mpv refuses
        // to open one ("No video or audio streams selected").
        video = opened()
        expect(video.hidden(videoSelected: true, audioSelected: false), false, "a video with no sound keeps its track")
        video = opened()
        _ = video.hidden(videoSelected: true, audioSelected: true)
        video.loadRequested(videoAtHand: true)
        expect(video.nothingToPlay(), true, "a silent file that inherited the off track is opened again with its video")
        expect(video.isOff, false, "and the track is on")
        expect(video.nothingToPlay(), false, "a file with nothing to play either way fails the second time")
        // The picture can be seen again after mpv gave up on the file but before
        // its END_FILE is handled: the track is on by then, the file still failed
        // for having opened with it off.
        video = opened()
        _ = video.hidden(videoSelected: true, audioSelected: true)
        video.loadRequested(videoAtHand: true)
        expect(video.shown(), true, "seen again before the silent file's failure is handled")
        expect(video.nothingToPlay(), true, "the silent file is still opened again with its video")
        expect(video.nothingToPlay(), false, "once")
        // The other way round: a file that opened with its track on gains
        // nothing from a second open, and its track is still off in mpv.
        video = opened()
        _ = video.hidden(videoSelected: true, audioSelected: true)
        expect(video.nothingToPlay(), false, "a file loaded with its track on is not opened again")
        expect(video.shown(), true, "and its track, off since, still comes on once seen")
        // Only the current load counts.
        video = opened()
        _ = video.hidden(videoSelected: true, audioSelected: true)
        video.loadRequested(videoAtHand: true)
        _ = video.shown()
        video.loadRequested(videoAtHand: true)
        expect(video.nothingToPlay(), false, "the next file, loaded with the track on, is not opened again")
        expect(opened(keepsDeselectedVideo: false).isOff, false, "an mpv without the option never has the track off")

        // A layer flushed while paused holds no frame, and mpv sends none until play.
        video = opened()
        expect(video.redrawsPausedFrame(videoSelected: true, paused: true), true, "a paused frame is drawn again by toggling the track")
        expect(video.redrawsPausedFrame(videoSelected: false, paused: true), false, "no video track, no frame to draw")
        expect(video.redrawsPausedFrame(videoSelected: true, paused: false), false, "playing again since the flush: frames flow, and toggling would lose them")
        _ = video.hidden(videoSelected: true, audioSelected: true)
        expect(video.redrawsPausedFrame(videoSelected: false, paused: true), false, "a track that is off brings its frame when it comes on")
        video = UnseenVideo(keepsDeselectedVideo: true)
        video.loadRequested(videoAtHand: true)
        expect(video.redrawsPausedFrame(videoSelected: true, paused: true), false, "a file still opening draws its first frame itself")

        // mpv keeps a deselected track only in a cache with a back buffer.
        // Without one, the way back is a refresh seek, which in a downloaded
        // MKV with no seek index crawls from byte 0.
        expect(UnseenVideo.videoAtHand(localFile: false, cache: "auto", backBufferMiB: 50), true, "a stream with the default cache")
        expect(UnseenVideo.videoAtHand(localFile: false, cache: "yes", backBufferMiB: 50), true, "a stream with the cache on")
        expect(UnseenVideo.videoAtHand(localFile: false, cache: nil, backBufferMiB: nil), true, "a stream with mpv's defaults")
        expect(UnseenVideo.videoAtHand(localFile: false, cache: "no", backBufferMiB: 50), false, "a stream with the cache off")
        expect(UnseenVideo.videoAtHand(localFile: false, cache: "auto", backBufferMiB: 0), false, "a stream with no back buffer")
        expect(UnseenVideo.videoAtHand(localFile: true, cache: "auto", backBufferMiB: 50), false, "a downloaded file, which auto does not cache")
        expect(UnseenVideo.videoAtHand(localFile: true, cache: nil, backBufferMiB: nil), false, "a downloaded file with mpv's defaults")
        expect(UnseenVideo.videoAtHand(localFile: true, cache: "yes", backBufferMiB: 50), true, "a downloaded file with the cache forced on")

        print("UnseenVideoTests passed")
    }
}
