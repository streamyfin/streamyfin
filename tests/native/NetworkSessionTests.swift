import Foundation
import Network

/// Requests made from JavaScript and trickplay sheets stay off the disk cache, which is left to the other native image
/// loaders.
/// Runs against a local server, because which responses are stored is URLSession's decision, not the app's.
@main
enum NetworkSessionTests {
	static func check(_ passed: Bool, _ label: String) { precondition(passed, label) }

	static func main() async throws {
		let directory = URL(fileURLWithPath: CommandLine.arguments[1])
		let server = try await LocalServer.start()

		// Process-wide, as in the app: a default session picks this cache up by itself.
		URLCache.shared = URLCache(memoryCapacity: 512_000, diskCapacity: 20_000_000, directory: directory)

		let configuration = NetworkSessionConfiguration.make()
		let session = URLSession(configuration: configuration)
		try await send(session, server.url("/form"), body: "from-the-app")
		check(
			try await !appears("from-the-app", in: directory, within: 2),
			"a request made with the app's configuration stays off the disk"
		)

		_ = try await session.data(from: server.url("/cacheable"))
		_ = try await session.data(from: server.url("/cacheable"))
		check(server.count(of: "/cacheable") == 1, "a cacheable answer is still reused within a run")

		// The player keeps the decoded sheets itself.
		let sheets = URLSession(configuration: TrickplaySession.configuration(headers: nil))
		_ = try await sheets.data(from: server.url("/cacheable?name=from-a-sheet"))
		check(try await !appears("from-a-sheet", in: directory, within: 2), "a trickplay sheet stays off the disk")

		// What React Native and expo/fetch set on the configuration this one replaces.
		check(configuration.httpCookieStorage === HTTPCookieStorage.shared, "cookies are shared with the web views")
		check(configuration.httpShouldSetCookies, "stored cookies are sent")
		check(configuration.httpCookieAcceptPolicy == .always, "every cookie is accepted")

		// The control of the first check, and what the reset starts from.
		try await send(URLSession(configuration: .default), server.url("/form"), body: "from-before")
		check(try await appears("from-before", in: directory, within: 10), "a default session writes to the disk cache")

		let suite = "network-session-tests-\(ProcessInfo.processInfo.processIdentifier)"
		let defaults = UserDefaults(suiteName: suite)!
		defer { defaults.removePersistentDomain(forName: suite) }

		// A version that reset the cache under this first key went on writing trickplay sheets to it.
		defaults.set(true, forKey: "networkSession.responseCacheReset")

		// The files go a moment after the call returns, so an app closed right away has to start over.
		ResponseCacheReset.runOnce(cache: .shared, defaults: defaults, settleTime: 1)
		check(!defaults.bool(forKey: ResponseCacheReset.doneKey), "the reset is not recorded before it settles")
		check(try await disappears("from-before", in: directory, within: 10), "the reset empties the disk cache")
		check(
			try await waitUntil(10) { defaults.bool(forKey: ResponseCacheReset.doneKey) },
			"the reset is recorded once it has settled"
		)

		try await send(URLSession(configuration: .default), server.url("/form"), body: "from-after")
		check(try await appears("from-after", in: directory, within: 10), "the disk cache still works after the reset")
		ResponseCacheReset.runOnce(cache: .shared, defaults: defaults)
		check(try await !disappears("from-after", in: directory, within: 2), "the reset runs once")

		print("network session: ok")
	}

	static func send(_ session: URLSession, _ url: URL, body: String) async throws {
		var request = URLRequest(url: url)
		request.httpMethod = "POST"
		request.httpBody = Data(body.utf8)
		_ = try await session.data(for: request)
	}

	/// URLSession writes its cache a moment after the response, so both answers are waited for.
	static func appears(_ text: String, in directory: URL, within seconds: Double) async throws -> Bool {
		try await waitUntil(seconds) { contains(text, in: directory) }
	}

	static func disappears(_ text: String, in directory: URL, within seconds: Double) async throws -> Bool {
		try await waitUntil(seconds) { !contains(text, in: directory) }
	}

	static func waitUntil(_ seconds: Double, _ condition: () -> Bool) async throws -> Bool {
		let deadline = Date().addingTimeInterval(seconds)
		while Date() < deadline {
			if condition() { return true }
			try await Task.sleep(nanoseconds: 50_000_000)
		}
		return condition()
	}

	static func contains(_ text: String, in directory: URL) -> Bool {
		let files = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil)
		while let file = files?.nextObject() as? URL {
			if let data = try? Data(contentsOf: file), data.range(of: Data(text.utf8)) != nil { return true }
		}
		return false
	}
}

/// Answers every request with a 200, `/cacheable` (query included or not) with a year of freshness, and counts them by path.
final class LocalServer: @unchecked Sendable {
	private let listener: NWListener
	private let queue = DispatchQueue(label: "local-server")
	private var counts: [String: Int] = [:]

	private init(_ listener: NWListener) { self.listener = listener }

	static func start() async throws -> LocalServer {
		let parameters = NWParameters.tcp
		parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
		let server = LocalServer(try NWListener(using: parameters))
		server.listener.newConnectionHandler = { server.serve($0) }
		try await withCheckedThrowingContinuation { (ready: CheckedContinuation<Void, Error>) in
			server.listener.stateUpdateHandler = { state in
				switch state {
				case .ready:
					server.listener.stateUpdateHandler = nil
					ready.resume()
				case .failed(let error):
					server.listener.stateUpdateHandler = nil
					ready.resume(throwing: error)
				default: break
				}
			}
			server.listener.start(queue: server.queue)
		}
		return server
	}

	func url(_ path: String) -> URL { URL(string: "http://127.0.0.1:\(listener.port!.rawValue)\(path)")! }

	func count(of path: String) -> Int { queue.sync { counts[path] ?? 0 } }

	private func serve(_ connection: NWConnection) {
		connection.start(queue: queue)
		receive(connection, Data())
	}

	private func receive(_ connection: NWConnection, _ received: Data) {
		connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, finished, _ in
			let request = received + (data ?? Data())
			guard self.isComplete(request) else {
				if finished { connection.cancel() } else { self.receive(connection, request) }
				return
			}
			let path = String(decoding: request, as: UTF8.self).split(separator: " ").dropFirst().first.map(String.init) ?? ""
			self.counts[path, default: 0] += 1
			let freshness = path.hasPrefix("/cacheable") ? "Cache-Control: max-age=31536000\r\n" : ""
			let answer = "HTTP/1.1 200 OK\r\n\(freshness)Content-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
			connection.send(content: Data(answer.utf8), completion: .contentProcessed { _ in connection.cancel() })
		}
	}

	private func isComplete(_ request: Data) -> Bool {
		guard let end = request.range(of: Data("\r\n\r\n".utf8)) else { return false }
		let headers = String(decoding: request[..<end.lowerBound], as: UTF8.self).lowercased()
		let length = headers.components(separatedBy: "\r\n")
			.first { $0.hasPrefix("content-length:") }
			.flatMap { Int($0.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) } ?? 0
		return request.count - end.upperBound >= length
	}
}
