import CryptoKit
import Foundation
#if canImport(NetworkSession)
import NetworkSession
#endif

/// The player's images, the server's kept in `dir`: an artwork seen online is still there when the app starts again with
/// no network. The system's cache would not do: the server gives an image no duration unless its address names its
/// version, which a book's cover does not, so that cache asks for it again each time. `maxBytes` of files at most, the
/// ones seen longest ago going first. Twins: RemoteImageLoader and RemoteImageDiskCache in Kotlin.
struct RemoteImageLoader {
	static let shared = RemoteImageLoader(
		dir: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("player-images"),
		// Some hundreds of artworks at the size the player asks for.
		maxBytes: 50 * 1024 * 1024
	)

	/// Without the system's cache, which writes the address and the headers down as they are.
	private static let session: URLSession = {
		let configuration = URLSessionConfiguration.default
		configuration.urlCache = nil
		return URLSession(configuration: configuration)
	}()

	let dir: URL
	let maxBytes: Int

	/// Kept only once it proved to be an image, and only from a plain 200. A download is on the phone already.
	func load<Image>(_ url: URL, headers: [String: String]?, decode: (Data) -> Image?) async -> Image? {
		if let image = read(url).flatMap(decode) { return image }
		var request = URLRequest(url: url)
		headers?.forEach { request.setValue($1, forHTTPHeaderField: $0) }
		guard let (data, response) = try? await Self.session.data(for: request, delegate: RedirectHeaderGuard.shared),
			  let image = decode(data) else { return nil }
		if (response as? HTTPURLResponse)?.statusCode == 200 { write(url, data) }
		return image
	}

	private func read(_ url: URL) -> Data? {
		let file = file(of: url)
		guard let data = try? Data(contentsOf: file) else { return nil }
		try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: file.path)
		return data
	}

	/// Whole or not at all: half an image still decodes, its bottom grey.
	private func write(_ url: URL, _ data: Data) {
		guard data.count <= maxBytes else { return }
		try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
		try? data.write(to: file(of: url), options: .atomic)
		trim()
	}

	private func trim() {
		let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
		let files = ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: Array(keys))) ?? [])
			.map { file -> (url: URL, seen: Date, size: Int) in
				let values = try? file.resourceValues(forKeys: keys)
				return (file, values?.contentModificationDate ?? .distantPast, values?.fileSize ?? 0)
			}
		var total = files.reduce(0) { $0 + $1.size }
		for file in files.sorted(by: { $0.seen < $1.seen }) where total > maxBytes {
			if (try? FileManager.default.removeItem(at: file.url)) != nil { total -= file.size }
		}
	}

	/// Named by the address's hash, since an address can carry a token.
	private func file(of url: URL) -> URL {
		dir.appendingPathComponent(SHA256.hash(data: Data(url.absoluteString.utf8)).map { String(format: "%02x", $0) }.joined())
	}
}
