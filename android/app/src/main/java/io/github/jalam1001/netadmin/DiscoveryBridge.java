package io.github.jalam1001.netadmin;

import android.webkit.JavascriptInterface;

import java.util.ArrayList;
import java.util.List;

import io.github.jalam1001.netadmin.discovery.DiscoveryEngine;

/**
 * The JavaScript interface the dashboard sees as window.NetAdminAndroid.
 * Every method returns a JSON string. The WebView only ever loads the
 * bundled dashboard (MainActivity blocks every other origin), so no outside
 * page can reach these methods.
 */
final class DiscoveryBridge {
    static final int BRIDGE_VERSION = 1;

    private final DiscoveryEngine engine;

    DiscoveryBridge(DiscoveryEngine engine) {
        this.engine = engine;
    }

    @JavascriptInterface
    public int version() {
        return BRIDGE_VERSION;
    }

    @JavascriptInterface
    public String networkInfo() {
        return engine.networkInfoJson();
    }

    @JavascriptInterface
    public String startScan(String range) {
        return engine.start(range);
    }

    @JavascriptInterface
    public void stopScan() {
        engine.stop();
    }

    /** ipsCsv: comma-separated addresses of the listed devices. */
    @JavascriptInterface
    public String refresh(String ipsCsv) {
        List<String> ips = new ArrayList<>();
        for (String s : ipsCsv.split(",")) if (!s.trim().isEmpty()) ips.add(s.trim());
        return engine.refresh(ips);
    }

    @JavascriptInterface
    public String state() {
        return engine.stateJson();
    }
}
