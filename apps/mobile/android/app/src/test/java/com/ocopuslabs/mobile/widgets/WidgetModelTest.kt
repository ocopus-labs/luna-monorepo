package com.ocopuslabs.mobile.widgets

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetModelTest {
    private val base = WidgetContext("user_1", "biz_1", "Cafe Luna", "/restaurant/cafe-luna", "manager", false)

    private fun ctx(role: String = "manager", shared: Boolean = false, business: String = "biz_1", user: String = "user_1") =
        base.copy(userId = user, businessId = business, role = role, shared = shared)

    private val todayBody = """
        {"asOf":"2026-11-05T10:00:00Z","currency":"INR",
         "netSales":{"value":24680.5,"compare":{"previous":22000,"change":2680.5,"changePct":12.2}},
         "bills":{"value":42,"compare":{"previous":40,"change":2,"changePct":5}},
         "averageBill":{"value":587.6,"compare":null},
         "orders":50,"openOrders":3,"pendingOrders":1,"hours":[]}
    """.trimIndent()

    @Test
    fun staffNeverAskForMoney() {
        assertFalse(WidgetAccess.todayAllowed(ctx(role = "staff")))
        assertFalse(WidgetAccess.todayAllowed(ctx(role = "accountant")))
        assertTrue(WidgetAccess.todayAllowed(ctx(role = "manager")))
        assertTrue(WidgetAccess.todayAllowed(ctx(role = "restaurant_owner")))
    }

    @Test
    fun sharedDevicesNeverShowMoneyWhoeverIsSignedIn() {
        assertFalse(WidgetAccess.todayAllowed(ctx(role = "restaurant_owner", shared = true)))
        assertEquals(WidgetView.NotAllowed, WidgetView.of(WidgetKind.TODAY, true, ctx(role = "manager", shared = true), null))
    }

    @Test
    fun aCachedSnapshotIsNotShownOnceTheRoleIsStaff() {
        val snap = WidgetSnapshot.next(null, ctx(role = "manager"), FetchResult(FetchOutcome.OK, 1000L, today = WidgetParser.today(todayBody)))
        assertEquals(WidgetView.NotAllowed, WidgetView.of(WidgetKind.TODAY, true, ctx(role = "staff"), snap))
    }

    @Test
    fun parsesOnlyTheFiguresShown() {
        val f = WidgetParser.today(todayBody)!!
        assertEquals(24680.5, f.netSales, 0.0)
        assertEquals(22000.0, f.previousNetSales, 0.0)
        assertEquals(12.2, f.changePct!!, 0.0)
        assertEquals(42, f.bills)
        assertEquals(587.6, f.averageBill!!, 0.0)
        assertEquals("INR", f.currency)
        assertNull(WidgetParser.today("""{"netSales":1}"""))
        assertNull(WidgetParser.today(null))
    }

    @Test
    fun parsesCounts() {
        assertEquals(OrderCounts(7, 2), WidgetParser.counts("""{"open":7,"pendingApproval":2,"offlineReview":null}"""))
        assertNull(WidgetParser.counts("nope"))
    }

    @Test
    fun outcomesFromStatus() {
        assertEquals(FetchOutcome.OK, FetchOutcome.of(200))
        assertEquals(FetchOutcome.SIGNED_OUT, FetchOutcome.of(401))
        assertEquals(FetchOutcome.NOT_ALLOWED, FetchOutcome.of(403))
        assertEquals(FetchOutcome.NOT_ALLOWED, FetchOutcome.of(404))
        assertEquals(FetchOutcome.UPDATE_APP, FetchOutcome.of(426))
        assertEquals(FetchOutcome.FAILED, FetchOutcome.of(503))
        assertEquals(FetchOutcome.FAILED, FetchOutcome.of(null))
    }

    @Test
    fun offlineKeepsTheLastFiguresAsStale() {
        val c = ctx()
        val ok = WidgetSnapshot.next(null, c, FetchResult(FetchOutcome.OK, 1000L, counts = OrderCounts(3, 1)))
        val failed = WidgetSnapshot.next(ok, c, FetchResult(FetchOutcome.FAILED, 2000L))
        assertTrue(failed.stale)
        assertEquals(1000L, failed.fetchedAt)
        assertEquals(WidgetView.Orders(OrderCounts(3, 1), 1000L, true), WidgetView.of(WidgetKind.ORDERS, true, c, failed))
    }

    @Test
    fun refusalDropsTheFigures() {
        val c = ctx()
        val ok = WidgetSnapshot.next(null, c, FetchResult(FetchOutcome.OK, 1000L, today = WidgetParser.today(todayBody)))
        val refused = WidgetSnapshot.next(ok, c, FetchResult(FetchOutcome.NOT_ALLOWED, 2000L))
        assertNull(refused.today)
        assertEquals(WidgetView.NotAllowed, WidgetView.of(WidgetKind.TODAY, true, c, refused))
        val out = WidgetSnapshot.next(ok, c, FetchResult(FetchOutcome.SIGNED_OUT, 2000L))
        assertEquals(WidgetView.SignedOut, WidgetView.of(WidgetKind.TODAY, true, c, out))
    }

    @Test
    fun anotherBusinessOrPersonNeverSeesTheSnapshot() {
        val snap = WidgetSnapshot.next(null, ctx(), FetchResult(FetchOutcome.OK, 1000L, counts = OrderCounts(3, 1)))
        assertEquals(WidgetView.Loading, WidgetView.of(WidgetKind.ORDERS, true, ctx(business = "biz_2"), snap))
        assertEquals(WidgetView.Loading, WidgetView.of(WidgetKind.ORDERS, true, ctx(user = "user_2"), snap))
        // A failure before any success for the new business never borrows the old figures.
        val failed = WidgetSnapshot.next(snap, ctx(business = "biz_2"), FetchResult(FetchOutcome.FAILED, 2000L))
        assertEquals(WidgetView.Offline, WidgetView.of(WidgetKind.ORDERS, true, ctx(business = "biz_2"), failed))
    }

    @Test
    fun signedOutAndNoBusiness() {
        assertEquals(WidgetView.SignedOut, WidgetView.of(WidgetKind.ORDERS, false, ctx(), null))
        assertEquals(WidgetView.NoBusiness, WidgetView.of(WidgetKind.ORDERS, true, null, null))
    }

    @Test
    fun snapshotRoundTrips() {
        val snap = WidgetSnapshot.next(null, ctx(), FetchResult(FetchOutcome.OK, 1234L, today = WidgetParser.today(todayBody)))
        assertEquals(snap, WidgetSnapshot.parse(snap.toJson()))
        assertNull(WidgetSnapshot.parse("{}"))
    }

    @Test
    fun contextFromTheWebViewIsValidated() {
        assertNotNull(WidgetContext.parse(ctx().toJson()))
        assertNull(base.copy(basePath = "https://evil.example/x").validated())
        assertNull(base.copy(userId = "u 1").validated())
        assertNotNull(base.copy(basePath = "/food_truck/a").validated())
        assertNull(WidgetContext.parse("""{"userId":"u"}"""))
        assertEquals(60, base.copy(businessName = "x".repeat(200)).validated()!!.businessName.length)
    }
}
