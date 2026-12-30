package io.github.jalam1001.netadmin.host

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.ServerSocket

/** The Android host's probes and limits, on loopback. No Android needed. */
class HostTest {

    @Test
    fun reachOpenAndRefusedPorts() {
        ServerSocket().use { srv ->
            srv.bind(InetSocketAddress("127.0.0.2", 0))
            val open = Probes.reach("127.0.0.2", listOf(Probes.Step(false, srv.localPort, 500)))
            assertTrue(open.ok)
            assertEquals("open", open.detail)
            assertEquals(0, open.step)
            assertTrue(open.rttMs >= 0.0)
        }
        // Nothing listens on port 1: loopback refuses, which proves the host is up.
        val refused = Probes.reach("127.0.0.3", listOf(Probes.Step(false, 1, 500)))
        assertTrue(refused.ok)
        assertEquals("refused", refused.detail)
        assertFalse(Probes.reach("127.0.0.3", emptyList()).ok)
    }

    @Test
    fun udpSessionCollectsAnswers() {
        DatagramSocket(InetSocketAddress("127.0.0.4", 0)).use { echo ->
            val t = Thread {
                val buf = ByteArray(512)
                val p = DatagramPacket(buf, buf.size)
                echo.soTimeout = 2000
                try {
                    echo.receive(p)
                    echo.send(DatagramPacket(byteArrayOf(9, 8, 7), 3, p.socketAddress))
                } catch (_: Exception) {
                }
            }
            t.start()
            val r = Probes.udp(1, listOf(Probes.Send("127.0.0.4", echo.localPort, byteArrayOf(1, 2))), 600)
            t.join(3000)
            assertTrue(r.ok)
            assertEquals(1, r.sent)
            assertEquals(1, r.packets.size)
            assertEquals("127.0.0.4", r.packets[0].ip)
            assertEquals(listOf<Byte>(9, 8, 7), r.packets[0].data.toList())
        }
    }

    @Test
    fun cancelEndsAUdpSessionAtOnce() {
        val t0 = System.currentTimeMillis()
        val th = Thread { Thread.sleep(200); Probes.cancel(5) }
        th.start()
        val r = Probes.udp(5, emptyList(), 5000)
        assertTrue("took ${System.currentTimeMillis() - t0} ms", System.currentTimeMillis() - t0 < 2000)
        assertTrue(r.packets.isEmpty())
    }

    @Test
    fun neighborTableReportsWhatHappened() {
        val s = Probes.neighbors()
        assertEquals(listOf("/proc/net/arp", "ip neigh"), s.map { it.name })
        s.forEach { assertTrue(it.ok || it.error != null) }
    }

    @Test
    fun rulesAllowOnlyLocalTargets() {
        val step = listOf(Probes.Step(false, 80, 250))
        assertNull(Rules.checkReach("192.168.1.10", step))
        assertNull(Rules.checkReach("10.0.0.1", step))
        assertNull(Rules.checkReach("169.254.3.4", step))
        assertNull(Rules.checkReach("172.31.0.1", step))
        assertNotNull(Rules.checkReach("172.32.0.1", step))
        assertNotNull(Rules.checkReach("8.8.8.8", step))
        assertNotNull(Rules.checkReach("192.168.1.010", step))
        assertNotNull(Rules.checkReach("192.168.1.10", emptyList()))
        assertNotNull(Rules.checkReach("192.168.1.10", listOf(Probes.Step(false, 80, 60_000))))
        assertNotNull(Rules.checkReach("192.168.1.10", listOf(Probes.Step(false, 0, 250))))
    }

    @Test
    fun internetCheckIsOneTcpConnectionToPort443() {
        val https = listOf(Probes.Step(false, 443, 3000))
        assertNull(Rules.checkReach("93.184.215.14", https, "internet"))
        assertNotNull(Rules.checkReach("93.184.215.14", https)) // without the purpose: refused as before
        assertNotNull(Rules.checkReach("93.184.215.14", listOf(Probes.Step(false, 80, 3000)), "internet"))
        assertNotNull(Rules.checkReach("93.184.215.14", listOf(Probes.Step(true, 0, 3000)), "internet"))
        assertNotNull(Rules.checkReach("93.184.215.14", https + https, "internet"))
        assertNotNull(Rules.checkReach("192.168.1.1", https, "internet"))
        assertNotNull(Rules.checkReach("100.64.0.1", https, "internet"))
        assertNotNull(Rules.checkReach("224.0.0.1", https, "internet"))
    }

    @Test
    fun rulesLimitUdp() {
        val d = byteArrayOf(0)
        val dns = setOf("1.1.1.1")
        assertNull(Rules.checkUdp(listOf(Probes.Send("224.0.0.251", 5353, d)), 2500, dns))
        assertNull(Rules.checkUdp(listOf(Probes.Send("192.168.1.9", 137, d)), 1000, dns))
        assertNull(Rules.checkUdp(listOf(Probes.Send("1.1.1.1", 53, d)), 1500, dns))
        assertNull(Rules.checkUdp(listOf(Probes.Send("127.0.0.3", 40000, d)), 600, dns))
        assertNotNull(Rules.checkUdp(listOf(Probes.Send("1.1.1.1", 137, d)), 1500, dns))
        assertNotNull(Rules.checkUdp(listOf(Probes.Send("9.9.9.9", 53, d)), 1500, dns))
        assertNotNull(Rules.checkUdp(listOf(Probes.Send("192.168.1.9", 9, d)), 1000, dns))
        assertNotNull(Rules.checkUdp(listOf(Probes.Send("224.0.0.251", 80, d)), 1000, dns))
        assertNotNull(Rules.checkUdp(listOf(Probes.Send("192.168.1.9", 137, ByteArray(600))), 1000, dns))
        assertNotNull(Rules.checkUdp(emptyList(), 0, dns))
    }
}
