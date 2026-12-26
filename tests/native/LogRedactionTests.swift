import Foundation

/// The mpv log lines the audio engine writes to the app's log file: a URL in them keeps its host and path, and loses
/// its userinfo and the values of the query parameters that hold a token or an id of the user or the device. The cases
/// are the Android module's (`LogRedactionTest.kt`), plus mpv's own line for a stream it cannot open.
@main
enum LogRedactionTests {
	static func expect(_ actual: String, _ expected: String, _ label: String) {
		precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
	}

	static func main() {
		let redact = LogRedaction.redactCredentials

		expect(
			redact("Failed to open https://media.example/Audio/a1/universal?UserId=u1&DeviceId=d1&ApiKey=SECRET&Container=flac."),
			"Failed to open https://media.example/Audio/a1/universal?UserId=[redacted]&DeviceId=[redacted]&ApiKey=[redacted]&Container=flac.",
			"mpv's line for a stream it cannot open keeps the address and loses the token and the ids"
		)
		expect(
			redact("https://x.example/a?api_key=v1&X-Emby-Token=v2&access_token=v3&TOKEN=v4&keep=1"),
			"https://x.example/a?api_key=[redacted]&X-Emby-Token=[redacted]&access_token=[redacted]&TOKEN=[redacted]&keep=1",
			"every name the JS side masks, in any case"
		)
		expect(redact("file:///var/mobile/Music/a1.flac"), "file:///var/mobile/Music/a1.flac", "a URL without credentials stays")
		expect(
			redact("https://user:secret@proxy.example.com/stream?token=s1"),
			"https://[redacted]@proxy.example.com/stream?token=[redacted]",
			"userinfo"
		)
		expect(
			redact("HTTPS://user:pa:ss@proxy.example.com/stream"),
			"HTTPS://[redacted]@proxy.example.com/stream",
			"a scheme in capitals and a password with a colon"
		)
		expect(
			redact("https://:secret@proxy.example.com/stream"),
			"https://[redacted]@proxy.example.com/stream",
			"an empty user before the password"
		)
		expect(
			redact("https://proxy.example.com:8096?token=ab@cd"),
			"https://proxy.example.com:8096?token=[redacted]",
			"an @ in the query is no userinfo, and the whole token goes"
		)
		expect(
			redact("https://proxy.example.com:8096#part@x"),
			"https://proxy.example.com:8096#part@x",
			"an @ in the fragment is no userinfo"
		)
		let json = "{\"url\":\"https://media.example\",\"requestId\":\"bob@example.com\"}"
		expect(redact(json), json, "a double quote ends the authority")
		print("PASS: log redaction (9 cases)")
	}
}
