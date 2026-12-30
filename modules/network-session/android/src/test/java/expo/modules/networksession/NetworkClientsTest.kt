package expo.modules.networksession

import com.facebook.react.modules.network.OkHttpClientProvider
import java.io.File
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
}
