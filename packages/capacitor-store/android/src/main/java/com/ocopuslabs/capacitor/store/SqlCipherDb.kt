package com.ocopuslabs.capacitor.store

import android.database.Cursor
import net.zetetic.database.sqlcipher.SQLiteDatabase
import java.io.File

/**
 * [SqlDb] over SQLCipher for Android. The key is a raw 256-bit key (`x'…'`),
 * so SQLCipher skips its passphrase KDF at every open; it never leaves this
 * process. WAL keeps reads from waiting on a write.
 */
class SqlCipherDb private constructor(private val db: SQLiteDatabase) : SqlDb {
    override fun execute(sql: String, args: List<Any?>) {
        db.execSQL(sql, args.toTypedArray())
    }

    override fun query(sql: String, args: List<Any?>, columns: List<SqlType>): List<List<Any?>> {
        val out = ArrayList<List<Any?>>()
        db.rawQuery(sql, *args.toTypedArray()).use { c ->
            while (c.moveToNext()) {
                out += List(columns.size) { i -> read(c, i, columns[i]) }
            }
        }
        return out
    }

    private fun read(c: Cursor, i: Int, type: SqlType): Any? {
        if (c.isNull(i)) return null
        return when (type) {
            SqlType.TEXT -> c.getString(i)
            SqlType.INT -> c.getLong(i)
            SqlType.BLOB -> c.getBlob(i)
        }
    }

    override fun userVersion(): Int = db.version

    override fun setUserVersion(version: Int) {
        db.version = version
    }

    override fun <T> transaction(block: () -> T): T {
        db.beginTransaction()
        try {
            val result = block()
            db.setTransactionSuccessful()
            return result
        } finally {
            db.endTransaction()
        }
    }

    override fun close() {
        db.close()
    }

    companion object {
        @Volatile private var loaded = false

        fun open(file: File, rawKey: ByteArray): SqlCipherDb {
            if (!loaded) {
                System.loadLibrary("sqlcipher")
                loaded = true
            }
            val hex = rawKey.joinToString("") { "%02x".format(it) }
            val passphrase = "x'$hex'".toByteArray(Charsets.US_ASCII)
            val db = SQLiteDatabase.openOrCreateDatabase(file, passphrase, null, null, null)
            db.enableWriteAheadLogging()
            return SqlCipherDb(db)
        }
    }
}
