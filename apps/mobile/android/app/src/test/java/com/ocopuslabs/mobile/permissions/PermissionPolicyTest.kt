package com.ocopuslabs.mobile.permissions

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PermissionPolicyTest {
    private fun status(
        granted: Boolean = false,
        runtime: Boolean = true,
        refused: Boolean = false,
        rationale: Boolean = false,
        hardware: Boolean = true,
        enabled: Boolean = true,
    ) = PermissionPolicy.status(PermissionFacts(hardware, runtime, granted, refused, rationale, enabled))

    @Test
    fun neverAskedIsPrompt() = assertEquals(PermissionStatus.PROMPT, status())

    @Test
    fun refusedOnceCanBeAskedAgain() = assertEquals(PermissionStatus.DENIED, status(rationale = true))

    @Test
    fun refusedForGoodNeedsSettings() = assertEquals(PermissionStatus.BLOCKED, status(refused = true, rationale = false))

    @Test
    fun revokedLaterInSettingsIsAskedAgain() =
        // Android shows no rationale after a settings revoke; our last ask was granted.
        assertEquals(PermissionStatus.PROMPT, status(refused = false, rationale = false))

    @Test
    fun theAnswerDecidesForGood() {
        assertTrue(PermissionPolicy.refusedForGood(PermissionFacts(runtime = true, granted = false, showRationale = false)))
        assertFalse(PermissionPolicy.refusedForGood(PermissionFacts(runtime = true, granted = false, showRationale = true)))
        assertFalse(PermissionPolicy.refusedForGood(PermissionFacts(runtime = true, granted = true)))
        assertFalse(PermissionPolicy.refusedForGood(PermissionFacts(runtime = false, granted = false)))
    }

    @Test
    fun grantedIsGranted() = assertEquals(PermissionStatus.GRANTED, status(granted = true, refused = true))

    @Test
    fun notificationsSwitchedOffInSettingsAreBlocked() =
        assertEquals(PermissionStatus.BLOCKED, status(granted = true, enabled = false))

    @Test
    fun belowAndroid13NotificationsOffHaveNoDialog() =
        assertEquals(PermissionStatus.BLOCKED, status(granted = false, runtime = false))

    @Test
    fun noHardwareIsUnavailable() = assertEquals(PermissionStatus.UNAVAILABLE, status(hardware = false, granted = true))

    @Test
    fun namesPerAndroidVersion() {
        assertTrue(PermissionPolicy.manifestNames(AppPermission.NOTIFICATIONS, 32).isEmpty())
        assertEquals(listOf(PermissionPolicy.POST_NOTIFICATIONS), PermissionPolicy.manifestNames(AppPermission.NOTIFICATIONS, 33))
        assertTrue(PermissionPolicy.manifestNames(AppPermission.NEARBY, 30).isEmpty())
        assertEquals(listOf(PermissionPolicy.BLUETOOTH_CONNECT), PermissionPolicy.manifestNames(AppPermission.NEARBY, 31))
        // Foreground location only: never background.
        val location = PermissionPolicy.manifestNames(AppPermission.LOCATION, 36)
        assertEquals(setOf(PermissionPolicy.COARSE_LOCATION, PermissionPolicy.FINE_LOCATION), location.toSet())
        assertFalse(location.any { it.contains("BACKGROUND") })
    }

    @Test
    fun approximateLocationCounts() {
        assertTrue(PermissionPolicy.granted(AppPermission.LOCATION, setOf(PermissionPolicy.COARSE_LOCATION), 31))
        assertFalse(PermissionPolicy.granted(AppPermission.LOCATION, emptySet(), 31))
        assertFalse(PermissionPolicy.granted(AppPermission.CAMERA, emptySet(), 31))
        // Nothing to ask below Android 12 for Bluetooth: install-time.
        assertTrue(PermissionPolicy.granted(AppPermission.NEARBY, emptySet(), 30))
    }

    @Test
    fun keysMatchTheWebLayer() {
        assertEquals(listOf("location", "notifications", "camera", "nearby"), AppPermission.entries.map { it.key })
        assertEquals(AppPermission.CAMERA, AppPermission.of("camera"))
        assertEquals(null, AppPermission.of("contacts"))
    }
}
