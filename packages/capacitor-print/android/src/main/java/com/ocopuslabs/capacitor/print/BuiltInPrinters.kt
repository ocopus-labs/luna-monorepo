package com.ocopuslabs.capacitor.print

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import com.sunmi.peripheral.printer.InnerPrinterCallback
import com.sunmi.peripheral.printer.InnerPrinterException
import com.sunmi.peripheral.printer.InnerPrinterManager
import com.sunmi.peripheral.printer.InnerResultCallback
import com.sunmi.peripheral.printer.SunmiPrinterService
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The printer built into a Sunmi terminal (V2, T2, D3 mini…): Sunmi's print
 * service (`woyou.aidlservice.jiuiv5`), bound through `com.sunmi:printerlibrary`
 * (a 34 KB AIDL client with no dependencies of its own). Raw ESC/POS goes
 * through `sendRAWData`, so the same bytes print here as on a LAN printer.
 *
 * Presence is detected at runtime: on any other phone the service package
 * isn't installed, the bind returns false, and nothing else is touched, so
 * the library can't crash a non-Sunmi device.
 */
class SunmiPrinter(private val context: Context) {
    @Volatile private var service: SunmiPrinterService? = null
    private var binding: CountDownLatch? = null

    private val callback = object : InnerPrinterCallback() {
        override fun onConnected(s: SunmiPrinterService) {
            service = s
            binding?.countDown()
        }

        override fun onDisconnected() {
            service = null
        }
    }

    /** The print service package is on this device (cheap; no bind). */
    fun installed(): Boolean = packageInstalled(context, SERVICE_PACKAGE)

    /** Binds once and keeps the connection; null when there's no Sunmi printer. */
    @Synchronized
    fun connect(timeoutMs: Long = 2000): SunmiPrinterService? {
        service?.let { return it }
        if (!installed()) return null
        val latch = CountDownLatch(1)
        binding = latch
        val bound = try {
            InnerPrinterManager.getInstance().bindService(context, callback)
        } catch (_: InnerPrinterException) {
            false
        } catch (_: SecurityException) {
            false
        }
        if (!bound) return null
        latch.await(timeoutMs, TimeUnit.MILLISECONDS)
        val s = service ?: return null
        val hasPrinter = try {
            InnerPrinterManager.getInstance().hasPrinter(s)
        } catch (_: Exception) {
            false
        }
        return if (hasPrinter) s else null
    }

    fun write(data: ByteArray) {
        val s = connect() ?: throw PrintException("PRINTER_NOT_FOUND", "This device has no Sunmi printer.")
        val done = CountDownLatch(1)
        var error: String? = null
        s.sendRAWData(
            data,
            object : InnerResultCallback() {
                override fun onRunResult(isSuccess: Boolean) {
                    if (!isSuccess) error = "The built-in printer refused the job."
                    done.countDown()
                }

                override fun onReturnString(result: String?) {}

                override fun onRaiseException(code: Int, msg: String?) {
                    error = msg ?: "The built-in printer reported error $code."
                    done.countDown()
                }

                override fun onPrintResult(code: Int, msg: String?) {}
            },
        )
        if (!done.await(15, TimeUnit.SECONDS)) {
            throw PrintException("PRINTER_WRITE_FAILED", "The built-in printer didn't answer.")
        }
        error?.let { throw PrintException("PRINTER_WRITE_FAILED", it) }
    }

    fun status(): EscPos.Status? {
        val s = connect() ?: return null
        return sunmiStatus(s.updatePrinterState())
    }

    private companion object {
        const val SERVICE_PACKAGE = "woyou.aidlservice.jiuiv5"
    }
}

/** Sunmi `updatePrinterState()` codes → cover/paper (4 = out of paper, 6 = cover open). */
fun sunmiStatus(code: Int): EscPos.Status = EscPos.Status(
    coverOpen = when (code) {
        6 -> true
        1, 2, 4 -> false
        else -> null
    },
    paperOut = when (code) {
        4 -> true
        1, 2, 6 -> false
        else -> null
    },
)

/** A short sentence for a Sunmi state that isn't simply "ready". */
fun sunmiMessage(code: Int): String? = when (code) {
    1 -> null
    2 -> "The printer is starting up."
    3 -> "The printer isn't responding."
    4 -> "The printer is out of paper."
    5 -> "The printer is too hot. Let it cool down."
    6 -> "The printer cover is open."
    7 -> "The cutter is jammed."
    505 -> "This device has no printer."
    else -> "The printer reported state $code."
}

/**
 * iMin terminals (D1, D4, Swift, M2…). TODO(NAT-05 follow-up): iMin's
 * printer SDK isn't on Maven Central (it ships as an AAR from iMin), so it
 * isn't wired yet. We only detect the device here so setup can say so; many
 * iMin models expose the built-in printer as a USB printer-class device, which
 * the USB transport already prints to (pick it under USB). Verify per model
 * in NAT-00 before adding the SDK.
 */
object IminDetector {
    private const val SERVICE_PACKAGE = "com.imin.printerservice"

    fun detected(context: Context): Boolean =
        Build.MANUFACTURER.contains("imin", ignoreCase = true) || packageInstalled(context, SERVICE_PACKAGE)
}

internal fun packageInstalled(context: Context, name: String): Boolean = try {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.packageManager.getPackageInfo(name, PackageManager.PackageInfoFlags.of(0))
    } else {
        @Suppress("DEPRECATION")
        context.packageManager.getPackageInfo(name, 0)
    }
    true
} catch (_: PackageManager.NameNotFoundException) {
    false
}
