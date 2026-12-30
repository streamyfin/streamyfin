package expo.modules.networksession

import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/** The images our own native views load from the server. */
object ImageRequests {
  private val client = OkHttpClient.Builder()
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(20, TimeUnit.SECONDS)
    .addNetworkInterceptor(RedirectHeaders())
    .build()

  /** With [headers]: the user's proxy auth headers, without which a gateway answers 403. Blocks. */
  fun get(url: String, headers: Map<String, String>?): Response =
    client.newCall(Request.Builder().url(url).build().withHeaders(headers.orEmpty())).execute()
}
