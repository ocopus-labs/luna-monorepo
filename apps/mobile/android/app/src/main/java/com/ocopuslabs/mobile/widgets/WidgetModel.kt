package com.ocopuslabs.mobile.widgets

import org.json.JSONObject

/**
 * The home-screen widgets' data and rules, kept free of Android types so the
 * JVM tests cover them (`WidgetModelTest`).
 *
 * Money (STAFF never see money totals, decision 2026-10-14): the "Today"
 * widget reads `GET …/owner-home/today`, which the API answers only for
 * owners and managers with `analytics:view` (STAFF and ACCOUNTANT get 403).
 * The app also never asks for it on a **shared** device: a till's home
 * screen is seen by everyone at the counter, whoever is signed in. The
 * "Orders" widget reads `GET …/orders/counts`: counts only, any member.
 */
enum class WidgetKind(val key: String, val path: String) {
    TODAY("today", "owner-home/today"),
    ORDERS("orders", "orders/counts"),
}

/** What the web layer told the app about the business on screen (`LunaShell.setWidgetContext`). */
data class WidgetContext(
    val userId: String,
    val businessId: String,
    val businessName: String,
    /** The tenant base path (`/restaurant/<slug>`), for taps. */
    val basePath: String,
    val role: String,
    /** A paired (shared) device: a till, KDS or captain phone. */
    val shared: Boolean,
) {
    fun toJson(): String = JSONObject()
        .put("userId", userId)
        .put("businessId", businessId)
        .put("businessName", businessName)
        .put("basePath", basePath)
        .put("role", role)
        .put("shared", shared)
        .toString()

    companion object {
        internal val ID = Regex("^[A-Za-z0-9_-]{1,64}$")
        internal val BASE = Regex("^/[A-Za-z0-9_%.-]{1,60}/[A-Za-z0-9_%.-]{1,120}$")

        /** Null unless every field is well formed (it comes from the WebView). */
        fun parse(raw: String?): WidgetContext? = try {
            val o = JSONObject(raw ?: return null)
            WidgetContext(
                userId = o.getString("userId"),
                businessId = o.getString("businessId"),
                businessName = o.optString("businessName", ""),
                basePath = o.getString("basePath"),
                role = o.optString("role", ""),
                shared = o.optBoolean("shared", false),
            ).validated()
        } catch (e: Exception) {
            null
        }
    }

    /** This context with its free text trimmed, or null when an id or the path is malformed. */
    fun validated(): WidgetContext? {
        val wellFormed = listOf(ID.matches(userId), ID.matches(businessId), BASE.matches(basePath)).all { it }
        return if (wellFormed) copy(businessName = businessName.trim().take(60), role = role.take(32)) else null
    }
}

object WidgetAccess {
    /** Roles the API answers `owner-home/today` for (`OwnerHomeController`). */
    private val MONEY_ROLES = setOf("super_admin", "franchise_owner", "restaurant_owner", "manager")

    /** Whether this device may even ask for today's money (the server still decides). */
    fun todayAllowed(context: WidgetContext): Boolean = !context.shared && context.role in MONEY_ROLES
}

data class TodayFigures(
    val currency: String,
    val netSales: Double,
    val previousNetSales: Double,
    /** One decimal; null when last week's figure was 0. */
    val changePct: Double?,
    val bills: Int,
    val averageBill: Double?,
)

data class OrderCounts(val open: Int, val toAccept: Int)

object WidgetParser {
    /** Only the figures the widget shows are kept (nothing hourly, no tables). */
    fun today(body: String?): TodayFigures? = try {
        val o = JSONObject(body ?: return null)
        val net = o.getJSONObject("netSales")
        val compare = net.getJSONObject("compare")
        val avg = o.optJSONObject("averageBill")
        TodayFigures(
            currency = o.optString("currency", "INR").ifEmpty { "INR" },
            netSales = net.getDouble("value"),
            previousNetSales = compare.optDouble("previous", 0.0),
            changePct = if (compare.isNull("changePct")) null else compare.getDouble("changePct"),
            bills = o.getJSONObject("bills").getInt("value"),
            averageBill = avg?.let { if (it.isNull("value")) null else it.getDouble("value") },
        )
    } catch (e: Exception) {
        null
    }

    fun counts(body: String?): OrderCounts? = try {
        val o = JSONObject(body ?: return null)
        OrderCounts(open = o.getInt("open"), toAccept = o.optInt("pendingApproval", 0))
    } catch (e: Exception) {
        null
    }

    fun todayJson(f: TodayFigures): JSONObject = JSONObject()
        .put("currency", f.currency)
        .put("netSales", f.netSales)
        .put("previousNetSales", f.previousNetSales)
        .put("changePct", f.changePct ?: JSONObject.NULL)
        .put("bills", f.bills)
        .put("averageBill", f.averageBill ?: JSONObject.NULL)

    fun todayFrom(o: JSONObject): TodayFigures = TodayFigures(
        currency = o.getString("currency"),
        netSales = o.getDouble("netSales"),
        previousNetSales = o.getDouble("previousNetSales"),
        changePct = if (o.isNull("changePct")) null else o.getDouble("changePct"),
        bills = o.getInt("bills"),
        averageBill = if (o.isNull("averageBill")) null else o.getDouble("averageBill"),
    )
}

/** How one refresh ended, from the HTTP status (or none: the network failed). */
enum class FetchOutcome {
    OK,
    SIGNED_OUT,
    NOT_ALLOWED,
    UPDATE_APP,
    FAILED,
    ;

    companion object {
        fun of(status: Int?): FetchOutcome = when {
            status == null -> FAILED
            status in 200..299 -> OK
            status == 401 -> SIGNED_OUT
            // 403: role, permission or feature; 404: no longer a member / business gone.
            status == 403 || status == 404 -> NOT_ALLOWED
            status == 426 -> UPDATE_APP
            else -> FAILED
        }
    }
}

/**
 * The last refresh of one widget kind for one person and business. Today's
 * figures are class B (read-layer-brief: owners and managers only), so the
 * snapshot is sealed with the Keystore (`DeviceCredentials.writeSealed`).
 */
data class WidgetSnapshot(
    val userId: String,
    val businessId: String,
    val fetchedAt: Long,
    /** The last attempt failed (no network): the figures are from [fetchedAt]. */
    val stale: Boolean,
    val outcome: FetchOutcome,
    val today: TodayFigures? = null,
    val counts: OrderCounts? = null,
) {
    fun toJson(): String = JSONObject()
        .put("userId", userId)
        .put("businessId", businessId)
        .put("fetchedAt", fetchedAt)
        .put("stale", stale)
        .put("outcome", outcome.name)
        .apply {
            today?.let { put("today", WidgetParser.todayJson(it)) }
            counts?.let { put("counts", JSONObject().put("open", it.open).put("toAccept", it.toAccept)) }
        }
        .toString()

    fun belongsTo(context: WidgetContext?): Boolean =
        context != null && context.userId == userId && context.businessId == businessId

    companion object {
        fun parse(raw: String?): WidgetSnapshot? = try {
            val o = JSONObject(raw ?: return null)
            WidgetSnapshot(
                userId = o.getString("userId"),
                businessId = o.getString("businessId"),
                fetchedAt = o.getLong("fetchedAt"),
                stale = o.optBoolean("stale", false),
                outcome = FetchOutcome.valueOf(o.getString("outcome")),
                today = o.optJSONObject("today")?.let(WidgetParser::todayFrom),
                counts = o.optJSONObject("counts")?.let { OrderCounts(it.getInt("open"), it.getInt("toAccept")) },
            )
        } catch (e: Exception) {
            null
        }

        /**
         * The snapshot after one fetch: a failure keeps the last figures and
         * marks them stale; a refusal (signed out, not allowed) drops them.
         */
        fun next(previous: WidgetSnapshot?, context: WidgetContext, result: FetchResult): WidgetSnapshot {
            val mine = previous?.takeIf { it.belongsTo(context) }
            val fresh = WidgetSnapshot(context.userId, context.businessId, result.at, false, result.outcome)
            return when (result.outcome) {
                FetchOutcome.OK -> fresh.copy(today = result.today, counts = result.counts)
                FetchOutcome.FAILED, FetchOutcome.UPDATE_APP -> mine?.copy(stale = true) ?: fresh.copy(fetchedAt = 0L, stale = true)
                else -> fresh
            }
        }
    }
}

/** One fetch's outcome, when it happened and what it read. */
data class FetchResult(
    val outcome: FetchOutcome,
    val at: Long,
    val today: TodayFigures? = null,
    val counts: OrderCounts? = null,
)

/** What a widget shows, decided from the context and snapshot (no Android types). */
sealed interface WidgetView {
    data object SignedOut : WidgetView
    data object NoBusiness : WidgetView
    data object NotAllowed : WidgetView
    data object UpdateApp : WidgetView
    data object Loading : WidgetView
    /** Never fetched successfully and the last try failed. */
    data object Offline : WidgetView
    /** A view with figures: when they were read, and whether the last refresh failed since. */
    sealed interface WithFigures : WidgetView {
        val fetchedAt: Long
        val stale: Boolean
    }
    data class Today(val figures: TodayFigures, override val fetchedAt: Long, override val stale: Boolean) : WithFigures
    data class Orders(val counts: OrderCounts, override val fetchedAt: Long, override val stale: Boolean) : WithFigures

    companion object {
        fun of(kind: WidgetKind, signedIn: Boolean, context: WidgetContext?, snapshot: WidgetSnapshot?): WidgetView = when {
            !signedIn -> SignedOut
            context == null -> NoBusiness
            kind == WidgetKind.TODAY && !WidgetAccess.todayAllowed(context) -> NotAllowed
            else -> snapshot?.takeIf { it.belongsTo(context) }?.let { fromSnapshot(kind, it) } ?: Loading
        }

        private fun fromSnapshot(kind: WidgetKind, s: WidgetSnapshot): WidgetView = when (s.outcome) {
            FetchOutcome.SIGNED_OUT -> SignedOut
            FetchOutcome.NOT_ALLOWED -> NotAllowed
            else -> figures(kind, s) ?: if (s.outcome == FetchOutcome.UPDATE_APP) UpdateApp else Offline
        }

        private fun figures(kind: WidgetKind, s: WidgetSnapshot): WidgetView? = when (kind) {
            WidgetKind.TODAY -> s.today?.let { Today(it, s.fetchedAt, s.stale) }
            WidgetKind.ORDERS -> s.counts?.let { Orders(it, s.fetchedAt, s.stale) }
        }
    }
}
