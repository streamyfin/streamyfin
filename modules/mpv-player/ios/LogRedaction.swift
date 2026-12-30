import Foundation

/// The credentials a URL in a log line can carry, masked as the Android module and the JS side mask them
/// (`LogRedaction.kt`, `utils/redactCredentials.ts`). mpv writes the whole address of a stream it cannot open in its
/// error log, and a Jellyfin stream address carries the session's token in its query.
enum LogRedaction {
	// Whatever sits before an @ in the authority is userinfo, up to its last @. A / ? # ends the authority (RFC 3986),
	// and so does a double quote, which no URL holds and which closes the string in a JSON log line.
	private static let userinfo = try! NSRegularExpression(
		pattern: "([a-z][a-z0-9+.-]*://)[^\\s/?#\"]*@",
		options: [.caseInsensitive]
	)
	private static let credentialParameter = try! NSRegularExpression(
		pattern: "([?&](?:api_key|apikey|x-emby-token|access_token|token|userid|deviceid)=)[^&\\s\"']+",
		options: [.caseInsensitive]
	)

	static func redactCredentials(_ text: String) -> String {
		let withoutUserinfo = replace(userinfo, in: text, with: "$1[redacted]@")
		return replace(credentialParameter, in: withoutUserinfo, with: "$1[redacted]")
	}

	private static func replace(_ regex: NSRegularExpression, in text: String, with template: String) -> String {
		regex.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
	}
}
