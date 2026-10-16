package com.ocopuslabs.capacitor.hub

import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509ExtendedTrustManager

/**
 * The hub's registered key, and nothing else (offline-write-brief §10.3).
 *
 * The hub's TLS certificate is self-signed by its registered P-256 device key
 * (LAN-01: the CNG key signs the handshake). A client accepts the server only
 * when the leaf certificate's SubjectPublicKeyInfo is byte-for-byte the SPKI
 * the cloud lists for the hub in `devices/keys`; the TLS 1.3 handshake then
 * checks `CertificateVerify` with that same key, which proves the server
 * holds the registered private key. CA chains, names and validity dates are
 * ignored: no system CA, no user-installed CA and no network security config
 * can make another key acceptable (the platform's trust store is never
 * consulted). The Windows client's `PinnedHubKey`, rule for rule.
 */
class PinnedHubTrustManager(pinnedSpki: ByteArray) : X509ExtendedTrustManager() {
    private val pin: ByteArray = pinnedSpki.copyOf()

    init {
        require(pin.isNotEmpty()) { "no pinned key" }
    }

    @Throws(CertificateException::class)
    private fun check(chain: Array<out X509Certificate>?) {
        val leaf = chain?.firstOrNull() ?: throw CertificateException("HUB_UNTRUSTED: no certificate")
        if (leaf.publicKey.algorithm != "EC") throw CertificateException("HUB_UNTRUSTED: not a P-256 key")
        if (!MessageDigest.isEqual(leaf.publicKey.encoded, pin)) {
            throw CertificateException("HUB_UNTRUSTED: not the hub's registered key")
        }
    }

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) = check(chain)

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) = check(chain)

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) = check(chain)

    // The hub never asks clients for certificates; nothing to trust that way.
    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) =
        throw CertificateException("not a server")

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) =
        throw CertificateException("not a server")

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) =
        throw CertificateException("not a server")

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

    companion object {
        /** An SSL socket factory whose only trust is [trust]. TLS 1.3 is enforced by the connection spec. */
        fun socketFactory(trust: PinnedHubTrustManager): SSLSocketFactory {
            val ctx = SSLContext.getInstance("TLS")
            ctx.init(null, arrayOf(trust), SecureRandom())
            return ctx.socketFactory
        }
    }
}
