package expo.modules.backgrounddownloader

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile

/**
 * What a transfer has on disk before it is whole. The destination only ever holds a finished
 * download, which is how the app tells one: the bytes go to `<destination>.part`, and
 * `<destination>.part.validator` says which file of the server they are from. A `.part` without
 * its validator is never continued, nothing could tell a changed file from the same one.
 */
internal class PartialFile(private val destination: File) {
  private val part = File("${destination.path}.part")
  private val sidecar = File("${destination.path}.part.validator")

  /** The bytes to resume from and what they belong to. */
  class Kept(val bytes: Long, val validator: String, val totalBytes: Long)

  fun kept(): Kept? {
    val bytes = part.length()
    if (bytes == 0L) return null
    val text = try {
      sidecar.readText()
    } catch (e: IOException) {
      return null
    }
    val (validator, totalBytes) = ResumeValidation.parseValidatorSidecar(text)
    return if (validator.isEmpty()) null else Kept(bytes, validator, totalBytes)
  }

  /** The bytes a next transfer can resume from. Bytes that none can use are deleted. */
  fun settle(): Long {
    val kept = kept()
    if (kept == null) discard()
    return kept?.bytes ?: 0
  }

  val length get() = part.length()

  fun tail(count: Long): ByteArray = RandomAccessFile(part, "r").use { file ->
    file.seek(file.length() - count)
    ByteArray(count.toInt()).also(file::readFully)
  }

  fun append() = FileOutputStream(part, true)

  /**
   * Starts the file over. A process killed in here leaves a .part that is never continued, and so
   * does a validator that cannot be written: its name can be too long where the file's is not.
   */
  fun restart(validator: String?, totalBytes: Long): FileOutputStream {
    destination.parentFile?.mkdirs()
    sidecar.delete()
    val output = FileOutputStream(part, false)
    if (validator != null) {
      try {
        sidecar.writeText("$validator\n$totalBytes")
      } catch (e: IOException) {
        sidecar.delete()
      }
    }
    return output
  }

  /** The validator goes last: killed in between, the next start finds a whole .part and ends it. */
  fun moveIntoPlace() {
    if (!part.renameTo(destination)) throw IOException("Failed to move completed file into place")
    sidecar.delete()
  }

  fun discard() {
    part.delete()
    sidecar.delete()
  }
}
