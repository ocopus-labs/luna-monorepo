package com.ocopuslabs.luna.spike.print

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothSocket
import android.os.SystemClock
import org.json.JSONObject
import java.net.InetSocketAddress
import java.net.Socket
import java.util.UUID

/**
 * Byte movers for the two generic transports. They only deliver bytes; the
 * golden ticket is built once (golden/build-golden.mjs) and shipped as an
 * asset, exactly as NAT-05 will move bytes built by client-core/print.
 *
 * "ms" is time to hand the bytes to the printer (socket closed cleanly). The
 * physical print time is what the tester notes by eye; built-in printers
 * report it (see VendorPrinters).
 */
object Transports {

    fun lan(host: String, port: Int, bytes: ByteArray, timeoutMs: Int = 5000): JSONObject {
        val t0 = SystemClock.elapsedRealtime()
        Socket().use { s ->
            s.tcpNoDelay = true
            s.soTimeout = timeoutMs
            s.connect(InetSocketAddress(host, port), timeoutMs)
            val tConnect = SystemClock.elapsedRealtime()
            val out = s.getOutputStream()
            out.write(bytes)
            out.flush()
            s.shutdownOutput()
            val tSent = SystemClock.elapsedRealtime()
            return JSONObject()
                .put("transport", "lan")
                .put("target", "$host:$port")
                .put("bytes", bytes.size)
                .put("connectMs", tConnect - t0)
                .put("ms", tSent - t0)
        }
    }

    private val SPP: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")

    /**
     * Bluetooth Classic SPP with the brief's fallback chain (§4.5 [12]):
     * secure RFCOMM -> insecure RFCOMM -> reflective createRfcommSocket(1).
     * Chunked writes (512 B, 20 ms apart) because cheap printers have tiny
     * buffers and drop bytes on a single big write.
     */
    @SuppressLint("MissingPermission")
    fun bluetooth(address: String, bytes: ByteArray, chunk: Int = 512, gapMs: Long = 20): JSONObject {
        @Suppress("DEPRECATION")
        val adapter = BluetoothAdapter.getDefaultAdapter() ?: throw IllegalStateException("No Bluetooth adapter")
        if (!adapter.isEnabled) throw IllegalStateException("Bluetooth is off")
        val device: BluetoothDevice = adapter.getRemoteDevice(address)
        adapter.cancelDiscovery()
        val t0 = SystemClock.elapsedRealtime()
        val attempts = mutableListOf<String>()
        val methods: List<Pair<String, () -> BluetoothSocket>> = listOf(
            "secure" to { device.createRfcommSocketToServiceRecord(SPP) },
            "insecure" to { device.createInsecureRfcommSocketToServiceRecord(SPP) },
            "channel1" to {
                device.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType).invoke(device, 1) as BluetoothSocket
            },
        )
        for ((name, make) in methods) {
            var socket: BluetoothSocket? = null
            try {
                socket = make()
                socket.connect()
                val tConnect = SystemClock.elapsedRealtime()
                val out = socket.outputStream
                var off = 0
                while (off < bytes.size) {
                    val n = minOf(chunk, bytes.size - off)
                    out.write(bytes, off, n)
                    out.flush()
                    off += n
                    if (off < bytes.size) Thread.sleep(gapMs)
                }
                val tSent = SystemClock.elapsedRealtime()
                // Closing straight away loses the tail on some printers.
                Thread.sleep(600)
                socket.close()
                attempts.add("$name: ok")
                return JSONObject()
                    .put("transport", "bt-spp")
                    .put("target", "${device.name ?: "?"} ($address)")
                    .put("method", name)
                    .put("attempts", attempts.joinToString("; "))
                    .put("bytes", bytes.size)
                    .put("connectMs", tConnect - t0)
                    .put("ms", tSent - t0)
            } catch (e: Exception) {
                attempts.add("$name: ${e.javaClass.simpleName}: ${e.message}")
                try {
                    socket?.close()
                } catch (_: Exception) {
                }
            }
        }
        throw IllegalStateException("All SPP methods failed: ${attempts.joinToString("; ")}")
    }
}
