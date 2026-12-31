import { readFileSync } from "node:fs";
import path from "node:path";

// On iOS the headers of the libraries' requests are kept to their server by wrapping the method of their session's
// delegate (NetworkSessionAppDelegate.swift). An update that drops or renames it would leave them unguarded with no more
// than a line in the log, so it fails here.
const read = (file: string, encoding: BufferEncoding = "utf8") =>
  readFileSync(file, encoding);
const root = (name: string) =>
  path.dirname(require.resolve(`${name}/package.json`));

const appDelegate = read(
  path.join(__dirname, "ios/NetworkSessionAppDelegate.swift"),
);

describe("the library delegates the redirect guard wraps", () => {
  it("React Native's still handles redirects", () => {
    expect(appDelegate).toContain("RCTHTTPRequestHandler.self");
    const source = read(
      `${root("react-native")}/Libraries/Network/RCTHTTPRequestHandler.mm`,
    );
    expect(source).toContain("@implementation RCTHTTPRequestHandler");
    expect(source).toMatch(
      /URLSession:\(NSURLSession \*\)session\s+task:\(NSURLSessionTask \*\)task\s+willPerformHTTPRedirection:/,
    );
  });

  it("expo/fetch's still handles redirects, and is the one its session has", () => {
    expect(appDelegate).toContain("URLSessionSessionDelegateProxy.self");
    const source = read(
      `${root("expo-modules-core")}/ios/DevTools/URLSessionSessionDelegateProxy.swift`,
    );
    expect(source).toContain(
      "public final class URLSessionSessionDelegateProxy: NSObject, URLSessionDataDelegate",
    );
    expect(source).toContain("willPerformHTTPRedirection");
    expect(
      read(`${root("expo")}/ios/Expo/Fetch/ExpoFetchModule.swift`),
    ).toMatch(/urlSessionDelegate[^\n]*URLSessionSessionDelegateProxy/);
  });

  it.each(["debug", "release"])(
    "expo-image's downloader still handles redirects (%s)",
    (flavor) => {
      expect(appDelegate).toContain(
        'NSClassFromString("SDWebImageDownloader")',
      );
      // Shipped compiled: the name of the method is in the binary.
      const binary = read(
        `${root("expo-image")}/prebuilds/spm-deps/SDWebImage/${flavor}/SDWebImage.xcframework/ios-arm64/SDWebImage.framework/SDWebImage`,
        "latin1",
      );
      expect(
        binary.includes(
          "-[SDWebImageDownloader URLSession:task:willPerformHTTPRedirection:newRequest:completionHandler:]",
        ),
      ).toBe(true);
    },
  );
});
