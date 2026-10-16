package com.ocopuslabs.capacitor.hub

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.InetSocketAddress

/** Discovery: what `NsdManager` resolves, and the mDNS → last → typed order (the Windows `candidates`). */
class HubDiscoveryTest {
    private val hub = "3f0c9e2a-hub-device"
    private fun ip(s: String) = InetAddress.getByName(s)
    private fun sock(s: String, port: Int = Hub.PORT) = InetSocketAddress(ip(s), port)
    private val txt = mapOf("did" to hub.toByteArray(), "v" to "1".toByteArray())

    @Test
    fun `accepts the hub's own record on a private address`() {
        // NsdServiceInfo.getServiceType() comes back with dots around it on some versions.
        for (type in listOf("_luna-hub._tcp", "._luna-hub._tcp", "_luna-hub._tcp.", "_luna-hub._tcp.local.", null)) {
            assertEquals(type.toString(), listOf(sock("192.168.1.20")), NsdRecords.accept(type, txt, listOf(ip("192.168.1.20")), Hub.PORT, hub))
        }
        assertEquals(
            listOf(sock("10.0.0.9", 47801), sock("172.16.4.2", 47801)),
            NsdRecords.accept("_luna-hub._tcp", txt, listOf(ip("10.0.0.9"), ip("172.16.4.2"), ip("10.0.0.9")), 47801, hub),
        )
    }

    @Test
    fun `refuses another hub, a missing TXT, another service, public or IPv6 addresses and bad ports`() {
        assertTrue(NsdRecords.accept("_luna-hub._tcp", mapOf("did" to "someone-else".toByteArray()), listOf(ip("192.168.1.20")), Hub.PORT, hub).isEmpty())
        assertTrue(NsdRecords.accept("_luna-hub._tcp", emptyMap(), listOf(ip("192.168.1.20")), Hub.PORT, hub).isEmpty())
        assertTrue(NsdRecords.accept("_luna-hub._tcp", mapOf("did" to null), listOf(ip("192.168.1.20")), Hub.PORT, hub).isEmpty())
        assertTrue(NsdRecords.accept("_ipp._tcp", txt, listOf(ip("192.168.1.20")), Hub.PORT, hub).isEmpty())
        assertTrue(NsdRecords.accept("_luna-hub._tcp", txt, listOf(ip("8.8.8.8"), ip("fe80::1"), ip("127.0.0.1")), Hub.PORT, hub).isEmpty())
        assertTrue(NsdRecords.accept("_luna-hub._tcp", txt, listOf(ip("192.168.1.20")), 0, hub).isEmpty())
        // TXT keys are case-insensitive in DNS-SD.
        assertEquals(1, NsdRecords.accept("_luna-hub._tcp", mapOf("DID" to hub.toByteArray()), listOf(ip("192.168.1.20")), Hub.PORT, hub).size)
    }

    @Test
    fun `typed addresses get the hub port and must be private (or loopback)`() {
        assertEquals(sock("192.168.1.20"), HubAddresses.parse("192.168.1.20"))
        assertEquals(sock("10.0.0.9", 47801), HubAddresses.parse(" 10.0.0.9:47801 "))
        assertEquals(sock("169.254.3.4"), HubAddresses.parse("169.254.3.4"))
        assertEquals(sock("127.0.0.1", 47811), HubAddresses.parse("127.0.0.1:47811"))
        for (bad in listOf("8.8.8.8", "hub.example.in", "luna-hub.local", "192.168.1", "192.168.1.300", "192.168.1.20:0", "192.168.1.20:99999", "172.32.0.1", "", null, "[::1]:47800")) {
            assertNull(bad, HubAddresses.parse(bad))
        }
    }

    @Test
    fun `candidates go mdns, then last, then typed, without repeats`() {
        val m = sock("192.168.1.20")
        assertEquals(
            listOf(m to HubSource.MDNS, sock("192.168.1.30") to HubSource.TYPED),
            HubAddresses.candidates(listOf(m), "192.168.1.20:47800", "192.168.1.30"),
        )
        assertEquals(HubSource.LAST, HubAddresses.candidates(emptyList(), "192.168.1.21", null)[0].second)
        assertTrue(HubAddresses.candidates(emptyList(), "8.8.8.8", "garbage").isEmpty())
        assertEquals("192.168.1.20:47800", HubAddresses.format(m))
    }
}
