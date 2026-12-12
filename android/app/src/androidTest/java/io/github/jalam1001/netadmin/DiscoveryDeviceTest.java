package io.github.jalam1001.netadmin;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.util.Log;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

import io.github.jalam1001.netadmin.discovery.DiscoveryEngine;
import io.github.jalam1001.netadmin.discovery.NetworkInfo;

/**
 * Runs the real discovery engine on an Android device or emulator, on the
 * network the device is attached to. In CI that is the emulator's own
 * virtual network (10.0.2.0/24, created by the emulator for this run).
 * Results are logged under the tag NetAdminTest for the test report.
 */
@RunWith(AndroidJUnit4.class)
public class DiscoveryDeviceTest {
    private static final String TAG = "NetAdminTest";

    private static Context ctx() {
        return InstrumentationRegistry.getInstrumentation().getTargetContext();
    }

    private static void log(String label, String text) {
        // logcat truncates long lines; split so the report keeps everything.
        Log.i(TAG, "=== " + label);
        for (int i = 0; i < text.length(); i += 3000) {
            Log.i(TAG, text.substring(i, Math.min(text.length(), i + 3000)));
        }
    }

    private static int intField(String json, String key) {
        Matcher m = Pattern.compile("\"" + key + "\":(\\d+)").matcher(json);
        assertTrue(key + " missing", m.find());
        return Integer.parseInt(m.group(1));
    }

    @Test
    public void networkInfoIsReported() {
        NetworkInfo n = new AndroidPlatform(ctx()).networkInfo();
        log("networkInfo", io.github.jalam1001.netadmin.discovery.Json.write(n.toMap()));
        assertTrue("no IPv4 network", n.available);
        assertNotNull(n.interfaceName);
        assertNotNull(n.gateway);
        assertNotNull(n.suggestedRange());
    }

    @Test
    public void scanOwnSubnetFindsDevices() throws Exception {
        AndroidPlatform p = new AndroidPlatform(ctx());
        String range = p.networkInfo().suggestedRange();
        assertNotNull(range);
        DiscoveryEngine e = new DiscoveryEngine(p, new DiscoveryEngine.Options());
        String r = e.start(range);
        assertTrue(r, r.contains("\"ok\":true"));
        assertTrue("scan did not finish in 120 s", e.await(120_000));
        String s = e.stateJson();
        log("scan " + range, s);
        assertTrue(s, s.contains("\"phase\":\"complete\""));
        assertTrue(intField(s, "probed") == intField(s, "total"));
        assertTrue("no devices found", intField(s, "found") >= 1);
    }

    @Test
    public void stopEndsScan() throws Exception {
        AndroidPlatform p = new AndroidPlatform(ctx());
        DiscoveryEngine e = new DiscoveryEngine(p, new DiscoveryEngine.Options());
        assertTrue(e.start(p.networkInfo().suggestedRange()).contains("true"));
        Thread.sleep(1500);
        boolean wasRunning = e.stateJson().contains("\"running\":true");
        org.junit.Assume.assumeTrue("scan finished in under 1.5 s; nothing to stop", wasRunning);
        long t0 = System.currentTimeMillis();
        e.stop();
        assertTrue("stop did not end the scan", e.await(8000));
        String s = e.stateJson();
        log("stop after 1.5 s (ended in " + (System.currentTimeMillis() - t0) + " ms)", s);
        assertTrue(s, s.contains("\"phase\":\"cancelled\""));
    }
}
