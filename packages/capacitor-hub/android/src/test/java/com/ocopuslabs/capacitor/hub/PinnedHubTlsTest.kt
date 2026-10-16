package com.ocopuslabs.capacitor.hub

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.security.KeyStore
import java.security.cert.CertificateException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/**
 * The pinned TLS to the hub (NAT-13, offline-write-brief §10.3): the hub's
 * registered key is accepted, nothing else is: not an impostor's self-signed
 * certificate, not a certificate from a CA the user installed, not TLS 1.2;
 * and `hello` must name the expected hub and business.
 */
class PinnedHubTlsTest {
    private val servers = ArrayList<MockWebServer>()
    private val biz = "biz-12345678"
    private val hubId = "dev-hub-0001"

    @After
    fun tearDown() = servers.forEach { it.shutdown() }

    private fun server(cert: HeldCertificate, vararg chain: java.security.cert.X509Certificate) =
        tlsServer(cert, *chain).also(servers::add)

    private fun hello(server: MockWebServer, hub: String = hubId, business: String = biz) =
        server.enqueue(MockResponse().setBody("""{"hubDeviceId":"$hub","businessId":"$business"}"""))

    private fun addr(server: MockWebServer) = InetSocketAddress(InetAddress.getByName("127.0.0.1"), server.port)

    @Test
    fun `accepts the hub's registered key and signs every request but hello`() {
        val hub = hubCert()
        val srv = server(hub)
        hello(srv)
        val creds = FakeCredentials()
        val link = HubLink.connect(addr(srv), biz, hubId, spkiOf(hub), HubRequestSigner(creds))
        val h = srv.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("/hub/v1/hello", h.path)
        assertEquals("luna-hub.local:${srv.port}", h.getHeader("Host"))
        assertNull(h.getHeader(HubRequestSigner.HEADER_SIG))
        assertEquals("TLSv1.3", h.handshake!!.tlsVersion.javaName)

        srv.enqueue(MockResponse().setResponseCode(202).setBody("""{"results":[]}"""))
        val body = """{"commands":[{"id":"c1"}]}"""
        val res = link.sendCommands(body)
        assertEquals(202, res.status)
        val r = srv.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("POST", r.method)
        assertEquals("/hub/v1/commands", r.path)
        assertEquals(body, r.body.readUtf8())
        val ts = r.getHeader(HubRequestSigner.HEADER_TS)!!
        assertEquals("dev-kds-0001", r.getHeader(HubRequestSigner.HEADER_DEVICE))
        assertTrue(
            verifies(
                creds.keyPair.public,
                "ocopus-device-v1\ndev-kds-0001\n$ts\nPOST\n/hub/v1/commands",
                r.getHeader(HubRequestSigner.HEADER_SIG)!!,
            ),
        )
    }

    @Test
    fun `refuses an impostor's self-signed certificate before any request`() {
        val registered = hubCert()
        val impostor = hubCert("luna-hub")
        val srv = server(impostor)
        hello(srv)
        val e = assertThrows(IOException::class.java) {
            HubLink.connect(addr(srv), biz, hubId, spkiOf(registered), HubRequestSigner(FakeCredentials()))
        }
        assertTrue(rootMessage(e).contains("HUB_UNTRUSTED"))
        assertEquals(0, srv.requestCount)
    }

    @Test
    fun `refuses a certificate from a CA the user installed, even one the platform would trust`() {
        val registered = hubCert()
        // A CA on the device (a user-installed one, or a corporate MITM box) …
        val ca = HeldCertificate.Builder().ecdsa256().certificateAuthority(0).commonName("Shop Wi-Fi CA").build()
        val leaf = HeldCertificate.Builder().ecdsa256().commonName("luna-hub.local")
            .addSubjectAlternativeName("luna-hub.local").signedBy(ca).build()
        // … which a CA-based trust manager does accept for this chain:
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setCertificateEntry("user-ca", ca.certificate)
        }
        val platform = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
            .trustManagers.filterIsInstance<X509TrustManager>().single()
        platform.checkServerTrusted(arrayOf(leaf.certificate, ca.certificate), "ECDHE_ECDSA")
        // The pin doesn't care about any CA:
        assertThrows(CertificateException::class.java) {
            PinnedHubTrustManager(spkiOf(registered)).checkServerTrusted(arrayOf(leaf.certificate, ca.certificate), "ECDHE_ECDSA")
        }
        val srv = server(leaf, ca.certificate)
        hello(srv)
        assertThrows(IOException::class.java) {
            HubLink.connect(addr(srv), biz, hubId, spkiOf(registered), HubRequestSigner(FakeCredentials()))
        }
        assertEquals(0, srv.requestCount)
    }

    @Test
    fun `the trust manager trusts nothing else either`() {
        val tm = PinnedHubTrustManager(spkiOf(hubCert()))
        assertEquals(0, tm.acceptedIssuers.size)
        assertThrows(CertificateException::class.java) { tm.checkServerTrusted(emptyArray(), "ECDHE_ECDSA") }
        assertThrows(CertificateException::class.java) { tm.checkServerTrusted(null, "ECDHE_ECDSA") }
        val hub = hubCert()
        assertThrows(CertificateException::class.java) { tm.checkClientTrusted(arrayOf(hub.certificate), "ECDHE_ECDSA") }
        // A non-EC key is refused even if someone pinned its bytes.
        val rsa = HeldCertificate.Builder().rsa2048().build()
        assertThrows(CertificateException::class.java) {
            PinnedHubTrustManager(rsa.keyPair.public.encoded).checkServerTrusted(arrayOf(rsa.certificate), "RSA")
        }
        PinnedHubTrustManager(spkiOf(hub)).checkServerTrusted(arrayOf(hub.certificate), "ECDHE_ECDSA")
    }

    @Test
    fun `the right key with the wrong identity is not this business's hub`() {
        val hub = hubCert()
        for ((h, b) in listOf("dev-other-0002" to biz, hubId to "biz-other-0000")) {
            val srv = server(hub)
            hello(srv, h, b)
            val e = assertThrows(HubException::class.java) {
                HubLink.connect(addr(srv), biz, hubId, spkiOf(hub), HubRequestSigner(FakeCredentials()))
            }
            assertEquals("HUB_UNTRUSTED", e.code)
        }
    }

    @Test
    fun `TLS 1_2 is refused (the hub speaks TLS 1_3 only)`() {
        val hub = hubCert()
        val srv = MockWebServer().also(servers::add)
        val base = HandshakeCertificates.Builder().heldCertificate(hub).build().sslSocketFactory()
        srv.useHttps(Tls12Only(base), false)
        srv.start(InetAddress.getByName("127.0.0.1"), 0)
        hello(srv)
        assertThrows(IOException::class.java) {
            HubLink.connect(addr(srv), biz, hubId, spkiOf(hub), HubRequestSigner(FakeCredentials()))
        }
    }

    @Test
    fun `a device that can't sign sends nothing past hello`() {
        val hub = hubCert()
        val srv = server(hub)
        hello(srv)
        val creds = FakeCredentials()
        val link = HubLink.connect(addr(srv), biz, hubId, spkiOf(hub), HubRequestSigner(creds))
        creds.canSign = false
        val e = assertThrows(HubException::class.java) { link.state() }
        assertEquals("HUB_NOT_PAIRED", e.code)
        assertEquals(1, srv.requestCount)
    }

    @Test
    fun `labels are only outlet labels`() {
        val hub = hubCert()
        val srv = server(hub)
        hello(srv)
        val link = HubLink.connect(addr(srv), biz, hubId, spkiOf(hub), HubRequestSigner(FakeCredentials()))
        srv.enqueue(MockResponse().setBody("""{"callLabel":"H12"}"""))
        assertEquals("H12", link.label("2026-10-17"))
        srv.enqueue(MockResponse().setBody("""{"callLabel":"A3"}"""))
        assertNull(link.label("2026-10-17"))
        srv.enqueue(MockResponse().setResponseCode(409).setBody("""{"code":"HUB_NOT_AUTHORITY"}"""))
        assertNull(link.label("2026-10-17"))
    }

    private fun rootMessage(e: Throwable): String {
        var t: Throwable? = e
        val out = StringBuilder()
        while (t != null) {
            out.append(t.message).append(' ')
            t = t.cause
        }
        return out.toString()
    }

    /** A server socket factory that only offers TLS 1.2. */
    private class Tls12Only(private val d: SSLSocketFactory) : SSLSocketFactory() {
        private fun wrap(s: java.net.Socket) = s.also { (it as SSLSocket).enabledProtocols = arrayOf("TLSv1.2") }
        override fun getDefaultCipherSuites(): Array<String> = d.defaultCipherSuites
        override fun getSupportedCipherSuites(): Array<String> = d.supportedCipherSuites
        override fun createSocket(s: java.net.Socket?, host: String?, port: Int, autoClose: Boolean) = wrap(d.createSocket(s, host, port, autoClose))
        override fun createSocket(host: String?, port: Int) = wrap(d.createSocket(host, port))
        override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int) =
            wrap(d.createSocket(host, port, localHost, localPort))
        override fun createSocket(host: InetAddress?, port: Int) = wrap(d.createSocket(host, port))
        override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int) =
            wrap(d.createSocket(address, port, localAddress, localPort))
    }
}
