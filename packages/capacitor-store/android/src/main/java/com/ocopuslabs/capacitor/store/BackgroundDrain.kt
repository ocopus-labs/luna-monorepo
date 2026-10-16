package com.ocopuslabs.capacitor.store

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * The background drain's settings and its last report (NAT-12,
 * offline-write-brief §11).
 *
 * - **Config**: the app's runtime for a shared device says which business and
 *   device the outbox belongs to (`configureBackgroundDrain`); the API origin
 *   is the one pinned in the APK's Capacitor config (the SPA's
 *   `PUBLIC_API_BASE`), never one the WebView names. Cleared by a wipe; after
 *   sign-out (no token) or unpair (another device id) the worker sends
 *   nothing. App-private preferences, no secrets (the token and key stay with
 *   `@ocopus/capacitor-device`).
 * - **Schedule**: one unique one-shot WorkManager job, network-constrained
 *   (Android's validated internet, so a restaurant Wi-Fi whose uplink is
 *   down doesn't burn attempts), linear backoff of 30 s per attempt (an API
 *   outage of an hour leaves a wait of minutes, not the half hour an
 *   exponential one would), `KEEP` (a scheduled drain is never pushed back
 *   by another schedule). Doze and App Standby defer it; WorkManager runs it
 *   in a maintenance window or when the app opens.
 * - **Report**: what the last background run did and which orders it
 *   touched, for the app to rebuild their local projection when it opens.
 */
object BackgroundDrain {
    private const val PREFS = "ocopus.store.drain"
    private const val KEY_CONFIG = "config"
    private const val KEY_REPORT = "report"
    const val WORK_NAME = "ocopus-outbox-drain"
    private const val MAX_ORDER_IDS = 500

    data class Config(val apiBase: String, val businessId: String, val deviceId: String, val clientVersion: String)

    /** Set by the app module (it composes this plugin with `@ocopus/capacitor-device`). */
    @Volatile
    var credentials: ((Context) -> DrainCredentials)? = null

    /**
     * NAT-13, set by the app module from `@ocopus/capacitor-hub`: true while
     * the outlet hub is authority for [businessId] and this device is
     * connected to it, so the drain leaves the outbox to the hub path.
     */
    @Volatile
    var hubHold: ((businessId: String) -> Boolean)? = null

    /**
     * NAT-13, set by the app module: also forget what other plugins keep for
     * this pairing when the drain is cleared (a wipe): the hub client's saved
     * trust lists and hub addresses.
     */
    @Volatile
    var onClear: ((Context) -> Unit)? = null

    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun configure(context: Context, config: Config) {
        HttpSyncClient.normaliseBase(config.apiBase)
        HttpSyncClient.syncPath(config.businessId)
        require(config.deviceId.matches(Regex("^[A-Za-z0-9_-]{1,64}$"))) { "bad device id" }
        prefs(context).edit().putString(
            KEY_CONFIG,
            JSONObject()
                .put("v", 1)
                .put("apiBase", config.apiBase)
                .put("businessId", config.businessId)
                .put("deviceId", config.deviceId)
                .put("clientVersion", config.clientVersion.take(32))
                .toString(),
        ).commit()
    }

    fun config(context: Context): Config? = try {
        prefs(context).getString(KEY_CONFIG, null)?.let { raw ->
            val o = JSONObject(raw)
            if (o.optInt("v") != 1) null
            else Config(o.getString("apiBase"), o.getString("businessId"), o.getString("deviceId"), o.optString("clientVersion", "0.0.0"))
        }
    } catch (e: Exception) {
        null
    }

    /** Forget the config and the report and cancel a scheduled drain (a wipe). */
    fun clear(context: Context) {
        prefs(context).edit().remove(KEY_CONFIG).remove(KEY_REPORT).commit()
        try {
            onClear?.invoke(context.applicationContext)
        } catch (e: Exception) {
            // Best effort: the drain's own state is already gone.
        }
        try {
            WorkManager.getInstance(context.applicationContext).cancelUniqueWork(WORK_NAME)
        } catch (e: Exception) {
            // WorkManager not initialised (tests): nothing scheduled.
        }
    }

    /**
     * Schedule a drain when there is a config and something to send. Safe to
     * call often (`KEEP`). [delayMs] lets the foreground JS replayer go first.
     */
    fun schedule(context: Context, delayMs: Long = 0L, replace: Boolean = false) {
        if (config(context) == null) return
        val request = OneTimeWorkRequestBuilder<OutboxDrainWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS)
            .setInitialDelay(delayMs.coerceAtLeast(0L), TimeUnit.MILLISECONDS)
            .build()
        WorkManager.getInstance(context.applicationContext)
            // `replace` (NAT-13: the outlet hub stopped holding the outbox):
            // a job waiting out a long backoff is replaced by one that runs now.
            .enqueueUniqueWork(WORK_NAME, if (replace) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP, request)
    }

    /** Merge a run into the stored report (order ids accumulate until the app takes them). */
    fun record(context: Context, config: Config, report: OutboxDrainer.Report, at: Long) {
        val p = prefs(context)
        synchronized(this) {
            val prev = try {
                JSONObject(p.getString(KEY_REPORT, null) ?: "{}").takeIf {
                    it.optString("businessId") == config.businessId && it.optString("deviceId") == config.deviceId
                } ?: JSONObject()
            } catch (e: Exception) {
                JSONObject()
            }
            val ids = LinkedHashSet<String>()
            prev.optJSONArray("orderIds")?.let { a -> for (i in 0 until a.length()) ids += a.optString(i) }
            ids += report.orderIds
            val out = JSONObject()
                .put("businessId", config.businessId)
                .put("deviceId", config.deviceId)
                .put("lastRunAt", at)
                .put("outcome", report.outcome.name.lowercase())
                .put("synced", prev.optInt("synced", 0) + report.synced)
                .put("rejected", prev.optInt("rejected", 0) + report.rejected)
                .put("orderIds", JSONArray(ids.toList().takeLast(MAX_ORDER_IDS)))
            p.edit().putString(KEY_REPORT, out.toString()).commit()
        }
    }

    /**
     * The report since the app last took it, then reset (null when nothing
     * ran). Only for this business and device: another pairing's report is
     * dropped.
     */
    fun take(context: Context, businessId: String, deviceId: String): JSONObject? {
        val p = prefs(context)
        synchronized(this) {
            val raw = p.getString(KEY_REPORT, null) ?: return null
            p.edit().remove(KEY_REPORT).commit()
            val o = try {
                JSONObject(raw)
            } catch (e: Exception) {
                return null
            }
            if (o.optString("businessId") != businessId || o.optString("deviceId") != deviceId) return null
            o.remove("businessId")
            o.remove("deviceId")
            return o
        }
    }
}
