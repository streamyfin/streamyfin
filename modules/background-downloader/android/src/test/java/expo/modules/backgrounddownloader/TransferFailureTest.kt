package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.EOFException
import java.io.IOException
import java.net.ConnectException
import java.net.ProtocolException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.net.UnknownServiceException
import java.security.cert.CertificateException
import javax.net.ssl.SSLHandshakeException

class TransferFailureTest {
  @Test
  fun aServerThatNeverAnsweredIsUnreachable() {
    val failures = listOf(
      UnknownHostException("jellyfin.example"),
      ConnectException("Connection refused"),
      SocketTimeoutException("timeout"),
      IOException("unexpected end of stream", EOFException()),
      SSLHandshakeException("Connection reset by peer")
    )
    for (error in failures) {
      assertEquals(error.toString(), TransferFailure.UNREACHABLE, TransferFailure.beforeResponse(error))
    }
  }

  // Trying again would get the same answer, for as long as the server is set up this way.
  @Test
  fun aServerThatCannotBeTalkedToIsNotUnreachable() {
    val untrusted = SSLHandshakeException("handshake failed").apply {
      initCause(CertificateException("Not trusted"))
    }
    val failures = listOf(
      untrusted,
      UnknownServiceException("CLEARTEXT communication not permitted"),
      ProtocolException("Too many follow-up requests: 21")
    )
    for (error in failures) {
      assertEquals(error.toString(), TransferFailure.OTHER, TransferFailure.beforeResponse(error))
    }
  }

  @Test
  fun aFullDiskIsToldFromAnotherWriteError() {
    assertEquals(
      TransferFailure.NO_SPACE,
      TransferFailure.onWrite(IOException("write failed: ENOSPC (No space left on device)"))
    )
    assertEquals(
      TransferFailure.NO_SPACE,
      TransferFailure.onWrite(IOException("sync failed", IOException("fsync failed: ENOSPC")))
    )
    assertEquals(TransferFailure.OTHER, TransferFailure.onWrite(IOException("EIO (I/O error)")))
  }
}
