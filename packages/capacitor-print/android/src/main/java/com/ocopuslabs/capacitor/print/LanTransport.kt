package com.ocopuslabs.capacitor.print

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException

/**
 * Raw TCP to a network printer (port 9100, "JetDirect"). The recommended
 * transport for kitchens (native-apps-brief §4.5). A socket per job: on a
 * LAN the connect is a few milliseconds, and a held socket would block other
 * tills sending to the same printer.
 */
class LanTransport(
    private val connectTimeoutMs: Int = 3000,
    private val ioTimeoutMs: Int = 5000,
) {
    fun write(target: PrintTarget.Lan, data: ByteArray) {
        open(target).use { socket ->
            val out = socket.getOutputStream()
            EscPos.writeChunked(out, data, CHUNK, 0)
            // Let the printer drain before the FIN; some close early otherwise.
            socket.shutdownOutput()
        }
    }

    /** Connect, then ask for cover/paper status; a printer that doesn't answer is just "online". */
    fun status(target: PrintTarget.Lan): EscPos.Status {
        open(target).use { socket ->
            socket.soTimeout = STATUS_TIMEOUT_MS
            socket.getOutputStream().apply {
                write(EscPos.STATUS_QUERY)
                flush()
            }
            val reply = ByteArray(2)
            var read = 0
            try {
                val input = socket.getInputStream()
                while (read < 2) {
                    val n = input.read(reply, read, 2 - read)
                    if (n < 0) break
                    read += n
                }
            } catch (_: SocketTimeoutException) {
                // No status support: fine.
            }
            return EscPos.parseStatus(reply.copyOf(read))
        }
    }

    private fun open(target: PrintTarget.Lan): Socket {
        val socket = Socket()
        try {
            socket.tcpNoDelay = true
            socket.soTimeout = ioTimeoutMs
            socket.setSoLinger(true, 2)
            socket.connect(InetSocketAddress(target.host, target.port), connectTimeoutMs)
            return socket
        } catch (e: IOException) {
            runCatching { socket.close() }
            throw PrintException(
                "PRINTER_UNREACHABLE",
                "Couldn't reach the printer at ${target.host}:${target.port}.",
                e,
            )
        }
    }

    private companion object {
        const val CHUNK = 4096
        const val STATUS_TIMEOUT_MS = 800
    }
}
