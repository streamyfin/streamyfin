package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.EOFException
import java.io.IOException
import java.net.SocketException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLProtocolException

class ResumeValidationTest {

  // ---- validator sidecar ----

  @Test
  fun parsesValidatorAndTotalLength() {
    assertEquals("Wed, 01 Jan 2026 00:00:00 GMT" to 1234L,
      ResumeValidation.parseValidatorSidecar("Wed, 01 Jan 2026 00:00:00 GMT\n1234"))
  }

  @Test
  fun parsesLegacyOneLineSidecarAsUnknownTotal() {
    assertEquals("\"etag\"" to -1L, ResumeValidation.parseValidatorSidecar("\"etag\""))
  }

  @Test
  fun emptySidecarIsNoValidator() {
    assertEquals("" to -1L, ResumeValidation.parseValidatorSidecar(""))
    assertEquals("" to -1L, ResumeValidation.parseValidatorSidecar("  \n "))
  }

  @Test
  fun unparseableTotalIsUnknownNotZero() {
    assertEquals("\"etag\"" to -1L, ResumeValidation.parseValidatorSidecar("\"etag\"\n soon"))
  }

  // ---- transient HTTP codes ----

  @Test
  fun transientResumeAnswersRePause() {
    for (code in intArrayOf(401, 403, 408, 425, 429, 500, 502, 503)) {
      assertTrue("HTTP $code", ResumeValidation.isTransientHttpCode(code))
    }
  }

  @Test
  fun permanentResumeAnswersFail() {
    for (code in intArrayOf(400, 404, 410, 416)) {
      assertFalse("HTTP $code", ResumeValidation.isTransientHttpCode(code))
    }
  }

  // ---- connection loss ----

  @Test
  fun networkFailuresAreConnectionLoss() {
    assertTrue(ResumeValidation.isConnectionLoss(UnknownHostException("jellyfin.example")))
    assertTrue(ResumeValidation.isConnectionLoss(SocketException("Broken pipe")))
    assertTrue(ResumeValidation.isConnectionLoss(EOFException()))
    assertTrue(ResumeValidation.isConnectionLoss(IOException(SocketException("reset"))))
  }

  @Test
  fun handshakeResetIsConnectionLossButCertificateFailureIsNot() {
    assertTrue(ResumeValidation.isConnectionLoss(SSLProtocolException("Connection reset")))
    assertTrue(ResumeValidation.isConnectionLoss(SSLHandshakeException("reset by peer")))
    // A certificate the device does not trust is the server's answer; pausing only repeats it.
    val untrusted = SSLHandshakeException("handshake failed").apply {
      initCause(CertificateException("Not trusted"))
    }
    assertFalse(ResumeValidation.isConnectionLoss(untrusted))
  }

  @Test
  fun plainIoFailuresAreNotConnectionLoss() {
    assertFalse(ResumeValidation.isConnectionLoss(IOException("No space left on device")))
    assertFalse(ResumeValidation.isConnectionLoss(SSLException(CertificateException("bad"))))
  }

  // ---- range acceptance ----

  @Test
  fun matchingRangeToTheEndContinuesThePart() {
    assertTrue(ResumeValidation.rangeContinuesPart(400, 400, 999, 1000, 1000))
    // A legacy sidecar recorded no total: a numeric one still binds the range to this file.
    assertTrue(ResumeValidation.rangeContinuesPart(400, 400, 999, 1000, -1))
  }

  @Test
  fun changedFileLengthRefusesTheRange() {
    // Same validator second, different length: Jellyfin's date validator cannot tell these
    // apart, the stored total can.
    assertFalse(ResumeValidation.rangeContinuesPart(400, 400, 1999, 2000, 1000))
  }

  @Test
  fun starTotalAndShortRangesRefuse() {
    // A middlebox capping ranges answers `bytes 400-999/*`: no length is named, nothing binds.
    assertFalse(ResumeValidation.rangeContinuesPart(400, 400, 999, -1, 1000))
    // A range that stops short of the end would finalize a truncated file.
    assertFalse(ResumeValidation.rangeContinuesPart(400, 400, 899, 1000, 1000))
  }

  @Test
  fun mismatchedStartOrEmptyPartialRefuses() {
    assertFalse(ResumeValidation.rangeContinuesPart(400, 401, 999, 1000, 1000))
    assertFalse(ResumeValidation.rangeContinuesPart(0, 0, 999, 1000, 1000))
    assertFalse(ResumeValidation.rangeContinuesPart(400, null, null, -1, 1000))
  }

  @Test
  fun invertedRangeRefuses() {
    // bytes 1000-999/1000 passes start/length arithmetic but names no byte at all.
    assertFalse(ResumeValidation.rangeContinuesPart(1000, 1000, 999, 1000, 1000))
  }
}
