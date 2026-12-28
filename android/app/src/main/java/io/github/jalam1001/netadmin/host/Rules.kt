package io.github.jalam1001.netadmin.host

/**
 * Limits every action is checked against before anything is sent, whatever
 * the page asks for. The same rules as the local agent (backend/lib/host.mjs):
 * only private, link-local and loopback targets, and UDP only to DNS (the
 * network's own DNS servers), NetBIOS and mDNS.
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
    fun checkReach(ip: String, steps: List<Probes.Step>): String? {
        if (!isLocal(parseIpv4(ip))) return "target is not a private, link-local or loopback address"
        if (steps.isEmpty() || steps.size > MAX_STEPS) return "bad steps"
        for (s in steps) {
            if (s.timeoutMs <= 0 || s.timeoutMs > MAX_TIMEOUT_MS) return "bad timeout"
            if (!s.icmp && s.tcpPort !in 1..65535) return "bad step"
        }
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
