package com.ocopuslabs.mobile.shell

import android.Manifest
import android.os.Build
import android.view.HapticFeedbackConstants
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.ocopuslabs.mobile.notify.NotificationChannels
import com.ocopuslabs.mobile.permissions.AppPermission
import com.ocopuslabs.mobile.permissions.PermissionReader
import com.ocopuslabs.mobile.shortcuts.LunaShortcuts
import com.ocopuslabs.mobile.widgets.WidgetContext
import com.ocopuslabs.mobile.widgets.WidgetRefreshWorker
import com.ocopuslabs.mobile.widgets.WidgetRenderer
import com.ocopuslabs.mobile.widgets.WidgetStore

/**
 * The app shell's own native side (`LunaShell`, registered by MainActivity;
 * web: `apps/web/src/lib/native/luna-shell.ts`): permission state and asks,
 * system settings links, notification categories, the widgets' business
 * context, launcher shortcuts and haptics. Every permission is asked only
 * from a person's tap, after the web layer showed why.
 */
@CapacitorPlugin(
    name = "LunaShell",
    permissions = [
        Permission(alias = "location", strings = [Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION]),
        Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
        Permission(alias = "camera", strings = [Manifest.permission.CAMERA]),
        Permission(alias = "nearby", strings = [Manifest.permission.BLUETOOTH_CONNECT]),
    ],
)
class LunaShellPlugin : Plugin() {
    private val reader by lazy { PermissionReader(context) }

    @PluginMethod
    fun permissions(call: PluginCall) {
        val out = JSObject()
        AppPermission.entries.forEach { out.put(it.key, reader.status(it, activity).wire) }
        out.put("locationServices", reader.locationServicesOn())
        out.put("preciseLocation", reader.preciseLocation())
        call.resolve(out)
    }

    @PluginMethod
    fun requestPermission(call: PluginCall) {
        val permission = AppPermission.of(call.getString("name"))
            ?: return call.reject("Unknown permission", "BAD_REQUEST")
        if (reader.requestNames(permission).isEmpty() || reader.facts(permission, activity).granted) {
            return resolveStatus(call, permission)
        }
        requestPermissionForAlias(permission.key, call, "permissionResult")
    }

    @PermissionCallback
    private fun permissionResult(call: PluginCall) {
        val permission = AppPermission.of(call.getString("name")) ?: return call.reject("Unknown permission")
        reader.recordAnswer(permission, activity)
        resolveStatus(call, permission)
    }

    private fun resolveStatus(call: PluginCall, permission: AppPermission) {
        call.resolve(
            JSObject()
                .put("status", reader.status(permission, activity).wire)
                .put("locationServices", reader.locationServicesOn())
                .put("preciseLocation", reader.preciseLocation()),
        )
    }

    @PluginMethod
    fun openSettings(call: PluginCall) {
        val target = SystemSettings.Target.of(call.getString("target"))
            ?: return call.reject("Unknown settings screen", "BAD_REQUEST")
        val channel = call.getString("channel")?.takeIf { id -> NotificationChannels.ALL.any { it.id == id } }
        call.resolve(JSObject().put("opened", SystemSettings.open(context, target, channel)))
    }

    @PluginMethod
    fun notificationChannels(call: PluginCall) {
        NotificationChannels.ensure(context)
        val list = JSArray()
        NotificationChannels.states(context).forEach { (id, name, on) ->
            list.put(JSObject().put("id", id).put("name", name).put("enabled", on))
        }
        call.resolve(JSObject().put("channels", list))
    }

    /** The business on screen, for the widgets and the "open <business>" shortcut. */
    @PluginMethod
    fun setWidgetContext(call: PluginCall) {
        val next = WidgetContext.of(
            call.getString("userId") ?: "",
            call.getString("businessId") ?: "",
            call.getString("businessName") ?: "",
            call.getString("basePath") ?: "",
            call.getString("role") ?: "",
            call.getBoolean("shared", false) ?: false,
        ) ?: return call.reject("Bad widget context", "BAD_REQUEST")
        val store = WidgetStore(context)
        val changed = store.setContext(next, getConfig().getString("apiBase"), versionName())
        LunaShortcuts.publish(context, next.businessName)
        if (changed) {
            WidgetRenderer.updateAll(context)
            WidgetRefreshWorker.refreshSoon(context, force = true)
        }
        call.resolve()
    }

    /** Sign-out: the widgets forget the business and every saved figure. */
    @PluginMethod
    fun clearWidgetContext(call: PluginCall) {
        WidgetStore(context).clear()
        LunaShortcuts.publish(context, null)
        WidgetRenderer.updateAll(context)
        call.resolve()
    }

    @PluginMethod
    fun haptic(call: PluginCall) {
        val view = bridge?.webView ?: return call.resolve()
        val constant = when (call.getString("kind")) {
            "error" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
            else -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.KEYBOARD_TAP
        }
        activity?.runOnUiThread { view.performHapticFeedback(constant) }
        call.resolve()
    }

    private fun versionName(): String = try {
        context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "0.0.0"
    } catch (e: Exception) {
        "0.0.0"
    }
}
