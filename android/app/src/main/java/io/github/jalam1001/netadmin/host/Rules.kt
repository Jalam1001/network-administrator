package io.github.jalam1001.netadmin.host

/**
 * Limits every action is checked against before anything is sent, whatever
 * the page asks for. The same rules as the local agent (backend/lib/host.mjs):
 * only private, link-local and loopback targets, and UDP only to DNS (the
 * network's own DNS servers), NetBIOS and mDNS. One exception, for the
 * Diagnostics internet check (v0.7.0): a single TCP connection to port 443
 * of a public address, marked purpose "internet"; nothing is sent over it.
 */
object Rules {
    const val MAX_STEPS = 20
    const val MAX_SENDS = 1100
    const val MAX_PAYLOAD = 512
    const val MAX_TIMEOUT_MS = 10_000
    private val UDP_PORTS = setOf(53, 137, 5353)

    fun parseIpv4(s: String?): Long? {
        val p = s?.split(".") ?: return null
        if (p.size != 4) return null
        var v = 0L
        for (x in p) {
            if (x.isEmpty() || x.length > 3 || !x.all { it in '0'..'9' }) return null
            if (x.length > 1 && x[0] == '0') return null // "010" could be read as octal elsewhere
            val o = x.toInt()
            if (o > 255) return null
            v = (v shl 8) or o.toLong()
        }
        return v
    }

    fun isLocal(a: Long?): Boolean {
        if (a == null) return false
        return (a shr 24) == 10L || (a shr 20) == 0xac1L || (a shr 16) == 0xc0a8L ||
            (a shr 16) == 0xa9feL || (a shr 24) == 127L
    }

    private fun isLoopback(a: Long?) = a != null && (a shr 24) == 127L

    /** Null when allowed, otherwise the reason. */
    fun checkReach(ip: String, steps: List<Probes.Step>, purpose: String = ""): String? {
        if (purpose == "internet") return checkInternet(ip, steps)
        if (!isLocal(parseIpv4(ip))) return "target is not a private, link-local or loopback address"
        if (steps.isEmpty() || steps.size > MAX_STEPS) return "bad steps"
        for (s in steps) {
            if (s.timeoutMs <= 0 || s.timeoutMs > MAX_TIMEOUT_MS) return "bad timeout"
            if (!s.icmp && s.tcpPort !in 1..65535) return "bad step"
        }
        return null
    }

    /** The internet check: one TCP connection to port 443 of a public unicast address. */
    fun checkInternet(ip: String, steps: List<Probes.Step>): String? {
        val a = parseIpv4(ip) ?: return "bad address"
        val first = a shr 24
        if (isLocal(a) || first == 0L || first >= 224L || (a shr 22) == 0x191L /* 100.64/10 */) return "not a public address"
        if (steps.size != 1 || steps[0].icmp || steps[0].tcpPort != 443) return "the internet check only connects to TCP port 443"
        if (steps[0].timeoutMs <= 0 || steps[0].timeoutMs > 5000) return "bad timeout"
        return null
    }

    /** Service Monitoring (v0.9.0): one connection to a local address; at most 512 bytes sent and 1024 read. */
    fun checkSvc(ip: String, port: Int, send: ByteArray?, readBytes: Int, timeoutMs: Int): String? {
        if (!isLocal(parseIpv4(ip))) return "target is not a private, link-local or loopback address"
        if (port !in 1..65535) return "bad port"
        if (timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) return "bad timeout"
        if ((send?.size ?: 0) > MAX_PAYLOAD) return "bad payload"
        if (readBytes < 0 || readBytes > 1024) return "bad read size"
        return null
    }

    fun checkUdp(sends: List<Probes.Send>, listenMs: Int, dnsServers: Set<String>): String? {
        if (sends.size > MAX_SENDS) return "bad sends"
        if (listenMs <= 0 || listenMs > MAX_TIMEOUT_MS) return "bad listen time"
        for (s in sends) {
            if (s.data.size > MAX_PAYLOAD) return "bad payload"
            if (s.ip == "224.0.0.251" && s.port == 5353) continue
            if (s.ip in dnsServers && s.port == 53) continue
            val a = parseIpv4(s.ip)
            if (!isLocal(a)) return "target is not a private, link-local or loopback address"
            if (!isLoopback(a) && s.port !in UDP_PORTS) return "UDP port not allowed"
        }
        return null
    }
}
