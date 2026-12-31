#if os(iOS) || os(tvOS)
import CoreML
import Metal
import SwiftUI
import UIKit

/// Who is on screen, while the controls are: a picture a second is looked at, its faces are compared with
/// the portraits of this title's cast, and nobody else can be named. Everything happens on the device, and
/// what is read from a face stays in memory until the player closes.
///
/// Its own object, not part of PlayerViewModel, so a new name redraws the strip and not the menus (see
/// PlaybackTimeModel). Main thread, but for `queue`.
final class OnScreenPeopleModel: ObservableObject {
	@Published private(set) var listed: [OnScreenPersonRecord] = []

	/// Set by the view model: the picture on screen, and where in the film it is.
	var frame: () -> CVPixelBuffer? = { nil }
	var position: () -> Double = { 0 }

	private var itemId: String?
	private var people: [OnScreenPersonRecord] = []
	private var headers: [String: String]?
	private var portraits = CastPortraits()
	private var tracker = OnScreenTracker()
	private var timer: Timer?
	private var portraitLoad: Task<Void, Never>?
	/// A load went through the whole cast, and there is someone to recognize or nobody left to ask for.
	private var hasPortraits = false
	private var isActive = false
	private var isBusy = false {
		didSet {
			guard !isBusy, isLookDue else { return }
			lookNow()
		}
	}
	/// The picture on screen is wanted as soon as the one under way is done, not at the next tick.
	private var isLookDue = false
	/// The last seconds under hidden controls, not looked at yet.
	private var recent: [(image: CGImage, position: Double)] = []
	private var lastFrame: CVPixelBuffer?
	/// What a look was started for: one that lands after a new item, or after the names were turned off, is dropped.
	private var generation = 0
	/// The same for a portrait, which a new item alone outdates.
	private var cast = 0
	private let queue = DispatchQueue(label: "streamyfin.on-screen-people", qos: .utility)
	private let reader = FrameReader()

	/// Core ML has the Neural Engine to itself from the A12 on, the chips of Metal's family 5 (iPhone XS and XR,
	/// the second Apple TV 4K). An older one would look for faces on the processor that also plays the film.
	static let isSupported: Bool = {
		#if targetEnvironment(simulator)
		// Core ML answers wrong there, every face alike (tvOS 27.2): each would get somebody's name.
		return false
		#else
		return MTLCreateSystemDefaultDevice()?.supportsFamily(.apple5) ?? false
		#endif
	}()

	/// The cast of what plays. The same title again (a new quality or track) keeps who was seen, and the same
	/// cast in another title, whose characters may differ, keeps the portraits.
	func setPeople(_ newPeople: [OnScreenPersonRecord], of newItemId: String?, headers: [String: String]?) {
		let newPeople = Self.isSupported ? newPeople : []
		self.headers = headers
		let isSameCast = newPeople.map(\.id) == people.map(\.id)
		let isSameItem = newItemId == itemId
		people = newPeople
		itemId = newItemId
		guard !isSameCast || !isSameItem else { return }
		generation += 1
		tracker.clear()
		lastFrame = nil
		recent = []
		listed = []
		guard !isSameCast else { return }
		cast += 1
		cancelPortraitLoad()
		portraits = CastPortraits()
		timer?.invalidate()
		timer = nil
		guard !people.isEmpty else { return }
		if isActive { loadPortraits() }
		// .common: a finger on the scrubber or a focus move must not hold it up.
		let timer = Timer(timeInterval: OnScreenConstants.interval, repeats: true) { [weak self] _ in self?.tick() }
		RunLoop.main.add(timer, forMode: .common)
		self.timer = timer
	}

	/// The viewer's choice, from the player's menu, kept on this device. Off, nothing is copied, looked at or loaded.
	private(set) var isEnabled = UserDefaults.standard.object(forKey: OnScreenPeopleModel.enabledKey) as? Bool ?? true
	private static let enabledKey = "player.onScreenPeople"

	func setEnabled(_ enabled: Bool) {
		guard enabled != isEnabled else { return }
		isEnabled = enabled
		UserDefaults.standard.set(enabled, forKey: Self.enabledKey)
		tracker.clear()
		recent = []
		listed = []
		// A look under way would list its people after all.
		generation += 1
		lastFrame = nil
		if !enabled { cancelPortraitLoad() }
		guard enabled, isActive else { return }
		loadPortraits()
		lookNow()
	}

	/// The controls came up, or went.
	func setControlsShown(_ shown: Bool) {
		guard shown != isActive else { return }
		isActive = shown
		guard shown else { return }
		loadPortraits()
		// It may have been copied a moment ago, under hidden controls, and not looked at.
		lastFrame = nil
		lookNow()
		lookAtRecent()
	}

	/// Whoever left the picture just before a pause is likely who it was made for. The first time in a title the
	/// portraits are still loading then, and the pictures wait for them.
	private func lookAtRecent() {
		guard isActive, hasPortraits else { return }
		let kept = recent
		recent = []
		for picture in kept { look(at: picture.position) { $0.faces(in: picture.image) } }
	}

	/// The very picture on screen, at once: on a pause, and as the controls come up.
	func lookNow() {
		// Under way already, when the controls came up with the pause.
		isLookDue = isBusy && frame() !== lastFrame
		guard isActive, !isBusy else { return }
		tick()
	}

	/// The player closes.
	func stop() {
		setControlsShown(false)
		setPeople([], of: nil, headers: nil)
	}

	private func tick() {
		// Once per picture: a paused film shows the same one. In the background the GPU is off limits.
		guard isEnabled, UIApplication.shared.applicationState == .active else { return }
		if isActive { refresh() }
		guard !isBusy, let frame = frame(), frame !== lastFrame else { return }
		let position = position()
		if !isActive {
			lastFrame = frame
			keep(frame, at: position)
		} else if !portraits.faces.isEmpty {
			lastFrame = frame
			isBusy = true
			look(at: position, done: { $0.isBusy = false }) { $0.faces(in: frame) }
		}
	}

	/// Under hidden controls no face is looked for: the last seconds are only kept, as copies, since the
	/// decoder needs its own pictures back.
	private func keep(_ frame: CVPixelBuffer, at position: Double) {
		let generation = generation
		isBusy = true
		queue.async { [reader, weak self] in
			let image = reader.picture(of: frame)
			DispatchQueue.main.async {
				guard let self else { return }
				self.isBusy = false
				// The controls came up meanwhile: that look is on its way, and this picture is a moment old.
				guard let image, self.generation == generation, !self.isActive else { return }
				self.recent = Array((self.recent + [(image, position)]).suffix(Int(OnScreenConstants.hold / OnScreenConstants.interval)))
			}
		}
	}

	private func look(
		at position: Double, done: @escaping (OnScreenPeopleModel) -> Void = { _ in },
		_ faces: @escaping (FrameReader) -> [FaceEmbedding]
	) {
		let portraits = portraits.faces
		let generation = generation
		queue.async { [reader, weak self] in
			let found = matchFaces(faces(reader), to: portraits)
			DispatchQueue.main.async {
				guard let self else { return }
				done(self)
				guard self.generation == generation else { return }
				self.tracker.saw(found, at: position, now: self.position())
				self.refresh()
			}
		}
	}

	private func refresh() {
		let ids = tracker.listed(at: position())
		let now = ids.compactMap { id in people.first { $0.id == id } }.prefix(OnScreenConstants.maxShown)
		if now.map(\.id) != listed.map(\.id) { listed = Array(now) }
	}

	/// Once per title, and again for what is missing: when the names were turned off meanwhile, and the next time
	/// the controls come up after a portrait could not be loaded or read. One that shows no face leaves its person
	/// unnamed.
	private func loadPortraits() {
		guard isEnabled, portraitLoad == nil, !people.isEmpty else { return }
		let missingIds = portraits.missing(of: people.map(\.id))
		let missing = people.filter { missingIds.contains($0.id) }
		let headers = headers, cast = cast
		portraitLoad = Task { [weak self, queue, reader] in
			await withTaskGroup(of: (id: String, image: CGImage)?.self) { group in
				for person in missing {
					guard let url = URL(string: person.imageUrl) else { continue }
					group.addTask {
						await RemoteImageLoader.shared.load(url, headers: headers) { UIImage(data: $0)?.cgImage }
							.map { (person.id, $0) }
					}
				}
				// One face at a time, so that a cancelled load leaves none waiting on the queue.
				for await case let (id, image)? in group {
					await Self.untilActive()
					guard !Task.isCancelled else { return }
					let read = await withCheckedContinuation { done in
						queue.async { done.resume(returning: Result { try reader.portrait(image) }) }
					}
					// Not looked at, as when the app went to the background meanwhile: still to be asked for.
					guard case let .success(face) = read else { continue }
					await MainActor.run { [weak self] in
						guard let self, self.cast == cast, !Task.isCancelled else { return }
						self.portraits.add(face, of: id)
						// The paused picture may hold them: look at it again.
						if face != nil { self.lastFrame = nil }
					}
				}
			}
			await MainActor.run { [weak self] in
				guard let self, self.cast == cast, !Task.isCancelled else { return }
				let isComplete = self.portraits.missing(of: self.people.map(\.id)).isEmpty
				self.hasPortraits = isComplete || !self.portraits.faces.isEmpty
				if !isComplete { self.portraitLoad = nil }
				self.lookAtRecent()
			}
		}
	}

	/// In the background the GPU is off limits, and a portrait that fails there would be missing for the whole title.
	@MainActor private static func untilActive() async {
		while UIApplication.shared.applicationState != .active, !Task.isCancelled {
			try? await Task.sleep(nanoseconds: 1_000_000_000)
		}
	}

	private func cancelPortraitLoad() {
		portraitLoad?.cancel()
		portraitLoad = nil
		hasPortraits = false
	}
}

/// From a picture to its faces, on the model's queue.
private final class FrameReader {
	private var painter: AnyObject?
	private var finder: AnyObject?
	/// The model cannot be loaded, which another try would not change.
	private var hasNoModel = false
	private var hasLoggedFailure = false

	func faces(in frame: CVPixelBuffer) -> [FaceEmbedding] {
		picture(of: frame).map(faces(in:)) ?? []
	}

	/// A copy: it stays when the decoder reuses the frame.
	func picture(of frame: CVPixelBuffer) -> CGImage? {
		guard #available(iOS 16.0, tvOS 16.0, *) else { return nil }
		let painter = (self.painter as? FramePainter) ?? FramePainter()
		self.painter = painter
		return painter.image(of: frame, maxWidth: OnScreenConstants.maxWidth)
	}

	/// Nil when it shows no face.
	func portrait(_ image: CGImage) throws -> FaceEmbedding? {
		try read(image).first
	}

	func faces(in image: CGImage) -> [FaceEmbedding] {
		(try? read(image)) ?? []
	}

	/// Throws for this picture only: without a model there is nobody to find, in any picture.
	private func read(_ image: CGImage) throws -> [FaceEmbedding] {
		guard !hasNoModel, #available(iOS 16.0, tvOS 16.0, *) else { return [] }
		if finder == nil {
			do {
				finder = try FaceFinder(modelURL: Self.modelURL())
			} catch {
				hasNoModel = true
				Logger.shared.log("Who is on screen is off: \(error)", type: "Warn")
				return []
			}
		}
		do {
			return try (finder as? FaceFinder)?.faces(in: image, minHeight: OnScreenConstants.minFaceHeight) ?? []
		} catch {
			// This picture only, as when the app goes to the background meanwhile. Said once.
			if !hasLoggedFailure { Logger.shared.log("Who is on screen skipped a picture: \(error)", type: "Warn") }
			hasLoggedFailure = true
			throw error
		}
	}

	private static func modelURL() throws -> URL {
		let own = Bundle(for: FrameReader.self)
		let bundle = own.url(forResource: "OnScreenModels", withExtension: "bundle").flatMap(Bundle.init(url:)) ?? own
		if let compiled = bundle.url(forResource: "SFace", withExtension: "mlmodelc") { return compiled }
		if let package = bundle.url(forResource: "SFace", withExtension: "mlpackage") {
			return try MLModel.compileModel(at: package)
		}
		throw CocoaError(.fileNoSuchFile)
	}
}
#endif
