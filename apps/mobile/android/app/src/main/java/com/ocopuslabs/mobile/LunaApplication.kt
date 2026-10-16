package com.ocopuslabs.mobile

import android.app.Application
import android.content.Context
import com.ocopuslabs.capacitor.device.DeviceCredentials
import com.ocopuslabs.capacitor.hub.HubCredentials
import com.ocopuslabs.capacitor.hub.HubLinkState
import com.ocopuslabs.capacitor.hub.HubRuntime
import com.ocopuslabs.capacitor.store.BackgroundDrain
import com.ocopuslabs.capacitor.store.DrainCredentials

/**
 * The app process (NAT-12, NAT-13): composes the plugins, which don't depend
 * on each other.
 *
 * - `@ocopus/capacitor-store`'s background outbox drain needs the device's
 *   session token, Keystore key and clock offset from
 *   `@ocopus/capacitor-device`, and (NAT-13) whether the outlet hub holds the
 *   outbox right now (`@ocopus/capacitor-hub`'s link state), so the drain
 *   never sends what the hub path is sending.
 * - `@ocopus/capacitor-hub` signs its LAN requests with the same Keystore key
 *   and reads `devices/keys` with the same session.
 *
 * `onCreate` runs before any worker, including when WorkManager starts the
 * process with no activity (after a kill or reboot); a process started that
 * way has no hub link, so the drain sends.
 */
class LunaApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        BackgroundDrain.credentials = ::drainCredentials
        BackgroundDrain.hubHold = { businessId -> HubLinkState.shared.holdsHeld(businessId) }
        // The hub handed back (or the link dropped): drain now, not after the
        // backoff the worker built up while it yielded.
        HubLinkState.shared.onRelease = { businessId ->
            if (BackgroundDrain.config(this)?.businessId == businessId) {
                BackgroundDrain.schedule(this, 0L, replace = true)
            }
        }
        // A wipe also forgets the hub client's saved trust lists and addresses.
        BackgroundDrain.onClear = { context -> HubRuntime.clear(context) }
        HubRuntime.credentials = ::hubCredentials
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

    private fun hubCredentials(context: Context): HubCredentials {
        val device = DeviceCredentials(context)
        return object : HubCredentials {
            override fun deviceId(): String? = device.deviceId()

            override fun sessionToken(): String? = device.sessionToken()

            override fun sign(payload: String): String? = device.sign(payload)

            override fun clockSkewMs(): Long = device.clockSkewMs()
        }
    }
}
