package io.github.jalam1001.netadmin.discovery

/** A host as the engine builds it up during a scan. Guarded by the engine's lock. */
internal class MutableDevice(val ip: Int) {
    var reachability: Reachability? = null
    var method: String? = null
    var rttMs: Int? = null
    var hostname: String? = null
    var hostnameSource: String? = null
    val names = ArrayList<HostName>()
    var mac: String? = null
    var macSource: String? = null
    var manufacturerNote: String? = null
    val services = LinkedHashSet<String>()
    var isGateway = false
    var isSelf = false
    var lastSeen = 0L

    fun addName(name: String?, source: String) {
        if (name == null) return
        val n = name.removeSuffix(".")
        if (n.isEmpty() || n == Ipv4.format(ip)) return // an echo of the address is not a name
        if (names.any { it.name.equals(n, ignoreCase = true) }) return
        names.add(HostName(n, source))
        if (hostname == null) {
            hostname = n
            hostnameSource = source
        }
    }

    fun setMac(value: String?, source: String) {
        if (value == null || mac != null) return
        mac = value
        macSource = source
        val first = value.substring(0, 2).toInt(16)
        manufacturerNote = if (first and 0x02 != 0) {
            "Locally administered (often randomized) address; no manufacturer is registered for it"
        } else {
            "No openly licensed vendor (OUI) database is bundled in this version"
        }
    }

    fun snapshot() = DeviceInfo(
        ip = Ipv4.format(ip),
        reachability = reachability,
        method = method,
        rttMs = rttMs,
        hostname = hostname,
        hostnameSource = hostnameSource,
        names = names.toList(),
        mac = mac,
        macSource = macSource,
        manufacturer = null, // no openly licensed OUI database is bundled
        manufacturerNote = manufacturerNote,
        services = services.toList(),
        isGateway = isGateway,
        isSelf = isSelf,
        lastSeen = lastSeen,
    )
}
