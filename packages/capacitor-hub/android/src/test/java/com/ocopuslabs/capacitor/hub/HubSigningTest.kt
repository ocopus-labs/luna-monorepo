package com.ocopuslabs.capacitor.hub

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

/** LAN requests are signed with the device key exactly as the Windows client and the API expect. */
class HubSigningTest {
    @Test
    fun `the payload is the domain's deviceSigningPayload, byte for byte`() {
        // packages/domain devices.ts: ["ocopus-device-v1", id, ts, METHOD, path].join("\n")
        assertEquals(
            "ocopus-device-v1\ndev_1\n1700000000000\nGET\n/hub/v1/ws",
            HubRequestSigner.payload("dev_1", "1700000000000", "get", "/hub/v1/ws"),
        )
    }

    @Test
    fun `headers carry the device id, a skew-corrected timestamp and a signature the hub verifies`() {
        val creds = FakeCredentials(device = "dev-kds-0001", skew = 42_000)
        val h = HubRequestSigner(creds) { 1_700_000_000_000 }.headers("POST", "/hub/v1/commands")!!
        assertEquals(listOf("x-ocopus-device", "x-ocopus-device-ts", "x-ocopus-device-sig"), h.keys.toList())
        assertEquals("dev-kds-0001", h["x-ocopus-device"])
        assertEquals("1700000042000", h["x-ocopus-device-ts"])
        val sig = h["x-ocopus-device-sig"]!!
        assertTrue(!sig.contains('=') && !sig.contains('+') && !sig.contains('/'))
        assertTrue(Base64.getUrlDecoder().decode(sig).isNotEmpty())
        assertTrue(
            verifies(creds.keyPair.public, "ocopus-device-v1\ndev-kds-0001\n1700000042000\nPOST\n/hub/v1/commands", sig),
        )
        // The bearer session never goes to the hub.
        assertTrue(h.keys.none { it.equals("authorization", ignoreCase = true) })
    }

    @Test
    fun `nothing to sign with, no headers`() {
        assertNull(HubRequestSigner(FakeCredentials(device = null)).headers("GET", "/hub/v1/state"))
        assertNull(HubRequestSigner(FakeCredentials(device = "")).headers("GET", "/hub/v1/state"))
        val creds = FakeCredentials().apply { canSign = false }
        assertNull(HubRequestSigner(creds).headers("GET", "/hub/v1/state"))
    }

    @Test
    fun `the trust list names the hub only when listed, live and P-256`() {
        val spki = Base64.getEncoder().encodeToString(FakeCredentials().keyPair.public.encoded)
        fun list(vararg devices: String) = """{"devices":[${devices.joinToString(",")}],"hubDeviceId":null}"""
        fun dev(id: String, hub: Boolean, revoked: Boolean, alg: String = "p256", key: String = spki) =
            """{"id":"$id","publicKey":"$key","keyAlgorithm":"$alg","isHub":$hub,"revoked":$revoked}"""
        val t = HubTrust.parse(list(dev("till", false, false), dev("hub", true, false)))
        assertEquals("hub", t.hubDeviceId)
        assertEquals(91, t.hubSpki!!.size)
        assertNull(HubTrust.parse(list(dev("hub", true, true))).hubDeviceId)
        assertNull(HubTrust.parse(list(dev("till", false, false))).hubDeviceId)
        val ed = HubTrust.parse(list(dev("hub", true, false, alg = "ed25519")))
        assertEquals("hub", ed.hubDeviceId)
        assertNull(ed.hubSpki)
        assertNull(HubTrust.parse(list(dev("hub", true, false, key = "bm90IGEga2V5"))).hubSpki)
        // A row without `revoked` is not trusted as the hub.
        assertNull(HubTrust.parse("""{"devices":[{"id":"hub","publicKey":"$spki","keyAlgorithm":"p256","isHub":true}]}""").hubDeviceId)
    }

    @Test
    fun `the trust list comes only from an https API origin`() {
        assertEquals("https://api.example.in", TrustClient.normaliseBase("https://API.example.in/"))
        assertEquals("http://localhost:3000", TrustClient.normaliseBase("http://localhost:3000"))
        for (bad in listOf("http://api.example.in", "https://api.example.in/v1", "https://u:p@api.example.in", "ftp://x")) {
            try {
                TrustClient.normaliseBase(bad)
                throw AssertionError("accepted $bad")
            } catch (e: IllegalArgumentException) {
                // refused
            }
        }
    }
}
