import Foundation
import ImageIO
import Network

/// An artwork seen online is still there once the app starts again with no network, and nothing secret of its request
/// is written down. Twins: RemoteImageLoaderTest.kt and RemoteImageDiskCacheTest.kt.
@main
enum RemoteImageLoaderTests {
	static func expect<T: Equatable>(_ actual: T, _ expected: T, _ label: String) {
		precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
	}

	static let root = FileManager.default.temporaryDirectory.appendingPathComponent("remote-image-\(UUID().uuidString)")
	static let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAADklEQVR4nGNwgAEGOAsALRQEgQjZfUEAAAAASUVORK5CYII=")!

	/// The width of a whole image, nil for anything else.
	static func width(_ data: Data) -> Int? {
		guard let source = CGImageSourceCreateWithData(data as CFData, nil),
			  CGImageSourceGetStatus(source) == .statusComplete else { return nil }
		return CGImageSourceCreateImageAtIndex(source, 0, nil)?.width
	}

	static func files(_ dir: URL) -> [URL] {
		(try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
	}

	/// A folder of its own, and the app started again on it at each call.
	static func folder(_ name: String, maxBytes: Int = 1_000_000) -> (dir: URL, started: () -> RemoteImageLoader) {
		let dir = root.appendingPathComponent(name)
		return (dir, { RemoteImageLoader(dir: dir, maxBytes: maxBytes) })
	}

	static func main() async throws {
		defer { try? FileManager.default.removeItem(at: root) }
		URLCache.shared = URLCache(memoryCapacity: 1_000_000, diskCapacity: 10_000_000, directory: root.appendingPathComponent("system"))
		try await anArtworkSeenOnlineShowsWithNoNetwork()
		try await nothingSecretIsWrittenDown()
		try await onlyAPlainImageIsKept()
		try await aDamagedFileIsAskedForAgain()
		try await aDownloadedImageIsNotCopied()
		try await theOldestGoPastTheBound()
		print("RemoteImageLoader: all checks passed")
	}

	static func anArtworkSeenOnlineShowsWithNoNetwork() async throws {
		let server = try await ImageServer()
		let (_, started) = folder("offline")
		server.answer(200, png)
		expect(await started().load(server.url, headers: nil, decode: width), 3, "seen online")
		server.stop()
		expect(await started().load(server.url, headers: nil, decode: width), 3, "still there with no network")
	}

	// An address can carry a token, and the headers are what opens the user's gateway.
	static func nothingSecretIsWrittenDown() async throws {
		let server = try await ImageServer()
		let (dir, started) = folder("secret")
		let url = URL(string: "\(server.url)?api_key=token-in-the-address")!
		let headers = ["X-Gateway": "secret-in-a-header"]
		server.answer(200, png)
		_ = await started().load(url, headers: headers, decode: width)
		expect(server.lastRequest.contains("X-Gateway: secret-in-a-header"), true, "the request carries the headers")
		let file = files(dir)[0]
		let written = file.lastPathComponent + String(decoding: try Data(contentsOf: file), as: UTF8.self)
		expect(written.contains("token-in") || written.contains("secret-in"), false, "the file gives neither away")
		// The system's cache writes the address and the headers down as they are.
		expect(URLCache.shared.cachedResponse(for: URLRequest(url: url)) == nil, true, "the system keeps no copy")
		server.stop()
	}

	static func onlyAPlainImageIsKept() async throws {
		let server = try await ImageServer()
		let (dir, started) = folder("refused")
		server.answer(403, png)
		_ = await started().load(server.url, headers: nil, decode: width)
		expect(files(dir), [], "a refusal is not kept")
		server.answer(200, Data("<html>sign in</html>".utf8))
		expect(await started().load(server.url, headers: nil, decode: width), nil, "a page is no image")
		expect(files(dir), [], "and is not kept")
		server.stop()
	}

	static func aDamagedFileIsAskedForAgain() async throws {
		let server = try await ImageServer()
		let (dir, started) = folder("damaged")
		server.answer(200, png)
		_ = await started().load(server.url, headers: nil, decode: width)
		try png.prefix(20).write(to: files(dir)[0])
		expect(await started().load(server.url, headers: nil, decode: width), 3, "asked for again")
		server.stop()
		expect(await started().load(server.url, headers: nil, decode: width), 3, "and kept whole")
	}

	// A download is on the phone already.
	static func aDownloadedImageIsNotCopied() async throws {
		let (dir, started) = folder("download")
		let file = root.appendingPathComponent("poster.png")
		try png.write(to: file)
		expect(await started().load(file, headers: nil, decode: width), 3, "a file of the phone")
		expect(files(dir), [], "is not copied")
	}

	static func theOldestGoPastTheBound() async throws {
		let server = try await ImageServer()
		let (dir, started) = folder("bound", maxBytes: 1_000)
		let any: (Data) -> Int? = { $0.count }
		func see(_ name: String, _ size: Int) async {
			server.answer(200, Data(repeating: 7, count: size))
			_ = await started().load(server.url.appendingPathComponent(name), headers: nil, decode: any)
		}
		/// The file just written, dated: the clock of a file system is too coarse for a test.
		func seeAt(_ seconds: TimeInterval, _ name: String, _ size: Int) async throws {
			let before = Set(files(dir).map(\.lastPathComponent))
			await see(name, size)
			let file = files(dir).first { !before.contains($0.lastPathComponent) }!
			try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: seconds)], ofItemAtPath: file.path)
		}
		try await seeAt(1, "a", 400)
		try await seeAt(2, "b", 400)
		// Read again, the first is the one seen last.
		_ = await started().load(server.url.appendingPathComponent("a"), headers: nil, decode: any)
		await see("c", 400)
		await see("large", 2_000)
		server.stop()
		func kept(_ name: String) async -> Bool {
			await started().load(server.url.appendingPathComponent(name), headers: nil, decode: any) != nil
		}
		expect(await kept("a"), true, "read again, it stays")
		expect(await kept("b"), false, "the oldest goes")
		expect(await kept("c"), true, "the newest stays")
		expect(await kept("large"), false, "larger than the bound, it is not kept")
	}
}

/// Answers each request with the last answer set, under the headers Jellyfin gives an image asked for by its item alone:
/// public with no duration, and older than any duration the system would guess from its date.
final class ImageServer: @unchecked Sendable {
	private let listener: NWListener
	private let queue = DispatchQueue(label: "image-server")
	private var response = Data()
	private var request = ""

	init() async throws {
		listener = try NWListener(using: .tcp, on: .any)
		listener.newConnectionHandler = { [weak self] connection in
			guard let self else { return }
			connection.start(queue: self.queue)
			connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, _, _ in
				self.request = String(decoding: data ?? Data(), as: UTF8.self)
				connection.send(content: self.response, completion: .contentProcessed { _ in connection.cancel() })
			}
		}
		await withCheckedContinuation { (ready: CheckedContinuation<Void, Never>) in
			listener.stateUpdateHandler = { if case .ready = $0 { ready.resume() } }
			listener.start(queue: queue)
		}
	}

	var url: URL { URL(string: "http://127.0.0.1:\(listener.port!.rawValue)/Items/1/Images/Primary")! }
	var lastRequest: String { queue.sync { request } }

	func answer(_ status: Int, _ body: Data) {
		let head = [
			"HTTP/1.1 \(status) Answer", "Content-Type: image/png", "Content-Length: \(body.count)", "Connection: close",
			"Cache-Control: public", "Age: 1493218", "Last-Modified: Sat, 05 Dec 2026 19:39:35 GMT",
			"Date: Wed, 23 Dec 2026 02:26:33 GMT",
		].joined(separator: "\r\n") + "\r\n\r\n"
		queue.sync { response = Data(head.utf8) + body }
	}

	func stop() {
		queue.sync { listener.cancel() }
	}
}
