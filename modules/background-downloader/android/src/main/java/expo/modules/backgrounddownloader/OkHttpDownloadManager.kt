package expo.modules.backgrounddownloader

import android.util.Log
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class OkHttpDownloadManager {
  private val TAG = "OkHttpDownloadManager"

  private val client = OkHttpClient.Builder()
    .connectTimeout(30, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .callTimeout(0, TimeUnit.SECONDS) // No timeout for long transcodes
    .build()

  // Mutated from the JS thread (start/cancel) and OkHttp dispatcher threads (callbacks).
  private val activeDownloads = ConcurrentHashMap<Int, Call>()
  // Taken around every change to which call a task has: pause and cancel take a task's call while
  // a callback may be replacing it (a 416 or a mismatched range starts the file over), and a
  // replacement must never outlive the pause that thought it had stopped the task.
  private val callLock = Any()
  // Tasks whose call was cancelled by pauseDownload, with the answer that pause gave JS: their
  // .part file stays for a Range resume when it is true.
  private val pausingTasks = ConcurrentHashMap<Int, Boolean>()
  // Tasks whose bytes can be continued: the server answered a range, or offered ranges with a
  // length and a validator. A transcode is streamed as it is made and has none of them.
  private val resumableTasks = ConcurrentHashMap.newKeySet<Int>()
  // Writers still holding a .part file open, by destination. call.cancel() does not wait for the
  // callback, which can write one more buffer; a resume measures the .part only after it closed.
  private val writers = ConcurrentHashMap<String, CountDownLatch>()

  private fun partFileFor(destinationPath: String) = File("$destinationPath.part")

  // ETag or Last-Modified of the response the .part file came from, sent back as If-Range so a
  // file that changed on the server since is downloaded whole instead of spliced. A .part without
  // one is never continued: nothing could tell a changed file from the same one. The sidecar's
  // second line is that response's total length: a 206 whose total differs is a different file
  // (Jellyfin's date validator has one-second granularity and no ETag, so the length is the only
  // other bound on what the .part prefix belongs to -- and a date-validated resume also compares
  // the bytes just before the .part's end with the server's, see ResumeValidation.verifyOverlap).
  // Sidecars written before the length existed carry one line and leave the total unknown (-1).
  private fun validatorFileFor(destinationPath: String) = File("$destinationPath.part.validator")

  private data class SavedValidator(val validator: String, val totalBytes: Long)

  private fun readValidator(destinationPath: String): SavedValidator {
    val file = validatorFileFor(destinationPath)
    val text = try {
      if (file.exists()) file.readText() else ""
    } catch (e: IOException) {
      ""
    }
    val (validator, totalBytes) = ResumeValidation.parseValidatorSidecar(text)
    return SavedValidator(validator, totalBytes)
  }

  private fun writeValidator(destinationPath: String, validator: String, totalBytes: Long) {
    // Written aside and renamed: the sidecar is the identity of the .part's bytes, and a torn
    // write would leave half a line under a whole file.
    val file = validatorFileFor(destinationPath)
    val temp = File("${file.path}.tmp")
    try {
      temp.writeText("$validator\n$totalBytes")
      if (!temp.renameTo(file)) {
        file.delete()
        if (!temp.renameTo(file)) {
          throw IOException("could not move the validator into place")
        }
      }
    } finally {
      temp.delete()
    }
  }

  private val contentRangePattern = Regex("""bytes (\d+)-(\d+)/(\d+|\*)""")

  private fun isConnectionLoss(error: Throwable): Boolean =
    ResumeValidation.isConnectionLoss(error)

  /**
   * Waits, briefly, for the writer of a paused download to close its .part file. False when it
   * did not close in time: starting another writer on the same path would race it.
   */
  fun awaitWriter(destinationPath: String): Boolean {
    val latch = writers[destinationPath] ?: return true
    return latch.await(WRITER_CLOSE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
  }

  /**
   * @param resume continue from an existing .part file with a Range request. Without it, a
   * leftover .part is overwritten: only a download the user paused is safe to splice onto.
   * @param onInterrupted the connection was lost: the download becomes a pause instead of a
   * failure. `kept` says whether its bytes so far can be continued (a server that offered
   * ranges); otherwise resuming starts over. Called instead of onError.
   */
  fun startDownload(
    taskId: Int,
    url: String,
    destinationPath: String,
    headers: Map<String, String>? = null,
    resume: Boolean = false,
    onProgress: (bytesWritten: Long, totalBytes: Long) -> Unit,
    onComplete: (filePath: String) -> Unit,
    onError: (error: String) -> Unit,
    onInterrupted: (reason: String, kept: Boolean) -> Unit
  ) {
    Log.d(TAG, "Starting download: taskId=$taskId, resume=$resume, url=${redactCredentials(url)}")

    val partFileAtStart = partFileFor(destinationPath)
    val validatorFile = validatorFileFor(destinationPath)
    val saved = readValidator(destinationPath)
    val savedValidator = saved.validator
    val savedTotalBytes = saved.totalBytes
    val resumeOffset =
      if (resume && savedValidator.isNotEmpty() && partFileAtStart.exists()) partFileAtStart.length() else 0L
    // A resume is continuable before its response arrives: a pause in that wait keeps the .part
    // (onFailure does) and must say so. The response settles it either way. A fresh request is
    // not, until its response offers ranges.
    if (resumeOffset > 0) resumableTasks.add(taskId) else resumableTasks.remove(taskId)

    // A strong ETag identifies the file by itself. A Last-Modified date does not (one-second
    // granularity, and Jellyfin sends nothing else), so such a resume asks for the bytes just
    // before the .part's end too and compares them with what is on disk: only a byte-identical
    // overlap may be appended to (see ResumeValidation.tailMatches).
    val overlap =
      if (resumeOffset > 0 && !ResumeValidation.isStrongEtag(savedValidator)) {
        ResumeValidation.verifyOverlap(resumeOffset)
      } else {
        0L
      }
    val requestStart = resumeOffset - overlap

    val requestBuilder = Request.Builder().url(url)
    headers?.forEach { (key, value) ->
      requestBuilder.addHeader(key, value)
    }
    if (resumeOffset > 0) {
      requestBuilder.header("Range", "bytes=$requestStart-")
      requestBuilder.header("If-Range", savedValidator)
    }
    val request = requestBuilder.build()

    val call = client.newCall(request)
    synchronized(callLock) {
      activeDownloads[taskId] = call
    }

    // Registered before the call exists, not when its writer opens: a pause that lands while the
    // response is still in flight must find the latch, or a resume starts a second writer on the
    // same .part while this call's response is still arriving.
    val writerClosed = CountDownLatch(1)
    writers[destinationPath] = writerClosed

    try {
      call.enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) {
        try {
          Log.e(TAG, "Download failed: taskId=$taskId, error=${e.message}")
          activeDownloads.remove(taskId, call)
          val wasResumable = resumableTasks.remove(taskId)
          if (call.isCanceled()) {
            // Don't report cancellation as error. A pause before the response keeps what an
            // earlier pause left in the .part file, when it was continuable; a cancel removes
            // it. Mirrors the onResponse gate, so the kept/discarded answer JS was told holds
            // whichever callback the cancel lands in.
            val keep = pausingTasks.remove(taskId) == true
            if (!keep) {
              discardPartial(destinationPath)
            }
            return
          }
          // No response at all, typically a resume tapped while offline or a fresh start with
          // no route: a connection-caused failure becomes a pause, keeping the earlier pause's
          // bytes when there are continuable ones and discarding them when there are not --
          // the same answers the mid-body path gives.
          if (isConnectionLoss(e)) {
            val kept = resumeOffset > 0 && wasResumable && partFileFor(destinationPath).exists() &&
              validatorFileFor(destinationPath).exists()
            if (!kept) {
              discardPartial(destinationPath)
            }
            onInterrupted(e.message ?: "Connection lost", kept)
            return
          }
          onError(e.message ?: "Download failed")
        } finally {
          writerClosed.countDown()
          writers.remove(destinationPath, writerClosed)
        }
      }

      override fun onResponse(call: Call, response: Response) {
        try {
        // A pause or cancel that landed while the response was in flight: this call must not
        // touch the .part file at all. Opening the writer would truncate the bytes a pause
        // promised to keep (a 200 here), or append under a cancel. `resumableTasks` still holds
        // the pre-response state, which is what the pause answer was computed from.
        if (call.isCanceled()) {
          response.close()
          val keep = pausingTasks.remove(taskId) == true
          if (!keep) {
            discardPartial(destinationPath)
          }
          resumableTasks.remove(taskId)
          activeDownloads.remove(taskId, call)
          return
        }
        // Starts the file over without a Range, unless this call was paused or cancelled in the
        // meantime: then the task is no longer this call's, and nothing must replace it.
        fun startOver(reason: String) {
          response.close()
          synchronized(callLock) {
            if (activeDownloads[taskId] !== call || call.isCanceled()) return
            Log.d(TAG, "Starting over: taskId=$taskId, $reason")
            // The bytes JS was shown are being discarded, and the fresh transfer starts from
            // zero: report that under the lock, so a pause answered after this cannot keep the
            // old percentage. The saved total (when the sidecar has one) keeps the card from
            // reading this as a transcode.
            onProgress(0, savedTotalBytes)
            discardPartial(destinationPath)
            startDownload(
              taskId, url, destinationPath, headers, false, onProgress, onComplete, onError, onInterrupted
            )
          }
        }

        // Stream into a .part staging file and rename on completion. The destination path must
        // only ever hold a finished download: a process killed mid-transfer cannot run cleanup,
        // and JS reconciliation treats an existing destination file as a completed download.
        val destFile = File(destinationPath)
        val partFile = partFileFor(destinationPath)

        // Keeps the .part when the download was paused and can be resumed; deletes it otherwise.
        // `writerOpened` is what tells a pause answered before this response was processed
        // (its bytes are still the previous pause's consistent pair, so they are kept as the
        // answer promised) from one answered after the writer took the file over (only this
        // response's resumability verdict can keep those bytes). See keepsPartialOnCancel.
        var writerOpened = false
        fun stopForCancel() {
          val keep = ResumeValidation.keepsPartialOnCancel(
            pausingTasks.remove(taskId), writerOpened, resumableTasks.contains(taskId)
          )
          if (!keep) {
            partFile.delete()
            validatorFile.delete()
          }
          resumableTasks.remove(taskId)
          activeDownloads.remove(taskId, call)
        }

        // The .part already holds every byte; the server cannot send a range past the end. Start
        // over rather than guess the file is whole.
        if (response.code == 416 && resumeOffset > 0) {
          startOver("range not satisfiable")
          return
        }

        if (!response.isSuccessful) {
          // A resume the server answers with a transient error (a proxy blip, a rate limit, a
          // rotated token) keeps its .part and validator and becomes a pause again, like the
          // no-response path: one HTTP answer must not destroy the bytes a pause exists to
          // keep. A permanent answer (the item is gone) still fails the download.
          val keptBytesExist = resumeOffset > 0 && partFile.exists() && validatorFile.exists()
          val transient = ResumeValidation.isTransientHttpCode(response.code)
          Log.e(TAG, "Download failed with HTTP code: ${response.code}")
          // The pause decision is taken under the lock a pause takes: either it is already
          // answered (and its bytes are kept or discarded exactly as it promised), or this
          // deregisters the call first and a later pause finds nothing to stop.
          val pauseAnswer = synchronized(callLock) {
            val answer = pausingTasks.remove(taskId)
            activeDownloads.remove(taskId, call)
            resumableTasks.remove(taskId)
            answer
          }
          response.close()
          if (pauseAnswer != null) {
            if (!pauseAnswer) discardPartial(destinationPath)
            return
          }
          if (keptBytesExist && transient) {
            onInterrupted("HTTP error: ${response.code} ${response.message}", true)
          } else {
            onError("HTTP error: ${response.code} ${response.message}")
          }
          return
        }

        // 206 continues the .part, but only a range that starts where the .part ends, runs to the
        // end of the file, and names that file's length: one that matches the length stored with
        // the validator, when the pause recorded one. Anything else would splice or truncate it.
        // A `*` total (a middlebox capping ranges) names no length, so it never continues a .part.
        var rangeTotal = -1L
        if (response.code == 206) {
          val range = response.header("Content-Range")?.let { contentRangePattern.find(it) }
          val first = range?.groupValues?.get(1)?.toLongOrNull()
          val last = range?.groupValues?.get(2)?.toLongOrNull()
          rangeTotal = range?.groupValues?.get(3)?.toLongOrNull() ?: -1L
          val continuesPart = ResumeValidation.rangeContinuesPart(
            resumeOffset, first, last, rangeTotal, savedTotalBytes, overlap
          )
          if (!continuesPart) {
            if (resumeOffset > 0) {
              startOver("range did not continue the partial file")
            } else {
              response.close()
              activeDownloads.remove(taskId, call)
              onError("Unexpected partial response")
            }
            return
          }
        }
        // A 200 to a Range request is the server sending the whole file again (no range support,
        // or If-Range found it changed), so the .part starts over.
        val appending = response.code == 206
        val startOffset = if (appending) resumeOffset else 0L

        val bodyLength = response.body?.contentLength() ?: -1L
        val validator = if (appending) savedValidator else ResumeValidation.ifRangeValidator(
          response.header("ETag"), response.header("Last-Modified")
        )
        val responseResumable =
          appending ||
            (response.header("Accept-Ranges") == "bytes" && bodyLength > 0 && validator != null)
        if (responseResumable) {
          resumableTasks.add(taskId)
        } else {
          resumableTasks.remove(taskId)
        }

        // The counter below is not a measurement: if the .part changed size since the offset was
        // captured (a racing discard, another writer's last buffer), appending would splice on
        // a wrong boundary while the counter still claims the whole file. Start over instead.
        if (appending && partFile.length() != resumeOffset) {
          startOver("partial file changed size before resume")
          return
        }

        // A pause or cancel landing between the gate at the top and here: opening the writer
        // would truncate the .part a pause promised to keep. The resumability decision above
        // has already been taken from this response, so stopForCancel's keep/discard uses it.
        if (call.isCanceled()) {
          response.close()
          stopForCancel()
          return
        }

        var totalBytes = -1L
        try {
          totalBytes = when {
            appending && rangeTotal > 0 -> rangeTotal
            bodyLength > 0 -> startOffset + bodyLength
            else -> -1L
          }
          val inputStream = response.body?.byteStream()

          if (inputStream == null) {
            response.close()
            // A pause can land between the gate above and here; its answer must hold even
            // though this response carried no body to write.
            if (call.isCanceled()) {
              stopForCancel()
              return
            }
            resumableTasks.remove(taskId)
            activeDownloads.remove(taskId, call)
            onError("Failed to get response body")
            return
          }

          // Create destination directory if needed
          val destDir = destFile.parentFile
          if (destDir != null && !destDir.exists()) {
            destDir.mkdirs()
          }

          // A date validator cannot tell two versions of a file written in the same second
          // apart, so a date-validated resume proves the .part with the bytes themselves: the
          // response was asked to repeat the last `overlap` bytes already on disk, and only an
          // identical copy may be appended to. Nothing has been truncated yet, so a mismatch
          // (or a pause here) still leaves the old .part whole.
          if (appending && overlap > 0) {
            val serverBytes = ByteArray(overlap.toInt())
            val tailComplete = readFully(inputStream, serverBytes)
            if (call.isCanceled()) {
              response.close()
              stopForCancel()
              return
            }
            if (!tailComplete ||
              !ResumeValidation.tailMatches(serverBytes, readTail(partFile, resumeOffset, overlap))
            ) {
              startOver("server bytes do not match the partial file")
              return
            }
          }

          // The old validator goes before the .part is truncated, and the new one is written
          // inside the same lock: a pause answered after this transition must never claim bytes
          // that a failed validator write is about to discard.
          // Opened under callLock, re-checking the cancel a pause sets: a pause that lands while
          // this response is processed must not have the .part it promised truncated here.
          val outputStream = synchronized(callLock) {
            if (call.isCanceled()) {
              null
            } else {
              if (!appending) {
                // The old file is replaced from here: withdraw its verdict until the new
                // validator is durably written, so pause can only report what is on disk.
                validatorFile.delete()
                resumableTasks.remove(taskId)
              }
              val stream = java.io.FileOutputStream(partFile, appending)
              writerOpened = true
              if (!appending && responseResumable && validator != null) {
                try {
                  writeValidator(destinationPath, validator, bodyLength)
                  resumableTasks.add(taskId)
                } catch (e: IOException) {
                  validatorFile.delete()
                }
              }
              if (!appending && resumeOffset > 0) {
                // The bytes JS last heard about are gone. Queued while the pause lock is
                // held, so a pause (which takes it) is only answered after this event: it
                // can never keep a percentage that no longer exists on disk.
                onProgress(0, totalBytes)
              }
              stream
            }
          }
          if (outputStream == null) {
            response.close()
            stopForCancel()
            return
          }
          val buffer = ByteArray(8192)
          var bytesWritten = startOffset
          var lastProgressUpdate = System.currentTimeMillis()

          inputStream.use { input ->
            outputStream.use { output ->
              var bytes = input.read(buffer)
              while (bytes >= 0) {
                // Check if download was cancelled
                if (call.isCanceled()) {
                  Log.d(TAG, "Download cancelled: taskId=$taskId")
                  stopForCancel()
                  return
                }

                output.write(buffer, 0, bytes)
                bytesWritten += bytes

                // Throttle progress updates to every 500ms
                val now = System.currentTimeMillis()
                if (now - lastProgressUpdate >= 500) {
                  onProgress(bytesWritten, totalBytes)
                  lastProgressUpdate = now
                }

                bytes = input.read(buffer)
              }
              // One sync per completed transfer, before the rename: writes are unbuffered, so
              // this only orders the tail against the rename across a power loss. A process
              // death needs neither -- the kernel keeps the data either way.
              if (!call.isCanceled()) {
                output.fd.sync()
              }
            }
          }

          // Send final progress update
          onProgress(bytesWritten, totalBytes)

          // The loop only sees a cancel after a read that returned data, and a pause can land
          // once the last bytes are in. Completion commits here, under the lock a pause takes:
          // either the pause finds the call (and this callback keeps its bytes instead of
          // moving a file the module would then discard) or this deregisters it first (and the
          // pause answers "failed" while the completion below stands).
          val committed = synchronized(callLock) {
            if (call.isCanceled()) {
              false
            } else {
              activeDownloads.remove(taskId, call)
              true
            }
          }
          if (!committed) {
            Log.d(TAG, "Download cancelled before it was moved into place: taskId=$taskId")
            stopForCancel()
            return
          }

          // A body that ended short of its length is not the file.
          if (totalBytes > 0 && bytesWritten != totalBytes) {
            Log.e(TAG, "Download ended early: taskId=$taskId, $bytesWritten of $totalBytes bytes")
            partFile.delete()
            validatorFile.delete()
            resumableTasks.remove(taskId)
            activeDownloads.remove(taskId, call)
            onError("Download ended before the whole file arrived")
            return
          }

          // Measured, not counted: the file that is about to be renamed must actually be the
          // whole file, whatever the counter accumulated while writing it.
          if (totalBytes > 0 && partFile.length() != totalBytes) {
            Log.e(TAG, "Download file size mismatch: taskId=$taskId, ${partFile.length()} of $totalBytes bytes")
            partFile.delete()
            validatorFile.delete()
            resumableTasks.remove(taskId)
            activeDownloads.remove(taskId, call)
            onError("Downloaded file is not the whole file")
            return
          }

          if (destFile.exists()) {
            destFile.delete()
          }
          resumableTasks.remove(taskId)
          if (!partFile.renameTo(destFile)) {
            Log.e(TAG, "Failed to move completed file into place: taskId=$taskId")
            partFile.delete()
            validatorFile.delete()
            activeDownloads.remove(taskId, call)
            onError("Failed to move completed file into place")
            return
          }
          // Only after the bytes are in place: a process death before the rename leaves the
          // complete .part with its validator, which the next resume can still continue, instead
          // of a complete .part nothing knows the file of.
          validatorFile.delete()

          Log.d(TAG, "Download completed: taskId=$taskId, bytes=$bytesWritten")
          activeDownloads.remove(taskId, call)
          onComplete(destinationPath)

        } catch (e: Exception) {
          Log.e(TAG, "Error during download: taskId=$taskId, error=${e.message}", e)
          // Every exit owns the response: paths that throw before the streams are opened
          // (the overlap read, the directory) would otherwise leave its connection held.
          response.close()
          // A cancelled call usually ends here, its read failing, rather than at the loop's check.
          if (call.isCanceled()) {
            stopForCancel()
            return
          }
          activeDownloads.remove(taskId, call)
          // The connection dropped mid-body. When the bytes so far can be continued, the .part
          // holds every byte written (the stream is closed by now) and the validator says which
          // file they are from: keep both. When they cannot (a transcode), the download still
          // becomes a pause -- resuming starts it over, as a tapped pause of the same stream
          // does -- instead of a failure that deletes its card. A fixed-length response cut
          // short has nothing to continue, so it stays the failure it was.
          if (isConnectionLoss(e)) {
            val kept = resumableTasks.remove(taskId) && partFile.exists() && validatorFile.exists()
            if (!kept) {
              partFile.delete()
              validatorFile.delete()
            } else {
              Log.w(TAG, "Connection lost, keeping the partial file: taskId=$taskId")
            }
            if (ResumeValidation.pausesAfterConnectionLoss(kept, totalBytes)) {
              onInterrupted(e.message ?: "Connection lost", kept)
            } else {
              onError(e.message ?: "Download interrupted")
            }
            return
          }
          resumableTasks.remove(taskId)

          // Clean up partial file
          try {
            partFile.delete()
            validatorFile.delete()
          } catch (deleteError: Exception) {
            Log.e(TAG, "Failed to delete partial file: ${deleteError.message}")
          }

          onError(e.message ?: "Download failed")
        }
        } finally {
          writerClosed.countDown()
          writers.remove(destinationPath, writerClosed)
        }
      }
      })
    } catch (e: Exception) {
      // enqueue itself refused the call: no callback will ever count this latch down, and the
      // registered call would otherwise keep the task looking active forever.
      synchronized(callLock) {
        activeDownloads.remove(taskId, call)
      }
      resumableTasks.remove(taskId)
      writerClosed.countDown()
      writers.remove(destinationPath, writerClosed)
      throw e
    }
  }

  fun cancelDownload(taskId: Int) {
    Log.d(TAG, "Cancelling download: taskId=$taskId")
    synchronized(callLock) {
      activeDownloads.remove(taskId)?.cancel()
    }
  }

  /**
   * Stops the transfer and keeps its .part file when the server allows a Range resume. Returns
   * null when there is no such transfer, otherwise whether the bytes so far are kept.
   */
  fun pauseDownload(taskId: Int): Boolean? {
    synchronized(callLock) {
      val call = activeDownloads.remove(taskId) ?: return null
      Log.d(TAG, "Pausing download: taskId=$taskId")
      // Before the response arrives this is not known yet, and reads as not kept; a .part an
      // earlier pause left is still there for the next resume.
      val kept = resumableTasks.contains(taskId)
      // Recorded before the cancel: the callback that runs because of it reads this answer.
      pausingTasks[taskId] = kept
      call.cancel()
      return kept
    }
  }

  /** Removes what a paused download left on disk. */
  fun discardPartial(destinationPath: String) {
    partFileFor(destinationPath).delete()
    validatorFileFor(destinationPath).delete()
  }

  /**
   * Whether a resume would continue what is on disk: the .part and the validator saying which
   * file its bytes belong to. Same condition as the resume offset, without a transfer.
   */
  fun hasContinuablePartial(destinationPath: String): Boolean {
    return partFileFor(destinationPath).exists() &&
      readValidator(destinationPath).validator.isNotEmpty()
  }

  /** Reads exactly [buffer].size bytes from [input]; false when the stream ends first. */
  private fun readFully(input: java.io.InputStream, buffer: ByteArray): Boolean {
    var read = 0
    while (read < buffer.size) {
      val count = input.read(buffer, read, buffer.size - read)
      if (count < 0) return false
      read += count
    }
    return true
  }

  /** The [length] bytes of [file] ending at [offset], or null when they cannot be read. */
  private fun readTail(file: File, offset: Long, length: Long): ByteArray? {
    return try {
      java.io.RandomAccessFile(file, "r").use { random ->
        if (random.length() < offset) {
          null
        } else {
          random.seek(offset - length)
          val bytes = ByteArray(length.toInt())
          random.readFully(bytes)
          bytes
        }
      }
    } catch (e: IOException) {
      null
    }
  }

  fun cancelAllDownloads() {
    Log.d(TAG, "Cancelling all downloads")
    synchronized(callLock) {
      activeDownloads.values.forEach { it.cancel() }
      activeDownloads.clear()
    }
  }

  fun hasActiveDownloads(): Boolean {
    return activeDownloads.isNotEmpty()
  }

  private companion object {
    // Bounds a resume's wait for the paused writer, which closes within one read of the cancel.
    const val WRITER_CLOSE_TIMEOUT_SECONDS = 5L
  }
}
