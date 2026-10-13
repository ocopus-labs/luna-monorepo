package com.ocopuslabs.capacitor.device

import java.util.Base64

/**
 * Encodings the API's device verifier expects (TAURI-03,
 * apps/api/src/lib/auth/device-auth.ts):
 *
 * - public key: base64 (standard alphabet, padded) SPKI DER, which is what
 *   `PublicKey.getEncoded()` returns for an EC key;
 * - signature: base64url (no padding) of the raw IEEE P1363 `r||s`, 32 bytes
 *   each for P-256. Android's `SHA256withECDSA` returns ASN.1 DER
 *   (`SEQUENCE { INTEGER r, INTEGER s }`), so it is converted here. The API
 *   would also take DER, but the web client and the API tests use raw, and
 *   one format on the wire keeps the contract simple.
 *
 * Pure JVM code (no Android imports) so it is unit-tested off-device.
 */
object SignatureFormat {
    /** P-256 coordinate / scalar size in bytes. */
    const val P256_SIZE = 32

    fun base64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    fun base64Url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    /** ASN.1 DER ECDSA signature to raw `r||s`, each left-padded to [size] bytes. */
    fun derToRaw(der: ByteArray, size: Int = P256_SIZE): ByteArray {
        var i = 0
        fun readByte(): Int {
            require(i < der.size) { "truncated DER signature" }
            return der[i++].toInt() and 0xff
        }
        fun readLength(): Int {
            val first = readByte()
            if (first < 0x80) return first
            val count = first and 0x7f
            require(count in 1..2) { "unsupported DER length" }
            var len = 0
            repeat(count) { len = (len shl 8) or readByte() }
            return len
        }
        fun readInteger(): ByteArray {
            require(readByte() == 0x02) { "expected INTEGER" }
            val len = readLength()
            require(len in 1..(size + 1) && i + len <= der.size) { "bad INTEGER length" }
            var value = der.copyOfRange(i, i + len)
            i += len
            // Strip the sign-padding zero DER adds when the high bit is set.
            while (value.size > size && value[0] == 0.toByte()) value = value.copyOfRange(1, value.size)
            require(value.size <= size) { "INTEGER longer than the curve size" }
            return ByteArray(size - value.size) + value
        }

        require(readByte() == 0x30) { "expected SEQUENCE" }
        val seqLen = readLength()
        require(i + seqLen == der.size) { "trailing bytes after the DER signature" }
        val r = readInteger()
        val s = readInteger()
        require(i == der.size) { "trailing bytes in the DER sequence" }
        return r + s
    }
}
