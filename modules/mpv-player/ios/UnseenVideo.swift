import Foundation

/// mpv's video track while nothing can show the picture: the app in the
/// background without picture in picture, the phone locked (the picture in
/// picture window is hidden then too), picture in picture closed from its
/// window while the app is away.
///
/// iOS takes the hardware decoder away and fails the display layer there
/// anyway. Decoding on regardless had mpv fall back to software decoding,
/// which a 4K HDR stream cannot keep up with (Auto quality took the stalls for
/// a slow link); the VideoToolbox retry then rebuilt the decoder once more; and
/// a layer flushed while paused stayed black. So the track goes off and only
/// the sound plays, as Apple tells AVPlayer apps to do (disable the video
/// tracks or detach the player layer in the background, Media Playback Guide,
/// "Playing Background Audio"). It comes back by being selected again,
/// never by a seek: mpv lets the video catch up with the audio clock, or draws
/// the frame at the paused position, and the sound is not moved.
///
/// That needs the video packets kept while the track is off. mpv drops them
/// unless it has demuxer-keep-unselected-video (a patch to MPVKit), and then
/// reads them from the server again on the way back, which took a minute for a
/// 4K stream. So without that option, or for a file mpv caches no packets of
/// (videoAtHand), the track stays on, as it always did.
///
/// Mutated only on the renderer's mpv queue.
struct UnseenVideo {
    /// mpv took demuxer-keep-unselected-video when the handle was created.
    private let keepsDeselectedVideo: Bool
    /// The current load's video packets stay at hand while its track is off.
    private var videoAtHand = false
    /// The current load has had its first playback restart. Turning the track
    /// off while a file opens costs the open another request round trip.
    private var opened = false
    /// The track is off because nothing could show the picture. mpv keeps a
    /// track selection across files, so a file loaded meanwhile opens with no
    /// video, and comes on when the picture can be seen.
    private(set) var isOff = false
    /// The current load was handed to mpv with the track off. Kept apart from
    /// `isOff`: the picture can be seen again, and the track be on, before the
    /// failure of a silent file is handled.
    private var loadedOff = false

    init(keepsDeselectedVideo: Bool) {
        self.keepsDeselectedVideo = keepsDeselectedVideo
    }

    /// Whether mpv keeps a load's video packets while its track is off: the
    /// option acts only on a cache with a back buffer, which "auto" gives
    /// streams and not files on the device. Without kept packets, selecting the
    /// track again seeks to read them anew, and in a downloaded MKV with no seek
    /// index that seek crawls from the start of the file.
    static func videoAtHand(localFile: Bool, cache: String?, backBufferMiB: Int?) -> Bool {
        let cached = localFile ? cache == "yes" : cache != "no"
        return cached && (backBufferMiB ?? 1) > 0
    }

    /// A load is requested. True: the track is off and this load cannot turn
    /// it on later (no packets kept for it), so select it before the load.
    @discardableResult
    mutating func loadRequested(videoAtHand: Bool) -> Bool {
        self.videoAtHand = videoAtHand
        opened = false
        let selectsVideoFirst = isOff && !videoAtHand
        if selectsVideoFirst { isOff = false }
        loadedOff = isOff
        return selectsVideoFirst
    }

    /// A playback restart of the current load. True for its first, which ends
    /// the open: a file that opened while nothing could show it turns its
    /// track off then.
    mutating func playbackRestarted() -> Bool {
        defer { opened = true }
        return !opened
    }

    /// Nothing can show the picture. True: turn the track off. Not without a
    /// sound track: mpv would have nothing left to play, and its clock stops.
    mutating func hidden(videoSelected: Bool, audioSelected: Bool) -> Bool {
        guard canToggle, videoSelected, audioSelected, !isOff else { return false }
        isOff = true
        return true
    }

    /// mpv found nothing to play in the current load. True: the file has no sound
    /// and inherited the track turned off, so select the video and open it again,
    /// once.
    mutating func nothingToPlay() -> Bool {
        guard loadedOff else { return false }
        loadedOff = false
        isOff = false
        return true
    }

    /// The picture can be seen again. True: select the video track again.
    mutating func shown() -> Bool {
        defer { isOff = false }
        return isOff
    }

    /// The layer was flushed while paused and holds no frame. True: turn the
    /// track off and on, which has mpv draw the frame at the paused position.
    /// A track that is off comes on with that frame anyway, and playback that
    /// went on since the flush has brought its own.
    func redrawsPausedFrame(videoSelected: Bool, paused: Bool) -> Bool {
        canToggle && videoSelected && paused && !isOff
    }

    private var canToggle: Bool { keepsDeselectedVideo && videoAtHand && opened }
}
