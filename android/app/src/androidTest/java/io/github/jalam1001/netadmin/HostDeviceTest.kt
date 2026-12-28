package io.github.jalam1001.netadmin

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.jalam1001.netadmin.host.NetworkReader
import io.github.jalam1001.netadmin.host.Probes
import io.github.jalam1001.netadmin.host.Rules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The Android host on the emulator's real network stack (10.0.2.0/24, gateway 10.0.2.2, DNS 10.0.2.3). */
@RunWith(AndroidJUnit4::class)
class HostDeviceTest {
    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext

    @Test
    fun networksAreReported() {
        val info = NetworkReader(ctx).hostInfo()
        Log.i("NetAdminTest", "hostInfo: $info")
        assertEquals("android", info.getString("kind"))
        val nets = info.getJSONArray("networks")
        assertTrue("no network reported", nets.length() >= 1)
        val def = (0 until nets.length()).map { nets.getJSONObject(it) }.first { it.getBoolean("isDefault") }
        assertTrue(def.getString("ipv4").startsWith("10.0.2."))
        assertEquals("10.0.2.2", def.getString("gateway"))
        assertTrue(def.getJSONArray("dns").length() >= 1)
    }

    @Test
    fun gatewayAnswersAProbe() {
        val steps = listOf(Probes.Step(true, 0, 500)) + listOf(80, 443, 22, 53).map { Probes.Step(false, it, 250) }
        assertNull(Rules.checkReach("10.0.2.2", steps))
        val r = Probes.reach("10.0.2.2", steps)
        Log.i("NetAdminTest", "reach 10.0.2.2: $r")
        assertTrue(r.ok)
    }

    @Test
    fun dnsQueryOverUdpGetsAnAnswer() {
        // PTR query for 2.2.0.10.in-addr.arpa with recursion desired, as the core builds it.
        val q = byteArrayOf(0x10, 0x00, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0) +
            "2.2.0.10.in-addr.arpa".split(".").flatMap { l -> listOf(l.length.toByte()) + l.toByteArray().toList() }.toByteArray() +
            byteArrayOf(0, 0, 12, 0, 1)
        val dns = NetworkReader(ctx).dnsServers().first()
        assertNull(Rules.checkUdp(listOf(Probes.Send(dns, 53, q)), 1500, setOf(dns)))
        val r = Probes.udp(99, listOf(Probes.Send(dns, 53, q)), 1500)
        Log.i("NetAdminTest", "DNS $dns: sent ${r.sent}, ${r.packets.size} answers, error ${r.error}")
        assertEquals(1, r.sent)
        assertTrue("no answer from $dns", r.packets.isNotEmpty())
    }

    @Test
    fun neighborTableOutcomeIsRecorded() {
        val s = Probes.neighbors()
        Log.i("NetAdminTest", "neighbor table: " + s.joinToString("; ") { "${it.name} ${if (it.ok) "read" else it.error}" })
        assertEquals(2, s.size)
    }
}
