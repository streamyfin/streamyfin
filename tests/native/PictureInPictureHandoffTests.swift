@main
enum PictureInPictureHandoffTests {
    static func main() {
        typealias Handoff = PictureInPictureHandoff

        // The usual restore: did stop follows will stop by about 0.53 s.
        var handoff = Handoff(willStopAt: 10)
        precondition(handoff.phase(at: 10) == .waiting, "The placeholder stays while the window flies back")
        precondition(handoff.phase(at: 10.34) == .waiting, "The frame does not take the place before 0.35 s")
        precondition(handoff.phase(at: 10.35) == .frameShown, "The frame takes the place 0.35 s after will stop")
        precondition(handoff.phase(at: 10.52) == .frameShown, "The frame stays until did stop")
        handoff.didStop(at: 10.53)
        precondition(handoff.phase(at: 10.53) == .frameShown, "The layer stays aside at did stop")
        precondition(handoff.phase(at: 10.82) == .frameShown, "The layer stays aside while AVKit fades the video in")
        precondition(handoff.phase(at: 10.83) == .layerBack, "The layer returns 0.3 s after did stop")
        precondition(handoff.phase(at: 11.02) == .layerBack, "The frame stays under the returned layer")
        precondition(handoff.phase(at: 11.03) == .finished, "The frame goes 0.5 s after did stop")
        precondition(handoff.phase(at: 20) == .finished, "A finished handoff stays finished")

        // Did stop comes before the 0.35 s: the frame takes the place at did stop.
        handoff = Handoff(willStopAt: 0)
        handoff.didStop(at: 0.2)
        precondition(handoff.phase(at: 0.19) == .waiting, "Nothing shows before did stop")
        precondition(handoff.phase(at: 0.2) == .frameShown, "Did stop starts the frame at once")
        precondition(handoff.phase(at: 0.5) == .layerBack, "The layer returns 0.3 s after did stop")
        precondition(handoff.phase(at: 0.7) == .finished, "The frame goes 0.5 s after did stop")

        // Did stop never comes: the backstop removes the frame.
        handoff = Handoff(willStopAt: 100)
        precondition(handoff.phase(at: 104.34) == .frameShown, "The frame holds while did stop is awaited")
        precondition(handoff.phase(at: 105.35) == .finished, "The backstop ends a handoff that never got did stop")

        // A second did stop does not move the times.
        handoff = Handoff(willStopAt: 0)
        handoff.didStop(at: 0.5)
        handoff.didStop(at: 3)
        precondition(handoff.phase(at: 1.0) == .finished, "The first did stop counts")

        // Only the frame phase keeps the layer aside, so a host's layout cannot show it then.
        precondition(Handoff.Phase.frameShown.keepsLayerAside, "The layer stays aside while the frame is shown")
        precondition(!Handoff.Phase.waiting.keepsLayerAside, "The layer is AVKit's while waiting")
        precondition(!Handoff.Phase.layerBack.keepsLayerAside, "The layer shows again once back")
        precondition(!Handoff.Phase.finished.keepsLayerAside, "The layer shows when finished")

        print("PictureInPictureHandoffTests passed")
    }
}
