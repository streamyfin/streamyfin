import Foundation
import MediaPlayer
import UIKit
import AVFoundation

/// Simple manager for Now Playing info and remote commands.
/// Stores all state internally and updates Now Playing when ready.
class MPVNowPlayingManager {
    static let shared = MPVNowPlayingManager()
    
    // State
    private var title: String?
    private var artist: String?
    private var albumTitle: String?
    private var cachedArtwork: MPMediaItemArtwork?
    private var duration: TimeInterval = 0
    private var position: TimeInterval = 0
    private var isPlaying: Bool = false
    private var rate: Double = 1
    private var isCommandsSetup = false
    private var skipForwardSeconds: Double = 15
    private var skipBackwardSeconds: Double = 15
    
    private var artworkTask: URLSessionDataTask?
    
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
    
    // MARK: - Remote Commands
    
    func setupRemoteCommands(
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
        guard !isCommandsSetup else { return }
        isCommandsSetup = true
        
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
        
        // The lock screen shows skips in place of previous and next: music turns them off.
        cc.skipForwardCommand.isEnabled = skips
        cc.skipForwardCommand.preferredIntervals = [NSNumber(value: skipForwardSeconds)]
        cc.skipForwardCommand.addTarget { e in
            if let ev = e as? MPSkipIntervalCommandEvent { skipForward(ev.interval) }
            return .success
        }
        
        cc.skipBackwardCommand.isEnabled = skips
        cc.skipBackwardCommand.preferredIntervals = [NSNumber(value: skipBackwardSeconds)]
        cc.skipBackwardCommand.addTarget { e in
            if let ev = e as? MPSkipIntervalCommandEvent { skipBackward(ev.interval) }
            return .success
        }
        
        cc.changePlaybackPositionCommand.isEnabled = true
        cc.changePlaybackPositionCommand.addTarget { e in
            if let ev = e as? MPChangePlaybackPositionCommandEvent { seekHandler(ev.positionTime) }
            return .success
        }

        if let nextTrack {
            cc.nextTrackCommand.isEnabled = true
            cc.nextTrackCommand.addTarget { _ in nextTrack(); return .success }
        }
        if let previousTrack {
            cc.previousTrackCommand.isEnabled = true
            cc.previousTrackCommand.addTarget { _ in previousTrack(); return .success }
        }
        
        print("[NowPlaying] Remote commands ready")
    }
    
    func cleanupRemoteCommands() {
        guard isCommandsSetup else { return }
        
        let cc = MPRemoteCommandCenter.shared()
        cc.playCommand.removeTarget(nil)
        cc.pauseCommand.removeTarget(nil)
        cc.togglePlayPauseCommand.removeTarget(nil)
        cc.skipForwardCommand.removeTarget(nil)
        cc.skipBackwardCommand.removeTarget(nil)
        cc.changePlaybackPositionCommand.removeTarget(nil)
        cc.nextTrackCommand.removeTarget(nil)
        cc.previousTrackCommand.removeTarget(nil)
        cc.nextTrackCommand.isEnabled = false
        cc.previousTrackCommand.isEnabled = false
        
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
        
        // Load artwork async
        artworkTask?.cancel()
        if let urlString = artworkUrl, let url = URL(string: urlString) {
            var request = URLRequest(url: url)
            artworkHeaders?.forEach { key, value in
                request.setValue(value, forHTTPHeaderField: key)
            }
            artworkTask = URLSession.shared.dataTask(with: request) { [weak self] data, _, _ in
                if let data = data, let image = UIImage(data: data) {
                    self?.cachedArtwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
                    print("[NowPlaying] Artwork loaded")
                    DispatchQueue.main.async { self?.refresh() }
                }
            }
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
    
    /// Clear everything
    func clear() {
        artworkTask?.cancel()
        title = nil
        artist = nil
        albumTitle = nil
        cachedArtwork = nil
        duration = 0
        position = 0
        isPlaying = false
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        print("[NowPlaying] Cleared")
    }
    
    // MARK: - Private
    
    /// Refresh Now Playing info if we have enough data
    private func refresh() {
        guard duration > 0 else {
            print("[NowPlaying] refresh skipped - duration is 0")
            return
        }
        
        var info: [String: Any] = [
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? rate : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: rate
        ]
        
        if let title { info[MPMediaItemPropertyTitle] = title }
        if let artist { info[MPMediaItemPropertyArtist] = artist }
        if let albumTitle { info[MPMediaItemPropertyAlbumTitle] = albumTitle }
        if let cachedArtwork { info[MPMediaItemPropertyArtwork] = cachedArtwork }
        
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        print("[NowPlaying] ✅ Set info: title=\(title ?? "nil"), dur=\(Int(duration))s, pos=\(Int(position))s, rate=\(isPlaying ? 1.0 : 0.0)")
    }
}
