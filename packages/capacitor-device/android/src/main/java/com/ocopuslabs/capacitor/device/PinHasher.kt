package com.ocopuslabs.capacitor.device

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import org.bouncycastle.crypto.generators.Argon2BytesGenerator
import org.bouncycastle.crypto.params.Argon2Parameters

/**
 * Argon2id for device PINs (OFF-02c), as the PHC string the desktop app's
 * `argon2` crate writes too: `$argon2id$v=19$m=65536,t=3,p=1$<salt>$<hash>`
 * (unpadded standard base64). Verification reads the cost from the string,
 * so a cheaper test cost still verifies with the production code.
 */
internal class PinHasher(
    private val memoryKiB: Int = 64 * 1024,
    private val iterations: Int = 3,
    private val parallelism: Int = 1,
    private val random: SecureRandom = SecureRandom(),
) : OfflineVault.Hasher {
    override fun hash(pin: String): String {
        val salt = ByteArray(SALT_BYTES).also(random::nextBytes)
        val out = derive(pin, salt, memoryKiB, iterations, parallelism, HASH_BYTES)
        return listOf("", "argon2id", "v=19", "m=$memoryKiB,t=$iterations,p=$parallelism", b64(salt), b64(out))
            .joinToString(SEP)
    }

    override fun verify(pin: String, encoded: String): Boolean {
        val parts = encoded.split(SEP)
        // ["", "argon2id", "v=19", "m=..,t=..,p=..", salt, hash]
        if (parts.size != 6 || parts[1] != "argon2id" || parts[2] != "v=19") return false
        val cost = parts[3].split(',').associate {
            val kv = it.split('=')
            (kv.getOrNull(0) ?: "") to (kv.getOrNull(1)?.toIntOrNull() ?: -1)
        }
        val m = cost["m"] ?: return false
        val t = cost["t"] ?: return false
        val p = cost["p"] ?: return false
        if (m !in 8..(1 shl 20) || t !in 1..16 || p !in 1..16) return false
        val salt = unb64(parts[4]) ?: return false
        val expected = unb64(parts[5]) ?: return false
        if (expected.size !in 16..64) return false
        val actual = derive(pin, salt, m, t, p, expected.size)
        return MessageDigest.isEqual(actual, expected)
    }

    private fun derive(pin: String, salt: ByteArray, m: Int, t: Int, p: Int, length: Int): ByteArray {
        val params = Argon2Parameters.Builder(Argon2Parameters.ARGON2_id)
            .withVersion(Argon2Parameters.ARGON2_VERSION_13)
            .withMemoryAsKB(m)
            .withIterations(t)
            .withParallelism(p)
            .withSalt(salt)
            .build()
        val generator = Argon2BytesGenerator()
        generator.init(params)
        val out = ByteArray(length)
        generator.generateBytes(pin.toByteArray(Charsets.UTF_8), out)
        return out
    }

    private fun b64(bytes: ByteArray): String = Base64.getEncoder().withoutPadding().encodeToString(bytes)

    private fun unb64(s: String): ByteArray? = try {
        Base64.getDecoder().decode(s)
    } catch (e: IllegalArgumentException) {
        null
    }

    companion object {
        private const val SEP = "$"
        private const val SALT_BYTES = 16
        private const val HASH_BYTES = 32
    }
}
