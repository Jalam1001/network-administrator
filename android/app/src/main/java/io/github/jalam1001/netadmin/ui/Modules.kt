package io.github.jalam1001.netadmin.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** One of the nine module categories on the dashboard. */
data class ModuleInfo(
    val id: String,
    val title: String,
    val summary: String,
    val implemented: Boolean,
    val planned: List<String>,
)

/** Module registry. In v0.3 only Network Discovery is implemented; the others are placeholders. */
val MODULES = listOf(
    ModuleInfo("discovery", "Network Discovery", "Find devices on a local network you administer.", true, emptyList()),
    ModuleInfo("topology", "Network Topology", "Map how discovered devices connect.", false, listOf(
        "Graph view built from discovery and inventory data",
        "Gateway, switch and subnet grouping",
        "Export to plain text and Graphviz DOT",
    )),
    ModuleInfo("inventory", "Device Inventory", "Keep a record of known devices.", false, listOf(
        "Local device database with names, MAC/IP history and notes",
        "Import from discovery results and manual entry",
        "Export and import as JSON or CSV",
    )),
    ModuleInfo("diagnostics", "Network Diagnostics", "Troubleshoot connectivity.", false, listOf(
        "DNS lookup, HTTP(S) reachability and latency checks",
        "Ping and traceroute where the platform permits raw or ICMP sockets",
        "Subnet calculator and packet checksum tools",
    )),
    ModuleInfo("remote", "Remote Administration", "Manage hosts over secure channels.", false, listOf(
        "SSH sessions to saved hosts",
        "Saved command snippets",
        "Credentials kept in the Android Keystore, never in plain storage",
    )),
    ModuleInfo("services", "Service Monitoring", "Watch the health of network services.", false, listOf(
        "Scheduled TCP, HTTP and DNS checks",
        "Uptime history and alert thresholds",
        "Local notifications on state changes",
    )),
    ModuleInfo("resources", "Resource Monitoring", "Track CPU, memory, disk and bandwidth.", false, listOf(
        "Metrics from this device",
        "Metrics from remote hosts via agents or standard exporters",
        "Simple time-series charts",
    )),
    ModuleInfo("vpn", "VPN Management", "Manage VPN profiles and tunnels.", false, listOf(
        "WireGuard profile import, export and QR codes",
        "Tunnel status where the platform exposes it",
        "Key generation on the device",
    )),
    ModuleInfo("settings", "Settings", "Application preferences.", false, listOf(
        "Theme and text size",
        "Data export, import and reset",
        "Per-module permissions overview",
    )),
)

/**
 * The v0.2 dashboard's icons (24 x 24, stroke 1.8, round caps), redrawn as
 * vectors from the same path data so the native app looks the same.
 */
object AppIcons {
    private fun circle(cx: Float, cy: Float, r: Float) =
        "M${cx - r},${cy}a$r,$r 0 1,0 ${2 * r},0a$r,$r 0 1,0 ${-2 * r},0Z"

    private fun rect(x: Float, y: Float, w: Float, h: Float, rx: Float = 0f): String {
        if (rx == 0f) return "M$x,${y}h${w}v${h}h${-w}Z"
        return "M${x + rx},${y}H${x + w - rx}A$rx,$rx 0 0,1 ${x + w},${y + rx}V${y + h - rx}" +
            "A$rx,$rx 0 0,1 ${x + w - rx},${y + h}H${x + rx}A$rx,$rx 0 0,1 $x,${y + h - rx}V${y + rx}" +
            "A$rx,$rx 0 0,1 ${x + rx},${y}Z"
    }

    private fun icon(name: String, strokes: List<String>, fills: List<String> = emptyList()): ImageVector {
        val b = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f)
        for (d in strokes) {
            b.addPath(
                pathData = addPathNodes(d),
                fill = null,
                stroke = SolidColor(Color.Black),
                strokeLineWidth = 1.8f,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
        for (d in fills) b.addPath(pathData = addPathNodes(d), fill = SolidColor(Color.Black))
        return b.build()
    }

    val discovery = icon("discovery",
        listOf(circle(11f, 11f, 7f), "M20,20l-4,-4", "M7.5,11a3.5,3.5 0 0,1 3.5,-3.5"),
        listOf(circle(11f, 11f, 1.5f)))
    val topology = icon("topology", listOf(circle(12f, 5f, 2.5f), circle(5f, 19f, 2.5f), circle(19f, 19f, 2.5f),
        "M10.8,7.2L6.2,16.8M13.2,7.2l4.6,9.6M7.5,19h9"))
    val inventory = icon("inventory", listOf(rect(3f, 4f, 18f, 6f, 1.5f), rect(3f, 14f, 18f, 6f, 1.5f),
        "M7,7h0.01M7,17h0.01M11,7h6M11,17h6"))
    val diagnostics = icon("diagnostics", listOf("M3,12h4l2.5,-6l4,12l2.5,-6H21"))
    val remote = icon("remote", listOf(rect(3f, 4f, 18f, 16f, 2f), "M7,10l3,2.5L7,15M12.5,15H17"))
    val services = icon("services", listOf(circle(12f, 12f, 9f), "M8,12.5l2.5,2.5L16,9.5"))
    val resources = icon("resources", listOf(rect(6f, 6f, 12f, 12f, 1.5f), rect(9.5f, 9.5f, 5f, 5f),
        "M9,3v3M15,3v3M9,18v3M15,18v3M3,9h3M3,15h3M18,9h3M18,15h3"))
    val vpn = icon("vpn", listOf("M12,3L4.5,6v5.5c0,4.5 3.2,8.2 7.5,9.5c4.3,-1.3 7.5,-5 7.5,-9.5V6Z",
        rect(9f, 11f, 6f, 5f, 1f), "M10.2,11V9.5a1.8,1.8 0 0,1 3.6,0V11"))
    val settings = icon("settings", listOf("M4,7h10M18,7h2M4,17h4M12,17h8", circle(16f, 7f, 2f), circle(10f, 17f, 2f)))
    val home = icon("home", listOf("M3,11l9,-7l9,7", "M5,10v10h14V10"))
    val back = icon("back", listOf("M15,5l-7,7l7,7"))
    val brand = icon("brand", listOf("M12,6.5L7.5,15M12,6.5L16.5,15M7.5,15H16.5"),
        listOf(circle(12f, 6.5f, 2f), circle(7.5f, 15f, 2f), circle(16.5f, 15f, 2f)))

    fun forModule(id: String): ImageVector = when (id) {
        "discovery" -> discovery
        "topology" -> topology
        "inventory" -> inventory
        "diagnostics" -> diagnostics
        "remote" -> remote
        "services" -> services
        "resources" -> resources
        "vpn" -> vpn
        else -> settings
    }
}
