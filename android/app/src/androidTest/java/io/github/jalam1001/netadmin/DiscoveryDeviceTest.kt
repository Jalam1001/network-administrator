package io.github.jalam1001.netadmin

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.jalam1001.netadmin.discovery.DiscoveryEngine
import io.github.jalam1001.netadmin.discovery.Json
import io.github.jalam1001.netadmin.discovery.ScanPhase
import io.github.jalam1001.netadmin.discovery.StartResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Runs the real discovery engine on an Android device or emulator, on the
 * network the device is attached to. In CI that is the emulator's own
 * virtual network (10.0.2.0/24, created by the emulator for this run).
 * Results are logged under the tag NetAdminTest for the test report.
 */
@RunWith(AndroidJUnit4::class)
class DiscoveryDeviceTest {
    private val ctx get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Test
    fun networkInfoIsReported() {
        val n = AndroidPlatform(ctx).networkInfo()
        TestLog.write("networkInfo", Json.write(n.toMap()))
        assertTrue("no IPv4 network", n.available)
        assertNotNull(n.interfaceName)
        assertNotNull(n.gateway)
        assertNotNull(n.suggestedRange)
    }

    @Test
    fun scanOwnSubnetFindsDevices() {
        val p = AndroidPlatform(ctx)
        val range = p.networkInfo().suggestedRange
        assertNotNull(range)
        val e = DiscoveryEngine(p)
        try {
            assertEquals(StartResult.Started, e.start(range!!))
            assertTrue("scan did not finish in 120 s", e.await(120_000))
            val s = e.state.value
            TestLog.write("scan $range", s.toJson())
            assertEquals(s.toJson(), ScanPhase.COMPLETE, s.phase)
            assertEquals(s.total, s.probed)
            assertTrue("no devices found", s.found >= 1)
            assertTrue("own address not found", s.devices.any { it.isSelf })
        } finally {
            e.close()
        }
    }

    @Test
    fun stopEndsScan() {
        val p = AndroidPlatform(ctx)
        val e = DiscoveryEngine(p)
        try {
            assertEquals(StartResult.Started, e.start(p.networkInfo().suggestedRange!!))
            Thread.sleep(1500)
            assumeTrue("scan finished in under 1.5 s; nothing to stop", e.state.value.running)
            val t0 = System.currentTimeMillis()
            e.stop()
            assertTrue("stop did not end the scan", e.await(8000))
            val took = System.currentTimeMillis() - t0
            val s = e.state.value
            TestLog.write("stop after 1.5 s (ended in $took ms)", s.toJson())
            assertEquals(ScanPhase.CANCELLED, s.phase)
            assertTrue("stop took $took ms", took < 2000)
        } finally {
            e.close()
        }
    }
}

object TestLog {
    private const val TAG = "NetAdminTest"

    fun write(label: String, text: String) {
        // logcat truncates long lines; split so the report keeps everything.
        Log.i(TAG, "=== $label")
        var i = 0
        while (i < text.length) {
            Log.i(TAG, text.substring(i, minOf(text.length, i + 3000)))
            i += 3000
        }
    }
}
