package com.ocopuslabs.capacitor.device

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

/**
 * The wire format against the API verifier's rules (TAURI-03
 * `verifyDeviceSignature`: base64 SPKI DER key, base64url 64-byte P1363
 * signature over the UTF-8 payload). The JVM's `SHA256withECDSA` produces the
 * same ASN.1 DER the Android Keystore does, and `SHA256withECDSAinP1363Format`
 * is the JVM's own raw-format verifier, so a round trip here is the contract.
 */
class SignatureFormatTest {
    private val payload = listOf(
        "ocopus-device-v1",
        "0b5c4a52-6d3f-4c1e-9a1e-2b1c3d4e5f60",
        "1791900000000",
        "GET",
        "/api/v1/business/b1/pos/menu",
    ).joinToString("\n")

    @Test
    fun derSignaturesConvertToRawThatVerifies() {
        val gen = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }
        // Many keys and signatures, so r/s with a high bit (DER pads a 0x00)
        // and short r/s (DER drops leading zeros) both come up.
        repeat(200) {
            val pair = gen.generateKeyPair()
            val der = Signature.getInstance("SHA256withECDSA").run {
                initSign(pair.private)
                update(payload.toByteArray(Charsets.UTF_8))
                sign()
            }
            val raw = SignatureFormat.derToRaw(der)
            assertEquals(64, raw.size)

            val wire = SignatureFormat.base64Url(raw)
            assertFalse(wire.contains('=') || wire.contains('+') || wire.contains('/'))

            // What the API does with the headers it receives.
            val spki = Base64.getDecoder().decode(SignatureFormat.base64(pair.public.encoded))
            val publicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(spki))
            val ok = Signature.getInstance("SHA256withECDSAinP1363Format").run {
                initVerify(publicKey)
                update(payload.toByteArray(Charsets.UTF_8))
                verify(Base64.getUrlDecoder().decode(wire))
            }
            assertTrue(ok)
        }
    }

    @Test
    fun padsShortIntegersAndStripsSignPadding() {
        // r = 0x01 (one byte), s = 0x80 followed by 31 bytes (DER adds a 0x00).
        val r = byteArrayOf(0x01)
        val s = byteArrayOf(0x00) + ByteArray(32) { if (it == 0) 0x80.toByte() else 0x11 }
        val der = byteArrayOf(0x30, (2 + r.size + 2 + s.size).toByte(), 0x02, r.size.toByte()) +
            r + byteArrayOf(0x02, s.size.toByte()) + s
        val raw = SignatureFormat.derToRaw(der)
        assertArrayEquals(ByteArray(31) + r, raw.copyOfRange(0, 32))
        assertArrayEquals(s.copyOfRange(1, 33), raw.copyOfRange(32, 64))
    }

    @Test
    fun rejectsMalformedSignatures() {
        assertThrows(IllegalArgumentException::class.java) { SignatureFormat.derToRaw(byteArrayOf()) }
        assertThrows(IllegalArgumentException::class.java) {
            SignatureFormat.derToRaw(byteArrayOf(0x31, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01))
        }
        // Trailing garbage after the sequence.
        assertThrows(IllegalArgumentException::class.java) {
            SignatureFormat.derToRaw(byteArrayOf(0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01, 0x00))
        }
        // An INTEGER longer than the curve allows.
        val long = ByteArray(34) { 0x7f }
        assertThrows(IllegalArgumentException::class.java) {
            SignatureFormat.derToRaw(
                byteArrayOf(0x30, (2 + long.size + 3).toByte(), 0x02, long.size.toByte()) + long +
                    byteArrayOf(0x02, 0x01, 0x01),
            )
        }
    }

    @Test
    fun webViewMajorParsing() {
        assertEquals(141, WebViewGate.majorOf("141.0.7390.122"))
        assertEquals(0, WebViewGate.majorOf(null))
        assertEquals(0, WebViewGate.majorOf("beta"))
        assertTrue(WebViewGate.isSupported(111))
        assertTrue(WebViewGate.isSupported(0))
        assertFalse(WebViewGate.isSupported(110))
    }
}
