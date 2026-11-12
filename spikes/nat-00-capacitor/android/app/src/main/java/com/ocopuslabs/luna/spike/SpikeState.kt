package com.ocopuslabs.luna.spike

import android.content.Context
import android.os.Process
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject

/**
 * What the shell loads, remembered across launches, plus per-process startup
 * marks for the cold-start measurement.
 *
 * Modes:
 *  - launcher: the bundled preset picker (https://localhost/__spike/index.html)
 *  - remote:   Capacitor `server.url` = a hosted or LAN URL (the NAT-00 shape)
 *  - bundled:  the TAURI-02 SPA build served from the APK (https://localhost/)
 */
object SpikeState {
    const val MODE_LAUNCHER = "launcher"
    const val MODE_REMOTE = "remote"
    const val MODE_BUNDLED = "bundled"

    private const val PREFS = "nat00"

    /** What this process is showing now (set by MainActivity before the bridge). */
    @Volatile var mode: String = MODE_LAUNCHER
    @Volatile var url: String = ""
    @Volatile var apiBase: String = ""
    /** Bundled SPA build: "default" (Vite's Chrome 111 target) or "legacy" (chrome90). */
    @Volatile var variant: String = "default"
    @Volatile var coldStartTaken = false
    /** The first app page of this process (not the launcher) is a cold start. */
    @Volatile var firstTargetLoad = true
    @Volatile var configs = 0
    /** ms from process start to the first MainActivity.onCreate (-1 = not yet). */
    @Volatile var firstActivityMs = -1L

    private val marks = JSONArray()

    fun mark(name: String) {
        synchronized(marks) {
            marks.put(JSONObject().put("name", name).put("sinceProcessStartMs", sinceProcessStartMs()))
        }
    }

    fun marks(): JSONArray = synchronized(marks) { JSONArray(marks.toString()) }

    /** Wall-clock time of process start (Process.getStartElapsedRealtime, API 24). */
    fun processStartEpochMs(): Long =
        System.currentTimeMillis() - (SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime())

    fun sinceProcessStartMs(): Long = SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime()

    fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    data class Target(val mode: String, val url: String, val apiBase: String, val auto: Boolean, val variant: String = "default")

    fun saved(ctx: Context): Target? {
        val p = prefs(ctx)
        val mode = p.getString("mode", null) ?: return null
        return Target(mode, p.getString("url", "") ?: "", p.getString("apiBase", "") ?: "", p.getBoolean("auto", true), p.getString("variant", "default") ?: "default")
    }

    fun save(ctx: Context, t: Target) {
        prefs(ctx).edit()
            .putString("mode", t.mode)
            .putString("url", t.url)
            .putString("apiBase", t.apiBase)
            .putBoolean("auto", t.auto)
            .putString("variant", t.variant)
            .apply()
    }

    /** One-shot: the next activity start shows the launcher (or a launcher page). */
    fun requestLauncher(ctx: Context, page: String = "index.html") {
        prefs(ctx).edit().putString("launcherOnce", page).apply()
    }

    fun takeLauncherRequest(ctx: Context): String? {
        val p = prefs(ctx)
        val page = p.getString("launcherOnce", null) ?: return null
        p.edit().remove("launcherOnce").apply()
        return page
    }

    fun toJson(): JSONObject = JSONObject()
        .put("mode", mode)
        .put("url", url)
        .put("apiBase", apiBase)
        .put("variant", variant)
        .put("processStartEpochMs", processStartEpochMs())
        .put("sinceProcessStartMs", sinceProcessStartMs())
        .put("marks", marks())
}
