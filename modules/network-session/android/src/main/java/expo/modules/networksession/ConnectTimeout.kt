package expo.modules.networksession

/**
 * How long one address of a server may take to accept a connection. OkHttp 4 tries them one after
 * the other, and React Native sets no limit: an IPv6 address that never answers kept the IPv4 one
 * from being tried. Below the app's shortest server check (5 s, timeoutMs in
 * utils/serverUrl/resolve.ts), and long enough for a lost first packet to be sent again twice.
 */
internal const val CONNECT_TIMEOUT_SECONDS = 4L
