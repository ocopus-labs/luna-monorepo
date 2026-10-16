package com.ocopuslabs.capacitor.hub

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.Base64

/**
 * Who the outlet hub is and which key to pin, from
 * `GET /api/v1/business/:id/devices/keys` (LAN-01 trust list: the business's
 * shared devices with their registered public keys, `isHub`, `revoked`).
 * Only a listed, non-revoked device flagged hub counts, and only a P-256 key
 * can be pinned (the Windows `TrustList::hub_device_id` / `hub_spki`).
 */
data class HubTrust(val hubDeviceId: String?, val hubSpki: ByteArray?) {
    companion object {
        fun parse(json: String): HubTrust {
            val o = JSONObject(json)
            val devices = o.optJSONArray("devices") ?: return HubTrust(null, null)
            for (i in 0 until devices.length()) {
                val d = devices.optJSONObject(i) ?: continue
                if (!d.optBoolean("isHub") || d.optBoolean("revoked", true)) continue
                val id = d.optString("id").takeIf { it.isNotEmpty() } ?: continue
                val spki = if (d.optString("keyAlgorithm") == "p256") {
                    runCatching { Base64.getDecoder().decode(d.optString("publicKey").trim()) }.getOrNull()
                        ?.takeIf { it.size == 91 }
                } else {
                    null
                }
                return HubTrust(id, spki)
            }
            return HubTrust(null, null)
        }
    }

    override fun equals(other: Any?): Boolean =
        other is HubTrust && other.hubDeviceId == hubDeviceId &&
            (other.hubSpki?.contentEquals(hubSpki ?: ByteArray(0)) ?: (hubSpki == null))

    override fun hashCode(): Int = (hubDeviceId?.hashCode() ?: 0) * 31 + (hubSpki?.contentHashCode() ?: 0)
}

/**
 * Reads the trust list from the API with the device-bound bearer session
 * (TAURI-03), only from the API origin pinned in the APK (the SPA's
 * `PUBLIC_API_BASE`, `plugins.OcopusHub.apiBase`): script in the WebView
 * can't name the hub or its key. Over the platform's TLS (system CAs, the
 * app's network security config), like every other API call.
 */
class TrustClient(
    apiBase: String,
    private val credentials: HubCredentials,
    private val clientVersion: String,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val base = normaliseBase(apiBase)

    /** The raw `devices/keys` JSON; throws on a network error or a non-200. */
    @Throws(IOException::class)
    fun fetch(businessId: String): String {
        require(businessId.matches(ID)) { "bad business id" }
        val path = "/api/v1/business/$businessId/devices/keys"
        val token = credentials.sessionToken() ?: throw HubException("HUB_NOT_SIGNED_IN", "Not signed in.")
        val device = HubRequestSigner(credentials, now).headers("GET", path)
            ?: throw HubException("HUB_NOT_PAIRED", "This device isn't paired.")
        val conn = URL(base + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "GET"
            conn.connectTimeout = 10_000
            conn.readTimeout = 15_000
            conn.useCaches = false
            conn.instanceFollowRedirects = false
            conn.setRequestProperty("authorization", "Bearer $token")
            for ((k, v) in device) conn.setRequestProperty(k, v)
            conn.setRequestProperty("x-ocopus-device-version", clientVersion)
            conn.setRequestProperty("x-ocopus-client", "android/${clientVersion.trim().take(32).ifEmpty { "0.0.0" }}")
            val status = conn.responseCode
            if (status == 401 || status == 403) throw HubException("HUB_TRUST_REFUSED", "devices/keys answered $status")
            if (status != 200) throw HubException("HUB_TRUST_UNAVAILABLE", "devices/keys answered $status")
            return conn.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")

        /** The same origin rule as the background drain (`HttpSyncClient.normaliseBase`). */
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
    }
}
