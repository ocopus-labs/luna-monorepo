package com.ocopuslabs.luna.spike

import android.app.Application

class SpikeApp : Application() {
    override fun onCreate() {
        super.onCreate()
        SpikeState.mark("application.onCreate")
    }
}
