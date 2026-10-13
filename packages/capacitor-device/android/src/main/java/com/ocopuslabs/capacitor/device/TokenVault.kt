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
        return try {
            val key = keyStore().getKey(ALIAS, null) as? SecretKey
            if (key == null) {
                clear()
                return null
            }
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, decode(iv)))
            cipher.updateAAD(AAD)
            String(cipher.doFinal(decode(ct)), Charsets.UTF_8)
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
        val ct = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        val ok = prefs.edit()
            .putString(KEY_CT, SignatureFormat.base64(ct))
            .putString(KEY_IV, SignatureFormat.base64(cipher.iv))
            .commit()
        check(ok) { "could not persist the session token" }
    }

    @Synchronized
    fun clear() {
        prefs.edit().remove(KEY_CT).remove(KEY_IV).commit()
    }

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

        fun keyStore(): KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    }
}
