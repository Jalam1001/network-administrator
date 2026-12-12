package io.github.jalam1001.netadmin.discovery

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull
import java.io.IOException
import java.net.ConnectException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.Locale
import java.util.TreeMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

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
 * app shows it as Unknown. The engine never leaves the range it was given,
 * and IpRange only accepts private, link-local and loopback space.
 *
 * Concurrency: each scan is one coroutine. Probes run as child coroutines,
 * at most [Options.threads] at a time. Socket calls block, so they run on a
 * private thread pool and the coroutine waits for them without holding a
 * thread; when a scan is stopped the coroutines end at once and any socket
 * call still in flight ends on its own timeout. The public methods can be
 * called from any thread, including the main thread: none of them blocks
 * except [await], which is for tests.
 */
class DiscoveryEngine(
    private val platform: Platform,
    private val opt: Options = Options(),
) {
    class Options {
        var threads = 64
        var icmpTimeoutMs = 500
        var tcpTimeoutMs = 250
        var tcpPorts = intArrayOf(80, 443, 22, 445, 62078, 8080)
        var nameTimeoutMs = 800
        var mdnsPort = 5353
        var mdnsGroup = "224.0.0.251"
        var netbiosPort = 137
        var mdnsListenMs = 2500
        var useIsReachable = true
        var readNeighbors = true
        /** How often a running scan publishes a new snapshot. */
        var publishIntervalMs = 200L
    }

    private class Probe(val method: String, nanos: Long) {
        val rttMs = Math.max(0L, Math.round(nanos / 1e6)).toInt()
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Socket calls block; they run here so no coroutine thread waits on a socket. */
    private val io: ExecutorService = Executors.newCachedThreadPool { r ->
        Thread(r, "netadmin-io").apply { isDaemon = true }
    }

    // Scan state, guarded by lock.
    private val lock = Any()
    private var scanId = 0
    private var running = false
    private var cancelled = false
    private var mode = ScanMode.IDLE
    private var phase = ScanPhase.IDLE
    private var rangeText: String? = null
    private var total = 0
    private val probed = AtomicInteger()
    private var startedAt = 0L
    private var finishedAt = 0L
    private var error: String? = null
    private var network: NetworkInfo? = null
    private val devices = TreeMap<Int, MutableDevice>(compareBy { it.toLong() and 0xffffffffL })
    private val methodNotes = ArrayList<String>()
    private var job: Job? = null

    private val _state = MutableStateFlow(ScanSnapshot(platform = platform.label()))

    /** The latest snapshot. Updated about every [Options.publishIntervalMs] while a scan runs. */
    val state: StateFlow<ScanSnapshot> = _state.asStateFlow()

    // ------------------------------------------------------------------ API

    /** Reads the network details now. Cheap: no network traffic. */
    fun networkInfo(): NetworkInfo = platform.networkInfo()

    /** Start a full scan of a range. */
    fun start(range: String): StartResult {
        val r: IpRange = try {
            IpRange.parse(range)
        } catch (e: IpRange.Invalid) {
            return StartResult.Rejected(e.code)
        }
        synchronized(lock) {
            if (running) return StartResult.Rejected("busy")
            val targets = (r.first..r.last).map { it.toInt() }
            begin(ScanMode.SCAN, r.toString(), targets.size)
            devices.clear()
            launchRun(scanId) { id -> runScan(id, r, targets) }
        }
        publish()
        return StartResult.Started
    }

    /**
     * Re-probe the given addresses (the devices currently listed). Hosts that
     * answer get a fresh response time; hosts that do not stay listed and are
     * marked not responding.
     */
    fun refresh(ips: List<String>): StartResult {
        val targets = ArrayList<Int>()
        for (s in ips) {
            val a = Ipv4.parse(s)
            if (a == null || !IpRange.isLocal(a.toInt())) return StartResult.Rejected("public")
            targets.add(a.toInt())
        }
        if (targets.isEmpty()) return StartResult.Rejected("empty")
        if (targets.size > IpRange.MAX_ADDRESSES) return StartResult.Rejected("too_large")
        synchronized(lock) {
            if (running) return StartResult.Rejected("busy")
            begin(ScanMode.REFRESH, rangeText, targets.size)
            devices.keys.retainAll(targets.toSet())
            for (a in targets) devices.getOrPut(a) { MutableDevice(a) }
            launchRun(scanId) { id -> runRefresh(id, targets) }
        }
        publish()
        return StartResult.Started
    }

    /** Stop the running scan. Returns at once; the snapshot shows "cancelled" moments later. */
    fun stop() {
        val j: Job?
        synchronized(lock) {
            if (!running) return
            cancelled = true
            phase = ScanPhase.STOPPING
            j = job
        }
        publish()
        j?.cancel()
    }

    /** Wait for the current scan to finish. For tests and shutdown only: this blocks. */
    fun await(timeoutMs: Long): Boolean {
        val j = synchronized(lock) { job } ?: return true
        return runBlocking { withTimeoutOrNull(timeoutMs) { j.join() } != null }
    }

    /** Stop everything and release the threads. The engine cannot be used afterwards. */
    fun close() {
        stop()
        scope.cancel()
        io.shutdownNow()
    }

    // ------------------------------------------------------------ internals

    private fun launchRun(id: Int, body: suspend (Int) -> Unit) {
        job = scope.launch {
            val ticker = launch {
                while (isActive) {
                    delay(opt.publishIntervalMs)
                    publish()
                }
            }
            var failure: Throwable? = null
            try {
                body(id)
            } catch (e: CancellationException) {
                // Stopped by the user; finish() records "cancelled".
            } catch (t: Throwable) {
                failure = t
            } finally {
                ticker.cancel()
                finish(id, failure)
                publish()
            }
        }
    }

    private fun begin(mode: ScanMode, range: String?, count: Int) {
        scanId++
        running = true
        cancelled = false
        this.mode = mode
        phase = ScanPhase.STARTING
        rangeText = range
        total = count
        probed.set(0)
        startedAt = System.currentTimeMillis()
        finishedAt = 0
        error = null
        methodNotes.clear()
    }

    private fun publish() {
        _state.value = synchronized(lock) {
            val end = when {
                finishedAt != 0L -> finishedAt
                startedAt == 0L -> 0L
                else -> System.currentTimeMillis()
            }
            val list = devices.values.map { it.snapshot() }
            ScanSnapshot(
                scanId = scanId,
                mode = mode,
                running = running,
                cancelled = cancelled,
                phase = phase,
                range = rangeText,
                total = total,
                probed = minOf(probed.get(), total),
                found = list.count { it.reachability != Reachability.NOT_RESPONDING },
                startedAt = startedAt,
                finishedAt = if (finishedAt == 0L) null else finishedAt,
                elapsedMs = if (startedAt == 0L) 0 else end - startedAt,
                error = error,
                platform = platform.label(),
                network = network,
                methods = methodNotes.toList(),
                devices = list,
            )
        }
    }

    private fun isCancelled() = synchronized(lock) { cancelled }

    private fun setPhase(id: Int, p: ScanPhase) = synchronized(lock) {
        if (id == scanId && !cancelled) phase = p
    }

    private fun note(s: String) = synchronized(lock) { methodNotes.add(s) }

    private fun finish(id: Int, failure: Throwable?) = synchronized(lock) {
        if (id != scanId) return@synchronized
        running = false
        finishedAt = System.currentTimeMillis()
        phase = when {
            cancelled -> ScanPhase.CANCELLED
            failure != null -> ScanPhase.FAILED
            else -> ScanPhase.COMPLETE
        }
        if (failure != null) error = failure.message ?: failure.toString()
        job = null
    }

    private fun <T> withDevice(ip: Int, block: (MutableDevice) -> T): T = synchronized(lock) {
        block(devices.getOrPut(ip) { MutableDevice(ip) })
    }

    private fun live(): List<Int> = synchronized(lock) {
        devices.values.filter { it.reachability != Reachability.NOT_RESPONDING }.map { it.ip }
    }

    /** Run a blocking call off the coroutine threads. Cancelling the caller does not wait for it. */
    private suspend fun <T> blocking(block: () -> T): T = suspendCancellableCoroutine { cont ->
        val f = io.submit { cont.resumeWith(runCatching(block)) }
        cont.invokeOnCancellation { f.cancel(true) }
    }

    private suspend fun runScan(id: Int, range: IpRange, targets: List<Int>) {
        val net = blocking { platform.networkInfo() }
        synchronized(lock) { network = net }
        var mdns: MdnsListener? = null
        val multicast = blocking { platform.multicastLock() }
        try {
            note("Probe: " + (if (opt.useIsReachable) "InetAddress.isReachable (${opt.icmpTimeoutMs} ms), then " else "") +
                "TCP connect to ports ${opt.tcpPorts.contentToString()} (${opt.tcpTimeoutMs} ms each); " +
                "a refused connection counts as up")

            setPhase(id, ScanPhase.PROBING)
            try {
                mdns = MdnsListener(range).also { it.queryServices() }
            } catch (e: IOException) {
                note("mDNS: could not open a UDP socket (" + NeighborTable.shortError(e) + ")")
            }

            // Probe the gateway and this device first so they appear early.
            val order = ArrayList(targets)
            net.gateway?.let { if (order.remove(it)) order.add(0, it) }
            net.ipv4?.let { if (order.remove(it)) order.add(0, it) }
            probeAll(order, refresh = false)

            val answered = live().size
            if (targets.size >= 16 && answered * 10 >= targets.size * 9) {
                note("Warning: $answered of ${targets.size} addresses answered. A firewall, VPN or proxy" +
                    " may be answering for absent hosts; check these results.")
            }

            setPhase(id, ScanPhase.NAMES)
            val alive = live()
            mdns?.let { m -> alive.forEach { m.queryReverse(it) } }
            resolveNames(alive)
            mdns?.drain(opt.mdnsListenMs.toLong())
            mdns?.let {
                it.close()
                note("mDNS: ${it.responses.get()} responses from ${it.responders.size} hosts")
            }

            if (opt.readNeighbors) {
                setPhase(id, ScanPhase.NEIGHBORS)
                val t = blocking { NeighborTable.read() }
                var hits = 0
                for (ip in live()) {
                    val mac = t.macs[Ipv4.format(ip)] ?: continue
                    withDevice(ip) { it.setMac(mac, "Neighbor table") }
                    hits++
                }
                note("Neighbor table: ${t.status}; matched $hits devices")
            }
        } finally {
            // Also after Stop, so the gateway and this device stay marked in a partial result.
            markRoles(net)
            mdns?.close()
            try {
                multicast.close()
            } catch (_: Exception) {
            }
        }
    }

    private suspend fun runRefresh(id: Int, targets: List<Int>) {
        val net = blocking { platform.networkInfo() }
        synchronized(lock) { network = net }
        setPhase(id, ScanPhase.PROBING)
        note("Refresh: re-probed ${targets.size} listed devices with the same probe methods")
        try {
            probeAll(targets, refresh = true)
        } finally {
            markRoles(net)
        }
    }

    private suspend fun probeAll(targets: List<Int>, refresh: Boolean) = coroutineScope {
        val permits = Semaphore(maxOf(1, minOf(opt.threads, targets.size)))
        for (ip in targets) {
            launch {
                permits.withPermit {
                    val r = probe(ip)
                    probed.incrementAndGet()
                    if (r != null) {
                        withDevice(ip) { d ->
                            d.reachability = Reachability.REACHABLE
                            d.method = r.method
                            d.rttMs = r.rttMs
                            d.lastSeen = System.currentTimeMillis()
                        }
                    } else if (refresh) {
                        withDevice(ip) { d ->
                            d.reachability = Reachability.NOT_RESPONDING
                            d.method = "No answer to any probe during refresh"
                            d.rttMs = null
                        }
                    }
                }
            }
        }
    }

    private suspend fun probe(ip: Int): Probe? {
        val addr = Ipv4.toInet(ip)
        if (opt.useIsReachable) {
            val t0 = System.nanoTime()
            val ok = blocking {
                try {
                    addr.isReachable(opt.icmpTimeoutMs)
                } catch (_: IOException) {
                    false // fall through to TCP
                }
            }
            if (ok) return Probe("isReachable (ICMP echo, or TCP port 7 fallback)", System.nanoTime() - t0)
        }
        for (port in opt.tcpPorts) {
            val r = blocking { tcpProbe(addr, port) }
            if (r != null) return r
        }
        return null
    }

    private fun tcpProbe(addr: InetAddress, port: Int): Probe? {
        val t0 = System.nanoTime()
        try {
            Socket().use { s ->
                s.connect(InetSocketAddress(addr, port), opt.tcpTimeoutMs)
                return Probe("TCP port $port open", System.nanoTime() - t0)
            }
        } catch (e: ConnectException) {
            val m = e.message.toString().lowercase(Locale.ROOT)
            if (m.contains("refused")) return Probe("TCP port $port refused (host is up)", System.nanoTime() - t0)
        } catch (_: SocketTimeoutException) {
            // No answer on this port.
        } catch (_: IOException) {
            // Unreachable, no route, and so on.
        }
        return null
    }

    private suspend fun resolveNames(alive: List<Int>) = coroutineScope {
        if (alive.isEmpty()) return@coroutineScope
        val permits = Semaphore(minOf(32, alive.size))
        for (ip in alive) {
            launch {
                permits.withPermit {
                    netbios(ip)
                    val name = withTimeoutOrNull(maxOf(opt.nameTimeoutMs, 1500).toLong()) {
                        blocking { Ipv4.toInet(ip).canonicalHostName }
                    }
                    withDevice(ip) { it.addName(name, "Reverse DNS") }
                }
            }
        }
    }

    private suspend fun netbios(ip: Int) {
        val st = blocking {
            try {
                DatagramSocket().use { s ->
                    s.soTimeout = opt.nameTimeoutMs
                    val qid = 0x4e00 or (ip and 0xff)
                    val q = NetBios.nodeStatusRequest(qid)
                    s.send(DatagramPacket(q, q.size, Ipv4.toInet(ip), opt.netbiosPort))
                    val buf = ByteArray(1500)
                    val pkt = DatagramPacket(buf, buf.size)
                    s.receive(pkt)
                    if (pkt.address != Ipv4.toInet(ip) || DnsWire.id(buf, pkt.length) != qid) null
                    else NetBios.parse(buf, pkt.length)
                }
            } catch (_: IOException) {
                null // no NetBIOS service; the normal case for most devices
            }
        } ?: return
        withDevice(ip) {
            it.addName(st.name, "NetBIOS")
            it.setMac(st.mac, "NetBIOS node status")
        }
    }

    private fun markRoles(net: NetworkInfo) = synchronized(lock) {
        for (d in devices.values) {
            d.isGateway = net.gateway != null && d.ip == net.gateway
            d.isSelf = net.ipv4 != null && d.ip == net.ipv4
            if (d.isSelf && d.mac == null && net.selfMac != null) d.setMac(net.selfMac, "This device")
        }
    }

    /** One UDP socket for all mDNS traffic of a scan, with a receiving thread. */
    private inner class MdnsListener(private val range: IpRange) {
        private val socket = DatagramSocket().apply { soTimeout = 250 }
        val responders: MutableSet<Int> = java.util.Collections.synchronizedSet(HashSet())
        val responses = AtomicInteger()
        @Volatile private var lastSend = System.currentTimeMillis()
        @Volatile private var closed = false

        init {
            Thread(::loop, "netadmin-mdns").apply { isDaemon = true }.start()
        }

        fun queryServices() {
            try {
                val q = DnsWire.ptrQuery(0, "_services._dns-sd._udp.local", false)
                socket.send(DatagramPacket(q, q.size, InetAddress.getByName(opt.mdnsGroup), opt.mdnsPort))
                note("mDNS: sent DNS-SD service enumeration to ${opt.mdnsGroup}:${opt.mdnsPort}")
            } catch (e: IOException) {
                note("mDNS: multicast query failed (" + NeighborTable.shortError(e) + ")")
            }
            lastSend = System.currentTimeMillis()
        }

        fun queryReverse(ip: Int) {
            try {
                val q = DnsWire.ptrQuery(ip and 0xffff, DnsWire.reverseName(ip), false)
                socket.send(DatagramPacket(q, q.size, Ipv4.toInet(ip), opt.mdnsPort))
            } catch (_: IOException) {
                // Host unreachable for UDP; nothing to learn.
            }
            lastSend = System.currentTimeMillis()
        }

        /** Keep listening until quietMs after the last query. Ends at once when the scan is stopped. */
        suspend fun drain(quietMs: Long) {
            while (!isCancelled() && System.currentTimeMillis() - lastSend < quietMs) delay(100)
        }

        private fun loop() {
            val buf = ByteArray(9000)
            while (!closed) {
                val pkt = DatagramPacket(buf, buf.size)
                try {
                    socket.receive(pkt)
                } catch (_: SocketTimeoutException) {
                    continue
                } catch (_: IOException) {
                    return
                }
                val from = pkt.address
                if (from == null || from.address.size != 4) continue
                val ip = Ipv4.fromInet(from)
                if (!range.contains(ip)) continue // never record anything outside the range
                val rs = DnsWire.parse(buf, pkt.length)
                if (rs.isEmpty()) continue
                responses.incrementAndGet()
                responders.add(ip)
                val reverse = DnsWire.reverseName(ip)
                withDevice(ip) { d ->
                    if (d.reachability == null) {
                        d.reachability = Reachability.MDNS_ONLY
                        d.method = "Answered mDNS only"
                        d.lastSeen = System.currentTimeMillis()
                    }
                    for (r in rs) {
                        if (r.type == DnsWire.TYPE_PTR && reverse.equals(r.name, ignoreCase = true)) {
                            d.addName(r.data, "mDNS")
                        } else if (r.type == DnsWire.TYPE_A && Ipv4.format(ip) == r.data) {
                            d.addName(r.name, "mDNS")
                        } else if (r.type == DnsWire.TYPE_PTR && r.name.startsWith("_services._dns-sd")) {
                            d.services.add(serviceLabel(r.data))
                        }
                    }
                }
            }
        }

        fun close() {
            closed = true
            socket.close()
        }
    }

    companion object {
        /** "_googlecast._tcp.local" becomes "_googlecast._tcp". */
        @JvmStatic
        fun serviceLabel(s: String?): String = s?.removeSuffix(".local") ?: ""
    }
}
