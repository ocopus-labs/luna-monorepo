package com.ocopuslabs.capacitor.print

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import androidx.core.content.ContextCompat

/**
 * USB OTG printers (a tablet on a counter with a USB receipt printer):
 * `UsbManager`, the printer-class (or vendor-specific) interface's bulk OUT
 * endpoint. Android asks the person once per device for access
 * ([requestPermission]); a job without it fails `PRINTER_PERMISSION`.
 */
class UsbTransport(private val context: Context) {
    private val manager: UsbManager?
        get() = context.getSystemService(UsbManager::class.java)

    fun available(): Boolean =
        context.packageManager.hasSystemFeature(PackageManager.FEATURE_USB_HOST) && manager != null

    data class Device(
        val name: String,
        val vendorId: Int,
        val productId: Int,
        val hasPermission: Boolean,
    )

    /** Attached devices with a printer-like bulk OUT interface. */
    fun list(): List<Device> {
        val m = manager ?: return emptyList()
        return m.deviceList.values.filter { printerInterface(it) != null }.map {
            Device(
                name = listOfNotNull(it.manufacturerName, it.productName).joinToString(" ").ifBlank { "USB printer" },
                vendorId = it.vendorId,
                productId = it.productId,
                hasPermission = m.hasPermission(it),
            )
        }
    }

    /** Shows Android's "Allow access" prompt; [done] gets the answer. */
    fun requestPermission(target: PrintTarget.Usb, done: (Boolean) -> Unit) {
        val m = manager ?: return done(false)
        val device = find(target) ?: return done(false)
        if (m.hasPermission(device)) return done(true)
        val action = "${context.packageName}.OCOPUS_USB_PERMISSION"
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                if (intent.action != action) return
                runCatching { context.unregisterReceiver(this) }
                done(intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false))
            }
        }
        ContextCompat.registerReceiver(context, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
        // UsbManager fills the extras in, so the intent must be mutable; it's
        // explicit (our own package) as Android 14 requires for that.
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val pending = PendingIntent.getBroadcast(context, 0, Intent(action).setPackage(context.packageName), flags)
        m.requestPermission(device, pending)
    }

    fun write(target: PrintTarget.Usb, data: ByteArray) {
        val m = manager ?: throw PrintException("PRINTER_UNAVAILABLE", "This device has no USB host.")
        val device = find(target) ?: throw PrintException("PRINTER_NOT_FOUND", "The USB printer isn't plugged in.")
        if (!m.hasPermission(device)) {
            throw PrintException("PRINTER_PERMISSION", "Allow access to the USB printer first.")
        }
        val (iface, out) = printerInterface(device)
            ?: throw PrintException("PRINTER_NOT_FOUND", "That USB device isn't a printer.")
        val conn = m.openDevice(device) ?: throw PrintException("PRINTER_UNREACHABLE", "Couldn't open the USB printer.")
        try {
            if (!conn.claimInterface(iface, true)) {
                throw PrintException("PRINTER_UNREACHABLE", "Another app is using the USB printer.")
            }
            for (part in EscPos.chunks(data, CHUNK)) {
                val sent = conn.bulkTransfer(out, part, part.size, TIMEOUT_MS)
                if (sent < 0) throw PrintException("PRINTER_WRITE_FAILED", "The USB printer stopped answering.")
            }
        } finally {
            runCatching { conn.releaseInterface(iface) }
            conn.close()
        }
    }

    fun status(target: PrintTarget.Usb): EscPos.Status? {
        val m = manager ?: return null
        val device = find(target) ?: return null
        return if (m.hasPermission(device)) EscPos.Status(null, null) else null
    }

    fun hasPermission(target: PrintTarget.Usb): Boolean =
        find(target)?.let { manager?.hasPermission(it) } == true

    private fun find(target: PrintTarget.Usb): UsbDevice? =
        manager?.deviceList?.values?.firstOrNull { it.vendorId == target.vendorId && it.productId == target.productId }

    private fun printerInterface(device: UsbDevice): Pair<UsbInterface, UsbEndpoint>? {
        for (i in 0 until device.interfaceCount) {
            val iface = device.getInterface(i)
            if (iface.interfaceClass != UsbConstants.USB_CLASS_PRINTER &&
                iface.interfaceClass != UsbConstants.USB_CLASS_VENDOR_SPEC
            ) continue
            for (e in 0 until iface.endpointCount) {
                val ep = iface.getEndpoint(e)
                if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK && ep.direction == UsbConstants.USB_DIR_OUT) {
                    return iface to ep
                }
            }
        }
        return null
    }

    private companion object {
        const val CHUNK = 16 * 1024
        const val TIMEOUT_MS = 5000
    }
}
