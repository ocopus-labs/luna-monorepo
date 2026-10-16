package com.ocopuslabs.capacitor.store

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.util.Base64

/**
 * NAT-13: the background drain never sends what the outlet hub path is
 * sending. While the hub is authority and this device follows it, the JS
 * replayer hands batches to the hub (which holds them, `HUB_HELD`) and the
 * worker yields; when the hub hands back, or the hub link is gone (a killed
 * process, a lost hub), the worker sends like the JS replayer would, held
 * commands included, and the server's dedupe keeps every effect single.
 */
class HubHoldDrainTest {
    private lateinit var db: JdbcDb
    private lateinit var kv: KvStore
    private lateinit var access: StoreAccess
    private lateinit var cloud: FakeSyncServer
    private val biz = "biz_1"
    private val dev = "dev_1"
    private var clock = 1_000_000L

    private val registry: StatementRegistry by lazy {
        StatementRegistry.parse(File("src/main/assets/${StatementRegistry.ASSET}").readText())
    }

    @Before
    fun setUp() {
        db = JdbcDb()
        kv = KvStore(registry, db)
        kv.migrate()
        val monitor = Any()
        access = object : StoreAccess {
            override fun <T> use(block: (KvStore) -> T): T = synchronized(monitor) { block(kv) }
        }
        cloud = FakeSyncServer()
    }

    @After
    fun tearDown() = db.close()

    private fun capture(seq: Long) {
        val canonical = JSONObject().put("id", "c$seq").put("seq", seq).toString()
        access.use {
            it.batch(
                listOf(
                    "outbox.enqueue" to listOf(
                        "c$seq", biz, dev, seq, "kds.itemStatus", "o1", "[]",
                        Base64.getEncoder().encodeToString(canonical.toByteArray()), "h$seq", clock, clock,
                    ),
                    "seq.advance" to listOf(dev, seq, "h$seq"),
                ),
            )
        }
    }

    /** What the JS replayer records for a 202 held answer (replayer.ts): still pending, code HUB_HELD. */
    private fun markHeld(vararg ids: String) = access.use { kv ->
        kv.batch(ids.map { "outbox.mark" to listOf(it, "pending", "HUB_HELD", null, 0L, 0L, null, clock, biz, dev) })
    }

    private fun status(id: String) = access.use { it.run("outbox.get", listOf(id, biz, dev)) }.single()[4] as String

    /** The hub's own outbox: what it holds, drained later to the cloud with `via` (LAN-02). */
    private val hubHeld = ArrayList<String>()

    private fun hubDrains() {
        val body = JSONObject().put("via", "dev-hub").put("commands", JSONArray(hubHeld.map { JSONObject().put("id", it) }))
        cloud.http().send(biz, body.toString())
        hubHeld.clear()
    }

    @Test
    fun `while the hub holds the worker sends nothing, after handback it sends and nothing applies twice`() {
        for (s in 1L..3L) capture(s)
        // The JS replayer (foreground) handed c1, c2 to the hub, which holds them.
        hubHeld += listOf("c1", "c2")
        markHeld("c1", "c2")

        var holds = true
        val lock = DrainLock { clock }
        val held = DrainJob.execute(
            BackgroundDrain.Config("https://api.example.in", biz, dev, "0.1.0"),
            FakeCredentials(device = dev), access, { _, _ -> cloud.http() }, lock, hubHolds = { holds },
        )
        assertEquals(DrainJob.Next.RETRY, held.next)
        assertEquals(OutboxDrainer.Outcome.HUB_HOLDS, held.report!!.outcome)
        assertTrue("nothing reached the cloud from the worker", cloud.requests.isEmpty())
        assertEquals("pending", status("c1"))
        // It never holds the lock afterwards (the JS replayer can go on).
        assertTrue(lock.tryAcquire("js:page", 60_000))
        lock.release("js:page")

        // The internet is back: the hub drains what it held, then hands back.
        hubDrains()
        holds = false
        val after = DrainJob.execute(
            BackgroundDrain.Config("https://api.example.in", biz, dev, "0.1.0"),
            FakeCredentials(device = dev), access, { _, _ -> cloud.http() }, lock, hubHolds = { holds },
        )
        assertEquals(DrainJob.Next.DONE, after.next)
        assertEquals(OutboxDrainer.Outcome.DRAINED, after.report!!.outcome)
        for (s in 1..3) assertEquals("synced", status("c$s"))
        // The worker's copies of c1/c2 came back `replayed`: one effect each.
        assertEquals(mapOf("c1" to 1, "c2" to 1, "c3" to 1), cloud.effects.toMap())
        assertEquals(0, cloud.overlaps.get())
    }

    @Test
    fun `a process with no hub link (killed, or the hub lost) sends the held commands itself, once`() {
        for (s in 1L..2L) capture(s)
        hubHeld += "c1"
        markHeld("c1")
        // A fresh process: no hub link, so nothing holds.
        val report = OutboxDrainer(access, cloud.http(), DrainLock { clock }, now = { clock }, hubHolds = { false }).drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.DRAINED, report.outcome)
        assertEquals(listOf(listOf("c1", "c2")), cloud.requests)
        // The hub comes back and drains its copy: replayed, no second effect.
        hubDrains()
        assertEquals(mapOf("c1" to 1, "c2" to 1), cloud.effects.toMap())
    }

    @Test
    fun `the hub state is read under the lock before every batch`() {
        for (s in 1L..60L) capture(s)
        var calls = 0
        // Holds from the second batch on: the hub took over mid-drain.
        val d = OutboxDrainer(access, cloud.http(), DrainLock { clock }, now = { clock }, hubHolds = { calls++ >= 1 })
        val report = d.drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.HUB_HOLDS, report.outcome)
        assertEquals(1, cloud.requests.size)
        assertEquals(50, cloud.requests[0].size)
        assertEquals(50, report.synced)
        assertEquals("pending", status("c51"))
    }

    @Test
    fun `the JS replayer holding the lock still wins (BUSY), whatever the hub says`() {
        capture(1)
        val lock = DrainLock { clock }
        lock.tryAcquire("js:page", 60_000)
        val r = OutboxDrainer(access, cloud.http(), lock, now = { clock }, hubHolds = { true }).drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.BUSY, r.outcome)
        assertTrue(cloud.requests.isEmpty())
    }
}
