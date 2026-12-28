import Foundation

/// Whether a load shows on the audio screen: once it has lasted audioLoadingDelayMs, until it ends. The next track
/// loads for a moment, and the bar greyed out for that moment blinked. What a load refuses (a seek), it refuses at once:
/// this is only what is drawn. Main thread only. Twin: LoadingDelay.kt.
final class LoadingDelay {
	/// Runs an action after a delay in milliseconds and hands back its cancel (mainQueueSchedule); the tests give a clock.
	typealias Schedule = (_ delayMs: Double, _ action: @escaping () -> Void) -> () -> Void

	private(set) var shows = false
	private let schedule: Schedule
	private let onShown: () -> Void
	private var loading = false
	private var cancel: (() -> Void)?

	/// `onShown` when the delay runs out: `shows` changes by itself then, and only then.
	init(schedule: @escaping Schedule, onShown: @escaping () -> Void) {
		self.schedule = schedule
		self.onShown = onShown
	}

	func update(loading: Bool) {
		guard loading != self.loading else { return }
		self.loading = loading
		cancel?()
		cancel = nil
		shows = false
		guard loading else { return }
		cancel = schedule(PlayerConstants.audioLoadingDelayMs) { [weak self] in
			guard let self else { return }
			self.cancel = nil
			self.shows = true
			self.onShown()
		}
	}

	/// The screen closes: nothing shows after it.
	func close() {
		cancel?()
		cancel = nil
	}
}
