package com.ocopuslabs.capacitor.print

import android.Manifest
import android.os.Build
import android.os.SystemClock
import android.util.Base64
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * `OcopusPrint` (NAT-05): see packages/capacitor-print/src/definitions.ts
 * for the JS contract. Bytes in, nothing else: the layout is `@ocopus/print`
 * in the web app, so this plugin never formats a ticket.
 *
 * Jobs run on one queue per physical printer (in order, never interleaved),
 * and different printers print side by side, so a KOT to the kitchen and a
 * receipt at the counter don't wait for each other.
 *
 * Permissions: only BLUETOOTH_CONNECT (Android 12+, "Nearby devices"), asked
 * when someone adds a Bluetooth printer. No BLUETOOTH_SCAN and no location:
 * the app lists printers already paired in system settings and never scans.
 * LAN needs INTERNET only; USB asks per device through UsbManager.
 */
@CapacitorPlugin(
    name = "OcopusPrint",
    permissions = [
        Permission(alias = OcopusPrintPlugin.BLUETOOTH, strings = [Manifest.permission.BLUETOOTH_CONNECT]),
    ],
)
class OcopusPrintPlugin : Plugin() {
    private lateinit var lan: LanTransport
    private lateinit var bluetooth: BluetoothTransport
    private lateinit var usb: UsbTransport
    private lateinit var sunmi: SunmiPrinter
    private val queues = ConcurrentHashMap<String, ExecutorService>()
    private val discovery: ExecutorService = Executors.newSingleThreadExecutor()

    override fun load() {
        lan = LanTransport()
        bluetooth = BluetoothTransport(context)
        usb = UsbTransport(context)
        sunmi = SunmiPrinter(context)
    }

    override fun handleOnDestroy() {
        bluetooth.closeAll()
        queues.values.forEach { it.shutdown() }
        discovery.shutdown()
    }

    // ── Availability and discovery ──────────────────────────────────────

    @PluginMethod
    fun availability(call: PluginCall) {
        discovery.execute {
            call.resolve(
                JSObject()
                    .put("lan", true)
                    .put("bluetooth", bluetooth.available())
                    .put("bluetoothPermission", bluetoothGranted())
                    .put("usb", usb.available())
                    .put("sunmi", sunmi.connect() != null)
                    .put("imin", IminDetector.detected(context)),
            )
        }
    }

    @PluginMethod
    fun discover(call: PluginCall) {
        val transport = call.getString("transport")
        discovery.execute {
            try {
                val list = JSArray()
                when (transport) {
                    "bluetooth" -> {
                        if (!bluetoothGranted()) {
                            throw PrintException("PRINTER_PERMISSION", "Allow Nearby devices to list Bluetooth printers.")
                        }
                        bluetooth.bonded().forEach {
                            list.put(
                                printer(
                                    JSObject().put("transport", "bluetooth").put("address", it.address),
                                    it.name,
                                    it.address,
                                ),
                            )
                        }
                    }
                    "usb" -> usb.list().forEach {
                        list.put(
                            printer(
                                JSObject().put("transport", "usb").put("vendorId", it.vendorId).put("productId", it.productId),
                                it.name,
                                "%04x:%04x".format(it.vendorId, it.productId),
                                needsPermission = !it.hasPermission,
                            ),
                        )
                    }
                    "sunmi" -> if (sunmi.connect() != null) {
                        list.put(printer(JSObject().put("transport", "sunmi"), "Built-in printer", "Sunmi"))
                    }
                    // Detected, but the iMin SDK isn't wired (see IminDetector): offer USB instead.
                    "imin", "lan" -> Unit
                    else -> throw PrintException("PRINTER_BAD_TARGET", "Unknown transport.")
                }
                call.resolve(JSObject().put("printers", list))
            } catch (e: Exception) {
                fail(call, e)
            }
        }
    }

    // ── Access ──────────────────────────────────────────────────────────

    @PluginMethod
    fun requestAccess(call: PluginCall) {
        val target = target(call) ?: return
        when (target) {
            is PrintTarget.Bluetooth -> requestBluetooth(call)
            is PrintTarget.Usb -> usb.requestPermission(target) { granted ->
                call.resolve(JSObject().put("granted", granted))
            }
            else -> call.resolve(JSObject().put("granted", true))
        }
    }

    private fun requestBluetooth(call: PluginCall) {
        if (bluetoothGranted()) {
            call.resolve(JSObject().put("granted", true))
            return
        }
        requestPermissionForAlias(BLUETOOTH, call, "bluetoothPermissionResult")
    }

    @PermissionCallback
    private fun bluetoothPermissionResult(call: PluginCall) {
        call.resolve(JSObject().put("granted", bluetoothGranted()))
    }

    /** Below Android 12 Bluetooth is an install-time permission. */
    private fun bluetoothGranted(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.S || getPermissionState(BLUETOOTH) == PermissionState.GRANTED

    // ── Print and status ────────────────────────────────────────────────

    @PluginMethod
    fun write(call: PluginCall) {
        val target = target(call) ?: return
        val data = try {
            Base64.decode(call.getString("data").orEmpty(), Base64.DEFAULT)
        } catch (e: IllegalArgumentException) {
            call.reject("data must be base64", "PRINTER_BAD_DATA", e)
            return
        }
        if (data.isEmpty()) {
            call.reject("Nothing to print", "PRINTER_BAD_DATA")
            return
        }
        if (target is PrintTarget.Bluetooth && !bluetoothGranted()) {
            call.reject("Allow Nearby devices to print over Bluetooth.", "PRINTER_PERMISSION")
            return
        }
        queue(target).execute {
            val started = SystemClock.elapsedRealtime()
            try {
                when (target) {
                    is PrintTarget.Lan -> lan.write(target, data)
                    is PrintTarget.Bluetooth -> bluetooth.write(target, data)
                    is PrintTarget.Usb -> usb.write(target, data)
                    PrintTarget.Sunmi -> sunmi.write(data)
                    PrintTarget.Imin -> throw PrintException(
                        "PRINTER_UNAVAILABLE",
                        "iMin built-in printing isn't supported yet. Add it as a USB printer.",
                    )
                }
                call.resolve(
                    JSObject().put("bytes", data.size).put("ms", SystemClock.elapsedRealtime() - started),
                )
            } catch (e: Exception) {
                fail(call, e)
            }
        }
    }

    @PluginMethod
    fun status(call: PluginCall) {
        val target = target(call) ?: return
        queue(target).execute {
            try {
                val result = when (target) {
                    is PrintTarget.Lan -> statusJson(lan.status(target), null)
                    is PrintTarget.Bluetooth -> {
                        if (!bluetoothGranted()) throw PrintException("PRINTER_PERMISSION", "Allow Nearby devices first.")
                        statusJson(bluetooth.status(target), null)
                    }
                    is PrintTarget.Usb -> usb.status(target)?.let { statusJson(it, null) }
                        ?: offline(if (usb.list().any { it.vendorId == target.vendorId && it.productId == target.productId }) "Allow access to the USB printer." else "The USB printer isn't plugged in.")
                    PrintTarget.Sunmi -> {
                        val s = sunmi.connect()
                        if (s == null) offline("This device has no Sunmi printer.")
                        else {
                            val code = s.updatePrinterState()
                            statusJson(sunmiStatus(code), sunmiMessage(code), online = code in listOf(1, 2, 4, 6))
                        }
                    }
                    PrintTarget.Imin -> offline("iMin built-in printing isn't supported yet.")
                }
                call.resolve(result)
            } catch (e: PrintException) {
                if (e.code == "PRINTER_UNREACHABLE") call.resolve(offline(e.message)) else fail(call, e)
            } catch (e: Exception) {
                fail(call, e)
            }
        }
    }

    // ── Helpers ─────────────────────────────────────────────────────────

    private fun target(call: PluginCall): PrintTarget? {
        val t = call.getObject("target")
        val parsed = t?.let {
            PrintTarget.parse(
                transport = it.optString("transport", ""),
                host = it.optString("host", "").ifEmpty { null },
                port = if (it.has("port")) it.optInt("port") else null,
                address = it.optString("address", "").ifEmpty { null },
                vendorId = if (it.has("vendorId")) it.optInt("vendorId") else null,
                productId = if (it.has("productId")) it.optInt("productId") else null,
            )
        }
        if (parsed == null) call.reject("Invalid printer target", "PRINTER_BAD_TARGET")
        return parsed
    }

    private fun queue(target: PrintTarget): ExecutorService =
        queues.getOrPut(target.key) { Executors.newSingleThreadExecutor() }

    private fun printer(target: JSObject, name: String, detail: String?, needsPermission: Boolean = false) =
        JSObject()
            .put("target", target)
            .put("name", name)
            .put("detail", detail ?: JSObject.NULL)
            .put("needsPermission", needsPermission)

    private fun statusJson(s: EscPos.Status, message: String?, online: Boolean = true): JSObject {
        val problem = message ?: when {
            s.paperOut == true -> "The printer is out of paper."
            s.coverOpen == true -> "The printer cover is open."
            else -> null
        }
        return JSObject()
            .put("online", online)
            .put("paperOut", s.paperOut ?: JSObject.NULL)
            .put("coverOpen", s.coverOpen ?: JSObject.NULL)
            .put("message", problem ?: JSObject.NULL)
    }

    private fun offline(message: String?) = JSObject()
        .put("online", false)
        .put("paperOut", JSObject.NULL)
        .put("coverOpen", JSObject.NULL)
        .put("message", message ?: "The printer can't be reached.")

    private fun fail(call: PluginCall, e: Exception) {
        when (e) {
            is PrintException -> call.reject(e.message, e.code, e)
            is SecurityException -> call.reject("Permission missing for this printer.", "PRINTER_PERMISSION", e)
            is IOException -> call.reject("The printer stopped answering.", "PRINTER_WRITE_FAILED", e)
            else -> call.reject(e.message ?: "Printing failed.", "PRINTER_FAILED", e)
        }
    }

    companion object {
        const val BLUETOOTH = "bluetooth"
    }
}
