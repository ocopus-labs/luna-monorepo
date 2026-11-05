package com.ocopuslabs.mobile.widgets

import org.junit.Assert.assertEquals
import org.junit.Test

class WidgetFormatTest {
    @Test
    fun trend() {
        assertEquals(WidgetFormat.Trend.UP, WidgetFormat.trend(3.0))
        assertEquals(WidgetFormat.Trend.DOWN, WidgetFormat.trend(-0.1))
        assertEquals(WidgetFormat.Trend.FLAT, WidgetFormat.trend(0.0))
        assertEquals(WidgetFormat.Trend.NEW, WidgetFormat.trend(null))
    }

    @Test
    fun percent() {
        assertEquals("12%", WidgetFormat.percent(12.2))
        assertEquals("3.5%", WidgetFormat.percent(-3.5))
        assertEquals("4%", WidgetFormat.percent(4.0))
        assertEquals("150%", WidgetFormat.percent(149.6))
    }

    @Test
    fun room() {
        assertEquals(WidgetFormat.Room.COMPACT, WidgetFormat.room(60))
        assertEquals(WidgetFormat.Room.MEDIUM, WidgetFormat.room(120))
        assertEquals(WidgetFormat.Room.FULL, WidgetFormat.room(180))
        // Unknown size (0): the full layout.
        assertEquals(WidgetFormat.Room.FULL, WidgetFormat.room(0))
    }
}
