package com.ocopuslabs.luna.spike.print

import android.content.Context
import org.json.JSONObject

/** Built with -PspikeVendorSdks=false: no Sunmi/iMin SDKs in this APK. */
object VendorPrinters {
    const val AVAILABLE = false

    private fun missing(transport: String, bytes: ByteArray) = JSONObject()
        .put("transport", transport).put("bytes", bytes.size).put("ok", false)
        .put("error", "built without vendor SDKs (-PspikeVendorSdks=false): needs SDK")

    fun sunmi(ctx: Context, bytes: ByteArray, cb: (JSONObject) -> Unit) = cb(missing("sunmi", bytes))

    fun imin(ctx: Context, bytes: ByteArray, cb: (JSONObject) -> Unit) = cb(missing("imin", bytes))
}
