package io.github.jalam1001.netadmin

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import io.github.jalam1001.netadmin.discovery.Ipv4
import io.github.jalam1001.netadmin.discovery.NetworkInfo
import io.github.jalam1001.netadmin.discovery.Platform
import java.net.Inet4Address

/**
 * Network details from ConnectivityManager (ACCESS_NETWORK_STATE, a normal
 * permission granted at install). No location permission is requested, so
 * the Wi-Fi network name (SSID) is not read.
 */
class AndroidPlatform(context: Context) : Platform {
    private val ctx = context.applicationContext

    override fun label() = "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})"

    override fun networkInfo(): NetworkInfo {
        val source = "ConnectivityManager.getLinkProperties(activeNetwork)"
        val notes = ArrayList<String>()
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        val n = cm?.activeNetwork
        if (n == null) {
            notes += "No active network. Connect to Wi-Fi or Ethernet."
            return NetworkInfo(source = source, notes = notes)
        }
        val caps = cm.getNetworkCapabilities(n)
        val transport = when {
            caps == null -> null
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "VPN"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "Ethernet"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "Cellular"
            else -> null
        }
        val lp = cm.getLinkProperties(n)
        if (lp == null) {
            notes += "Android did not report link properties for the active network."
            return NetworkInfo(source = source, transport = transport, notes = notes)
        }
        val la = lp.linkAddresses.firstOrNull { it.address is Inet4Address && !it.address.isLoopbackAddress }
        val ipv4 = la?.let { Ipv4.fromInet(it.address) }
        val prefix = la?.prefixLength
        val gateway = lp.routes.firstOrNull { r ->
            val g = r.gateway
            r.isDefaultRoute && g is Inet4Address && !g.isAnyLocalAddress
        }?.let { Ipv4.fromInet(it.gateway) }
        val dns = lp.dnsServers.mapNotNull { it.hostAddress }
        if (Build.VERSION.SDK_INT >= 28 && lp.isPrivateDnsActive) {
            notes += "Private DNS is active, so reverse DNS names from the router may be missing."
        }
        val available = ipv4 != null && prefix != null
        val info = NetworkInfo(
            available = available,
            interfaceName = lp.interfaceName,
            ipv4 = ipv4,
            prefixLength = prefix,
            gateway = gateway,
            transport = transport,
            dns = dns,
            source = source,
        )
        if (!available) notes += "The active network has no IPv4 address."
        if (available && info.suggestedRange == null) {
            notes += "This network uses addresses outside private, link-local and loopback space." +
                " Discovery only scans those ranges, so no default range is offered."
        }
        if (transport == "Cellular") {
            notes += "The active network is cellular. Discovery is meant for Wi-Fi or Ethernet networks you administer."
        }
        if (transport == "VPN") {
            notes += "A VPN is the active network. Results describe the VPN's address range, not the local Wi-Fi."
        }
        notes += "Android does not give apps this device's own MAC address."
        return info.copy(notes = notes)
    }

    override fun multicastLock(): AutoCloseable {
        val wm = ctx.getSystemService(WifiManager::class.java) ?: return AutoCloseable { }
        val lock = wm.createMulticastLock("netadmin-discovery")
        lock.setReferenceCounted(false)
        return try {
            lock.acquire()
            AutoCloseable { lock.release() }
        } catch (e: RuntimeException) {
            AutoCloseable { }
        }
    }

    /** "Online (Wi-Fi)", "Offline" and so on, for the dashboard. */
    fun connectivity(): Pair<Boolean, String> {
        val cm = ctx.getSystemService(ConnectivityManager::class.java) ?: return false to "Unknown"
        val n = cm.activeNetwork ?: return false to "Offline"
        val c = cm.getNetworkCapabilities(n) ?: return true to "Online"
        val t = when {
            c.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "VPN"
            c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
            c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "Ethernet"
            c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "Cellular"
            else -> null
        }
        return true to if (t != null) "Online ($t)" else "Online"
    }
}
