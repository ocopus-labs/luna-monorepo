package com.ocopuslabs.mobile.widgets

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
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
    fun compact() {
        assertTrue(WidgetFormat.compact(60))
        assertFalse(WidgetFormat.compact(140))
        // Unknown size (0): the full layout.
        assertFalse(WidgetFormat.compact(0))
    }
}
