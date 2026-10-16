package com.ocopuslabs.capacitor.hub

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * Finds the hub with the platform's DNS-SD (`NsdManager`, offline-write-brief
 * §11): browse `_luna-hub._tcp`, resolve each answer, keep those whose TXT
 * `did` names the expected hub and whose address is private
 * ([NsdRecords.accept]). The system's mDNS responder does the multicast, so
 * the app holds no multicast lock. A browse is short (it runs before every
 * search) and never fails the search: no answer just means the last or typed
 * address is tried next.
 */
class NsdHubBrowser(context: Context) {
    private val nsd = context.applicationContext.getSystemService(Context.NSD_SERVICE) as NsdManager?

    fun browse(hubDeviceId: String, waitMs: Long = 2_500): List<InetSocketAddress> {
        val manager = nsd ?: return emptyList()
        val seen = LinkedBlockingQueue<NsdServiceInfo>()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onServiceFound(info: NsdServiceInfo) {
                seen.offer(info)
            }

            override fun onServiceLost(info: NsdServiceInfo) {}

            override fun onDiscoveryStarted(serviceType: String) {}

            override fun onDiscoveryStopped(serviceType: String) {}

            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }
        try {
            manager.discoverServices(Hub.SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (e: Exception) {
            return emptyList()
        }
        val found = ArrayList<InetSocketAddress>()
        val deadline = System.currentTimeMillis() + waitMs
        try {
            while (found.isEmpty()) {
                val left = deadline - System.currentTimeMillis()
                if (left <= 0) break
                val info = seen.poll(left, TimeUnit.MILLISECONDS) ?: break
                found += resolve(manager, info, (deadline - System.currentTimeMillis()).coerceAtLeast(500), hubDeviceId)
            }
        } finally {
            try {
                manager.stopServiceDiscovery(listener)
            } catch (e: Exception) {
                // Already stopped.
            }
        }
        return found.distinct()
    }

    @Suppress("DEPRECATION")
    private fun resolve(manager: NsdManager, info: NsdServiceInfo, waitMs: Long, hubDeviceId: String): List<InetSocketAddress> {
        val done = CountDownLatch(1)
        var resolved: NsdServiceInfo? = null
        try {
            // One resolve at a time (FAILURE_ALREADY_ACTIVE before Android 14).
            manager.resolveService(
                info,
                object : NsdManager.ResolveListener {
                    override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) = done.countDown()

                    override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                        resolved = serviceInfo
                        done.countDown()
                    }
                },
            )
        } catch (e: Exception) {
            return emptyList()
        }
        if (!done.await(waitMs, TimeUnit.MILLISECONDS)) return emptyList()
        val r = resolved ?: return emptyList()
        val hosts: List<InetAddress> = if (Build.VERSION.SDK_INT >= 34) r.hostAddresses else listOfNotNull(r.host)
        return NsdRecords.accept(r.serviceType, r.attributes ?: emptyMap(), hosts, r.port, hubDeviceId)
    }
}
