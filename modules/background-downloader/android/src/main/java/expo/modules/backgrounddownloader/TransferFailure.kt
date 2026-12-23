package expo.modules.backgrounddownloader

import java.io.IOException
import java.net.ProtocolException
import java.net.UnknownServiceException
import java.security.cert.CertificateException
import javax.net.ssl.SSLPeerUnverifiedException

/**
 * Why a transfer stopped, in the words of `TransferFailure` (providers/Downloads/engine/types.ts).
 * `incomplete` there also covers a conversion that ends too early.
 */
internal data class TransferFailure(val kind: Kind, val status: Int? = null) {
  enum class Kind(val code: String) {
    UNREACHABLE("unreachable"),
    CUT("cut"),
    HTTP("http"),
    INCOMPLETE("incomplete"),
    FILE_CHANGED("file_changed"),
    NO_SPACE("no_space"),
    OTHER("other")
  }

  companion object {
    val UNREACHABLE = TransferFailure(Kind.UNREACHABLE)
    val CUT = TransferFailure(Kind.CUT)
    val INCOMPLETE = TransferFailure(Kind.INCOMPLETE)
    val FILE_CHANGED = TransferFailure(Kind.FILE_CHANGED)
    val NO_SPACE = TransferFailure(Kind.NO_SPACE)
    val OTHER = TransferFailure(Kind.OTHER)

    /** The request went out and no answer came back. Waiting mends that, unless it is refused. */
    fun beforeResponse(error: IOException): TransferFailure {
      val refused = causes(error).any {
        it is CertificateException || it is SSLPeerUnverifiedException ||
          // Cleartext the app does not allow, and an answer that is not HTTP or redirects forever.
          it is UnknownServiceException || it is ProtocolException
      }
      return if (refused) OTHER else UNREACHABLE
    }

    /** The disk refused the bytes. Its errno only shows in the message. */
    fun onWrite(error: IOException): TransferFailure {
      val full = causes(error).any { cause ->
        val message = cause.message.orEmpty()
        "ENOSPC" in message || "EDQUOT" in message || "No space left" in message
      }
      return if (full) NO_SPACE else OTHER
    }

    private fun causes(error: Throwable) = generateSequence(error) { it.cause }
  }
}
