package com.ocopuslabs.capacitor.print

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.net.ServerSocket
import kotlin.concurrent.thread

class PrintTargetTest {
    @Test
    fun parsesEachTransport() {
        assertEquals(PrintTarget.Lan("192.168.1.50", 9100), PrintTarget.parse("lan", host = " 192.168.1.50 ", port = 9100))
        assertEquals(PrintTarget.Lan("printer.local", 9100), PrintTarget.parse("lan", host = "printer.local"))
        assertEquals(PrintTarget.Bluetooth("66:22:B3:01:02:03"), PrintTarget.parse("bluetooth", address = "66:22:b3:01:02:03"))
        assertEquals(PrintTarget.Usb(0x0416, 0x5011), PrintTarget.parse("usb", vendorId = 0x0416, productId = 0x5011))
        assertEquals(PrintTarget.Sunmi, PrintTarget.parse("sunmi"))
        assertEquals(PrintTarget.Imin, PrintTarget.parse("imin"))
    }

    @Test
    fun rejectsBadTargets() {
        assertNull(PrintTarget.parse("lan", host = "", port = 9100))
        assertNull(PrintTarget.parse("lan", host = "a b", port = 9100))
        assertNull(PrintTarget.parse("lan", host = "10.0.0.1", port = 70000))
        assertNull(PrintTarget.parse("bluetooth", address = "66:22:B3"))
        assertNull(PrintTarget.parse("usb", vendorId = 0, productId = 1))
        assertNull(PrintTarget.parse("serial"))
        assertNull(PrintTarget.parse(null))
    }

    @Test
    fun queueKeyIsPerPhysicalPrinter() {
        assertEquals(PrintTarget.Lan("Printer.local", 9100).key, PrintTarget.Lan("printer.local", 9100).key)
        assertTrue(PrintTarget.Lan("10.0.0.1", 9100).key != PrintTarget.Lan("10.0.0.1", 9101).key)
    }
}

class EscPosTest {
    @Test
    fun chunksCoverEveryByteInOrder() {
        val data = ByteArray(1300) { it.toByte() }
        val parts = EscPos.chunks(data, 512)
        assertEquals(listOf(512, 512, 276), parts.map { it.size })
        assertArrayEquals(data, parts.reduce { a, b -> a + b })
        assertEquals(emptyList<ByteArray>(), EscPos.chunks(ByteArray(0), 512))
    }

    @Test
    fun writeChunkedPausesBetweenChunksOnly() {
        val out = ByteArrayOutputStream()
        val sleeps = mutableListOf<Long>()
        EscPos.writeChunked(out, ByteArray(1100) { 7 }, 512, 15) { sleeps += it }
        assertEquals(1100, out.size())
        assertEquals(listOf(15L, 15L), sleeps)
    }

    @Test
    fun decodesRealTimeStatus() {
        // 0x12 = fixed bits only: cover closed, paper present.
        assertEquals(EscPos.Status(coverOpen = false, paperOut = false), EscPos.parseStatus(byteArrayOf(0x12, 0x12)))
        // Cover open (bit 2) and paper end (bits 5-6).
        assertEquals(EscPos.Status(coverOpen = true, paperOut = true), EscPos.parseStatus(byteArrayOf(0x16, 0x72)))
        // Near end only (bits 2-3 of DLE EOT 4) is not "out".
        assertEquals(false, EscPos.parseStatus(byteArrayOf(0x12, 0x1e)).paperOut)
        // No answer, or garbage: unknown, not fine.
        assertEquals(EscPos.Status(null, null), EscPos.parseStatus(ByteArray(0)))
        assertEquals(EscPos.Status(null, null), EscPos.parseStatus(byteArrayOf(0xff.toByte(), 0x00)))
    }

    @Test
    fun mapsSunmiStates() {
        assertEquals(EscPos.Status(coverOpen = false, paperOut = true), sunmiStatus(4))
        assertEquals(EscPos.Status(coverOpen = true, paperOut = false), sunmiStatus(6))
        assertEquals(EscPos.Status(null, null), sunmiStatus(505))
        assertNull(sunmiMessage(1))
        assertEquals("The printer is out of paper.", sunmiMessage(4))
    }
}

/** The LAN transport against a local socket that captures the bytes (what the 9100 mock does). */
class LanTransportTest {
    @Test
    fun sendsTheWholeJobAndReadsStatus() {
        ServerSocket(0).use { server ->
            val received = ByteArrayOutputStream()
            val job = ByteArray(10_000) { (it % 251).toByte() }
            val reader = thread {
                server.accept().use { s -> s.getInputStream().copyTo(received) }
            }
            LanTransport().write(PrintTarget.Lan("127.0.0.1", server.localPort), job)
            reader.join(5000)
            assertArrayEquals(job, received.toByteArray())

            val answerer = thread {
                server.accept().use { s ->
                    val query = ByteArray(6)
                    var n = 0
                    while (n < 6) n += s.getInputStream().read(query, n, 6 - n)
                    assertArrayEquals(EscPos.STATUS_QUERY, query)
                    s.getOutputStream().write(byteArrayOf(0x12, 0x72))
                    s.getOutputStream().flush()
                }
            }
            val status = LanTransport().status(PrintTarget.Lan("127.0.0.1", server.localPort))
            answerer.join(5000)
            assertEquals(EscPos.Status(coverOpen = false, paperOut = true), status)
        }
    }

    @Test
    fun unreachablePrinterIsAPrintException() {
        val port = ServerSocket(0).use { it.localPort }
        val error = runCatching { LanTransport(connectTimeoutMs = 500).write(PrintTarget.Lan("127.0.0.1", port), byteArrayOf(1)) }
            .exceptionOrNull()
        assertTrue(error is PrintException)
        assertEquals("PRINTER_UNREACHABLE", (error as PrintException).code)
    }
}
