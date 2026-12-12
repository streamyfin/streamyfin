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
    for (code in intArrayOf(408, 425, 429, 500, 502, 503)) {
      assertTrue("HTTP $code", ResumeValidation.isTransientHttpCode(code))
    }
  }

  @Test
  fun permanentResumeAnswersFail() {
    // 401/403 included: the resume reuses the stored URL, so a refusal does not clear by itself.
    for (code in intArrayOf(400, 401, 403, 404, 410, 416)) {
      assertFalse("HTTP $code", ResumeValidation.isTransientHttpCode(code))
    }
  }

  // ---- If-Range validator ----

  @Test
  fun strongEtagIsKeptWhole() {
    // Quotes are part of the entity tag; a stripped or re-added one changes the value.
    assertEquals("\"abc123\"", ResumeValidation.ifRangeValidator("\"abc123\"", null))
    assertEquals(
      "\"abc123\"",
      ResumeValidation.ifRangeValidator("\"abc123\"", "Wed, 01 Jan 2026 00:00:00 GMT")
    )
  }

  @Test
  fun weakEtagIsNeverUsed() {
    // RFC 9110 §13.1.5 excludes weak entity tags from If-Range, and a date is not silently
    // substituted for the ETag the server did send.
    assertEquals(null, ResumeValidation.ifRangeValidator("W/\"abc123\"", null))
    assertEquals(
      null,
      ResumeValidation.ifRangeValidator("W/\"abc123\"", "Wed, 01 Jan 2026 00:00:00 GMT")
    )
  }

  @Test
  fun dateIsTheFallbackWhenNoEtagIsSent() {
    // Jellyfin sends only a date; the overlapping bytes (below) then establish the file.
    assertEquals(
      "Wed, 01 Jan 2026 00:00:00 GMT",
      ResumeValidation.ifRangeValidator(null, "Wed, 01 Jan 2026 00:00:00 GMT")
    )
    assertEquals(null, ResumeValidation.ifRangeValidator(null, null))
  }

  // ---- overlap verification for a date-validated resume ----

  @Test
  fun overlapIsCappedByThePartialAndTheWindow() {
    assertEquals(0L, ResumeValidation.verifyOverlap(0))
    assertEquals(100L, ResumeValidation.verifyOverlap(100))
    assertEquals(ResumeValidation.TAIL_VERIFY_BYTES, ResumeValidation.verifyOverlap(10_000_000))
  }

  @Test
  fun overlapMustBeByteIdentical() {
    val tail = byteArrayOf(1, 2, 3, 4)
    assertTrue(ResumeValidation.tailMatches(byteArrayOf(1, 2, 3, 4), tail))
    // Same length, one different byte: a replaced file that the date cannot tell apart.
    assertFalse(ResumeValidation.tailMatches(byteArrayOf(1, 2, 3, 5), tail))
    assertFalse(ResumeValidation.tailMatches(byteArrayOf(1, 2, 3), tail))
    // Nothing on disk to prove.
    assertFalse(ResumeValidation.tailMatches(byteArrayOf(1, 2, 3, 4), null))
    assertFalse(ResumeValidation.tailMatches(byteArrayOf(), byteArrayOf()))
  }

  // ---- connection loss outcome ----

  @Test
  fun aKeptTransferAlwaysPauses() {
    assertTrue(ResumeValidation.pausesAfterConnectionLoss(true, 1000))
    assertTrue(ResumeValidation.pausesAfterConnectionLoss(true, -1))
  }

  @Test
  fun aLengthlessStreamPausesEvenWithoutKeptBytes() {
    // A transcode: resuming restarts it, which is better than losing the card.
    assertTrue(ResumeValidation.pausesAfterConnectionLoss(false, -1))
    assertTrue(ResumeValidation.pausesAfterConnectionLoss(false, 0))
  }

  @Test
  fun aFixedLengthTransferThatKeptNothingFails() {
    assertFalse(ResumeValidation.pausesAfterConnectionLoss(false, 1000))
  }

  // ---- cancelled writer ----

  @Test
  fun aPauseAnsweredBeforeTheWriterKeepsWhatItPromised() {
    // The response turned out non-resumable after the pause was answered from the pre-response
    // state: the old .part and validator are still the consistent pair it promised to keep.
    assertTrue(ResumeValidation.keepsPartialOnCancel(true, false, false))
    assertFalse(ResumeValidation.keepsPartialOnCancel(false, false, true))
  }

  @Test
  fun onceTheWriterOpenedTheResponseDecides() {
    // The pause may have been answered from the pre-response state; the bytes are now the
    // response's, so only its own resumability verdict may keep them.
    assertFalse(ResumeValidation.keepsPartialOnCancel(true, true, false))
    assertTrue(ResumeValidation.keepsPartialOnCancel(true, true, true))
    assertFalse(ResumeValidation.keepsPartialOnCancel(false, true, true))
  }

  @Test
  fun aCancelKeepsNothing() {
    assertFalse(ResumeValidation.keepsPartialOnCancel(null, false, true))
    assertFalse(ResumeValidation.keepsPartialOnCancel(null, true, true))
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

  @Test
  fun overlapRangeMustStartBeforeThePartialEnd() {
    // A date-validated resume asks from 64 bytes earlier: the range may start there ...
    assertTrue(ResumeValidation.rangeContinuesPart(400, 336, 999, 1000, 1000, overlap = 64))
    // ... and never anywhere else, nor claim a different file.
    assertFalse(ResumeValidation.rangeContinuesPart(400, 400, 999, 1000, 1000, overlap = 64))
    assertFalse(ResumeValidation.rangeContinuesPart(400, 336, 999, 2000, 1000, overlap = 64))
    // An overlap larger than the partial itself is not a request we would make.
    assertFalse(ResumeValidation.rangeContinuesPart(40, 0, 999, 1000, 1000, overlap = 64))
  }
}
