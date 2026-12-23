package expo.modules.backgrounddownloader

/**
 * Pure decisions behind a Range resume, extracted from OkHttpDownloadManager so the unit tests
 * can pin them without a device or a server. Each one is a place where getting it wrong splices
 * bytes from two different files or throws away a kept partial.
 */
internal object ResumeValidation {

  /**
   * The validator sidecar's contents: its first line is the ETag or Last-Modified of the response
   * the .part came from, its second (when present) is that response's total length. Sidecars
   * written before the length existed carry one line and leave the total unknown (-1). An empty
   * sidecar is no validator at all, and a .part beside one is never continued.
   */
  fun parseValidatorSidecar(text: String): Pair<String, Long> {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return "" to -1L
    val lines = trimmed.lines()
    return lines[0].trim() to (lines.getOrNull(1)?.trim()?.toLongOrNull() ?: -1L)
  }

  /**
   * An HTTP answer a resume can be re-paused over rather than failed on: one that can change by
   * itself (a rate limit, a proxy blip, a server restart). Not 401/403: the resume reuses the
   * stored URL, so a refusal is the server's final answer -- going back online does not undo it,
   * and a pause would hold the queue with a card that can never resume.
   */
  fun isTransientHttpCode(code: Int): Boolean {
    return code == 408 || code == 425 || code == 429 || code >= 500
  }

  /**
   * Whether [etag] is a strong entity tag. RFC 9110 §13.1.5 excludes weak ones (`W/"..."`) from
   * If-Range: they only promise semantic equivalence, not the same bytes.
   */
  fun isStrongEtag(etag: String): Boolean = etag.startsWith("\"")

  /**
   * The validator to save for If-Range, or null when the response offers none that may be used
   * there. Only a strong ETag identifies bytes across a range request, so a weak ETag is never
   * used -- and when an ETag is present at all, it is not silently replaced by the date: the
   * server's own answer would be ignored. A Last-Modified date is used only when the server sent
   * no ETag (Jellyfin answers with a date); a date-validated resume then proves the saved bytes
   * with [verifyOverlap] before appending, and the sidecar's total length is the other bound on
   * which file the .part belongs to.
   */
  fun ifRangeValidator(etag: String?, lastModified: String?): String? {
    if (etag != null) return if (isStrongEtag(etag)) etag else null
    return lastModified
  }

  /**
   * The most bytes of an existing .part a date-validated resume re-reads from the server and
   * compares before appending. A Last-Modified date has one-second granularity and no ETag
   * accompanies it, so a file replaced within that second with the same length would otherwise
   * be spliced into the old bytes. The overlap makes the saved prefix prove itself against the
   * copy the server is sending now.
   */
  const val TAIL_VERIFY_BYTES = 64L * 1024

  /** How many trailing bytes of a .part holding [partialOffset] bytes to re-read and compare. */
  fun verifyOverlap(partialOffset: Long): Long =
    if (partialOffset <= 0) 0 else minOf(partialOffset, TAIL_VERIFY_BYTES)

  /** Whether the server's copy of the overlap is byte-identical to the .part's tail. */
  fun tailMatches(serverBytes: ByteArray, localTail: ByteArray?): Boolean =
    localTail != null && localTail.isNotEmpty() &&
      serverBytes.size == localTail.size && serverBytes.contentEquals(localTail)

  /**
   * Whether a connection loss becomes a pause instead of a failure. A transfer whose bytes were
   * kept can always be paused. One that kept nothing is paused only when its stream had no
   * length (a transcode): resuming restarts it, which beats losing the card. A fixed-length
   * response cut short has nothing to resume, so it is reported as the failure it is.
   */
  fun pausesAfterConnectionLoss(kept: Boolean, totalBytes: Long): Boolean {
    return kept || totalBytes <= 0
  }

  /**
   * Whether a cancelled transfer keeps its .part. A pause answered before this response opened
   * its writer keeps what it promised: the bytes and validator are still the previous pause's
   * consistent pair, which a resume revalidates with If-Range. Once the writer has opened they
   * are this response's, and only its own resumability verdict can keep them. A cancel -- no
   * pause -- keeps nothing.
   */
  fun keepsPartialOnCancel(
    pauseAnswer: Boolean?,
    writerOpened: Boolean,
    resumable: Boolean
  ): Boolean {
    if (pauseAnswer != true) return false
    return !writerOpened || resumable
  }

  /**
   * A failure the network caused (no route, no DNS, reset, timeout, a body cut short), as opposed
   * to one the server or the disk did. Only these turn a resumable transfer into a pause. An SSL
   * failure counts -- a reset during the handshake is a dropped connection -- unless a
   * certificate failure is in the chain, which resuming would only repeat.
   */
  fun isConnectionLoss(error: Throwable): Boolean {
    var cause: Throwable? = error
    var certificateFailure = false
    var sslFailure = false
    while (cause != null) {
      // Scan the whole chain before deciding on an SSL failure: the certificate verdict sits
      // in its cause, below it.
      if (cause is java.security.cert.CertificateException) certificateFailure = true
      if (cause is javax.net.ssl.SSLException) sslFailure = true
      if (cause is java.net.UnknownHostException ||
        cause is java.net.SocketException ||
        cause is java.io.InterruptedIOException ||
        cause is java.io.EOFException ||
        cause is java.net.ProtocolException
      ) {
        return true
      }
      cause = cause.cause
    }
    return sslFailure && !certificateFailure
  }

  /**
   * Whether a 206 may be appended to the .part. Only a range that starts where the request asked
   * -- the .part's end, or [overlap] bytes before it for a date-validated resume -- runs to the
   * end of the file it names, and -- when the pause recorded one -- names the same total length
   * the .part's prefix came from. A `*` total (rangeTotal < 0) names no length, so it never
   * continues a partial.
   */
  fun rangeContinuesPart(
    resumeOffset: Long,
    first: Long?,
    last: Long?,
    rangeTotal: Long,
    savedTotalBytes: Long,
    overlap: Long = 0
  ): Boolean {
    if (resumeOffset <= 0 || overlap < 0 || overlap > resumeOffset) return false
    return first == resumeOffset - overlap && last != null && last >= first &&
      rangeTotal > 0 && last == rangeTotal - 1 &&
      (savedTotalBytes < 0 || rangeTotal == savedTotalBytes)
  }
}
