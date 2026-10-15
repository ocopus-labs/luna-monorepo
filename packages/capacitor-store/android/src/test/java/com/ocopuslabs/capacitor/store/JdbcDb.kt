package com.ocopuslabs.capacitor.store

import java.sql.Connection
import java.sql.DriverManager

/** [SqlDb] over plain SQLite (JDBC): SQLCipher's native library only loads on a device. */
internal class JdbcDb(url: String = "jdbc:sqlite::memory:") : SqlDb {
    private val conn: Connection = DriverManager.getConnection(url)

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
