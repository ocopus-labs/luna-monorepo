package com.ocopuslabs.capacitor.store

import java.util.Base64

/** The few things the store needs from a SQLite connection (SQLCipher on a device, JDBC in tests). */
interface SqlDb {
    /** A statement with no rows back. */
    fun execute(sql: String, args: List<Any?>)

    /** Rows as positional values: Long for INT, String for TEXT, ByteArray for BLOB, or null. */
    fun query(sql: String, args: List<Any?>, columns: List<SqlType>): List<List<Any?>>

    fun userVersion(): Int

    fun setUserVersion(version: Int)

    /** Run `block` in one transaction: all or nothing. */
    fun <T> transaction(block: () -> T): T

    fun close()
}

/** A call the allow-list refuses (unknown id, wrong parameter count or type). */
class BadCallException(message: String) : IllegalArgumentException(message)

/**
 * The store over the named-statement allow-list. Values from the bridge are
 * JSON scalars: TEXT a string, INT a number, BLOB a base64 string; rows go
 * back the same way. Nothing outside the registry can run.
 */
class KvStore(private val registry: StatementRegistry, private val db: SqlDb) {
    /** Create or upgrade the schema (`PRAGMA user_version` = migrations applied). */
    fun migrate() {
        val have = db.userVersion()
        if (have >= registry.migrations.size) return
        db.transaction {
            for (i in have until registry.migrations.size) db.execute(registry.migrations[i], emptyList())
            db.setUserVersion(registry.migrations.size)
        }
    }

    fun run(id: String, params: List<Any?>): List<List<Any?>> {
        val statement = registry[id] ?: throw BadCallException("Unknown statement")
        val args = bind(statement, params)
        if (statement.columns.isEmpty()) {
            db.execute(statement.sql, args)
            return emptyList()
        }
        return db.query(statement.sql, args, statement.columns).map { row -> row.mapIndexed { i, v -> wire(statement.columns[i], v) } }
    }

    /**
     * Offline commands the server hasn't finished (pending, stuck, in review,
     * failed): the sales a wipe would lose (OFF-04, offline-write-brief §13.3).
     * Our own SQL, never reachable from the webview.
     */
    fun unsynced(): Long =
        (db.query(
            "SELECT count(*) FROM outbox WHERE status IN ('pending','stuck','needs_review','failed')",
            emptyList(),
            listOf(SqlType.INT),
        ).firstOrNull()?.firstOrNull() as? Number)?.toLong() ?: 0L

    /**
     * Commands of one business and device still to send (pending or stuck):
     * whether the background drain (NAT-12) has anything to do. Our own SQL,
     * never reachable from the webview.
     */
    fun unsent(businessId: String, deviceId: String): Long =
        (db.query(
            "SELECT count(*) FROM outbox WHERE business_id = ? AND device_id = ? AND status IN ('pending','stuck')",
            listOf(businessId, deviceId),
            listOf(SqlType.INT),
        ).firstOrNull()?.firstOrNull() as? Number)?.toLong() ?: 0L

    /** Every step in one transaction; any failure rolls all of them back. */
    fun batch(steps: List<Pair<String, List<Any?>>>) {
        // Validate everything before touching the database.
        val bound = steps.map { (id, params) ->
            val statement = registry[id] ?: throw BadCallException("Unknown statement")
            if (statement.columns.isNotEmpty()) throw BadCallException("Only writes can be batched")
            statement to bind(statement, params)
        }
        db.transaction { for ((statement, args) in bound) db.execute(statement.sql, args) }
    }

    private fun bind(statement: Statement, params: List<Any?>): List<Any?> {
        if (params.size != statement.params.size) throw BadCallException("Wrong number of parameters")
        return params.mapIndexed { i, value ->
            if (value == null) return@mapIndexed null
            when (statement.params[i]) {
                SqlType.TEXT -> value as? String ?: throw BadCallException("Parameter ${i + 1} must be text")
                SqlType.INT -> when (value) {
                    is Number -> {
                        val d = value.toDouble()
                        if (d != Math.floor(d) || d.isInfinite()) throw BadCallException("Parameter ${i + 1} must be an integer")
                        value.toLong()
                    }
                    else -> throw BadCallException("Parameter ${i + 1} must be an integer")
                }
                SqlType.BLOB -> {
                    val s = value as? String ?: throw BadCallException("Parameter ${i + 1} must be base64")
                    try {
                        Base64.getDecoder().decode(s)
                    } catch (e: IllegalArgumentException) {
                        throw BadCallException("Parameter ${i + 1} must be base64")
                    }
                }
            }
        }
    }

    private fun wire(type: SqlType, value: Any?): Any? = when {
        value == null -> null
        type == SqlType.BLOB && value is ByteArray -> Base64.getEncoder().encodeToString(value)
        type == SqlType.INT && value is Number -> value.toLong()
        else -> value
    }
}
