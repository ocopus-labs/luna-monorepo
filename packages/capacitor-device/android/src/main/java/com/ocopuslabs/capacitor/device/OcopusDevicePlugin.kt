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
import android.provider.Settings
import android.util.Base64
import androidx.core.content.pm.PackageInfoCompat
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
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
    private lateinit var kiosk: Kiosk
    private lateinit var offline: OfflineVault
    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }
    private var barsTheme: Pair<Int, Boolean>? = null

    /**
     * Request signing runs here, not on Capacitor's one plugin thread (perf
     * plan §2.6.7), so a burst of signed requests at boot doesn't queue
     * behind the read cache's SQLCipher calls (or they behind it).
     */
    private val signer: ExecutorService = Executors.newFixedThreadPool(2) { r ->
        Thread(r, "OcopusDeviceSign").apply { isDaemon = true }
    }

    private fun offThread(call: PluginCall, work: () -> Unit) {
        try {
            signer.execute(work)
        } catch (e: java.util.concurrent.RejectedExecutionException) {
            call.reject("The app is closing", "KEYSTORE", e)
        }
    }

    override fun load() {
        vault = TokenVault(context)
        keys = DeviceKeys(context)
        gate = BiometricGate { activity }
        kiosk = Kiosk(context)
        offline = OfflineVault(SealedPrefs(context), PinHasher())
        // `load()` runs on the main thread before the WebView loads: only ask
        // whether a sealed token exists, don't decrypt it (perf plan §2.6.12).
        offline.start(vault.hasCiphertext())
    }

    private fun hasToken(): Boolean = try {
        vault.get() != null
    } catch (e: Exception) {
        false
    }

    // ── Session token ───────────────────────────────────────────────────

    @PluginMethod
    fun getSessionToken(call: PluginCall) {
        // The device PIN lock (OFF-02c) holds the token back first.
        try {
            offline.checkTokenRelease()
        } catch (e: OfflineVault.VaultException) {
            call.reject(e.message, e.code)
            return
        }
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
            val previous = try {
                vault.get()
            } catch (e: Exception) {
                null
            }
            vault.set(token)
            offline.onTokenSet(previous != token)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Keystore unavailable", "KEYSTORE", e)
        }
    }

    /**
     * One bridge call per signed request (perf plan §2.6.6): the device-key
     * signature of [payload] plus the session token, under exactly the
     * release rules of [getSessionToken] (a `LOCKED` / `OTHER_USER` lock
     * rejects with that code). With the biometric gate locked it rejects
     * `GATE`, and the page falls back to [sign] + [getSessionToken], which
     * prompts.
     */
    @PluginMethod
    fun signRequest(call: PluginCall) {
        val payload = call.getString("payload")
        if (payload == null || payload.length > MAX_PAYLOAD) {
            call.reject("payload is required (max $MAX_PAYLOAD characters)")
            return
        }
        offThread(call) {
            try {
                offline.checkTokenRelease()
            } catch (e: OfflineVault.VaultException) {
                call.reject(e.message, e.code)
                return@offThread
            }
            if (gateEnabled() && !gate.unlocked) {
                call.reject("Biometric gate locked", "GATE")
                return@offThread
            }
            try {
                val signature = keys.sign(payload)
                if (signature == null) {
                    call.reject("No device key", "NO_KEY")
                    return@offThread
                }
                call.resolve(
                    JSObject().put("signature", signature).put("token", vault.get() ?: JSObject.NULL),
                )
            } catch (e: Exception) {
                call.reject("Could not sign", "KEYSTORE", e)
            }
        }
    }

    @PluginMethod
    fun clearSessionToken(call: PluginCall) {
        // Sign-out: the signed-in person's PIN goes too, unless they kept it.
        offline.onSignOut()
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
        // Unpaired: every PIN set on this device goes with it.
        offline.clearAllPins()
        prefs.edit().remove(KEY_DEVICE_ID).commit()
        call.resolve()
    }

    // ── Device PINs, the lock and the clock (OFF-02c) ─────────────

    private fun offlineCall(call: PluginCall, run: () -> JSObject) {
        try {
            call.resolve(run())
        } catch (e: OfflineVault.VaultException) {
            call.reject(e.message, e.code)
        } catch (e: Exception) {
            call.reject("Keystore unavailable", "KEYSTORE", e)
        }
    }

    private fun js(o: org.json.JSONObject): JSObject = JSObject.fromJSONObject(o)

    @PluginMethod
    fun offlineStatus(call: PluginCall) = offlineCall(call) { js(offline.status()) }

    @PluginMethod
    fun offlineSessionUser(call: PluginCall) = offlineCall(call) {
        js(offline.setSessionUser(call.getString("userId") ?: "", hasToken()))
    }

    @PluginMethod
    fun offlinePinSet(call: PluginCall) = offlineCall(call) {
        js(
            offline.setPin(
                call.getString("userId") ?: "",
                call.getString("pin") ?: "",
                call.getBoolean("keep") ?: false,
                hasToken(),
            ),
        )
    }

    @PluginMethod
    fun offlinePinClear(call: PluginCall) = offlineCall(call) {
        js(offline.clearPin(call.getString("userId") ?: ""))
    }

    @PluginMethod
    fun offlineUnlock(call: PluginCall) = offlineCall(call) {
        val r = offline.unlock(call.getString("userId") ?: "", call.getString("pin") ?: "")
        JSObject()
            .put("unlocked", r.unlocked)
            .put("remaining", r.remaining)
            .put("lockedUntil", r.lockedUntil ?: JSObject.NULL)
            .put("needsOnline", r.needsOnline)
    }

    /** OFF-07: a manager's PIN for an approval; the app stays unlocked as before. */
    @PluginMethod
    fun offlineVerifyApprover(call: PluginCall) = offlineCall(call) {
        val r = offline.verifyApprover(call.getString("userId") ?: "", call.getString("pin") ?: "")
        JSObject()
            .put("verified", r.unlocked)
            .put("remaining", r.remaining)
            .put("lockedUntil", r.lockedUntil ?: JSObject.NULL)
            .put("needsOnline", r.needsOnline)
    }

    @PluginMethod
    fun offlineLock(call: PluginCall) = offlineCall(call) {
        js(offline.lock(hasToken())).also { TokenVault.forgetCached() }
    }

    @PluginMethod
    fun offlineClock(call: PluginCall) = offlineCall(call) {
        val server = call.data.opt("serverMs")
        js(offline.clock(if (server is Number) server.toLong() else null))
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
        offThread(call) {
            try {
                val signature = keys.sign(payload)
                if (signature == null) call.reject("No device key", "NO_KEY")
                else call.resolve(JSObject().put("signature", signature))
            } catch (e: Exception) {
                call.reject("Could not sign", "KEYSTORE", e)
            }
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
        // The decrypted token doesn't outlive the app being in front.
        TokenVault.forgetCached()
    }

    override fun handleOnDestroy() {
        super.handleOnDestroy()
        signer.shutdown()
    }

    override fun handleOnResume() {
        super.handleOnResume()
        if (::gate.isInitialized) gate.onResume()
        // The window flag belongs to the activity; put it back if it was recreated.
        if (::kiosk.isInitialized && kiosk.keepAwake) kiosk.applyKeepAwake(activity, true)
    }

    // ── Kiosk (NAT-06) ──────────────────────────────────────────────────

    @PluginMethod
    fun kioskStatus(call: PluginCall) {
        call.resolve(kioskJson())
    }

    private fun kioskJson(): JSObject {
        val pref = kiosk.lockPreference()
        return JSObject()
            .put("lockTaskMode", kiosk.lockTaskMode())
            .put("deviceOwner", kiosk.isDeviceOwner())
            .put("lockTaskPermitted", kiosk.lockTaskPermitted())
            .put("keepAwake", kiosk.keepAwake)
            .put("bootStart", kiosk.bootStart)
            .put("canDrawOverlays", kiosk.canDrawOverlays())
            .put("ignoringBatteryOptimizations", kiosk.ignoringBatteryOptimizations())
            .put("adminComponent", KioskPolicy.adminComponentName(context.packageName, KioskAdminReceiver::class.java.name))
            .put(
                "lockPreference",
                pref?.let { JSObject().put("deviceId", it.first).put("enabled", it.second) } ?: JSObject.NULL,
            )
    }

    @PluginMethod
    fun setKeepAwake(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: run {
            call.reject("enabled is required")
            return
        }
        bridge.executeOnMainThread {
            kiosk.applyKeepAwake(activity, enabled)
            call.resolve()
        }
    }

    @PluginMethod
    fun startLockTask(call: PluginCall) {
        val act = activity ?: run {
            call.reject("No activity")
            return
        }
        bridge.executeOnMainThread {
            try {
                kiosk.startLockTask(act)
                call.resolve(kioskJson())
            } catch (e: Exception) {
                call.reject("Could not pin the app", "KIOSK", e)
            }
        }
    }

    @PluginMethod
    fun stopLockTask(call: PluginCall) {
        val act = activity ?: run {
            call.reject("No activity")
            return
        }
        bridge.executeOnMainThread {
            try {
                kiosk.stopLockTask(act)
                call.resolve(kioskJson())
            } catch (e: Exception) {
                call.reject("Could not unpin the app", "KIOSK", e)
            }
        }
    }

    @PluginMethod
    fun setKioskLock(call: PluginCall) {
        val id = call.getString("deviceId")
        val enabled = call.getBoolean("enabled")
        if (id.isNullOrEmpty() || id.length > 64 || enabled == null) {
            call.reject("deviceId (max 64 characters) and enabled are required")
            return
        }
        kiosk.setLockPreference(id, enabled)
        call.resolve(kioskJson())
    }

    @PluginMethod
    fun clearKioskLock(call: PluginCall) {
        kiosk.clearLockPreference()
        call.resolve(kioskJson())
    }

    @PluginMethod
    fun setBootStart(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: run {
            call.reject("enabled is required")
            return
        }
        kiosk.bootStart = enabled
        call.resolve(kioskJson())
    }

    /** System settings screens the dedicated-device guide links to. */
    @PluginMethod
    fun openKioskSettings(call: PluginCall) {
        val pkg = Uri.parse("package:${context.packageName}")
        val intent = when (call.getString("screen")) {
            "battery" -> Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            "overlay" -> Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, pkg)
            "security" -> Intent(Settings.ACTION_SECURITY_SETTINGS)
            "app" -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg)
            else -> {
                call.reject("screen must be battery, overlay, security or app")
                return
            }
        }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(intent)
            call.resolve()
        } catch (e: ActivityNotFoundException) {
            try {
                context.startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                call.resolve()
            } catch (e2: ActivityNotFoundException) {
                call.reject("No settings screen")
            }
        }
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
                .put("hasStrongBox", DeviceKeys.hasStrongBox(context))
                .put("appLinkHost", NativeSignIn.appLinkHost(context) ?: JSObject.NULL)
                .put("appLinkVerified", NativeSignIn.appLinkVerified(context, NativeSignIn.appLinkHost(context))),
        )
    }

    // ── Sign-in through the system browser (TAURI-07 shared design) ─────

    @PluginMethod
    fun openAuthSession(call: PluginCall) {
        val uri = Uri.parse(call.getString("url") ?: "")
        // The API's own sign-in page only: https (http only in a debug build
        // against a local API, which the network security config allows).
        if (uri.scheme != "https" && uri.scheme != "http") {
            call.reject("Only http(s) URLs")
            return
        }
        bridge.executeOnMainThread {
            if (NativeSignIn.open(activity, context, uri)) call.resolve()
            else call.reject("No browser installed")
        }
    }

    // ── Files the app downloaded itself ─────────────────────────────────

    @PluginMethod
    fun saveFile(call: PluginCall) {
        val name = call.getString("filename") ?: "download"
        val mime = call.getString("mimeType")?.takeIf { it.matches(Regex("^[\\w.+-]+/[\\w.+-]+\$")) }
            ?: "application/octet-stream"
        val data = call.getString("data")
        if (data.isNullOrEmpty()) {
            call.reject("data is required")
            return
        }
        try {
            val bytes = Base64.decode(data, Base64.DEFAULT)
            if (bytes.size > MAX_FILE_BYTES) {
                call.reject("File too large")
                return
            }
            val saved = NativeFiles.save(context, name, mime, bytes)
            call.resolve(
                JSObject()
                    .put("location", saved.location)
                    .put("uri", saved.uri)
                    .put("filename", NativeFiles.safeName(name)),
            )
        } catch (e: Exception) {
            call.reject("Couldn't save the file", "FILE", e)
        }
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
        private const val PREFS = DeviceCredentials.DEVICE_PREFS
        private const val KEY_DEVICE_ID = DeviceCredentials.KEY_DEVICE_ID
        private const val KEY_GATE = "biometric.gate"
        /**
         * The largest payload [sign] takes, in UTF-16 units like JS's
         * `string.length`: an offline command's signing input (NAT-12;
         * `OFFLINE_SYNC_LIMITS.maxCommandBytes`, which the capture enforces
         * the same way). Request payloads are a few hundred characters.
         */
        private const val MAX_PAYLOAD = 64 * 1024
        private const val MAX_FILE_BYTES = 50 * 1024 * 1024
        private const val DEFAULT_PROMPT_TITLE = "Unlock"
    }
}
