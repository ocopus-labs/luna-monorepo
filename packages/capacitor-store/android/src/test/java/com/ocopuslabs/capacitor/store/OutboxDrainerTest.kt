package com.ocopuslabs.capacitor.store

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.io.IOException
import java.util.Base64
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger

/**
 * A small model of the OFF-03a server for the drain tests: it applies a
 * command the first time it sees its id and answers `replayed` after that
 * (the `sync_commands` primary key), so "sent twice" is visible as an effect
 * count. Hooks script the failure classes.
 */
internal class FakeSyncServer {
    /** Effects per command id: must never exceed 1. */
    val effects = Collections.synchronizedMap(LinkedHashMap<String, Int>())
    val requests = Collections.synchronizedList(ArrayList<List<String>>())
    private val inFlight = Collections.synchronizedSet(HashSet<String>())
    val overlaps = AtomicInteger(0)

    /** Return a non-null answer to replace the normal one for this request. */
    var intercept: ((ids: List<String>) -> SyncAnswer?)? = null

    /** Per-command outcome override (id → result object); default applied/replayed. */
    var outcomeFor: ((id: String) -> JSONObject?)? = null

    /** Apply, then lose the answer (the network dropped it, or the app died). */
    var loseAnswerAfterApply: Int = 0

    /** Hold each request open this long (to make overlap observable). */
    var latencyMs: Long = 0

    fun http(): SyncHttp = SyncHttp { _, body ->
        val commands = JSONObject(body).getJSONArray("commands")
        val ids = List(commands.length()) { commands.getJSONObject(it).getString("id") }
        requests += ids
        for (id in ids) if (!inFlight.add(id)) overlaps.incrementAndGet()
        try {
            if (latencyMs > 0) Thread.sleep(latencyMs)
            intercept?.invoke(ids)?.let { return@SyncHttp it }
            val results = JSONArray()
            for (id in ids) {
                val custom = outcomeFor?.invoke(id)
                if (custom != null) {
                    results.put(custom.put("id", id))
                    continue
                }
                val replay = synchronized(effects) {
                    val seen = effects.containsKey(id)
                    if (!seen) effects[id] = 1
                    seen
                }
                results.put(
                    JSONObject()
                        .put("id", id)
                        .put("outcome", if (replay) "replayed" else "applied")
                        .put("refs", JSONObject().put("orderId", "ORD-$id").put("orderNumber", "N-$id")),
                )
            }
            if (loseAnswerAfterApply > 0) {
                loseAnswerAfterApply -= 1
                throw IOException("connection reset")
            }
            SyncAnswer(200, JSONObject().put("results", results).put("cursor", "c-${requests.size}").toString())
        } finally {
            for (id in ids) inFlight.remove(id)
        }
    }
}

class OutboxDrainerTest {
    private lateinit var db: JdbcDb
    private lateinit var kv: KvStore
    private lateinit var access: StoreAccess
    private lateinit var server: FakeSyncServer
    private var clock = 1_000_000L

    private val registry: StatementRegistry by lazy {
        StatementRegistry.parse(File("src/main/assets/${StatementRegistry.ASSET}").readText())
    }

    private val biz = "biz_1"
    private val dev = "dev_1"

    @Before
    fun setUp() {
        db = JdbcDb()
        kv = KvStore(registry, db)
        kv.migrate()
        val monitor = Any()
        access = object : StoreAccess {
            override fun <T> use(block: (KvStore) -> T): T = synchronized(monitor) { block(kv) }
        }
        server = FakeSyncServer()
    }

    @After
    fun tearDown() = db.close()

    private fun b64(s: String) = Base64.getEncoder().encodeToString(s.toByteArray(Charsets.UTF_8))

    /** Enqueue a command as a capture does: the command, the seq bump, in one batch. */
    private fun capture(
        seq: Long,
        id: String = "c$seq",
        orderId: String? = "o1",
        deps: List<String> = emptyList(),
        pad: Int = 0,
        business: String = biz,
        device: String = dev,
    ) {
        val canonical = JSONObject().put("id", id).put("seq", seq).put("pad", "x".repeat(pad)).toString()
        access.use {
            it.batch(
                listOf(
                    "outbox.enqueue" to listOf(id, business, device, seq, "order.create", orderId, JSONArray(deps).toString(), b64(canonical), "h$seq", clock, clock),
                    "seq.advance" to listOf(device, seq, "h$seq"),
                ),
            )
        }
    }

    private fun drainer(owner: String = "worker", lock: DrainLock = DrainLock { clock }, http: SyncHttp = server.http()) =
        OutboxDrainer(access, http, lock, owner, now = { clock })

    private fun row(id: String): List<Any?> = access.use { it.run("outbox.get", listOf(id, biz, dev)) }.single()

    private fun status(id: String) = row(id)[4] as String

    private fun result(id: String): JSONObject? = (row(id)[13] as String?)?.let(::JSONObject)

    @Test
    fun `drains every command in seq order and records the server's answer`() {
        for (s in 1L..5L) capture(s)
        val report = drainer().drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.DRAINED, report.outcome)
        assertEquals(5, report.synced)
        assertEquals(listOf(listOf("c1", "c2", "c3", "c4", "c5")), server.requests)
        for (s in 1..5) {
            assertEquals("synced", status("c$s"))
            val r = result("c$s")!!
            assertEquals("applied", r.getString("outcome"))
            assertEquals("N-c$s", r.getJSONObject("refs").getString("orderNumber"))
        }
        assertEquals(setOf("o1", "ord-c1", "ord-c2", "ord-c3", "ord-c4", "ord-c5"), report.orderIds)
        assertEquals("c-1", report.cursor)
    }

    @Test
    fun `keeps only known refs, flags and server figures, and caps the message`() {
        capture(1)
        server.outcomeFor = {
            JSONObject()
                .put("outcome", "applied_with_flags")
                .put("message", "m".repeat(400))
                .put("refs", JSONObject().put("orderId", "O").put("dailyNumber", 7).put("guestPhone", "999"))
                .put("server", JSONObject().put("total", 250).put("balanceDue", 0).put("paymentStatus", "paid").put("status", "completed"))
                .put("flags", JSONArray(listOf("repriced", "made_up_flag", "oversold")))
                .put("customer", JSONObject().put("name", "x"))
        }
        drainer().drain(biz, dev)
        val r = result("c1")!!
        assertEquals(setOf("outcome", "at", "message", "refs", "server", "flags"), r.keys().asSequence().toSet())
        assertEquals(300, r.getString("message").length)
        assertEquals(setOf("orderId", "dailyNumber"), r.getJSONObject("refs").keys().asSequence().toSet())
        assertEquals(listOf("repriced", "oversold"), r.getJSONArray("flags").let { a -> List(a.length()) { a.getString(it) } })
        assertEquals(250, r.getJSONObject("server").getInt("total"))
    }

    @Test
    fun `batches hold at most 50 commands`() {
        for (s in 1L..120L) capture(s)
        drainer().drain(biz, dev)
        assertEquals(listOf(50, 50, 20), server.requests.map { it.size })
        assertTrue(server.effects.values.all { it == 1 })
    }

    @Test
    fun `batches stay under a megabyte`() {
        for (s in 1L..5L) capture(s, pad = 300_000)
        drainer().drain(biz, dev)
        assertEquals(listOf(3, 2), server.requests.map { it.size })
    }

    @Test
    fun `never skips an unseen command, holds seen stuck and seen blocked ones`() {
        capture(1, id = "a")
        capture(2, id = "b", deps = listOf("a"))
        capture(3, id = "c")
        // a is stuck (seen), b waits on it (seen): both held; c goes.
        access.use {
            it.batch(
                listOf(
                    "outbox.mark" to listOf("a", "stuck", "X", null, 1L, 3L, null, clock, biz, dev),
                    "outbox.mark" to listOf("b", "pending", "DEPENDENCY_PENDING", null, 1L, 0L, null, clock, biz, dev),
                ),
            )
        }
        assertEquals(listOf("c"), drainer().nextBatch(biz, dev, 50).map { it.id })
        // An unseen child of a stuck parent is still sent (the server answers DEPENDENCY_*).
        capture(4, id = "d", deps = listOf("a"))
        assertEquals(listOf("c", "d"), drainer().nextBatch(biz, dev, 50).map { it.id })
    }

    @Test
    fun `deferred and retry keep the command pending, the server's stuck parks it`() {
        capture(1, id = "a")
        capture(2, id = "b")
        server.outcomeFor = { id ->
            when (id) {
                "a" -> JSONObject().put("outcome", "deferred").put("code", "GATEWAY_ATTEMPT_PENDING")
                else -> JSONObject().put("outcome", "retry").put("code", "OFFLINE_COMMAND_FAILED").put("attempts", 3).put("stuck", true)
            }
        }
        val report = drainer().drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.RETRY, report.outcome)
        assertEquals("pending", status("a"))
        assertEquals(1L, row("a")[10]) // seen
        assertEquals("GATEWAY_ATTEMPT_PENDING", row("a")[11])
        assertEquals("stuck", status("b"))
        assertEquals(3L, row("b")[9]) // failures
        assertEquals(1, server.requests.size)
    }

    @Test
    fun `a business rejection goes to review, a device bug to failed`() {
        capture(1, id = "a")
        capture(2, id = "b")
        capture(3, id = "c")
        server.outcomeFor = { id ->
            when (id) {
                "a" -> JSONObject().put("outcome", "rejected").put("code", "OFFLINE_GRANT_EXPIRED").put("message", "Expired")
                "b" -> JSONObject().put("outcome", "rejected").put("code", "OFFLINE_SIGNATURE_INVALID")
                else -> null
            }
        }
        val report = drainer().drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.DRAINED, report.outcome)
        assertEquals("needs_review", status("a"))
        assertEquals(1L, row("a")[10])
        assertEquals("Expired", result("a")!!.getString("message"))
        assertEquals("failed", status("b"))
        assertEquals(0L, row("b")[10])
        assertEquals("synced", status("c"))
        assertEquals(2, report.rejected)
    }

    @Test
    fun `batch-level refusals stop the drain and touch nothing`() {
        capture(1)
        val cases = listOf(
            SyncAnswer(401, "{}") to OutboxDrainer.Outcome.UNAUTHORIZED,
            SyncAnswer(403, "{\"code\":\"DEVICE_REVOKED\"}") to OutboxDrainer.Outcome.REVOKED,
            SyncAnswer(403, "{\"code\":\"OFFLINE_SYNC_DEVICE_INELIGIBLE\"}") to OutboxDrainer.Outcome.UNAUTHORIZED,
            SyncAnswer(403, "{\"code\":\"FEATURE_DISABLED\"}") to OutboxDrainer.Outcome.UNAUTHORIZED,
            SyncAnswer(403, null) to OutboxDrainer.Outcome.UNAUTHORIZED,
            SyncAnswer(426, "{\"code\":\"CLIENT_TOO_OLD\"}") to OutboxDrainer.Outcome.CLIENT_TOO_OLD,
            SyncAnswer(429, "{\"code\":\"RATE_LIMITED\"}") to OutboxDrainer.Outcome.RETRY,
            SyncAnswer(503, null) to OutboxDrainer.Outcome.RETRY,
        )
        for ((answer, want) in cases) {
            server.intercept = { answer }
            assertEquals(want, drainer().drain(biz, dev).outcome)
            assertEquals("pending", status("c1"))
            assertEquals(0L, row("c1")[8]) // attempts
        }
    }

    @Test
    fun `OFFLINE_BATCH_INVALID shrinks to one command, then parks the one the server can't take`() {
        for (s in 1L..3L) capture(s)
        server.intercept = { ids -> if (ids.size > 1 || ids == listOf("c2")) SyncAnswer(400, "{\"code\":\"OFFLINE_BATCH_INVALID\"}") else null }
        val report = drainer().drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.DRAINED, report.outcome)
        assertEquals("synced", status("c1"))
        assertEquals("failed", status("c2"))
        assertEquals("OFFLINE_BATCH_INVALID", row("c2")[11])
        assertEquals("synced", status("c3"))
    }

    @Test
    fun `a 5xx on a batch of several retries them one at a time in the same run`() {
        for (s in 1L..4L) capture(s)
        // A proxy that fails big requests: one at a time goes through.
        server.intercept = { ids -> if (ids.size > 1) SyncAnswer(502, null) else null }
        val report = drainer().drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.DRAINED, report.outcome)
        assertEquals(listOf(4, 1, 1, 1, 1), server.requests.map { it.size })
        assertTrue((1..4).all { status("c$it") == "synced" })
        // A poison command at the head still can't be skipped (the chain): the run ends, the app marks it stuck.
        capture(5)
        capture(6)
        server.intercept = { ids -> if ("c5" in ids) SyncAnswer(500, null) else null }
        server.requests.clear()
        assertEquals(OutboxDrainer.Outcome.RETRY, drainer().drain(biz, dev).outcome)
        assertEquals(listOf(listOf("c5", "c6"), listOf("c5")), server.requests.toList())
        assertEquals("pending", status("c6"))
    }

    @Test
    fun `stuck is taken only from a real boolean`() {
        capture(1)
        server.outcomeFor = { JSONObject().put("outcome", "retry").put("stuck", "true") }
        drainer().drain(biz, dev)
        assertEquals("pending", status("c1"))
    }

    @Test
    fun `the lease is renewed around the request`() {
        capture(1)
        val lock = DrainLock { clock }
        val slow = SyncHttp { b, body ->
            clock += 170_000 // a slow link: most of the lease spent in flight
            server.http().send(b, body)
        }
        val d = OutboxDrainer(access, slow, lock, "worker", now = { clock })
        // Mid-request, the JS side can't take the lock.
        val during = SyncHttp { b, body ->
            clock += 100_000
            assertEquals(false, lock.tryAcquire("js:page", 60_000))
            server.http().send(b, body)
        }
        assertEquals(OutboxDrainer.Outcome.DRAINED, d.drain(biz, dev).outcome)
        capture(2)
        assertEquals(OutboxDrainer.Outcome.DRAINED, OutboxDrainer(access, during, lock, "worker", now = { clock }).drain(biz, dev).outcome)
    }

    @Test
    fun `a network error leaves every row as it was`() {
        capture(1)
        val report = drainer(http = SyncHttp { _, _ -> throw IOException("no route") }).drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.RETRY, report.outcome)
        assertEquals("pending", status("c1"))
        assertEquals(0L, row("c1")[8])
    }

    @Test
    fun `a lost answer is re-sent and replayed - one effect per command (process death mid-drain)`() {
        for (s in 1L..3L) capture(s)
        server.loseAnswerAfterApply = 1
        assertEquals(OutboxDrainer.Outcome.RETRY, drainer().drain(biz, dev).outcome)
        assertTrue((1..3).all { status("c$it") == "pending" })
        // The process restarts: a new drainer, same store.
        val report = drainer().drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.DRAINED, report.outcome)
        assertTrue((1..3).all { status("c$it") == "synced" })
        assertEquals("replayed", result("c1")!!.getString("outcome"))
        assertEquals(mapOf("c1" to 1, "c2" to 1, "c3" to 1), server.effects.toMap())
    }

    @Test
    fun `killed between the answer and recording it - the next run replays, nothing duplicated`() {
        for (s in 1L..2L) capture(s)
        // The first `outbox.mark` batch dies (the process was killed there).
        var killed = false
        val dying = object : StoreAccess {
            override fun <T> use(block: (KvStore) -> T): T {
                val wrapped = object : SqlDb by db {
                    override fun <R> transaction(block: () -> R): R {
                        if (!killed) {
                            killed = true
                            throw IllegalStateException("process killed")
                        }
                        return db.transaction(block)
                    }
                }
                return synchronized(this) { block(KvStore(registry, wrapped)) }
            }
        }
        val first = OutboxDrainer(dying, server.http(), DrainLock { clock }, now = { clock })
        assertTrue(runCatching { first.drain(biz, dev) }.isFailure)
        assertTrue((1..2).all { status("c$it") == "pending" })
        val report = drainer().drain(biz, dev)
        assertEquals(OutboxDrainer.Outcome.DRAINED, report.outcome)
        assertEquals(mapOf("c1" to 1, "c2" to 1), server.effects.toMap())
    }

    @Test
    fun `a capture killed half way leaves nothing behind`() {
        capture(1)
        val bad = runCatching {
            access.use {
                it.batch(
                    listOf(
                        "outbox.enqueue" to listOf("c2", biz, dev, 2L, "order.create", "o1", "[]", b64("{\"id\":\"c2\"}"), "h2", clock, clock),
                        "seq.advance" to listOf(dev, 2L, "h2"),
                        // The projection write fails: the whole capture rolls back.
                        "orders_local.put" to listOf(biz, null, "open", null, b64("{}"), 1L, null, clock),
                    ),
                )
            }
        }
        assertTrue(bad.isFailure)
        assertTrue(access.use { it.run("outbox.get", listOf("c2", biz, dev)) }.isEmpty())
        assertEquals(1L, access.use { it.run("seq.get", listOf(dev)) }.single()[0])
        drainer().drain(biz, dev)
        assertEquals(listOf(listOf("c1")), server.requests)
    }

    @Test
    fun `only this business and device's commands are sent`() {
        capture(1)
        capture(1, id = "other-dev", device = "dev_2")
        capture(2, id = "other-biz", business = "biz_2")
        drainer().drain(biz, dev)
        assertEquals(listOf(listOf("c1")), server.requests)
        assertEquals(1L, access.use { it.unsent("biz_2", dev) })
        assertEquals(1L, access.use { it.unsent(biz, "dev_2") })
        assertEquals(0L, access.use { it.unsent(biz, dev) })
    }

    @Test
    fun `waits while the JS replayer holds the lock, takes it once the lease runs out`() {
        capture(1)
        val lock = DrainLock { clock }
        assertTrue(lock.tryAcquire("js:tab", 30_000))
        val worker = drainer(lock = lock)
        assertEquals(OutboxDrainer.Outcome.BUSY, worker.drain(biz, dev).outcome)
        assertTrue(server.requests.isEmpty())
        // The WebView died holding it: the lease expires.
        clock += 31_000
        assertEquals(OutboxDrainer.Outcome.DRAINED, worker.drain(biz, dev).outcome)
        assertNull(lock.holder())
    }

    @Test
    fun `the JS replayer and the worker draining together never send a command twice`() {
        for (s in 1L..200L) capture(s)
        server.latencyMs = 2
        val lock = DrainLock() // real time: the lease is never close to expiring
        val start = CountDownLatch(1)
        val reports = Collections.synchronizedList(ArrayList<OutboxDrainer.Report>())
        val threads = listOf("worker", "js:page").map { owner ->
            Thread {
                start.await()
                val d = OutboxDrainer(access, server.http(), lock, owner)
                // A busy answer means "the other one has it": try again, like both sides do.
                repeat(400) {
                    val r = d.drain(biz, dev)
                    reports += r
                    if (r.outcome == OutboxDrainer.Outcome.DRAINED) return@Thread
                    Thread.sleep(1)
                }
            }
        }
        threads.forEach(Thread::start)
        start.countDown()
        threads.forEach { it.join(30_000) }
        assertEquals(0, server.overlaps.get())
        assertEquals(200, server.effects.size)
        assertTrue(server.effects.values.all { it == 1 })
        assertEquals(200, server.requests.sumOf { it.size }) // each command went out exactly once
        assertTrue((1..200).all { status("c$it") == "synced" })
    }

    @Test
    fun `stops between batches when WorkManager stops the job`() {
        for (s in 1L..120L) capture(s)
        var batches = 0
        val report = drainer().drain(biz, dev, shouldStop = { batches++ >= 1 })
        assertEquals(OutboxDrainer.Outcome.RETRY, report.outcome)
        assertEquals(1, server.requests.size)
        assertEquals(50, report.synced)
    }

    @Test
    fun `the Kotlin lists match the domain and the JS replayer`() {
        val domain = File("../../domain/src/offline-commands.ts")
        val replayer = File("../../client-core/src/outbox/replayer.ts")
        if (!domain.exists() || !replayer.exists()) return // built outside the monorepo
        val flags = Regex("export const OFFLINE_FLAGS = \\[([^\\]]*)]").find(domain.readText())!!.groupValues[1]
        assertEquals(Regex("'([a-z_]+)'").findAll(flags).map { it.groupValues[1] }.toSet(), OutboxDrainer.OFFLINE_FLAGS)
        val bugs = Regex("const DEVICE_BUG_CODES = new Set\\(\\[([^\\]]*)]").find(replayer.readText())!!.groupValues[1]
        assertEquals(Regex("'([A-Z_]+)'").findAll(bugs).map { it.groupValues[1] }.toSet(), OutboxDrainer.DEVICE_BUG_CODES)
    }

    @Test
    fun `an unknown outcome leaves the row alone`() {
        capture(1)
        server.outcomeFor = { JSONObject().put("outcome", "something_new") }
        assertEquals(OutboxDrainer.Outcome.RETRY, drainer().drain(biz, dev).outcome)
        assertEquals("pending", status("c1"))
        assertFalse(row("c1")[10] == 1L)
    }
}
