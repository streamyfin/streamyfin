import Foundation

// The audio session's queues. A read of the route waits on the audio server just as a change does, so it
// must never hold back the changes playback waits for (waitForPendingChanges, ahead of mpv's loadfile and
// unpause).
@main
enum PlayerAudioSessionTests {
  static var failures: [String] = []
  static var cases = 0

  static func check(_ name: String, _ ok: Bool) {
    cases += 1
    if !ok { failures.append(name) }
  }

  static func main() {
    // A read the audio server holds: the changes playback waits for still go through.
    do {
      let held = DispatchSemaphore(value: 0)
      let reading = DispatchSemaphore(value: 0)
      PlayerAudioSession.shared.read({ () -> Int in
        reading.signal()
        held.wait()
        return 1
      }, completion: { _ in })
      reading.wait()
      let waited = DispatchSemaphore(value: 0)
      DispatchQueue.global().async {
        PlayerAudioSession.shared.waitForPendingChanges()
        waited.signal()
      }
      check("aHeldReadDoesNotHoldBackTheChanges", waited.wait(timeout: .now() + 1) == .success)
      held.signal()
    }

    // Music, then a video, then a book: each request runs in the order it was asked, so the last player
    // started is the one the session is set for. The completions come back on main, drained here.
    do {
      var order: [String] = []
      PlayerAudioSession.shared.activate(for: .music) { order.append("music") }
      PlayerAudioSession.shared.activate { order.append("video") }
      PlayerAudioSession.shared.activate(for: .spokenAudio) { order.append("spokenAudio") }
      PlayerAudioSession.shared.waitForPendingChanges()
      RunLoop.main.run(until: Date().addingTimeInterval(0.2))
      check("activationsForDifferentPurposesRunInTheOrderTheyWereAsked", order == ["music", "video", "spokenAudio"])
    }

    // The audio engine's stop can wait behind a TLS handshake while a video starts: carried out then, it cut
    // the video's sound. The same the other way, for a video closed after music took over.
    do {
      func givesUp(_ stopping: PlayerAudioSession.Purpose, after started: [PlayerAudioSession.Purpose]) -> Bool? {
        var answer: Bool?
        started.forEach { PlayerAudioSession.shared.activate(for: $0) }
        PlayerAudioSession.shared.tearDown(for: stopping) { answer = $0 }
        PlayerAudioSession.shared.waitForPendingChanges()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        return answer
      }
      check("aLateMusicStopLeavesTheVideoItsSession", givesUp(.music, after: [.music, .video]) == false)
      check("theVideoStillGivesItsSessionUp", givesUp(.video, after: []) == true)
      check("aLateVideoStopLeavesTheBookItsSession", givesUp(.video, after: [.video, .spokenAudio]) == false)
      check("musicAfterABookIsTheSamePlayer", givesUp(.music, after: [.spokenAudio]) == true)
      check("aStopWithNothingStartedStillTearsDown", givesUp(.music, after: []) == true)
    }

    if failures.isEmpty {
      print("PASS: player audio session (" + String(cases) + " cases)")
    } else {
      failures.forEach { print("FAIL: " + $0) }
      exit(1)
    }
  }
}
