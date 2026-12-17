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

    /// Nothing could show the picture from t = 0 until the grace had passed.
    static func hideAfterGrace(_ video: inout UnseenVideo, videoSelected: Bool) -> Bool {
        _ = video.hideRequested(at: 0)
        return video.hidden(videoSelected: videoSelected, at: UnseenVideo.hideGrace)
    }

    static func main() {
        var video = opened()
        expect(hideAfterGrace(&video, videoSelected: true), true, "nothing can show the picture: the track goes off")
        expect(video.isOff, true, "the track is off")
        expect(hideAfterGrace(&video, videoSelected: true), false, "the app's and the scene's background notifications turn it off once")
        expect(video.shown(), true, "seen again: the track is selected again")
        expect(video.isOff, false, "the track is on")
        expect(video.shown(), false, "a second activation leaves the track alone")

        // The published MPVKit drops a deselected track's packets: selecting it
        // again read them from the server once more, a minute for a 4K stream.
        video = opened(keepsDeselectedVideo: false)
        expect(hideAfterGrace(&video, videoSelected: true), false, "an mpv without demuxer-keep-unselected-video keeps decoding")
        expect(video.shown(), false, "and has nothing to turn on")
        expect(video.redrawsPausedFrame(videoSelected: true), false, "nor a paused frame to draw by toggling")

        video = opened(videoAtHand: false)
        expect(hideAfterGrace(&video, videoSelected: true), false, "a stream mpv keeps no packets of keeps decoding")

        // Turning the track off while a file opens costs the open another request.
        video = UnseenVideo(keepsDeselectedVideo: true)
        video.loadRequested(videoAtHand: true)
        expect(hideAfterGrace(&video, videoSelected: true), false, "a file still opening keeps its track")
        expect(video.playbackRestarted(), true, "the first playback restart ends the open")
        expect(hideAfterGrace(&video, videoSelected: true), true, "an open that ended with nothing on screen turns the track off then")
        expect(video.playbackRestarted(), false, "a seek's restart is not the end of an open")

        video = opened()
        expect(hideAfterGrace(&video, videoSelected: false), false, "a file with no video track has nothing to turn off")
        expect(video.shown(), false, "and nothing to turn on")

        // mpv keeps the track selection across files: the next episode starts
        // with no video while the app is away, and comes on when it is seen,
        // even before its own open ends.
        video = opened()
        _ = hideAfterGrace(&video, videoSelected: true)
        video.loadRequested(videoAtHand: true)
        expect(video.isOff, true, "a load while the track is off leaves it off")
        expect(video.shown(), true, "the new file's video comes on once seen")

        // A file with no packets kept cannot turn its track on later by
        // toggling, so it must not inherit the off track.
        video = opened()
        _ = hideAfterGrace(&video, videoSelected: true)
        expect(video.loadRequested(videoAtHand: false), true, "a load that keeps no packets selects the video first")
        expect(video.isOff, false, "and the track is no longer off")
        expect(video.shown(), false, "so a later sighting has nothing to turn on")
        expect(video.loadRequested(videoAtHand: false), false, "a track that is on needs no selecting")
        video = opened()
        _ = hideAfterGrace(&video, videoSelected: true)
        expect(video.loadRequested(videoAtHand: true), false, "a load that keeps its packets inherits the off track")

        // A layer flushed while paused holds no frame, and mpv sends none until play.
        video = opened()
        expect(video.redrawsPausedFrame(videoSelected: true), true, "a paused frame is drawn again by toggling the track")
        expect(video.redrawsPausedFrame(videoSelected: false), false, "no video track, no frame to draw")
        _ = hideAfterGrace(&video, videoSelected: true)
        expect(video.redrawsPausedFrame(videoSelected: false), false, "a track that is off brings its frame when it comes on")
        video = UnseenVideo(keepsDeselectedVideo: true)
        video.loadRequested(videoAtHand: true)
        expect(video.redrawsPausedFrame(videoSelected: true), false, "a file still opening draws its first frame itself")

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

        // Notification Center and Control Center send the scene to the
        // background on iOS 27 and are closed again within seconds: a picture
        // seen again within the grace never has its track touched.
        let grace = UnseenVideo.hideGrace
        expect(grace == 20, true, "the grace is 20 seconds")
        video = opened()
        expect(video.hideRequested(at: 100), true, "the first request starts the grace")
        expect(video.hidden(videoSelected: true, at: 100), false, "nothing turns the track off at once")
        expect(video.shown(), false, "seen again within the grace: the track was never off")
        expect(video.hidden(videoSelected: true, at: 100 + grace), false, "and the cancelled request is gone")
        expect(video.isOff, false, "the track is on")

        video = opened()
        _ = video.hideRequested(at: 100)
        expect(video.hidden(videoSelected: true, at: 100 + grace - 0.01), false, "just before the grace: not yet")
        expect(video.hidden(videoSelected: true, at: 100 + grace), true, "left alone for the grace: the track goes off")
        expect(video.shown(), true, "seen after the track went off: it comes on again")
        expect(video.hideRequested(at: 200), true, "a new request after that starts a new grace")

        video = opened()
        expect(video.hideRequested(at: 100), true, "first request")
        expect(video.hideRequested(at: 103), false, "a second request while one is pending changes nothing")
        expect(video.hidden(videoSelected: true, at: 100 + grace), true, "the grace counts from the first request")

        // A request that came due without the track able to go off is spent:
        // the next one, after the open ends, waits its own grace.
        video = UnseenVideo(keepsDeselectedVideo: true)
        video.loadRequested(videoAtHand: true)
        _ = video.hideRequested(at: 100)
        expect(video.hidden(videoSelected: true, at: 100 + grace), false, "a file still opening keeps its track")
        expect(video.playbackRestarted(), true, "the open ends")
        expect(video.hideRequested(at: 110), true, "a request spent on the open does not count for the next")
        expect(video.hidden(videoSelected: true, at: 110 + grace - 1), false, "so the grace starts over")

        // A new load drops the request of the file before it.
        video = opened()
        _ = video.hideRequested(at: 100)
        video.loadRequested(videoAtHand: true)
        expect(video.hidden(videoSelected: true, at: 100 + grace), false, "a load ends the request of the previous file")

        // The request is cancelled when the check finds the picture visible.
        video = opened()
        _ = video.hideRequested(at: 100)
        video.cancelHide()
        expect(video.hidden(videoSelected: true, at: 100 + grace), false, "a cancelled request turns nothing off")
        expect(video.hideRequested(at: 120), true, "and a new one starts afresh")

        // A track already off has no request to make.
        video = opened()
        _ = hideAfterGrace(&video, videoSelected: true)
        expect(video.hideRequested(at: 300), false, "a track that is off needs no request")

        print("UnseenVideoTests passed")
    }
}
