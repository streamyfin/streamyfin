import Foundation

/// The URLSession configuration of the trickplay sheets.
enum TrickplaySession {
	static func configuration(headers: [String: String]?) -> URLSessionConfiguration {
		let configuration = URLSessionConfiguration.default
		// TrickplayProvider keeps the decoded sheets in memory: nothing to
		// store on disk.
		configuration.urlCache = nil
		// Previews are disposable: fail fast so a stalled fetch doesn't pin
		// the shared inflight task (and blank a whole sheet's worth of
		// thumbnails) for the 60s default timeout — the next scrub retries.
		configuration.timeoutIntervalForRequest = 10
		configuration.timeoutIntervalForResource = 20
		if let headers, !headers.isEmpty {
			configuration.httpAdditionalHeaders = headers
		}
		return configuration
	}
}
