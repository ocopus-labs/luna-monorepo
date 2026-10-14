package com.ocopuslabs.capacitor.store

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The database key (tauri-offline-brief §3.11, native-apps-brief §4.4): 32
 * random bytes, wrapped with an AES-256-GCM key generated inside the Android
 * Keystore (never exportable). Only the wrapped bytes and IV sit in
 * app-private preferences; the app has `allowBackup=false` and excludes its
 * data from device transfer, so neither leaves the device.
 *
 * If the Keystore key is gone or invalidated (restored onto another device,
 * some OEM lock-screen resets) the old database can't be opened: `get`
 * returns null and the caller deletes it and starts fresh (it is a
 * disposable read cache, A1).
 */
internal class DbKeyVault(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    @Synchronized
    fun get(): ByteArray? {
        val ct = prefs.getString(KEY_CT, null) ?: return null
        val iv = prefs.getString(KEY_IV, null) ?: return null
        return try {
            val key = keyStore().getKey(ALIAS, null) as? SecretKey ?: return null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, decode(iv)))
            cipher.updateAAD(AAD)
            cipher.doFinal(decode(ct))
        } catch (e: Exception) {
            null
        }
    }

    /** A fresh random database key, wrapped and saved. */
    @Synchronized
    fun create(): ByteArray {
        val raw = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, wrappingKey())
        cipher.updateAAD(AAD)
        val ct = cipher.doFinal(raw)
        val ok = prefs.edit()
            .putString(KEY_CT, encode(ct))
            .putString(KEY_IV, encode(cipher.iv))
            .commit()
        check(ok) { "could not persist the store key" }
        return raw
    }

    @Synchronized
    fun clear() {
        prefs.edit().remove(KEY_CT).remove(KEY_IV).commit()
        try {
            keyStore().deleteEntry(ALIAS)
        } catch (e: Exception) {
            // Already gone.
        }
    }

    private fun wrappingKey(): SecretKey {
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

    private fun encode(b: ByteArray) = Base64.getEncoder().encodeToString(b)

    private fun decode(s: String) = Base64.getDecoder().decode(s)

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val PREFS = "ocopus.store.vault"
        private const val ALIAS = "ocopus.store.aes.v1"
        private const val KEY_CT = "db.ct"
        private const val KEY_IV = "db.iv"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val TAG_BITS = 128
        private val AAD = "ocopus-store-db-key-v1".toByteArray(Charsets.UTF_8)

        fun keyStore(): KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    }
}
