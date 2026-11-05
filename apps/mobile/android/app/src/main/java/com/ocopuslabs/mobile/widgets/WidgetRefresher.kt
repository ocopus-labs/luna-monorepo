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
        val ctx = store.context()
        val base = store.apiBase()
        if (ctx != null && base != null && store.signedIn()) {
            val client = HttpSyncClient(base, credentials(), store.clientVersion())
            for (kind in WidgetKind.entries) {
                if (kind == WidgetKind.TODAY && !WidgetAccess.todayAllowed(ctx)) continue
                fetch(client, base, ctx, kind)
            }
        }
        WidgetRenderer.updateAll(app)
    }

    private fun fetch(client: HttpSyncClient, base: String, ctx: WidgetContext, kind: WidgetKind) {
        val path = "/api/v1/business/${ctx.businessId}/${kind.path}"
        val (status, body) = get(client, base, path)
        val outcome = FetchOutcome.of(status)
        val previous = store.snapshot(kind)
        val snapshot = when (kind) {
            WidgetKind.TODAY -> {
                val figures = if (outcome == FetchOutcome.OK) WidgetParser.today(body) else null
                WidgetSnapshot.next(previous, ctx, if (outcome == FetchOutcome.OK && figures == null) FetchOutcome.FAILED else outcome, now(), today = figures)
            }
            WidgetKind.ORDERS -> {
                val counts = if (outcome == FetchOutcome.OK) WidgetParser.counts(body) else null
                WidgetSnapshot.next(previous, ctx, if (outcome == FetchOutcome.OK && counts == null) FetchOutcome.FAILED else outcome, now(), counts = counts)
            }
        }
        store.save(kind, snapshot)
        Log.i(TAG, "${kind.key}: ${status ?: "network"} -> ${snapshot.outcome}")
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
