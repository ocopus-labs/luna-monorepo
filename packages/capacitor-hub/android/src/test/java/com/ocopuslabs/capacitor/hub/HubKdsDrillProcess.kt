package com.ocopuslabs.capacitor.hub

import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.math.BigInteger
import java.net.InetAddress
import java.net.InetSocketAddress
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPrivateKeySpec
import java.util.Base64
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * NAT-13's end-to-end KDS: the Android plugin's Kotlin (trust list from the
 * real API, pinned TLS, signed requests, the find-connect-follow loop, the
 * link state) as a JVM process, driven by `apps/api/test/lan-hub.e2e-spec.ts`
 * (NAT-13 block) against the REAL Rust hub and a REAL API on `pos_test`.
 * Only the Android glue is missing: no `NsdManager` on a JVM (the hub is
 * found at its typed address) and the Keystore key is the deterministic test
 * key the e2e paired the device with.
 *
 * The e2e plays the WebView: it calls the same operations the page calls on
 * the plugin through a loopback control server (`/status`, `/events`,
 * `/send`, `/read`, `/stop`), exactly the `HubBridge` surface.
 *
 * Skipped unless `NAT13_DRILL_FILE` names the drill's setup JSON.
 */
class HubKdsDrillProcess {
    /** The same P-256 key as the e2e's `seedKey(seed)` / the Rust `TestSigner`: d = [0x11, seed × 31]. */
    private fun seedKey(seed: Int): PrivateKey {
        val d = ByteArray(32) { seed.toByte() }.also { it[0] = 0x11 }
        val params = AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }
            .getParameterSpec(ECParameterSpec::class.java)
        return KeyFactory.getInstance("EC").generatePrivate(ECPrivateKeySpec(BigInteger(1, d), params))
    }

    @Test
    fun drillKds() {
        val setupPath = System.getenv("NAT13_DRILL_FILE")
        assumeTrue("NAT13_DRILL_FILE not set; skipped", !setupPath.isNullOrEmpty())
        val setup = JSONObject(File(setupPath!!).readText())
        val businessId = setup.getString("businessId")
        val deviceId = setup.getString("deviceId")
        val key = seedKey(setup.getInt("seed"))
        val creds = object : HubCredentials {
            override fun deviceId() = deviceId

            override fun sessionToken() = setup.getString("token")

            override fun sign(payload: String): String {
                val s = Signature.getInstance("SHA256withECDSA")
                s.initSign(key)
                s.update(payload.toByteArray(Charsets.UTF_8))
                return Base64.getUrlEncoder().withoutPadding().encodeToString(s.sign())
            }

            override fun clockSkewMs() = 0L
        }
        val trustClient = TrustClient(setup.getString("apiBase"), creds, "0.1.0-nat13")
        var cached: String? = null
        val fetchTrust: () -> HubTrust? = {
            val raw = try {
                trustClient.fetch(businessId).also { cached = it }
            } catch (e: Exception) {
                cached
            }
            raw?.let(HubTrust::parse)
        }
        val trust = fetchTrust() ?: error("no trust list")
        check(trust.hubDeviceId != null && trust.hubSpki != null) { "no hub to pin" }

        val events = Collections.synchronizedList(ArrayList<String>())
        val statuses = Collections.synchronizedList(ArrayList<String>())
        var status = HubStatus("searching", trust.hubDeviceId)
        val state = HubLinkState()
        val stop = CountDownLatch(1)
        val signer = HubRequestSigner(creds)
        val deps = object : HubClientLoop.Deps {
            override fun trust(): HubTrust? = fetchTrust()

            override fun browse(hubDeviceId: String) = emptyList<InetSocketAddress>()

            override fun stored(): Pair<String?, String?> = null to setup.getString("hubAddress")

            override fun saveLast(address: String) {}

            override fun connect(address: InetSocketAddress, hubDeviceId: String, spki: ByteArray): HubClientLoop.Conn =
                HubRuntime.LinkConn(HubLink.connect(address, businessId, hubDeviceId, spki, signer), stop)

            override fun sleep(ms: Long) = !stop.await(ms, TimeUnit.MILLISECONDS)

            override fun stopped() = stop.count == 0L
        }
        val loop = HubClientLoop(businessId, deviceId, trust, deps, state, { s ->
            status = s
            statuses += s.state
        }, { text -> events += text })
        val thread = Thread({ loop.run() }, "kds-hub-client").apply { isDaemon = true; start() }

        val link = { (loop.current as? HubRuntime.LinkConn)?.link }
        val control = MockWebServer()
        control.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val url = request.requestUrl!!
                fun json(o: Any, code: Int = 200) = MockResponse().setResponseCode(code).setBody(o.toString())
                return try {
                    when (url.encodedPath) {
                        "/status" -> json(
                            JSONObject()
                                .put("state", status.state)
                                .put("address", status.address ?: JSONObject.NULL)
                                .put("holdsHeld", state.holdsHeld(businessId))
                                .put("events", events.size)
                                .put("statuses", JSONArray(synchronized(statuses) { statuses.toList() })),
                        )
                        "/events" -> {
                            val from = url.queryParameter("from")?.toIntOrNull() ?: 0
                            json(JSONArray(synchronized(events) { events.drop(from) }))
                        }
                        "/send" -> {
                            val l = link() ?: return json(JSONObject().put("code", "HUB_UNREACHABLE"), 503)
                            val res = l.sendCommands(request.body.readUtf8())
                            json(JSONObject().put("status", res.status).put("body", res.body))
                        }
                        "/read" -> {
                            val l = link() ?: return json(JSONObject().put("code", "HUB_UNREACHABLE"), 503)
                            val since = url.queryParameter("since")?.toLongOrNull()
                            val res = if (since == null) l.state() else l.changes(since)
                            json(JSONObject().put("status", res.status).put("body", res.body))
                        }
                        "/stop" -> {
                            stop.countDown()
                            json(JSONObject().put("ok", true))
                        }
                        else -> json(JSONObject().put("code", "NOT_FOUND"), 404)
                    }
                } catch (e: Exception) {
                    json(JSONObject().put("code", (e as? HubException)?.code ?: "HUB_UNREACHABLE"), 503)
                }
            }
        }
        control.start(InetAddress.getByName("127.0.0.1"), 0)
        File(setup.getString("controlFile")).writeText(JSONObject().put("port", control.port).toString())
        try {
            stop.await(setup.optLong("maxMs", 30 * 60_000L), TimeUnit.MILLISECONDS)
        } finally {
            stop.countDown()
            thread.join(5_000)
            control.shutdown()
        }
    }
}
