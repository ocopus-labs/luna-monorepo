package com.ocopuslabs.capacitor.print

import java.io.OutputStream

/** Byte-level helpers shared by the transports. Pure, so they're unit tested. */
object EscPos {
    /**
     * `DLE EOT 2` (offline cause: cover) then `DLE EOT 4` (roll paper sensor).
     * Real-time commands: the printer answers even mid-job, one byte each.
     */
    val STATUS_QUERY = byteArrayOf(0x10, 0x04, 0x02, 0x10, 0x04, 0x04)

    data class Status(val coverOpen: Boolean?, val paperOut: Boolean?)

    /** A real-time status byte has bit 1 and bit 4 set, bits 0 and 7 clear. */
    private fun valid(b: Int) = (b and 0x93) == 0x12

    /**
     * Decodes the answers to [STATUS_QUERY]. `null` fields mean the printer
     * didn't answer that query (many clones don't), not "fine".
     */
    fun parseStatus(reply: ByteArray): Status {
        val offline = reply.getOrNull(0)?.toInt()?.and(0xff)?.takeIf(::valid)
        val paper = reply.getOrNull(1)?.toInt()?.and(0xff)?.takeIf(::valid)
        return Status(
            coverOpen = offline?.let { (it and 0x04) != 0 },
            // Bits 5–6: roll paper end detected.
            paperOut = paper?.let { (it and 0x60) != 0 },
        )
    }

    /** Splits a job into writes of at most [size] bytes (Bluetooth SPP and USB bulk need small writes). */
    fun chunks(data: ByteArray, size: Int): List<ByteArray> {
        require(size > 0) { "chunk size must be positive" }
        if (data.isEmpty()) return emptyList()
        return (data.indices step size).map { data.copyOfRange(it, minOf(it + size, data.size)) }
    }

    /**
     * Writes [data] in chunks with a pause between them, so a cheap
     * Bluetooth printer's small buffer doesn't overflow and drop bytes.
     */
    fun writeChunked(out: OutputStream, data: ByteArray, size: Int, pauseMs: Long, sleep: (Long) -> Unit = Thread::sleep) {
        val parts = chunks(data, size)
        parts.forEachIndexed { i, part ->
            out.write(part)
            out.flush()
            if (pauseMs > 0 && i < parts.lastIndex) sleep(pauseMs)
        }
    }
}
