package com.ocopuslabs.capacitor.store

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * What the background drain needs from the device identity (NAT-12). The app
 * module adapts `@ocopus/capacitor-device`'s `DeviceCredentials` to it (the
 * two plugins don't depend on each other). None of it ever reaches the WebView.
 */
interface DrainCredentials {
    /** The registered device id, or null before pairing. */
    fun deviceId(): String?

    /** The bearer session token, or null when signed out. */
    fun sessionToken(): String?

    /** base64url raw r||s P-256 signature of [payload] with the Keystore device key, or null with no key. */
    fun sign(payload: String): String?

    /** Server time minus device time, from the last server contact (the clock high-water state). */
    fun clockSkewMs(): Long
}

/**
 * The device-bound bearer request (TAURI-03), as client-core's
 * `createBearerTransport` sends it: `Authorization: Bearer`, the device id,
 * a timestamp and a signature over `deviceSigningPayload`, plus the app
 * build. The timestamp is the device clock corrected by the last known
 * server offset, so a drifting tablet's upload isn't refused as stale.
 */
class HttpSyncClient(
    apiBase: String,
    private val credentials: DrainCredentials,
    private val clientVersion: String,
    private val now: () -> Long = System::currentTimeMillis,
    private val connectTimeoutMs: Int = 20_000,
    private val readTimeoutMs: Int = 60_000,
    /** The whole request (connect + body + answer), well under the drain lease. */
    private val deadlineMs: Long = 90_000,
) : SyncHttp {
    private val base: String = normaliseBase(apiBase)

    /** Thrown when there is nothing to sign with (signed out, unpaired). */
    class NoCredentialsException : IOException("No session or device key")

    override fun send(businessId: String, body: String): SyncAnswer {
        val path = syncPath(businessId)
        val token = credentials.sessionToken() ?: throw NoCredentialsException()
        val deviceId = credentials.deviceId() ?: throw NoCredentialsException()
        val headers = requestHeaders(deviceId, token, "POST", path) ?: throw NoCredentialsException()
        var conn: HttpURLConnection? = null
        val executor = Executors.newSingleThreadExecutor()
        try {
            val future = executor.submit<SyncAnswer> {
                val c = URL(base + path).openConnection() as HttpURLConnection
                conn = c
                exchange(c, headers, body)
            }
            return try {
                future.get(deadlineMs, TimeUnit.MILLISECONDS)
            } catch (e: TimeoutException) {
                conn?.disconnect()
                future.cancel(true)
                throw IOException("The sync request took too long.", e)
            } catch (e: ExecutionException) {
                throw (e.cause as? IOException) ?: IOException("The sync request failed.", e.cause)
            }
        } finally {
            executor.shutdownNow()
        }
    }

    private fun exchange(conn: HttpURLConnection, headers: Map<String, String>, body: String): SyncAnswer {
        conn.apply {
            requestMethod = "POST"
            connectTimeout = connectTimeoutMs
            readTimeout = readTimeoutMs
            doOutput = true
            useCaches = false
            instanceFollowRedirects = false
            for ((k, v) in headers) setRequestProperty(k, v)
        }
        try {
            val bytes = body.toByteArray(Charsets.UTF_8)
            conn.setFixedLengthStreamingMode(bytes.size)
            conn.outputStream.use { it.write(bytes) }
            val status = conn.responseCode
            val stream = if (status >= 400) conn.errorStream else conn.inputStream
            val text = stream?.use { s -> s.readBytes().toString(Charsets.UTF_8) }
            return SyncAnswer(status, text)
        } finally {
            conn.disconnect()
        }
    }

    /** The headers for one request, or null when the key can't sign. */
    fun requestHeaders(deviceId: String, token: String, method: String, path: String): Map<String, String>? {
        val timestamp = (now() + credentials.clockSkewMs()).toString()
        val signature = credentials.sign(deviceSigningPayload(deviceId, timestamp, method, path)) ?: return null
        return linkedMapOf(
            "content-type" to "application/json",
            "authorization" to "Bearer $token",
            "x-ocopus-device" to deviceId,
            "x-ocopus-device-ts" to timestamp,
            "x-ocopus-device-sig" to signature,
            "x-ocopus-device-version" to clientVersion,
            "x-ocopus-client" to "android/${clientVersion.trim().take(32).ifEmpty { "0.0.0" }}",
        )
    }

    companion object {
        /** `deviceSigningPayload` in `@ocopus/domain` (devices.ts). */
        fun deviceSigningPayload(deviceId: String, timestamp: String, method: String, path: String): String =
            listOf("ocopus-device-v1", deviceId, timestamp, method.uppercase(), path).joinToString("\n")

        fun syncPath(businessId: String): String {
            require(businessId.matches(ID)) { "bad business id" }
            return "/api/v1/business/$businessId/sync/commands"
        }

        /**
         * The API origin from the SPA's `PUBLIC_API_BASE`: https, or http only
         * to a local host (the debug build's `adb reverse`, which the debug
         * network security config allows). No path, query or credentials.
         */
        fun normaliseBase(raw: String): String {
            val uri = URI(raw.trim())
            val scheme = uri.scheme?.lowercase()
            val host = uri.host?.lowercase() ?: throw IllegalArgumentException("API base needs a host")
            require(uri.userInfo == null && uri.rawQuery == null && uri.rawFragment == null) { "API base must be an origin" }
            require((uri.rawPath ?: "").trimEnd('/').isEmpty()) { "API base must be an origin" }
            val local = host == "localhost" || host == "127.0.0.1" || host == "10.0.2.2"
            require(scheme == "https" || (scheme == "http" && local)) { "API base must be https" }
            val port = if (uri.port == -1) "" else ":${uri.port}"
            return "$scheme://$host$port"
        }

        private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")
    }
}
