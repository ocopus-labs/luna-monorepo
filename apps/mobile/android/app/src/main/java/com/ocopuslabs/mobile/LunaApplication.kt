package com.ocopuslabs.mobile

import android.app.Application
import android.content.Context
import androidx.work.Configuration
import androidx.work.WorkManager
import com.ocopuslabs.capacitor.device.DeviceCredentials
import com.ocopuslabs.capacitor.hub.HubCredentials
import com.ocopuslabs.capacitor.hub.HubLinkState
import com.ocopuslabs.capacitor.hub.HubRuntime
import com.ocopuslabs.capacitor.store.BackgroundDrain
import com.ocopuslabs.capacitor.store.DrainCredentials
import com.ocopuslabs.mobile.notify.NotificationChannels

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
 *
 * WorkManager (APK cold start): androidx.startup used to initialise it on the
 * main thread before the first frame (~265 ms on the TB-X306X in a debug
 * build: its database, then rescheduling). The manifest removes that
 * initializer and this class is its `Configuration.Provider`, so the first
 * `WorkManager.getInstance` (a worker the system starts, or the drain
 * scheduling) initialises it on demand, and `onCreate` starts that on a
 * background thread right away so the reschedule-after-force-stop check still
 * runs at every process start, as before.
 */
class LunaApplication : Application(), Configuration.Provider {
    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder().build()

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
        // Last, once the drain is wired: a worker WorkManager reschedules can run.
        Thread({ WorkManager.getInstance(this) }, "luna-work-init").start()
        // Notification categories exist (named in the device's language) before
        // FCM can deliver anything, even if the WebView never started.
        Thread({ NotificationChannels.ensure(this) }, "luna-channels").start()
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
