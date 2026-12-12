package io.github.jalam1001.netadmin.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RangeCheckTest {
    @Test
    fun describesValidRanges() {
        assertEquals(RangeCheck.Empty, RangeCheck.of("  "))
        val r = RangeCheck.of("192.168.1.10-50") as RangeCheck.Ok
        assertEquals(41, r.count)
        assertEquals("41 addresses: 192.168.1.10 to 192.168.1.50", r.description)
        assertEquals("1 address: 10.0.0.7", (RangeCheck.of("10.0.0.7") as RangeCheck.Ok).description)
        assertEquals(254, (RangeCheck.of("192.168.1.0/24") as RangeCheck.Ok).count)
    }

    @Test
    fun explainsInvalidRanges() {
        assertEquals("public", (RangeCheck.of("8.8.8.0/24") as RangeCheck.Invalid).code)
        assertEquals("too_large", (RangeCheck.of("10.0.0.0/16") as RangeCheck.Invalid).code)
        assertEquals("reversed", (RangeCheck.of("10.0.0.9-10.0.0.1") as RangeCheck.Invalid).code)
        assertTrue((RangeCheck.of("nope") as RangeCheck.Invalid).message.startsWith("Not a valid range"))
        assertEquals("Refused: odd", Messages.forCode("odd"))
    }

    private fun dev(ip: String, reach: Reachability?, name: String? = null, mac: String? = null, rtt: Int? = null) =
        DeviceInfo(ip, reach, "m", rtt, name, name?.let { "mDNS" }, emptyList(), mac, null, null, null,
            emptyList(), false, false, 0)

    @Test
    fun refreshMergeKeepsNamesAndMac() {
        val listed = listOf(dev("10.0.0.2", Reachability.REACHABLE, "printer.local", "00:11:22:33:44:55", 5),
            dev("10.0.0.3", Reachability.REACHABLE, "nas.local"))
        val refreshed = listOf(dev("10.0.0.2", Reachability.NOT_RESPONDING), dev("10.0.0.3", null))
        val m = mergeRefresh(listed, refreshed)
        assertEquals(Reachability.NOT_RESPONDING, m[0].reachability)
        assertEquals("printer.local", m[0].hostname)
        assertEquals("00:11:22:33:44:55", m[0].mac)
        assertEquals(null, m[0].rttMs)
        assertEquals(listed[1], m[1]) // not re-probed yet: unchanged
    }
}

class MutableDeviceTest {
    @Test
    fun macManufacturerNotes() {
        val d = MutableDevice(1)
        d.setMac("02:11:22:33:44:55", "test")
        assertEquals(null, d.snapshot().manufacturer)
        assertTrue(d.manufacturerNote!!.startsWith("Locally administered"))
        val e = MutableDevice(2)
        e.setMac("00:11:22:33:44:55", "test")
        assertEquals(null, e.snapshot().manufacturer)
        assertTrue(e.manufacturerNote!!.contains("OUI"))
    }

    @Test
    fun namesIgnoreAddressEchoAndDuplicates() {
        val d = MutableDevice(Ipv4.parse("10.0.0.2")!!.toInt())
        d.addName("10.0.0.2", "Reverse DNS")
        d.addName("printer.local.", "mDNS")
        d.addName("PRINTER.local", "Reverse DNS")
        d.addName("PRN-1", "NetBIOS")
        assertEquals("printer.local", d.hostname)
        assertEquals("mDNS", d.hostnameSource)
        assertEquals(listOf("printer.local", "PRN-1"), d.names.map { it.name })
    }
}
