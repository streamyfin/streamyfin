package expo.modules.networksession

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ImageRequestsTest {
  @Test
  fun theHeadersStayWithTheServerTheyAreFor() {
    MockWebServer().use { server ->
      MockWebServer().use { other ->
        other.start()
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", other.url("/poster").toString()))
        other.enqueue(MockResponse().setBody("poster"))

        val body = ImageRequests.get(server.url("/poster").toString(), mapOf("X-Gateway-Token" to "invented"))
          .use { it.body!!.string() }

        assertEquals("poster", body)
        assertEquals("invented", server.takeRequest().getHeader("X-Gateway-Token"))
        assertNull(other.takeRequest().getHeader("X-Gateway-Token"))
      }
    }
  }

  @Test
  fun aValueOutsideAsciiArrivesWhole() {
    MockWebServer().use { server ->
      server.enqueue(MockResponse())

      ImageRequests.get(server.url("/poster").toString(), mapOf("X-Gateway-Token" to "clé")).close()

      assertEquals("clé", server.takeRequest().getHeader("X-Gateway-Token"))
    }
  }

  @Test
  fun aValueThatBreaksTheLineIsNotSent() {
    MockWebServer().use { server ->
      server.enqueue(MockResponse())

      val headers = mapOf("X-Gateway-Token" to "invented\r\nX-Slipped-In: yes", "X-Other" to "kept")
      ImageRequests.get(server.url("/poster").toString(), headers).close()

      val request = server.takeRequest()
      assertNull(request.getHeader("X-Slipped-In"))
      assertNull(request.getHeader("X-Gateway-Token"))
      assertEquals("kept", request.getHeader("X-Other"))
    }
  }
}
