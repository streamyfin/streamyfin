import Foundation
import ObjectiveC

/// A redirect to an address the headers of a request are not meant for goes on without them: URLSession by itself sends
/// them wherever it leads, the secret of a proxy included.
/// The delegate of the images, trickplay sheets and artwork our native code loads; `install` does the same for a library
/// that has a delegate of its own.
public final class RedirectHeaderGuard: NSObject, URLSessionTaskDelegate {
  public static let shared = RedirectHeaderGuard()

  // Twin: RedirectHeaders in HeaderScope.kt. Lowercase.
  private static let kept: Set<String> = ["accept", "accept-encoding", "content-length", "content-type", "range"]

  public func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(Self.scoped(request, of: task))
  }

  /// Each hop starts from the one before, so a header dropped on the way does not come back.
  private static func scoped(_ request: URLRequest, of task: URLSessionTask) -> URLRequest {
    let asked = task.originalRequest ?? request
    if let server = task.originalRequest?.url, let target = request.url, HeaderScope.covers(server: server, target: target) {
      return request
    }
    var next = request
    // Which of them is a secret is not known here: all go, but those the request itself depends on.
    for name in (asked.allHTTPHeaderFields ?? [:]).keys where !kept.contains(name.lowercased()) {
      next.setValue(nil, forHTTPHeaderField: name)
    }
    return next
  }

  // MARK: - Libraries

  private typealias Completion = @convention(block) (NSURLRequest?) -> Void
  private typealias Method = @convention(c) (
    AnyObject, Selector, URLSession, URLSessionTask, HTTPURLResponse, NSURLRequest, @escaping Completion
  ) -> Void

  /// Has `type`, the delegate of a library's session, receive each redirect with its headers already scoped. False when
  /// there is no such class or it no longer handles redirects: its requests are then not guarded.
  static func install(on type: AnyClass?) -> Bool {
    let selector = #selector(
      URLSessionTaskDelegate.urlSession(_:task:willPerformHTTPRedirection:newRequest:completionHandler:)
    )
    guard let type, let method = class_getInstanceMethod(type, selector) else { return false }
    let original = unsafeBitCast(method_getImplementation(method), to: Method.self)
    let guarded: @convention(block) (
      AnyObject, URLSession, URLSessionTask, HTTPURLResponse, NSURLRequest, @escaping Completion
    ) -> Void = { owner, session, task, response, request, completion in
      let next = scoped(request as URLRequest, of: task) as NSURLRequest
      original(owner, selector, session, task, response, next, completion)
    }
    method_setImplementation(method, imp_implementationWithBlock(guarded))
    return true
  }
}
