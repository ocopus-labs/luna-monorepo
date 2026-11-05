package com.ocopuslabs.mobile.shortcuts

import org.junit.Assert.assertEquals
import org.junit.Test

class LunaShortcutsTest {
    @Test
    fun lastBusinessFirstThenActions() {
        assertEquals(
            listOf(LaunchTarget.HOME, LaunchTarget.NEW_SALE, LaunchTarget.SCAN, LaunchTarget.ORDERS),
            LunaShortcuts.plan("Cafe Luna"),
        )
        assertEquals(listOf(LaunchTarget.NEW_SALE, LaunchTarget.SCAN, LaunchTarget.ORDERS), LunaShortcuts.plan(null))
        assertEquals(listOf(LaunchTarget.NEW_SALE, LaunchTarget.SCAN, LaunchTarget.ORDERS), LunaShortcuts.plan(" "))
    }

    @Test
    fun uriIsTheAppsOwnSchemeWithTheGoHost() {
        assertEquals("com.ocopuslabs.luna.spike://go/new-sale", LaunchTarget.NEW_SALE.uri("com.ocopuslabs.luna.spike"))
    }
}
