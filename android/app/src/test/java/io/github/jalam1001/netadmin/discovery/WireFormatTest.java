package io.github.jalam1001.netadmin.discovery;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Arrays;

import org.junit.Test;

public class WireFormatTest {

    @Test
    public void reverseName() {
        assertEquals("10.1.168.192.in-addr.arpa", DnsWire.reverseName((int) (long) Ipv4.parse("192.168.1.10")));
    }

    @Test
    public void ptrQueryBytes() {
        byte[] q = DnsWire.ptrQuery(0x1234, "_services._dns-sd._udp.local", false);
        byte[] head = Arrays.copyOf(q, 12);
        assertArrayEquals(new byte[]{0x12, 0x34, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0}, head);
        // 9 _services, 7 _dns-sd, 4 _udp, 5 local, 0, type 12, class 1
        assertEquals(12 + 1 + 9 + 1 + 7 + 1 + 4 + 1 + 5 + 1 + 4, q.length);
        assertEquals(9, q[12]);
        assertEquals(0, q[q.length - 4]);
        assertEquals(12, q[q.length - 3]);
        assertEquals(1, q[q.length - 1]);
        byte[] qu = DnsWire.ptrQuery(1, "a.local", true);
        assertEquals((byte) 0x80, qu[qu.length - 2]);
    }

    /** A response with a compressed PTR answer and an additional A record. */
    static byte[] sampleResponse() {
        return TestPackets.response(7, new Object[][]{
                {"10.1.168.192.in-addr.arpa", DnsWire.TYPE_PTR, "printer.local"},
                {"printer.local", DnsWire.TYPE_A, "192.168.1.10"},
                {"_services._dns-sd._udp.local", DnsWire.TYPE_PTR, "_ipp._tcp.local"},
        });
    }

    @Test
    public void parseResponse() {
        byte[] m = sampleResponse();
        assertEquals(7, DnsWire.id(m, m.length));
        List<DnsWire.Record> rs = DnsWire.parse(m, m.length);
        assertEquals(3, rs.size());
        assertEquals("10.1.168.192.in-addr.arpa", rs.get(0).name);
        assertEquals("printer.local", rs.get(0).data);
        assertEquals(DnsWire.TYPE_A, rs.get(1).type);
        assertEquals("192.168.1.10", rs.get(1).data);
        assertEquals("_ipp._tcp.local", rs.get(2).data);
    }

    @Test
    public void parseMalformedNeverThrows() {
        byte[] m = sampleResponse();
        for (int cut = 0; cut < m.length; cut++) DnsWire.parse(m, cut);
        // A compression loop must not hang.
        byte[] loop = {0, 0, (byte) 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0, (byte) 0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 0, 0, 0};
        assertTrue(DnsWire.parse(loop, loop.length).isEmpty());
    }

    @Test
    public void netbiosRequestEncodesWildcard() {
        byte[] q = NetBios.nodeStatusRequest(0x4e01);
        assertEquals(50, q.length);
        assertEquals(0x20, q[12]);
        assertEquals('C', q[13]); // '*' = 0x2a -> 'C','K'
        assertEquals('K', q[14]);
        assertEquals('A', q[15]);
        assertEquals(0x21, q[47]);
    }

    @Test
    public void netbiosResponse() {
        byte[] r = TestPackets.netbiosResponse(0x4e01, new String[]{"WORKGROUP", "DESKTOP-ABC"},
                new int[]{0x00, 0x00}, new boolean[]{true, false},
                new byte[]{0x00, 0x1a, 0x2b, 0x3c, 0x4d, 0x5e});
        NetBios.Status s = NetBios.parse(r, r.length);
        assertEquals("DESKTOP-ABC", s.name);
        assertEquals("00:1a:2b:3c:4d:5e", s.mac);
        byte[] zero = TestPackets.netbiosResponse(1, new String[]{"NAS"}, new int[]{0x20},
                new boolean[]{false}, new byte[6]);
        NetBios.Status z = NetBios.parse(zero, zero.length);
        assertEquals("NAS", z.name);
        assertNull(z.mac); // Samba reports zeros: unknown, not 00:00:00:00:00:00
        for (int cut = 0; cut < r.length; cut++) NetBios.parse(r, cut);
    }

    @Test
    public void jsonEscaping() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("s", "a\"b\\c\n\u0001");
        m.put("n", null);
        m.put("i", 3);
        m.put("l", Arrays.asList(true, 1.5));
        assertEquals("{\"s\":\"a\\\"b\\\\c\\n\\u0001\",\"n\":null,\"i\":3,\"l\":[true,1.5]}", Json.write(m));
    }

    @Test
    public void macManufacturerNotes() {
        Device d = new Device(1);
        d.setMac("02:11:22:33:44:55", "test");
        assertNull(d.manufacturer);
        assertTrue(d.manufacturerNote.startsWith("Locally administered"));
        Device e = new Device(2);
        e.setMac("00:11:22:33:44:55", "test");
        assertNull(e.manufacturer);
        assertTrue(e.manufacturerNote.contains("OUI"));
    }
}
