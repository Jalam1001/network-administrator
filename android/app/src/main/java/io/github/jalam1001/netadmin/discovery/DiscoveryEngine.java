package io.github.jalam1001.netadmin.discovery;

import java.io.IOException;
import java.net.ConnectException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Host discovery on a local IPv4 network without root.
 *
 * Methods, in the order they run:
 * 1. Probe: InetAddress.isReachable (on Android an ICMP echo through an
 *    unprivileged ping socket, falling back to TCP port 7), then TCP connect
 *    attempts to a few common ports. A refused connection proves the host is
 *    up. The response time is the duration of the first successful probe.
 * 2. mDNS: a DNS-SD service enumeration query to 224.0.0.251:5353 at the
 *    start, and a reverse (PTR) query to each live host's port 5353. Hosts
 *    that answer only mDNS are listed too.
 * 3. Names: reverse DNS through the system resolver, NetBIOS node status
 *    (UDP 137, which also reports a MAC), and the mDNS answers.
 * 4. Neighbor table: /proc/net/arp and ip neigh, where readable.
 *
 * Nothing is inferred: a value that no method returned stays null and the
 * dashboard shows it as Unknown. The engine never leaves the range it was
 * given, and IpRange only accepts private, link-local and loopback space.
 *
 * Thread safety: the public methods are safe to call from any thread
 * (the Android JavaScript bridge calls them from a WebView thread).
 */
public final class DiscoveryEngine {

    public static final class Options {
        public int threads = 64;
        public int icmpTimeoutMs = 500;
        public int tcpTimeoutMs = 250;
        public int[] tcpPorts = {80, 443, 22, 445, 62078, 8080};
        public int nameTimeoutMs = 800;
        public int mdnsPort = 5353;
        public String mdnsGroup = "224.0.0.251";
        public int netbiosPort = 137;
        public int mdnsListenMs = 2500;
        public boolean useIsReachable = true;
        public boolean readNeighbors = true;
    }

    private final Platform platform;
    private final Options opt;

    // Scan state, guarded by "this".
    private int scanId;
    private boolean running;
    private boolean cancelled;
    private String mode = "idle";
    private String phase = "idle";
    private String rangeText;
    private int total;
    private final AtomicInteger probed = new AtomicInteger();
    private long startedAt;
    private long finishedAt;
    private String error;
    private NetworkInfo network;
    private final Map<Integer, Device> devices = new TreeMap<>(
            (a, b) -> Long.compare(a & 0xffffffffL, b & 0xffffffffL));
    private final List<String> methodNotes = new ArrayList<>();
    private ExecutorService pool;
    private Thread worker;

    public DiscoveryEngine(Platform platform, Options options) {
        this.platform = platform;
        this.opt = options;
    }

    // ------------------------------------------------------------------ API

    public String networkInfoJson() {
        return Json.write(platform.networkInfo().toMap());
    }

    /** Start a full scan of a range. Returns {"ok":true,"scanId":n} or {"ok":false,"error":code}. */
    public synchronized String start(String range) {
        if (running) return result(false, "busy");
        final IpRange r;
        try {
            r = IpRange.parse(range);
        } catch (IpRange.Invalid e) {
            return result(false, e.code);
        }
        List<Integer> targets = new ArrayList<>(r.count());
        for (long a = r.first; a <= r.last; a++) targets.add((int) a);
        begin("scan", r.toString(), targets.size());
        devices.clear();
        final int id = scanId;
        worker = new Thread(() -> runScan(id, r, targets), "netadmin-discovery");
        worker.start();
        return result(true, null);
    }

    /**
     * Re-probe the given addresses (the devices currently listed). Hosts that
     * answer get a fresh response time; hosts that do not stay listed and are
     * marked not responding.
     */
    public synchronized String refresh(List<String> ips) {
        if (running) return result(false, "busy");
        List<Integer> targets = new ArrayList<>();
        for (String s : ips) {
            Long a = Ipv4.parse(s);
            if (a == null || !IpRange.isLocal((int) (long) a)) return result(false, "public");
            targets.add((int) (long) a);
        }
        if (targets.isEmpty()) return result(false, "empty");
        if (targets.size() > IpRange.MAX_ADDRESSES) return result(false, "too_large");
        begin("refresh", rangeText, targets.size());
        devices.keySet().retainAll(targets);
        for (int a : targets) {
            if (!devices.containsKey(a)) {
                Device d = new Device(a);
                devices.put(a, d);
            }
        }
        final int id = scanId;
        worker = new Thread(() -> runRefresh(id, targets), "netadmin-refresh");
        worker.start();
        return result(true, null);
    }

    /** Cancel the running scan. Probes already in flight end within their timeout. */
    public synchronized void stop() {
        if (!running) return;
        cancelled = true;
        phase = "stopping";
        if (pool != null) pool.shutdownNow();
    }

    /** Wait for the current scan to finish (for tests and shutdown). */
    public boolean await(long timeoutMs) throws InterruptedException {
        Thread t;
        synchronized (this) {
            t = worker;
        }
        if (t == null) return true;
        t.join(timeoutMs);
        return !t.isAlive();
    }

    public synchronized String stateJson() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("scanId", scanId);
        m.put("mode", mode);
        m.put("running", running);
        m.put("cancelled", cancelled);
        m.put("phase", phase);
        m.put("range", rangeText);
        m.put("total", total);
        m.put("probed", Math.min(probed.get(), total));
        m.put("found", countFound());
        m.put("startedAt", startedAt);
        m.put("finishedAt", finishedAt == 0 ? null : finishedAt);
        long end = finishedAt != 0 ? finishedAt : (startedAt == 0 ? 0 : System.currentTimeMillis());
        m.put("elapsedMs", startedAt == 0 ? 0 : end - startedAt);
        m.put("error", error);
        m.put("platform", platform.label());
        m.put("network", network == null ? null : network.toMap());
        m.put("methods", new ArrayList<>(methodNotes));
        List<Object> list = new ArrayList<>();
        for (Device d : devices.values()) list.add(d.toMap());
        m.put("devices", list);
        return Json.write(m);
    }

    // ------------------------------------------------------------ internals

    private static String result(boolean ok, String err) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("ok", ok);
        if (err != null) m.put("error", err);
        return Json.write(m);
    }

    private void begin(String mode, String range, int count) {
        scanId++;
        running = true;
        cancelled = false;
        this.mode = mode;
        phase = "starting";
        rangeText = range;
        total = count;
        probed.set(0);
        startedAt = System.currentTimeMillis();
        finishedAt = 0;
        error = null;
        methodNotes.clear();
    }

    private synchronized int countFound() {
        int n = 0;
        for (Device d : devices.values()) if (!Device.NOT_RESPONDING.equals(d.reachability)) n++;
        return n;
    }

    private synchronized boolean isCancelled() {
        return cancelled;
    }

    private synchronized void setPhase(int id, String p) {
        if (id == scanId && !cancelled) phase = p;
    }

    private synchronized void note(String s) {
        methodNotes.add(s);
    }

    private synchronized void finish(int id, Throwable failure) {
        if (id != scanId) return;
        running = false;
        finishedAt = System.currentTimeMillis();
        phase = cancelled ? "cancelled" : (failure != null ? "failed" : "complete");
        if (failure != null) error = String.valueOf(failure.getMessage());
        pool = null;
    }

    private synchronized Device device(int ip) {
        Device d = devices.get(ip);
        if (d == null) {
            d = new Device(ip);
            devices.put(ip, d);
        }
        return d;
    }

    private synchronized List<Device> live() {
        List<Device> l = new ArrayList<>();
        for (Device d : devices.values()) if (!Device.NOT_RESPONDING.equals(d.reachability)) l.add(d);
        return l;
    }

    private synchronized ExecutorService newPool(int n) {
        if (cancelled) return null;
        pool = Executors.newFixedThreadPool(n);
        return pool;
    }

    @SuppressWarnings("try") // the lock is held for the scan, not used in the body
    private void runScan(int id, IpRange range, List<Integer> targets) {
        Throwable failure = null;
        MdnsListener mdns = null;
        try (AutoCloseable lock = platform.multicastLock()) {
            NetworkInfo net = platform.networkInfo();
            synchronized (this) {
                network = net;
            }
            note("Probe: " + (opt.useIsReachable ? "InetAddress.isReachable (" + opt.icmpTimeoutMs
                    + " ms), then " : "") + "TCP connect to ports " + Arrays.toString(opt.tcpPorts)
                    + " (" + opt.tcpTimeoutMs + " ms each); a refused connection counts as up");

            setPhase(id, "probing");
            try {
                mdns = new MdnsListener(range);
                mdns.queryServices();
            } catch (IOException e) {
                note("mDNS: could not open a UDP socket (" + NeighborTable.shortError(e) + ")");
            }

            probeAll(targets, net);
            int answered = live().size();
            if (targets.size() >= 16 && answered * 10 >= targets.size() * 9) {
                note("Warning: " + answered + " of " + targets.size() + " addresses answered. A firewall,"
                        + " VPN or proxy may be answering for absent hosts; check these results.");
            }

            if (!isCancelled()) {
                setPhase(id, "names");
                List<Device> alive = live();
                if (mdns != null) for (Device d : alive) mdns.queryReverse(d.ip);
                resolveNames(alive);
                if (mdns != null) mdns.drain(opt.mdnsListenMs);
            }
            if (mdns != null) {
                mdns.close();
                note("mDNS: " + mdns.responses + " responses from " + mdns.responders.size() + " hosts");
            }

            if (!isCancelled() && opt.readNeighbors) {
                setPhase(id, "neighbors");
                NeighborTable t = NeighborTable.read();
                int hits = 0;
                for (Device d : live()) {
                    String mac = t.macs.get(Ipv4.format(d.ip));
                    if (mac != null) {
                        d.setMac(mac, "Neighbor table");
                        hits++;
                    }
                }
                note("Neighbor table: " + t.status + "; matched " + hits + " devices");
            }
            markRoles(net);
        } catch (Throwable t) {
            failure = t;
        } finally {
            if (mdns != null) mdns.close();
            finish(id, failure);
        }
    }

    private void runRefresh(int id, List<Integer> targets) {
        Throwable failure = null;
        try {
            NetworkInfo net = platform.networkInfo();
            synchronized (this) {
                network = net;
            }
            setPhase(id, "probing");
            note("Refresh: re-probed " + targets.size() + " listed devices with the same probe methods");
            ExecutorService p = newPool(Math.min(opt.threads, targets.size()));
            if (p != null) {
                List<Future<?>> fs = new ArrayList<>();
                for (int ip : targets) {
                    fs.add(p.submit(() -> {
                        if (isCancelled()) return;
                        Probe r = probe(ip);
                        probed.incrementAndGet();
                        Device d = device(ip);
                        synchronized (d) {
                            if (r != null) {
                                d.reachability = Device.REACHABLE;
                                d.method = r.method;
                                d.rttMs = r.rttMs;
                                d.lastSeen = System.currentTimeMillis();
                            } else {
                                d.reachability = Device.NOT_RESPONDING;
                                d.method = "No answer to any probe during refresh";
                                d.rttMs = null;
                            }
                        }
                    }));
                }
                waitAll(p, fs);
            }
            markRoles(net);
        } catch (Throwable t) {
            failure = t;
        } finally {
            finish(id, failure);
        }
    }

    private void probeAll(List<Integer> targets, NetworkInfo net) {
        ExecutorService p = newPool(Math.min(opt.threads, Math.max(1, targets.size())));
        if (p == null) return;
        // Probe the gateway and this device first so they appear early.
        List<Integer> order = new ArrayList<>(targets);
        if (net.gateway != null && order.remove(net.gateway)) order.add(0, net.gateway);
        if (net.ipv4 != null && order.remove(net.ipv4)) order.add(0, net.ipv4);
        List<Future<?>> fs = new ArrayList<>();
        for (int ip : order) {
            fs.add(p.submit(() -> {
                if (isCancelled()) return;
                Probe r = probe(ip);
                probed.incrementAndGet();
                if (r != null) {
                    Device d = device(ip);
                    synchronized (d) {
                        d.reachability = Device.REACHABLE;
                        d.method = r.method;
                        d.rttMs = r.rttMs;
                        d.lastSeen = System.currentTimeMillis();
                    }
                }
            }));
        }
        waitAll(p, fs);
    }

    /**
     * Wait for every task. After Stop, tasks that never started are cancelled
     * here (shutdownNow does not cancel their futures), and running tasks are
     * left to end on their own socket timeouts.
     */
    private void waitAll(ExecutorService p, List<Future<?>> fs) {
        for (Future<?> f : fs) {
            while (true) {
                if (isCancelled()) {
                    f.cancel(true);
                    break;
                }
                try {
                    f.get(100, TimeUnit.MILLISECONDS);
                    break;
                } catch (java.util.concurrent.TimeoutException e) {
                    // keep waiting, checking for Stop
                } catch (Exception e) {
                    break; // cancelled or failed: leaves no result
                }
            }
        }
        p.shutdown();
    }

    private static final class Probe {
        final String method;
        final int rttMs;

        Probe(String method, long nanos) {
            this.method = method;
            this.rttMs = (int) Math.max(0, Math.round(nanos / 1e6));
        }
    }

    private Probe probe(int ip) {
        InetAddress addr = Ipv4.toInet(ip);
        if (opt.useIsReachable) {
            long t0 = System.nanoTime();
            try {
                if (addr.isReachable(opt.icmpTimeoutMs)) {
                    return new Probe("isReachable (ICMP echo, or TCP port 7 fallback)", System.nanoTime() - t0);
                }
            } catch (IOException ignored) {
                // Fall through to TCP.
            }
        }
        for (int port : opt.tcpPorts) {
            if (isCancelled()) return null;
            long t0 = System.nanoTime();
            try (Socket s = new Socket()) {
                s.connect(new InetSocketAddress(addr, port), opt.tcpTimeoutMs);
                return new Probe("TCP port " + port + " open", System.nanoTime() - t0);
            } catch (ConnectException e) {
                String m = String.valueOf(e.getMessage()).toLowerCase(Locale.ROOT);
                if (m.contains("refused")) {
                    return new Probe("TCP port " + port + " refused (host is up)", System.nanoTime() - t0);
                }
            } catch (SocketTimeoutException ignored) {
                // No answer on this port.
            } catch (IOException ignored) {
                // Unreachable, no route, and so on.
            }
        }
        return null;
    }

    private void resolveNames(List<Device> alive) {
        if (alive.isEmpty()) return;
        ExecutorService p = newPool(Math.min(32, alive.size()));
        if (p == null) return;
        ExecutorService dnsPool = Executors.newCachedThreadPool();
        List<Future<?>> fs = new ArrayList<>();
        for (Device d : alive) {
            fs.add(p.submit(() -> {
                if (isCancelled()) return;
                netbios(d);
                if (isCancelled()) return;
                Future<String> f = dnsPool.submit(() -> Ipv4.toInet(d.ip).getCanonicalHostName());
                try {
                    String n = f.get(Math.max(opt.nameTimeoutMs, 1500), TimeUnit.MILLISECONDS);
                    d.addName(n, "Reverse DNS");
                } catch (Exception e) {
                    f.cancel(true);
                }
            }));
        }
        waitAll(p, fs);
        dnsPool.shutdownNow();
    }

    private void netbios(Device d) {
        try (DatagramSocket s = new DatagramSocket()) {
            s.setSoTimeout(opt.nameTimeoutMs);
            int qid = 0x4e00 | (d.ip & 0xff);
            byte[] q = NetBios.nodeStatusRequest(qid);
            s.send(new DatagramPacket(q, q.length, Ipv4.toInet(d.ip), opt.netbiosPort));
            byte[] buf = new byte[1500];
            DatagramPacket pkt = new DatagramPacket(buf, buf.length);
            s.receive(pkt);
            if (!pkt.getAddress().equals(Ipv4.toInet(d.ip)) || DnsWire.id(buf, pkt.getLength()) != qid) return;
            NetBios.Status st = NetBios.parse(buf, pkt.getLength());
            if (st == null) return;
            d.addName(st.name, "NetBIOS");
            d.setMac(st.mac, "NetBIOS node status");
        } catch (IOException ignored) {
            // No NetBIOS service; the normal case for most devices.
        }
    }

    private synchronized void markRoles(NetworkInfo net) {
        for (Device d : devices.values()) {
            d.isGateway = net.gateway != null && d.ip == net.gateway;
            d.isSelf = net.ipv4 != null && d.ip == net.ipv4;
            if (d.isSelf && d.mac == null && net.selfMac != null) d.setMac(net.selfMac, "This device");
        }
    }

    /** One UDP socket for all mDNS traffic of a scan, with a receiving thread. */
    private final class MdnsListener {
        final DatagramSocket socket;
        final IpRange range;
        final Thread thread;
        final java.util.Set<Integer> responders = Collections.synchronizedSet(new java.util.HashSet<>());
        volatile int responses;
        volatile long lastSend = System.currentTimeMillis();
        volatile boolean closed;

        MdnsListener(IpRange range) throws IOException {
            this.range = range;
            socket = new DatagramSocket();
            socket.setSoTimeout(250);
            thread = new Thread(this::loop, "netadmin-mdns");
            thread.setDaemon(true);
            thread.start();
        }

        void queryServices() {
            try {
                byte[] q = DnsWire.ptrQuery(0, "_services._dns-sd._udp.local", false);
                socket.send(new DatagramPacket(q, q.length, InetAddress.getByName(opt.mdnsGroup), opt.mdnsPort));
                note("mDNS: sent DNS-SD service enumeration to " + opt.mdnsGroup + ":" + opt.mdnsPort);
            } catch (IOException e) {
                note("mDNS: multicast query failed (" + NeighborTable.shortError(e) + ")");
            }
            lastSend = System.currentTimeMillis();
        }

        void queryReverse(int ip) {
            try {
                byte[] q = DnsWire.ptrQuery(ip & 0xffff, DnsWire.reverseName(ip), false);
                socket.send(new DatagramPacket(q, q.length, Ipv4.toInet(ip), opt.mdnsPort));
            } catch (IOException ignored) {
                // Host unreachable for UDP; nothing to learn.
            }
            lastSend = System.currentTimeMillis();
        }

        /** Keep listening until quietMs after the last query, or cancellation. */
        void drain(long quietMs) {
            while (!isCancelled() && System.currentTimeMillis() - lastSend < quietMs) {
                try {
                    Thread.sleep(100);
                } catch (InterruptedException e) {
                    return;
                }
            }
        }

        void loop() {
            byte[] buf = new byte[9000];
            while (!closed) {
                DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                try {
                    socket.receive(pkt);
                } catch (SocketTimeoutException e) {
                    continue;
                } catch (IOException e) {
                    return;
                }
                InetAddress from = pkt.getAddress();
                if (from == null || from.getAddress().length != 4) continue;
                int ip = Ipv4.fromInet(from);
                if (!range.contains(ip)) continue; // never record anything outside the range
                List<DnsWire.Record> rs = DnsWire.parse(buf, pkt.getLength());
                if (rs.isEmpty()) continue;
                responses++;
                responders.add(ip);
                Device d = device(ip);
                synchronized (d) {
                    if (d.reachability == null) {
                        d.reachability = Device.MDNS_ONLY;
                        d.method = "Answered mDNS only";
                        d.lastSeen = System.currentTimeMillis();
                    }
                }
                String reverse = DnsWire.reverseName(ip);
                for (DnsWire.Record r : rs) {
                    if (r.type == DnsWire.TYPE_PTR && reverse.equalsIgnoreCase(r.name)) {
                        d.addName(r.data, "mDNS");
                    } else if (r.type == DnsWire.TYPE_A && Ipv4.format(ip).equals(r.data)) {
                        d.addName(r.name, "mDNS");
                    } else if (r.type == DnsWire.TYPE_PTR && r.name.startsWith("_services._dns-sd")) {
                        synchronized (d) {
                            d.services.add(serviceLabel(r.data));
                        }
                    }
                }
            }
        }

        void close() {
            closed = true;
            socket.close();
        }
    }

    /** "_googlecast._tcp.local" becomes "_googlecast._tcp". */
    static String serviceLabel(String s) {
        if (s == null) return "";
        return s.endsWith(".local") ? s.substring(0, s.length() - 6) : s;
    }
}
