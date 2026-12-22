import Foundation

// A load shows once it has lasted, never before, and goes at once when it ends. Twin of LoadingDelayTest.kt: the same
// cases, names and values.
@main
enum LoadingDelayTests {
	static var cases = 0

	static func check(_ ok: Bool, _ what: String) {
		cases += 1
		precondition(ok, what)
	}

	/// A clock the test moves by hand, with the delayed actions the model asked for.
	final class FakeClock {
		private var now = 0.0
		private var tasks: [(id: Int, due: Double, action: () -> Void)] = []
		private var nextId = 0
		var pending: Int { tasks.count }

		func schedule(_ delayMs: Double, _ action: @escaping () -> Void) -> () -> Void {
			nextId += 1
			let id = nextId
			tasks.append((id, now + delayMs, action))
			return { [weak self] in self?.tasks.removeAll { $0.id == id } }
		}

		func advance(_ ms: Double) {
			now += ms
			let due = tasks.filter { $0.due <= now }
			tasks.removeAll { task in due.contains { $0.id == task.id } }
			due.forEach { $0.action() }
		}
	}

	final class Harness {
		let clock = FakeClock()
		/// How often the delay ran out: the one change its owner has to draw by itself.
		var shown = 0
		lazy var delay = LoadingDelay(schedule: clock.schedule) { [unowned self] in shown += 1 }
	}

	static func aShortLoadNeverShows() {
		let h = Harness()
		h.delay.update(loading: true)
		h.clock.advance(370)
		check(!h.delay.shows, "aShortLoadNeverShows: at 370 ms")
		h.delay.update(loading: false)
		h.clock.advance(10_000)
		check(!h.delay.shows && h.shown == 0, "aShortLoadNeverShows: long after")
	}

	static func aLoadShowsFromHalfASecond() {
		let h = Harness()
		h.delay.update(loading: true)
		h.clock.advance(499)
		check(!h.delay.shows, "aLoadShowsFromHalfASecond: at 499 ms")
		h.clock.advance(1)
		check(h.delay.shows && h.shown == 1, "aLoadShowsFromHalfASecond: at 500 ms")
	}

	static func itsEndShowsAtOnce() {
		let h = Harness()
		h.delay.update(loading: true)
		h.clock.advance(1_200)
		h.delay.update(loading: false)
		check(!h.delay.shows, "itsEndShowsAtOnce")
	}

	static func aLoadThatComesBackStartsFromZero() {
		let h = Harness()
		h.delay.update(loading: true)
		h.clock.advance(400)
		h.delay.update(loading: false)
		h.delay.update(loading: true)
		h.clock.advance(499)
		check(!h.delay.shows, "aLoadThatComesBackStartsFromZero: 899 ms after the first")
		h.clock.advance(1)
		check(h.delay.shows && h.shown == 1, "aLoadThatComesBackStartsFromZero: at its own 500 ms")
	}

	// A config goes out each second while the sleep timer runs.
	static func theSameLoadSaidAgainGoesOnCounting() {
		let h = Harness()
		h.delay.update(loading: true)
		h.clock.advance(300)
		h.delay.update(loading: true)
		h.clock.advance(200)
		check(h.delay.shows, "theSameLoadSaidAgainGoesOnCounting: shown")
		h.delay.update(loading: true)
		check(h.delay.shows && h.clock.pending == 0, "theSameLoadSaidAgainGoesOnCounting: said once more")
	}

	static func aClosedScreenWaitsForNothing() {
		let h = Harness()
		h.delay.update(loading: true)
		h.delay.close()
		check(h.clock.pending == 0, "aClosedScreenWaitsForNothing")
	}

	static func main() {
		aShortLoadNeverShows()
		aLoadShowsFromHalfASecond()
		itsEndShowsAtOnce()
		aLoadThatComesBackStartsFromZero()
		theSameLoadSaidAgainGoesOnCounting()
		aClosedScreenWaitsForNothing()
		print("PASS: loading delay (\(cases) cases)")
	}
}
