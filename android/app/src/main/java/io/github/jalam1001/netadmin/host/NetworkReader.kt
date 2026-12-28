package io.github.jalam1001.netadmin.host

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address

/**
 * Raw facts about every network Android reports (ConnectivityManager,
 * ACCESS_NETWORK_STATE). The WASM core derives subnets, default ranges and
 * notes from them. No location permission, so the Wi-Fi name is not read.
 */
class NetworkReader(context: Context) {
    private val ctx = context.applicationContext

    fun platform() = "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})"

    /** Every IPv4 network with its interface, address, gateway, DNS and type. */
    fun hostInfo(): JSONObject {
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        val nets = JSONArray()
        val active = cm?.activeNetwork
        @Suppress("DEPRECATION") // getAllNetworks is the only way to list every network on API 26-30
        for (n in cm?.allNetworks.orEmpty()) {
            val lp = cm?.getLinkProperties(n) ?: continue
            val caps = cm.getNetworkCapabilities(n)
            val transport = when {
                caps == null -> null
                caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                else -> null
            }
            val la = lp.linkAddresses.firstOrNull { it.address is Inet4Address && !it.address.isLoopbackAddress } ?: continue
            val gw = lp.routes.firstOrNull { r ->
                val g = r.gateway
                r.isDefaultRoute && g is Inet4Address && !g.isAnyLocalAddress
            }?.gateway?.hostAddress
            val o = JSONObject()
            o.put("interface", lp.interfaceName)
            o.put("ipv4", la.address.hostAddress)
            o.put("prefixLength", la.prefixLength)
            o.put("gateway", gw ?: JSONObject.NULL)
            o.put("transport", transport ?: JSONObject.NULL)
            o.put("dns", JSONArray(lp.dnsServers.filterIsInstance<Inet4Address>().mapNotNull { it.hostAddress }))
            o.put("isDefault", n == active)
            if (Build.VERSION.SDK_INT >= 28) o.put("privateDns", lp.isPrivateDnsActive)
            nets.put(o)
        }
        return JSONObject()
            .put("kind", "android")
            .put("platform", platform())
            .put("source", "ConnectivityManager.getLinkProperties")
            .put("icmp", "isReachable")
            .put("networks", nets)
    }

    /** The DNS servers Android reports, the only non-local UDP targets allowed (port 53). */
    fun dnsServers(): Set<String> {
        val cm = ctx.getSystemService(ConnectivityManager::class.java) ?: return emptySet()
        @Suppress("DEPRECATION")
        return cm.allNetworks.flatMap { n ->
            cm.getLinkProperties(n)?.dnsServers.orEmpty().filterIsInstance<Inet4Address>().mapNotNull { it.hostAddress }
        }.toSet()
    }
}
