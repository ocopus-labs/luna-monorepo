package com.ocopuslabs.capacitor.hub

import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The find-connect-follow loop (the Windows `hub_client_start` task): backoff
 * 2 s doubling to 30 s, reset after a connection, the trust list re-read
 * before every search, the link state the drain worker reads, and a real
 * pinned WebSocket that drops and comes back.
 */
class HubReconnectTest {
    private val biz = "biz-12345678"
    private val me = "dev-kds-0001"
    private val spki = byteArrayOf(1, 2, 3)
    private val servers = ArrayList<MockWebServer>()

    @After
    fun tearDown() = servers.forEach { runCatching { it.shutdown() } }

    private class FakeConn(
        override val address: InetSocketAddress,
        val events: List<String>,
        val drop: Boolean = true,
        val opens: Boolean = true,
        val during: () -> Unit = {},
    ) : HubClientLoop.Conn {
        override fun follow(onOpen: () -> Unit, onEvent: (String) -> Unit) {
            // A hub that refuses the signed upgrade never opens.
            if (!opens) throw IOException("upgrade refused")
            onOpen()
            events.forEach(onEvent)
            during()
            if (drop) throw IOException("dropped")
        }
    }

    /** A scripted world: connect answers per attempt, sleeps recorded (and stop after [maxSleeps]). */
    private inner class World(
        val connects: MutableList<(InetSocketAddress) -> HubClientLoop.Conn?>,
        var trust: HubTrust? = HubTrust("dev-hub-0001", spki),
        val maxSleeps: Int = 8,
    ) : HubClientLoop.Deps {
        val sleeps = ArrayList<Long>()
        val connectedTo = ArrayList<Pair<String, String>>()
        var saved: String? = null
        var stopped = false
        var trustReads = 0

        override fun trust(): HubTrust? {
            trustReads++
            return trust
        }

        override fun browse(hubDeviceId: String) = emptyList<InetSocketAddress>()

        override fun stored(): Pair<String?, String?> = "192.168.1.20" to null

        override fun saveLast(address: String) {
            saved = address
        }

        override fun connect(address: InetSocketAddress, hubDeviceId: String, spki: ByteArray): HubClientLoop.Conn {
            connectedTo += HubAddresses.format(address) to hubDeviceId
            val next = if (connects.isEmpty()) null else connects.removeAt(0)
            return next?.invoke(address) ?: throw IOException("no hub")
        }

        override fun sleep(ms: Long): Boolean {
            sleeps += ms
            if (sleeps.size >= maxSleeps) stopped = true
            return !stopped
        }

        override fun stopped() = stopped
    }

    @Test
    fun `backs off 2 s doubling to 30 s while the hub can't be found`() {
        val w = World(mutableListOf(), maxSleeps = 7)
        val statuses = ArrayList<HubStatus>()
        HubClientLoop(biz, me, HubTrust("dev-hub-0001", spki), w, HubLinkState(), { statuses += it }, {}).run()
        assertEquals(listOf(2_000L, 4_000L, 8_000L, 16_000L, 30_000L, 30_000L, 30_000L), w.sleeps)
        assertTrue(statuses.all { it.state == "searching" && it.hubDeviceId == "dev-hub-0001" })
        // The trust list is re-read before every search but the first.
        assertEquals(6, w.trustReads)
    }

    @Test
    fun `a connection resets the backoff, a drop goes back to searching and reconnects`() {
        val events = listOf("""{"type":"authority","authority":"hub","queued":2}""", """{"type":"cloud","event":"order:created","data":{}}""")
        val w = World(
            mutableListOf(
                { null }, // not found
                { a -> FakeConn(a, events) }, // connects, follows, drops
                { a -> FakeConn(a, emptyList()) },
            ),
            maxSleeps = 4,
        )
        val state = HubLinkState()
        val statuses = ArrayList<HubStatus>()
        val got = ArrayList<String>()
        val holdsWhileConnected = ArrayList<Boolean>()
        HubClientLoop(biz, me, HubTrust("dev-hub-0001", spki), w, state, {
            statuses += it
            if (it.state == "connected") holdsWhileConnected += state.holdsHeld(biz)
        }, { got += it; holdsWhileConnected += state.holdsHeld(biz) }).run()
        assertEquals(listOf(2_000L, 2_000L, 2_000L, 4_000L), w.sleeps)
        assertEquals(events, got)
        assertEquals("192.168.1.20:47800", w.saved)
        val states = statuses.map { it.state }
        assertEquals(listOf("searching", "searching", "connected", "searching", "searching", "connected", "searching", "searching"), states)
        assertEquals(HubSource.LAST, statuses.first { it.state == "connected" }.source)
        // While connected under hub authority the drain worker must yield; once dropped, not.
        assertEquals(listOf(false, true, true), holdsWhileConnected.take(3))
        assertFalse(state.holdsHeld(biz))
    }

    @Test
    fun `a moved hub is followed, a cleared one reports none and waits a minute`() {
        val w = World(mutableListOf(), maxSleeps = 3)
        w.trust = HubTrust("dev-hub-0002", byteArrayOf(9))
        val statuses = ArrayList<HubStatus>()
        var reads = 0
        val deps = object : HubClientLoop.Deps by w {
            override fun trust(): HubTrust? {
                reads++
                return if (reads == 1) HubTrust("dev-hub-0002", byteArrayOf(9)) else HubTrust(null, null)
            }
        }
        HubClientLoop(biz, me, HubTrust("dev-hub-0001", spki), deps, HubLinkState(), { statuses += it }, {}).run()
        assertEquals("dev-hub-0001", w.connectedTo[0].second)
        assertEquals("dev-hub-0002", w.connectedTo[1].second)
        assertEquals("none", statuses.last().state)
        assertEquals(HubClientLoop.NO_HUB_RECHECK_MS, w.sleeps.last())
        // This device becoming the hub is "none" too.
        val w2 = World(mutableListOf(), maxSleeps = 2)
        w2.trust = HubTrust(me, spki)
        val s2 = ArrayList<HubStatus>()
        HubClientLoop(biz, me, HubTrust("dev-hub-0001", spki), w2, HubLinkState(), { s2 += it }, {}).run()
        assertEquals("none", s2.last().state)
    }

    @Test
    fun `the link state holds only for this business, connected, under hub authority or a fresh drain`() {
        var t = 0L
        val s = HubLinkState { t }
        assertFalse(s.holdsHeld(biz))
        s.connected(biz)
        assertFalse(s.holdsHeld(biz))
        s.onEvent(biz, """{"type":"authority","authority":"hub","queued":1}""")
        assertTrue(s.holdsHeld(biz))
        assertFalse(s.holdsHeld("biz-other-000"))
        s.onEvent("biz-other-000", """{"type":"authority","authority":"cloud","queued":0}""")
        assertTrue(s.holdsHeld(biz))
        s.onEvent(biz, """{"type":"authority","authority":"draining","queued":1}""")
        t += HubLinkState.DRAIN_WAIT_MS - 1
        assertTrue(s.holdsHeld(biz))
        t += 1
        assertFalse("after the drain wait the device sends itself", s.holdsHeld(biz))
        s.onEvent(biz, """{"type":"authority","authority":"hub","queued":1}""")
        assertTrue(s.holdsHeld(biz))
        s.lost(biz)
        assertFalse(s.holdsHeld(biz))
        s.connected(biz)
        assertFalse("authority is re-announced on connect", s.holdsHeld(biz))
        s.onEvent(biz, "not json")
        s.onEvent(biz, """{"type":"authority","authority":"bogus"}""")
        assertFalse(s.holdsHeld(biz))
    }

    @Test
    fun `the end of a hold is reported once, so the drain can run at once`() {
        var t = 0L
        val s = HubLinkState { t }
        val released = ArrayList<String>()
        s.onRelease = { released += it }
        s.connected(biz)
        s.authority(biz, "hub")
        s.authority(biz, "hub")
        assertTrue(released.isEmpty())
        s.authority(biz, "draining") // still holding within the drain wait
        assertTrue(released.isEmpty())
        s.authority(biz, "cloud") // handed back
        assertEquals(listOf(biz), released)
        s.authority(biz, "hub")
        s.lost(biz) // the link dropped mid-outage
        assertEquals(listOf(biz, biz), released)
        s.lost(biz)
        assertEquals(2, released.size)
        // Another business taking over the state releases the first one.
        s.connected(biz)
        s.authority(biz, "hub")
        s.connected("biz-other-000")
        assertEquals(listOf(biz, biz, biz), released)
    }

    @Test
    fun `a hub that accepts hello but refuses the signed upgrade is never connected`() {
        val w = World(mutableListOf({ a -> FakeConn(a, emptyList(), opens = false) }), maxSleeps = 2)
        val state = HubLinkState()
        val statuses = ArrayList<HubStatus>()
        HubClientLoop(biz, me, HubTrust("dev-hub-0001", spki), w, state, { statuses += it }, {}).run()
        assertTrue(statuses.none { it.state == "connected" })
        assertEquals(null, w.saved)
        // No reset: still backing off.
        assertEquals(listOf(2_000L, 4_000L), w.sleeps)
        assertFalse(state.holdsHeld(biz))
    }

    @Test
    fun `a replaced loop winding down never touches the link state the new loop owns`() {
        val state = HubLinkState()
        var current = true
        // The old loop: connected under hub authority, then replaced while
        // still following; its link drops afterwards.
        val old = World(
            mutableListOf({ a ->
                FakeConn(a, listOf("""{"type":"authority","authority":"hub","queued":1}"""), during = {
                    current = false
                    // The new loop is up for the same business and the hub is in charge.
                    state.connected(biz)
                    state.authority(biz, "hub")
                })
            }),
            maxSleeps = 1,
        )
        HubClientLoop(biz, me, HubTrust("dev-hub-0001", spki), old, state, {}, {}, isCurrent = { current }).run()
        assertTrue("the old loop's drop must not clear the new hold", state.holdsHeld(biz))
        // Nor can a stale loop fake one: events after replacement are ignored.
        val fresh = HubLinkState()
        val stale = World(
            mutableListOf({ a ->
                FakeConn(a, listOf("""{"type":"authority","authority":"hub","queued":1}"""), drop = true)
            }),
            maxSleeps = 1,
        )
        HubClientLoop(biz, me, HubTrust("dev-hub-0001", spki), stale, fresh, {}, {}, isCurrent = { false }).run()
        assertFalse(fresh.holdsHeld(biz))
    }

    @Test
    fun `a refused trust list is forgotten and means no hub, an unreachable API keeps the saved one`() {
        val spkiB64 = java.util.Base64.getEncoder().encodeToString(FakeCredentials().keyPair.public.encoded)
        val list = """{"devices":[{"id":"dev-hub-0001","publicKey":"$spkiB64","keyAlgorithm":"p256","isHub":true,"revoked":false}]}"""
        var saved: String? = null
        var forgot = 0
        fun read(fetch: () -> String) = HubRuntime.readTrust(fetch, { saved = it }, { saved }, { forgot++; saved = null })
        assertEquals("dev-hub-0001", read { list }!!.hubDeviceId)
        assertEquals(list, saved)
        // Offline (a socket error, a 5xx): the copy saved while online.
        assertEquals("dev-hub-0001", read { throw IOException("down") }!!.hubDeviceId)
        assertEquals("dev-hub-0001", read { throw HubException("HUB_TRUST_UNAVAILABLE", "503") }!!.hubDeviceId)
        // Refused (401/403, signed out, unpaired): forgotten, no hub to follow.
        for (code in listOf("HUB_TRUST_REFUSED", "HUB_NOT_SIGNED_IN", "HUB_NOT_PAIRED")) {
            saved = list
            val t = read { throw HubException(code, "refused") }!!
            assertEquals(null, t.hubDeviceId)
            assertEquals(null, saved)
        }
        assertEquals(3, forgot)
        // Nothing saved and offline: unknown.
        assertEquals(null, read { throw IOException("down") })
    }

    @Test
    fun `a real pinned WebSocket - events arrive, the hub drops it, the loop reconnects`() {
        val hub = hubCert()
        val srv = tlsServer(hub).also(servers::add)
        val opened = AtomicInteger()
        val serverSockets = CopyOnWriteArrayList<WebSocket>()
        fun hello() = MockResponse().setBody("""{"hubDeviceId":"dev-hub-0001","businessId":"$biz"}""")
        fun ws(close: Boolean) = MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                opened.incrementAndGet()
                serverSockets += webSocket
                webSocket.send("""{"type":"authority","authority":"hub","queued":0}""")
                webSocket.send("""{"type":"hub","event":"order:created","data":{"id":"o${opened.get()}"}}""")
                if (close) webSocket.close(1001, "hub going away")
            }
        })
        srv.enqueue(hello())
        srv.enqueue(ws(close = true))
        srv.enqueue(hello())
        srv.enqueue(ws(close = false))

        val creds = FakeCredentials()
        val addr = InetSocketAddress(InetAddress.getByName("127.0.0.1"), srv.port)
        val stop = CountDownLatch(1)
        val events = Collections.synchronizedList(ArrayList<String>())
        val statuses = Collections.synchronizedList(ArrayList<HubStatus>())
        val secondConnected = CountDownLatch(2)
        val state = HubLinkState()
        val deps = object : HubClientLoop.Deps {
            override fun trust() = HubTrust("dev-hub-0001", spkiOf(hub))
            override fun browse(hubDeviceId: String) = emptyList<InetSocketAddress>()
            override fun stored(): Pair<String?, String?> = null to "127.0.0.1:${srv.port}"
            override fun saveLast(address: String) {}
            override fun connect(address: InetSocketAddress, hubDeviceId: String, spki: ByteArray): HubClientLoop.Conn {
                val link = HubLink.connect(address, biz, hubDeviceId, spki, HubRequestSigner(creds))
                return object : HubClientLoop.Conn {
                    override val address = address
                    override fun follow(onOpen: () -> Unit, onEvent: (String) -> Unit) = link.subscribe(onEvent, stop, onOpen)
                }
            }
            override fun sleep(ms: Long) = !stop.await(50, TimeUnit.MILLISECONDS) // fast for the test
            override fun stopped() = stop.count == 0L
        }
        val loop = HubClientLoop(biz, me, HubTrust("dev-hub-0001", spkiOf(hub)), deps, state, {
            statuses += it
            if (it.state == "connected") secondConnected.countDown()
        }, { events += it })
        val thread = Thread { loop.run() }.apply { start() }
        assertTrue("reconnected", secondConnected.await(15, TimeUnit.SECONDS))
        val deadline = System.currentTimeMillis() + 10_000
        while (events.size < 4 && System.currentTimeMillis() < deadline) Thread.sleep(20)
        assertEquals(2, events.count { it.contains("order:created") })
        assertTrue(state.holdsHeld(biz))
        assertEquals(listOf("searching", "connected", "searching", "searching", "connected"), statuses.map { it.state }.take(5))
        assertEquals(HubSource.TYPED, statuses.first { it.state == "connected" }.source)
        // The WS upgrade was signed for GET /hub/v1/ws.
        srv.takeRequest() // hello
        val upgrade = srv.takeRequest()
        assertEquals("/hub/v1/ws", upgrade.path)
        val ts = upgrade.getHeader("x-ocopus-device-ts")!!
        assertTrue(verifies(creds.keyPair.public, "ocopus-device-v1\n$me\n$ts\nGET\n/hub/v1/ws", upgrade.getHeader("x-ocopus-device-sig")!!))
        stop.countDown()
        thread.join(5_000)
        assertFalse(thread.isAlive)
        assertFalse("stopping drops the link state", state.holdsHeld(biz))
    }
}
