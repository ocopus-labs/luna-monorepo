package com.ocopuslabs.capacitor.store

import org.json.JSONObject

/** A parameter or column type in the allow-list. */
enum class SqlType { TEXT, INT, BLOB }

/** One allow-listed statement: fixed SQL, typed positional params and columns. */
data class Statement(
    val id: String,
    val sql: String,
    val params: List<SqlType>,
    val columns: List<SqlType>,
)

/**
 * The named-statement allow-list (read-layer-brief §4.7, native-apps-brief
 * §4.4): client-core's `local-store/statements.json`, shipped as an asset.
 * The only SQL this plugin ever runs.
 */
class StatementRegistry(
    val version: Int,
    val migrations: List<String>,
    private val statements: Map<String, Statement>,
) {
    operator fun get(id: String): Statement? = statements[id]

    val ids: Set<String> get() = statements.keys

    companion object {
        const val ASSET = "ocopus-store/statements.json"

        fun parse(json: String): StatementRegistry {
            val root = JSONObject(json)
            val migrations = root.getJSONArray("migrations").let { a -> List(a.length()) { a.getString(it) } }
            val defs = root.getJSONObject("statements")
            val out = LinkedHashMap<String, Statement>()
            for (id in defs.keys()) {
                val def = defs.getJSONObject(id)
                fun types(name: String): List<SqlType> {
                    val a = def.getJSONArray(name)
                    return List(a.length()) { SqlType.valueOf(a.getString(it).uppercase()) }
                }
                out[id] = Statement(id, def.getString("sql"), types("params"), types("columns"))
            }
            return StatementRegistry(root.getInt("version"), migrations, out)
        }
    }
}
