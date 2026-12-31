package expo.modules.networksession

import com.facebook.react.modules.network.CustomClientBuilder
import com.facebook.react.modules.network.NetworkingModule
import com.facebook.react.modules.network.OkHttpClientFactory
import com.facebook.react.modules.network.OkHttpClientProvider
import com.facebook.react.modules.websocket.WebSocketModule
import java.io.File
import java.util.concurrent.TimeUnit
import okhttp3.Cache

/** Keeps the headers of React Native's, expo/fetch's and expo-image's requests to the server they are meant for. */
internal object NetworkClients {
  // React Native's own, which it only gives the clients it builds itself.
  private const val CACHE_DIRECTORY = "http-cache"
  private const val CACHE_BYTES = 10L * 1024 * 1024

  // How long one address of a server may take to accept a connection. OkHttp 4 tries them one after
  // the other, and React Native sets no limit: an IPv6 address that never answers kept the IPv4 one
  // from being tried. Below the app's shortest server check (5 s, timeoutMs in
  // utils/serverUrl/resolve.ts), and long enough for a lost first packet to be sent again twice.
  private const val CONNECT_TIMEOUT_SECONDS = 4L

  fun install(cacheDir: File) {
    // XMLHttpRequest, expo/fetch, expo-image and the WebSocket all start from this one.
    OkHttpClientProvider.setOkHttpClientFactory(
      OkHttpClientFactory {
        OkHttpClientProvider.createClientBuilder()
          .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
          .addNetworkInterceptor(RedirectHeaders())
          .build()
      }
    )
    // The factory is not told who asks, and expo-image already keeps its images on disk: the
    // response cache is given back to XMLHttpRequest alone.
    val cache = Cache(File(cacheDir, CACHE_DIRECTORY), CACHE_BYTES)
    NetworkingModule.setCustomClientBuilder(CustomClientBuilder { it.cache(cache) })
    WebSocketModule.setCustomClientBuilder(
      CustomClientBuilder {
        it.followRedirects(false).followSslRedirects(false).addInterceptor(ScopedRedirects())
      }
    )
  }
}
