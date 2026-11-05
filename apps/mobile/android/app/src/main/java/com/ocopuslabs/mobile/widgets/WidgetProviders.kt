package com.ocopuslabs.mobile.widgets

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.os.Bundle

/**
 * The three home-screen widgets. Each renders from the sealed snapshot at
 * once (never a network call on the broadcast) and asks for a refresh.
 */
abstract class LunaWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { WidgetRenderer.update(context, manager, it, javaClass) }
        WidgetRefreshWorker.schedule(context)
        WidgetRefreshWorker.refreshSoon(context)
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        WidgetRenderer.update(context, manager, id, javaClass)
    }

    override fun onEnabled(context: Context) {
        WidgetRefreshWorker.schedule(context)
        WidgetRefreshWorker.refreshSoon(context, force = true)
    }

    override fun onDisabled(context: Context) {
        WidgetRefreshWorker.schedule(context)
    }
}

/** Today (owners and managers on their own device): net sales vs the same weekday last week, bills, average bill. */
class TodayWidgetProvider : LunaWidgetProvider()

/** Orders (everyone): open orders and orders waiting to be accepted. */
class OrdersWidgetProvider : LunaWidgetProvider()

/** Quick actions: New sale, Scan barcode, Orders. No data. */
class ActionsWidgetProvider : LunaWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { WidgetRenderer.update(context, manager, it, javaClass) }
    }

    override fun onEnabled(context: Context) = Unit

    override fun onDisabled(context: Context) = Unit
}
