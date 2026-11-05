package com.ocopuslabs.mobile.widgets

import android.content.Context
import android.util.Log
import com.ocopuslabs.capacitor.store.DrainCredentials
import com.ocopuslabs.capacitor.store.HttpSyncClient
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * One refresh of every widget kind for the business in [WidgetStore]: a
 * device-signed GET each (the TAURI-03 bearer session, signed by the Keystore
 * key, as the NAT-12 background drain sends), only to the API origin pinned
 * in this APK. Today's money is never asked for when [WidgetAccess] says no.
 * Logs outcomes only, never a body.
 */
class WidgetRefresher(
    context: Context,
    private val store: WidgetStore = WidgetStore(context),
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val app = context.applicationContext

    fun refresh() {
        target()?.let { (ctx, base) ->
            val client = HttpSyncClient(base, credentials(), store.clientVersion())
            WidgetKind.entries
                .filter { it != WidgetKind.TODAY || WidgetAccess.todayAllowed(ctx) }
                .forEach { fetch(client, base, ctx, it) }
        }
        WidgetRenderer.updateAll(app)
    }

    /** The business and API origin to read, or null when signed out or nothing is set. */
    private fun target(): Pair<WidgetContext, String>? {
        if (!store.signedIn()) return null
        val ctx = store.context() ?: return null
        val base = store.apiBase() ?: return null
        return ctx to base
    }

    private fun fetch(client: HttpSyncClient, base: String, ctx: WidgetContext, kind: WidgetKind) {
        val (status, body) = get(client, base, "/api/v1/business/${ctx.businessId}/${kind.path}")
        val snapshot = WidgetSnapshot.next(store.snapshot(kind), ctx, read(kind, FetchOutcome.of(status), body))
        store.save(kind, snapshot)
        Log.i(TAG, "${kind.key}: ${status ?: "network"} -> ${snapshot.outcome}")
    }

    /** The fetch's result; a 2xx body that doesn't parse counts as a failure. */
    private fun read(kind: WidgetKind, outcome: FetchOutcome, body: String?): FetchResult {
        if (outcome != FetchOutcome.OK) return FetchResult(outcome, now())
        val result = when (kind) {
            WidgetKind.TODAY -> WidgetParser.today(body)?.let { FetchResult(outcome, now(), today = it) }
            WidgetKind.ORDERS -> WidgetParser.counts(body)?.let { FetchResult(outcome, now(), counts = it) }
        }
        return result ?: FetchResult(FetchOutcome.FAILED, now())
    }

    private fun get(client: HttpSyncClient, base: String, path: String): Pair<Int?, String?> {
        val deviceId = store.credentials.deviceId() ?: return 401 to null
        val token = store.credentials.sessionToken() ?: return 401 to null
        val headers = client.requestHeaders(deviceId, token, "GET", path) ?: return 401 to null
        var conn: HttpURLConnection? = null
        return try {
            val c = URL(HttpSyncClient.normaliseBase(base) + path).openConnection() as HttpURLConnection
            conn = c
            c.requestMethod = "GET"
            c.connectTimeout = 15_000
            c.readTimeout = 20_000
            c.useCaches = false
            c.instanceFollowRedirects = false
            for ((k, v) in headers) if (k != "content-type") c.setRequestProperty(k, v)
            c.setRequestProperty("accept", "application/json")
            val status = c.responseCode
            val text = if (status in 200..299) c.inputStream.use { it.readBytes().toString(Charsets.UTF_8) } else null
            status to text
        } catch (e: IOException) {
            null to null
        } finally {
            conn?.disconnect()
        }
    }

    private fun credentials(): DrainCredentials {
        val device = store.credentials
        return object : DrainCredentials {
            override fun deviceId(): String? = device.deviceId()

            override fun sessionToken(): String? = device.sessionToken()

            override fun sign(payload: String): String? = device.sign(payload)

            override fun clockSkewMs(): Long = device.clockSkewMs()
        }
    }

    companion object {
        private const val TAG = "LunaWidgets"
    }
}
