package com.ocopuslabs.capacitor.device

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.admin.DeviceAdminReceiver
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * The device-admin component `adb shell dpm set-device-owner
 * <appId>/com.ocopuslabs.capacitor.device.KioskAdminReceiver` names (NAT-06).
 * It asks for no admin policies: being the device owner is only used to
 * allow-list this app for lock task. Inert until someone provisions it.
 */
class KioskAdminReceiver : DeviceAdminReceiver()

/**
 * Start on boot (NAT-06), opt-in from the app's device settings. Launches the
 * app when Android lets a boot receiver do that (device owner, or "display
 * over other apps" allowed); otherwise posts one notification to tap.
 */
class KioskBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val kiosk = Kiosk(context)
        val action = KioskPolicy.bootAction(kiosk.bootStart, kiosk.isDeviceOwner(), kiosk.canDrawOverlays())
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        when (action) {
            KioskPolicy.BootAction.NONE -> Unit
            KioskPolicy.BootAction.LAUNCH -> try {
                context.startActivity(launch)
            } catch (e: Exception) {
                notifyToOpen(context, launch)
            }
            KioskPolicy.BootAction.NOTIFY -> notifyToOpen(context, launch)
        }
    }

    private fun notifyToOpen(context: Context, launch: Intent) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val manager = context.getSystemService(NotificationManager::class.java)
        // The "device" channel the app creates at first run (NAT-02); made
        // here too in case the app has never been opened since install.
        if (manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "Device", NotificationManager.IMPORTANCE_DEFAULT),
            )
        }
        val label = context.applicationInfo.loadLabel(context.packageManager).toString()
        val icon = context.resources.getIdentifier("ic_stat_luna", "drawable", context.packageName)
            .takeIf { it != 0 } ?: context.applicationInfo.icon
        val tap = PendingIntent.getActivity(
            context,
            0,
            launch,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(icon)
            .setContentTitle("$label restarted")
            .setContentText("Tap to open it again.")
            .setContentIntent(tap)
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification)
        } catch (e: SecurityException) {
            // Notifications turned off for the app: nothing more to do.
        }
    }

    private companion object {
        const val CHANNEL = "device"
        const val NOTIFICATION_ID = 6006
    }
}
