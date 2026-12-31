import Foundation

/// Why a transfer stopped, in the words of `TransferFailure` (providers/Downloads/engine/types.ts).
///
/// The other kinds JS knows never come from here: the system starts over by itself when the file
/// changed on the server, and only the content tells that a conversion is incomplete.
enum TransferFailure: Equatable, Codable {
  case unreachable
  case cut
  case http(Int)
  case noSpace
  case other

  /// The answer is not the file, though the session reports its body as a download: an error, or a
  /// web page sent as a success (a proxy's sign-in, the portal of a hotel's Wi-Fi).
  init?(refusing response: HTTPURLResponse) {
    // The header, not `mimeType`, which iOS can guess from the content.
    let type = response.value(forHTTPHeaderField: "Content-Type")?
      .prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces).lowercased()
    let isFile = (200...299).contains(response.statusCode) && !Self.webPages.contains(type ?? "")
    if isFile { return nil }
    self = .http(response.statusCode)
  }

  private static let webPages: Set<String> = ["text/html", "application/xhtml+xml"]

  var payload: [String: Any] {
    switch self {
    case .unreachable: return ["kind": "unreachable"]
    case .cut: return ["kind": "cut"]
    case .http(let status): return ["kind": "http", "status": status]
    case .noSpace: return ["kind": "no_space"]
    case .other: return ["kind": "other"]
    }
  }
}

/// How a transfer that is still wanted ended without its file.
enum TransferEnd: Equatable {
  /// iOS stopped it: the app was swiped away, or the system took its session back.
  case interrupted
  case failed(TransferFailure)

  /// - Parameter answered: whether the server had started to answer.
  ///
  /// Reads the domain and the code only: the sentence is in the user's language.
  init(_ error: NSError, answered: Bool) {
    if Self.isDiskFull(error) {
      self = .failed(.noSpace)
      return
    }
    switch error.domain {
    case NSURLErrorDomain where Self.interruptions.contains(error.code):
      self = .interrupted
    case NSURLErrorDomain where Self.nonsense.contains(error.code):
      self = .failed(.cut)
    // iOS lost its own transfer service as it was handed the task, and the server never heard of it.
    // It only says "unknown", with no cause under it. Counted, so that it cannot go on for ever.
    case NSURLErrorDomain
    where error.code == NSURLErrorUnknown && error.userInfo[NSUnderlyingErrorKey] == nil:
      self = .failed(.cut)
    case NSURLErrorDomain where Self.networkFailures.contains(error.code),
      NSPOSIXErrorDomain where Self.socketFailures.contains(Int32(truncatingIfNeeded: error.code)):
      self = .failed(answered ? .cut : .unreachable)
    default:
      self = .failed(.other)
    }
  }

  /// A cancellation is always the system's here: the module forgets an attempt before it cancels
  /// it, so its own never get this far.
  private static let interruptions: Set<Int> = [
    NSURLErrorCancelled,
    NSURLErrorBackgroundSessionWasDisconnected,
    NSURLErrorBackgroundSessionInUseByAnotherProcess,
  ]

  /// An answer came and could not be read. A proxy that drops a long HTTP/3 transfer shows as this.
  private static let nonsense: Set<Int> = [
    NSURLErrorBadServerResponse,
    NSURLErrorCannotParseResponse,
  ]

  private static let networkFailures: Set<Int> = [
    NSURLErrorTimedOut,
    NSURLErrorCannotFindHost,
    NSURLErrorCannotConnectToHost,
    NSURLErrorNetworkConnectionLost,
    NSURLErrorDNSLookupFailed,
    NSURLErrorResourceUnavailable,
    NSURLErrorNotConnectedToInternet,
    NSURLErrorInternationalRoamingOff,
    NSURLErrorCallIsActive,
    NSURLErrorDataNotAllowed,
    // The handshake broke. A certificate that is refused has codes of its own.
    NSURLErrorSecureConnectionFailed,
  ]

  private static let socketFailures: Set<Int32> = [
    EPIPE, ENETDOWN, ENETUNREACH, ENETRESET, ECONNABORTED, ECONNRESET, ENOTCONN, ETIMEDOUT,
    ECONNREFUSED, EHOSTDOWN, EHOSTUNREACH,
  ]

  private static func isDiskFull(_ error: NSError) -> Bool {
    var next: NSError? = error
    while let current = next {
      switch current.domain {
      case NSPOSIXErrorDomain where current.code == ENOSPC || current.code == EDQUOT: return true
      case NSCocoaErrorDomain where current.code == NSFileWriteOutOfSpaceError: return true
      default: next = current.userInfo[NSUnderlyingErrorKey] as? NSError
      }
    }
    return false
  }
}
