package com.ocopuslabs.mobile.notify

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import com.ocopuslabs.mobile.R

/**
 * The Android notification categories (NAT-02 channels), created natively at
 * process start, before FCM can deliver anything, with names in the device's
 * language (`values-hi`, `values-mr`). The ids are the ones the API targets:
 * `ANDROID_NOTIFICATION_CHANNELS` in `@ocopus/domain` (`push.ts`); a test in
 * `apps/mobile/test` fails if they drift.
 *
 * Creating a channel that exists only renames it; the importance, sound and
 * mute the person chose in system settings are kept (Android owns them once
 * a channel exists).
 */
object NotificationChannels {
    data class Channel(val id: String, val name: Int, val description: Int, val importance: Int)

    val ALL = listOf(
        // New QR orders, kitchen ready, table calls: heads-up with sound.
        Channel("orders", R.string.channel_orders, R.string.channel_orders_description, NotificationManager.IMPORTANCE_HIGH),
        Channel("approvals", R.string.channel_approvals, R.string.channel_approvals_description, NotificationManager.IMPORTANCE_HIGH),
        Channel("stock", R.string.channel_stock, R.string.channel_stock_description, NotificationManager.IMPORTANCE_DEFAULT),
        Channel("summaries", R.string.channel_summaries, R.string.channel_summaries_description, NotificationManager.IMPORTANCE_LOW),
        // The general / fallback category (the manifest's default channel).
        Channel("device", R.string.channel_device, R.string.channel_device_description, NotificationManager.IMPORTANCE_DEFAULT),
    )

    fun ensure(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannels(
            ALL.map { c ->
                NotificationChannel(c.id, context.getString(c.name), c.importance).apply {
                    description = context.getString(c.description)
                    // The copy never carries money or customer data (native-apps-brief §6.4).
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                    enableVibration(c.importance >= NotificationManager.IMPORTANCE_HIGH)
                    enableLights(c.importance >= NotificationManager.IMPORTANCE_HIGH)
                    setShowBadge(c.importance >= NotificationManager.IMPORTANCE_DEFAULT)
                }
            },
        )
    }

    /** Each category and whether the person left it on, for Account › Notifications. */
    fun states(context: Context): List<Triple<String, String, Boolean>> {
        val compat = NotificationManagerCompat.from(context)
        val appOn = compat.areNotificationsEnabled()
        return ALL.map { c ->
            val on = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = context.getSystemService(NotificationManager::class.java)?.getNotificationChannel(c.id)
                appOn && (ch == null || ch.importance != NotificationManager.IMPORTANCE_NONE)
            } else {
                appOn
            }
            Triple(c.id, context.getString(c.name), on)
        }
    }
}
