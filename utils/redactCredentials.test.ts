import { redactCredentials } from "./redactCredentials";

describe("redactCredentials", () => {
  test("redacts the token in an external subtitle title from the native player", () => {
    // The line the iOS player logs for every external subtitle: mpv names the
    // track after the URL's last segment, query string included. The value
    // runs to the next space, so the comma after the token goes with it.
    expect(
      redactCredentials(
        "getSubtitleTracks: found sub track id=2, title=Stream.subrip?ApiKey=0123456789abcdef0123456789abcdef, lang=none, external=true",
      ),
    ).toBe(
      "getSubtitleTracks: found sub track id=2, title=Stream.subrip?ApiKey=[redacted] lang=none, external=true",
    );
  });

  test.each([
    "api_key",
    "ApiKey",
    "X-Emby-Token",
    "access_token",
    "token",
    "UserId",
    "DeviceId",
  ])("redacts %s and keeps the other parameters", (param) => {
    expect(
      redactCredentials(
        `/Videos/1/stream?static=true&${param}=secret123&MediaSourceId=abc`,
      ),
    ).toBe(
      `/Videos/1/stream?static=true&${param}=[redacted]&MediaSourceId=abc`,
    );
  });

  // The server address can carry a proxy's basic auth, and every URL built on
  // it with it.
  test.each([
    [
      "https://user:secret@proxy.example.com/Videos/1/stream?static=true",
      "https://[redacted]@proxy.example.com/Videos/1/stream?static=true",
    ],
    [
      "http://john@gmail.com:S3cret@iptv.example:8080/live/1.ts",
      "http://[redacted]@iptv.example:8080/live/1.ts",
    ],
    ["https://:secret@host.example/x", "https://[redacted]@host.example/x"],
    ["https://token@host.example/x", "https://[redacted]@host.example/x"],
  ])("redacts the userinfo of %s", (url, redacted) => {
    expect(redactCredentials(`load failed: ${url} (timeout)`)).toBe(
      `load failed: ${redacted} (timeout)`,
    );
  });

  // The secret of a Quick Connect request is what the sign-in is claimed with.
  test("redacts the Quick Connect secret", () => {
    expect(
      redactCredentials("GET /QuickConnect/Connect?Secret=abc123 failed"),
    ).toBe("GET /QuickConnect/Connect?Secret=[redacted] failed");
  });

  // A server address typed without a scheme: checkServer logs it as typed.
  test.each([
    ["user:password@host:8096", "[redacted]@host:8096"],
    ["user:p@ss@host", "[redacted]@host"],
    [":secret@host:8096", "[redacted]@host:8096"],
    ["john@gmail.com:pw@proxy.example:8096", "[redacted]@proxy.example:8096"],
  ])(
    "redacts the userinfo of the schemeless address %s",
    (address, redacted) => {
      expect(redactCredentials(`checking ${address} (timeout)`)).toBe(
        `checking ${redacted} (timeout)`,
      );
      expect(redactCredentials(address)).toBe(redacted);
    },
  );

  // A long token with no @ was searched again from each of its letters or
  // parentheses, so a server's answer could freeze the app while it was being
  // logged. These texts took seconds; one pass takes a few milliseconds.
  test.each([
    ["parentheses", "(:abc"],
    ["letters", "abcde"],
  ])("goes through a long run of %s once", (_name, piece) => {
    const text = piece.repeat(64_000);
    const start = performance.now();
    expect(redactCredentials(text)).toBe(text);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  test.each([
    ["(user:pw@host)", "([redacted]@host)"],
    ["(a:b(c:d@host", "([redacted]@host"],
    ["(:abc(:abc user:pw@host", "(:abc(:abc [redacted]@host"],
    ["'user:pw@host' user:p@w@host", "'[redacted]@host' [redacted]@host"],
  ])("redacts every userinfo of %s", (text, redacted) => {
    expect(redactCredentials(text)).toBe(redacted);
  });

  test("redacts a schemeless address inside a JSON string", () => {
    expect(redactCredentials('{"address":"user:pw@host:8096"}')).toBe(
      '{"address":"[redacted]@host:8096"}',
    );
    expect(
      redactCredentials(
        '{"address":"user:pw@host:8096","by":"bob@example.com"}',
      ),
    ).toBe('{"address":"[redacted]@host:8096","by":"bob@example.com"}');
    expect(
      redactCredentials('{"address":"john@gmail.com:pw@proxy.example:8096"}'),
    ).toBe('{"address":"[redacted]@proxy.example:8096"}');
  });

  // A userinfo with no colon and no scheme is an email, and a colon followed
  // by a space ends a sentence, a label or a clock time, not a user name.
  test.each([
    "name@example.com",
    "Error: x@y",
    "12:30 at x@y",
    "mail me: name@example.com",
    "http://host.example:8096/path",
    "host.example:8096",
    "GET /Items?next=a:b@c",
  ])("leaves %s alone", (text) => {
    expect(redactCredentials(text)).toBe(text);
  });

  test("leaves an @ outside a URL's authority alone", () => {
    const text =
      "mail user@example.com about https://host.example/path@1?q=a@b";

    expect(redactCredentials(text)).toBe(text);
  });

  // A quotation mark cannot sit in a URL: in a JSON log line it closes the
  // string, and the fields after it are not userinfo.
  test("stops the authority at a quotation mark", () => {
    const text =
      '{"url":"https://media.example","requestId":"bob@example.com"}';

    expect(redactCredentials(text)).toBe(text);
    expect(
      redactCredentials(
        '{"url":"https://user:secret@proxy.example.com/x","requestId":"r1"}',
      ),
    ).toBe('{"url":"https://[redacted]@proxy.example.com/x","requestId":"r1"}');
  });

  test("leaves text without credential parameters untouched", () => {
    const text =
      "/Videos/1/master.m3u8?MediaSourceId=abc&VideoCodec=av1,h264&SegmentContainer=mp4";

    expect(redactCredentials(text)).toBe(text);
  });
});
