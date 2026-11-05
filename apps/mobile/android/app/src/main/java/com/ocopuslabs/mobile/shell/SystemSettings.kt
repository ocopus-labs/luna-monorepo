package com.ocopuslabs.mobile.shell

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings

/**
 * Deep links into Android's own settings: the only place a permission
 * refused for good, switched-off location services or a muted notification
 * category can be changed. Each falls back to the app's details page.
 */
object SystemSettings {
    enum class Target(val key: String) {
        APP("app"),
        LOCATION("location"),
        NOTIFICATIONS("notifications"),
        ;

        companion object {
            fun of(key: String?): Target? = entries.firstOrNull { it.key == key }
        }
    }

    /** Opens [target]; [channel] picks one notification category (Android 8+). */
    fun open(context: Context, target: Target, channel: String? = null): Boolean {
        val intent = when (target) {
            Target.APP -> appDetails(context)
            Target.LOCATION -> Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            Target.NOTIFICATIONS -> notifications(context, channel)
        }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            context.startActivity(intent)
            true
        } catch (e: ActivityNotFoundException) {
            try {
                context.startActivity(appDetails(context).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                true
            } catch (e2: ActivityNotFoundException) {
                false
            }
        }
    }

    private fun appDetails(context: Context) =
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))

    private fun notifications(context: Context, channel: String?): Intent {
        val intent = if (channel != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_CHANNEL_ID, channel)
        } else {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        }
        return intent.putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    }
}
