import Foundation

@main
enum TransferFailureTests {
    static func error(_ domain: String, _ code: Int, _ userInfo: [String: Any] = [:]) -> NSError {
        NSError(domain: domain, code: code, userInfo: userInfo)
    }

    static func url(_ code: Int, _ userInfo: [String: Any] = [:]) -> NSError {
        error(NSURLErrorDomain, code, userInfo)
    }

    static func expect(
        _ error: NSError, answered: Bool, _ expected: TransferEnd, line: Int = #line
    ) {
        let actual = TransferEnd(error, answered: answered)
        precondition(actual == expected, "line \(line): \(error) -> \(actual), expected \(expected)")
    }

    static func main() {
        // iOS stopped the transfer: swiped away (reason 0), background refresh off, no resources.
        for reason in 0...2 {
            expect(url(NSURLErrorCancelled, [NSURLErrorBackgroundTaskCancelledReasonKey: reason]),
                   answered: true, .interrupted)
        }
        // Whoever cancels here forgets the attempt first, so a bare cancellation is not ours either.
        expect(url(NSURLErrorCancelled), answered: true, .interrupted)
        expect(url(NSURLErrorBackgroundSessionWasDisconnected), answered: true, .interrupted)
        expect(url(NSURLErrorBackgroundSessionInUseByAnotherProcess), answered: false, .interrupted)

        // The same code before and after the server answered.
        for code in [NSURLErrorTimedOut, NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost,
                     NSURLErrorNetworkConnectionLost, NSURLErrorDNSLookupFailed,
                     NSURLErrorNotConnectedToInternet, NSURLErrorInternationalRoamingOff,
                     NSURLErrorCallIsActive, NSURLErrorDataNotAllowed,
                     NSURLErrorResourceUnavailable, NSURLErrorSecureConnectionFailed] {
            expect(url(code), answered: false, .failed(.unreachable))
            expect(url(code), answered: true, .failed(.cut))
        }
        for code in [EPIPE, ENETDOWN, ENETUNREACH, ECONNABORTED, ECONNRESET, ENOTCONN, ETIMEDOUT,
                     ECONNREFUSED, EHOSTDOWN, EHOSTUNREACH] {
            expect(error(NSPOSIXErrorDomain, Int(code)), answered: false, .failed(.unreachable))
            expect(error(NSPOSIXErrorDomain, Int(code)), answered: true, .failed(.cut))
        }
        // The server spoke and it made no sense: how Cloudflare's cut shows over HTTP/3.
        for code in [NSURLErrorBadServerResponse, NSURLErrorCannotParseResponse] {
            expect(url(code), answered: true, .failed(.cut))
            expect(url(code), answered: false, .failed(.cut))
        }

        // A full disk, however deep the system hides it.
        let full = error(NSPOSIXErrorDomain, Int(ENOSPC))
        expect(full, answered: true, .failed(.noSpace))
        expect(error(NSPOSIXErrorDomain, Int(EDQUOT)), answered: true, .failed(.noSpace))
        expect(error(NSCocoaErrorDomain, NSFileWriteOutOfSpaceError), answered: true, .failed(.noSpace))
        expect(url(NSURLErrorCannotWriteToFile, [NSUnderlyingErrorKey: full]),
               answered: true, .failed(.noSpace))
        let nested = error(NSCocoaErrorDomain, NSFileWriteUnknownError, [NSUnderlyingErrorKey: full])
        expect(url(NSURLErrorCannotCreateFile, [NSUnderlyingErrorKey: nested]),
               answered: false, .failed(.noSpace))
        // The same number in another domain says nothing about the disk.
        expect(error("Other", Int(ENOSPC)), answered: true, .failed(.other))

        // What another try would meet again.
        for code in [NSURLErrorServerCertificateUntrusted, NSURLErrorServerCertificateHasBadDate,
                     NSURLErrorClientCertificateRequired, NSURLErrorBadURL, NSURLErrorUnsupportedURL,
                     NSURLErrorAppTransportSecurityRequiresSecureConnection,
                     NSURLErrorHTTPTooManyRedirects, NSURLErrorCannotWriteToFile] {
            expect(url(code), answered: false, .failed(.other))
            expect(url(code), answered: true, .failed(.other))
        }

        // iOS lost its own transfer service, and says so with a bare "unknown". With a cause under
        // it, it is something else.
        expect(url(NSURLErrorUnknown), answered: false, .failed(.cut))
        expect(url(NSURLErrorUnknown), answered: true, .failed(.cut))
        let refused = error(NSPOSIXErrorDomain, Int(EACCES))
        expect(url(NSURLErrorUnknown, [NSUnderlyingErrorKey: refused]),
               answered: false, .failed(.other))
        expect(url(NSURLErrorUnknown, [NSUnderlyingErrorKey: full]),
               answered: false, .failed(.noSpace))

        // An answer that is not the file: an error, or a web page sent as a success.
        func refusal(_ status: Int, _ contentType: String?) -> TransferFailure? {
            TransferFailure(refusing: HTTPURLResponse(
                url: URL(string: "https://server/file")!, statusCode: status, httpVersion: nil,
                headerFields: contentType.map { ["Content-Type": $0] })!)
        }
        for page in ["text/html", "text/html; charset=utf-8", "Text/HTML;charset=UTF-8",
                     " text/html ", "application/xhtml+xml"] {
            precondition(refusal(200, page) == .http(200), page)
            precondition(refusal(206, page) == .http(206), page)
        }
        for file in ["video/x-matroska", "video/mp4", "application/octet-stream", "text/plain",
                     "text/html-sandboxed", "", nil] {
            precondition(refusal(200, file) == nil && refusal(206, file) == nil, file ?? "no type")
            precondition(refusal(404, file) == .http(404), file ?? "no type")
        }
        precondition(refusal(503, "text/html") == .http(503))

        // What JS reads, in the words of TransferFailure in providers/Downloads/engine/types.ts.
        let kinds: [(TransferFailure, String)] = [
            (.unreachable, "unreachable"), (.cut, "cut"), (.noSpace, "no_space"), (.other, "other"),
        ]
        for (failure, kind) in kinds {
            precondition(failure.payload["kind"] as? String == kind, "\(failure)")
            precondition(failure.payload["status"] == nil, "\(failure)")
        }
        precondition(TransferFailure.http(503).payload["kind"] as? String == "http")
        precondition(TransferFailure.http(503).payload["status"] as? Int == 503)

        // Kept on disk for an app that was not there to hear it.
        for failure in kinds.map(\.0) + [.http(404)] {
            let copy = try! JSONDecoder().decode(
                TransferFailure.self, from: JSONEncoder().encode(failure))
            precondition(copy == failure, "\(failure) -> \(copy)")
        }
        print("TransferFailure checks passed")
    }
}
