package com.ocopuslabs.capacitor.store

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.sql.Connection
import java.sql.DriverManager
import java.util.Base64

/** [SqlDb] over plain SQLite (JDBC): SQLCipher's native library only loads on a device. */
private class JdbcDb : SqlDb {
    private val conn: Connection = DriverManager.getConnection("jdbc:sqlite::memory:")

    private fun bindAll(sql: String, args: List<Any?>) = conn.prepareStatement(sql).apply {
        args.forEachIndexed { i, v ->
            when (v) {
                null -> setObject(i + 1, null)
                is ByteArray -> setBytes(i + 1, v)
                is Long -> setLong(i + 1, v)
                is String -> setString(i + 1, v)
                else -> setObject(i + 1, v)
            }
        }
    }

    override fun execute(sql: String, args: List<Any?>) {
        bindAll(sql, args).use { it.executeUpdate() }
    }

    override fun query(sql: String, args: List<Any?>, columns: List<SqlType>): List<List<Any?>> =
        bindAll(sql, args).use { st ->
            st.executeQuery().use { rs ->
                val out = ArrayList<List<Any?>>()
                while (rs.next()) {
                    out += List(columns.size) { i ->
                        val v = when (columns[i]) {
                            SqlType.TEXT -> rs.getString(i + 1)
                            SqlType.INT -> rs.getLong(i + 1)
                            SqlType.BLOB -> rs.getBytes(i + 1)
                        }
                        if (rs.wasNull()) null else v
                    }
                }
                out
            }
        }

    override fun userVersion(): Int = conn.createStatement().use { it.executeQuery("PRAGMA user_version").use { r -> r.getInt(1) } }

    override fun setUserVersion(version: Int) {
        conn.createStatement().use { it.execute("PRAGMA user_version = $version") }
    }

    override fun <T> transaction(block: () -> T): T {
        conn.autoCommit = false
        try {
            val r = block()
            conn.commit()
            return r
        } catch (e: Exception) {
            conn.rollback()
            throw e
        } finally {
            conn.autoCommit = true
        }
    }

    override fun close() = conn.close()
}

/**
 * The plugin's half of the StorageAdapter contract (read-layer-brief §10.4):
 * the same named statements client-core's conformance suite runs, through
 * the same validation the bridge applies.
 */
class KvStoreTest {
    private lateinit var db: JdbcDb
    private lateinit var store: KvStore

    private val registry: StatementRegistry by lazy {
        StatementRegistry.parse(File("src/main/assets/${StatementRegistry.ASSET}").readText())
    }

    private fun b64(s: String) = Base64.getEncoder().encodeToString(s.toByteArray())

    private fun put(ns: String, key: String, payload: String, meta: String? = null) =
        store.run("kv.put", listOf(ns, key, 1, "b1", 1000L, 61_000L, "json", payload.length, b64(payload), meta))

    @Before
    fun setUp() {
        db = JdbcDb()
        store = KvStore(registry, db)
        store.migrate()
    }

    @After
    fun tearDown() = db.close()

    @Test
    fun `the asset is the same allow-list client-core ships`() {
        val source = File("../../client-core/local-store/statements.json")
        if (!source.exists()) return // built outside the monorepo
        assertEquals(source.readText(), File("src/main/assets/${StatementRegistry.ASSET}").readText())
    }

    @Test
    fun `get put delete keys round-trip with a blob payload`() {
        put("u/a/b/1/@rc", "menu", "{\"v\":1}", "{\"revision\":3}")
        put("u/a/b/1/@rc", "tables", "{\"v\":2}")
        val row = store.run("kv.get", listOf("u/a/b/1/@rc", "menu")).single()
        assertEquals(1L, row[0])
        assertEquals("b1", row[1])
        assertEquals(1000L, row[2])
        assertEquals(61_000L, row[3])
        assertEquals("json", row[4])
        assertArrayEquals("{\"v\":1}".toByteArray(), Base64.getDecoder().decode(row[6] as String))
        assertEquals("{\"revision\":3}", row[7])
        assertNull(store.run("kv.get", listOf("u/a/b/1/@rc", "tables")).single()[7])
        assertEquals(listOf(listOf("menu"), listOf("tables")), store.run("kv.keys", listOf("u/a/b/1/@rc")))
        store.run("kv.del", listOf("u/a/b/1/@rc", "menu"))
        assertTrue(store.run("kv.get", listOf("u/a/b/1/@rc", "menu")).isEmpty())
    }

    @Test
    fun `unsynced counts the outbox commands a wipe would lose (OFF-04)`() {
        assertEquals(0L, store.unsynced())
        val insert =
            "INSERT INTO outbox (id, business_id, device_id, seq, kind, status, depends_on, canonical, hash, created_at, updated_at) VALUES (?, 'b', 'd', ?, 'order.create', ?, '[]', x'7b7d', 'h', 1, 1)"
        db.execute(insert, listOf("c1", 1L, "pending"))
        db.execute(insert, listOf("c2", 2L, "synced"))
        db.execute(insert, listOf("c3", 3L, "needs_review"))
        db.execute(insert, listOf("c4", 4L, "discarded"))
        assertEquals(2L, store.unsynced())
    }

    @Test
    fun `put overwrites in place`() {
        put("ns", "k", "one")
        put("ns", "k", "two!")
        val row = store.run("kv.get", listOf("ns", "k")).single()
        assertEquals("two!", String(Base64.getDecoder().decode(row[6] as String)))
        assertEquals(listOf(listOf("ns", 1L, 4L)), store.run("kv.namespaces", emptyList()))
    }

    @Test
    fun `namespaces report usage and clear one namespace only`() {
        put("u/a/b/1/@rc", "a", "xx")
        put("u/a/b/1/@rc", "b", "yyy")
        put("u/b/b/1/@rc", "a", "z")
        assertEquals(
            listOf(listOf("u/a/b/1/@rc", 2L, 5L), listOf("u/b/b/1/@rc", 1L, 1L)),
            store.run("kv.namespaces", emptyList()),
        )
        store.batch(listOf("kv.clear_ns" to listOf("u/a/b/1/@rc")))
        assertEquals(listOf(listOf("u/b/b/1/@rc", 1L, 1L)), store.run("kv.namespaces", emptyList()))
    }

    @Test
    fun `a batch is all or nothing`() {
        try {
            store.batch(
                listOf(
                    "kv.put" to listOf("ns", "a", 1, "b1", 1L, 2L, "json", 1, b64("a"), null),
                    "kv.put" to listOf("ns", null, 1, "b1", 1L, 2L, "json", 1, b64("b"), null),
                ),
            )
            fail("expected the NOT NULL key to fail the batch")
        } catch (e: Exception) {
            // expected
        }
        assertTrue(store.run("kv.get", listOf("ns", "a")).isEmpty())
    }

    @Test
    fun `only allow-listed statements with the right parameters run`() {
        fun refused(block: () -> Unit) {
            try {
                block()
                fail("expected a refusal")
            } catch (e: BadCallException) {
                // expected
            }
        }
        refused { store.run("DROP TABLE kv", emptyList()) }
        refused { store.run("kv.get", listOf("ns")) }
        refused { store.run("kv.get", listOf("ns", 5)) }
        refused { store.run("kv.put", listOf("ns", "k", 1.5, "b", 1, 2, "json", 1, b64("x"), null)) }
        refused { store.run("kv.put", listOf("ns", "k", 1, "b", 1, 2, "json", 1, "not base64!", null)) }
        refused { store.batch(listOf("kv.get" to listOf("ns", "k"))) }
        // The table is still there.
        assertTrue(store.run("kv.namespaces", emptyList()).isEmpty())
    }

    @Test
    fun `migrate is idempotent`() {
        store.migrate()
        store.migrate()
        assertEquals(registry.migrations.size, db.userVersion())
    }

    // ── v2: the offline outbox tables (OFF-03b) ─────────────────────────

    private fun list(a: JSONArray?): List<Any?> =
        if (a == null) emptyList() else List(a.length()) { i -> a.opt(i).let { if (it == JSONObject.NULL) null else it } }

    /** JSON numbers come back as Int, the store's INTs as Long: compare as Long. */
    private fun norm(v: Any?): Any? = when (v) {
        null, JSONObject.NULL -> null
        is Number -> v.toLong()
        else -> v
    }

    @Test
    fun `replays the shared statement suite`() {
        // The same steps and rows client-core's TS test and the Rust store replay.
        val file = File("../../client-core/local-store/conformance.json")
        if (!file.exists()) return // built outside the monorepo
        val cases = JSONObject(file.readText()).getJSONArray("cases")
        assertTrue(cases.length() > 0)
        for (c in 0 until cases.length()) {
            val case = cases.getJSONObject(c)
            val name = case.getString("name")
            val caseDb = JdbcDb()
            val kv = KvStore(registry, caseDb)
            kv.migrate()
            val steps = case.getJSONArray("steps")
            for (i in 0 until steps.length()) {
                val step = steps.getJSONObject(i)
                val where = "$name step $i"
                val expectError = step.optBoolean("error", false)
                if (step.has("batch")) {
                    val b = step.getJSONArray("batch")
                    val parsed = List(b.length()) { k ->
                        val s = b.getJSONObject(k)
                        s.getString("id") to list(s.optJSONArray("params"))
                    }
                    assertEquals(where, !expectError, runCatching { kv.batch(parsed) }.isSuccess)
                    continue
                }
                val res = runCatching { kv.run(step.getString("run"), list(step.optJSONArray("params"))) }
                if (expectError) {
                    assertTrue(where, res.isFailure)
                    continue
                }
                val rows = step.getJSONArray("rows")
                val want = List(rows.length()) { r -> list(rows.getJSONArray(r)).map(::norm) }
                assertEquals(where, want, res.getOrThrow().map { row -> row.map(::norm) })
            }
            caseDb.close()
        }
    }

    @Test
    fun `a v1 store upgrades to v2 and keeps its rows`() {
        val v1 = JdbcDb()
        v1.execute(registry.migrations[0], emptyList())
        v1.setUserVersion(1)
        v1.execute("INSERT INTO kv VALUES ('ns', 'k', 1, 'b', 1, 2, 'json', 1, x'78', NULL)", emptyList())
        val kv = KvStore(registry, v1)
        kv.migrate()
        assertEquals(registry.migrations.size, v1.userVersion())
        assertEquals(listOf(listOf("k")), kv.run("kv.keys", listOf("ns")))
        assertTrue(kv.run("outbox.counts", listOf("b1", "d1")).isEmpty())
        assertEquals(2, registry.version)
        v1.close()
    }
}
