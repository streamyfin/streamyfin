package expo.modules.backgrounddownloader

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.ProviderException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * AES-GCM with a key that never leaves the Android Keystore. The key does not ask for an unlocked
 * device: the queue goes on with the screen locked.
 */
internal class KeystoreSecretBox : SecretBox {
  override var renewals = 0
    private set

  override fun seal(text: String): String? = guarded("encrypt") {
    try {
      encrypt(key() ?: newKey(), text)
    } catch (e: GeneralSecurityException) {
      // A key the system has given up on. What it sealed is lost, what comes next need not be.
      encrypt(newKey(), text)
    }
  }

  override fun open(sealed: String): String? = guarded("decrypt") {
    val bytes = Base64.decode(sealed, Base64.NO_WRAP)
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES))
    String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES))
  }

  private fun encrypt(key: SecretKey, text: String): String {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    // Without an IV: the Keystore refuses one that is not its own.
    cipher.init(Cipher.ENCRYPT_MODE, key)
    return Base64.encodeToString(cipher.iv + cipher.doFinal(text.toByteArray()), Base64.NO_WRAP)
  }

  private fun key(): SecretKey? =
    KeyStore.getInstance(KEYSTORE).apply { load(null) }.getKey(ALIAS, null) as? SecretKey

  /** Replaces the key that has this name. */
  private fun newKey(): SecretKey =
    KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply {
      init(
        KeyGenParameterSpec.Builder(
          ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(KEY_BITS)
          .build()
      )
    }.generateKey().also { renewals++ }

  private inline fun guarded(what: String, work: () -> String): String? = try {
    work()
  } catch (e: GeneralSecurityException) {
    unusable(what, e)
  } catch (e: ProviderException) {
    // How a Keystore that does not answer shows.
    unusable(what, e)
  } catch (e: IllegalArgumentException) {
    unusable(what, e)
  }

  private fun unusable(what: String, error: Exception): String? {
    Log.w(TAG, "Could not $what an address: ${error.javaClass.simpleName}")
    return null
  }

  private companion object {
    const val TAG = "KeystoreSecretBox"
    const val KEYSTORE = "AndroidKeyStore"
    const val ALIAS = "expo.modules.backgrounddownloader.queue"
    const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val KEY_BITS = 256
    const val TAG_BITS = 128
    const val IV_BYTES = 12
  }
}
