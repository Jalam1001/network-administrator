package io.github.jalam1001.netadmin;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
import android.net.wifi.WifiManager;
import android.os.Build;

import java.net.Inet4Address;
import java.net.InetAddress;

import io.github.jalam1001.netadmin.discovery.Ipv4;
import io.github.jalam1001.netadmin.discovery.NetworkInfo;
import io.github.jalam1001.netadmin.discovery.Platform;

/**
 * Network details from ConnectivityManager (ACCESS_NETWORK_STATE, a normal
 * permission granted at install). No location permission is requested, so
 * the Wi-Fi network name (SSID) is not read.
 */
final class AndroidPlatform implements Platform {
    private final Context ctx;

    AndroidPlatform(Context ctx) {
        this.ctx = ctx.getApplicationContext();
    }

    @Override
    public String label() {
        return "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")";
    }

    @Override
    public NetworkInfo networkInfo() {
        NetworkInfo info = new NetworkInfo();
        info.source = "ConnectivityManager.getLinkProperties(activeNetwork)";
        ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
        Network n = cm == null ? null : cm.getActiveNetwork();
        if (n == null) {
            info.notes.add("No active network. Connect to Wi-Fi or Ethernet.");
            return info;
        }
        NetworkCapabilities caps = cm.getNetworkCapabilities(n);
        if (caps != null) {
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) info.transport = "VPN";
            else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) info.transport = "Wi-Fi";
            else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) info.transport = "Ethernet";
            else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) info.transport = "Cellular";
        }
        LinkProperties lp = cm.getLinkProperties(n);
        if (lp == null) {
            info.notes.add("Android did not report link properties for the active network.");
            return info;
        }
        info.interfaceName = lp.getInterfaceName();
        for (LinkAddress la : lp.getLinkAddresses()) {
            InetAddress a = la.getAddress();
            if (a instanceof Inet4Address && !a.isLoopbackAddress()) {
                info.ipv4 = Ipv4.fromInet(a);
                info.prefixLength = la.getPrefixLength();
                break;
            }
        }
        for (RouteInfo r : lp.getRoutes()) {
            InetAddress g = r.getGateway();
            if (r.isDefaultRoute() && g instanceof Inet4Address && !g.isAnyLocalAddress()) {
                info.gateway = Ipv4.fromInet(g);
                break;
            }
        }
        for (InetAddress d : lp.getDnsServers()) info.dns.add(d.getHostAddress());
        if (Build.VERSION.SDK_INT >= 28 && lp.isPrivateDnsActive()) {
            info.notes.add("Private DNS is active, so reverse DNS names from the router may be missing.");
        }
        info.available = info.ipv4 != null && info.prefixLength != null;
        if (!info.available) info.notes.add("The active network has no IPv4 address.");
        if (info.available && info.suggestedRange() == null) {
            info.notes.add("This network uses addresses outside private, link-local and loopback space."
                    + " Discovery only scans those ranges, so no default range is offered.");
        }
        if ("Cellular".equals(info.transport)) {
            info.notes.add("The active network is cellular. Discovery is meant for Wi-Fi or Ethernet networks you administer.");
        }
        if ("VPN".equals(info.transport)) {
            info.notes.add("A VPN is the active network. Results describe the VPN's address range, not the local Wi-Fi.");
        }
        info.notes.add("Android does not give apps this device's own MAC address.");
        return info;
    }

    @Override
    public AutoCloseable multicastLock() {
        WifiManager wm = ctx.getSystemService(WifiManager.class);
        if (wm == null) return () -> { };
        WifiManager.MulticastLock lock = wm.createMulticastLock("netadmin-discovery");
        lock.setReferenceCounted(false);
        try {
            lock.acquire();
        } catch (RuntimeException e) {
            return () -> { };
        }
        return lock::release;
    }
}
