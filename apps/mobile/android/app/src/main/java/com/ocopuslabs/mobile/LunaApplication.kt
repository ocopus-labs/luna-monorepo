package com.ocopuslabs.mobile

import android.app.Application
import android.content.Context
import com.ocopuslabs.capacitor.device.DeviceCredentials
import com.ocopuslabs.capacitor.store.BackgroundDrain
import com.ocopuslabs.capacitor.store.DrainCredentials

/**
 * The app process (NAT-12): composes the two plugins for the background
 * outbox drain. `@ocopus/capacitor-store`'s WorkManager job needs the
 * device's session token, Keystore key and clock offset from
 * `@ocopus/capacitor-device`; neither plugin depends on the other, so the
 * app wires them here. `onCreate` runs before any worker, including when
 * WorkManager starts the process with no activity (after a kill or reboot).
 */
class LunaApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        BackgroundDrain.credentials = ::drainCredentials
    }

    private fun drainCredentials(context: Context): DrainCredentials {
        val device = DeviceCredentials(context)
        return object : DrainCredentials {
            override fun deviceId(): String? = device.deviceId()

            override fun sessionToken(): String? = device.sessionToken()

            override fun sign(payload: String): String? = device.sign(payload)

            override fun clockSkewMs(): Long = device.clockSkewMs()
        }
    }
}
