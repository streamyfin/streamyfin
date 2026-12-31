package expo.modules.networksession

import com.facebook.react.modules.network.OkHttpClientProvider
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketException
import java.net.SocketTimeoutException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import okhttp3.Dns
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NetworkClientsTest {
  @After
  fun uninstall() = OkHttpClientProvider.setOkHttpClientFactory(null)

  @Test
  fun everyClientOfTheLibrariesKeepsTheHeadersToTheirServer() {
    NetworkClients.install(File("build/tmp/network-clients"))

    val client = OkHttpClientProvider.createClient()

    assertEquals(1, client.networkInterceptors.count { it is RedirectHeaders })
    // expo-image keeps its images itself: a second copy would push the answers of the API out.
    assertNull(client.cache)
  }

  /** The name of a server reached over IPv4 alone, on a network that offers IPv6 (#1037). */
  @Test
  fun anAddressThatNeverAnswersLeavesTimeForTheNextOne() {
    NetworkClients.install(File("build/tmp/network-clients"))
    val server = MockWebServer()
    server.start(InetAddress.getByName("127.0.0.1"), 0)
    server.enqueue(MockResponse().setBody("there"))
    val silent = InetAddress.getByName("2001:db8::1")
    val client = OkHttpClientProvider.createClient().newBuilder()
      .dns(
        object : Dns {
          override fun lookup(hostname: String) = listOf(silent, InetAddress.getByName("127.0.0.1"))
        }
      )
      .socketFactory(SilentAddress(silent))
      // The app's shortest server check, timeoutMs in utils/serverUrl/resolve.ts.
      .callTimeout(5, TimeUnit.SECONDS)
      .build()

    val body = server.use {
      client.newCall(Request.Builder().url("http://jf.example:${server.port}/").build()).execute().use {
        it.body!!.string()
      }
    }

    assertEquals("there", body)
  }

  /** Sockets that wait for [silent] as long as they are told to, forever at 0, without the network. */
  private class SilentAddress(private val silent: InetAddress) : SocketFactory() {
    override fun createSocket() = object : Socket() {
      private val closed = CountDownLatch(1)

      override fun connect(endpoint: SocketAddress, timeout: Int) {
        if ((endpoint as InetSocketAddress).address != silent) return super.connect(endpoint, timeout)
        if (timeout == 0) closed.await() else closed.await(timeout.toLong(), TimeUnit.MILLISECONDS)
        throw if (closed.count == 0L) SocketException("Socket closed") else SocketTimeoutException()
      }

      override fun close() {
        closed.countDown()
        super.close()
      }
    }

    override fun createSocket(host: String, port: Int) = throw UnsupportedOperationException()

    override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int) =
      throw UnsupportedOperationException()

    override fun createSocket(host: InetAddress, port: Int) = throw UnsupportedOperationException()

    override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int) =
      throw UnsupportedOperationException()
  }
}
