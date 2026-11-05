package com.ocopuslabs.mobile.permissions

/**
 * The runtime permissions Luna asks for, each at the moment it is needed
 * (never at app start). [key] is the name the web layer uses
 * (`$lib/native/permissions.ts`).
 *
 * - [LOCATION]: "Use my location" on a map pin (foreground only, coarse +
 *   fine; Android 12+ lets the person pick approximate).
 * - [NOTIFICATIONS]: Android 13+ `POST_NOTIFICATIONS`; below 13 the app's
 *   notifications are on unless turned off in system settings.
 * - [CAMERA]: barcode scanning and photos.
 * - [NEARBY]: Android 12+ `BLUETOOTH_CONNECT` for printers already paired in
 *   system settings (the app never scans, so no `BLUETOOTH_SCAN`).
 */
enum class AppPermission(val key: String) {
    LOCATION("location"),
    NOTIFICATIONS("notifications"),
    CAMERA("camera"),
    NEARBY("nearby"),
    ;

    companion object {
        fun of(key: String?): AppPermission? = entries.firstOrNull { it.key == key }
    }
}

/** What the web layer shows for one permission. */
enum class PermissionStatus(val wire: String) {
    /** Allowed. */
    GRANTED("granted"),

    /** Never asked: show our reason, then Android's dialog. */
    PROMPT("prompt"),

    /** Refused once: Android will ask again, so explain first. */
    DENIED("denied"),

    /** Refused for good (or turned off in settings): only system settings can change it. */
    BLOCKED("blocked"),

    /** This device has no such hardware (no camera, no Bluetooth). */
    UNAVAILABLE("unavailable"),
}

/** What Android says about one permission right now, as plain facts. */
data class PermissionFacts(
    /** The device has the hardware at all. */
    val hardware: Boolean = true,
    /** A runtime permission on this Android version (else install-time or none). */
    val runtime: Boolean,
    val granted: Boolean,
    /**
     * The last answer to our own ask was a refusal with no rationale (kept by
     * the app; Android doesn't say): "Don't ask again", or the second refusal.
     * Cleared once the permission is seen granted, so a permission revoked
     * later in system settings is asked again, not sent to settings.
     */
    val refusedForGood: Boolean = false,
    /** `shouldShowRequestPermissionRationale`: refused once, can be asked again. */
    val showRationale: Boolean = false,
    /** Notifications only: the app's notifications aren't turned off in system settings. */
    val enabledInSettings: Boolean = true,
)

object PermissionPolicy {
    /**
     * The status from Android's facts. Android has no "denied for good" flag:
     * after a refusal `shouldShowRequestPermissionRationale` is true; after
     * the second refusal (or "Don't ask again") it is false again, the same
     * as before the first ask, so the app remembers how its last ask ended.
     */
    fun status(facts: PermissionFacts): PermissionStatus = when {
        !facts.hardware -> PermissionStatus.UNAVAILABLE
        facts.granted && facts.enabledInSettings -> PermissionStatus.GRANTED
        // Granted but switched off in settings, or no dialog exists for it here.
        facts.granted || !facts.runtime -> PermissionStatus.BLOCKED
        facts.showRationale -> PermissionStatus.DENIED
        facts.refusedForGood -> PermissionStatus.BLOCKED
        else -> PermissionStatus.PROMPT
    }

    /** Right after Android's dialog answered: refused, and Android won't explain again. */
    fun refusedForGood(facts: PermissionFacts): Boolean =
        facts.hardware && facts.runtime && !facts.granted && !facts.showRationale

    /** Android permission names behind [permission] on API level [sdk]; empty = nothing to ask. */
    fun manifestNames(permission: AppPermission, sdk: Int): List<String> = when (permission) {
        AppPermission.LOCATION -> listOf(COARSE_LOCATION, FINE_LOCATION)
        AppPermission.NOTIFICATIONS -> if (sdk >= TIRAMISU) listOf(POST_NOTIFICATIONS) else emptyList()
        AppPermission.CAMERA -> listOf(CAMERA)
        AppPermission.NEARBY -> if (sdk >= S) listOf(BLUETOOTH_CONNECT) else emptyList()
    }

    /** Location counts as allowed with approximate only (Android 12+ lets the person choose). */
    fun granted(permission: AppPermission, held: Set<String>, sdk: Int): Boolean {
        val names = manifestNames(permission, sdk)
        if (names.isEmpty()) return true
        return if (permission == AppPermission.LOCATION) names.any(held::contains) else names.all(held::contains)
    }

    const val COARSE_LOCATION = "android.permission.ACCESS_COARSE_LOCATION"
    const val FINE_LOCATION = "android.permission.ACCESS_FINE_LOCATION"
    const val POST_NOTIFICATIONS = "android.permission.POST_NOTIFICATIONS"
    const val CAMERA = "android.permission.CAMERA"
    const val BLUETOOTH_CONNECT = "android.permission.BLUETOOTH_CONNECT"
    private const val S = 31
    private const val TIRAMISU = 33
}
