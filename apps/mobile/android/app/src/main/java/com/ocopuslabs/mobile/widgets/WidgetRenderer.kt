package com.ocopuslabs.mobile.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.icu.text.NumberFormat
import android.icu.util.Currency
import android.text.format.DateFormat
import android.view.View
import android.widget.RemoteViews
import androidx.core.content.ContextCompat
import com.ocopuslabs.mobile.R
import com.ocopuslabs.mobile.shortcuts.LaunchTarget
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * RemoteViews for the widgets (no Glance: it would bring the Compose
 * compiler and runtime into an app that has neither, for three small
 * layouts). Colours are the brand tokens in `values/widget_colors.xml` with
 * `values-night` pairs; every figure group has a spoken description.
 */
object WidgetRenderer {
    private val SYMBOL_GAP = Regex("""^([^\d\s-]+)[\s\u00A0\u202F]+""")
    val DATA_PROVIDERS = listOf(TodayWidgetProvider::class.java, OrdersWidgetProvider::class.java)
    private val ALL = DATA_PROVIDERS + ActionsWidgetProvider::class.java

    fun updateAll(context: Context) {
        val manager = AppWidgetManager.getInstance(context) ?: return
        for (provider in ALL) {
            manager.getAppWidgetIds(ComponentName(context, provider)).forEach { update(context, manager, it, provider) }
        }
    }

    fun update(context: Context, manager: AppWidgetManager, id: Int, provider: Class<*>) {
        val options = manager.getAppWidgetOptions(id)
        val minHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0)
        val minWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
        val room = WidgetFormat.room(minHeight)
        val views = when (provider) {
            TodayWidgetProvider::class.java -> data(context, WidgetKind.TODAY, room)
            OrdersWidgetProvider::class.java -> data(context, WidgetKind.ORDERS, room)
            else -> actions(context, minWidth == 0 || minWidth >= WidgetFormat.ACTION_LABELS_MIN_WIDTH_DP)
        }
        manager.updateAppWidget(id, views)
    }

    private fun data(context: Context, kind: WidgetKind, room: WidgetFormat.Room): RemoteViews {
        val store = WidgetStore(context)
        val ctx = store.context()
        val view = WidgetView.of(kind, store.signedIn(), ctx, store.snapshot(kind))
        val layout = if (kind == WidgetKind.TODAY) R.layout.widget_today else R.layout.widget_orders
        val rv = RemoteViews(context.packageName, layout)
        val title = if (kind == WidgetKind.TODAY) R.string.widget_today_title else R.string.widget_orders_title
        rv.setTextViewText(R.id.widget_title, ctx?.businessName?.takeIf { it.isNotEmpty() }
            ?.let { context.getString(R.string.widget_title_with_business, context.getString(title), it) }
            ?: context.getString(title))
        rv.setViewVisibility(R.id.widget_title, if (room == WidgetFormat.Room.COMPACT) View.GONE else View.VISIBLE)
        val target = when (view) {
            is WidgetView.Today -> LaunchTarget.TODAY
            is WidgetView.Orders, WidgetView.Loading, WidgetView.Offline ->
                if (kind == WidgetKind.ORDERS) LaunchTarget.ORDERS else LaunchTarget.HOME
            else -> LaunchTarget.HOME
        }
        rv.setOnClickPendingIntent(R.id.widget_root, pending(context, target))
        when (view) {
            is WidgetView.Today -> today(context, rv, view, room)
            is WidgetView.Orders -> orders(context, rv, view)
            else -> message(context, rv, messageFor(view, kind))
        }
        return rv
    }

    private fun messageFor(view: WidgetView, kind: WidgetKind): Int = when (view) {
        WidgetView.SignedOut -> R.string.widget_signed_out
        WidgetView.NoBusiness -> R.string.widget_no_business
        WidgetView.NotAllowed -> if (kind == WidgetKind.TODAY) R.string.widget_today_not_allowed else R.string.widget_orders_not_allowed
        WidgetView.UpdateApp -> R.string.widget_update_app
        WidgetView.Offline -> R.string.widget_offline
        else -> R.string.widget_loading
    }

    private fun message(context: Context, rv: RemoteViews, text: Int) {
        rv.setViewVisibility(R.id.widget_figures, View.GONE)
        rv.setViewVisibility(R.id.widget_updated, View.GONE)
        rv.setViewVisibility(R.id.widget_message, View.VISIBLE)
        rv.setTextViewText(R.id.widget_message, context.getString(text))
    }

    private fun showFigures(context: Context, rv: RemoteViews, view: WidgetView.WithFigures) {
        rv.setViewVisibility(R.id.widget_message, View.GONE)
        rv.setViewVisibility(R.id.widget_figures, View.VISIBLE)
        val time = DateFormat.getTimeFormat(context).format(Date(view.fetchedAt))
        val updated = context.getString(if (view.stale) R.string.widget_updated_offline else R.string.widget_updated, time)
        rv.setTextViewText(R.id.widget_updated, updated)
        // Always: the figures are only as good as their time.
        rv.setViewVisibility(R.id.widget_updated, View.VISIBLE)
    }

    private fun today(context: Context, rv: RemoteViews, view: WidgetView.Today, room: WidgetFormat.Room) {
        val f = view.figures
        showFigures(context, rv, view)
        val net = money(f.netSales, f.currency)
        rv.setTextViewText(R.id.widget_value, net)
        val trend = WidgetFormat.trend(f.changePct)
        // The API compares with the same weekday a week earlier, up to the same time.
        val weekday = SimpleDateFormat("EEE", Locale.getDefault()).format(Date(view.fetchedAt))
        val delta = when (trend) {
            WidgetFormat.Trend.UP -> context.getString(R.string.widget_today_up, WidgetFormat.percent(f.changePct!!), weekday)
            WidgetFormat.Trend.DOWN -> context.getString(R.string.widget_today_down, WidgetFormat.percent(f.changePct!!), weekday)
            WidgetFormat.Trend.FLAT -> context.getString(R.string.widget_today_flat, weekday)
            WidgetFormat.Trend.NEW -> context.getString(R.string.widget_today_new, weekday)
        }
        rv.setTextViewText(R.id.widget_delta, delta)
        val colour = when (trend) {
            WidgetFormat.Trend.UP -> R.color.widget_up
            WidgetFormat.Trend.DOWN -> R.color.widget_down
            else -> R.color.widget_muted
        }
        rv.setTextColor(R.id.widget_delta, ContextCompat.getColor(context, colour))
        val bills = context.resources.getQuantityString(R.plurals.widget_today_bills, f.bills, f.bills)
        val average = f.averageBill?.let { context.getString(R.string.widget_today_average, money(it, f.currency)) }
        rv.setTextViewText(R.id.widget_bills, bills)
        rv.setTextViewText(R.id.widget_average, average ?: "")
        rv.setViewVisibility(R.id.widget_details, if (room == WidgetFormat.Room.FULL) View.VISIBLE else View.GONE)
        rv.setContentDescription(
            R.id.widget_figures,
            context.getString(R.string.widget_today_spoken, net, delta, bills, average ?: ""),
        )
    }

    private fun orders(context: Context, rv: RemoteViews, view: WidgetView.Orders) {
        val c = view.counts
        showFigures(context, rv, view)
        rv.setTextViewText(R.id.widget_open, c.open.toString())
        rv.setTextViewText(R.id.widget_to_accept, c.toAccept.toString())
        rv.setTextColor(
            R.id.widget_to_accept,
            ContextCompat.getColor(context, if (c.toAccept > 0) R.color.widget_attention else R.color.widget_ink),
        )
        rv.setContentDescription(
            R.id.widget_figures,
            context.getString(R.string.widget_orders_spoken, c.open, c.toAccept),
        )
    }

    private fun actions(context: Context, labels: Boolean): RemoteViews {
        val rv = RemoteViews(context.packageName, R.layout.widget_actions)
        rv.setOnClickPendingIntent(R.id.widget_action_sale, pending(context, LaunchTarget.NEW_SALE))
        rv.setOnClickPendingIntent(R.id.widget_action_scan, pending(context, LaunchTarget.SCAN))
        rv.setOnClickPendingIntent(R.id.widget_action_orders, pending(context, LaunchTarget.ORDERS))
        val visibility = if (labels) View.VISIBLE else View.GONE
        for (id in listOf(R.id.widget_action_sale_label, R.id.widget_action_scan_label, R.id.widget_action_orders_label)) {
            rv.setViewVisibility(id, visibility)
        }
        return rv
    }

    private fun pending(context: Context, target: LaunchTarget): PendingIntent =
        PendingIntent.getActivity(
            context,
            target.ordinal + 7100,
            target.intent(context),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    /** Whole units in the business currency, en-IN grouping (`₹12,34,560`), as the web app formats money. */
    private fun money(value: Double, currency: String): String {
        val format = NumberFormat.getCurrencyInstance(Locale.forLanguageTag("en-IN"))
        try {
            format.currency = Currency.getInstance(currency)
        } catch (e: IllegalArgumentException) {
            // Unknown code: the outlet's default stays.
        }
        format.maximumFractionDigits = 0
        format.minimumFractionDigits = 0
        // Older ICU puts a space after ₹ (`₹ 300`); the web app writes `₹300`.
        return format.format(value).replace(SYMBOL_GAP, "$1")
    }
}
