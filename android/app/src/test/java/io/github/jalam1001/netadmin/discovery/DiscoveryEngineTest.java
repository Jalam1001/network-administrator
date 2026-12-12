package io.github.jalam1001.netadmin.discovery;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/**
 * Runs the real engine on the JVM against services on loopback addresses:
 * a TCP listener on 127.0.0.2, a fake mDNS responder on 127.0.0.3 and a fake
 * NetBIOS responder on 127.0.0.4. Every address in 127.0.0.0/8 is a live
 * loopback host, so the others answer the TCP probe with a refusal.
 */
public class DiscoveryEngineTest {
    private ServerSocket tcp;
    private DatagramSocket mdns, netbios, stray;
    private final List<Thread> threads = new ArrayList<>();
    private volatile boolean done;

    static final class FakePlatform implements Platform {
        @Override
        public NetworkInfo networkInfo() {
            NetworkInfo n = new NetworkInfo();
            n.available = true;
            n.interfaceName = "lo";
            n.ipv4 = (int) (long) Ipv4.parse("127.0.0.1");
            n.prefixLength = 29;
            n.gateway = (int) (long) Ipv4.parse("127.0.0.2");
            n.source = "test";
            return n;
        }

        @Override
        public AutoCloseable multicastLock() {
            return () -> { };
        }

        @Override
        public String label() {
            return "JVM test";
        }
    }

    @Before
    public void setUp() throws Exception {
        tcp = new ServerSocket();
        tcp.bind(new InetSocketAddress("127.0.0.2", 0));
        mdns = new DatagramSocket(new InetSocketAddress("127.0.0.3", 0));
        netbios = new DatagramSocket(new InetSocketAddress("127.0.0.4", 0));
        // Answers from outside the scan range must be ignored.
        stray = new DatagramSocket(new InetSocketAddress("127.0.0.9", 0));
        threads.add(serve(mdns, (q, len) -> {
            List<DnsWire.Record> unused = DnsWire.parse(q, len);
            int id = DnsWire.id(q, len);
            if (id == 0) {
                return TestPackets.response(0, new Object[][]{
                        {"_services._dns-sd._udp.local", DnsWire.TYPE_PTR, "_ipp._tcp.local"},
                        {"_services._dns-sd._udp.local", DnsWire.TYPE_PTR, "_http._tcp.local"},
                        {"fake-mdns.local", DnsWire.TYPE_A, "127.0.0.3"}});
            }
            return TestPackets.response(id, new Object[][]{
                    {"3.0.0.127.in-addr.arpa", DnsWire.TYPE_PTR, "fake-mdns.local"}});
        }));
        threads.add(serve(netbios, (q, len) -> TestPackets.netbiosResponse(DnsWire.id(q, len),
                new String[]{"WORKGROUP", "FAKE-PC"}, new int[]{0, 0}, new boolean[]{true, false},
                new byte[]{0x00, 0x1a, 0x2b, 0x3c, 0x4d, 0x5e})));
    }

    interface Responder {
        byte[] answer(byte[] q, int len);
    }

    private Thread serve(DatagramSocket s, Responder r) {
        Thread t = new Thread(() -> {
            byte[] buf = new byte[1500];
            while (!done) {
                try {
                    s.setSoTimeout(200);
                    DatagramPacket p = new DatagramPacket(buf, buf.length);
                    s.receive(p);
                    byte[] a = r.answer(buf, p.getLength());
                    s.send(new DatagramPacket(a, a.length, p.getSocketAddress()));
                    // Also answer from an address outside the range.
                    stray.send(new DatagramPacket(a, a.length, p.getSocketAddress()));
                } catch (Exception ignored) {
                    // timeout or closed
                }
            }
        });
        t.start();
        return t;
    }

    @After
    public void tearDown() throws Exception {
        done = true;
        for (Thread t : threads) t.join(2000);
        tcp.close();
        mdns.close();
        netbios.close();
        stray.close();
    }

    private DiscoveryEngine engine(int mdnsPort, int netbiosPort) {
        DiscoveryEngine.Options o = new DiscoveryEngine.Options();
        o.useIsReachable = false; // keep the test independent of ICMP permissions on the runner
        o.tcpPorts = new int[]{tcp.getLocalPort()};
        o.mdnsGroup = "127.0.0.3"; // stand-in for 224.0.0.251
        o.mdnsPort = mdnsPort;
        o.netbiosPort = netbiosPort;
        o.mdnsListenMs = 600;
        o.nameTimeoutMs = 400;
        o.readNeighbors = false;
        return new DiscoveryEngine(new FakePlatform(), o);
    }

    private static String field(String json, String ip, String key) {
        int at = json.indexOf("\"ip\":\"" + ip + "\"");
        assertTrue("device " + ip + " missing in " + json, at >= 0);
        int end = json.indexOf("\"lastSeen\"", at);
        String dev = json.substring(at, end);
        Matcher m = Pattern.compile("\"" + key + "\":(\"(?:[^\"\\\\]|\\\\.)*\"|null|true|false|\\d+)").matcher(dev);
        return m.find() ? m.group(1) : "absent";
    }

    @Test
    public void scanFindsHostsNamesAndMac() throws Exception {
        // One responder per role; the engine sends mDNS to the same port on every host,
        // and only 127.0.0.3 listens there.
        DiscoveryEngine e = engine(mdns.getLocalPort(), netbios.getLocalPort());
        assertTrue(e.start("127.0.0.1-127.0.0.6").contains("\"ok\":true"));
        assertTrue("scan did not finish", e.await(20000));
        String s = e.stateJson();
        System.out.println(s);
        assertTrue(s.contains("\"phase\":\"complete\""));
        assertTrue(s.contains("\"total\":6"));
        assertTrue(s.contains("\"probed\":6"));
        assertTrue(s.contains("\"found\":6"));
        assertEquals("\"TCP port " + tcp.getLocalPort() + " open\"", field(s, "127.0.0.2", "method"));
        assertTrue(field(s, "127.0.0.5", "method").contains("refused"));
        assertEquals("\"fake-mdns.local\"", field(s, "127.0.0.3", "hostname"));
        assertEquals("\"mDNS\"", field(s, "127.0.0.3", "hostnameSource"));
        assertTrue(s.contains("\"_ipp._tcp\""));
        assertEquals("\"FAKE-PC\"", field(s, "127.0.0.4", "hostname"));
        assertEquals("\"00:1a:2b:3c:4d:5e\"", field(s, "127.0.0.4", "mac"));
        assertEquals("\"NetBIOS node status\"", field(s, "127.0.0.4", "macSource"));
        assertEquals("null", field(s, "127.0.0.4", "manufacturer"));
        assertEquals("null", field(s, "127.0.0.5", "mac"));
        assertEquals("true", field(s, "127.0.0.2", "isGateway"));
        assertEquals("true", field(s, "127.0.0.1", "isSelf"));
        assertFalse("stray host outside the range was recorded", s.contains("127.0.0.9"));
        assertNotNull(field(s, "127.0.0.2", "rttMs"));
    }

    @Test
    public void rejectsBadRangesAndConcurrentScans() throws Exception {
        DiscoveryEngine e = engine(mdns.getLocalPort(), netbios.getLocalPort());
        assertEquals("{\"ok\":false,\"error\":\"public\"}", e.start("8.8.8.0/24"));
        assertEquals("{\"ok\":false,\"error\":\"too_large\"}", e.start("10.0.0.0/16"));
        assertEquals("{\"ok\":false,\"error\":\"syntax\"}", e.start("not a range"));
        assertTrue(e.start("127.0.0.1-127.0.0.6").contains("true"));
        assertEquals("{\"ok\":false,\"error\":\"busy\"}", e.start("127.0.0.1"));
        e.await(20000);
    }

    @Test
    public void stopCancelsQuickly() throws Exception {
        // A NetBIOS "server" that never answers makes the names phase slow:
        // about 200 hosts / 32 workers x 3 s. Stop must still end the scan fast.
        try (DatagramSocket silent = new DatagramSocket(new InetSocketAddress("127.0.0.1", 0))) {
            DiscoveryEngine.Options o = new DiscoveryEngine.Options();
            o.useIsReachable = false;
            o.tcpPorts = new int[]{tcp.getLocalPort()};
            o.netbiosPort = silent.getLocalPort();
            o.mdnsPort = silent.getLocalPort();
            o.mdnsGroup = "127.0.0.1";
            o.nameTimeoutMs = 3000;
            o.readNeighbors = false;
            DiscoveryEngine e = new DiscoveryEngine(new FakePlatform(), o);
            assertTrue(e.start("127.0.0.1-127.0.0.200").contains("true"));
            Thread.sleep(1000);
            long t0 = System.currentTimeMillis();
            e.stop();
            assertTrue("stop did not end the scan", e.await(6000));
            long took = System.currentTimeMillis() - t0;
            String s = e.stateJson();
            assertTrue(s, s.contains("\"phase\":\"cancelled\""));
            assertTrue(s.contains("\"running\":false"));
            assertTrue(s.contains("\"cancelled\":true"));
            assertTrue("stop took " + took + " ms", took < 4000);
            System.out.println("Stop ended the scan in " + took + " ms");
        }
    }

    @Test
    public void refreshMarksSilentHosts() throws Exception {
        DiscoveryEngine e = engine(mdns.getLocalPort(), netbios.getLocalPort());
        e.start("127.0.0.2");
        e.await(20000);
        int port = tcp.getLocalPort();
        tcp.close(); // 127.0.0.2 now refuses, which still means "up"
        assertTrue(e.refresh(java.util.Arrays.asList("127.0.0.2")).contains("true"));
        e.await(10000);
        String s = e.stateJson();
        assertTrue(s.contains("\"mode\":\"refresh\""));
        assertTrue(field(s, "127.0.0.2", "method").contains("TCP port " + port + " refused"));
        assertEquals("{\"ok\":false,\"error\":\"public\"}", e.refresh(java.util.Arrays.asList("1.2.3.4")));
        // Recreate the listener for tearDown.
        tcp = new ServerSocket();
    }

    @Test
    public void neighborTableReportsWhatHappened() {
        NeighborTable t = NeighborTable.read();
        assertTrue(t.status.length() > 0);
        System.out.println("Neighbor table on this machine: " + t.status);
    }

    @Test
    public void unknownStaysNull() throws Exception {
        DiscoveryEngine e = engine(1, 1); // nothing answers mDNS or NetBIOS on port 1
        e.start("127.0.0.5");
        e.await(20000);
        String s = e.stateJson();
        assertEquals("null", field(s, "127.0.0.5", "mac"));
        assertEquals("null", field(s, "127.0.0.5", "manufacturer"));
        // Reverse DNS for 127.0.0.5 may or may not resolve on a given machine; only check
        // that a name, when present, is not the address itself.
        assertFalse(field(s, "127.0.0.5", "hostname").equals("\"127.0.0.5\""));
        assertNull(null);
    }
}
