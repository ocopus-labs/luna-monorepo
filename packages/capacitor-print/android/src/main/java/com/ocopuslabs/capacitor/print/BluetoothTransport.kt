package com.ocopuslabs.capacitor.print

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.os.SystemClock
import java.io.IOException
import java.util.UUID

/**
 * Bluetooth Classic SPP (RFCOMM): most cheap 58 mm printers. The caller has
 * checked the permission (BLUETOOTH_CONNECT on Android 12+; the install-time
 * BLUETOOTH below), hence the lint suppressions.
 *
 * - Printers are paired in system settings; the app lists bonded devices.
 *   It never scans, so it needs neither BLUETOOTH_SCAN nor location.
 * - Connect: secure SPP socket, then insecure, then the hidden
 *   `createRfcommSocket(1)` (RFCOMM channel 1) that many clones only answer on.
 * - Writes are chunked with a short pause: small printer buffers drop bytes.
 * - The socket stays open for [idleMs] after a job, so a KOT and its receipt
 *   don't each pay the 1–2 s connect (G3: KOT under a second).
 */
@SuppressLint("MissingPermission")
class BluetoothTransport(
    private val context: Context,
    private val chunkSize: Int = 512,
    private val chunkPauseMs: Long = 15,
    private val idleMs: Long = 20_000,
) {
    private class Held(val socket: BluetoothSocket, var lastUsed: Long)

    private val held = HashMap<String, Held>()

    private val adapter: BluetoothAdapter?
        get() = context.getSystemService(BluetoothManager::class.java)?.adapter

    fun available(): Boolean = adapter != null

    fun enabled(): Boolean = adapter?.isEnabled == true

    data class Device(val name: String, val address: String, val looksLikePrinter: Boolean)

    /** Paired devices, printers (major class Imaging) first. */
    fun bonded(): List<Device> {
        val a = adapter ?: return emptyList()
        if (!a.isEnabled) throw PrintException("PRINTER_BLUETOOTH_OFF", "Bluetooth is off.")
        return a.bondedDevices.orEmpty()
            .filter { it.type != BluetoothDevice.DEVICE_TYPE_LE }
            .map {
                Device(
                    name = it.name ?: it.address,
                    address = it.address,
                    looksLikePrinter = it.bluetoothClass?.majorDeviceClass == BluetoothClass.Device.Major.IMAGING,
                )
            }
            .sortedWith(compareByDescending<Device> { it.looksLikePrinter }.thenBy { it.name })
    }

    @Synchronized
    fun write(target: PrintTarget.Bluetooth, data: ByteArray) {
        closeIdle()
        val socket = socketFor(target)
        try {
            EscPos.writeChunked(socket.outputStream, data, chunkSize, chunkPauseMs)
            held[target.address]?.lastUsed = SystemClock.elapsedRealtime()
        } catch (e: IOException) {
            // A held socket the printer dropped (power cycle, out of range): one fresh try.
            drop(target.address)
            val fresh = socketFor(target)
            try {
                EscPos.writeChunked(fresh.outputStream, data, chunkSize, chunkPauseMs)
                held[target.address]?.lastUsed = SystemClock.elapsedRealtime()
            } catch (again: IOException) {
                drop(target.address)
                throw PrintException("PRINTER_WRITE_FAILED", "The Bluetooth printer stopped answering.", again)
            }
        }
    }

    /** Online when it connects; Bluetooth printers rarely report paper over SPP. */
    @Synchronized
    fun status(target: PrintTarget.Bluetooth): EscPos.Status {
        socketFor(target)
        return EscPos.Status(coverOpen = null, paperOut = null)
    }

    @Synchronized
    fun closeAll() {
        held.keys.toList().forEach(::drop)
    }

    private fun socketFor(target: PrintTarget.Bluetooth): BluetoothSocket {
        held[target.address]?.let { if (it.socket.isConnected) return it.socket else drop(target.address) }
        val a = adapter ?: throw PrintException("PRINTER_UNAVAILABLE", "This device has no Bluetooth.")
        if (!a.isEnabled) throw PrintException("PRINTER_BLUETOOTH_OFF", "Bluetooth is off.")
        val device = try {
            a.getRemoteDevice(target.address)
        } catch (e: IllegalArgumentException) {
            throw PrintException("PRINTER_NOT_FOUND", "That Bluetooth address isn't valid.", e)
        }
        val socket = connect(device)
        held[target.address] = Held(socket, SystemClock.elapsedRealtime())
        return socket
    }

    private fun connect(device: BluetoothDevice): BluetoothSocket {
        val attempts: List<() -> BluetoothSocket> = listOf(
            { device.createRfcommSocketToServiceRecord(SPP) },
            { device.createInsecureRfcommSocketToServiceRecord(SPP) },
            {
                device.javaClass
                    .getMethod("createRfcommSocket", Int::class.javaPrimitiveType)
                    .invoke(device, 1) as BluetoothSocket
            },
        )
        var last: Throwable? = null
        for (make in attempts) {
            var socket: BluetoothSocket? = null
            try {
                socket = make()
                socket.connect()
                return socket
            } catch (e: Throwable) {
                last = e
                runCatching { socket?.close() }
            }
        }
        throw PrintException(
            "PRINTER_UNREACHABLE",
            "Couldn't connect to ${device.name ?: device.address}. Is it on and paired?",
            last,
        )
    }

    private fun closeIdle() {
        val now = SystemClock.elapsedRealtime()
        held.filterValues { now - it.lastUsed > idleMs }.keys.forEach(::drop)
    }

    private fun drop(address: String) {
        held.remove(address)?.let { runCatching { it.socket.close() } }
    }

    private companion object {
        /** The Serial Port Profile service class. */
        val SPP: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    }
}
