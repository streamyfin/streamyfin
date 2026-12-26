import Foundation

/// The `Deinterlace on/off` lines of the player log: the state of each file
/// once its video is configured, then every change, so a log about combing or
/// stutter says if mpv's `deinterlace=auto` was acting on the video.
/// VIDEO_RECONFIG gives the first state and the observed `deinterlace-active`
/// property the switches after it: on software-decoded video a switch changes
/// no video parameter, so no reconfiguration follows it. The property is the
/// flag of the current frame. Since mpv 0.42 the filter itself stays once a
/// frame needed it, so "off" in a stream that alternates means a progressive
/// frame, not that the filter is gone.
struct DeinterlaceLog {
    private var lastLogged: Bool?
    private var videoConfigured = false

    /// A new file waits for its own reconfiguration, and logs its first state
    /// even if it matches the last one.
    mutating func fileStarted() {
        lastLogged = nil
        videoConfigured = false
    }

    /// The line for the state read at VIDEO_RECONFIG, or nil when it repeats the last one.
    mutating func lineAtReconfig(active: Bool) -> String? {
        videoConfigured = true
        return line(active)
    }

    /// The line for a change of the observed property, or nil. Ignored until
    /// the video is configured: mpv reads off from the moment it builds the
    /// video chain, before the first frame has been looked at.
    mutating func lineAtPropertyChange(active: Bool) -> String? {
        guard videoConfigured else { return nil }
        return line(active)
    }

    private mutating func line(_ active: Bool) -> String? {
        guard active != lastLogged else { return nil }
        lastLogged = active
        return "Deinterlace \(active ? "on" : "off")"
    }
}
