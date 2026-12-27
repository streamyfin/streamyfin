import Foundation

// The relay plays nothing: it holds what JS publishes of the audio session, and turns each press into one action.
// Twin of RelayEngineTest.kt: the same cases, names and values.

final class RelayDelegate: PlayerEngineDelegate {
	var positions: [Double] = []
	var pauses: [Bool] = []
	var loadings: [Bool] = []
	var readyToSeek = 0
	var heard: Int { positions.count + pauses.count + loadings.count + readyToSeek }

	func engine(_ engine: TransportEngine, didLoad config: VideoLoadConfig) {}
	func engine(_ engine: TransportEngine, didUpdateProgress position: Double, duration: Double, cacheSeconds: Double) {
		positions.append(position)
	}
	func engine(_ engine: TransportEngine, didChangePause isPaused: Bool) { pauses.append(isPaused) }
	func engine(_ engine: TransportEngine, didChangeLoading isLoading: Bool) { loadings.append(isLoading) }
	func engine(_ engine: TransportEngine, didBecomeReadyToSeek ready: Bool) { if ready { readyToSeek += 1 } }
	func engine(_ engine: TransportEngine, didBecomeTracksReady ready: Bool) {}
	func engine(_ engine: TransportEngine, didChangePictureInPicture isActive: Bool) {}
	func engine(_ engine: TransportEngine, didFailWithError message: String) {}
	func engine(_ engine: TransportEngine, didDetectHDRMode mode: HDRMode, fps: Double) {}
	func engineDidReachEnd(_ engine: TransportEngine) {}
}

@main
enum RelayEngineTests {
	static var cases = 0

	final class Bench {
		var now = 0.0
		var actions: [RelayAction] = []
		let delegate = RelayDelegate()
		private(set) lazy var engine = RelayEngine(
			now: { [unowned self] in self.now }, send: { [unowned self] in self.actions.append($0) }
		)

		init() { engine.delegate = delegate }

		func publish(
			playing: Bool = true, loading: Bool = false, at position: Double = 10, of duration: Double = 240,
			rate: Double = 1, item: String? = "a"
		) {
			engine.publish(
				playing: playing, loading: loading, positionSec: position, durationSec: duration, rate: rate, itemId: item
			)
		}
	}

	static func check(_ ok: Bool, _ what: String) {
		cases += 1
		precondition(ok, what)
	}

	static func aPressSendsOneActionAndChangesNothing() {
		let bench = Bench()
		bench.publish(playing: false)
		let before = bench.delegate.heard
		bench.engine.play()
		check(
			bench.actions == [.play] && bench.engine.isPaused() && !bench.engine.intendedPlayState
				&& bench.delegate.heard == before,
			"aPressSendsOneActionAndChangesNothing: \(bench.actions)"
		)
		bench.publish(playing: true)
		check(
			!bench.engine.isPaused() && bench.engine.intendedPlayState && bench.delegate.pauses == [true, false],
			"aPressSendsOneActionAndChangesNothing: \(bench.delegate.pauses)"
		)
	}

	static func pauseWhilePlayingSendsPause() {
		let bench = Bench()
		bench.publish()
		bench.engine.pause()
		bench.engine.requestPlaying(false)
		bench.engine.requestPlaying(true)
		check(
			bench.actions == [.pause, .pause, .play] && !bench.engine.isPaused(),
			"pauseWhilePlayingSendsPause: \(bench.actions)"
		)
	}

	static func aSeekSendsItsTargetAndHoldsIt() {
		let bench = Bench()
		bench.publish()
		bench.engine.seekTo(position: 90, exact: false)
		check(
			bench.actions == [.seek(positionSec: 90)] && bench.engine.getCurrentPosition() == 90,
			"aSeekSendsItsTargetAndHoldsIt: \(bench.actions)"
		)
		bench.engine.publishPosition(positionSec: 11, durationSec: 240)
		check(
			bench.delegate.positions == [10] && bench.engine.getCurrentPosition() == 90,
			"aSeekSendsItsTargetAndHoldsIt: a position from before the seek, \(bench.delegate.positions)"
		)
		bench.engine.publishPosition(positionSec: 90.2, durationSec: 240)
		bench.engine.publishPosition(positionSec: 91, durationSec: 240)
		check(
			bench.delegate.positions == [10, 90.2, 91] && bench.engine.getCurrentPosition() == 91,
			"aSeekSendsItsTargetAndHoldsIt: the answer, \(bench.delegate.positions)"
		)
	}

	static func aHoldEndsAfterItsDelay() {
		let bench = Bench()
		bench.publish()
		bench.engine.seekTo(position: 90, exact: false)
		bench.now = PlayerConstants.relaySeekHoldMs + 1
		bench.engine.publishPosition(positionSec: 12, durationSec: 240)
		check(
			bench.delegate.positions == [10, 12] && bench.engine.getCurrentPosition() == 12,
			"aHoldEndsAfterItsDelay: \(bench.delegate.positions)"
		)
	}

	static func aHoldEndsWhenTheItemChanges() {
		let bench = Bench()
		bench.publish()
		bench.engine.seekTo(position: 230, exact: false)
		bench.publish(at: 0, item: "b")
		check(
			bench.delegate.positions == [10, 0] && bench.engine.getCurrentPosition() == 0
				&& bench.engine.currentItemId == "b",
			"aHoldEndsWhenTheItemChanges: \(bench.delegate.positions)"
		)
	}

	static func aSeekIsClampedToTheItem() {
		let bench = Bench()
		bench.publish()
		bench.engine.seekTo(position: -5, exact: false)
		bench.engine.requestSeek(to: 999)
		bench.publish(of: 0, item: "b")
		bench.engine.seekTo(position: 999, exact: false)
		// Nothing can be said of a place that is no number.
		bench.engine.seekTo(position: .nan, exact: false)
		check(
			bench.actions == [.seek(positionSec: 0), .seek(positionSec: 240), .seek(positionSec: 999)],
			"aSeekIsClampedToTheItem: \(bench.actions)"
		)
	}

	static func aSkipAddsToThePublishedPosition() {
		let bench = Bench()
		bench.publish(at: 100)
		bench.engine.seekBy(offset: -15)
		// A second press before the session answers goes on from the first one's target.
		bench.engine.requestSeek(by: -15)
		check(
			bench.actions == [.seek(positionSec: 85), .seek(positionSec: 70)],
			"aSkipAddsToThePublishedPosition: \(bench.actions)"
		)
	}

	static func thePositionIsNeverInvented() {
		let bench = Bench()
		bench.publish()
		bench.now = 10000
		check(
			bench.engine.getCurrentPosition() == 10 && bench.delegate.positions == [10],
			"thePositionIsNeverInvented: \(bench.engine.getCurrentPosition())"
		)
	}

	static func aRateIsAskedNotApplied() {
		let bench = Bench()
		bench.publish()
		bench.engine.setSpeed(speed: 1.5)
		check(bench.actions == [.rate(1.5)] && bench.engine.getSpeed() == 1, "aRateIsAskedNotApplied: \(bench.actions)")
		bench.publish(rate: 1.5)
		check(bench.engine.getSpeed() == 1.5, "aRateIsAskedNotApplied: \(bench.engine.getSpeed())")
	}

	static func nextAndPreviousAreActions() {
		let bench = Bench()
		bench.publish()
		bench.engine.skipToNext()
		bench.engine.skipToPrevious()
		check(
			bench.actions == [.next, .previous] && bench.engine.currentItemId == "a",
			"nextAndPreviousAreActions: \(bench.actions)"
		)
	}

	static func loadingAndReadinessAreSaidOnce() {
		let bench = Bench()
		bench.publish(loading: true, at: 0, of: 0)
		bench.publish(loading: true, at: 0, of: 0)
		check(
			bench.delegate.loadings == [true] && bench.delegate.readyToSeek == 0,
			"loadingAndReadinessAreSaidOnce: \(bench.delegate.loadings)"
		)
		bench.publish()
		bench.publish(item: "b")
		check(
			bench.delegate.loadings == [true, false] && bench.delegate.readyToSeek == 1
				&& bench.delegate.pauses == [false],
			"loadingAndReadinessAreSaidOnce: ready \(bench.delegate.readyToSeek)"
		)
	}

	static func itReadsAsARemoteEngine() {
		let engine = Bench().engine
		let chrome = ChromeCapabilities.of(
			isRemote: isRemoteEngine(engine), pictureInPictureSupported: true, canChangeSpeed: engine.canChangeSpeed
		)
		check(
			isRemoteEngine(engine) && !engine.canChangeSpeed && engine.targetVolume == nil,
			"itReadsAsARemoteEngine"
		)
		check(
			!chrome.sleepTimer && !chrome.speed && !chrome.autoHide && !chrome.pausesWhileScrubbing
				&& chrome.technicalInfoFromJs,
			"itReadsAsARemoteEngine: \(chrome)"
		)
	}

	static func afterShutdownItSaysNothing() {
		let bench = Bench()
		bench.publish()
		let before = bench.delegate.heard
		bench.engine.shutdown()
		bench.engine.play()
		bench.engine.seekTo(position: 90, exact: false)
		bench.publish(playing: false, loading: true, at: 20)
		bench.engine.publishPosition(positionSec: 21, durationSec: 240)
		check(
			bench.actions.isEmpty && bench.delegate.heard == before,
			"afterShutdownItSaysNothing: \(bench.actions)"
		)
	}

	static func anActionReadsAsTheContractSaysIt() {
		let bodies: [(RelayAction, NSDictionary)] = [
			(.play, ["type": "play"]),
			(.pause, ["type": "pause"]),
			(.next, ["type": "next"]),
			(.previous, ["type": "previous"]),
			(.seek(positionSec: 90), ["type": "seek", "positionSec": 90.0]),
			(.rate(1.5), ["type": "rate", "rate": 1.5]),
		]
		for (action, body) in bodies {
			check(NSDictionary(dictionary: action.body) == body, "anActionReadsAsTheContractSaysIt: \(action.body)")
		}
	}

	static func main() {
		aPressSendsOneActionAndChangesNothing()
		pauseWhilePlayingSendsPause()
		aSeekSendsItsTargetAndHoldsIt()
		aHoldEndsAfterItsDelay()
		aHoldEndsWhenTheItemChanges()
		aSeekIsClampedToTheItem()
		aSkipAddsToThePublishedPosition()
		thePositionIsNeverInvented()
		aRateIsAskedNotApplied()
		nextAndPreviousAreActions()
		loadingAndReadinessAreSaidOnce()
		itReadsAsARemoteEngine()
		afterShutdownItSaysNothing()
		anActionReadsAsTheContractSaysIt()
		print("PASS: relay engine (\(cases) cases)")
	}
}
