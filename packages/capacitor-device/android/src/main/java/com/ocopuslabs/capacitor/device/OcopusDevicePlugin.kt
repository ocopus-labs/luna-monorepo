package com.ocopuslabs.capacitor.device

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.pm.PackageInfoCompat
import androidx.core.view.WindowCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * `OcopusDevice` (NAT-03): see packages/capacitor-device/src/definitions.ts
 * for the JS contract. Plugin calls run on Capacitor's plugin thread, not the
 * UI thread, so Keystore work here doesn't block rendering.
 */
@CapacitorPlugin(name = "OcopusDevice")
class OcopusDevicePlugin : Plugin() {
    private lateinit var vault: TokenVault
    private lateinit var keys: DeviceKeys
    private lateinit var gate: BiometricGate
    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }
    private var barsTheme: Pair<Int, Boolean>? = null

    override fun load() {
        vault = TokenVault(context)
        keys = DeviceKeys(context)
        gate = BiometricGate { activity }
    }

    // ── Session token ───────────────────────────────────────────────────

    @PluginMethod
    fun getSessionToken(call: PluginCall) {
        if (!gateEnabled() || gate.unlocked) {
            resolveToken(call)
            return
        }
        gate.authenticate(call.getString("title") ?: DEFAULT_PROMPT_TITLE, null) { result ->
            when (result) {
                BiometricGate.Result.OK -> bridge.execute { resolveToken(call) }
                // No prompt possible (the user removed their screen lock): the
                // gate can't hold, so don't strand the session behind it.
                BiometricGate.Result.UNAVAILABLE -> bridge.execute { resolveToken(call) }
                else -> call.reject("Locked", "LOCKED")
            }
        }
    }

    private fun resolveToken(call: PluginCall) {
        try {
            call.resolve(JSObject().put("token", vault.get() ?: JSObject.NULL))
        } catch (e: Exception) {
            call.reject("Keystore unavailable", "KEYSTORE", e)
        }
    }

    @PluginMethod
    fun setSessionToken(call: PluginCall) {
        val token = call.getString("token")
        if (token.isNullOrEmpty()) {
            call.reject("token is required")
            return
        }
        try {
            vault.set(token)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Keystore unavailable", "KEYSTORE", e)
        }
    }

    @PluginMethod
    fun clearSessionToken(call: PluginCall) {
        vault.clear()
        call.resolve()
    }

    // ── Device id ───────────────────────────────────────────────────────

    @PluginMethod
    fun getDeviceId(call: PluginCall) {
        call.resolve(JSObject().put("deviceId", prefs.getString(KEY_DEVICE_ID, null) ?: JSObject.NULL))
    }

    @PluginMethod
    fun setDeviceId(call: PluginCall) {
        val id = call.getString("deviceId")
        if (id.isNullOrEmpty() || id.length > 64) {
            call.reject("deviceId is required (max 64 characters)")
            return
        }
        prefs.edit().putString(KEY_DEVICE_ID, id).commit()
        call.resolve()
    }

    @PluginMethod
    fun clearDeviceId(call: PluginCall) {
        prefs.edit().remove(KEY_DEVICE_ID).commit()
        call.resolve()
    }

    // ── Device key ──────────────────────────────────────────────────────

    @PluginMethod
    fun getDeviceKey(call: PluginCall) {
        try {
            call.resolve(JSObject().put("key", keys.info()?.let(::keyJson) ?: JSObject.NULL))
        } catch (e: Exception) {
            call.reject("Keystore unavailable", "KEYSTORE", e)
        }
    }

    @PluginMethod
    fun createDeviceKey(call: PluginCall) {
        try {
            call.resolve(JSObject().put("key", keyJson(keys.create())))
        } catch (e: Exception) {
            call.reject("Could not create the device key", "KEYSTORE", e)
        }
    }

    @PluginMethod
    fun clearDeviceKey(call: PluginCall) {
        try {
            keys.clear()
            call.resolve()
        } catch (e: Exception) {
            call.reject("Keystore unavailable", "KEYSTORE", e)
        }
    }

    @PluginMethod
    fun sign(call: PluginCall) {
        val payload = call.getString("payload")
        if (payload == null || payload.length > MAX_PAYLOAD) {
            call.reject("payload is required (max $MAX_PAYLOAD characters)")
            return
        }
        try {
            val signature = keys.sign(payload)
            if (signature == null) call.reject("No device key", "NO_KEY")
            else call.resolve(JSObject().put("signature", signature))
        } catch (e: Exception) {
            call.reject("Could not sign", "KEYSTORE", e)
        }
    }

    private fun keyJson(info: DeviceKeys.Info) = JSObject()
        .put("algorithm", "p256")
        .put("publicKey", info.publicKey)
        .put("security", info.security)

    // ── Biometric gate ──────────────────────────────────────────────────

    @PluginMethod
    fun biometricStatus(call: PluginCall) {
        val status = gate.status()
        val out = JSObject()
            .put("available", status.available)
            .put("gateEnabled", gateEnabled())
            .put("unlocked", gate.unlocked)
        status.reason?.let { out.put("reason", it) }
        call.resolve(out)
    }

    @PluginMethod
    fun authenticate(call: PluginCall) {
        prompt(call) { call.resolve() }
    }

    @PluginMethod
    fun setBiometricGate(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: run {
            call.reject("enabled is required")
            return
        }
        if (!enabled) {
            prefs.edit().putBoolean(KEY_GATE, false).commit()
            call.resolve()
            return
        }
        prompt(call) {
            prefs.edit().putBoolean(KEY_GATE, true).commit()
            call.resolve()
        }
    }

    @PluginMethod
    fun lock(call: PluginCall) {
        gate.lock()
        call.resolve()
    }

    private fun prompt(call: PluginCall, onOk: () -> Unit) {
        gate.authenticate(call.getString("title") ?: DEFAULT_PROMPT_TITLE, call.getString("subtitle")) { result ->
            when (result) {
                BiometricGate.Result.OK -> onOk()
                BiometricGate.Result.CANCELLED -> call.reject("Cancelled", "BIOMETRIC_CANCELLED")
                BiometricGate.Result.UNAVAILABLE -> call.reject("Biometrics unavailable", "BIOMETRIC_UNAVAILABLE")
                BiometricGate.Result.FAILED -> call.reject("Authentication failed", "BIOMETRIC_FAILED")
            }
        }
    }

    private fun gateEnabled() = prefs.getBoolean(KEY_GATE, false)

    override fun handleOnPause() {
        super.handleOnPause()
        if (::gate.isInitialized) gate.onPause()
    }

    override fun handleOnResume() {
        super.handleOnResume()
        if (::gate.isInitialized) gate.onResume()
    }

    // ── Shell ───────────────────────────────────────────────────────────

    @PluginMethod
    fun getInfo(call: PluginCall) {
        val pm = context.packageManager
        val pkg = pm.getPackageInfo(context.packageName, 0)
        val webView = WebViewGate.status(context)
        call.resolve(
            JSObject()
                .put("platform", "android")
                .put("appId", context.packageName)
                .put("version", pkg.versionName ?: "0.0.0")
                .put("build", PackageInfoCompat.getLongVersionCode(pkg))
                .put("model", Build.MODEL ?: "")
                .put("manufacturer", Build.MANUFACTURER ?: "")
                .put("osVersion", Build.VERSION.RELEASE ?: "")
                .put("sdkInt", Build.VERSION.SDK_INT)
                .put("webViewPackage", webView.packageName ?: JSObject.NULL)
                .put("webViewVersion", webView.version ?: JSObject.NULL)
                .put("webViewMajor", webView.major)
                .put("minWebViewMajor", WebViewGate.MIN_MAJOR)
                .put("hasStrongBox", DeviceKeys.hasStrongBox(context)),
        )
    }

    /**
     * Edge-to-edge (Android 15+ always draws behind the bars): Capacitor's
     * SystemBars pads the WebView by the bar insets, so the bar areas show the
     * window's decor background. Paint it the page's background and pick the
     * icon contrast, so the bars follow the app's theme, not the OS one.
     */
    @PluginMethod
    fun setSystemBarsTheme(call: PluginCall) {
        val color = try {
            Color.parseColor(call.getString("color") ?: "")
        } catch (e: IllegalArgumentException) {
            call.reject("color must be #rrggbb")
            return
        }
        val dark = call.getBoolean("dark") ?: false
        barsTheme = color to dark
        bridge.executeOnMainThread {
            applyBarsTheme()
            call.resolve()
        }
    }

    private fun applyBarsTheme() {
        val (color, dark) = barsTheme ?: return
        val window = activity?.window ?: return
        window.decorView.setBackgroundColor(color)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    override fun handleOnConfigurationChanged(newConfig: Configuration?) {
        super.handleOnConfigurationChanged(newConfig)
        // Capacitor's SystemBars resets the decor background on a config
        // change (rotation, night mode); paint ours again after it.
        Handler(Looper.getMainLooper()).post { applyBarsTheme() }
    }

    @PluginMethod
    fun openInBrowser(call: PluginCall) {
        val url = call.getString("url") ?: ""
        val uri = Uri.parse(url)
        if (uri.scheme != "https" && uri.scheme != "http") {
            call.reject("Only http(s) URLs")
            return
        }
        // A browser, explicitly: a plain VIEW intent for one of our App Link
        // paths would come straight back into this app.
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            selector = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            context.startActivity(intent)
            call.resolve()
        } catch (e: ActivityNotFoundException) {
            call.reject("No browser installed")
        }
    }

    @PluginMethod
    fun openStoreListing(call: PluginCall) {
        val id = context.packageName
        val market = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$id")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val web = Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$id"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(market)
        } catch (e: ActivityNotFoundException) {
            try {
                context.startActivity(web)
            } catch (e2: ActivityNotFoundException) {
                call.reject("No store or browser installed")
                return
            }
        }
        call.resolve()
    }

    companion object {
        private const val PREFS = "ocopus.device"
        private const val KEY_DEVICE_ID = "device.id"
        private const val KEY_GATE = "biometric.gate"
        private const val MAX_PAYLOAD = 4096
        private const val DEFAULT_PROMPT_TITLE = "Unlock"
    }
}
