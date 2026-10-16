package com.ocopuslabs.capacitor.hub

import okhttp3.ConnectionSpec
import okhttp3.Dns
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.TlsVersion
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** A hub refused or failed a request; [code] is one of the hub/API error codes. */
class HubException(val code: String, message: String) : IOException(message)

/** A hub answer: status and body text. */
data class HubAnswer(val status: Int, val body: String)

/**
 * A hub this device can talk to: one address, the pinned key, verified
 * identity (the Windows `HubLink`).
 *
 * - **TLS**: 1.3 only, HTTP/1.1 (the hub's ALPN), [PinnedHubTrustManager]
 *   as the only trust; the name is [Hub.HOST] (SNI, `Host`, the hostname
 *   check), resolved by a private DNS to exactly this address, so the system
 *   resolver, a proxy (`Proxy.NO_PROXY`) or a captive portal never get a say.
 * - **Requests** carry the TAURI-03 device headers ([HubRequestSigner]) on
 *   every path but `hello`.
 * - **Events**: `/hub/v1/ws` (signed upgrade); OkHttp pings every 15 s and
 *   drops the socket when the hub stops answering (the hub pings every 20 s).
 */
class HubLink private constructor(
    val address: InetSocketAddress,
    private val http: OkHttpClient,
    private val signer: HubRequestSigner,
) {
    private val base = "https://${Hub.HOST}:${address.port}"

    @Throws(IOException::class)
    fun request(method: String, path: String, query: String = "", body: String? = null): HubAnswer {
        val builder = Request.Builder().url(if (query.isEmpty()) "$base$path" else "$base$path?$query")
        if (path != "${Hub.PREFIX}/hello") {
            val headers = signer.headers(method, path) ?: throw HubException("HUB_NOT_PAIRED", "This device can't sign.")
            for ((k, v) in headers) builder.header(k, v)
        }
        builder.method(method, body?.toRequestBody(JSON))
        http.newCall(builder.build()).execute().use { res: Response ->
            return HubAnswer(res.code, res.body?.string() ?: "")
        }
    }

    /** Hand an outbox batch (`{ commands }`, the stored canonical bytes) to the hub. */
    fun sendCommands(body: String): HubAnswer = request("POST", "${Hub.PREFIX}/commands", body = body)

    /** LAN-02: the outlet replica (rows and the STAFF menu). */
    fun state(): HubAnswer = request("GET", "${Hub.PREFIX}/state")

    /** LAN-02: replica rows changed after [since]. */
    fun changes(since: Long): HubAnswer = request("GET", "${Hub.PREFIX}/changes", query = "since=${since.coerceAtLeast(0)}")

    /** LAN-02: the next outlet call label (`H12`) for the business day, while the hub is authority. */
    fun label(day: String): String? {
        val res = request("POST", "${Hub.PREFIX}/labels", body = JSONObject().put("day", day).toString())
        if (res.status != 200) return null
        val label = runCatching { JSONObject(res.body).optString("callLabel") }.getOrNull() ?: return null
        return label.takeIf { LABEL.matches(it) }
    }

    /**
     * Follow the hub's events until the connection drops (or [stop] counts
     * down). [onEvent] gets each event's JSON text, on OkHttp's reader thread.
     */
    fun subscribe(onEvent: (String) -> Unit, stop: CountDownLatch? = null, onOpen: () -> Unit = {}) {
        val path = "${Hub.PREFIX}/ws"
        val headers = signer.headers("GET", path) ?: throw HubException("HUB_NOT_PAIRED", "This device can't sign.")
        val request = Request.Builder().url("$base$path").apply { for ((k, v) in headers) header(k, v) }.build()
        val closed = CountDownLatch(1)
        var failure: Throwable? = null
        val ws = http.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) = onOpen()

                override fun onMessage(webSocket: WebSocket, text: String) = onEvent(text)

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                    closed.countDown()
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = closed.countDown()

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    failure = if (response != null && response.code in 400..499) {
                        HubException("HUB_UNTRUSTED", "The hub refused this device.")
                    } else {
                        t
                    }
                    closed.countDown()
                }
            },
        )
        try {
            if (stop == null) {
                closed.await()
            } else {
                while (!closed.await(250, TimeUnit.MILLISECONDS)) {
                    if (stop.count == 0L) return
                }
            }
        } finally {
            ws.cancel()
        }
        failure?.let { throw (it as? IOException) ?: IOException("The hub connection dropped.", it) }
    }

    companion object {
        private val JSON = "application/json".toMediaType()
        private val LABEL = Regex("^H\\d{1,4}$")

        /** TLS 1.3 only, the suites OkHttp's modern spec allows. */
        private val TLS13: ConnectionSpec = ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS)
            .tlsVersions(TlsVersion.TLS_1_3)
            .build()

        /** The OkHttp client for one address and one pinned key. */
        fun client(
            address: InetSocketAddress,
            pinnedSpki: ByteArray,
            connectTimeoutMs: Long = 3_000,
            readTimeoutMs: Long = 35_000,
            pingIntervalMs: Long = 15_000,
        ): OkHttpClient {
            val trust = PinnedHubTrustManager(pinnedSpki)
            return OkHttpClient.Builder()
                .sslSocketFactory(PinnedHubTrustManager.socketFactory(trust), trust)
                // The pin replaces names: only our own placeholder name is ever asked for.
                .hostnameVerifier { host, _ -> host == Hub.HOST }
                .dns(object : Dns {
                    override fun lookup(hostname: String): List<InetAddress> {
                        if (hostname != Hub.HOST) throw UnknownHostException(hostname)
                        return listOf(address.address)
                    }
                })
                .proxy(Proxy.NO_PROXY)
                .connectionSpecs(listOf(TLS13))
                .protocols(listOf(Protocol.HTTP_1_1))
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(false)
                .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
                .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
                .writeTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
                .pingInterval(pingIntervalMs, TimeUnit.MILLISECONDS)
                .build()
        }

        /**
         * Connect to [address]: the pinned handshake, then `hello` must name
         * the expected hub and business (else `HUB_UNTRUSTED`).
         */
        @Throws(IOException::class)
        fun connect(
            address: InetSocketAddress,
            businessId: String,
            hubDeviceId: String,
            pinnedSpki: ByteArray,
            signer: HubRequestSigner,
            http: OkHttpClient = client(address, pinnedSpki),
        ): HubLink {
            val link = HubLink(address, http, signer)
            val res = link.request("GET", "${Hub.PREFIX}/hello")
            val hello = runCatching { JSONObject(res.body) }.getOrNull()
            if (res.status != 200 || hello?.optString("hubDeviceId") != hubDeviceId || hello.optString("businessId") != businessId) {
                throw HubException("HUB_UNTRUSTED", "That isn't this business's hub.")
            }
            return link
        }
    }
}
