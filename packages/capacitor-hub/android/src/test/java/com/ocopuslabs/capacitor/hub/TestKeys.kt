package com.ocopuslabs.capacitor.hub

import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okhttp3.mockwebserver.MockWebServer
import java.net.InetAddress
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.PublicKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

/** A credentials double with a real P-256 key (the Keystore key's algorithm). */
internal class FakeCredentials(
    var device: String? = "dev-kds-0001",
    var token: String? = "tok_123",
    var skew: Long = 0,
    val keyPair: KeyPair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair(),
) : HubCredentials {
    val signed = ArrayList<String>()
    var canSign = true

    override fun deviceId() = device

    override fun sessionToken() = token

    override fun sign(payload: String): String? {
        if (!canSign) return null
        signed += payload
        val s = Signature.getInstance("SHA256withECDSA")
        s.initSign(keyPair.private)
        s.update(payload.toByteArray(Charsets.UTF_8))
        // DER, as Android's Keystore returns it; the hub accepts DER and raw r||s.
        return Base64.getUrlEncoder().withoutPadding().encodeToString(s.sign())
    }

    override fun clockSkewMs() = skew
}

internal fun verifies(key: PublicKey, payload: String, sigB64Url: String): Boolean {
    val s = Signature.getInstance("SHA256withECDSA")
    s.initVerify(key)
    s.update(payload.toByteArray(Charsets.UTF_8))
    return s.verify(Base64.getUrlDecoder().decode(sigB64Url))
}

/** A self-signed P-256 certificate, as the hub makes over its device key. */
internal fun hubCert(name: String = "luna-hub"): HeldCertificate =
    HeldCertificate.Builder().ecdsa256().commonName(name).build()

/** A local TLS server presenting [cert] (and [chain] after it), on 127.0.0.1. */
internal fun tlsServer(cert: HeldCertificate, vararg chain: java.security.cert.X509Certificate): MockWebServer {
    val server = MockWebServer()
    val hs = HandshakeCertificates.Builder().heldCertificate(cert, *chain).build()
    server.useHttps(hs.sslSocketFactory(), false)
    server.start(InetAddress.getByName("127.0.0.1"), 0)
    return server
}

internal fun spkiOf(cert: HeldCertificate): ByteArray = cert.keyPair.public.encoded
