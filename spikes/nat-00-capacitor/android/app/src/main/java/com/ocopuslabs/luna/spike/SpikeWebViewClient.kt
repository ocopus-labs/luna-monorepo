package com.ocopuslabs.luna.spike

import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient
import org.json.JSONObject
import java.io.ByteArrayInputStream

/**
 * Two spike-only additions to Capacitor's client:
 *
 * 1. Bundled-SPA API origin at runtime. The TAURI-02 SPA bakes its `PUBLIC_*`
 *    values into `/_app/env.js`; serving a rewritten copy lets the launcher
 *    point the same APK at the hosted API, a LAN API or the emulator host
 *    (10.0.2.2) without a rebuild.
 * 2. Renderer crashes (OOM kills during a soak) are logged and the activity is
 *    re-created instead of the app dying, so a 12 h soak records them.
 */
class SpikeWebViewClient(private val bridge: Bridge) : BridgeWebViewClient(bridge) {

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        val url = request.url
        if (SpikeState.mode == SpikeState.MODE_BUNDLED &&
            SpikeState.apiBase.isNotBlank() &&
            url.host == "localhost" &&
            url.path == "/_app/env.js"
        ) {
            try {
                val original = bridge.context.assets.open(if (SpikeState.variant == "legacy") "public/__legacy/_app/env.js" else "public/_app/env.js").bufferedReader().use { it.readText() }
                val quoted = JSONObject.quote(SpikeState.apiBase.trimEnd('/'))
                val patched = original.replace(Regex("PUBLIC_API_BASE:\"[^\"]*\""), "PUBLIC_API_BASE:$quoted")
                return WebResourceResponse("text/javascript", "utf-8", ByteArrayInputStream(patched.toByteArray()))
                    .apply { responseHeaders = mapOf("Cache-Control" to "no-store") }
            } catch (e: Exception) {
                // fall through to the asset as built
            }
        }
        return super.shouldInterceptRequest(view, request)
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        Soak.rendererGone++
        Results.append(
            bridge.context,
            "renderer-gone",
            JSONObject().put("didCrash", detail.didCrash()).put("rendererPriorityAtExit", detail.rendererPriorityAtExit())
                .put("soakRunning", Soak.running),
        )
        super.onRenderProcessGone(view, detail)
        bridge.activity.runOnUiThread { bridge.activity.recreate() }
        return true
    }
}
