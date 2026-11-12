package com.ocopuslabs.luna.spike

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.WindowManager
import android.webkit.WebView
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.lang.ref.WeakReference
import java.util.Locale

/**
 * KDS soak sampler (NAT-00, §10.1: "12 h KDS soak without memory growth > 30 %").
 *
 * Every N minutes: the app process's native memory (PSS) plus whatever the page
 * reports (`window.__nat00.jsSample()`: JS heap where the WebView exposes
 * performance.memory, DOM node count, URL). One CSV row per sample in
 * <external files>/nat00/soak-<start>.csv. Process-wide, so it survives page
 * navigations and activity re-creation; the screen is kept on while it runs.
 *
 * Not covered on-device: the renderer's own PSS (an isolated process the app
 * can't read). tools/soak-adb.ps1 samples it over adb when a PC is attached.
 */
@SuppressLint("StaticFieldLeak")
object Soak {
    private val handler = Handler(Looper.getMainLooper())
    private var appCtx: Context? = null
    private var webView = WeakReference<WebView>(null)
    private var activity = WeakReference<Activity>(null)

    @Volatile var running = false
        private set
    private var intervalMs = 5 * 60_000L
    private var file: File? = null
    private var startedElapsed = 0L
    private var samples = 0
    @Volatile var rendererGone = 0
    @Volatile var pageLoads = 0
    private var first: JSONObject? = null
    private var last: JSONObject? = null

    private const val HEADER =
        "ts,elapsed_min,url,js_heap_used_mb,js_heap_total_mb,js_heap_limit_mb,dom_nodes," +
            "app_pss_mb,java_pss_mb,native_pss_mb,other_pss_mb,private_dirty_mb," +
            "device_avail_mb,device_low_memory,renderer_gone,page_loads"

    private const val JS =
        "(function(){try{return JSON.stringify(window.__nat00?window.__nat00.jsSample():{url:location.href})}catch(e){return null}})()"

    fun attach(act: Activity, wv: WebView) {
        appCtx = act.applicationContext
        activity = WeakReference(act)
        webView = WeakReference(wv)
        if (running) keepScreenOn(true)
    }

    private fun keepScreenOn(on: Boolean) {
        val act = activity.get() ?: return
        act.runOnUiThread {
            if (on) act.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else act.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private val tick = object : Runnable {
        override fun run() {
            if (!running) return
            sample()
            handler.postDelayed(this, intervalMs)
        }
    }

    @Synchronized
    fun start(ctx: Context, intervalMinutes: Double): JSONObject {
        if (running) return status()
        appCtx = ctx.applicationContext
        intervalMs = (intervalMinutes * 60_000).toLong().coerceAtLeast(10_000L)
        val stamp = Results.iso().replace(":", "").replace(".", "")
        file = File(Results.dir(ctx), "soak-$stamp.csv").apply { writeText(HEADER + "\n") }
        startedElapsed = SystemClock.elapsedRealtime()
        samples = 0
        rendererGone = 0
        pageLoads = 0
        first = null
        last = null
        running = true
        keepScreenOn(true)
        handler.post(tick)
        Results.append(ctx, "soak-start", JSONObject().put("intervalMin", intervalMinutes).put("file", file!!.absolutePath))
        return status()
    }

    @Synchronized
    fun stop(): JSONObject {
        if (!running) return status()
        running = false
        handler.removeCallbacks(tick)
        keepScreenOn(false)
        val s = status()
        appCtx?.let { Results.append(it, "soak-stop", s) }
        return s
    }

    private fun mb(kb: Long) = String.format(Locale.US, "%.1f", kb / 1024.0)

    private fun sample() {
        val ctx = appCtx ?: return
        val native = DeviceInfo.memory(ctx)
        val wv = webView.get()
        if (wv == null) {
            write(ctx, native, JSONObject())
            return
        }
        wv.evaluateJavascript(JS) { raw ->
            val js = try {
                val v = JSONTokener(raw ?: "null").nextValue()
                if (v is String) JSONObject(v) else JSONObject()
            } catch (e: Exception) {
                JSONObject()
            }
            write(ctx, native, js)
        }
    }

    private fun num(o: JSONObject, k: String): String = if (o.has(k) && !o.isNull(k)) o.get(k).toString() else ""

    @Synchronized
    private fun write(ctx: Context, native: JSONObject, js: JSONObject) {
        val f = file ?: return
        val elapsedMin = (SystemClock.elapsedRealtime() - startedElapsed) / 60_000.0
        val url = js.optString("url", "").replace(",", "%2C")
        val row = listOf(
            Results.iso(),
            String.format(Locale.US, "%.2f", elapsedMin),
            url,
            num(js, "heapUsedMb"),
            num(js, "heapTotalMb"),
            num(js, "heapLimitMb"),
            num(js, "domNodes"),
            mb(native.getLong("appPssKb")),
            mb(native.getLong("javaPssKb")),
            mb(native.getLong("nativePssKb")),
            mb(native.getLong("otherPssKb")),
            mb(native.getLong("privateDirtyKb")),
            native.getLong("deviceAvailMb").toString(),
            native.getBoolean("deviceLowMemory").toString(),
            rendererGone.toString(),
            pageLoads.toString(),
        ).joinToString(",")
        f.appendText(row + "\n")
        samples++
        val snap = JSONObject()
            .put("elapsedMin", elapsedMin)
            .put("jsHeapUsedMb", js.optDouble("heapUsedMb", Double.NaN).takeIf { !it.isNaN() } ?: JSONObject.NULL)
            .put("domNodes", js.optInt("domNodes", -1))
            .put("appPssMb", native.getLong("appPssKb") / 1024.0)
        if (first == null) first = snap
        last = snap
    }

    private fun growth(key: String): Any {
        val a = first?.opt(key) as? Number ?: return JSONObject.NULL
        val b = last?.opt(key) as? Number ?: return JSONObject.NULL
        if (a.toDouble() <= 0) return JSONObject.NULL
        return Math.round((b.toDouble() - a.toDouble()) / a.toDouble() * 1000) / 10.0
    }

    fun status(): JSONObject = JSONObject()
        .put("running", running)
        .put("intervalMin", intervalMs / 60_000.0)
        .put("samples", samples)
        .put("file", file?.absolutePath ?: JSONObject.NULL)
        .put("elapsedMin", if (startedElapsed > 0) (SystemClock.elapsedRealtime() - startedElapsed) / 60_000.0 else 0)
        .put("first", first ?: JSONObject.NULL)
        .put("last", last ?: JSONObject.NULL)
        .put("jsHeapGrowthPct", growth("jsHeapUsedMb"))
        .put("domNodesGrowthPct", growth("domNodes"))
        .put("appPssGrowthPct", growth("appPssMb"))
        .put("rendererGone", rendererGone)
        .put("pageLoads", pageLoads)
}
