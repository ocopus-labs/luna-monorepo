package com.ocopuslabs.capacitor.hub

/**
 * The device identity the hub client signs with (NAT-13). The app module
 * adapts `@ocopus/capacitor-device`'s `DeviceCredentials` to it (the plugins
 * don't depend on each other), exactly as for the background drain. None of
 * it reaches the WebView.
 */
interface HubCredentials {
    /** The registered device id, or null before pairing. */
    fun deviceId(): String?

    /** The bearer session token (only for `devices/keys` on the API), or null when signed out. */
    fun sessionToken(): String?

    /** base64url P-256 signature of [payload] with the Keystore device key, or null with no key. */
    fun sign(payload: String): String?

    /** Server time minus device time, from the last server contact. */
    fun clockSkewMs(): Long
}

/**
 * The TAURI-03 device headers on a LAN request, as the Windows client sends
 * them (`sign_request`): `x-ocopus-device`, `-ts`, `-sig` over
 * `deviceSigningPayload` for that method and path. The hub accepts only an
 * active device of its trust list, signed within ±5 min of its clock, so the
 * timestamp is the device clock corrected by the last server offset (a
 * drifting tablet against a hub PC on the right time).
 */
class HubRequestSigner(
    private val credentials: HubCredentials,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** The headers for one request, or null when there is no device id or key. */
    fun headers(method: String, path: String): Map<String, String>? {
        val deviceId = credentials.deviceId()?.takeIf { it.isNotEmpty() } ?: return null
        val timestamp = (now() + credentials.clockSkewMs()).toString()
        val signature = credentials.sign(payload(deviceId, timestamp, method, path)) ?: return null
        return linkedMapOf(
            HEADER_DEVICE to deviceId,
            HEADER_TS to timestamp,
            HEADER_SIG to signature,
        )
    }

    companion object {
        const val HEADER_DEVICE = "x-ocopus-device"
        const val HEADER_TS = "x-ocopus-device-ts"
        const val HEADER_SIG = "x-ocopus-device-sig"

        /** `deviceSigningPayload` in `@ocopus/domain` (devices.ts), byte for byte. */
        fun payload(deviceId: String, timestamp: String, method: String, path: String): String =
            listOf("ocopus-device-v1", deviceId, timestamp, method.uppercase(), path).joinToString("\n")
    }
}
