package com.ocopuslabs.luna.spike

import android.annotation.SuppressLint
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

/**
 * The spike's Capacitor plugin (launcher and Spike pages), and the place the
 * measurement harness is wired in. `load()` runs while the bridge is being
 * built, before the first page loads, so:
 *  - harness.js is a document-start script on every origin ("*"), or, on
 *    WebViews without DOCUMENT_START_SCRIPT, injected on page start/finish;
 *  - `window.SpikeNative` exists on every page (remote ones too);
 *  - the client that rewrites the bundled SPA's env.js is installed.
 */
@CapacitorPlugin(name = "Spike")
class SpikePlugin : Plugin() {

    private var harness: String = ""
    private var documentStart = false

    @SuppressLint("JavascriptInterface", "AddJavascriptInterface")
    override fun load() {
        val wv: WebView = bridge.webView
        bridge.setWebViewClient(SpikeWebViewClient(bridge))
        harness = try {
            context.assets.open("public/__spike/harness.js").bufferedReader().use { it.readText() }
        } catch (e: Exception) {
            ""
        }
        if (harness.isNotEmpty() && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try {
                WebViewCompat.addDocumentStartJavaScript(wv, harness, setOf("*"))
                documentStart = true
            } catch (e: Exception) {
                documentStart = false
            }
        }
        wv.addJavascriptInterface(SpikeJsBridge(activity, wv), "SpikeNative")
        bridge.addWebViewListener(object : WebViewListener() {
            override fun onPageStarted(webView: WebView) {
                SpikeState.mark("page.started")
                if (!documentStart && harness.isNotEmpty()) webView.evaluateJavascript(harness, null)
            }

            override fun onPageCommitVisible(view: WebView, url: String) {
                SpikeState.mark("page.commitVisible")
            }

            override fun onPageLoaded(webView: WebView) {
                SpikeState.mark("page.loaded")
                Soak.pageLoads++
                if (!documentStart && harness.isNotEmpty()) webView.evaluateJavascript(harness, null)
            }
        })
        Soak.attach(activity, wv)
        SpikeState.mark("plugin.load")
    }

    private fun js(o: JSONObject) = JSObject.fromJSONObject(o)

    @PluginMethod
    fun info(call: PluginCall) {
        call.resolve(js(DeviceInfo.collect(context).put("harnessDocumentStart", documentStart)))
    }

    @PluginMethod
    fun state(call: PluginCall) {
        val saved = SpikeState.saved(context)
        val o = SpikeState.toJson()
        if (saved != null) {
            o.put("saved", JSONObject().put("mode", saved.mode).put("url", saved.url).put("apiBase", saved.apiBase).put("auto", saved.auto).put("variant", saved.variant))
        }
        call.resolve(js(o))
    }

    /** Save the choice and rebuild the bridge with it (activity re-create). */
    @PluginMethod
    fun launch(call: PluginCall) {
        val mode = call.getString("mode") ?: return call.reject("mode is required")
        val target = SpikeState.Target(
            mode,
            call.getString("url") ?: "",
            call.getString("apiBase") ?: "",
            call.getBoolean("auto", true) ?: true,
            call.getString("variant") ?: "default",
        )
        if (mode == SpikeState.MODE_REMOTE && !target.url.matches(Regex("^https?://.+"))) {
            return call.reject("A remote URL must start with http:// or https://")
        }
        SpikeState.save(context, target)
        call.resolve()
        activity.runOnUiThread { activity.recreate() }
    }

    @PluginMethod
    fun setAuto(call: PluginCall) {
        val saved = SpikeState.saved(context)
        if (saved != null) SpikeState.save(context, saved.copy(auto = call.getBoolean("auto", true) ?: true))
        call.resolve()
    }

    @PluginMethod
    fun openPage(call: PluginCall) {
        SpikeState.requestLauncher(context, call.getString("page") ?: "index.html")
        call.resolve()
        activity.runOnUiThread { activity.recreate() }
    }

    @PluginMethod
    fun log(call: PluginCall) {
        val kind = call.getString("kind") ?: "note"
        val data = call.getObject("data") ?: JSObject()
        call.resolve(js(Results.append(context, kind, data)))
    }

    @PluginMethod
    fun results(call: PluginCall) {
        call.resolve(JSObject().put("jsonl", Results.readAll(context)).put("dir", Results.dir(context).absolutePath))
    }

    @PluginMethod
    fun clearResults(call: PluginCall) {
        Results.clear(context)
        call.resolve()
    }

    @PluginMethod
    fun share(call: PluginCall) {
        Results.share(context, DeviceInfo.collect(context))
        call.resolve()
    }

    @PluginMethod
    fun soakStart(call: PluginCall) {
        call.resolve(js(Soak.start(context, call.getDouble("intervalMinutes") ?: 5.0)))
    }

    @PluginMethod
    fun soakStop(call: PluginCall) {
        call.resolve(js(Soak.stop()))
    }

    @PluginMethod
    fun soakStatus(call: PluginCall) {
        call.resolve(js(Soak.status()))
    }

    /** Missing-config guard for @capacitor/push-notifications (no google-services.json = no FirebaseApp). */
    @PluginMethod
    fun pushStatus(call: PluginCall) {
        val configured = context.resources.getIdentifier("google_app_id", "string", context.packageName) != 0
        var firebaseApps = -1
        try {
            val cls = Class.forName("com.google.firebase.FirebaseApp")
            val apps = cls.getMethod("getApps", android.content.Context::class.java).invoke(null, context) as List<*>
            firebaseApps = apps.size
        } catch (e: Throwable) {
            // firebase not on the classpath or not initialised
        }
        val info = DeviceInfo.collect(context)
        call.resolve(
            JSObject()
                .put("configured", configured && firebaseApps != 0)
                .put("googleServicesJson", configured)
                .put("firebaseApps", firebaseApps)
                .put("gmsPresent", info.optBoolean("gmsPresent")),
        )
    }

    @PluginMethod
    fun exitApp(call: PluginCall) {
        call.resolve()
        activity.runOnUiThread {
            activity.finishAndRemoveTask()
            android.os.Process.killProcess(android.os.Process.myPid())
        }
    }
}
