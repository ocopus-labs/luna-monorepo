package com.ocopuslabs.mobile

import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.webkit.WebView
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.getcapacitor.BridgeActivity
import com.ocopuslabs.capacitor.device.WebViewGate
import com.ocopuslabs.mobile.shell.LunaChromeClient
import com.ocopuslabs.mobile.shell.LunaShellPlugin
import com.ocopuslabs.mobile.shortcuts.LaunchTarget
import com.ocopuslabs.mobile.shortcuts.LunaShortcuts
import com.ocopuslabs.mobile.widgets.WidgetRefreshWorker
import com.ocopuslabs.mobile.widgets.WidgetStore

/**
 * The Luna staff app shell (NAT-03): Capacitor's BridgeActivity around the
 * bundled SPA. Plugins in node_modules (@capacitor/app,
 * @ocopus/capacitor-device) are registered from capacitor.plugins.json, which
 * `cap sync` writes.
 *
 * Before the bridge loads, the WebView floor check (native-apps-brief §3.4):
 * below Chromium 111 the SPA can't run, so the app shows a native "web
 * engine too old" screen with the update path instead of a white screen.
 */
class MainActivity : BridgeActivity() {
    private var gated = false

    override fun onCreate(savedInstanceState: Bundle?) {
        // The shell's own plugin (permissions, widgets, shortcuts); it lives in
        // this module, so capacitor.plugins.json doesn't list it.
        registerPlugin(LunaShellPlugin::class.java)
        super.onCreate(savedInstanceState)
        reportLaunchTarget(intent)
        // Shortcuts: publish the defaults (and the last business) off the first frame.
        val app = applicationContext
        Thread({ LunaShortcuts.publish(app, WidgetStore(app).context()?.businessName) }, "luna-shortcuts").start()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        reportLaunchTarget(intent)
    }

    /** A shortcut, widget or tile opened the app: rank it for the launcher's suggestions. */
    private fun reportLaunchTarget(launch: Intent?) {
        val uri = launch?.data ?: return
        if (uri.scheme != packageName || uri.host != "go") return
        LaunchTarget.entries.firstOrNull { it.key == uri.lastPathSegment }?.let { LunaShortcuts.reportUsed(this, it) }
    }

    /** BridgeActivity.onCreate calls this to create the bridge and load the SPA. */
    override fun load() {
        val webView = WebViewGate.status(this)
        if (!webView.supported) {
            gated = true
            showWebViewGate(webView)
            return
        }
        super.load()
        // Location for "Use my location": grant the page's request from the
        // Android permission the web layer already asked for (approximate counts).
        bridge?.let { it.webView.webChromeClient = LunaChromeClient(it) }
        // The cold-start benchmark build reads its timing mark over DevTools;
        // Capacitor only allows that in debuggable builds.
        if (BuildConfig.BUILD_TYPE == "benchmark") WebView.setWebContentsDebuggingEnabled(true)
        deliverLaunchNotification()
    }

    /**
     * Push (NAT-02): a notification tapped while the app was killed launches
     * this activity with the FCM extras, but Capacitor only routes taps that
     * arrive through onNewIntent. Hand the launch intent to the plugins the
     * same way; the push plugin retains the `pushNotificationActionPerformed`
     * event until the web layer's listener takes it, and the app opens the
     * notification's screen. A tap while the task exists (even with the
     * process dead) arrives through onNewIntent, which Capacitor routes.
     */
    private fun deliverLaunchNotification() {
        val launch = intent ?: return
        val messageId = launch.getStringExtra("google.message_id") ?: return
        // After the process dies, Android recreates the activity from the
        // task's original intent: never replay a tap that was already handled
        // (a later tap arrives through onNewIntent instead).
        val prefs = getSharedPreferences("ocopus_push", MODE_PRIVATE)
        if (prefs.getString("last_launch_message", null) == messageId) return
        prefs.edit().putString("last_launch_message", messageId).apply()
        bridge?.onNewIntent(launch)
    }

    override fun onResume() {
        super.onResume()
        // The widgets show today's figures as of now when the app is opened.
        // Off the main thread: the first WorkManager.getInstance initialises it.
        if (!gated) {
            val app = applicationContext
            Thread({ WidgetRefreshWorker.refreshSoon(app) }, "luna-widgets").start()
        }
        // Back from the Play Store after updating: re-check, and start for real.
        if (gated && WebViewGate.status(this).supported) recreate()
    }

    private fun showWebViewGate(status: WebViewGate.Status) {
        val ink = Color.parseColor("#151719")
        val paper = Color.parseColor("#FAFAF7")
        val lime = Color.parseColor("#C9F36A")
        val muted = Color.parseColor("#B8BCC2")
        val appName = getString(R.string.app_name)
        fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()
        fun text(value: String, sizeSp: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
            text = value
            setTextColor(color)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
            if (bold) typeface = Typeface.DEFAULT_BOLD
            setLineSpacing(0f, 1.25f)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
                .apply { bottomMargin = dp(16) }
        }

        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(32), dp(48), dp(32), dp(48))
            addView(text(getString(R.string.webview_gate_title), 24f, paper, bold = true))
            addView(
                text(
                    getString(
                        R.string.webview_gate_body,
                        appName,
                        WebViewGate.MIN_MAJOR,
                        status.version ?: getString(R.string.webview_gate_unknown_version),
                    ),
                    16f,
                    paper,
                ),
            )
            addView(text(getString(R.string.webview_gate_steps, appName), 15f, muted))
            addView(
                Button(this@MainActivity).apply {
                    text = getString(R.string.webview_gate_update)
                    isAllCaps = false
                    setTextColor(ink)
                    setBackgroundColor(lime)
                    minHeight = dp(48)
                    setOnClickListener { openWebViewListing(status.packageName) }
                },
            )
            addView(
                Button(this@MainActivity).apply {
                    text = getString(R.string.webview_gate_retry)
                    isAllCaps = false
                    setTextColor(paper)
                    setBackgroundColor(Color.TRANSPARENT)
                    minHeight = dp(48)
                    setOnClickListener { recreate() }
                },
            )
        }
        val root = ScrollView(this).apply {
            setBackgroundColor(ink)
            isFillViewport = true
            addView(column)
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v: View, insets: WindowInsetsCompat ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        window.decorView.setBackgroundColor(ink)
        setContentView(root)
    }

    private fun openWebViewListing(provider: String?) {
        val pkg = provider ?: "com.google.android.webview"
        val market = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$pkg"))
        val web = Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$pkg"))
        try {
            startActivity(market)
        } catch (e: ActivityNotFoundException) {
            try {
                startActivity(web)
            } catch (e2: ActivityNotFoundException) {
                // No Play Store and no browser (a locked-down terminal): the
                // text already says to ask the supplier for a firmware update.
            }
        }
    }
}
