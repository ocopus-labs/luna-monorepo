package com.ocopuslabs.capacitor.device

import android.content.Context
import org.json.JSONObject

/**
 * The device identity for native code that runs without the WebView
 * (NAT-12: the background outbox drain). The app module hands it to
 * `@ocopus/capacitor-store`; nothing here crosses into JS.
 *
 * - [sessionToken] reads the Keystore-sealed token **without** the PIN lock's
 *   `LOCKED` / `OTHER_USER` gate (OFF-02c). That gate keeps the page from
 *   acting online behind the lock screen or as the wrong person; the drain
 *   only uploads commands that were already captured and signed by the
 *   device key, each naming its own actor, which the server checks against
 *   the grant at capture time (OFF-03a). The token never leaves this process.
 * - [sign] is the same Keystore P-256 key and raw `r||s` format the JS side
 *   gets from `sign()` (StrongBox when present; the algorithm is `p256` on
 *   the device row).
 * - [clockSkewMs] is the last server offset from the clock high-water state,
 *   so a drifting tablet signs requests with a timestamp the API accepts.
 */
class DeviceCredentials(context: Context) {
    private val app = context.applicationContext
    private val vault = TokenVault(app)
    private val keys = DeviceKeys(app)

    fun deviceId(): String? =
        app.getSharedPreferences(DEVICE_PREFS, Context.MODE_PRIVATE).getString(KEY_DEVICE_ID, null)

    fun sessionToken(): String? = try {
        vault.get()
    } catch (e: Exception) {
        null
    }

    fun sign(payload: String): String? = try {
        keys.sign(payload)
    } catch (e: Exception) {
        null
    }

    fun clockSkewMs(): Long = try {
        SealedPrefs(app).get(OfflineVault.KEY_CLOCK)?.let { JSONObject(it).optLong("skewMs", 0L) } ?: 0L
    } catch (e: Exception) {
        0L
    }

    companion object {
        internal const val DEVICE_PREFS = "ocopus.device"
        internal const val KEY_DEVICE_ID = "device.id"
    }
}
