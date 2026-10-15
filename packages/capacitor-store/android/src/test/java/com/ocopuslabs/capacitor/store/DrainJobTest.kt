package com.ocopuslabs.capacitor.store

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.net.ServerSocket
import kotlin.concurrent.thread
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

/** A credentials double with a real P-256 key (the Keystore key's algorithm). */
internal class FakeCredentials(
    var token: String? = "tok_123",
    var device: String? = "dev_1",
    var skew: Long = 0,
) : DrainCredentials {
    val keyPair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val signed = ArrayList<String>()

    override fun deviceId() = device

    override fun sessionToken() = token

    override fun sign(payload: String): String {
        signed += payload
        val s = Signature.getInstance("SHA256withECDSA")
        s.initSign(keyPair.private)
        s.update(payload.toByteArray(Charsets.UTF_8))
        // DER, as Android's Keystore returns it; the API accepts DER and raw (device-auth.ts).
        return Base64.getUrlEncoder().withoutPadding().encodeToString(s.sign())
    }

    override fun clockSkewMs() = skew
}

/** The worker's decisions (`DrainJob`) and its HTTP request, end to end over a local HTTP server. */
class DrainJobTest {
    private lateinit var db: JdbcDb
    private lateinit var kv: KvStore
    private lateinit var access: StoreAccess
    private val registry by lazy { StatementRegistry.parse(File("src/main/assets/${StatementRegistry.ASSET}").readText()) }
    private val config = BackgroundDrain.Config("http://localhost:1", "biz_1", "dev_1", "0.1.0")

    @Before
    fun setUp() {
        db = JdbcDb()
        kv = KvStore(registry, db)
        kv.migrate()
        access = object : StoreAccess {
            override fun <T> use(block: (KvStore) -> T): T = synchronized(this) { block(kv) }
        }
    }

    @After
    fun tearDown() = db.close()

    private fun capture(seq: Long) {
        val canonical = "{\"id\":\"c$seq\",\"seq\":$seq}"
        kv.batch(
            listOf(
                "outbox.enqueue" to listOf(
                    "c$seq", "biz_1", "dev_1", seq, "order.create", "o1", "[]",
                    Base64.getEncoder().encodeToString(canonical.toByteArray()), "h$seq", 1L, 1L,
                ),
            ),
        )
    }

    private fun failingHttp(): (BackgroundDrain.Config, DrainCredentials) -> SyncHttp =
        { _, _ -> SyncHttp { _, _ -> throw AssertionError("must not send") } }

    @Test
    fun `nothing to do without a config, a session, the same device or anything unsent`() {
        capture(1)
        val lock = DrainLock()
        assertEquals(DrainJob.Next.DONE, DrainJob.execute(null, FakeCredentials(), access, failingHttp(), lock).next)
        assertEquals(DrainJob.Next.DONE, DrainJob.execute(config, null, access, failingHttp(), lock).next)
        assertEquals(DrainJob.Next.DONE, DrainJob.execute(config, FakeCredentials(token = null), access, failingHttp(), lock).next)
        assertEquals(DrainJob.Next.DONE, DrainJob.execute(config, FakeCredentials(device = "dev_2"), access, failingHttp(), lock).next)
        val empty = BackgroundDrain.Config("http://localhost:1", "biz_2", "dev_1", "0.1.0")
        val r = DrainJob.execute(empty, FakeCredentials(), access, failingHttp(), lock)
        assertEquals(DrainJob.Next.DONE, r.next)
        assertNull(r.report)
    }

    @Test
    fun `stands down while the JS replayer sends, retries while the network is down`() {
        capture(1)
        val lock = DrainLock()
        lock.tryAcquire("js:page", 60_000)
        // The app is open and sending: not a failure, no backoff growth.
        val busy = DrainJob.execute(config, FakeCredentials(), access, failingHttp(), lock)
        assertEquals(DrainJob.Next.DONE, busy.next)
        assertEquals(OutboxDrainer.Outcome.BUSY, busy.report!!.outcome)
        lock.release("js:page")
        val down = DrainJob.execute(config, FakeCredentials(), access, { _, _ -> SyncHttp { _, _ -> throw java.io.IOException("down") } }, lock)
        assertEquals(DrainJob.Next.RETRY, down.next)
    }

    @Test
    fun `a 401 ends the job - a retry wouldn't fix it`() {
        capture(1)
        val r = DrainJob.execute(config, FakeCredentials(), access, { _, _ -> SyncHttp { _, _ -> SyncAnswer(401, null) } }, DrainLock())
        assertEquals(DrainJob.Next.DONE, r.next)
        assertEquals(OutboxDrainer.Outcome.UNAUTHORIZED, r.report!!.outcome)
    }

    @Test
    fun `sends the stored bytes with the bearer session and a device signature the API verifies`() {
        capture(1)
        capture(2)
        val creds = FakeCredentials(skew = 90_000)
        var seenBody = ""
        val seenHeaders = HashMap<String, String>()
        var seenPath = ""
        // A one-request HTTP/1.1 server on a socket (com.sun's isn't on the Android test classpath).
        val server = ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))
        val serving = thread {
            server.accept().use { sock ->
                val input = sock.getInputStream().buffered()
                fun line(): String {
                    val sb = StringBuilder()
                    while (true) {
                        val c = input.read()
                        if (c == -1 || c == '\n'.code) break
                        if (c != '\r'.code) sb.append(c.toChar())
                    }
                    return sb.toString()
                }
                seenPath = line().split(' ')[1]
                while (true) {
                    val h = line()
                    if (h.isEmpty()) break
                    val i = h.indexOf(':')
                    seenHeaders[h.substring(0, i).trim().lowercase()] = h.substring(i + 1).trim()
                }
                val len = seenHeaders["content-length"]!!.toInt()
                val body = ByteArray(len)
                var read = 0
                while (read < len) read += input.read(body, read, len - read)
                seenBody = body.toString(Charsets.UTF_8)
                val ids = JSONObject(seenBody).getJSONArray("commands").let { a -> List(a.length()) { a.getJSONObject(it).getString("id") } }
                val results = JSONArray(ids.map { JSONObject().put("id", it).put("outcome", "applied") })
                val out = JSONObject().put("results", results).put("cursor", "9").toString().toByteArray()
                val head = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${out.size}\r\nConnection: close\r\n\r\n"
                sock.getOutputStream().apply {
                    write(head.toByteArray())
                    write(out)
                    flush()
                }
            }
        }
        try {
            val cfg = config.copy(apiBase = "http://127.0.0.1:${server.localPort}")
            val before = System.currentTimeMillis()
            val r = DrainJob.execute(cfg, creds, access, { c, cr -> HttpSyncClient(c.apiBase, cr, c.clientVersion) }, DrainLock())
            assertEquals(DrainJob.Next.DONE, r.next)
            assertEquals(2, r.report!!.synced)
            assertEquals("/api/v1/business/biz_1/sync/commands", seenPath)
            assertEquals("{\"commands\":[{\"id\":\"c1\",\"seq\":1},{\"id\":\"c2\",\"seq\":2}]}", seenBody)
            assertEquals("Bearer tok_123", seenHeaders["authorization"])
            assertEquals("dev_1", seenHeaders["x-ocopus-device"])
            assertEquals("android/0.1.0", seenHeaders["x-ocopus-client"])
            assertEquals("0.1.0", seenHeaders["x-ocopus-device-version"])
            val ts = seenHeaders["x-ocopus-device-ts"]!!.toLong()
            assertTrue("timestamp carries the server offset", ts >= before + 90_000 && ts <= System.currentTimeMillis() + 90_000)
            val payload = listOf("ocopus-device-v1", "dev_1", ts.toString(), "POST", seenPath).joinToString("\n")
            val v = Signature.getInstance("SHA256withECDSA")
            v.initVerify(creds.keyPair.public)
            v.update(payload.toByteArray(Charsets.UTF_8))
            assertTrue(v.verify(Base64.getUrlDecoder().decode(seenHeaders["x-ocopus-device-sig"])))
            assertEquals(0L, kv.unsent("biz_1", "dev_1"))
        } finally {
            serving.join(5_000)
            server.close()
        }
    }

    @Test
    fun `a request that hangs is cut at the deadline (the lease never runs out under it)`() {
        val server = ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))
        val hold = thread { runCatching { server.accept().use { Thread.sleep(5_000) } } }
        try {
            val client = HttpSyncClient(
                "http://127.0.0.1:${server.localPort}", FakeCredentials(), "0.1.0",
                connectTimeoutMs = 1_000, readTimeoutMs = 10_000, deadlineMs = 500,
            )
            val started = System.currentTimeMillis()
            assertThrows(java.io.IOException::class.java) { client.send("biz_1", "{\"commands\":[]}") }
            assertTrue(System.currentTimeMillis() - started < 3_000)
        } finally {
            server.close()
            hold.join(6_000)
        }
    }

    @Test
    fun `the signing payload is the domain's deviceSigningPayload`() {
        val domain = File("../../domain/src/devices.ts")
        if (domain.exists()) assertTrue(domain.readText().contains("'ocopus-device-v1'"))
        assertEquals(
            "ocopus-device-v1\nd1\n123\nPOST\n/api/v1/x",
            HttpSyncClient.deviceSigningPayload("d1", "123", "post", "/api/v1/x"),
        )
    }

    @Test
    fun `the API base must be an https origin (http only to a local host)`() {
        assertEquals("https://api.example.in", HttpSyncClient.normaliseBase("https://API.example.in/"))
        assertEquals("http://localhost:3104", HttpSyncClient.normaliseBase("http://localhost:3104"))
        assertEquals("http://10.0.2.2:3020", HttpSyncClient.normaliseBase("http://10.0.2.2:3020"))
        for (bad in listOf("http://api.example.in", "https://api.example.in/v1", "https://u:p@api.example.in", "ftp://x", "https://x.in?a=1", "")) {
            assertThrows(bad, IllegalArgumentException::class.java) { HttpSyncClient.normaliseBase(bad) }
        }
        assertThrows(IllegalArgumentException::class.java) { HttpSyncClient.syncPath("../admin") }
    }
}
