package com.ocopuslabs.capacitor.device

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.os.PowerManager
import android.provider.Settings
import android.view.WindowManager

/**
 * Kiosk and terminal behaviour on a shared device (NAT-06, native-apps-brief
 * §4.6, D-N11): keep the screen on, pin the app, the stronger lock task when
 * the app is the device owner, and an opt-in start on boot.
 *
 * - **Pinning vs lock task.** `Activity.startLockTask()` is screen pinning on
 *   an ordinary device: Android asks the person to confirm and they can
 *   unpin with the system gesture. When the app is the device owner (a
 *   dedicated terminal set up with `adb shell dpm set-device-owner`, never
 *   automated here; MDM is NAT-18) it first allow-lists its own package, and
 *   the same call is a full lock with no prompt and no way out but ours.
 * - **Leaving** is the web app's job: a manager's PIN checked by the API,
 *   then [stopLockTask]. Nothing about the PIN is ever stored here.
 * - **Prefs** (app-private, not backed up): whether to start on boot, and
 *   whether this paired device wants the lock (keyed by its device id, so a
 *   re-pair starts from the mode's default again).
 */
internal class Kiosk(private val context: Context) {
    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }
    private val dpm get() = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
    private val am get() = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager

    @Volatile var keepAwake = false
        private set

    val admin: ComponentName get() = ComponentName(context, KioskAdminReceiver::class.java)

    fun isDeviceOwner(): Boolean = try {
        dpm.isDeviceOwnerApp(context.packageName)
    } catch (e: Exception) {
        false
    }

    fun lockTaskMode(): String = KioskPolicy.lockModeName(am.lockTaskModeState)

    fun lockTaskPermitted(): Boolean = try {
        dpm.isLockTaskPermitted(context.packageName)
    } catch (e: Exception) {
        false
    }

    fun canDrawOverlays(): Boolean = Settings.canDrawOverlays(context)

    fun ignoringBatteryOptimizations(): Boolean {
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    var bootStart: Boolean
        get() = prefs.getBoolean(KEY_BOOT_START, false)
        set(value) {
            prefs.edit().putBoolean(KEY_BOOT_START, value).commit()
        }

    /** The stored lock preference for a paired device, or null when it has none (use the mode's default). */
    fun lockPreference(): Pair<String, Boolean>? {
        val id = prefs.getString(KEY_LOCK_DEVICE, null) ?: return null
        return id to prefs.getBoolean(KEY_LOCK_ENABLED, false)
    }

    fun setLockPreference(deviceId: String, enabled: Boolean) {
        prefs.edit().putString(KEY_LOCK_DEVICE, deviceId).putBoolean(KEY_LOCK_ENABLED, enabled).commit()
    }

    fun clearLockPreference() {
        prefs.edit().remove(KEY_LOCK_DEVICE).remove(KEY_LOCK_ENABLED).commit()
    }

    /** Main thread only. */
    fun applyKeepAwake(activity: Activity?, enabled: Boolean) {
        keepAwake = enabled
        val window = activity?.window ?: return
        if (enabled) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    /**
     * Main thread only. As device owner, allow-list this package first so the
     * call is a full lock task without the "pin this app?" prompt.
     */
    fun startLockTask(activity: Activity) {
        if (lockTaskMode() != KioskPolicy.MODE_NONE) return
        if (isDeviceOwner() && !lockTaskPermitted()) {
            dpm.setLockTaskPackages(admin, arrayOf(context.packageName))
        }
        activity.startLockTask()
    }

    /** Main thread only. */
    fun stopLockTask(activity: Activity) {
        if (lockTaskMode() == KioskPolicy.MODE_NONE) return
        activity.stopLockTask()
    }

    companion object {
        const val PREFS = "ocopus.kiosk"
        const val KEY_BOOT_START = "boot.start"
        private const val KEY_LOCK_DEVICE = "lock.device"
        private const val KEY_LOCK_ENABLED = "lock.enabled"
    }
}

/** The pure decisions, unit-tested on the JVM. */
internal object KioskPolicy {
    const val MODE_NONE = "none"
    const val MODE_PINNED = "pinned"
    const val MODE_LOCKED = "locked"

    /** `ActivityManager.LOCK_TASK_MODE_*` (0 none, 1 locked, 2 pinned) to the JS name. */
    fun lockModeName(state: Int): String = when (state) {
        ActivityManager.LOCK_TASK_MODE_LOCKED -> MODE_LOCKED
        ActivityManager.LOCK_TASK_MODE_PINNED -> MODE_PINNED
        else -> MODE_NONE
    }

    enum class BootAction { NONE, LAUNCH, NOTIFY }

    /**
     * What to do after a reboot. Android 10+ blocks a background activity
     * start from a boot receiver unless the app is the device owner or may
     * draw over other apps; otherwise a notification the person taps.
     */
    fun bootAction(bootStart: Boolean, deviceOwner: Boolean, canDrawOverlays: Boolean): BootAction = when {
        !bootStart -> BootAction.NONE
        deviceOwner || canDrawOverlays -> BootAction.LAUNCH
        else -> BootAction.NOTIFY
    }

    /** `pkg/class` as `adb shell dpm set-device-owner` takes it. */
    fun adminComponentName(packageName: String, className: String): String = "$packageName/$className"
}
