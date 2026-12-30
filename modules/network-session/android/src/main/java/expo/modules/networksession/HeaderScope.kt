package expo.modules.networksession

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.OkHttp
import okhttp3.Request
import okhttp3.Response

/**
 * Which addresses may receive the headers meant for a server: the same host and port, a scheme's
 * default port counting as none, and never over http once the server is on https.
 */
object HeaderScope {
  fun covers(server: HttpUrl, target: HttpUrl): Boolean =
    target.host == server.host && port(target) == port(server) && (target.isHttps || !server.isHttps)

  fun covers(serverUrl: String, targetUrl: String): Boolean {
    val server = serverUrl.toHttpUrlOrNull() ?: return false
    val target = targetUrl.toHttpUrlOrNull() ?: return false
    return covers(server, target)
  }

  private fun port(url: HttpUrl) = url.port.takeIf { it != HttpUrl.defaultPort(url.scheme) }
}

/**
 * For a client whose requests come with their headers already on: a redirect to an address they are
 * not meant for goes on without them. OkHttp by itself only drops Authorization there, so the
 * secret of a proxy would follow a redirect anywhere. A network interceptor, to see each hop.
 */
class RedirectHeaders : Interceptor {
  override fun intercept(chain: Interceptor.Chain): Response {
    val request = chain.request()
    val asked = chain.call().request()
    if (HeaderScope.covers(asked.url, request.url)) return chain.proceed(request)
    val builder = request.newBuilder()
    // Which of them is a secret is not known here: all go, but those the request itself depends on.
    for (name in asked.headers.names()) {
      if (KEPT.none { it.equals(name, ignoreCase = true) }) builder.removeHeader(name)
    }
    // One the user set names their server. OkHttp has written the others by now, for the address asked.
    if (asked.header("Host") != null) {
      builder.header("Host", request.url.redact().substringAfter("://").substringBefore("/"))
    }
    // Some servers refuse a request that names no client.
    if (asked.header("User-Agent") != null) builder.header("User-Agent", "okhttp/${OkHttp.VERSION}")
    return chain.proceed(builder.build())
  }

  private companion object {
    // Twin: RedirectHeaderGuard.swift.
    val KEPT = setOf("Accept", "Accept-Encoding", "Content-Length", "Content-Type", "Range")
  }
}

/**
 * Follows a WebSocket's redirects as long as its headers are meant for where they lead, and hands
 * the redirect back otherwise. OkHttp shows a WebSocket to no network interceptor, so this is an
 * interceptor of the call, for a client that follows none by itself.
 */
class ScopedRedirects : Interceptor {
  override fun intercept(chain: Interceptor.Chain): Response {
    val asked = chain.request()
    var response = chain.proceed(asked)
    repeat(MAX_REDIRECTS) {
      val target = response.header("Location")
        ?.takeIf { response.isRedirect }
        ?.let(response.request.url::resolve)
      if (target == null || !HeaderScope.covers(asked.url, target)) return response
      response.close()
      response = chain.proceed(asked.newBuilder().url(target).build())
    }
    return response
  }

  private companion object {
    // OkHttp's own limit.
    const val MAX_REDIRECTS = 20
  }
}

/**
 * The request with [headers] next to its own, which win. A value may hold a character outside
 * ASCII, as in the app's other requests: OkHttp refuses one by default, and its error quotes it.
 * What lets it through checks nothing, so a value that could start a header of its own is left out,
 * as in normalize.ts.
 */
internal fun Request.withHeaders(headers: Map<String, String>): Request {
  val all = this.headers.newBuilder()
  for ((name, value) in headers) {
    if (all[name] == null && value.none { it < ' ' || it == '\u007f' }) all.addUnsafeNonAscii(name, value)
  }
  return newBuilder().headers(all.build()).build()
}
