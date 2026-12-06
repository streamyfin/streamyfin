import Foundation

/// The player log says whether mpv's `deinterlace=auto` is acting on the video.
/// mpv 0.41 switches it per frame, and on software-decoded video a switch
/// changes no video parameter, so no VIDEO_RECONFIG follows it: a stream that
/// alternates between interlaced and progressive logged its first state and
/// never the switches. The observed property fixes that, but it reads off from
/// the moment mpv builds the video chain, before the first frame: an
/// interlaced file would open with a false "off". These cases pin the lines
/// the renderer writes from the states the two sources report.
@main
enum DeinterlaceLogTests {
    static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
        precondition(condition, message())
    }

    static func main() {
        var log = DeinterlaceLog()
        expect(log.lineAtPropertyChange(active: false) == nil, "the property is not logged before the video is configured")
        expect(log.lineAtReconfig(active: true) == "Deinterlace on", "the first reconfiguration logs the file's state")
        expect(log.lineAtPropertyChange(active: true) == nil, "the property repeating that state is not logged twice")

        // A stream that alternates: each switch is a line, and no
        // reconfiguration comes with it.
        expect(log.lineAtPropertyChange(active: false) == "Deinterlace off", "a switch to progressive is logged")
        expect(log.lineAtPropertyChange(active: true) == "Deinterlace on", "a switch back to interlaced is logged")
        expect(log.lineAtReconfig(active: true) == nil, "a later reconfiguration in the same state is not logged")

        log.fileStarted()
        expect(log.lineAtPropertyChange(active: false) == nil, "a new file waits for its own reconfiguration")
        expect(log.lineAtReconfig(active: true) == "Deinterlace on", "a new file logs its first state even if it matches the last")

        var progressive = DeinterlaceLog()
        expect(progressive.lineAtReconfig(active: false) == "Deinterlace off", "a progressive file logs off once")
        print("DeinterlaceLog tests passed")
    }
}
