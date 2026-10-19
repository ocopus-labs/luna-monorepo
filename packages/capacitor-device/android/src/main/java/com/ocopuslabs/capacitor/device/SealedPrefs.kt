package com.ocopuslabs.capacitor.device

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * [OfflineVault.Storage] in app-private SharedPreferences with every value
 * sealed by an AES-256-GCM key that never leaves the Android Keystore (the
 * same scheme as [TokenVault]). The entry name is bound as AAD, so a value
 * can't be moved to another entry. A value that no longer opens (invalidated
 * key, tampering) reads as absent: the person sets their PIN again online.
 */
internal class SealedPrefs(context: Context) : OfflineVault.Storage {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    @Synchronized
    override fun get(key: String): String? {
        val raw = prefs.getString(key, null) ?: return null
        val dot = raw.indexOf('.')
        if (dot <= 0) return null
        // Opened once per stored value (perf plan §2.6.5): the token release
        // check reads the session user on every request. Keyed on the sealed
        // text, so a write by any instance is never answered from the cache.
        opened[key]?.let { (sealed, value) -> if (sealed == raw) return value }
        return try {
            val secret = TokenVault.keyStore().getKey(ALIAS, null) as? SecretKey ?: return null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(TAG_BITS, decode(raw.substring(0, dot))))
            cipher.updateAAD(aad(key))
            String(cipher.doFinal(decode(raw.substring(dot + 1))), Charsets.UTF_8).also { opened[key] = raw to it }
        } catch (e: Exception) {
            null
        }
    }

    @Synchronized
    override fun put(key: String, value: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        cipher.updateAAD(aad(key))
        val ct = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val sealed = SignatureFormat.base64(cipher.iv) + "." + SignatureFormat.base64(ct)
        val ok = prefs.edit().putString(key, sealed).commit()
        check(ok) { "could not persist $key" }
        opened[key] = sealed to value
    }

    @Synchronized
    override fun remove(key: String) {
        opened.remove(key)
        prefs.edit().remove(key).commit()
    }

    private fun aad(key: String) = "ocopus-offline-v1:$key".toByteArray(Charsets.UTF_8)

    private fun secretKey(): SecretKey {
        (TokenVault.keyStore().getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, TokenVault.ANDROID_KEYSTORE)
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
        private const val PREFS = "ocopus.device.offline"
        private const val ALIAS = "ocopus.offline.aes.v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val TAG_BITS = 128

        /** Entry → (sealed text, opened value), process-wide. */
        private val opened = java.util.concurrent.ConcurrentHashMap<String, Pair<String, String>>()
    }
}
