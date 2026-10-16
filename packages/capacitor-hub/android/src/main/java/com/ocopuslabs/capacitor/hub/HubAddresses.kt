package com.ocopuslabs.capacitor.hub

import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress

/** The hub's fixed LAN facts (offline-write-brief §10.2, LAN-01 `hub/mod.rs`). */
object Hub {
    /** `HUB_PORT`. */
    const val PORT = 47800

    /** `/hub/v1` (`API_PREFIX`). */
    const val PREFIX = "/hub/v1"

    /**
     * The name a client asks for (TLS SNI and `Host`), as the Windows client
     * does (`hub_server_name`). The pin, not the name, is what's checked; the
     * address comes from discovery, never from DNS.
     */
    const val HOST = "luna-hub.local"

    /** DNS-SD service type as `NsdManager` takes it (`_luna-hub._tcp.local.`). */
    const val SERVICE_TYPE = "_luna-hub._tcp"

    /** The TXT key naming the hub's device id. */
    const val TXT_DEVICE = "did"
}

/** How a hub address was found (the Windows `Source`). */
enum class HubSource(val wire: String) {
    MDNS("mdns"),
    LAST("last"),
    TYPED("typed"),
}

/**
 * Addresses a client may try: private IPv4 (RFC 1918 + link-local) or
 * loopback, never a name or a public address (the Windows `parse_address`
 * and `is_private_v4`, rule for rule).
 */
object HubAddresses {
    fun isPrivateV4(ip: InetAddress): Boolean {
        if (ip !is Inet4Address) return false
        val b = ip.address.map { it.toInt() and 0xff }
        return b[0] == 10 ||
            (b[0] == 172 && b[1] in 16..31) ||
            (b[0] == 192 && b[1] == 168) ||
            (b[0] == 169 && b[1] == 254)
    }

    private val V4 = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")

    /** A dotted IPv4 literal, without any DNS lookup. */
    fun literalV4(raw: String): Inet4Address? {
        val m = V4.matchEntire(raw) ?: return null
        val bytes = m.groupValues.drop(1).map { it.toIntOrNull()?.takeIf { n -> n in 0..255 } ?: return null }
        return InetAddress.getByAddress(ByteArray(4) { bytes[it].toByte() }) as Inet4Address
    }

    /** `192.168.1.20` or `192.168.1.20:47800` → a private socket address, else null. */
    fun parse(raw: String?): InetSocketAddress? {
        val s = raw?.trim().orEmpty()
        if (s.isEmpty()) return null
        val (host, port) = when (val i = s.lastIndexOf(':')) {
            -1 -> s to Hub.PORT
            else -> s.substring(0, i) to (s.substring(i + 1).toIntOrNull()?.takeIf { it in 1..65535 } ?: return null)
        }
        val ip = literalV4(host) ?: return null
        if (!isPrivateV4(ip) && !ip.isLoopbackAddress) return null
        return InetSocketAddress(ip, port)
    }

    fun format(addr: InetSocketAddress): String = "${addr.address.hostAddress}:${addr.port}"

    /** mDNS results first, then the last and typed addresses, without repeats. */
    fun candidates(mdns: List<InetSocketAddress>, last: String?, typed: String?): List<Pair<InetSocketAddress, HubSource>> {
        val out = ArrayList<Pair<InetSocketAddress, HubSource>>()
        for (a in mdns) if (out.none { it.first == a }) out += a to HubSource.MDNS
        for ((raw, source) in listOf(last to HubSource.LAST, typed to HubSource.TYPED)) {
            val a = parse(raw) ?: continue
            if (out.none { it.first == a }) out += a to source
        }
        return out
    }
}

/**
 * One DNS-SD answer as `NsdManager` resolves it, without the Android types
 * (so the JVM tests cover the decision): accepted only when its TXT record
 * names the expected hub and its address is private (the Windows `browse`).
 */
object NsdRecords {
    fun accept(
        serviceType: String?,
        attributes: Map<String, ByteArray?>,
        hosts: List<InetAddress>,
        port: Int,
        hubDeviceId: String,
    ): List<InetSocketAddress> {
        val type = serviceType?.trim()?.trim('.')?.removeSuffix(".local")?.trim('.')?.lowercase()
        if (type != null && type != Hub.SERVICE_TYPE) return emptyList()
        if (port !in 1..65535) return emptyList()
        val did = attributes.entries.firstOrNull { it.key.equals(Hub.TXT_DEVICE, ignoreCase = true) }?.value
            ?.toString(Charsets.UTF_8)
        if (did != hubDeviceId) return emptyList()
        return hosts.filter(HubAddresses::isPrivateV4).map { InetSocketAddress(it, port) }.distinct()
    }
}
