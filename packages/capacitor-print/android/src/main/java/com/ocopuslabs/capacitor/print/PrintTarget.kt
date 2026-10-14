package com.ocopuslabs.capacitor.print

/**
 * Where a job goes, as `PrinterTarget` in client-core `print/bridge.ts`.
 * The plugin is stateless: the till's printer config lives in the web app
 * (device config, phase 1), and every call carries the address.
 */
sealed class PrintTarget {
    /** Serialises jobs per physical printer (one queue each). */
    abstract val key: String

    data class Lan(val host: String, val port: Int) : PrintTarget() {
        override val key get() = "lan:${host.lowercase()}:$port"
    }

    data class Bluetooth(val address: String) : PrintTarget() {
        override val key get() = "bt:$address"
    }

    data class Usb(val vendorId: Int, val productId: Int) : PrintTarget() {
        override val key get() = "usb:$vendorId:$productId"
    }

    object Sunmi : PrintTarget() {
        override val key get() = "sunmi"
    }

    object Imin : PrintTarget() {
        override val key get() = "imin"
    }

    companion object {
        private val MAC = Regex("^[0-9A-F]{2}(:[0-9A-F]{2}){5}$")
        private val HOST = Regex("^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$")

        /**
         * Validates what JS sent. Takes plain values (not a JSObject) so it
         * runs in JVM unit tests, where org.json is a stub.
         */
        fun parse(
            transport: String?,
            host: String? = null,
            port: Int? = null,
            address: String? = null,
            vendorId: Int? = null,
            productId: Int? = null,
        ): PrintTarget? = when (transport) {
            "lan" -> {
                val h = host?.trim().orEmpty()
                val p = port ?: 9100
                if (HOST.matches(h) && p in 1..65535) Lan(h, p) else null
            }
            "bluetooth" -> address?.trim()?.uppercase()?.takeIf { MAC.matches(it) }?.let { Bluetooth(it) }
            "usb" -> if (vendorId != null && productId != null && vendorId in 1..0xffff && productId in 1..0xffff) {
                Usb(vendorId, productId)
            } else null
            "sunmi" -> Sunmi
            "imin" -> Imin
            else -> null
        }
    }
}

/** A failure JS can act on: `code` is one of the `PRINTER_*` codes. */
class PrintException(val code: String, message: String, cause: Throwable? = null) :
    Exception(message, cause)
