package com.ocopuslabs.capacitor.device

import android.app.ActivityManager
import org.junit.Assert.assertEquals
import org.junit.Test

/** NAT-06: the kiosk decisions that don't need a device. */
class KioskPolicyTest {
    @Test
    fun lockModeNames() {
        assertEquals("none", KioskPolicy.lockModeName(ActivityManager.LOCK_TASK_MODE_NONE))
        assertEquals("locked", KioskPolicy.lockModeName(ActivityManager.LOCK_TASK_MODE_LOCKED))
        assertEquals("pinned", KioskPolicy.lockModeName(ActivityManager.LOCK_TASK_MODE_PINNED))
        assertEquals("none", KioskPolicy.lockModeName(99))
    }

    @Test
    fun bootStartIsOptIn() {
        assertEquals(KioskPolicy.BootAction.NONE, KioskPolicy.bootAction(false, deviceOwner = true, canDrawOverlays = true))
    }

    @Test
    fun bootLaunchesOnlyWhereAndroidAllowsIt() {
        assertEquals(KioskPolicy.BootAction.LAUNCH, KioskPolicy.bootAction(true, deviceOwner = true, canDrawOverlays = false))
        assertEquals(KioskPolicy.BootAction.LAUNCH, KioskPolicy.bootAction(true, deviceOwner = false, canDrawOverlays = true))
        assertEquals(KioskPolicy.BootAction.NOTIFY, KioskPolicy.bootAction(true, deviceOwner = false, canDrawOverlays = false))
    }

    @Test
    fun adminComponentIsWhatDpmTakes() {
        assertEquals(
            "com.example.app/com.ocopuslabs.capacitor.device.KioskAdminReceiver",
            KioskPolicy.adminComponentName("com.example.app", KioskAdminReceiver::class.java.name),
        )
    }
}
