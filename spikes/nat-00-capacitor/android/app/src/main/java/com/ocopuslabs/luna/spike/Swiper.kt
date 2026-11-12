package com.ocopuslabs.luna.spike

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.webkit.WebView

/**
 * Scripted scroll for the menu-grid fps test: real touch events dispatched to
 * the WebView (so the compositor flings exactly as under a finger), not
 * element.scrollTop writes. Coordinates arrive in CSS px from the page.
 *
 * `count` swipes one way (content moves down), then `count` back.
 */
object Swiper {
    private val handler = Handler(Looper.getMainLooper())

    fun run(wv: WebView, xCss: Float, yCss: Float, distanceCss: Float, durationMs: Long, count: Int, pauseMs: Long) {
        val scale = wv.resources.displayMetrics.density
        val x = xCss * scale
        val yMid = yCss * scale
        val half = distanceCss * scale / 2f
        var at = 0L
        for (i in 0 until count * 2) {
            val up = i < count // finger moves up -> content scrolls down
            val from = if (up) yMid + half else yMid - half
            val to = if (up) yMid - half else yMid + half
            schedule(wv, at, x, from, to, durationMs)
            at += durationMs + pauseMs
        }
    }

    /** Total time `run` takes, for the page's recording window. */
    fun totalMs(durationMs: Long, count: Int, pauseMs: Long) = (durationMs + pauseMs) * count * 2

    private fun schedule(wv: WebView, startAt: Long, x: Float, fromY: Float, toY: Float, durationMs: Long) {
        handler.postDelayed({
            val down = SystemClock.uptimeMillis()
            dispatch(wv, down, down, MotionEvent.ACTION_DOWN, x, fromY)
            val steps = (durationMs / 16).coerceAtLeast(2)
            for (s in 1..steps) {
                handler.postDelayed({
                    val y = fromY + (toY - fromY) * (s.toFloat() / steps)
                    val now = SystemClock.uptimeMillis()
                    dispatch(wv, down, now, if (s == steps) MotionEvent.ACTION_UP else MotionEvent.ACTION_MOVE, x, y)
                }, s * 16L)
            }
        }, startAt)
    }

    private fun dispatch(wv: WebView, downTime: Long, eventTime: Long, action: Int, x: Float, y: Float) {
        val ev = MotionEvent.obtain(downTime, eventTime, action, x, y, 0)
        wv.dispatchTouchEvent(ev)
        ev.recycle()
    }
}
