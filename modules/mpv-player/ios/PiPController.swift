import AVKit
import AVFoundation

protocol PiPControllerDelegate: AnyObject {
    func pipController(_ controller: PiPController, willStartPictureInPicture: Bool)
    func pipController(_ controller: PiPController, didStartPictureInPicture: Bool)
    func pipController(_ controller: PiPController, willStopPictureInPicture: Bool)
    func pipController(_ controller: PiPController, didStopPictureInPicture: Bool)
    #if os(iOS)
    func pipController(_ controller: PiPController, didChangeVisibility visible: Bool)
    #endif
    func pipController(_ controller: PiPController, restoreUserInterfaceForPictureInPictureStop completionHandler: @escaping (Bool) -> Void)
    func pipControllerPlay(_ controller: PiPController)
    func pipControllerPause(_ controller: PiPController)
    func pipController(_ controller: PiPController, skipByInterval interval: CMTime)
    func pipControllerIsPlaying(_ controller: PiPController) -> Bool
    func pipControllerDuration(_ controller: PiPController) -> Double
    func pipControllerCurrentPosition(_ controller: PiPController) -> Double
}

final class PiPController: NSObject {
    private static weak var automaticStartOwner: PiPController?

    private var pipController: AVPictureInPictureController?
    /// Kept until `close()` lets it go, and only ever attached again, never
    /// replaced: AVKit's association from the layer to its controller is cleared
    /// when any content source for that layer is deallocated.
    private var contentSource: AVPictureInPictureController.ContentSource?
    #if os(iOS)
    private var visibilityObservation: NSKeyValueObservation?
    #endif
    private weak var sampleBufferDisplayLayer: AVSampleBufferDisplayLayer?
    
    weak var delegate: PiPControllerDelegate?
    
    // The display layer's clock, see PiPClock
    private var timebase: CMTimebase?
    /// The range start (timebase seconds) last handed to AVKit, which may ask from any thread.
    private let rangeLock = NSLock()
    private var rangeStart: Double?

    /// From AVKit's "will stop" to its "did stop".
    private var isStopping = false
    /// Set by `close()`: the engine lets go at once, and still has to hear that the window closed.
    private var untilWindowCloses: PiPController?
    /// On the main queue, once this controller and AVKit's are gone.
    var onFreed: (() -> Void)?

    var isPictureInPictureActive: Bool {
        return pipController?.isPictureInPictureActive ?? false
    }
    
    init(
        sampleBufferDisplayLayer: AVSampleBufferDisplayLayer,
        delegate: PiPControllerDelegate
    ) {
        self.sampleBufferDisplayLayer = sampleBufferDisplayLayer
        self.delegate = delegate
        super.init()
        setupTimebase()
        setupPictureInPicture()
    }
    
    private func setupTimebase() {
        // Runs at rate 1 for its whole life and is never written: vo_avfoundation stamps
        // frames against it, and the PiP time range maps mpv's position onto it.
        var newTimebase: CMTimebase?
        let status = CMTimebaseCreateWithSourceClock(
            allocator: kCFAllocatorDefault,
            sourceClock: CMClockGetHostTimeClock(),
            timebaseOut: &newTimebase
        )
        
        if status == noErr, let tb = newTimebase {
            timebase = tb
            CMTimebaseSetTime(tb, time: CMTime(seconds: PiPClock.initialTime, preferredTimescale: 1000))
            CMTimebaseSetRate(tb, rate: 1)
            
            // Set the control timebase on the display layer
            sampleBufferDisplayLayer?.controlTimebase = tb
        }
    }
    
    private func setupPictureInPicture() {
        guard AVPictureInPictureController.isPictureInPictureSupported() else {
            Logger.shared.log(
                "PiP: setup skipped — AVPictureInPictureController.isPictureInPictureSupported() == false",
                type: "Warn")
            return
        }
        guard let displayLayer = sampleBufferDisplayLayer else {
            Logger.shared.log("PiP: setup skipped — no sample buffer display layer", type: "Warn")
            return
        }

        let contentSource = AVPictureInPictureController.ContentSource(
            sampleBufferDisplayLayer: displayLayer,
            playbackDelegate: self
        )
        self.contentSource = contentSource
        
        pipController = AVPictureInPictureController(contentSource: contentSource)
        pipController?.delegate = self
        pipController?.requiresLinearPlayback = false
        #if os(iOS)
        // Visibility can return without a protected-data notification.
        visibilityObservation = pipController?.observe(\.isPictureInPictureActive, options: [.old, .new]) {
            [weak self] _, change in
            guard let visible = change.newValue, visible != change.oldValue else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.isPictureInPictureActive == visible else { return }
                self.delegate?.pipController(self, didChangeVisibility: visible)
            }
        }
        #endif
        Logger.shared.log(
            "PiP: controller created (possible=\(pipController?.isPictureInPicturePossible ?? false))",
            type: "Info")
    }

    /// Detached, picture in picture is impossible: no button start, and nothing
    /// published to the system for an automatic start. That is how AVKit itself
    /// rules it out while AVPlayer plays on a second screen, and the only switch
    /// that holds for a layer that fills its window: AVKit starts such a layer
    /// automatically whatever `canStartPictureInPictureAutomaticallyFromInline`
    /// says, and the system acts on the scene it last saw the layer in.
    func setContentAttached(_ attached: Bool) {
        #if !os(tvOS)
        guard let pipController, let contentSource else { return }
        let target = attached ? contentSource : nil
        guard pipController.contentSource !== target else { return }
        pipController.contentSource = target
        Logger.shared.log(
            "PiP: content source \(attached ? "attached" : "detached") "
                + "(possible=\(pipController.isPictureInPicturePossible))",
            type: "Info")
        #endif
    }

    /// Enable/disable auto-PiP ("swipe up while playing").
    ///
    /// AVKit permits one inline auto-start owner. Transfer that eligibility
    /// explicitly so an outgoing player cannot block the visible one.
    func setAutoStartEnabled(_ enabled: Bool) {
        #if !os(tvOS)
        guard let pipController else { return }
        if enabled {
            if Self.automaticStartOwner !== self {
                Self.automaticStartOwner?.pipController?.canStartPictureInPictureAutomaticallyFromInline = false
                Self.automaticStartOwner = self
            }
        } else if Self.automaticStartOwner === self {
            Self.automaticStartOwner = nil
        }
        pipController.canStartPictureInPictureAutomaticallyFromInline = enabled
        #endif
    }

    /// Whether AVKit was asked to start: a refusal here hears nothing back from it.
    func startPictureInPicture() -> Bool {
        guard let pipController = pipController else {
            Logger.shared.log("PiP: start refused — controller was never created", type: "Error")
            return false
        }
        Logger.shared.log(
            "PiP: start requested — supported=\(AVPictureInPictureController.isPictureInPictureSupported()) "
                + "possible=\(pipController.isPictureInPicturePossible) "
                + "active=\(pipController.isPictureInPictureActive) "
                + "layerReady=\(sampleBufferDisplayLayer?.isReadyForMoreMediaData ?? false) "
                + "hasTimebase=\(sampleBufferDisplayLayer?.controlTimebase != nil)",
            type: "Info")
        // The silent one: AVKit only lets PiP begin once it considers the
        // source eligible, and there is no callback for "never became
        // possible" — so log the refusal rather than returning into the void.
        guard pipController.isPictureInPicturePossible else {
            Logger.shared.log(
                "PiP: start aborted — isPictureInPicturePossible == false", type: "Error")
            return false
        }

        pipController.startPictureInPicture()
        return true
    }
    /// A live stream has nowhere to skip to: the window drops its skip
    /// buttons. Its time range follows from the duration the delegate gives.
    func setLive(_ live: Bool) {
        pipController?.requiresLinearPlayback = live
        updatePlaybackState()
    }

    func stopPictureInPicture() {
        pipController?.stopPictureInPicture()
    }

    /// The last call on this controller: closes the window, then lets go of AVKit's controller.
    ///
    /// AVKit ignores a stop it cannot animate, without a word: with the app in the background, a remote Stop left
    /// the window up, black. Taking the content away closes it there too. It also breaks a cycle: AVKit holds this
    /// object as the content's playback delegate, and never freed either of them.
    func close() {
        if isPictureInPictureActive, !isStopping { pipController?.stopPictureInPicture() }
        // An accepted stop has announced itself by now, and its animation still needs the content.
        if !isStopping { releaseContent() }
        // So has a window closed by losing its content, even one still opening.
        if isStopping { untilWindowCloses = self }
    }

    /// Both references go: the content retains this object, so either one left keeps the cycle.
    private func releaseContent() {
        pipController?.contentSource = nil
        contentSource = nil
    }

    private func windowClosed() {
        guard untilWindowCloses != nil else { return }
        releaseContent()
        untilWindowCloses = nil
    }
    
    /// `force` also invalidates before PiP is active (will start).
    func updatePlaybackState(force: Bool = false) {
        // Only invalidate when PiP is active to avoid "no context menu visible" warnings
        guard force || isPictureInPictureActive else { return }
        
        if Thread.isMainThread {
            pipController?.invalidatePlaybackState()
        } else {
            DispatchQueue.main.async { [weak self] in
                self?.pipController?.invalidatePlaybackState()
            }
        }
    }
    
    /// Main thread, on a progress tick: while PiP plays, the range is sent again once the
    /// window's progress is more than `PiPClock.driftThreshold` from mpv's position. Ticks come
    /// about once a second, so off speed 1 it may stray a further |speed - 1| s in between:
    /// accepted, as sending more often would only move a thin progress bar. A paused window
    /// holds the time it last computed, so nothing is sent then.
    func checkRangeDrift(position: Double, playing: Bool) {
        guard playing, isPictureInPictureActive, let tb = timebase else { return }
        rangeLock.lock()
        let start = rangeStart
        rangeLock.unlock()
        guard let start else { return }
        let now = CMTimeGetSeconds(CMTimebaseGetTime(tb))
        if PiPClock.needsNewRange(now: now, rangeStart: start, position: position) {
            updatePlaybackState()
        }
    }
    
    deinit {
        // The next controller may have put its own on the same layer already.
        if let layer = sampleBufferDisplayLayer, layer.controlTimebase === timebase {
            layer.controlTimebase = nil
        }
        timebase = nil
        pipController?.delegate = nil
        pipController = nil
        if let onFreed { DispatchQueue.main.async(execute: onFreed) }
    }
}

/// The controller an engine closed to load again, until its window is gone. The layer keeps an unretained pointer into
/// it: a controller made for that layer meanwhile crashes AVKit when it starts, so the next one waits. Main thread.
final class ClosingPictureInPicture {
    private weak var controller: PiPController?
    /// A start the viewer asked for meanwhile: nothing else remembers it once the next controller may be made.
    private(set) var isStartWaiting = false

    /// `onFreed` hears whether a start waited, once.
    func close(_ controller: PiPController, onFreed: @escaping (_ startWaited: Bool) -> Void) {
        self.controller = controller
        controller.onFreed = { [weak self] in
            guard let self else { return }
            let startWaited = isStartWaiting
            forgetStart()
            onFreed(startWaited)
        }
        controller.close()
    }

    func allowsNextController(manualStart: Bool) -> Bool {
        if controller == nil { return true }
        if manualStart { isStartWaiting = true }
        return false
    }

    /// The start is made, or no longer wanted: a stop, a destroy, another film.
    func forgetStart() {
        isStartWaiting = false
    }
}

// MARK: - AVPictureInPictureControllerDelegate

extension PiPController: AVPictureInPictureControllerDelegate {
    func pictureInPictureControllerWillStartPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
        isStopping = false
        delegate?.pipController(self, willStartPictureInPicture: true)
    }
    
    func pictureInPictureControllerDidStartPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
        delegate?.pipController(self, didStartPictureInPicture: true)
    }
    
    func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController, failedToStartPictureInPictureWithError error: Error) {
        Logger.shared.log("PiP: failed to start — \(error.localizedDescription)", type: "Error")
        delegate?.pipController(self, didStartPictureInPicture: false)
        // A start that fails after its "will stop" may get no "did stop".
        isStopping = false
        windowClosed()
    }
    
    func pictureInPictureControllerWillStopPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
        isStopping = true
        delegate?.pipController(self, willStopPictureInPicture: true)
    }
    
    func pictureInPictureControllerDidStopPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
        isStopping = false
        delegate?.pipController(self, didStopPictureInPicture: true)
        windowClosed()
    }
    
    func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController, restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void) {
        delegate?.pipController(self, restoreUserInterfaceForPictureInPictureStop: completionHandler)
    }
}

// MARK: - AVPictureInPictureSampleBufferPlaybackDelegate

extension PiPController: AVPictureInPictureSampleBufferPlaybackDelegate {
    
    func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController, setPlaying playing: Bool) {
        if playing {
            delegate?.pipControllerPlay(self)
        } else {
            delegate?.pipControllerPause(self)
        }
    }
    
    func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController, didTransitionToRenderSize newRenderSize: CMVideoDimensions) {
    }
    
    func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController, skipByInterval skipInterval: CMTime, completion completionHandler: @escaping () -> Void) {
        delegate?.pipController(self, skipByInterval: skipInterval)
        completionHandler()
    }
    
    var isPlaying: Bool {
        return delegate?.pipControllerIsPlaying(self) ?? false
    }
    
    /// The range starts where mpv's position 0 sits on the timebase, so the window's
    /// progress (timebase now - start) is mpv's position. The system may ask from any thread.
    var timeRangeForPlayback: CMTimeRange {
        let duration = delegate?.pipControllerDuration(self) ?? 0
        let position = delegate?.pipControllerCurrentPosition(self) ?? 0
        let now = timebase.map { CMTimeGetSeconds(CMTimebaseGetTime($0)) } ?? PiPClock.initialTime
        let start = PiPClock.rangeStart(now: now, position: position)
        rangeLock.lock()
        rangeStart = start
        rangeLock.unlock()
        let cmStart = CMTime(seconds: start, preferredTimescale: 1000)
        if duration > 0 {
            return CMTimeRange(start: cmStart, duration: CMTime(seconds: duration, preferredTimescale: 1000))
        }
        return CMTimeRange(start: cmStart, duration: .positiveInfinity)
    }
    
    func pictureInPictureControllerTimeRangeForPlayback(_ pictureInPictureController: AVPictureInPictureController) -> CMTimeRange {
        return timeRangeForPlayback
    }
    
    func pictureInPictureControllerIsPlaybackPaused(_ pictureInPictureController: AVPictureInPictureController) -> Bool {
        return !isPlaying
    }
    
    func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController, setPlaying playing: Bool, completion: @escaping () -> Void) {
        if playing {
            delegate?.pipControllerPlay(self)
        } else {
            delegate?.pipControllerPause(self)
        }
        completion()
    }
}

extension PiPController: PictureInPictureContentAttaching {}
