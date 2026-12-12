package io.github.jalam1001.netadmin.discovery

/** User-facing text for the engine's error codes. */
object Messages {
    private val text = mapOf(
        "syntax" to "Not a valid range. Use 192.168.1.0/24, 192.168.1.10-192.168.1.50, 192.168.1.10-50 or one address.",
        "public" to "Only private (10.x, 172.16-31.x, 192.168.x), link-local (169.254.x) or loopback (127.x) addresses can be scanned.",
        "too_large" to "Too many addresses. One scan covers at most 1024 addresses (a /22).",
        "reversed" to "The end of the range comes before the start.",
        "spans_blocks" to "The range crosses from one private block into another.",
        "busy" to "A scan is already running.",
        "empty" to "There are no listed devices to refresh.",
    )

    fun forCode(code: String): String = text[code] ?: "Refused: $code"
}

/** Result of checking the range field as the user types. */
sealed interface RangeCheck {
    data object Empty : RangeCheck
    data class Ok(val count: Int, val first: String, val last: String) : RangeCheck {
        val description: String
            get() = "$count address${if (count == 1) "" else "es"}: $first" + (if (count > 1) " to $last" else "")
    }
    data class Invalid(val code: String) : RangeCheck {
        val message: String get() = Messages.forCode(code)
    }

    companion object {
        fun of(text: String): RangeCheck {
            if (text.isBlank()) return Empty
            return try {
                val r = IpRange.parse(text)
                Ok(r.count(), Ipv4.format(r.first.toInt()), Ipv4.format(r.last.toInt()))
            } catch (e: IpRange.Invalid) {
                Invalid(e.code)
            }
        }
    }
}

/**
 * After a Refresh, keep each listed device's names, MAC and services from the
 * earlier scan and take only the new reachability, method and response time.
 * The engine may not know the earlier details (for example after the app was
 * restarted and the list came from saved results), so this merge is done here.
 */
fun mergeRefresh(listed: List<DeviceInfo>, refreshed: List<DeviceInfo>): List<DeviceInfo> {
    val byIp = refreshed.associateBy { it.ip }
    return listed.map { old ->
        val n = byIp[old.ip]
        if (n?.reachability == null) old
        else old.copy(
            reachability = n.reachability,
            method = n.method,
            rttMs = n.rttMs,
            lastSeen = if (n.lastSeen != 0L) n.lastSeen else old.lastSeen,
            isGateway = n.isGateway,
            isSelf = n.isSelf,
        )
    }
}
