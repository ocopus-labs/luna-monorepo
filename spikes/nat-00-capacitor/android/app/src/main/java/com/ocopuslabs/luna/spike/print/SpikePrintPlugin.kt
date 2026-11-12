package com.ocopuslabs.luna.spike.print

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.os.Build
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
import com.ocopuslabs.luna.spike.Results
import org.json.JSONObject
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * NAT-00 print test: sends the golden ESC/POS ticket over one transport and
 * logs time and errors. Every method takes an optional `base64` payload;
 * without it the golden asset (public/__spike/golden/ticket.bin) is sent.
 */
@CapacitorPlugin(
    name = "SpikePrint",
    permissions = [Permission(alias = "bluetooth", strings = [Manifest.permission.BLUETOOTH_CONNECT])],
)
class SpikePrintPlugin : Plugin() {
    private val io = Executors.newSingleThreadExecutor()

    private fun golden(): ByteArray = context.assets.open("public/__spike/golden/ticket.bin").use { it.readBytes() }

    private fun payload(call: PluginCall): ByteArray =
        call.getString("base64")?.let { Base64.decode(it, Base64.DEFAULT) } ?: golden()

    private fun sha(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }

    private fun done(call: PluginCall, result: JSONObject) {
        result.put("ok", true)
        Results.append(context, "print", result)
        call.resolve(JSObject.fromJSONObject(result))
    }

    private fun fail(call: PluginCall, transport: String, e: Throwable, extra: JSONObject? = null) {
        val row = (extra ?: JSONObject()).put("transport", transport).put("ok", false)
            .put("error", "${e.javaClass.simpleName}: ${e.message}")
        Results.append(context, "print", row)
        call.resolve(JSObject.fromJSONObject(row))
    }

    @PluginMethod
    fun goldenInfo(call: PluginCall) {
        val g = golden()
        call.resolve(JSObject().put("bytes", g.size).put("sha256", sha(g)).put("vendorSdks", VendorPrinters.AVAILABLE))
    }

    @PluginMethod
    fun printLan(call: PluginCall) {
        val host = call.getString("host") ?: return call.reject("host is required")
        val port = call.getInt("port", 9100) ?: 9100
        val bytes = payload(call)
        io.execute {
            try {
                done(call, Transports.lan(host, port, bytes).put("sha256", sha(bytes)))
            } catch (e: Throwable) {
                fail(call, "lan", e, JSONObject().put("target", "$host:$port"))
            }
        }
    }

    private fun needsBtPermission() =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && getPermissionState("bluetooth") != PermissionState.GRANTED

    @SuppressLint("MissingPermission")
    @PluginMethod
    fun bondedDevices(call: PluginCall) {
        if (needsBtPermission()) return requestPermissionForAlias("bluetooth", call, "bondedAfterPermission")
        @Suppress("DEPRECATION")
        val adapter = BluetoothAdapter.getDefaultAdapter()
            ?: return call.resolve(JSObject().put("enabled", false).put("devices", JSArray()).put("error", "No Bluetooth adapter"))
        val list = JSArray()
        if (adapter.isEnabled) {
            for (d in adapter.bondedDevices) {
                val major = d.bluetoothClass?.majorDeviceClass ?: -1
                list.put(
                    JSObject().put("name", d.name ?: "").put("address", d.address).put("type", d.type)
                        // 0x0600 = imaging (printers report "imaging", sometimes "uncategorized")
                        .put("majorClass", major).put("looksLikePrinter", major == 0x0600 || major == 0x1F00),
                )
            }
        }
        call.resolve(JSObject().put("enabled", adapter.isEnabled).put("devices", list))
    }

    @PermissionCallback
    private fun bondedAfterPermission(call: PluginCall) {
        if (needsBtPermission()) call.reject("Bluetooth permission denied") else bondedDevices(call)
    }

    @PluginMethod
    fun printBluetooth(call: PluginCall) {
        if (needsBtPermission()) return requestPermissionForAlias("bluetooth", call, "printBtAfterPermission")
        val address = call.getString("address") ?: return call.reject("address is required")
        val bytes = payload(call)
        io.execute {
            try {
                done(call, Transports.bluetooth(address, bytes).put("sha256", sha(bytes)))
            } catch (e: Throwable) {
                fail(call, "bt-spp", e, JSONObject().put("target", address))
            }
        }
    }

    @PermissionCallback
    private fun printBtAfterPermission(call: PluginCall) {
        if (needsBtPermission()) call.reject("Bluetooth permission denied") else printBluetooth(call)
    }

    @PluginMethod
    fun printSunmi(call: PluginCall) {
        val bytes = payload(call)
        VendorPrinters.sunmi(context, bytes) { r ->
            r.put("sha256", sha(bytes))
            if (r.optBoolean("ok")) done(call, r) else {
                Results.append(context, "print", r)
                call.resolve(JSObject.fromJSONObject(r))
            }
        }
    }

    @PluginMethod
    fun printImin(call: PluginCall) {
        val bytes = payload(call)
        VendorPrinters.imin(context, bytes) { r ->
            r.put("sha256", sha(bytes))
            if (r.optBoolean("ok")) done(call, r) else {
                Results.append(context, "print", r)
                call.resolve(JSObject.fromJSONObject(r))
            }
        }
    }
}
