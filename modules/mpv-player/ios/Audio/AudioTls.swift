import Foundation

/// The https check of the audio engine's mpv, as the video player does it (`MPVLayerRenderer`) and the Android audio
/// engine (`applyMpvTlsOptions`): on from the start, each load naming the CAs iOS trusts for its server, and a load
/// that failed on a cached CA file tried once more with a fresh one. `tls-ca-file` is global in mpv, so a next track
/// that needs another server's CAs is not queued behind the playing one: it loads when that one ends.
struct AudioTls {
	/// The https server whose CAs mpv has now; nil for none.
	private(set) var caServer: String?
	private(set) var anchors: [Data] = []
	private var usedCachedCaFile = false
	private var retried = false
	private var fileOpened = false

	/// Before mpv_initialize: with no CA file yet, an https stream opens only once a load names its server's CAs.
	@discardableResult
	static func configureAtCreate(_ setOption: (String, String) -> Int32, warn: (String) -> Void) -> Bool {
		MpvTlsOptions.apply(caFile: nil, setOption, warn: warn)
	}

	/// Before each loadfile that replaces what plays. `caFile` can block for a TLS handshake.
	mutating func prepare(
		url: String,
		caFile: (URL) -> MpvTlsOptions.CaFileResolution,
		isCurrent: () -> Bool,
		_ setOption: (String, String) -> Int32,
		warn: (String) -> Void
	) -> MpvTlsOptions.PrepareLoadOutcome {
		retried = false
		fileOpened = false
		usedCachedCaFile = false
		anchors = []
		guard let target = URL(string: url) else {
			caServer = nil
			return MpvTlsOptions.apply(caFile: nil, setOption, warn: warn) ? .proceed : .refused
		}
		let outcome = MpvTlsOptions.prepareLoad(
			of: target,
			caFile: { server in
				let resolution = caFile(server)
				usedCachedCaFile = resolution.fromCache
				anchors = resolution.anchors
				return resolution.path
			},
			isCurrent: isCurrent,
			setOption,
			warn: warn
		)
		caServer = outcome == .proceed ? MpvTlsOptions.serverKey(for: target) : nil
		return outcome
	}

	/// Whether `next` can play from the CA file set now: not https, or the same server. An address Foundation
	/// cannot read waits for its own load, as mpv may read it as another server.
	func canQueueBehind(next url: String) -> Bool {
		guard let target = URL(string: url) else { return false }
		guard let server = MpvTlsOptions.serverKey(for: target) else { return true }
		return server == caServer
	}

	/// The retry put fresh CAs in mpv: what a later failure compares with.
	mutating func refreshed(anchors: [Data]) {
		self.anchors = anchors
	}

	mutating func fileDidOpen() {
		fileOpened = true
	}

	/// A file queued behind the opened one starts, on the CA file of the load before it. It gets its own attempt with
	/// fresh CAs, as a load of its own would: that load reads the same anchors from the cache, and the server may have
	/// changed its certificate since they were fetched, hours ago in a long queue.
	mutating func queuedFileStarted() {
		usedCachedCaFile = true
		retried = false
		fileOpened = false
	}

	/// Once per load: true when its cached CA file may be stale (the server changed its certificate).
	mutating func shouldRetry(url: String) -> Bool {
		guard let target = URL(string: url),
		      MpvTlsOptions.shouldRetryAfterTlsFailure(
		      	url: target, usedCachedCaFile: usedCachedCaFile, alreadyRetried: retried, fileOpened: fileOpened
		      )
		else { return false }
		retried = true
		return true
	}
}
