package com.ocopuslabs.luna.spike

import android.app.Activity
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.lang.ref.WeakReference

/**
 * `window.SpikeNative`: the measurement harness's native half on ANY page,
 * including remote origins where Capacitor's own bridge isn't injected.
 * Spike-only (addJavascriptInterface exposes these to every frame); a real
 * shell would never do this.
 *
 * Methods return JSON strings and run on the WebView's JavaBridge thread.
 */
class SpikeJsBridge(activity: Activity, webView: WebView) {
    private val act = WeakReference(activity)
    private val wv = WeakReference(webView)

    @JavascriptInterface
    fun state(): String = SpikeState.toJson().toString()

    @JavascriptInterface
    fun info(): String = act.get()?.let { DeviceInfo.collect(it).toString() } ?: "{}"

    @JavascriptInterface
    fun memory(): String = act.get()?.let { DeviceInfo.memory(it).toString() } ?: "{}"

    /** True exactly once per process, for the first app page (not the launcher). */
    @JavascriptInterface
    fun takeColdStart(): Boolean {
        synchronized(SpikeState) {
            if (SpikeState.mode == SpikeState.MODE_LAUNCHER || SpikeState.coldStartTaken || !SpikeState.firstTargetLoad) return false
            // A process started earlier by something else (an FCM message, a
            // broadcast) and only later shown isn't a user cold start.
            if (SpikeState.firstActivityMs > 3000) return false
            SpikeState.coldStartTaken = true
            return true
        }
    }

    @JavascriptInterface
    fun log(kind: String, json: String): String {
        val ctx = act.get() ?: return "{}"
        return try {
            Results.append(ctx, kind, JSONObject(json)).toString()
        } catch (e: Exception) {
            Results.append(ctx, kind, JSONObject().put("raw", json)).toString()
        }
    }

    @JavascriptInterface
    fun soakStart(intervalMinutes: Double): String = act.get()?.let { Soak.start(it, intervalMinutes).toString() } ?: "{}"

    @JavascriptInterface
    fun soakStop(): String = Soak.stop().toString()

    @JavascriptInterface
    fun soakStatus(): String = Soak.status().toString()

    /** Returns the total duration in ms so the page can size its recording window. */
    @JavascriptInterface
    fun swipe(xCss: Float, yCss: Float, distanceCss: Float, durationMs: Int, count: Int, pauseMs: Int): Int {
        val a = act.get() ?: return 0
        val w = wv.get() ?: return 0
        a.runOnUiThread { Swiper.run(w, xCss, yCss, distanceCss, durationMs.toLong(), count, pauseMs.toLong()) }
        return Swiper.totalMs(durationMs.toLong(), count, pauseMs.toLong()).toInt()
    }

    /** page: index.html (launcher), spike.html, gate.html */
    @JavascriptInterface
    fun openLauncher(page: String) {
        val a = act.get() ?: return
        SpikeState.requestLauncher(a, if (page.isBlank()) "index.html" else page)
        a.runOnUiThread { a.recreate() }
    }

    /** Ends the process so the next tap on the icon is a true cold start. */
    @JavascriptInterface
    fun exitApp() {
        val a = act.get() ?: return
        a.runOnUiThread {
            a.finishAndRemoveTask()
            android.os.Process.killProcess(android.os.Process.myPid())
        }
    }
}
