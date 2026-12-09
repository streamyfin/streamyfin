import Foundation

@main
enum MpvLoadFailureTests {
    static func expect(_ actual: Bool, _ expected: Bool, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    static func main() {
        // A file mpv could not open (401, 404, server gone) ends in error once it started,
        // and the player kept its spinner with no error.
        expect(MpvLoadFailure.isFailure(endedWithError: true, activeGeneration: 1, latestGeneration: 1),
               true, "the latest load's file ended in error")
        // A newer load waits for its file: the error belongs to the file it replaces.
        expect(MpvLoadFailure.isFailure(endedWithError: true, activeGeneration: 1, latestGeneration: 2),
               false, "a replaced file ended in error")
        // Nothing loaded yet, or the player was torn down.
        expect(MpvLoadFailure.isFailure(endedWithError: true, activeGeneration: 0, latestGeneration: 0),
               false, "no load")
        // End of file, stop, quit and redirect are not failures.
        expect(MpvLoadFailure.isFailure(endedWithError: false, activeGeneration: 1, latestGeneration: 1),
               false, "an end that is not an error")

        print("MpvLoadFailureTests passed")
    }
}
