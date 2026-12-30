import Foundation
import MediaPlayer
import UIKit
import AVFoundation
#if canImport(NetworkSession)
import NetworkSession
#endif

/// Simple manager for Now Playing info and remote commands.
/// Stores all state internally and updates Now Playing when ready.
class MPVNowPlayingManager {
    static let shared = MPVNowPlayingManager()
    
    // State
    private var title: String?
    private var artist: String?
    private var albumTitle: String?
    private var cachedArtwork: MPMediaItemArtwork?
    /// Where `cachedArtwork` comes from, or the one on its way.
    private var artworkUrl: String?
    private var duration: TimeInterval = 0
    private var position: TimeInterval = 0
    private var isPlaying: Bool = false
    private var rate: Double = 1
    private var isCommandsSetup = false
    private var skipForwardSeconds: Double = 15
    private var skipBackwardSeconds: Double = 15
    /// A Live TV channel: no duration, no position to move to, no skip.
    private var isLive = false
    /// The lock screen shows skips in place of previous and next: music turns them off.
    private var showsSkips = true
    /// The next and previous targets added here. Only those are taken off and turned off at cleanup:
    /// the command center is shared, and the music player keeps its own across a video.
    private var trackCommandTargets: [(command: MPRemoteCommand, target: Any)] = []
    
    private var artworkTask: URLSessionDataTask?

    /// Whose commands are up: the audio engine and the video share this one manager.
    private var holder = SharedMediaHolder()
    
    private init() {}

    /// The lock screen and Control Center skip by the interval they show, so
    /// the player's skip times go to both. Values that are not a positive
    /// number keep the previous interval.
    func setSkipIntervals(forward: Double, backward: Double) {
        if forward.isFinite, forward > 0 { skipForwardSeconds = forward }
        if backward.isFinite, backward > 0 { skipBackwardSeconds = backward }
        let cc = MPRemoteCommandCenter.shared()
        cc.skipForwardCommand.preferredIntervals = [NSNumber(value: skipForwardSeconds)]
        cc.skipBackwardCommand.preferredIntervals = [NSNumber(value: skipBackwardSeconds)]
    }
    
    /// A live stream offers play and pause only, on the lock screen, in
    /// Control Center and to a headset, and shows as live rather than as a
    /// timeline of what was read so far.
    func setLive(_ live: Bool) {
        isLive = live
        applySeekCommandsEnabled()
        refresh()
    }

    private func applySeekCommandsEnabled() {
        let cc = MPRemoteCommandCenter.shared()
        cc.skipForwardCommand.isEnabled = showsSkips && !isLive
        cc.skipBackwardCommand.isEnabled = showsSkips && !isLive
        cc.changePlaybackPositionCommand.isEnabled = !isLive
    }

    // MARK: - Remote Commands
    
    /// The player that starts replaces the other's commands, whose own cleanup can come later.
    func setupRemoteCommands(
        for purpose: PlayerAudioSession.Purpose = .video,
        playHandler: @escaping () -> Void,
        pauseHandler: @escaping () -> Void,
        toggleHandler: @escaping () -> Void,
        seekHandler: @escaping (TimeInterval) -> Void,
        skipForward: @escaping (TimeInterval) -> Void,
        skipBackward: @escaping (TimeInterval) -> Void,
        nextTrack: (() -> Void)? = nil,
        previousTrack: (() -> Void)? = nil,
        skips: Bool = true
    ) {
        // The title stays: the new player can have set its own already.
        if holder.take(for: purpose) { removeCommands() }
        guard !isCommandsSetup else { return }
        isCommandsSetup = true
        showsSkips = skips
        
        DispatchQueue.main.async {
            UIApplication.shared.beginReceivingRemoteControlEvents()
        }
        
        let cc = MPRemoteCommandCenter.shared()
        
        cc.playCommand.isEnabled = true
        cc.playCommand.addTarget { _ in playHandler(); return .success }
        
        cc.pauseCommand.isEnabled = true
        cc.pauseCommand.addTarget { _ in pauseHandler(); return .success }
        
        cc.togglePlayPauseCommand.isEnabled = true
        cc.togglePlayPauseCommand.addTarget { _ in toggleHandler(); return .success }
        
        cc.skipForwardCommand.preferredIntervals = [NSNumber(value: skipForwardSeconds)]
        cc.skipForwardCommand.addTarget { e in
            if let ev = e as? MPSkipIntervalCommandEvent { skipForward(ev.interval) }
            return .success
        }
        
        cc.skipBackwardCommand.preferredIntervals = [NSNumber(value: skipBackwardSeconds)]
        cc.skipBackwardCommand.addTarget { e in
            if let ev = e as? MPSkipIntervalCommandEvent { skipBackward(ev.interval) }
            return .success
        }
        
        cc.changePlaybackPositionCommand.addTarget { e in
            if let ev = e as? MPChangePlaybackPositionCommandEvent { seekHandler(ev.positionTime) }
            return .success
        }

        if let nextTrack {
            cc.nextTrackCommand.isEnabled = true
            trackCommandTargets.append((cc.nextTrackCommand, cc.nextTrackCommand.addTarget { _ in nextTrack(); return .success }))
        }
        if let previousTrack {
            cc.previousTrackCommand.isEnabled = true
            trackCommandTargets.append((cc.previousTrackCommand, cc.previousTrackCommand.addTarget { _ in previousTrack(); return .success }))
        }
        applySeekCommandsEnabled()
        
        print("[NowPlaying] Remote commands ready")
    }
    
    /// False once the other player took the lock screen.
    func belongs(to purpose: PlayerAudioSession.Purpose) -> Bool {
        holder.belongs(to: purpose)
    }

    func cleanupRemoteCommands(for purpose: PlayerAudioSession.Purpose = .video) {
        guard holder.belongs(to: purpose) else { return }
        removeCommands()
    }

    private func removeCommands() {
        guard isCommandsSetup else { return }
        
        let cc = MPRemoteCommandCenter.shared()
        cc.playCommand.removeTarget(nil)
        cc.pauseCommand.removeTarget(nil)
        cc.togglePlayPauseCommand.removeTarget(nil)
        cc.skipForwardCommand.removeTarget(nil)
        cc.skipBackwardCommand.removeTarget(nil)
        cc.changePlaybackPositionCommand.removeTarget(nil)
        for (command, target) in trackCommandTargets {
            command.removeTarget(target)
            command.isEnabled = false
        }
        trackCommandTargets = []
        
        DispatchQueue.main.async {
            UIApplication.shared.endReceivingRemoteControlEvents()
        }
        
        isCommandsSetup = false
        print("[NowPlaying] Remote commands cleaned up")
    }
    
    // MARK: - State Updates (call these whenever data changes)
    
    /// Set metadata (title, artist, artwork URL)
    func setMetadata(title: String?, artist: String?, albumTitle: String?, artworkUrl: String?, artworkHeaders: [String: String]? = nil) {
        self.title = title
        self.artist = artist
        self.albumTitle = albumTitle
        
        print("[NowPlaying] Metadata: \(title ?? "nil")")
        
        // Load artwork async. The one shown stays while the address does: a book's next chapter keeps its cover.
        artworkTask?.cancel()
        if artworkUrl != self.artworkUrl { cachedArtwork = nil }
        self.artworkUrl = artworkUrl
        if let urlString = artworkUrl, let url = URL(string: urlString) {
            var request = URLRequest(url: url)
            artworkHeaders?.forEach { key, value in
                request.setValue(value, forHTTPHeaderField: key)
            }
            artworkTask = URLSession.shared.dataTask(with: request) { [weak self] data, _, _ in
                if let data = data, let image = UIImage(data: data) {
                    DispatchQueue.main.async {
                        // Cancelled too late: it belongs to what played before.
                        guard let self, self.artworkUrl == urlString else { return }
                        self.cachedArtwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
                        print("[NowPlaying] Artwork loaded")
                        self.refresh()
                    }
                }
            }
            artworkTask?.delegate = RedirectHeaderGuard.shared
            artworkTask?.resume()
        }
        
        refresh()
    }
    
    /// Update playback state (position, duration, playing)
    func updatePlayback(position: TimeInterval, duration: TimeInterval, isPlaying: Bool, rate: Double = 1) {
        self.position = position
        self.duration = duration
        self.isPlaying = isPlaying
        self.rate = rate
        refresh()
    }
    
    /// Clear everything, unless the other player took over meanwhile
    func clear(for purpose: PlayerAudioSession.Purpose = .video) {
        guard holder.release(for: purpose) else { return }
        forget()
    }

    private func forget() {
        artworkTask?.cancel()
        title = nil
        artist = nil
        albumTitle = nil
        cachedArtwork = nil
        artworkUrl = nil
        duration = 0
        position = 0
        isPlaying = false
        // The command center is shared with the music player: leave its
        // seek commands as a film leaves them.
        isLive = false
        showsSkips = true
        applySeekCommandsEnabled()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        print("[NowPlaying] Cleared")
    }
    
    // MARK: - Private
    
    /// Refresh Now Playing info if we have enough data
    private func refresh() {
        var info: [String: Any]
        if isLive {
            // mpv's duration for a live stream is how far it has read. With
            // none, the lock screen shows LIVE instead of a bar to drag.
            info = [
                MPNowPlayingInfoPropertyIsLiveStream: true,
                MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0
            ]
        } else {
            guard duration > 0 else {
                print("[NowPlaying] refresh skipped - duration is 0")
                return
            }
            info = [
                MPMediaItemPropertyPlaybackDuration: duration,
                MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
                MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? rate : 0.0,
                MPNowPlayingInfoPropertyDefaultPlaybackRate: rate
            ]
        }
        
        if let title { info[MPMediaItemPropertyTitle] = title }
        if let artist { info[MPMediaItemPropertyArtist] = artist }
        if let albumTitle { info[MPMediaItemPropertyAlbumTitle] = albumTitle }
        if let cachedArtwork { info[MPMediaItemPropertyArtwork] = cachedArtwork }
        
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        print("[NowPlaying] ✅ Set info: title=\(title ?? "nil"), live=\(isLive), dur=\(Int(duration))s, pos=\(Int(position))s, rate=\(isPlaying ? rate : 0.0)")
    }
}
