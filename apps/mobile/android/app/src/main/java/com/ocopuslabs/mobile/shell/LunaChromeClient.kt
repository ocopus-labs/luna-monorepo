package com.ocopuslabs.mobile.shell

import android.content.pm.PackageManager
import android.webkit.GeolocationPermissions
import androidx.core.content.ContextCompat
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebChromeClient
import com.ocopuslabs.mobile.permissions.PermissionPolicy

/**
 * Capacitor's WebChromeClient with one change: a page geolocation request is
 * granted when **either** location permission is held. Capacitor's own
 * check wants both, so after someone picks "Approximate" (Android 12+) it
 * would show Android's dialog again on every "Use my location". The ask
 * itself comes from the web layer's rationale (`LunaShell.requestPermission`);
 * with neither held, Capacitor's flow runs as before. Only the app's own
 * origin (https://localhost) is ever loaded in this WebView.
 */
class LunaChromeClient(private val bridge: Bridge) : BridgeWebChromeClient(bridge) {
    override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
        val context = bridge.context
        val held = listOf(PermissionPolicy.COARSE_LOCATION, PermissionPolicy.FINE_LOCATION).any {
            ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED
        }
        if (held) callback.invoke(origin, true, false) else super.onGeolocationPermissionsShowPrompt(origin, callback)
    }
}
