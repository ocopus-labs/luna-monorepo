package com.ocopuslabs.mobile.permissions

import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat

/**
 * Reads [PermissionFacts] from Android for [PermissionPolicy]. The only state
 * it keeps is whether our last ask for each permission ended refused for
 * good (app-private preferences; Android doesn't expose it).
 */
class PermissionReader(private val context: Context) {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun status(permission: AppPermission, activity: Activity?): PermissionStatus =
        PermissionPolicy.status(facts(permission, activity))

    fun facts(permission: AppPermission, activity: Activity?): PermissionFacts {
        val sdk = Build.VERSION.SDK_INT
        val names = PermissionPolicy.manifestNames(permission, sdk)
        val held = names.filter { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }.toSet()
        val granted = PermissionPolicy.granted(permission, held, sdk)
        if (granted && prefs.getBoolean(permission.key, false)) prefs.edit().remove(permission.key).apply()
        return PermissionFacts(
            hardware = hasHardware(permission),
            runtime = names.isNotEmpty(),
            granted = granted,
            refusedForGood = !granted && prefs.getBoolean(permission.key, false),
            showRationale = activity != null && names.any { ActivityCompat.shouldShowRequestPermissionRationale(activity, it) },
            enabledInSettings = permission != AppPermission.NOTIFICATIONS ||
                NotificationManagerCompat.from(context).areNotificationsEnabled(),
        )
    }

    /** Android names to request now (empty = nothing to ask on this version). */
    fun requestNames(permission: AppPermission): Array<String> =
        PermissionPolicy.manifestNames(permission, Build.VERSION.SDK_INT).toTypedArray()

    /** After Android's dialog: a refusal with no rationale left is final until settings. */
    fun recordAnswer(permission: AppPermission, activity: Activity?) {
        val facts = facts(permission, activity)
        val final = PermissionPolicy.refusedForGood(facts)
        prefs.edit().putBoolean(permission.key, final).apply()
    }

    /** Approximate only (Android 12+ "Approximate"): the map pin may be off by a few hundred metres. */
    fun preciseLocation(): Boolean =
        ContextCompat.checkSelfPermission(context, PermissionPolicy.FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    /** Location services (the quick-settings "Location" switch) are on. */
    fun locationServicesOn(): Boolean {
        val manager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return false
        return LocationManagerCompat.isLocationEnabled(manager)
    }

    private fun hasHardware(permission: AppPermission): Boolean {
        val pm = context.packageManager
        return when (permission) {
            AppPermission.CAMERA -> pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
            AppPermission.NEARBY -> pm.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH)
            AppPermission.LOCATION -> pm.hasSystemFeature(PackageManager.FEATURE_LOCATION)
            AppPermission.NOTIFICATIONS -> true
        }
    }

    companion object {
        private const val PREFS = "luna.permissions.refused"
    }
}
