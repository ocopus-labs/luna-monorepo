package com.ocopuslabs.capacitor.store

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import org.json.JSONObject

/**
 * `OcopusStore` (OFF-01 / READ-09, NAT-12): see
 * packages/capacitor-store/src/definitions.ts for the JS contract. One
 * SQLCipher database in the app's private files
 * (`files/ocopus-store/local.db`), shared with the background drain worker
 * through [LocalStore]; calls are serialised on its monitor (Capacitor runs
 * plugin methods off the main thread).
 */
@CapacitorPlugin(name = "OcopusStore")
class OcopusStorePlugin : Plugin() {
    private fun fail(call: PluginCall, e: Exception) {
        val (code, message) = when {
            e is BadCallException -> "STORE_BAD_CALL" to (e.message ?: "Bad call")
            e is StoreUnavailableException -> "STORE_UNAVAILABLE" to "The local store isn't available right now."
            (e.message ?: "").contains("full", ignoreCase = true) -> "STORE_FULL" to "The device storage is full."
            else -> "STORE_FAILED" to "The local store failed."
        }
        call.reject(message, code)
    }

    private fun values(array: JSONArray?): List<Any?> {
        if (array == null) return emptyList()
        return List(array.length()) { i ->
            val v = array.opt(i)
            if (v == null || v == JSONObject.NULL) null else v
        }
    }

    @PluginMethod
    fun open(call: PluginCall) {
        try {
            LocalStore.with(context) { }
            call.resolve()
        } catch (e: Exception) {
            call.reject("The local store isn't available on this device.", "STORE_UNAVAILABLE")
        }
    }

    @PluginMethod
    fun run(call: PluginCall) {
        val id = call.getString("id") ?: return call.reject("Missing id", "STORE_BAD_CALL")
        try {
            val rows = LocalStore.with(context) { it.run(id, values(call.getArray("params"))) }
            val out = JSArray()
            for (row in rows) {
                val r = JSONArray()
                for (v in row) r.put(v ?: JSONObject.NULL)
                out.put(r)
            }
            call.resolve(JSObject().put("rows", out))
        } catch (e: Exception) {
            fail(call, e)
        }
    }

    @PluginMethod
    fun batch(call: PluginCall) {
        val steps = call.getArray("steps") ?: return call.reject("Missing steps", "STORE_BAD_CALL")
        try {
            val parsed = List(steps.length()) { i ->
                val step = steps.getJSONObject(i)
                step.getString("id") to values(step.optJSONArray("params"))
            }
            LocalStore.with(context) { it.batch(parsed) }
            call.resolve()
            // A capture just landed (offline-write-brief §11): make sure a
            // drain is scheduled even if the app is killed before the JS
            // replayer sends it. The delay lets the foreground replayer go first.
            if (parsed.any { it.first == "outbox.enqueue" }) scheduleDrain(CAPTURE_DRAIN_DELAY_MS)
        } catch (e: Exception) {
            fail(call, e)
        }
    }

    @PluginMethod
    fun close(call: PluginCall) {
        LocalStore.close()
        call.resolve()
    }

    /**
     * Delete the database file and its key. OFF-04 (offline-write-brief
     * §13.3): never silently while offline commands are unsent. Refused with
     * `STORE_UNSYNCED` unless `discardUnsynced` is true (a manager chose to
     * lose them).
     */
    @PluginMethod
    fun wipe(call: PluginCall) {
        val discard = call.getBoolean("discardUnsynced", false) ?: false
        val unsynced = LocalStore.wipe(context, discard)
        if (unsynced == LocalStore.UNKNOWN) {
            return call.reject(
                "The local store can't be read right now, so it may hold unsent offline actions.",
                "STORE_UNSYNCED",
            )
        }
        if (unsynced > 0) {
            return call.reject("$unsynced offline actions haven't been sent yet.", "STORE_UNSYNCED")
        }
        BackgroundDrain.clear(context)
        call.resolve()
    }

    // ── One replayer (NAT-12, §3.5 rule 5) ──────────────────────────────

    /** Take the shared drain lock for one JS replayer pass; `acquired: false` while the worker sends. */
    @PluginMethod
    fun drainLock(call: PluginCall) {
        val owner = call.getString("owner")
        if (owner.isNullOrEmpty() || owner.length > 64 || owner == "worker") {
            return call.reject("owner is required (max 64 characters)", "STORE_BAD_CALL")
        }
        val ttl = (call.data.opt("ttlMs") as? Number)?.toLong() ?: DEFAULT_JS_LOCK_TTL_MS
        call.resolve(JSObject().put("acquired", DrainLock.shared.tryAcquire(owner, ttl)))
    }

    @PluginMethod
    fun drainUnlock(call: PluginCall) {
        val owner = call.getString("owner")
        if (owner.isNullOrEmpty() || owner == "worker") return call.reject("owner is required", "STORE_BAD_CALL")
        DrainLock.shared.release(owner)
        call.resolve()
    }

    // ── Background drain (NAT-12, §11) ──────────────────────────────────

    /**
     * The API origin pinned in this APK (`plugins.OcopusStore.apiBase` in the
     * Capacitor config, written at `cap sync` from the SPA's
     * `PUBLIC_API_BASE`). The background drain only ever sends there: script
     * in the WebView can't point the device's session at another host.
     */
    private fun pinnedApiBase(): String? = try {
        config.getString("apiBase")?.let(HttpSyncClient::normaliseBase)
    } catch (e: Exception) {
        null
    }

    @PluginMethod
    fun configureBackgroundDrain(call: PluginCall) {
        val pinned = pinnedApiBase()
            ?: return call.reject("This build has no API origin for the background drain.", "STORE_UNAVAILABLE")
        val asked = call.getString("apiBase")
        if (asked != null && runCatching { HttpSyncClient.normaliseBase(asked) }.getOrNull() != pinned) {
            return call.reject("The background drain only sends to this build's API.", "STORE_BAD_CALL")
        }
        val businessId = call.getString("businessId") ?: ""
        val deviceId = call.getString("deviceId") ?: ""
        val version = appVersion()
        try {
            BackgroundDrain.configure(context, BackgroundDrain.Config(pinned, businessId, deviceId, version))
            call.resolve()
        } catch (e: IllegalArgumentException) {
            call.reject(e.message ?: "Bad background drain config", "STORE_BAD_CALL")
        }
    }

    @PluginMethod
    fun clearBackgroundDrain(call: PluginCall) {
        BackgroundDrain.clear(context)
        call.resolve()
    }

    /** What the background drain did since the app last asked (then reset). */
    @PluginMethod
    fun takeBackgroundDrainReport(call: PluginCall) {
        val cfg = BackgroundDrain.config(context)
        val report = cfg?.let { BackgroundDrain.take(context, it.businessId, it.deviceId) }
        call.resolve(JSObject().put("report", report?.let { JSObject.fromJSONObject(it) } ?: JSObject.NULL))
    }

    @PluginMethod
    fun scheduleBackgroundDrain(call: PluginCall) {
        scheduleDrain((call.data.opt("delayMs") as? Number)?.toLong() ?: 0L)
        call.resolve()
    }

    private fun scheduleDrain(delayMs: Long) {
        try {
            val config = BackgroundDrain.config(context) ?: return
            val pending = LocalStore.with(context) { it.unsent(config.businessId, config.deviceId) }
            if (pending > 0) BackgroundDrain.schedule(context, delayMs)
        } catch (e: Exception) {
            // Scheduling is best effort: the next pause or start tries again.
        }
    }

    /**
     * Leaving the foreground: the JS replayer may stop any moment now. These
     * run on the main thread, so the store read and the enqueue go to a
     * background thread.
     */
    override fun handleOnPause() {
        super.handleOnPause()
        scheduleInBackground()
    }

    override fun handleOnStop() {
        super.handleOnStop()
        scheduleInBackground()
    }

    private fun scheduleInBackground() {
        lifecycleExecutor.execute { scheduleDrain(0L) }
    }

    private fun appVersion(): String = try {
        context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "0.0.0"
    } catch (e: Exception) {
        "0.0.0"
    }

    private val lifecycleExecutor = java.util.concurrent.Executors.newSingleThreadExecutor()

    companion object {
        private const val CAPTURE_DRAIN_DELAY_MS = 60_000L
        private const val DEFAULT_JS_LOCK_TTL_MS = 120_000L
    }
}
