import Foundation
#if canImport(NetworkSession)
import NetworkSession
#endif

/// How the trickplay sheets are fetched.
enum TrickplaySession {
	static func configuration() -> URLSessionConfiguration {
		let configuration = URLSessionConfiguration.default
		// TrickplayProvider keeps the decoded sheets in memory: nothing to
		// store on disk.
		configuration.urlCache = nil
		// Previews are disposable: fail fast so a stalled fetch doesn't pin
		// the shared inflight task (and blank a whole sheet's worth of
		// thumbnails) for the 60s default timeout — the next scrub retries.
		configuration.timeoutIntervalForRequest = 10
		configuration.timeoutIntervalForResource = 20
		return configuration
	}

	/// The headers go on the request: a session's own are added again at each redirect, wherever it leads.
	static func data(_ url: URL, headers: [String: String]?, in session: URLSession) async throws -> Data {
		var request = URLRequest(url: url)
		headers?.forEach { request.setValue($1, forHTTPHeaderField: $0) }
		return try await session.data(for: request, delegate: RedirectHeaderGuard.shared).0
	}
}
