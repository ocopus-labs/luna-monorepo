package com.ocopuslabs.luna.spike

import android.app.ActivityManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Debug
import android.view.WindowManager
import androidx.webkit.WebViewCompat
import org.json.JSONArray
import org.json.JSONObject

/** Device, WebView, GMS and vendor-service facts for the results table. */
object DeviceInfo {

    private fun pkg(ctx: Context, name: String): JSONObject? = try {
        val pm = ctx.packageManager
        @Suppress("DEPRECATION")
        val info = pm.getPackageInfo(name, 0)
        val app = pm.getApplicationInfo(name, 0)
        @Suppress("DEPRECATION")
        JSONObject()
            .put("package", name)
            .put("versionName", info.versionName ?: "")
            .put("versionCode", if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong())
            .put("enabled", app.enabled)
    } catch (e: PackageManager.NameNotFoundException) {
        null
    }

    fun collect(ctx: Context): JSONObject {
        val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val mem = ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
        val dm = ctx.resources.displayMetrics
        @Suppress("DEPRECATION")
        val refresh = (ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager).defaultDisplay.refreshRate

        val webview = JSONObject()
        WebViewCompat.getCurrentWebViewPackage(ctx)?.let {
            webview.put("package", it.packageName).put("versionName", it.versionName ?: "")
            val major = (it.versionName ?: "").substringBefore('.').toIntOrNull() ?: 0
            webview.put("major", major)
            // D-N13 floor: Chromium >= 111 (Vite's default build.target).
            webview.put("meetsFloor111", major >= 111)
        }

        val gms = pkg(ctx, "com.google.android.gms")
        val fcmConfigured = ctx.resources.getIdentifier("google_app_id", "string", ctx.packageName) != 0

        return JSONObject()
            .put("manufacturer", Build.MANUFACTURER)
            .put("brand", Build.BRAND)
            .put("model", Build.MODEL)
            .put("device", Build.DEVICE)
            .put("product", Build.PRODUCT)
            .put("firmware", Build.DISPLAY)
            .put("android", Build.VERSION.RELEASE)
            .put("sdkInt", Build.VERSION.SDK_INT)
            .put("abis", JSONArray(Build.SUPPORTED_ABIS.toList()))
            .put("cpuCores", Runtime.getRuntime().availableProcessors())
            .put("ramTotalMb", mem.totalMem / (1024 * 1024))
            .put("ramAvailMb", mem.availMem / (1024 * 1024))
            .put("lowRamDevice", am.isLowRamDevice)
            .put("memoryClassMb", am.memoryClass)
            .put("screen", JSONObject()
                .put("widthPx", dm.widthPixels).put("heightPx", dm.heightPixels)
                .put("density", dm.density).put("widthDp", (dm.widthPixels / dm.density).toInt())
                .put("heightDp", (dm.heightPixels / dm.density).toInt()).put("refreshHz", refresh))
            .put("webview", webview)
            .put("gms", gms ?: JSONObject.NULL)
            .put("gmsPresent", gms != null && gms.optBoolean("enabled"))
            .put("playStore", pkg(ctx, "com.android.vending") ?: JSONObject.NULL)
            .put("sunmiPrinterService", pkg(ctx, "woyou.aidlservice.jiuiv5") ?: JSONObject.NULL)
            .put("iminPrinterService", pkg(ctx, "com.imin.printerservice") ?: JSONObject.NULL)
            .put("fcmConfigured", fcmConfigured)
            .put("app", JSONObject()
                .put("id", ctx.packageName)
                .put("versionName", BuildConfig.VERSION_NAME)
                .put("buildType", BuildConfig.BUILD_TYPE)
                .put("vendorSdks", BuildConfig.VENDOR_SDKS))
    }

    /** Native memory of the app process (the WebView renderer is a separate, isolated process). */
    fun memory(ctx: Context): JSONObject {
        val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        // Debug.getMemoryInfo reads this process directly; ActivityManager's
        // getProcessMemoryInfo is rate-limited (cached ~5 min) from Android 10.
        val info = Debug.MemoryInfo().also { Debug.getMemoryInfo(it) }
        val sys = ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
        val rt = Runtime.getRuntime()
        return JSONObject()
            .put("appPssKb", info.totalPss)
            .put("javaPssKb", info.dalvikPss)
            .put("nativePssKb", info.nativePss)
            .put("otherPssKb", info.otherPss)
            .put("privateDirtyKb", info.totalPrivateDirty)
            .put("javaHeapUsedKb", (rt.totalMemory() - rt.freeMemory()) / 1024)
            .put("nativeHeapAllocKb", Debug.getNativeHeapAllocatedSize() / 1024)
            .put("deviceAvailMb", sys.availMem / (1024 * 1024))
            .put("deviceLowMemory", sys.lowMemory)
    }
}
