package com.ocopuslabs.luna.spike.print

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.imin.printer.INeoPrinterCallback
import com.imin.printer.InitPrinterCallback
import com.imin.printer.PrinterHelper
import com.sunmi.peripheral.printer.InnerPrinterCallback
import com.sunmi.peripheral.printer.InnerPrinterManager
import com.sunmi.peripheral.printer.InnerResultCallback
import com.sunmi.peripheral.printer.SunmiPrinterService
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Built-in printers through the vendors' public SDKs (pulled from Maven
 * Central / JitPack at build time; see app/build.gradle):
 *
 *  - Sunmi: com.sunmi:printerlibrary binds the system print service
 *    (woyou.aidlservice.jiuiv5) and sends raw ESC/POS with sendRAWData inside
 *    a transaction buffer; exitPrinterBufferWithCallback reports when the
 *    paper is actually printed, so "ms" here is real time-to-print.
 *  - iMin: IminPrinterLibrary 2.0 (PrinterHelper -> com.imin.printerservice),
 *    sendRAWData with a result callback. iMin documents SDK 2.0 for Android
 *    13+ devices; older (Android 11) units use SDK 1.0, which is not on a
 *    public repository: on those this transport reports the bind failure.
 */
object VendorPrinters {
    const val AVAILABLE = true
    private const val TIMEOUT_MS = 20_000L
    private val main = Handler(Looper.getMainLooper())

    private class Once(private val cb: (JSONObject) -> Unit) {
        private val fired = AtomicBoolean(false)
        operator fun invoke(r: JSONObject) {
            if (fired.compareAndSet(false, true)) cb(r)
        }
    }

    fun sunmi(ctx: Context, bytes: ByteArray, cb: (JSONObject) -> Unit) {
        val t0 = SystemClock.elapsedRealtime()
        val base = JSONObject().put("transport", "sunmi").put("bytes", bytes.size)
        val manager = InnerPrinterManager.getInstance()
        lateinit var conn: InnerPrinterCallback
        val once = Once { r ->
            try {
                manager.unBindService(ctx, conn)
            } catch (_: Exception) {
            }
            cb(r)
        }
        main.postDelayed({ once(JSONObject(base.toString()).put("ok", false).put("error", "timeout after ${TIMEOUT_MS} ms").put("ms", SystemClock.elapsedRealtime() - t0)) }, TIMEOUT_MS)
        conn = object : InnerPrinterCallback() {
            override fun onConnected(service: SunmiPrinterService) {
                val tBound = SystemClock.elapsedRealtime()
                try {
                    base.put("bindMs", tBound - t0)
                    base.put("hasPrinter", manager.hasPrinter(service))
                    base.put("printerState", service.updatePrinterState())
                    base.put("serviceVersion", runCatching { service.serviceVersion }.getOrNull() ?: "")
                    base.put("printerVersion", runCatching { service.printerVersion }.getOrNull() ?: "")
                    base.put("printerModel", runCatching { service.printerModal }.getOrNull() ?: "")
                    service.enterPrinterBuffer(true)
                    service.sendRAWData(bytes, null)
                    service.exitPrinterBufferWithCallback(true, object : InnerResultCallback() {
                        override fun onRunResult(isSuccess: Boolean) {}
                        override fun onReturnString(result: String?) {}
                        override fun onRaiseException(code: Int, msg: String?) {
                            once(JSONObject(base.toString()).put("ok", false).put("error", "raiseException $code: $msg").put("ms", SystemClock.elapsedRealtime() - t0))
                        }

                        override fun onPrintResult(code: Int, msg: String?) {
                            val ms = SystemClock.elapsedRealtime() - t0
                            once(JSONObject(base.toString()).put("ok", code == 0).put("printResult", code).put("message", msg ?: "")
                                .put("ms", ms).put("printMs", SystemClock.elapsedRealtime() - tBound))
                        }
                    })
                } catch (e: Exception) {
                    once(JSONObject(base.toString()).put("ok", false).put("error", "${e.javaClass.simpleName}: ${e.message}"))
                }
            }

            override fun onDisconnected() {}
        }
        try {
            val bound = manager.bindService(ctx, conn)
            if (!bound) once(JSONObject(base.toString()).put("ok", false).put("error", "bindService returned false: no Sunmi print service (woyou.aidlservice.jiuiv5) on this device"))
        } catch (e: Exception) {
            once(JSONObject(base.toString()).put("ok", false).put("error", "${e.javaClass.simpleName}: ${e.message}"))
        }
    }

    fun imin(ctx: Context, bytes: ByteArray, cb: (JSONObject) -> Unit) {
        val t0 = SystemClock.elapsedRealtime()
        val base = JSONObject().put("transport", "imin").put("bytes", bytes.size)
        val helper = PrinterHelper.getInstance()
        val once = Once { r ->
            try {
                helper.deInitPrinterService(ctx)
            } catch (_: Exception) {
            }
            cb(r)
        }
        main.postDelayed({ once(JSONObject(base.toString()).put("ok", false).put("error", "timeout after ${TIMEOUT_MS} ms (is com.imin.printerservice installed? SDK 2.0 needs a recent iMin firmware)").put("ms", SystemClock.elapsedRealtime() - t0)) }, TIMEOUT_MS)
        try {
            val started = helper.initPrinterService(ctx, object : InitPrinterCallback {
                override fun onConnected() {
                    val tBound = SystemClock.elapsedRealtime()
                    try {
                        base.put("bindMs", tBound - t0)
                        base.put("serviceVersion", runCatching { helper.serviceVersion }.getOrNull() ?: "")
                        helper.initPrinter(ctx.packageName, null)
                        base.put("printerStatus", runCatching { helper.printerStatus }.getOrNull() ?: -1)
                        helper.sendRAWData(bytes, object : INeoPrinterCallback() {
                            override fun onRunResult(isSuccess: Boolean) {
                                // Some firmwares only report onRunResult for raw data.
                                if (isSuccess) {
                                    main.postDelayed({
                                        once(JSONObject(base.toString()).put("ok", true).put("via", "onRunResult")
                                            .put("ms", SystemClock.elapsedRealtime() - t0).put("printMs", SystemClock.elapsedRealtime() - tBound))
                                    }, 1500)
                                } else {
                                    once(JSONObject(base.toString()).put("ok", false).put("error", "onRunResult(false)").put("ms", SystemClock.elapsedRealtime() - t0))
                                }
                            }

                            override fun onReturnString(result: String?) {}
                            override fun onRaiseException(code: Int, msg: String?) {
                                once(JSONObject(base.toString()).put("ok", false).put("error", "raiseException $code: $msg").put("ms", SystemClock.elapsedRealtime() - t0))
                            }

                            override fun onPrintResult(code: Int, msg: String?) {
                                once(JSONObject(base.toString()).put("ok", code == 0).put("via", "onPrintResult").put("printResult", code)
                                    .put("message", msg ?: "").put("ms", SystemClock.elapsedRealtime() - t0).put("printMs", SystemClock.elapsedRealtime() - tBound))
                            }
                        })
                    } catch (e: Exception) {
                        once(JSONObject(base.toString()).put("ok", false).put("error", "${e.javaClass.simpleName}: ${e.message}"))
                    }
                }

                override fun onDisconnected() {}
            })
            if (!started) once(JSONObject(base.toString()).put("ok", false).put("error", "initPrinterService returned false: no iMin printer service (com.imin.printerservice) on this device"))
        } catch (e: Exception) {
            once(JSONObject(base.toString()).put("ok", false).put("error", "${e.javaClass.simpleName}: ${e.message}"))
        }
    }
}
