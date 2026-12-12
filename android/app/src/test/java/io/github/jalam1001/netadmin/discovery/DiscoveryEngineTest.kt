package io.github.jalam1001.netadmin.discovery

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.ServerSocket

/**
 * Runs the real engine on the JVM against services on loopback addresses:
 * a TCP listener on 127.0.0.2, a fake mDNS responder on 127.0.0.3 and a fake
 * NetBIOS responder on 127.0.0.4. Every address in 127.0.0.0/8 is a live
 * loopback host, so the others answer the TCP probe with a refusal.
 */
class DiscoveryEngineTest {
    private lateinit var tcp: ServerSocket
    private lateinit var mdns: DatagramSocket
    private lateinit var netbios: DatagramSocket
    private lateinit var stray: DatagramSocket
    private val threads = ArrayList<Thread>()
    private val engines = ArrayList<DiscoveryEngine>()
    @Volatile private var done = false

    class FakePlatform : Platform {
        override fun networkInfo() = NetworkInfo(
            available = true,
            interfaceName = "lo",
            ipv4 = Ipv4.parse("127.0.0.1")!!.toInt(),
            prefixLength = 29,
            gateway = Ipv4.parse("127.0.0.2")!!.toInt(),
            source = "test",
        )

        override fun multicastLock() = AutoCloseable { }

        override fun label() = "JVM test"
    }

    @Before
    fun setUp() {
        tcp = ServerSocket().apply { bind(InetSocketAddress("127.0.0.2", 0)) }
        mdns = DatagramSocket(InetSocketAddress("127.0.0.3", 0))
        netbios = DatagramSocket(InetSocketAddress("127.0.0.4", 0))
        // Answers from outside the scan range must be ignored.
        stray = DatagramSocket(InetSocketAddress("127.0.0.9", 0))
        threads += serve(mdns) { q, len ->
            val id = DnsWire.id(q, len)
            if (id == 0) {
                TestPackets.response(0, arrayOf(
                    arrayOf<Any>("_services._dns-sd._udp.local", DnsWire.TYPE_PTR, "_ipp._tcp.local"),
                    arrayOf<Any>("_services._dns-sd._udp.local", DnsWire.TYPE_PTR, "_http._tcp.local"),
                    arrayOf<Any>("fake-mdns.local", DnsWire.TYPE_A, "127.0.0.3")))
            } else {
                TestPackets.response(id, arrayOf(arrayOf<Any>("3.0.0.127.in-addr.arpa", DnsWire.TYPE_PTR, "fake-mdns.local")))
            }
        }
        threads += serve(netbios) { q, len ->
            TestPackets.netbiosResponse(DnsWire.id(q, len), arrayOf("WORKGROUP", "FAKE-PC"), intArrayOf(0, 0),
                booleanArrayOf(true, false), byteArrayOf(0x00, 0x1a, 0x2b, 0x3c, 0x4d, 0x5e))
        }
    }

    private fun serve(s: DatagramSocket, answer: (ByteArray, Int) -> ByteArray): Thread {
        val t = Thread {
            val buf = ByteArray(1500)
            while (!done) {
                try {
                    s.soTimeout = 200
                    val p = DatagramPacket(buf, buf.size)
                    s.receive(p)
                    val a = answer(buf, p.length)
                    s.send(DatagramPacket(a, a.size, p.socketAddress))
                    // Also answer from an address outside the range.
                    stray.send(DatagramPacket(a, a.size, p.socketAddress))
                } catch (_: Exception) {
                    // timeout or closed
                }
            }
        }
        t.start()
        return t
    }

    @After
    fun tearDown() {
        done = true
        threads.forEach { it.join(2000) }
        engines.forEach { it.close() }
        tcp.close()
        mdns.close()
        netbios.close()
        stray.close()
    }

    private fun options(mdnsPort: Int, netbiosPort: Int) = DiscoveryEngine.Options().apply {
        useIsReachable = false // keep the test independent of ICMP permissions on the runner
        tcpPorts = intArrayOf(tcp.localPort)
        mdnsGroup = "127.0.0.3" // stand-in for 224.0.0.251
        this.mdnsPort = mdnsPort
        this.netbiosPort = netbiosPort
        mdnsListenMs = 600
        nameTimeoutMs = 400
        readNeighbors = false
    }

    private fun engine(o: DiscoveryEngine.Options) = DiscoveryEngine(FakePlatform(), o).also { engines += it }

    private fun engine(mdnsPort: Int, netbiosPort: Int) = engine(options(mdnsPort, netbiosPort))

    @Test
    fun scanFindsHostsNamesAndMac() {
        val e = engine(mdns.localPort, netbios.localPort)
        assertEquals(StartResult.Started, e.start("127.0.0.1-127.0.0.6"))
        assertTrue("scan did not finish", e.await(20000))
        val s = e.state.value
        println(s.toJson())
        assertEquals(ScanPhase.COMPLETE, s.phase)
        assertFalse(s.running)
        assertEquals(6, s.total)
        assertEquals(6, s.probed)
        assertEquals(6, s.found)
        assertEquals("TCP port ${tcp.localPort} open", s.device("127.0.0.2")!!.method)
        assertTrue(s.device("127.0.0.5")!!.method!!.contains("refused"))
        assertEquals("fake-mdns.local", s.device("127.0.0.3")!!.hostname)
        assertEquals("mDNS", s.device("127.0.0.3")!!.hostnameSource)
        assertTrue(s.device("127.0.0.3")!!.services.contains("_ipp._tcp"))
        assertEquals("FAKE-PC", s.device("127.0.0.4")!!.hostname)
        assertEquals("00:1a:2b:3c:4d:5e", s.device("127.0.0.4")!!.mac)
        assertEquals("NetBIOS node status", s.device("127.0.0.4")!!.macSource)
        assertNull(s.device("127.0.0.4")!!.manufacturer)
        assertNull(s.device("127.0.0.5")!!.mac)
        assertTrue(s.device("127.0.0.2")!!.isGateway)
        assertTrue(s.device("127.0.0.1")!!.isSelf)
        assertNull("stray host outside the range was recorded", s.device("127.0.0.9"))
        assertNotNull(s.device("127.0.0.2")!!.rttMs)
        assertEquals("JVM test", s.platform)
        assertEquals("127.0.0.0/29", s.network!!.subnet)
        assertTrue(s.methods.any { it.startsWith("mDNS:") })
        // Devices come back in address order.
        assertEquals((1..6).map { "127.0.0.$it" }, s.devices.map { it.ip })
    }

    @Test
    fun rejectsBadRangesAndConcurrentScans() {
        val e = engine(mdns.localPort, netbios.localPort)
        assertEquals(StartResult.Rejected("public"), e.start("8.8.8.0/24"))
        assertEquals(StartResult.Rejected("too_large"), e.start("10.0.0.0/16"))
        assertEquals(StartResult.Rejected("syntax"), e.start("not a range"))
        assertEquals(StartResult.Started, e.start("127.0.0.1-127.0.0.6"))
        assertEquals(StartResult.Rejected("busy"), e.start("127.0.0.1"))
        assertEquals(StartResult.Rejected("busy"), e.refresh(listOf("127.0.0.1")))
        e.await(20000)
    }

    @Test
    fun stopCancelsQuickly() {
        // A NetBIOS "server" that never answers makes the names phase slow:
        // about 200 hosts / 32 at a time x 3 s. Stop must still end the scan fast.
        DatagramSocket(InetSocketAddress("127.0.0.1", 0)).use { silent ->
            val o = DiscoveryEngine.Options().apply {
                useIsReachable = false
                tcpPorts = intArrayOf(tcp.localPort)
                netbiosPort = silent.localPort
                mdnsPort = silent.localPort
                mdnsGroup = "127.0.0.1"
                nameTimeoutMs = 3000
                readNeighbors = false
            }
            val e = engine(o)
            assertEquals(StartResult.Started, e.start("127.0.0.1-127.0.0.200"))
            Thread.sleep(1000)
            assertTrue(e.state.value.running)
            val t0 = System.currentTimeMillis()
            e.stop()
            assertTrue("stop did not end the scan", e.await(6000))
            val took = System.currentTimeMillis() - t0
            val s = e.state.value
            assertEquals(s.toJson(), ScanPhase.CANCELLED, s.phase)
            assertFalse(s.running)
            assertTrue(s.cancelled)
            assertTrue("stop took $took ms", took < 1000)
            println("Stop ended the scan in $took ms")
            // The partial result still marks this device and the gateway (both are probed first).
            assertTrue(s.toJson(), s.device("127.0.0.1")?.isSelf == true)
            assertTrue(s.toJson(), s.device("127.0.0.2")?.isGateway == true)
            // A new scan can start straight away.
            assertEquals(StartResult.Started, e.start("127.0.0.2"))
            e.stop()
            assertTrue(e.await(6000))
        }
    }

    @Test
    fun refreshMarksSilentHosts() {
        val e = engine(mdns.localPort, netbios.localPort)
        e.start("127.0.0.2")
        e.await(20000)
        val port = tcp.localPort
        tcp.close() // 127.0.0.2 now refuses, which still means "up"
        assertEquals(StartResult.Started, e.refresh(listOf("127.0.0.2")))
        e.await(10000)
        val s = e.state.value
        assertEquals(ScanMode.REFRESH, s.mode)
        assertTrue(s.device("127.0.0.2")!!.method!!.contains("TCP port $port refused"))
        assertEquals(StartResult.Rejected("public"), e.refresh(listOf("1.2.3.4")))
        assertEquals(StartResult.Rejected("empty"), e.refresh(emptyList()))
        tcp = ServerSocket() // recreate for tearDown
    }

    @Test
    fun refreshOfAnAbsentHostMarksItNotResponding() {
        // Nothing listens on 127.0.0.2's probe port and isReachable is off, but every
        // loopback address refuses TCP, so use a port on a range the OS will not answer:
        // probe ports empty means no probe can succeed.
        val o = options(1, 1).apply { tcpPorts = intArrayOf() }
        val e = engine(o)
        assertEquals(StartResult.Started, e.refresh(listOf("127.0.0.7")))
        assertTrue(e.await(10000))
        val d = e.state.value.device("127.0.0.7")!!
        assertEquals(Reachability.NOT_RESPONDING, d.reachability)
        assertNull(d.rttMs)
        assertEquals(0, e.state.value.found)
    }

    @Test
    fun publishesProgressWhileRunning() {
        DatagramSocket(InetSocketAddress("127.0.0.1", 0)).use { silent ->
            val o = options(silent.localPort, silent.localPort).apply {
                nameTimeoutMs = 2000
                publishIntervalMs = 50
            }
            val e = engine(o)
            e.start("127.0.0.1-127.0.0.40")
            Thread.sleep(600)
            val mid = e.state.value
            assertTrue(mid.running)
            assertTrue("elapsed not advancing: ${mid.elapsedMs}", mid.elapsedMs >= 400)
            assertEquals(40, mid.total)
            e.stop()
            assertTrue(e.await(6000))
        }
    }

    @Test
    fun neighborTableReportsWhatHappened() {
        val t = NeighborTable.read()
        assertTrue(t.status.isNotEmpty())
        println("Neighbor table on this machine: ${t.status}")
    }

    @Test
    fun unknownStaysNull() {
        val e = engine(1, 1) // nothing answers mDNS or NetBIOS on port 1
        e.start("127.0.0.5")
        e.await(20000)
        val d = e.state.value.device("127.0.0.5")!!
        assertNull(d.mac)
        assertNull(d.manufacturer)
        // Reverse DNS for 127.0.0.5 may or may not resolve on a given machine; only check
        // that a name, when present, is not the address itself.
        assertFalse(d.hostname == "127.0.0.5")
    }

    @Test
    fun snapshotJson() {
        val e = engine(1, 1)
        e.start("127.0.0.2")
        e.await(20000)
        val j = e.state.value.toJson()
        assertTrue(j, j.contains("\"phase\":\"complete\""))
        assertTrue(j.contains("\"ip\":\"127.0.0.2\""))
        assertTrue(j.contains("\"reachability\":\"reachable\""))
        assertTrue(j.contains("\"subnet\":\"127.0.0.0/29\""))
    }
}
