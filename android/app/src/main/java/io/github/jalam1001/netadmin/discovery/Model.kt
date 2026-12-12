package io.github.jalam1001.netadmin.discovery

/** The few things the discovery engine needs from the operating system. */
interface Platform {
    fun networkInfo(): NetworkInfo

    /** Hold whatever the platform needs to receive multicast. Close to release. */
    fun multicastLock(): AutoCloseable

    /** Short platform label for results, e.g. "Android 14 (API 34)". */
    fun label(): String
}

/** What the platform reports about the active network. Null fields are unknown. */
data class NetworkInfo(
    val available: Boolean = false,
    val interfaceName: String? = null,
    val ipv4: Int? = null,
    val prefixLength: Int? = null,
    val gateway: Int? = null,
    val transport: String? = null,
    val selfMac: String? = null,
    val dns: List<String> = emptyList(),
    val notes: List<String> = emptyList(),
    /** Which API the values came from, shown in the app and the docs. */
    val source: String? = null,
) {
    val ipv4Text: String? get() = ipv4?.let { Ipv4.format(it) }
    val gatewayText: String? get() = gateway?.let { Ipv4.format(it) }

    val subnet: String?
        get() {
            val a = ipv4 ?: return null
            val p = prefixLength ?: return null
            return Ipv4.format(a and Ipv4.mask(p)) + "/" + p
        }

    val suggestedRange: String?
        get() {
            val a = ipv4 ?: return null
            val p = prefixLength ?: return null
            return IpRange.suggest(a, p)
        }

    fun toMap(): Map<String, Any?> = linkedMapOf(
        "available" to available,
        "interface" to interfaceName,
        "ipv4" to ipv4Text,
        "prefixLength" to prefixLength,
        "subnet" to subnet,
        "gateway" to gatewayText,
        "transport" to transport,
        "dns" to dns,
        "selfMac" to selfMac,
        "suggestedRange" to suggestedRange,
        "source" to source,
        "notes" to notes,
    )
}

enum class Reachability(val key: String) {
    REACHABLE("reachable"),
    MDNS_ONLY("mdns_only"),
    NOT_RESPONDING("not_responding");

    companion object {
        fun of(key: String?): Reachability? = entries.firstOrNull { it.key == key }
    }
}

enum class ScanMode(val key: String) { IDLE("idle"), SCAN("scan"), REFRESH("refresh") }

enum class ScanPhase(val key: String) {
    IDLE("idle"),
    STARTING("starting"),
    PROBING("probing"),
    NAMES("names"),
    NEIGHBORS("neighbors"),
    STOPPING("stopping"),
    COMPLETE("complete"),
    CANCELLED("cancelled"),
    FAILED("failed");

    companion object {
        fun of(key: String?): ScanPhase = entries.firstOrNull { it.key == key } ?: IDLE
    }
}

data class HostName(val name: String, val source: String)

/** One discovered host as shown to the user. Every field that was not observed is null. */
data class DeviceInfo(
    val ip: String,
    val reachability: Reachability?,
    val method: String?,
    val rttMs: Int?,
    val hostname: String?,
    val hostnameSource: String?,
    val names: List<HostName>,
    val mac: String?,
    val macSource: String?,
    val manufacturer: String?,
    val manufacturerNote: String?,
    val services: List<String>,
    val isGateway: Boolean,
    val isSelf: Boolean,
    val lastSeen: Long,
) {
    fun toMap(): Map<String, Any?> = linkedMapOf(
        "ip" to ip,
        "reachability" to reachability?.key,
        "method" to method,
        "rttMs" to rttMs,
        "hostname" to hostname,
        "hostnameSource" to hostnameSource,
        "names" to names.map { linkedMapOf("name" to it.name, "source" to it.source) },
        "mac" to mac,
        "macSource" to macSource,
        "manufacturer" to manufacturer,
        "manufacturerNote" to manufacturerNote,
        "services" to services,
        "isGateway" to isGateway,
        "isSelf" to isSelf,
        "lastSeen" to lastSeen,
    )
}

/** An immutable picture of the engine at one moment. */
data class ScanSnapshot(
    val scanId: Int = 0,
    val mode: ScanMode = ScanMode.IDLE,
    val running: Boolean = false,
    val cancelled: Boolean = false,
    val phase: ScanPhase = ScanPhase.IDLE,
    val range: String? = null,
    val total: Int = 0,
    val probed: Int = 0,
    val found: Int = 0,
    val startedAt: Long = 0,
    val finishedAt: Long? = null,
    val elapsedMs: Long = 0,
    val error: String? = null,
    val platform: String = "",
    val network: NetworkInfo? = null,
    val methods: List<String> = emptyList(),
    val devices: List<DeviceInfo> = emptyList(),
) {
    fun device(ip: String): DeviceInfo? = devices.firstOrNull { it.ip == ip }

    fun toMap(): Map<String, Any?> = linkedMapOf(
        "scanId" to scanId,
        "mode" to mode.key,
        "running" to running,
        "cancelled" to cancelled,
        "phase" to phase.key,
        "range" to range,
        "total" to total,
        "probed" to probed,
        "found" to found,
        "startedAt" to startedAt,
        "finishedAt" to finishedAt,
        "elapsedMs" to elapsedMs,
        "error" to error,
        "platform" to platform,
        "network" to network?.toMap(),
        "methods" to methods,
        "devices" to devices.map { it.toMap() },
    )

    /** JSON, for test reports and logs. */
    fun toJson(): String = Json.write(toMap())
}

/** What start() and refresh() answer. */
sealed interface StartResult {
    data object Started : StartResult
    data class Rejected(val code: String) : StartResult
}
