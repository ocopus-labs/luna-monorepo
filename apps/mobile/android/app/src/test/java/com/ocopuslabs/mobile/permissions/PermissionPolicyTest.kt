package com.ocopuslabs.mobile.permissions

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PermissionPolicyTest {
    /** Never asked, runtime permission, hardware present, not granted. */
    private val fresh = PermissionFacts(runtime = true, granted = false)

    private fun status(facts: PermissionFacts) = PermissionPolicy.status(facts)

    @Test
    fun neverAskedIsPrompt() = assertEquals(PermissionStatus.PROMPT, status(fresh))

    @Test
    fun refusedOnceCanBeAskedAgain() = assertEquals(PermissionStatus.DENIED, status(fresh.copy(showRationale = true)))

    @Test
    fun refusedForGoodNeedsSettings() = assertEquals(PermissionStatus.BLOCKED, status(fresh.copy(refusedForGood = true, showRationale = false)))

    @Test
    fun revokedLaterInSettingsIsAskedAgain() =
        // Android shows no rationale after a settings revoke; our last ask was granted.
        assertEquals(PermissionStatus.PROMPT, status(fresh.copy(refusedForGood = false, showRationale = false)))

    @Test
    fun theAnswerDecidesForGood() {
        assertTrue(PermissionPolicy.refusedForGood(PermissionFacts(runtime = true, granted = false, showRationale = false)))
        assertFalse(PermissionPolicy.refusedForGood(PermissionFacts(runtime = true, granted = false, showRationale = true)))
        assertFalse(PermissionPolicy.refusedForGood(PermissionFacts(runtime = true, granted = true)))
        assertFalse(PermissionPolicy.refusedForGood(PermissionFacts(runtime = false, granted = false)))
    }

    @Test
    fun grantedIsGranted() = assertEquals(PermissionStatus.GRANTED, status(fresh.copy(granted = true, refusedForGood = true)))

    @Test
    fun notificationsSwitchedOffInSettingsAreBlocked() =
        assertEquals(PermissionStatus.BLOCKED, status(fresh.copy(granted = true, enabledInSettings = false)))

    @Test
    fun belowAndroid13NotificationsOffHaveNoDialog() =
        assertEquals(PermissionStatus.BLOCKED, status(fresh.copy(granted = false, runtime = false)))

    @Test
    fun noHardwareIsUnavailable() = assertEquals(PermissionStatus.UNAVAILABLE, status(fresh.copy(hardware = false, granted = true)))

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
