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
/// The track goes off only once nothing could show the picture for hideGrace
/// without interruption (hideRequested, hidden); seeing the picture again
/// within it leaves the track alone. Pulling down Notification Center or
/// Control Center sends the scene to the background on iOS 27, and turning the
/// track off for that blacked the picture and made the way back rebuild the
/// decoder from the last keyframe.
///
/// Mutated only on the renderer's mpv queue.
struct UnseenVideo {
    /// How long nothing may show the picture before the track goes off.
    /// Notification Center and Control Center send the scene to the background
    /// on iOS 27 and stay as long as the user reads them, so the grace is as
    /// long as it can be while staying clear of the moment iOS takes the
    /// hardware decoder away (about 30 seconds after backgrounding in device
    /// logs), after which decoding on would fall back to software.
    static let hideGrace: TimeInterval = 20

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
    /// When nothing first showed the picture, for a request not yet acted on.
    private var hideRequestedAt: TimeInterval?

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
        hideRequestedAt = nil
        guard isOff, !videoAtHand else { return false }
        isOff = false
        return true
    }

    /// A playback restart of the current load. True for its first, which ends
    /// the open: a file that opened while nothing could show it turns its
    /// track off then.
    mutating func playbackRestarted() -> Bool {
        defer { opened = true }
        return !opened
    }

    /// Nothing can show the picture, at `now` (a monotonic time in seconds).
    /// True: this started the grace, so a check is due one hideGrace later. A
    /// request while one is pending leaves its start alone, and a track that is
    /// off has nothing to request.
    mutating func hideRequested(at now: TimeInterval) -> Bool {
        guard hideRequestedAt == nil, !isOff else { return false }
        hideRequestedAt = now
        return true
    }

    /// Something other than the picture coming back ended the request: the
    /// check found the picture visible again.
    mutating func cancelHide() {
        hideRequestedAt = nil
    }

    /// The check of a request, with the picture still unseen. True: the request
    /// is at least hideGrace old, and the track goes off. A request that is due
    /// is spent whatever the answer: if the track could not go off (the file is
    /// still opening), the next request after the open waits its own grace.
    mutating func hidden(videoSelected: Bool, at now: TimeInterval) -> Bool {
        guard let since = hideRequestedAt, now - since >= Self.hideGrace else { return false }
        hideRequestedAt = nil
        guard canToggle, videoSelected, !isOff else { return false }
        isOff = true
        return true
    }

    /// The picture can be seen again. True: select the video track again. Any
    /// request still waiting out its grace is dropped.
    mutating func shown() -> Bool {
        hideRequestedAt = nil
        defer { isOff = false }
        return isOff
    }

    /// The layer was flushed while paused and holds no frame. True: turn the
    /// track off and on, which has mpv draw the frame at the paused position.
    /// A track that is off comes on with that frame anyway.
    func redrawsPausedFrame(videoSelected: Bool) -> Bool {
        canToggle && videoSelected && !isOff
    }

    private var canToggle: Bool { keepsDeselectedVideo && videoAtHand && opened }
}
