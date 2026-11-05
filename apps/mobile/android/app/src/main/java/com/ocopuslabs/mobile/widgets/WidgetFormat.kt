package com.ocopuslabs.mobile.widgets

import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToLong

/** Pure text rules for the widgets (JVM-tested); money itself goes through ICU in [WidgetRenderer]. */
object WidgetFormat {
    enum class Trend { UP, DOWN, FLAT, NEW }

    fun trend(changePct: Double?): Trend = when {
        changePct == null -> Trend.NEW
        changePct > 0.0 -> Trend.UP
        changePct < 0.0 -> Trend.DOWN
        else -> Trend.FLAT
    }

    /** `12%`, `3.5%`: one decimal under 10, whole above; the sign is the arrow's job. */
    fun percent(changePct: Double): String {
        val a = abs(changePct)
        return if (a < 10.0) {
            val tenth = (a * 10).roundToLong()
            if (tenth % 10 == 0L) "${tenth / 10}%" else String.format(Locale.ROOT, "%.1f%%", tenth / 10.0)
        } else {
            "${a.roundToLong()}%"
        }
    }

    /**
     * How much of a widget fits, from its smallest height (dp). "Updated …"
     * shows at every size; the title goes below [COMPACT_MAX_HEIGHT_DP] and
     * the Today widget's bills/average below [FULL_MIN_HEIGHT_DP].
     */
    enum class Room { COMPACT, MEDIUM, FULL }

    /** A 2×1 cell is ~40–90 dp tall. */
    const val COMPACT_MAX_HEIGHT_DP = 100

    /** Bills and average need a second row of cells (~2×2). */
    const val FULL_MIN_HEIGHT_DP = 160

    /** Labels on the quick actions only when each of the three gets this much width (dp). */
    const val ACTION_LABELS_MIN_WIDTH_DP = 200

    fun room(minHeightDp: Int): Room = when {
        // Unknown size (0): the full layout.
        minHeightDp <= 0 || minHeightDp >= FULL_MIN_HEIGHT_DP -> Room.FULL
        minHeightDp < COMPACT_MAX_HEIGHT_DP -> Room.COMPACT
        else -> Room.MEDIUM
    }
}
