package com.ocopuslabs.capacitor.device

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The session token, encrypted at rest (native-apps-brief §4.3).
 *
 * An AES-256-GCM key is generated inside the Android Keystore and can't be
 * exported; only the ciphertext and IV sit in app-private SharedPreferences
 * (the app sets `allowBackup=false` and excludes its data from device
 * transfer, so neither leaves the device). If the Keystore key is lost or
 * invalidated (a restore onto another device, some OEM lock-screen resets),
 * decryption fails and the token is dropped: the user signs in again.
 */
internal class TokenVault(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    @Synchronized
    fun get(): String? {
        val ct = prefs.getString(KEY_CT, null) ?: return null
        val iv = prefs.getString(KEY_IV, null) ?: return null
        // Perf PR 5 (plan §2.6.5): the token is decrypted once, not on every
        // request. The cache is keyed on the ciphertext, so a new token, a
        // cleared one or another instance's write is never answered from it.
        // Callers still gate release (`OfflineVault.checkTokenRelease`).
        cached?.let { (cachedCt, token) -> if (cachedCt == ct) return token }
        return try {
            val key = keyStore().getKey(ALIAS, null) as? SecretKey
            if (key == null) {
                clear()
                return null
            }
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, decode(iv)))
            cipher.updateAAD(AAD)
            String(cipher.doFinal(decode(ct)), Charsets.UTF_8).also { cached = ct to it }
        } catch (e: Exception) {
            // Invalidated key or tampered ciphertext: forget it, sign in again.
            clear()
            null
        }
    }

    @Synchronized
    fun set(token: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(AAD)
        val ct = SignatureFormat.base64(cipher.doFinal(token.toByteArray(Charsets.UTF_8)))
        val ok = prefs.edit()
            .putString(KEY_CT, ct)
            .putString(KEY_IV, SignatureFormat.base64(cipher.iv))
            .commit()
        check(ok) { "could not persist the session token" }
        cached = ct to token
    }

    @Synchronized
    fun clear() {
        cached = null
        prefs.edit().remove(KEY_CT).remove(KEY_IV).commit()
    }

    /** Whether a sealed token is stored, without decrypting it (cold start, main thread). */
    fun hasCiphertext(): Boolean = prefs.contains(KEY_CT) && prefs.contains(KEY_IV)

    private fun key(): SecretKey {
        (keyStore().getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return generator.generateKey()
    }

    private fun decode(value: String): ByteArray = java.util.Base64.getDecoder().decode(value)

    companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val PREFS = "ocopus.device.vault"
        private const val ALIAS = "ocopus.session.aes.v1"
        private const val KEY_CT = "session.ct"
        private const val KEY_IV = "session.iv"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val TAG_BITS = 128
        private val AAD = "ocopus-session-token-v1".toByteArray(Charsets.UTF_8)

        /** The decrypted token and the ciphertext it came from, process-wide. */
        @Volatile
        private var cached: Pair<String, String>? = null

        /** Drop the decrypted copy (the app locked or went to the background). */
        fun forgetCached() {
            cached = null
        }

        @Volatile
        private var store: KeyStore? = null

        /**
         * The loaded Android Keystore, once per process (perf plan §2.6.5): a
         * `load(null)` per call was a binder round trip on every request.
         */
        fun keyStore(): KeyStore =
            store ?: synchronized(this) {
                store ?: KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }.also { store = it }
            }
    }
}
